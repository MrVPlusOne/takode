/**
 * Translation of Antigravity's Agent Client Protocol (ACP) session updates into
 * the Claude-shaped messages the bridge already handles (`assistant`, `user`
 * tool results, `result`), so Antigravity sessions reuse the Claude feed,
 * tool blocks, diffs and permission handling unchanged.
 *
 * Shapes follow what `agy acp` 1.5.20 sends (see the ACP probe logs recorded
 * with the Antigravity backend work): replies arrive as `agent_message_chunk`
 * pieces, tool calls as `tool_call` / `tool_call_update` with Antigravity's own
 * tool names (`run_command`, `edit_file`, ...) and raw inputs, edits finish with
 * whole-file `diff` content, and a sub-agent's tool calls carry ids prefixed
 * with `<subagent id>:`.
 */
import { randomUUID } from "node:crypto";
import type { BrowserIncomingMessage, ContentBlock } from "./session-types.js";

/** One `session/update` payload (the `update` field), as loose JSON. */
export type AcpSessionUpdate = Record<string, unknown> & { sessionUpdate?: string };

/** The token totals of an ACP `session/prompt` result. */
export interface AcpPromptUsage {
  inputTokens?: number;
  outputTokens?: number;
  cachedReadTokens?: number;
  cachedWriteTokens?: number;
}

/** A tool call as Takode shows it: a Claude tool name and input. */
export interface MappedToolCall {
  name: string;
  input: Record<string, unknown>;
}

interface ToolCallState {
  /** Id of the tool block in the feed (the ACP tool call id). */
  id: string;
  acpName: string;
  kind: string;
  rawInput: Record<string, unknown>;
  parentToolUseId: string | null;
  emitted: boolean;
  finished: boolean;
  startedAt: number;
}

const TERMINAL_STATUSES = new Set(["completed", "failed"]);
/** How many sub-agent starts are remembered for nesting their tool calls. */
const MAX_TRACKED_SUBAGENTS = 50;

/**
 * Turns one Antigravity session's ACP updates into bridge messages. One
 * translator lives as long as its adapter; `finishTurn` closes each turn.
 */
export class AcpToClaudeTranslator {
  private text = "";
  private thinking = "";
  private toolCalls = new Map<string, ToolCallState>();
  /** Sub-agent id (the prefix of its tool call ids) -> the `invoke_subagent` tool call that started it. */
  private subagentParents = new Map<string, string>();
  /**
   * `invoke_subagent` calls, oldest first. Antigravity's sub-agents run in the
   * background (the call completes at once), so their tool calls arrive after it
   * finished, sometimes in a later turn.
   */
  private subagentCalls: string[] = [];
  /** Context tokens in use and the window, from the latest `usage_update`. */
  private contextUsed = 0;
  private contextSize = 0;
  private lastReplyText = "";
  private turnStartedAt = Date.now();

  constructor(
    private readonly sessionId: () => string,
    private readonly model: () => string,
    /** MCP servers the session was started with, to name their tools like Claude's. */
    private readonly mcpServers: readonly string[] = [],
  ) {}

  /** Note the start of a turn, for its duration. */
  startTurn(): void {
    this.turnStartedAt = Date.now();
    this.lastReplyText = "";
  }

  /** Translate one ACP session update; returns the messages to emit, in order. */
  update(update: AcpSessionUpdate): BrowserIncomingMessage[] {
    switch (update.sessionUpdate) {
      // Reply and thinking alternate: each closes what the other wrote before it, keeping their order.
      case "agent_message_chunk":
        this.text += chunkText(update);
        return this.flushThinking();
      case "agent_thought_chunk":
        this.thinking += chunkText(update);
        return this.flushText();
      case "tool_call":
      case "tool_call_update":
        return this.toolCallUpdate(update);
      case "usage_update":
        if (typeof update.used === "number") this.contextUsed = update.used;
        if (typeof update.size === "number" && update.size > 0) this.contextSize = update.size;
        return [];
      default:
        return [];
    }
  }

  /**
   * The tool call a permission request is about, emitted first if the feed
   * does not show it yet, and the name and input the permission prompt shows.
   */
  permissionToolCall(toolCall: Record<string, unknown>): {
    messages: BrowserIncomingMessage[];
    mapped: MappedToolCall;
    toolUseId: string;
  } {
    const messages = this.toolCallUpdate(toolCall, true);
    const id = String(toolCall.toolCallId ?? "");
    const state = this.toolCalls.get(id);
    const mapped = this.mapToolCall(
      state?.acpName ?? String(toolCall.name ?? ""),
      state?.kind ?? "",
      state?.rawInput ?? {},
      [],
    );
    return { messages, mapped, toolUseId: id };
  }

  /** End a tool call Antigravity left open (a question answered through Takode) with `text` as its result. */
  closeToolCall(toolCallId: string, text: string): BrowserIncomingMessage[] {
    const state = this.toolCalls.get(toolCallId);
    if (!state || state.finished) return [];
    return this.toolCallUpdate({ toolCallId, status: "completed", rawOutput: text }, true);
  }

  /** Tool calls still running, for progress heartbeats. */
  runningToolCalls(): Array<{ id: string; name: string; parentToolUseId: string | null; elapsedSeconds: number }> {
    const now = Date.now();
    return [...this.toolCalls.values()]
      .filter((call) => call.emitted && !call.finished)
      .map((call) => ({
        id: call.id,
        name: this.mapToolCall(call.acpName, call.kind, call.rawInput, []).name,
        parentToolUseId: call.parentToolUseId,
        elapsedSeconds: Math.round((now - call.startedAt) / 1000),
      }));
  }

  /**
   * Close the turn: emit any reply text still buffered, then the result. An
   * interrupted turn stops with `cancelled`, which the bridge reads as interrupted.
   */
  finishTurn(outcome: { stopReason?: string; usage?: AcpPromptUsage; error?: string }): BrowserIncomingMessage[] {
    const messages = [...this.flushThinking(), ...this.flushText()];
    // Tool calls the turn left open (an interrupt) end with it.
    for (const call of this.toolCalls.values()) call.finished = true;
    this.toolCalls.clear();
    const usage = outcome.usage ?? {};
    const durationMs = Date.now() - this.turnStartedAt;
    const model = this.model();
    messages.push({
      type: "result",
      subtype: outcome.error ? "error_during_execution" : "success",
      is_error: !!outcome.error,
      result: outcome.error ?? this.lastReplyText,
      ...(outcome.error ? { errors: [outcome.error] } : {}),
      duration_ms: durationMs,
      duration_api_ms: durationMs,
      num_turns: 1,
      total_cost_usd: 0,
      stop_reason: outcome.stopReason ?? (outcome.error ? "error" : "end_turn"),
      usage: {
        input_tokens: usage.inputTokens ?? 0,
        output_tokens: usage.outputTokens ?? 0,
        cache_creation_input_tokens: usage.cachedWriteTokens ?? 0,
        cache_read_input_tokens: usage.cachedReadTokens ?? 0,
      },
      ...(this.contextSize > 0
        ? {
            modelUsage: {
              [model || "antigravity"]: {
                inputTokens: usage.inputTokens ?? 0,
                outputTokens: usage.outputTokens ?? 0,
                cacheReadInputTokens: usage.cachedReadTokens ?? 0,
                cacheCreationInputTokens: usage.cachedWriteTokens ?? 0,
                contextWindow: this.contextSize,
                maxOutputTokens: 0,
                costUSD: 0,
              },
            },
          }
        : {}),
      // Antigravity folds every prompt it was sent into the turn that ends here.
      prompts_waiting: 0,
      uuid: randomUUID(),
      session_id: this.sessionId(),
    } as unknown as BrowserIncomingMessage);
    return messages;
  }

  private toolCallUpdate(update: Record<string, unknown>, forceEmit = false): BrowserIncomingMessage[] {
    const id = typeof update.toolCallId === "string" ? update.toolCallId : "";
    if (!id) return [];
    let state = this.toolCalls.get(id);
    if (!state) {
      state = {
        id,
        acpName: typeof update.name === "string" ? update.name : "",
        kind: typeof update.kind === "string" ? update.kind : "",
        rawInput: {},
        parentToolUseId: this.parentFor(id),
        emitted: false,
        finished: false,
        startedAt: Date.now(),
      };
      this.toolCalls.set(id, state);
    }
    if (typeof update.name === "string" && update.name) state.acpName = update.name;
    if (typeof update.kind === "string" && update.kind) state.kind = update.kind;
    const rawInput = isRecord(update.rawInput) ? update.rawInput : isRecord(update.args) ? update.args : null;
    if (rawInput) state.rawInput = rawInput;
    if (state.acpName === "invoke_subagent" && !this.subagentCalls.includes(id)) {
      this.subagentCalls.push(id);
      if (this.subagentCalls.length > MAX_TRACKED_SUBAGENTS) this.subagentCalls.shift();
    }

    const content = Array.isArray(update.content) ? (update.content as Array<Record<string, unknown>>) : [];
    const status = typeof update.status === "string" ? update.status : "";
    const terminal = TERMINAL_STATUSES.has(status);
    const messages: BrowserIncomingMessage[] = [];
    // An edit is shown once it finished, from the diff Antigravity reports then;
    // everything else as soon as its input is known.
    const waitForDiff = state.kind === "edit" && !terminal && !forceEmit;
    const showsCall = !state.emitted && !waitForDiff;
    const showsResult = terminal && !state.finished;
    // Reply text written before this point comes first, so the feed keeps Antigravity's order.
    if (showsCall || showsResult) messages.push(...this.flushThinking(), ...this.flushText());
    if (showsCall) {
      const mapped = this.mapToolCall(state.acpName, state.kind, state.rawInput, content);
      messages.push(
        this.assistant([{ type: "tool_use", id, name: mapped.name, input: mapped.input }], state.parentToolUseId),
      );
      state.emitted = true;
    }
    if (showsResult) {
      state.finished = true;
      messages.push({
        type: "user",
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: id,
              content: toolResultText(content, update.rawOutput) || emptyResultText(state.acpName),
              is_error: status === "failed",
            },
          ],
        },
        parent_tool_use_id: state.parentToolUseId,
        uuid: randomUUID(),
        session_id: this.sessionId(),
      } as unknown as BrowserIncomingMessage);
    }
    return messages;
  }

  /**
   * The `invoke_subagent` call a sub-agent's tool call belongs to. Antigravity
   * names the sub-agent only by its id prefix, so the first prefixed call of a
   * sub-agent is matched to the earliest `invoke_subagent` not yet matched;
   * parallel sub-agents may be matched in the order they were started.
   */
  private parentFor(toolCallId: string): string | null {
    const separator = toolCallId.indexOf(":");
    if (separator <= 0) return null;
    const subagentId = toolCallId.slice(0, separator);
    const known = this.subagentParents.get(subagentId);
    if (known) return known;
    const matched = new Set(this.subagentParents.values());
    const parent = this.subagentCalls.find((id) => !matched.has(id));
    if (!parent) return null;
    this.subagentParents.set(subagentId, parent);
    return parent;
  }

  private mapToolCall(
    acpName: string,
    kind: string,
    rawInput: Record<string, unknown>,
    content: Array<Record<string, unknown>>,
  ): MappedToolCall {
    // Antigravity names MCP tools `mcp_<server>_<tool>`; Takode shows Claude's `mcp__<server>__<tool>`.
    const server = this.mcpServers.find((name) => acpName.startsWith(`mcp_${name}_`));
    if (server) return { name: `mcp__${server}__${acpName.slice(`mcp_${server}_`.length)}`, input: rawInput };
    return mapAcpToolCall(acpName, kind, rawInput, content);
  }

  private flushText(): BrowserIncomingMessage[] {
    if (!this.text.trim()) {
      this.text = "";
      return [];
    }
    const text = this.text;
    this.text = "";
    this.lastReplyText = text;
    return [this.assistant([{ type: "text", text }], null)];
  }

  private flushThinking(): BrowserIncomingMessage[] {
    if (!this.thinking.trim()) {
      this.thinking = "";
      return [];
    }
    const thinking = this.thinking;
    this.thinking = "";
    return [this.assistant([{ type: "thinking", thinking }], null)];
  }

  private assistant(content: ContentBlock[], parentToolUseId: string | null): BrowserIncomingMessage {
    return {
      type: "assistant",
      message: {
        id: `antigravity-${randomUUID()}`,
        type: "message",
        role: "assistant",
        model: this.model(),
        content,
        stop_reason: null,
        // The context in use and its window, so the bridge's context meter follows the conversation from its first turn.
        usage: {
          input_tokens: this.contextUsed,
          output_tokens: 0,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
          ...(this.contextSize > 0 ? { context_window: this.contextSize } : {}),
        },
      },
      parent_tool_use_id: parentToolUseId,
      uuid: randomUUID(),
      session_id: this.sessionId(),
    } as unknown as BrowserIncomingMessage;
  }
}

/**
 * Map an Antigravity tool call to the Claude tool Takode renders for it, so it
 * gets the same block (terminal, file read, diff, task list, sub-agent). Tools
 * without a Claude counterpart keep their own name and raw input.
 */
export function mapAcpToolCall(
  acpName: string,
  kind: string,
  rawInput: Record<string, unknown>,
  content: Array<Record<string, unknown>>,
): MappedToolCall {
  const path = stringField(rawInput, "Path", "AbsolutePath", "TargetFile", "path", "file_path");
  const diff = content.find((item) => item.type === "diff");
  if (diff && typeof diff.path === "string") {
    const oldText = typeof diff.oldText === "string" ? diff.oldText : "";
    const newText = typeof diff.newText === "string" ? diff.newText : "";
    return oldText
      ? { name: "Edit", input: { file_path: diff.path, old_string: oldText, new_string: newText } }
      : { name: "Write", input: { file_path: diff.path, content: newText } };
  }
  switch (acpName) {
    case "run_command":
      return {
        name: "Bash",
        input: {
          command: stringField(rawInput, "CommandLine", "command"),
          ...(typeof rawInput.toolSummary === "string" ? { description: rawInput.toolSummary } : {}),
        },
      };
    case "read_file":
    case "view_file": {
      const start = numberField(rawInput, "StartLine");
      const end = numberField(rawInput, "EndLine");
      return {
        name: "Read",
        input: {
          file_path: path,
          ...(start !== undefined ? { offset: start } : {}),
          ...(end !== undefined && end >= (start ?? 1) ? { limit: end - (start ?? 1) + 1 } : {}),
        },
      };
    }
    case "search_web": {
      const domain = stringField(rawInput, "domain", "Domain");
      return {
        name: "WebSearch",
        input: { query: stringField(rawInput, "query", "Query"), ...(domain ? { allowed_domains: [domain] } : {}) },
      };
    }
    case "write_file":
      return { name: "Write", input: { file_path: path, content: stringField(rawInput, "Content", "CodeContent") } };
    case "edit_file":
      return {
        name: "Edit",
        input: {
          file_path: path,
          old_string: stringField(rawInput, "Target", "TargetContent"),
          new_string: stringField(rawInput, "Replacement", "ReplacementContent"),
        },
      };
    case "ask_question":
      // Shown like Claude's and Codex's questions, whose card the answer comes from.
      return { name: "AskUserQuestion", input: { questions: questionsFrom(rawInput.questions) } };
    case "update_steps":
      return { name: "TodoWrite", input: { todos: todosFromSteps(rawInput.steps) } };
    case "invoke_subagent":
      return {
        name: "Agent",
        input: {
          description: stringField(rawInput, "Role", "TypeName"),
          prompt: stringField(rawInput, "Prompt"),
          ...(typeof rawInput.TypeName === "string" ? { subagent_type: rawInput.TypeName } : {}),
        },
      };
  }
  if (kind === "execute" && typeof rawInput.CommandLine === "string") {
    return { name: "Bash", input: { command: rawInput.CommandLine } };
  }
  return { name: acpName || kind || "tool", input: rawInput };
}

/** Antigravity's `ask_question` questions in the shape of Claude's AskUserQuestion. */
function questionsFrom(
  questions: unknown,
): Array<{ question: string; options: Array<{ label: string; description: string }>; multiSelect: boolean }> {
  if (!Array.isArray(questions)) return [];
  return questions.filter(isRecord).map((q) => ({
    question: typeof q.question === "string" ? q.question : "",
    options: (Array.isArray(q.options) ? q.options : []).map((option) => ({ label: String(option), description: "" })),
    multiSelect: q.is_multi_select === true,
  }));
}

/** What a tool that reported nothing returned, so its result row is not blank. */
function emptyResultText(acpName: string): string {
  // Antigravity's sub-agents run in the background; the call only starts one.
  return acpName === "invoke_subagent" ? "Started in the background; it reports back to Antigravity when done." : "";
}

function todosFromSteps(steps: unknown): Array<{ content: string; status: string; activeForm: string }> {
  if (!Array.isArray(steps)) return [];
  return steps.filter(isRecord).map((step) => {
    const title = typeof step.title === "string" ? step.title : "";
    const status = step.status === "done" ? "completed" : step.status === "in_progress" ? "in_progress" : "pending";
    return { content: title, status, activeForm: title };
  });
}

/** The text a tool call reported as its result. */
function toolResultText(content: Array<Record<string, unknown>>, rawOutput: unknown): string {
  const parts: string[] = [];
  for (const item of content) {
    if (item.type === "content" && isRecord(item.content) && typeof item.content.text === "string") {
      parts.push(item.content.text);
    } else if (item.type === "diff" && typeof item.path === "string") {
      parts.push(`Updated ${item.path}`);
    }
  }
  if (parts.length > 0) return parts.join("\n");
  if (typeof rawOutput === "string") return rawOutput;
  if (isRecord(rawOutput) && Object.keys(rawOutput).length > 0) {
    return typeof rawOutput.output === "string" ? rawOutput.output : JSON.stringify(rawOutput);
  }
  return "";
}

function chunkText(update: AcpSessionUpdate): string {
  const content = update.content;
  return isRecord(content) && content.type === "text" && typeof content.text === "string" ? content.text : "";
}

function numberField(record: Record<string, unknown>, key: string): number | undefined {
  return typeof record[key] === "number" ? (record[key] as number) : undefined;
}

function stringField(record: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    if (typeof record[key] === "string") return record[key] as string;
  }
  return "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
