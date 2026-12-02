// Tests for translating Antigravity's ACP session updates into the Claude-shaped
// messages the bridge renders. Payload shapes are taken from `agy acp` 1.5.20
// recordings: tool calls carry Antigravity's own names and raw inputs, edits finish
// with whole-file diffs, and a sub-agent's tool calls have `<subagent>:` id prefixes.
import { describe, expect, it } from "vitest";
import { AcpToClaudeTranslator, mapAcpToolCall } from "./antigravity-acp-translator.js";

function translator() {
  return new AcpToClaudeTranslator(
    () => "acp-session",
    () => "gemini-4-neon",
  );
}

function blocks(messages: any[]) {
  return messages.flatMap((msg) =>
    msg.type === "assistant" || msg.type === "user"
      ? msg.message.content.map((b: any) => ({ ...b, from: msg.type }))
      : [],
  );
}

describe("AcpToClaudeTranslator", () => {
  it("emits buffered reply text as one assistant message before the next tool call", () => {
    const t = translator();
    expect(t.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Looking " } })).toEqual([]);
    t.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "at it." } });
    const out = t.update({
      sessionUpdate: "tool_call",
      toolCallId: "call-1",
      name: "read_file",
      kind: "read",
      status: "in_progress",
      rawInput: { Path: "/w/toy.py" },
    });
    // Text first, then the tool block, so the feed keeps Antigravity's order.
    expect(blocks(out)).toEqual([
      { type: "text", text: "Looking at it.", from: "assistant" },
      { type: "tool_use", id: "call-1", name: "Read", input: { file_path: "/w/toy.py" }, from: "assistant" },
    ]);
  });

  it("shows an edit once it finished, as an Edit block from Antigravity's diff, followed by its result", () => {
    const t = translator();
    // In progress: the diff is not known yet, so nothing is shown.
    expect(
      t.update({
        sessionUpdate: "tool_call",
        toolCallId: "edit-1",
        name: "edit_file",
        kind: "edit",
        status: "in_progress",
        rawInput: { Path: "/w/toy.py", Target: "a - b", Replacement: "a + b" },
      }),
    ).toEqual([]);
    const out = t.update({
      sessionUpdate: "tool_call_update",
      toolCallId: "edit-1",
      status: "completed",
      content: [{ type: "diff", path: "/w/toy.py", oldText: "return a - b\n", newText: "return a + b\n" }],
    });
    expect(blocks(out)).toEqual([
      {
        type: "tool_use",
        id: "edit-1",
        name: "Edit",
        input: { file_path: "/w/toy.py", old_string: "return a - b\n", new_string: "return a + b\n" },
        from: "assistant",
      },
      { type: "tool_result", tool_use_id: "edit-1", content: "Updated /w/toy.py", is_error: false, from: "user" },
    ]);
  });

  it("reports a failed command as an error result, once", () => {
    const t = translator();
    t.update({
      sessionUpdate: "tool_call",
      toolCallId: "cmd",
      name: "run_command",
      kind: "execute",
      status: "in_progress",
      rawInput: { CommandLine: "make", toolSummary: "Build" },
    });
    const failed = t.update({
      sessionUpdate: "tool_call_update",
      toolCallId: "cmd",
      status: "failed",
      rawOutput: { output: "boom", exit_code: 2 },
    });
    expect(blocks(failed)).toEqual([
      { type: "tool_result", tool_use_id: "cmd", content: "boom", is_error: true, from: "user" },
    ]);
    // A repeated terminal update (Antigravity resends status) adds nothing.
    expect(t.update({ sessionUpdate: "tool_call_update", toolCallId: "cmd", status: "failed" })).toEqual([]);
  });

  it("nests a sub-agent's tool calls under the invoke_subagent call that started it", () => {
    const t = translator();
    t.update({
      sessionUpdate: "tool_call",
      toolCallId: "spawn",
      name: "invoke_subagent",
      kind: "other",
      status: "in_progress",
      rawInput: { Role: "Line Counter", Prompt: "Count lines", TypeName: "research" },
    });
    const out = t.update({
      sessionUpdate: "tool_call",
      toolCallId: "sub-1:call-9",
      name: "run_command",
      kind: "execute",
      status: "in_progress",
      rawInput: { CommandLine: "wc -l toy.py" },
    });
    expect(out[0]).toMatchObject({ type: "assistant", parent_tool_use_id: "spawn" });
  });

  it("closes a turn with a result the bridge reads as interrupted when Antigravity cancelled it", () => {
    const t = translator();
    t.update({ sessionUpdate: "usage_update", used: 9000, size: 1_048_576 });
    t.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "partial" } });
    const out = t.finishTurn({ stopReason: "cancelled", usage: { inputTokens: 10, outputTokens: 2 } });
    expect(out.map((m: any) => m.type)).toEqual(["assistant", "result"]);
    const result = out[1] as any;
    expect(result).toMatchObject({ stop_reason: "cancelled", is_error: false, prompts_waiting: 0 });
    // The context window travels in modelUsage so the context meter has a size.
    expect(result.modelUsage["gemini-4-neon"].contextWindow).toBe(1_048_576);
    // The reply carries the context in use and its window, so the meter works before the first result.
    expect((out[0] as any).message.usage).toMatchObject({ input_tokens: 9000, context_window: 1_048_576 });
  });

  it("keeps reply text and thinking in the order Antigravity wrote them", () => {
    const t = translator();
    t.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Step one done." } });
    const out = t.update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Now step two." } });
    expect(blocks(out)).toEqual([{ type: "text", text: "Step one done.", from: "assistant" }]);
    expect(blocks(t.finishTurn({})).map((b: any) => b.type)).toEqual(["thinking"]);
  });

  it("turns a failed prompt into an error result", () => {
    const out = translator().finishTurn({ error: "Copilot answered 500" });
    expect(out[0]).toMatchObject({ type: "result", is_error: true, subtype: "error_during_execution" });
  });

  it("shows a tool before its permission prompt, mapped like the feed shows it", () => {
    const t = translator();
    const { messages, mapped, toolUseId } = t.permissionToolCall({
      toolCallId: "cmd-2",
      name: "run_command",
      kind: "execute",
      status: "pending",
      rawInput: { CommandLine: "python3 toy.py" },
    });
    expect(toolUseId).toBe("cmd-2");
    expect(mapped).toEqual({ name: "Bash", input: { command: "python3 toy.py" } });
    expect(blocks(messages)).toHaveLength(1);
  });
});

describe("mapAcpToolCall", () => {
  it("maps Antigravity's tools to the Claude tools Takode renders", () => {
    expect(mapAcpToolCall("write_file", "edit", { Path: "/n.txt", Content: "done\n" }, [])).toEqual({
      name: "Write",
      input: { file_path: "/n.txt", content: "done\n" },
    });
    expect(
      mapAcpToolCall(
        "update_steps",
        "other",
        {
          steps: [
            { title: "Fix", status: "done" },
            { title: "Run", status: "in_progress" },
          ],
        },
        [],
      ),
    ).toEqual({
      name: "TodoWrite",
      input: {
        todos: [
          { content: "Fix", status: "completed", activeForm: "Fix" },
          { content: "Run", status: "in_progress", activeForm: "Run" },
        ],
      },
    });
    // A new file's diff has no old text: it is a Write.
    expect(mapAcpToolCall("write_file", "edit", {}, [{ type: "diff", path: "/n.txt", newText: "x" }])).toEqual({
      name: "Write",
      input: { file_path: "/n.txt", content: "x" },
    });
    // Unknown tools keep their own name and input.
    expect(mapAcpToolCall("mcp_tiny_secret_word", "other", { a: 1 }, [])).toEqual({
      name: "mcp_tiny_secret_word",
      input: { a: 1 },
    });
  });
});

// Shapes seen in end-to-end runs of real Antigravity sessions (agy 1.5.20 on Copilot).
describe("AcpToClaudeTranslator with background work", () => {
  it("keeps reply text before a background command's late result, instead of merging it into the final reply", () => {
    const t = translator();
    t.update({
      sessionUpdate: "tool_call",
      toolCallId: "bg",
      name: "run_command",
      kind: "execute",
      status: "in_progress",
      rawInput: { CommandLine: "python3 counter.py" },
    });
    t.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Started; waiting." } });
    const out = t.update({
      sessionUpdate: "tool_call_update",
      toolCallId: "bg",
      status: "completed",
      rawOutput: { output: "0\n1" },
    });
    expect(blocks(out).map((b: any) => b.type)).toEqual(["text", "tool_result"]);
  });

  it("nests a background sub-agent's later tool calls under its invoke_subagent block", () => {
    const t = translator();
    t.update({
      sessionUpdate: "tool_call",
      toolCallId: "spawn",
      name: "invoke_subagent",
      status: "in_progress",
      rawInput: {},
    });
    // Antigravity's sub-agents run in the background: the call completes at once, empty.
    const started = t.update({ sessionUpdate: "tool_call_update", toolCallId: "spawn", status: "completed" });
    expect(blocks(started)[0]).toMatchObject({ type: "tool_result", content: expect.stringContaining("background") });
    const sub = t.update({
      sessionUpdate: "tool_call",
      toolCallId: "sub-7:call-1",
      name: "run_command",
      kind: "execute",
      status: "pending",
      rawInput: { CommandLine: "ls" },
    });
    expect(sub[0]).toMatchObject({ parent_tool_use_id: "spawn" });
  });

  it("names MCP tools of the session's servers like Claude's", () => {
    const t = new AcpToClaudeTranslator(
      () => "s",
      () => "m",
      ["takode-web"],
    );
    const out = t.update({
      sessionUpdate: "tool_call",
      toolCallId: "mcp",
      name: "mcp_takode-web_web_search",
      status: "in_progress",
      rawInput: { query: "python" },
    });
    expect(blocks(out)[0]).toMatchObject({ name: "mcp__takode-web__web_search", input: { query: "python" } });
  });

  it("closes a question answered through Takode with the answer as its result", () => {
    const t = translator();
    t.update({
      sessionUpdate: "tool_call",
      toolCallId: "q",
      name: "ask_question",
      status: "in_progress",
      rawInput: { questions: [] },
    });
    expect(blocks(t.closeToolCall("q", "Answered: Howdy"))).toEqual([
      { type: "tool_result", tool_use_id: "q", content: "Answered: Howdy", is_error: false, from: "user" },
    ]);
    expect(t.closeToolCall("q", "again")).toEqual([]);
  });
});

describe("mapAcpToolCall for Antigravity's other tools", () => {
  it("shows web searches, line ranges and questions like Claude's tools", () => {
    expect(mapAcpToolCall("search_web", "search", { query: "python", domain: "python.org" }, [])).toEqual({
      name: "WebSearch",
      input: { query: "python", allowed_domains: ["python.org"] },
    });
    expect(mapAcpToolCall("read_file", "read", { Path: "/t.py", StartLine: 1, EndLine: 5 }, [])).toEqual({
      name: "Read",
      input: { file_path: "/t.py", offset: 1, limit: 5 },
    });
    // An end line alone reads from the top.
    expect(mapAcpToolCall("read_file", "read", { Path: "/t.py", EndLine: 50 }, [])).toEqual({
      name: "Read",
      input: { file_path: "/t.py", limit: 50 },
    });
    expect(
      mapAcpToolCall(
        "ask_question",
        "other",
        { questions: [{ question: "Which?", options: ["A", "B"], is_multi_select: false }] },
        [],
      ),
    ).toEqual({
      name: "AskUserQuestion",
      input: {
        questions: [
          {
            question: "Which?",
            options: [
              { label: "A", description: "" },
              { label: "B", description: "" },
            ],
            multiSelect: false,
          },
        ],
      },
    });
  });
});
