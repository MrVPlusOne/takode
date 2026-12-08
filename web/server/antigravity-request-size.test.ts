// Tests for measuring Antigravity sessions' model requests and having Antigravity compact
// in time: before a turn's message (the adapter asks `overflowingRequestBytes`) and within
// a turn (the gateway raises the prompt tokens an answer reports, which is what agy
// 1.5.24 decides compaction by). Request shapes are agy's: a system message first, and a
// compaction request ending with its summary prompt.
import { afterEach, describe, expect, it, vi } from "vitest";
import { COPILOT_MAX_REQUEST_BYTES } from "./antigravity-copilot-gateway.js";
import {
  listenForCompactions,
  overflowingRequestBytes,
  resetRequestSizesForTest,
  watchModelRequest,
} from "./antigravity-request-size.js";
import { gatewayExchange, reportedPromptTokens } from "./test-fixtures/antigravity-gateway-exchange.js";

afterEach(() => {
  resetRequestSizesForTest();
  vi.restoreAllMocks();
});

const LIMIT = COPILOT_MAX_REQUEST_BYTES;
const main = {
  model: "gemini-4-neon",
  messages: [
    { role: "system", content: "You are Antigravity" },
    { role: "user", content: "hi" },
  ],
};
const compaction = {
  ...main,
  messages: [
    ...main.messages,
    { role: "user", content: "You have been working on the task described above but have not yet completed" },
  ],
};

describe("overflowingRequestBytes", () => {
  it("knows nothing before a request was measured", () => {
    expect(overflowingRequestBytes("s", "hello")).toBeNull();
  });

  it("adds the last answer and the new message to the conversation's last request", async () => {
    await gatewayExchange("s", main, LIMIT - 50_000);
    expect(overflowingRequestBytes("s", "hello")).toBeNull();
    expect(overflowingRequestBytes("s", "x".repeat(60_000))).toBeGreaterThan(LIMIT);
    // A long final answer is part of the next request, so it can tip it over.
    await gatewayExchange("s", main, LIMIT - 50_000, { text: "答".repeat(20_000) });
    expect(overflowingRequestBytes("s", "hello")).toBeGreaterThan(LIMIT);
  });

  // Sub-agents and title requests are other conversations (other system prompts); a
  // small one sent later must not hide how large the main conversation is.
  it("goes by the largest conversation, not the latest request", async () => {
    await gatewayExchange("s", main, LIMIT);
    await gatewayExchange("s", { messages: [{ role: "system", content: "Title this" }] }, 1_000);
    expect(overflowingRequestBytes("s", "hello")).not.toBeNull();
    // The main conversation's own later, smaller request replaces its size.
    await gatewayExchange("s", main, 100_000);
    expect(overflowingRequestBytes("s", "hello")).toBeNull();
  });
});

describe("compaction within a turn", () => {
  it("reports Antigravity's compaction point when the next step may not fit", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    // Two steps that each added 900 KB (an image read): the session's largest step.
    await gatewayExchange("s", main, 3_000_000, { toolCall: true });
    expect(reportedPromptTokens(await gatewayExchange("s", main, 3_900_000, { toolCall: true }))).toBe(1000);
    // Another step that size would pass 5 MiB, so Antigravity is made to compact first.
    const stream = await gatewayExchange("s", main, 4_500_000, {
      toolCall: true,
      promptTokens: 200_000,
      usageTwice: true,
    });
    // Copilot can report usage twice; both reports are raised, decided once.
    expect(stream.match(/"prompt_tokens":600000/g)).toHaveLength(2);
    expect(log).toHaveBeenCalledTimes(1);
    // The rest of the stream passes unchanged.
    expect(stream).toContain('"read_file"');
    expect(stream.endsWith("data: [DONE]\n\n")).toBe(true);
  });

  it("leaves the reported tokens alone when the turn ends, the step fits, or the model cannot be made to", async () => {
    await gatewayExchange("s", main, 3_000_000, { toolCall: true });
    await gatewayExchange("s", main, 3_900_000, { toolCall: true });
    // A final answer: the next request is the next message's, which the adapter checks.
    expect(reportedPromptTokens(await gatewayExchange("s", main, 4_500_000, { text: "Done" }))).toBe(1000);
    // Models that compact only where agy first cuts the oldest messages are not made to.
    const flash = { ...main, model: "gemini-3.8-flash" };
    await gatewayExchange("f", flash, 3_000_000, { toolCall: true });
    await gatewayExchange("f", flash, 3_900_000, { toolCall: true });
    expect(reportedPromptTokens(await gatewayExchange("f", flash, 4_500_000, { toolCall: true }))).toBe(1000);
  });

  it("does not compact again right after a compaction", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    await gatewayExchange("s", main, 3_000_000, { toolCall: true });
    await gatewayExchange("s", main, 4_000_000, { toolCall: true });
    await gatewayExchange("s", compaction, 4_100_000, { text: "Summary" });
    // A single step this large could not fit after compacting either; the gateway's fitting covers it.
    expect(reportedPromptTokens(await gatewayExchange("s", main, LIMIT, { toolCall: true }))).toBe(1000);
  });
});

describe("a compaction Antigravity was asked for", () => {
  /** Requests of the main conversation: each step adds an answer and a tool result. */
  const step = (n: number) => ({
    ...main,
    messages: [...main.messages, ...Array.from({ length: n }, (_, i) => ({ role: "tool", content: `r${i}` }))],
  });
  /** Steps that make the gateway report the compaction point on the last answer. */
  async function raise(onTriggerMissed: (missed: unknown) => void, session = "s") {
    vi.spyOn(console, "log").mockImplementation(() => {});
    await gatewayExchange(session, step(0), 3_000_000, { toolCall: true }, onTriggerMissed);
    await gatewayExchange(session, step(2), 3_900_000, { toolCall: true }, onTriggerMissed);
    const raised = await gatewayExchange(session, step(4), 4_500_000, { toolCall: true }, onTriggerMissed);
    expect(reportedPromptTokens(raised)).toBe(600_000);
  }

  it("is reported missed when the conversation's next request did not compact", async () => {
    const missed = vi.fn();
    await raise(missed);
    // A sub-agent's request in between, and a retry of the same request, decide nothing.
    await gatewayExchange(
      "s",
      { model: "gemini-4-neon", messages: [{ role: "system", content: "Sub-agent" }] },
      1_000,
      {},
      missed,
    );
    await gatewayExchange("s", step(4), 4_500_000, { toolCall: true }, missed);
    expect(missed).not.toHaveBeenCalled();
    await gatewayExchange("s", step(6), 5_400_000, { toolCall: true }, missed);
    expect(missed).toHaveBeenCalledWith({ model: "gemini-4-neon", reportedTokens: 600_000 });
  });

  it("is not reported when Antigravity compacted, also with a summary prompt Takode does not recognize", async () => {
    const missed = vi.fn();
    await raise(missed);
    await gatewayExchange("s", compaction, 4_600_000, { text: "Summary" }, missed);
    await gatewayExchange("s", step(0), 100_000, { toolCall: true }, missed);
    // A future agy's summary request may read differently; its next request is shorter all the same.
    await raise(missed, "t");
    await gatewayExchange("t", step(1), 100_000, { toolCall: true }, missed);
    expect(missed).not.toHaveBeenCalled();
  });
});

describe("compaction requests", () => {
  it("tell the session's listener when Antigravity compacts and what it summarized", async () => {
    const listener = { started: vi.fn(), finished: vi.fn() };
    const stop = listenForCompactions("s", listener);
    await gatewayExchange("s", main, LIMIT);
    expect(listener.started).not.toHaveBeenCalled();
    await gatewayExchange("s", compaction, 2 * LIMIT, { text: " The summary " });
    expect(listener.started).toHaveBeenCalledTimes(1);
    expect(listener.finished).toHaveBeenCalledWith("The summary");
    // Its size does not count, and the sizes it made stale are forgotten.
    expect(overflowingRequestBytes("s", "hello")).toBeNull();
    stop();
    await gatewayExchange("s", compaction, 1_000, { text: "Again" });
    expect(listener.finished).toHaveBeenCalledTimes(1);
  });
});

describe("the watched stream", () => {
  it("passes events split anywhere unchanged, measuring the answer", async () => {
    const events = [
      { choices: [{ delta: { role: "assistant", content: "Hello " } }] },
      { choices: [{ delta: { content: "世界" } }] },
      { choices: [], usage: { prompt_tokens: 1 } },
    ];
    const text = `: keep-alive\n\n${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")}data: [DONE]\n\n`;
    const bytes = new TextEncoder().encode(text);
    // Chunks cut through lines and through a multi-byte character.
    const chunks = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let start = 0; start < bytes.length; start += 7) controller.enqueue(bytes.subarray(start, start + 7));
        controller.close();
      },
    });
    const out = await new Response(chunks.pipeThrough(watchModelRequest("s", main, 1_000))).text();
    expect(out).toBe(text);
    // The answer was measured: a message that fits only without it now overflows.
    const answer = Buffer.byteLength(JSON.stringify({ role: "assistant", content: "Hello 世界" }));
    const fitsWithoutAnswer = "x".repeat(LIMIT - 1_000 - 1024 - 2 - answer + 10);
    expect(overflowingRequestBytes("s", fitsWithoutAnswer)).not.toBeNull();
  });
});
