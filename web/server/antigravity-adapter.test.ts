// Tests for the Antigravity adapter against a scripted stand-in for `agy acp`:
// startup and resume, prompts and their single result (also when a second prompt
// steers the running turn), permission requests answered from Takode, interrupts,
// and updates that arrive after a turn ended.
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { AntigravityAdapter } from "./antigravity-adapter.js";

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

  it("resumes the saved conversation, and starts a new one when Antigravity no longer has it", async () => {
    const resumed = await startAdapter({
      cliSessionId: "old",
      answers: { "session/resume": () => ({ modes: { currentModeId: "default" } }) },
    });
    expect(resumed.fake.calls("session/new")).toHaveLength(0);
    expect(resumed.received[0].session.session_id).toBe("old");

    const lost = await startAdapter({
      cliSessionId: "gone",
      answers: { "session/resume": () => new Error("conversation not found") },
    });
    expect(lost.fake.calls("session/new")).toHaveLength(1);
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
    adapter.sendBrowserMessage({ type: "interrupt" } as never);
    await tick();
    expect(received.some((msg) => msg.type === "control_cancel_request")).toBe(true);
    expect(received.at(-1)).toMatchObject({ type: "result", stop_reason: "cancelled" });
    expect(adapter.hasTurnInFlight()).toBe(false);
  });

  it("fails startup with a clear reason when `agy` is not installed", async () => {
    const fake = new FakeAcp({});
    const adapter = new AntigravityAdapter("session-2", { cwd: "/work", start: () => fake as never });
    setTimeout(() => fake.emit("exit", 127, null), 1);
    expect(await adapter.started).toBe(false);
    expect(adapter.startError).toContain("not installed");
  });
});
