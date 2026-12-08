// Tests for measuring Antigravity sessions' model requests, which decides when a
// session compacts before a message: the next request is the conversation's last
// one, plus its answer, plus the new message. Request shapes are agy 1.5.24's: a
// system message first, and a compaction request ending with its summary prompt.
import { afterEach, describe, expect, it } from "vitest";
import { COPILOT_MAX_REQUEST_BYTES } from "./antigravity-copilot-gateway.js";
import {
  noteModelRequest,
  overflowingRequestBytes,
  resetRequestSizesForTest,
  streamedAnswerReader,
  takeCompactionSummary,
} from "./antigravity-request-size.js";

afterEach(() => resetRequestSizesForTest());

const main = {
  messages: [
    { role: "system", content: "You are Antigravity" },
    { role: "user", content: "hi" },
  ],
};
const noAnswer = { text: "", toolCallBytes: 0 };

describe("overflowingRequestBytes", () => {
  it("knows nothing before a request was measured", () => {
    expect(overflowingRequestBytes("s", "hello")).toBeNull();
  });

  it("adds the last answer and the new message to the conversation's last request", () => {
    const answered = noteModelRequest("s", main, COPILOT_MAX_REQUEST_BYTES - 50_000);
    expect(overflowingRequestBytes("s", "hello")).toBeNull();
    // A long final answer is part of the next request, so it can tip it over.
    answered({ text: "答".repeat(20_000), toolCallBytes: 0 });
    expect(overflowingRequestBytes("s", "hello")).toBeGreaterThan(COPILOT_MAX_REQUEST_BYTES);
  });

  it("counts a long message", () => {
    noteModelRequest("s", main, COPILOT_MAX_REQUEST_BYTES - 50_000)(noAnswer);
    expect(overflowingRequestBytes("s", "x".repeat(60_000))).toBeGreaterThan(COPILOT_MAX_REQUEST_BYTES);
  });

  // Sub-agents and title requests are other conversations (other system prompts); a
  // small one sent later must not hide how large the main conversation is.
  it("goes by the largest conversation, not the latest request", () => {
    noteModelRequest("s", main, COPILOT_MAX_REQUEST_BYTES)(noAnswer);
    noteModelRequest("s", { messages: [{ role: "system", content: "Title this" }] }, 1_000)(noAnswer);
    expect(overflowingRequestBytes("s", "hello")).not.toBeNull();
    // The main conversation's own later, smaller request (after agy compacted it itself) replaces its size.
    noteModelRequest("s", main, 100_000)(noAnswer);
    expect(overflowingRequestBytes("s", "hello")).toBeNull();
  });
});

describe("compaction requests", () => {
  it("keep their summary for the compaction marker, and their size does not count", () => {
    noteModelRequest("s", main, COPILOT_MAX_REQUEST_BYTES)(noAnswer);
    const compaction = {
      messages: [
        ...main.messages,
        { role: "user", content: "You have been working on the task described above but have not yet completed" },
      ],
    };
    noteModelRequest("s", compaction, COPILOT_MAX_REQUEST_BYTES * 2)({ text: " The summary ", toolCallBytes: 0 });
    expect(takeCompactionSummary("s")).toBe("The summary");
    // Taking it also forgets the sizes the compaction made stale.
    expect(overflowingRequestBytes("s", "hello")).toBeNull();
    expect(takeCompactionSummary("s")).toBeUndefined();
  });
});

describe("streamedAnswerReader", () => {
  it("collects the reply text and tool calls of an event stream split anywhere", () => {
    const events = [
      { choices: [{ delta: { role: "assistant", content: "Hello " } }] },
      { choices: [{ delta: { content: "世界" } }] },
      {
        choices: [
          { delta: { tool_calls: [{ index: 0, function: { name: "read_file", arguments: '{"Path":"a"}' } }] } },
        ],
      },
      { choices: [], usage: { prompt_tokens: 1 } },
    ];
    const stream = `: keep-alive\n\n${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")}data: [DONE]\n\n`;
    const bytes = new TextEncoder().encode(stream);
    const reader = streamedAnswerReader();
    // Chunks cut through lines and through a multi-byte character.
    for (let start = 0; start < bytes.length; start += 7) reader.push(bytes.subarray(start, start + 7));
    const answer = reader.answer();
    expect(answer.text).toBe("Hello 世界");
    expect(answer.toolCallBytes).toBe(
      Buffer.byteLength(JSON.stringify({ name: "read_file", arguments: '{"Path":"a"}' })),
    );
  });
});
