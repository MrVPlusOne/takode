/**
 * Rebuilds a Takode session history from the backend's own transcript: a Claude Code session file
 * (`~/.claude/projects/<project>/<session>.jsonl`) or a Codex rollout (`sessions/<date>/rollout-*.jsonl` in the
 * session's Codex home). Used to recover a history whose Takode copy is gone.
 *
 * The rebuild holds what the model saw and said: prompts as delivered, answers, thinking, tool calls and their
 * output, one result row per turn. Takode's own rows (quest cards, notifications, permission prompts, thread
 * routing of messages) are not in a transcript, so the history starts with a notice saying it was rebuilt.
 */
import { formatCommandForDisplay, isWriteLikeFileChangeKind } from "./codex-adapter-utils.js";
import type { PersistedSession } from "./session-store.js";
import { TOOL_RESULT_PREVIEW_LIMIT, type BrowserIncomingMessage, type ContentBlock } from "./session-types.js";

export type RebuiltHistory = Pick<PersistedSession, "messageHistory"> & {
  toolResults: NonNullable<PersistedSession["toolResults"]>;
};

type ToolResults = RebuiltHistory["toolResults"];
type Json = Record<string, any>;

/** Who the rebuilt history's opening notice is from, as Takode shows injected messages. */
export const HISTORY_RECOVERY_SOURCE = { sessionId: "system:history-recovery", sessionLabel: "History recovery" };

/** Rebuilds a history from the lines of a Claude Code session file. Lines of sub-agents (side chains) are left out. */
export function rebuildClaudeHistory(lines: Iterable<string>, rebuiltAt: Date): RebuiltHistory {
  const history = new HistoryBuilder("Claude Code transcript", rebuiltAt);
  const seen = new Set<string>();
  for (const line of lines) {
    const entry = parseLine(line);
    if (!entry || entry.isSidechain) continue;
    // A resumed session can write a line again; each line counts once.
    if (typeof entry.uuid === "string") {
      if (seen.has(entry.uuid)) continue;
      seen.add(entry.uuid);
    }
    const timestamp = Date.parse(entry.timestamp) || history.lastTimestamp;
    // Input that arrived while the agent was working is recorded as a queued command, not a user message.
    if (entry.type === "attachment" && entry.attachment?.type === "queued_command") {
      const prompt = entry.attachment.prompt;
      history.prompt(typeof prompt === "string" ? prompt : contentText(prompt), timestamp, { midTurn: true });
      continue;
    }
    if (entry.type !== "user" && entry.type !== "assistant") continue;
    const content = entry.message?.content;
    if (entry.type === "assistant") {
      history.assistant(entry.message, Array.isArray(content) ? content : [], timestamp, entry.uuid);
      continue;
    }
    // Reminders and compaction summaries Claude Code adds as user messages are not prompts.
    if (entry.isMeta || entry.isCompactSummary) continue;
    if (typeof content === "string") {
      history.prompt(content, timestamp);
      continue;
    }
    for (const block of Array.isArray(content) ? content : []) {
      if (block.type === "tool_result")
        history.toolResult(block.tool_use_id, blockText(block.content), !!block.is_error);
    }
    const text = (Array.isArray(content) ? content : [])
      .filter((block: Json) => block.type === "text")
      .map((block: Json) => block.text)
      .join("\n");
    if (text) history.prompt(text, timestamp);
  }
  return history.finish();
}

/**
 * Rebuilds a history from the lines of a Codex rollout, from the completed items the Codex app server reported
 * (the same items Takode turns into its history), ending a turn where Codex completed or aborted it.
 */
export function rebuildCodexHistory(lines: Iterable<string>, rebuiltAt: Date): RebuiltHistory {
  const history = new HistoryBuilder("Codex rollout", rebuiltAt);
  let model = "";
  for (const line of lines) {
    const entry = parseLine(line);
    if (!entry) continue;
    const timestamp = Date.parse(entry.timestamp) || history.lastTimestamp;
    const payload: Json = entry.payload ?? {};
    if (entry.type === "turn_context" && typeof payload.model === "string") model = payload.model;
    if (entry.type !== "event_msg") continue;
    if (payload.type === "task_complete" || payload.type === "turn_aborted") {
      history.endTurn(timestamp);
      continue;
    }
    if (payload.type !== "item_completed" || !payload.item) continue;
    const item: Json = payload.item;
    switch (item.type) {
      case "UserMessage":
        history.prompt(contentText(item.content), timestamp);
        break;
      case "AgentMessage":
        history.assistant(
          { id: `codex-agent-${item.id}`, model },
          [{ type: "text", text: contentText(item.content) }],
          timestamp,
        );
        break;
      case "Reasoning": {
        const summary = (Array.isArray(item.summary_text) ? item.summary_text : []).join("\n").trim();
        if (summary)
          history.assistant(
            { id: `codex-reasoning-${item.id}`, model },
            [{ type: "thinking", thinking: summary }],
            timestamp,
          );
        break;
      }
      case "CommandExecution":
        history.tool(model, item.id, "Bash", { command: formatCommandForDisplay(item.command) }, timestamp);
        history.toolResult(item.id, commandOutput(item), item.status !== "completed" || exitCode(item) !== 0);
        break;
      case "FileChange": {
        const changes = Object.entries((item.changes ?? {}) as Record<string, Json>).map(([path, change]) => ({
          path,
          kind: String(change.type ?? ""),
          diff: change.unified_diff ?? change.content,
        }));
        if (!changes[0]) break;
        const name = isWriteLikeFileChangeKind(changes[0].kind) ? "Write" : "Edit";
        history.tool(model, item.id, name, { file_path: changes[0].path, changes }, timestamp);
        history.toolResult(item.id, `Changed ${changes.map((change) => change.path).join(", ")}`, false);
        break;
      }
      case "ImageView":
        history.tool(model, item.id, "view_image", { path: String(item.path ?? "") }, timestamp);
        history.toolResult(item.id, String(item.path ?? "").replace(/^file:\/\//, ""), false);
        break;
    }
  }
  return history.finish();
}

/**
 * The turns of a rebuilt history that started after `since`, for continuing a saved history that ends there. Its
 * notice then says the history is rebuilt from that point on. Empty when no turn started after `since`.
 */
export function rebuiltHistoryAfter(rebuilt: RebuiltHistory, since: number): RebuiltHistory {
  const [notice, ...rows] = rebuilt.messageHistory;
  const start = rows.findIndex((row) => row.type === "user_message" && row.timestamp > since);
  if (!notice || notice.type !== "user_message" || start < 0) return { messageHistory: [], toolResults: [] };
  const kept = rows.slice(start);
  const ids = new Set(
    kept.flatMap((row) => (row.type === "tool_result_preview" ? row.previews.map((p) => p.tool_use_id) : [])),
  );
  const first = rows[start] as Extract<BrowserIncomingMessage, { type: "user_message" }>;
  const from = new Date(first.timestamp).toISOString().replace("T", " ").slice(0, 16);
  return {
    messageHistory: [
      {
        ...notice,
        content: `From here on (${from} UTC), ${notice.content[0]!.toLowerCase()}${notice.content.slice(1)}`,
      },
      ...kept,
    ],
    toolResults: rebuilt.toolResults.filter(([id]) => ids.has(id)),
  };
}

/** Accumulates rows the way Takode stores them: one assistant row per model message, one preview row per tool. */
class HistoryBuilder {
  private rows: BrowserIncomingMessage[] = [];
  /** Each model message's row, by message id: the feed shows one row per id. */
  private messages = new Map<string, Extract<BrowserIncomingMessage, { type: "assistant" }>>();
  private tools: ToolResults = [];
  private turnOpen = false;
  private prompts = 0;
  lastTimestamp = 0;

  constructor(
    private source: string,
    private rebuiltAt: Date,
  ) {}

  /** A prompt; `midTurn` for input steered into the running turn, which does not end it. */
  prompt(text: string, timestamp: number, { midTurn = false } = {}): void {
    if (!text.trim()) return;
    if (!midTurn) this.endTurn(timestamp);
    this.lastTimestamp = timestamp;
    this.rows.push({ type: "user_message", content: text, timestamp, id: `recovered-user-${++this.prompts}` });
  }

  assistant(message: Json, blocks: ContentBlock[], timestamp: number, uuid?: string): void {
    this.turnOpen = true;
    this.lastTimestamp = timestamp;
    // Claude Code writes each content block of a model message as its own line, with the output of parallel tool
    // calls between them; all of them belong to the message's one row.
    const existing = message.id ? this.messages.get(message.id) : undefined;
    if (existing) {
      existing.message.content.push(...blocks);
      return;
    }
    const row = {
      type: "assistant",
      message: {
        id: message.id ?? `recovered-assistant-${this.rows.length}`,
        type: "message",
        role: "assistant",
        model: message.model ?? "",
        content: [...blocks],
        stop_reason: message.stop_reason ?? null,
        usage: message.usage ?? {
          input_tokens: 0,
          output_tokens: 0,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
        },
      },
      parent_tool_use_id: null,
      timestamp,
      ...(uuid ? { uuid } : {}),
    } as Extract<BrowserIncomingMessage, { type: "assistant" }>;
    this.rows.push(row);
    this.messages.set(row.message.id, row);
  }

  tool(model: string, id: string, name: string, input: Json, timestamp: number): void {
    this.assistant({ id: `codex-tool_use-${id}`, model }, [{ type: "tool_use", id, name, input }], timestamp);
  }

  toolResult(toolUseId: string, content: string, isError: boolean): void {
    if (!toolUseId) return;
    const truncated = content.length > TOOL_RESULT_PREVIEW_LIMIT;
    this.tools.push([toolUseId, { content, is_error: isError, timestamp: this.lastTimestamp }]);
    this.rows.push({
      type: "tool_result_preview",
      previews: [
        {
          tool_use_id: toolUseId,
          content: truncated ? content.slice(-TOOL_RESULT_PREVIEW_LIMIT) : content,
          is_error: isError,
          total_size: Buffer.byteLength(content, "utf-8"),
          is_truncated: truncated,
        },
      ],
    });
  }

  endTurn(timestamp: number): void {
    if (!this.turnOpen) return;
    this.turnOpen = false;
    this.rows.push({
      type: "result",
      data: {
        type: "result",
        subtype: "success",
        is_error: false,
        duration_ms: 0,
        duration_api_ms: 0,
        num_turns: 1,
        total_cost_usd: 0,
        stop_reason: "end_turn",
        usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      },
      timestamp,
    } as BrowserIncomingMessage);
  }

  finish(): RebuiltHistory {
    this.endTurn(this.lastTimestamp);
    if (this.rows.length === 0) return { messageHistory: [], toolResults: [] };
    const first = this.rows.find((row) => "timestamp" in row && typeof row.timestamp === "number") as
      | { timestamp: number }
      | undefined;
    const notice: BrowserIncomingMessage = {
      type: "user_message",
      content:
        `This history was rebuilt from the ${this.source} on ${this.rebuiltAt.toISOString().slice(0, 10)}, after ` +
        "Takode's own copy was lost. It holds the prompts as the agent received them, its answers and its tool " +
        "calls; Takode's own events (quest cards, notifications, permission prompts, thread routing) are missing.",
      timestamp: first?.timestamp ?? this.rebuiltAt.getTime(),
      id: "recovered-history-notice",
      agentSource: HISTORY_RECOVERY_SOURCE,
    };
    return { messageHistory: [notice, ...this.rows], toolResults: this.tools };
  }
}

function parseLine(line: string): Json | null {
  if (!line.trim()) return null;
  try {
    return JSON.parse(line);
  } catch {
    // A transcript cut off mid-write ends with a partial line.
    return null;
  }
}

function blockText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((block: Json) => (block.type === "text" ? block.text : `[${block.type}]`)).join("\n");
}

function contentText(content: unknown): string {
  if (!Array.isArray(content)) return typeof content === "string" ? content : "";
  return content
    .map((block: Json) => (typeof block.text === "string" ? block.text : ""))
    .filter(Boolean)
    .join("\n");
}

function exitCode(item: Json): number {
  const code = Number(item.exit_code);
  return Number.isFinite(code) ? code : 0;
}

function commandOutput(item: Json): string {
  const output = typeof item.aggregated_output === "string" ? item.aggregated_output : "";
  const code = exitCode(item);
  return code === 0 ? output : `${output}\nExit code: ${code}`;
}
