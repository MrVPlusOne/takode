// Tests for the Antigravity adapter against a scripted stand-in for `agy acp`:
// startup and resume, prompts and their single result (also when a second prompt
// steers the running turn), permission requests answered from Takode, interrupts,
// updates that arrive after a turn ended, and compacting before a message that would
// take the next model request past Copilot's size limit.
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { AntigravityAdapter, missingConversationError } from "./antigravity-adapter.js";
import { COPILOT_MAX_REQUEST_BYTES } from "./antigravity-copilot-gateway.js";
import { resetRequestSizesForTest, watchModelRequest } from "./antigravity-request-size.js";
import { gatewayExchange } from "./test-fixtures/antigravity-gateway-exchange.js";
import { isMissingClaudeConversationError } from "./cli-launcher.js";

type Sent = { id?: number | string; method?: string; params?: any; result?: any; error?: any };

/** A fake `agy acp`: records what the adapter writes and lets the test answer. */
class FakeAcp extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly sent: Sent[] = [];
  readonly stdin: Writable;
  killed = false;
  /** Answers setup calls by method; prompts are answered by the test. */
  constructor(private readonly answers: Record<string, (params: any) => any>) {
    super();
    let buffered = "";
    this.stdin = new Writable({
      write: (chunk, _enc, cb) => {
        buffered += chunk.toString();
        let newline = buffered.indexOf("\n");
        while (newline >= 0) {
          const msg = JSON.parse(buffered.slice(0, newline)) as Sent;
          buffered = buffered.slice(newline + 1);
          this.sent.push(msg);
          const answer = msg.method ? this.answers[msg.method] : undefined;
          if (answer && msg.id !== undefined) {
            const result = answer(msg.params);
            if (result instanceof Error) this.send({ id: msg.id, error: { code: -32000, message: result.message } });
            else this.send({ id: msg.id, result });
          }
          newline = buffered.indexOf("\n");
        }
        cb();
      },
    });
  }

  send(msg: Record<string, unknown>): void {
    this.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
  }

  update(update: Record<string, unknown>): void {
    this.send({ method: "session/update", params: { sessionId: "conv-1", update } });
  }

  kill(): boolean {
    this.killed = true;
    return true;
  }

  calls(method: string): Sent[] {
    return this.sent.filter((msg) => msg.method === method);
  }
}

const SETUP = {
  initialize: () => ({ protocolVersion: 1 }),
  "session/new": () => ({
    sessionId: "conv-1",
    models: { currentModelId: "gemini-4-neon" },
    modes: { currentModeId: "default" },
  }),
  "session/set_mode": () => ({}),
  "session/set_model": () => ({}),
};

async function startAdapter(options: { answers?: Record<string, (params: any) => any>; [key: string]: unknown } = {}) {
  const { answers, ...rest } = options;
  const fake = new FakeAcp({ ...SETUP, ...answers });
  const received: any[] = [];
  const adapter = new AntigravityAdapter("session-1", {
    cwd: "/work",
    start: () => fake as never,
    instructions: "Takode instructions",
    ...rest,
  });
  adapter.onBrowserMessage((msg) => received.push(msg));
  expect(await adapter.started).toBe(true);
  return { fake, adapter, received };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

afterEach(() => resetRequestSizesForTest());

/** agy's compaction request: the conversation, then its summary prompt. */
const compactionRequest = {
  messages: [{ role: "user", content: "You have been working on the task described above but have not yet completed" }],
};

/** The text of each `session/prompt` the adapter sent, in order. */
function promptTexts(fake: FakeAcp): string[] {
  return fake.calls("session/prompt").map((call) => call.params.prompt[0].text);
}

describe("AntigravityAdapter", () => {
  it("starts a conversation with Takode's instructions appended to Antigravity's system prompt", async () => {
    const { fake, received } = await startAdapter({ permissionMode: "acceptEdits", model: "claude-opus-5.5" });
    const opened = fake.calls("session/new")[0].params;
    expect(opened._meta).toEqual({ antigravity: { systemPrompt: { append: "Takode instructions" } } });
    // Takode's Accept edits maps to Antigravity's own mode, and the chosen model is set.
    expect(fake.calls("session/set_mode")[0].params).toEqual({ sessionId: "conv-1", modeId: "accept-edits" });
    expect(fake.calls("session/set_model")[0].params).toEqual({ sessionId: "conv-1", modelId: "claude-opus-5.5" });
    expect(received[0]).toMatchObject({ type: "session_init", session: { session_id: "conv-1" } });
  });

  // agy reports no MCP connection state, so Session Info lists the servers Takode started it with
  // (the takode-web search server) as configured, instead of claiming there are none.
  it("reports the MCP servers it was started with as configured", async () => {
    const mcpServers = [{ name: "takode-web", command: "takode-web-search-mcp", args: [], env: [] }];
    const { adapter, received } = await startAdapter({ mcpServers });
    expect(received[0].session.mcp_servers).toEqual([{ name: "takode-web", status: "configured" }]);
    adapter.sendBrowserMessage({ type: "mcp_get_status" } as never);
    expect(received.at(-1)).toEqual({
      type: "mcp_status",
      servers: [
        {
          name: "takode-web",
          status: "configured",
          config: { type: "stdio", command: "takode-web-search-mcp", args: [] },
          scope: "session",
        },
      ],
    });
  });

  it("resumes the saved conversation", async () => {
    const resumed = await startAdapter({
      cliSessionId: "old",
      answers: { "session/resume": () => ({ modes: { currentModeId: "default" } }) },
    });
    expect(resumed.fake.calls("session/new")).toHaveLength(0);
    expect(resumed.received[0].session.session_id).toBe("old");
  });

  // agy 1.5.20 answers a resume of a missing conversation like a failed read, so its
  // conversation list decides. A failed resume never starts a blank conversation by
  // itself: that would silently cost the agent its context.
  it("fails a resume Antigravity could not do, and names a conversation it no longer lists", async () => {
    const start = async (listed: string[]) => {
      const fake = new FakeAcp({
        ...SETUP,
        "session/resume": () => new Error("Failed to read session; retry, or load it with session/load"),
        "session/list": () => ({ sessions: listed.map((sessionId) => ({ sessionId })) }),
      });
      const adapter = new AntigravityAdapter("session-1", {
        cwd: "/work",
        cliSessionId: "c-1",
        start: () => fake as never,
      });
      expect(await adapter.started).toBe(false);
      expect(fake.calls("session/new")).toHaveLength(0);
      return adapter.startError;
    };
    // Still listed: a passing failure, which the bridge's relaunch tries again.
    expect(await start(["c-1"])).toContain("Failed to read session");
    // Gone: the launcher moves the session to a new conversation and tells it so.
    expect(await start(["other"])).toBe(missingConversationError("c-1"));
  });

  it("ends a turn with one result, also when a second prompt steered it", async () => {
    const { fake, adapter, received } = await startAdapter();
    adapter.sendBrowserMessage({ type: "user_message", content: "first" } as never);
    adapter.sendBrowserMessage({ type: "user_message", content: "also this" } as never);
    await tick();
    const [first, second] = fake.calls("session/prompt");
    expect(adapter.hasTurnInFlight()).toBe(true);
    // Antigravity answers the first prompt at once and continues the work under the second.
    fake.send({ id: first.id, result: { stopReason: "end_turn" } });
    fake.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "done" } });
    await tick();
    expect(received.filter((msg) => msg.type === "result")).toHaveLength(0);
    fake.send({ id: second.id, result: { stopReason: "end_turn", usage: { inputTokens: 5 } } });
    await tick();
    expect(received.map((msg) => msg.type).slice(-2)).toEqual(["assistant", "result"]);
    expect(adapter.hasTurnInFlight()).toBe(false);
  });

  // The gateway measured the conversation's last request just under Copilot's 5 MiB; a
  // new message would take the next one over, so the conversation compacts first,
  // while it still fits, and the message follows in the same turn.
  it("compacts first when a message would take the next request past Copilot's limit", async () => {
    const { fake, adapter, received } = await startAdapter();
    const conversation = { messages: [{ role: "system", content: "Antigravity" }] };
    await gatewayExchange("session-1", conversation, COPILOT_MAX_REQUEST_BYTES - 500);
    adapter.sendBrowserMessage({ type: "user_message", content: "a short question" } as never);
    await tick();
    expect(promptTexts(fake)).toEqual(["/compact"]);
    // Input arriving meanwhile waits: another prompt would cut the compaction short.
    adapter.sendBrowserMessage({ type: "user_message", content: "and a herd event" } as never);
    await tick();
    expect(promptTexts(fake)).toEqual(["/compact"]);
    expect(adapter.hasTurnInFlight()).toBe(true);

    // agy's summary request goes through the gateway, which tells the adapter: the
    // feed shows the compaction running, then a marker with agy's summary.
    await gatewayExchange("session-1", compactionRequest, 1, { text: "Summary of the work so far" });
    expect(received.slice(-3)).toEqual([
      { type: "status_change", status: "compacting" },
      { type: "user", message: { role: "user", content: "Summary of the work so far" }, parent_tool_use_id: null },
      { type: "status_change", status: null },
    ]);
    fake.send({ id: fake.calls("session/prompt")[0].id, result: { stopReason: "end_turn" } });
    await tick();
    expect(promptTexts(fake)).toEqual(["/compact", "a short question", "and a herd event"]);
    // No result yet: the compaction and the message are one turn.
    expect(received.filter((msg) => msg.type === "result")).toHaveLength(0);
    for (const call of fake.calls("session/prompt").slice(1)) {
      fake.send({ id: call.id, result: { stopReason: "end_turn" } });
    }
    await tick();
    expect(received.filter((msg) => msg.type === "result")).toHaveLength(1);
    expect(adapter.hasTurnInFlight()).toBe(false);

    // The compaction made the old size stale: the next message goes straight out.
    adapter.sendBrowserMessage({ type: "user_message", content: "next" } as never);
    await tick();
    expect(promptTexts(fake).at(-1)).toBe("next");
  });

  // Within a turn Antigravity compacts by itself (the gateway made it, or its own token
  // count did); the feed shows it like Claude's, and the turn goes on.
  it("shows a compaction Antigravity makes within a turn", async () => {
    const { fake, adapter, received } = await startAdapter();
    adapter.sendBrowserMessage({ type: "user_message", content: "a long task" } as never);
    await tick();
    await gatewayExchange("session-1", compactionRequest, 1, { text: "Where the task stands" });
    expect(received.slice(-3).map((msg) => msg.type)).toEqual(["status_change", "user", "status_change"]);
    expect(adapter.hasTurnInFlight()).toBe(true);
    fake.send({ id: fake.calls("session/prompt")[0].id, result: { stopReason: "end_turn" } });
    await tick();
    expect(received.at(-1).type).toBe("result");

    // One that never finished (agy gave up) is closed with the turn, so the feed does not stay compacting.
    adapter.sendBrowserMessage({ type: "user_message", content: "again" } as never);
    await tick();
    watchModelRequest("session-1", compactionRequest, 1);
    expect(received.at(-1)).toEqual({ type: "status_change", status: "compacting" });
    fake.send({ id: fake.calls("session/prompt")[1].id, result: { stopReason: "end_turn" } });
    await tick();
    expect(received.slice(-3).map((msg) => msg.type)).toEqual(["user", "status_change", "result"]);
    expect(received.at(-3).message.content).toContain("did not finish");
  });

  it("sends a message that fits, or one that joins a running turn, without compacting", async () => {
    const { fake, adapter } = await startAdapter();
    const conversation = { messages: [{ role: "system", content: "Antigravity" }] };
    await gatewayExchange("session-1", conversation, COPILOT_MAX_REQUEST_BYTES - 100_000);
    adapter.sendBrowserMessage({ type: "user_message", content: "fits" } as never);
    await tick();
    // Mid-turn input joins the request under way; only a turn's first message compacts.
    await gatewayExchange("session-1", conversation, COPILOT_MAX_REQUEST_BYTES);
    adapter.sendBrowserMessage({ type: "user_message", content: "steer" } as never);
    await tick();
    expect(promptTexts(fake)).toEqual(["fits", "steer"]);
  });

  it("keeps a message waiting for a compaction when the process ends", async () => {
    const { fake, adapter } = await startAdapter();
    await gatewayExchange("session-1", { messages: [] }, COPILOT_MAX_REQUEST_BYTES);
    adapter.sendBrowserMessage({ type: "user_message", content: "the message" } as never);
    await tick();
    fake.emit("exit", 1, null);
    await tick();
    expect(adapter.drainPendingOutgoing()).toEqual([{ type: "user_message", content: "the message" }]);
  });

  it("asks Takode about a permission request and answers Antigravity with the chosen option", async () => {
    const { fake, adapter, received } = await startAdapter();
    adapter.sendBrowserMessage({ type: "user_message", content: "run it" } as never);
    fake.send({
      id: "7",
      method: "session/request_permission",
      params: {
        sessionId: "conv-1",
        toolCall: {
          toolCallId: "cmd",
          name: "run_command",
          kind: "execute",
          title: "python3 toy.py",
          rawInput: { CommandLine: "python3 toy.py" },
        },
        options: [
          { optionId: "allow", kind: "allow_once" },
          { optionId: "deny", kind: "reject_once" },
        ],
      },
    });
    await tick();
    const request = received.find((msg) => msg.type === "permission_request").request;
    expect(request).toMatchObject({ tool_name: "Bash", input: { command: "python3 toy.py" }, tool_use_id: "cmd" });
    adapter.sendBrowserMessage({
      type: "permission_response",
      request_id: request.request_id,
      behavior: "allow",
    } as never);
    await tick();
    expect(fake.sent.find((msg) => msg.id === "7" && msg.result)?.result).toEqual({
      outcome: { outcome: "selected", optionId: "allow" },
    });
  });

  it("cancels the turn on interrupt and answers its open permission request as cancelled", async () => {
    const { fake, adapter, received } = await startAdapter();
    adapter.sendBrowserMessage({ type: "user_message", content: "run it" } as never);
    fake.send({
      id: "8",
      method: "session/request_permission",
      params: { toolCall: { toolCallId: "cmd", name: "run_command", rawInput: {} }, options: [] },
    });
    await tick();
    adapter.sendBrowserMessage({ type: "interrupt" } as never);
    await tick();
    expect(fake.calls("session/cancel")).toHaveLength(1);
    expect(fake.sent.find((msg) => msg.id === "8")?.result).toEqual({ outcome: { outcome: "cancelled" } });
    expect(received.some((msg) => msg.type === "control_cancel_request")).toBe(true);
    fake.send({ id: fake.calls("session/prompt")[0].id, result: { stopReason: "cancelled" } });
    await tick();
    expect(received.at(-1)).toMatchObject({ type: "result", stop_reason: "cancelled" });
  });

  it("drops updates that arrive after the turn's result, which would otherwise open a turn nothing closes", async () => {
    const { fake, adapter, received } = await startAdapter();
    adapter.sendBrowserMessage({ type: "user_message", content: "go" } as never);
    await tick();
    fake.send({ id: fake.calls("session/prompt")[0].id, result: { stopReason: "cancelled" } });
    await tick();
    const count = received.length;
    fake.update({ sessionUpdate: "tool_call_update", toolCallId: "late", name: "run_command", status: "failed" });
    await tick();
    expect(received).toHaveLength(count);
  });

  it("reports a lost process once, and not after an intentional disconnect", async () => {
    const exits: string[] = [];
    const { fake, adapter } = await startAdapter({ onBackendExit: (error: string) => exits.push(error) });
    let disconnected = 0;
    adapter.onDisconnect(() => disconnected++);
    fake.emit("exit", 1, null);
    expect(exits).toEqual(["Antigravity exited (code 1)"]);
    expect(disconnected).toBe(1);
    expect(adapter.isConnected()).toBe(false);

    const second = await startAdapter({ onBackendExit: (error: string) => exits.push(error) });
    await second.adapter.disconnect();
    second.fake.emit("exit", null, "SIGTERM");
    expect(second.fake.killed).toBe(true);
    expect(exits).toHaveLength(1);
  });

  it("answers Antigravity's permission requests itself in Full access, except long sleeps for Takode's guard", async () => {
    // Claude and Codex never ask in Full access, so neither does an Antigravity session.
    const { fake, adapter, received } = await startAdapter({ permissionMode: "bypassPermissions" });
    adapter.sendBrowserMessage({ type: "user_message", content: "go" } as never);
    const ask = (id: string, command: string) =>
      fake.send({
        id,
        method: "session/request_permission",
        params: {
          toolCall: {
            toolCallId: `call-${id}`,
            name: "run_command",
            kind: "execute",
            rawInput: { CommandLine: command },
          },
          options: [
            { optionId: "allow", kind: "allow_once" },
            { optionId: "deny", kind: "reject_once" },
          ],
        },
      });
    ask("1", "python3 test_all.py");
    await tick();
    expect(fake.sent.find((msg) => msg.id === "1")?.result).toEqual({
      outcome: { outcome: "selected", optionId: "allow" },
    });
    expect(received.some((msg) => msg.type === "permission_request")).toBe(false);
    ask("2", "sleep 600");
    await tick();
    expect(received.find((msg) => msg.type === "permission_request")?.request.input).toEqual({ command: "sleep 600" });
  });

  it("asks Antigravity's questions on Takode's question card and continues the turn with the answer", async () => {
    const { fake, adapter, received } = await startAdapter();
    adapter.sendBrowserMessage({ type: "user_message", content: "ask me" } as never);
    await tick();
    const question = {
      toolCallId: "q1",
      name: "ask_question",
      kind: "other",
      rawInput: { questions: [{ question: "Which greeting?", options: ["Hello", "Howdy"], is_multi_select: false }] },
    };
    fake.update({ sessionUpdate: "tool_call", status: "in_progress", ...question });
    // Antigravity ends its turn after asking; the turn's result waits for the answer.
    fake.send({ id: fake.calls("session/prompt")[0].id, result: { stopReason: "end_turn" } });
    await tick();
    const request = received.find((msg) => msg.type === "permission_request").request;
    expect(request).toMatchObject({ tool_name: "AskUserQuestion", tool_use_id: "q1" });
    expect(received.some((msg) => msg.type === "result")).toBe(false);
    expect(adapter.hasTurnInFlight()).toBe(true);

    adapter.sendBrowserMessage({
      type: "permission_response",
      request_id: request.request_id,
      behavior: "allow",
      updated_input: { answers: { "0": "Howdy" } },
    } as never);
    await tick();
    expect(fake.calls("session/prompt")[1].params.prompt).toEqual([{ type: "text", text: "Howdy" }]);
    // Antigravity reports the question running again when the answer arrives; it is not asked twice.
    fake.update({ sessionUpdate: "tool_call_update", status: "in_progress", ...question });
    await tick();
    expect(received.filter((msg) => msg.type === "permission_request")).toHaveLength(1);
    fake.send({ id: fake.calls("session/prompt")[1].id, result: { stopReason: "end_turn" } });
    await tick();
    expect(received.filter((msg) => msg.type === "result")).toHaveLength(1);
  });

  it("ends a turn waiting on a question when it is interrupted", async () => {
    const { fake, adapter, received } = await startAdapter();
    adapter.sendBrowserMessage({ type: "user_message", content: "ask me" } as never);
    await tick();
    fake.update({
      sessionUpdate: "tool_call",
      toolCallId: "q1",
      name: "ask_question",
      status: "in_progress",
      rawInput: { questions: [{ question: "Which?", options: ["A"] }] },
    });
    fake.send({ id: fake.calls("session/prompt")[0].id, result: { stopReason: "end_turn" } });
    await tick();
    // Input that waited for the question is sent after the cancel, so the cancel does not end it.
    adapter.sendBrowserMessage({ type: "user_message", content: "herd event" } as never);
    adapter.sendBrowserMessage({ type: "interrupt" } as never);
    await tick();
    expect(received.some((msg) => msg.type === "control_cancel_request")).toBe(true);
    expect(received.find((msg) => msg.type === "result")).toMatchObject({ stop_reason: "cancelled" });
    const order = fake.sent.filter((msg) => msg.method === "session/cancel" || msg.method === "session/prompt");
    expect(order.map((msg) => msg.method)).toEqual(["session/prompt", "session/cancel", "session/prompt"]);
    expect(order[2].params.prompt[0].text).toBe("herd event");
  });

  it("reports streamed reply text as activity now and then, while showing it whole", async () => {
    // The bridge counts stream deltas as turn activity (and never sends them to
    // browsers), so a long answer is not taken for a stuck turn.
    const { fake, adapter, received } = await startAdapter();
    adapter.sendBrowserMessage({ type: "user_message", content: "write a lot" } as never);
    await tick();
    fake.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Part one" } });
    fake.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: ", part two" } });
    await tick();
    const deltas = received.filter((msg) => msg.type === "stream_event");
    expect(deltas).toHaveLength(1);
    expect(deltas[0].event).toMatchObject({
      type: "content_block_delta",
      delta: { type: "text_delta", text: "Part one" },
    });
    fake.send({ id: fake.calls("session/prompt")[0].id, result: { stopReason: "end_turn" } });
    await tick();
    expect(received.find((msg) => msg.type === "assistant").message.content[0].text).toBe("Part one, part two");
  });

  it("lets sub-agents sleep: their permission requests carry their id", async () => {
    // Takode turns away long sleeps of the session itself only; a sub-agent cannot use a timer.
    const ask = (fake: FakeAcp, id: string) =>
      fake.send({
        id,
        method: "session/request_permission",
        params: {
          toolCall: {
            toolCallId: `sub-7:call-${id}`,
            name: "run_command",
            kind: "execute",
            rawInput: { CommandLine: "sleep 600" },
          },
          options: [{ optionId: "allow", kind: "allow_once" }],
        },
      });
    const full = await startAdapter({ permissionMode: "bypassPermissions" });
    full.adapter.sendBrowserMessage({ type: "user_message", content: "go" } as never);
    ask(full.fake, "1");
    await tick();
    expect(full.fake.sent.find((msg) => msg.id === "1")?.result).toEqual({
      outcome: { outcome: "selected", optionId: "allow" },
    });

    const asking = await startAdapter();
    asking.adapter.sendBrowserMessage({ type: "user_message", content: "go" } as never);
    ask(asking.fake, "2");
    await tick();
    expect(asking.received.find((msg) => msg.type === "permission_request").request.agent_id).toBe("sub-7");
  });

  it("holds other input while a question waits for its card, since Antigravity would take it as the answer", async () => {
    const { fake, adapter, received } = await startAdapter();
    adapter.sendBrowserMessage({ type: "user_message", content: "ask me" } as never);
    await tick();
    fake.update({
      sessionUpdate: "tool_call",
      toolCallId: "q1",
      name: "ask_question",
      status: "in_progress",
      rawInput: { questions: [{ question: "Which?", options: ["A", "B"] }] },
    });
    fake.send({ id: fake.calls("session/prompt")[0].id, result: { stopReason: "end_turn" } });
    await tick();
    // A herd event arrives (the bridge answers the card from a person's reply instead).
    adapter.sendBrowserMessage({ type: "user_message", content: "herd event" } as never);
    await tick();
    expect(fake.calls("session/prompt")).toHaveLength(1);
    const request = received.find((msg) => msg.type === "permission_request").request;
    adapter.sendBrowserMessage({
      type: "permission_response",
      request_id: request.request_id,
      behavior: "allow",
      updated_input: { answers: { "0": "B" } },
    } as never);
    await tick();
    expect(fake.calls("session/prompt").map((call) => call.params.prompt[0].text)).toEqual([
      "ask me",
      "B",
      "herd event",
    ]);
  });

  it("ends at once a turn whose message has nothing to send", async () => {
    const { fake, adapter, received } = await startAdapter();
    adapter.sendBrowserMessage({ type: "user_message", content: "  " } as never);
    await tick();
    expect(fake.calls("session/prompt")).toHaveLength(0);
    expect(received.at(-1)).toMatchObject({ type: "result" });
  });

  it("fails startup with a clear reason when `agy` is not installed", async () => {
    const fake = new FakeAcp({});
    const adapter = new AntigravityAdapter("session-2", { cwd: "/work", start: () => fake as never });
    setTimeout(() => fake.emit("exit", 127, null), 1);
    expect(await adapter.started).toBe(false);
    expect(adapter.startError).toContain("not installed");
  });
});

describe("missingConversationError", () => {
  it("is the error the launcher reads as a lost conversation", () => {
    expect(isMissingClaudeConversationError(missingConversationError("c-1"))).toBe(true);
  });
});
