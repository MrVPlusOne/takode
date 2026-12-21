import { describe, expect, it } from "vitest";
import {
  HISTORY_RECOVERY_SOURCE,
  rebuildClaudeHistory,
  rebuildCodexHistory,
  rebuiltHistoryAfter,
} from "./session-history-from-transcripts.js";

const rebuiltAt = new Date("2026-12-21T12:00:00Z");
const jsonl = (...lines: (object | string)[]) =>
  lines.map((line) => (typeof line === "string" ? line : JSON.stringify(line)));
const at = (minute: number) => `2026-12-20T10:${String(minute).padStart(2, "0")}:00.000Z`;

describe("rebuildClaudeHistory", () => {
  it("rebuilds prompts, merged model messages, tool output and turns from a Claude Code session file", () => {
    // Claude Code writes each content block of one model message on its own line, input that arrived mid-turn as a
    // queued command, and sub-agent and reminder lines that are not part of the conversation.
    const lines = jsonl(
      { type: "user", timestamp: at(0), message: { role: "user", content: "Fix the build" } },
      { type: "user", isMeta: true, timestamp: at(0), message: { role: "user", content: "<system-reminder>" } },
      {
        type: "assistant",
        timestamp: at(1),
        message: { id: "msg-1", model: "claude", content: [{ type: "thinking", thinking: "look" }] },
      },
      {
        type: "assistant",
        timestamp: at(1),
        message: {
          id: "msg-1",
          model: "claude",
          content: [{ type: "tool_use", id: "tool-1", name: "Bash", input: { command: "make" } }],
        },
      },
      {
        type: "user",
        timestamp: at(2),
        message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tool-1", content: "x".repeat(400) }] },
      },
      { type: "attachment", timestamp: at(3), attachment: { type: "queued_command", prompt: "Also run tests" } },
      { type: "assistant", isSidechain: true, timestamp: at(3), message: { id: "side", content: [] } },
      {
        type: "assistant",
        timestamp: at(4),
        message: { id: "msg-2", model: "claude", content: [{ type: "text", text: "Done" }] },
      },
      { type: "user", timestamp: at(5), message: { role: "user", content: [{ type: "text", text: "Thanks" }] } },
      "{ cut off mid-write",
    );

    const rebuilt = rebuildClaudeHistory(lines, rebuiltAt);

    expect(rebuilt.messageHistory.map((row) => row.type)).toEqual([
      "user_message",
      "user_message",
      "assistant",
      "tool_result_preview",
      "user_message",
      "assistant",
      "result",
      "user_message",
    ]);
    const [notice, prompt, model, preview, queued] = rebuilt.messageHistory as any[];
    expect(notice.agentSource).toEqual(HISTORY_RECOVERY_SOURCE);
    expect(notice.content).toContain("rebuilt from the Claude Code transcript on 2026-12-21");
    expect(prompt.content).toBe("Fix the build");
    expect(model.message.content.map((block: { type: string }) => block.type)).toEqual(["thinking", "tool_use"]);
    expect(preview.previews[0]).toMatchObject({ tool_use_id: "tool-1", total_size: 400, is_truncated: true });
    expect(queued.content).toBe("Also run tests");
    expect(rebuilt.toolResults).toEqual([
      ["tool-1", { content: "x".repeat(400), is_error: false, timestamp: Date.parse(at(1)) }],
    ]);
  });
});

describe("rebuildClaudeHistory with parallel tool calls", () => {
  it("keeps every block of one model message in one row when tool output arrives between them", () => {
    // With parallel tool calls Claude Code writes the second call after the first call's output. The feed keys rows
    // by message id and drops repeats, so two rows with one id would hide the second call.
    const toolUse = (id: string, uuid: string) => ({
      type: "assistant",
      uuid,
      timestamp: at(1),
      message: { id: "msg-1", content: [{ type: "tool_use", id, name: "Bash", input: { command: id } }] },
    });
    const toolResult = (id: string, uuid: string) => ({
      type: "user",
      uuid,
      timestamp: at(2),
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: `${id} done` }] },
    });
    const lines = jsonl(
      { type: "user", uuid: "u0", timestamp: at(0), message: { role: "user", content: "Run both" } },
      toolUse("tool-a", "u1"),
      toolResult("tool-a", "u2"),
      toolUse("tool-b", "u3"),
      toolResult("tool-b", "u4"),
      // A resumed session can write a line again.
      toolUse("tool-b", "u3"),
    );

    const rows = rebuildClaudeHistory(lines, rebuiltAt).messageHistory as any[];

    const assistants = rows.filter((row) => row.type === "assistant");
    expect(assistants).toHaveLength(1);
    expect(assistants[0].message.content.map((block: { id: string }) => block.id)).toEqual(["tool-a", "tool-b"]);
    expect(rows.filter((row) => row.type === "tool_result_preview")).toHaveLength(2);
  });
});

describe("rebuildCodexHistory", () => {
  it("rebuilds a history from the completed items of a Codex rollout", () => {
    const item = (minute: number, value: object) => ({
      type: "event_msg",
      timestamp: at(minute),
      payload: { type: "item_completed", item: value },
    });
    const lines = jsonl(
      { type: "turn_context", timestamp: at(0), payload: { model: "gpt" } },
      item(0, { type: "UserMessage", id: "u1", content: [{ type: "text", text: "Check the logs" }] }),
      item(1, { type: "Reasoning", id: "r1", summary_text: [] }),
      item(1, {
        type: "CommandExecution",
        id: "exec-1",
        command: ["/bin/bash", "-lc", "tail log"],
        status: "completed",
        aggregated_output: "boom",
        exit_code: "1",
      }),
      item(2, {
        type: "FileChange",
        id: "exec-2",
        changes: { "/repo/a.ts": { type: "update", unified_diff: "@@ -1 +1 @@" } },
      }),
      item(3, { type: "AgentMessage", id: "a1", content: [{ type: "Text", text: "Fixed" }] }),
      { type: "event_msg", timestamp: at(4), payload: { type: "task_complete" } },
    );

    const rebuilt = rebuildCodexHistory(lines, rebuiltAt);

    expect(rebuilt.messageHistory.map((row) => row.type)).toEqual([
      "user_message",
      "user_message",
      "assistant",
      "tool_result_preview",
      "assistant",
      "tool_result_preview",
      "assistant",
      "result",
    ]);
    const tools = (rebuilt.messageHistory as any[]).flatMap((row) =>
      row.type === "assistant"
        ? row.message.content.filter((block: { type: string }) => block.type === "tool_use")
        : [],
    );
    expect(tools.map((tool: { name: string; input: object }) => [tool.name, tool.input])).toEqual([
      ["Bash", { command: "tail log" }],
      ["Edit", { file_path: "/repo/a.ts", changes: [{ path: "/repo/a.ts", kind: "update", diff: "@@ -1 +1 @@" }] }],
    ]);
    expect(new Map(rebuilt.toolResults).get("exec-1")).toMatchObject({ content: "boom\nExit code: 1", is_error: true });
  });
});

describe("rebuiltHistoryAfter", () => {
  it("keeps the turns that started after a saved history ends, with their tool output", () => {
    // A saved frozen log ends at some turn; the transcript continues the history from the next prompt on.
    const lines = jsonl(
      { type: "user", timestamp: at(0), message: { role: "user", content: "first" } },
      {
        type: "assistant",
        timestamp: at(1),
        message: { id: "m1", content: [{ type: "tool_use", id: "t1", name: "Read", input: {} }] },
      },
      {
        type: "user",
        timestamp: at(1),
        message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "a" }] },
      },
      { type: "user", timestamp: at(5), message: { role: "user", content: "second" } },
      {
        type: "assistant",
        timestamp: at(6),
        message: { id: "m2", content: [{ type: "tool_use", id: "t2", name: "Read", input: {} }] },
      },
      {
        type: "user",
        timestamp: at(6),
        message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t2", content: "b" }] },
      },
    );
    const rebuilt = rebuildClaudeHistory(lines, rebuiltAt);

    const tail = rebuiltHistoryAfter(rebuilt, Date.parse(at(2)));

    const [notice, prompt] = tail.messageHistory as any[];
    expect(notice.content).toMatch(/^From here on \(2026-12-20 10:05 UTC\), this history was rebuilt/);
    expect(prompt.content).toBe("second");
    expect(tail.toolResults.map(([id]) => id)).toEqual(["t2"]);
    expect(rebuiltHistoryAfter(rebuilt, Date.parse(at(9))).messageHistory).toEqual([]);
  });
});
