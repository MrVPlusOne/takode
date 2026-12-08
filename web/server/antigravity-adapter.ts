/**
 * Antigravity adapter: drives `agy acp`, Antigravity's Agent Client Protocol
 * server (newline-delimited JSON-RPC over stdio), and presents it to the bridge
 * as a Claude-protocol adapter (see `usesSdkAdapter`): ACP updates become the
 * Claude-shaped messages of `antigravity-acp-translator.ts`, permission
 * requests become Takode permission prompts, and Takode's input becomes
 * `session/prompt` calls.
 *
 * Antigravity folds a prompt sent during a running turn into that turn (the
 * earlier `session/prompt` call returns at once), so one result closes the turn
 * once no prompt is outstanding.
 */
import { randomUUID } from "node:crypto";
import type { Readable, Writable } from "node:stream";
import type { EventEmitter } from "node:events";
import { serverWorkAdmission } from "./server-work-admission.js";
import { detectLongSleepBashCommand } from "./bridge/bash-sleep-policy.js";
import { listenForCompactions, overflowingRequestBytes } from "./antigravity-request-size.js";
import {
  AcpToClaudeTranslator,
  mapAcpToolCall,
  type AcpPromptUsage,
  type AcpSessionUpdate,
} from "./antigravity-acp-translator.js";
import {
  formatVsCodeSelectionPrompt,
  type BrowserIncomingMessage,
  type BrowserOutgoingMessage,
  type PermissionRequest,
  type VsCodeSelectionMetadata,
} from "./session-types.js";
import type { RecorderManager } from "./recorder.js";
import type { McpServerDetail } from "./mcp-types.js";
import type { ClaudeModelSwitchOutcome } from "./claude-sdk-adapter.js";
import type {
  BackendAdapter,
  ClaudeTurnAwareAdapter,
  PendingOutgoingAwareAdapter,
} from "./bridge/adapter-interface.js";

/** A started `agy acp` process: a local child or a process on a host's node. */
export type AcpProcess = EventEmitter & {
  stdin: Writable | null;
  stdout: Readable | null;
  stderr?: Readable | null;
  kill(signal?: NodeJS.Signals): boolean;
};

export interface AntigravityAdapterOptions {
  cwd: string;
  model?: string;
  /** Takode permission mode; `plan` and `acceptEdits` select Antigravity's own modes. */
  permissionMode?: string;
  /** Antigravity conversation to resume. */
  cliSessionId?: string;
  /** Takode's instructions, appended to Antigravity's system prompt of a new conversation. */
  instructions?: string;
  /** MCP servers Antigravity starts for the session (ACP stdio server entries). */
  mcpServers?: AcpMcpServer[];
  /** Start the Antigravity process. */
  start: () => AcpProcess;
  recorder?: RecorderManager | null;
  /** Called once when the process fails to start or ends unexpectedly (not on `disconnect()`). */
  onBackendExit?: (error: string) => void;
}

/** An MCP server in ACP's `session/new` shape. */
export interface AcpMcpServer {
  name: string;
  command: string;
  args: string[];
  env: Array<{ name: string; value: string }>;
}

export interface AntigravitySessionMeta {
  cliSessionId?: string;
  model?: string;
}

type TurnOutcome = { stopReason?: string; usage?: AcpPromptUsage; error?: string };

/** An `ask_question` waiting for the user's answer on Takode's question card. */
interface OpenQuestion {
  requestId: string;
  toolCallId: string;
  input: Record<string, unknown>;
}

interface PendingPermission {
  acpRequestId: string | number;
  options: Array<{ optionId: string; kind?: string }>;
}

/** How often a running tool call reports progress, so a long command is not taken for a stuck turn. */
const TOOL_PROGRESS_INTERVAL_MS = 30_000;
/** How long Antigravity may take to answer a setup call. */
const SETUP_CALL_TIMEOUT_MS = 120_000;
/** How often streamed reply or thinking text counts as turn activity (see `noteStreaming`). */
const STREAM_ACTIVITY_INTERVAL_MS = 10_000;

/** The start error for a conversation Antigravity no longer has; the launcher then moves on to a new one. */
export function missingConversationError(conversationId: string): string {
  return `Antigravity has no conversation ${conversationId}`;
}

export class AntigravityAdapter
  implements BackendAdapter<AntigravitySessionMeta>, PendingOutgoingAwareAdapter, ClaudeTurnAwareAdapter
{
  /** Settles true once Antigravity is ready for prompts, false if startup failed. */
  readonly started: Promise<boolean>;
  startError?: string;
  private settleStarted: (started: boolean) => void = () => {};
  private proc: AcpProcess | null = null;
  private acpSessionId = "";
  private model: string;
  /** Takode's permission mode for the session, kept current with mode changes. */
  private permissionMode: string | undefined;
  private connected = false;
  private nextRequestId = 1;
  private calls = new Map<number, { resolve: (result: any) => void; reject: (error: Error) => void }>();
  private pendingPermissions = new Map<string, PendingPermission>();
  private pendingOutgoing: BrowserOutgoingMessage[] = [];
  /** `session/prompt` calls Antigravity has not answered yet. */
  private outstandingPrompts = 0;
  /**
   * Antigravity ends its turn after `ask_question`; the user answers on Takode's
   * question card, like Claude's and Codex's questions, and the answer goes back
   * as the next prompt. The turn's result waits until then, so the session stays
   * in the turn the question belongs to.
   */
  private openQuestion: OpenQuestion | null = null;
  private heldOutcome: TurnOutcome | null = null;
  /** Questions already asked; Antigravity reports one running again when the answer arrives. */
  private askedQuestions = new Set<string>();
  /**
   * Input that arrived while a question waits for its card (herd events and other
   * injected input; the bridge answers the card from a person's reply). Antigravity
   * takes the next prompt as the answer, so these wait until the question is closed.
   */
  private afterQuestion: BrowserOutgoingMessage[] = [];
  /**
   * A `/compact` sent ahead of a turn's message, because the message would take the
   * conversation's next model request past Copilot's size limit (see
   * `antigravity-request-size.ts`). The message, and input arriving meanwhile, wait
   * for it: a prompt sent during the compaction would cut it short.
   */
  private compaction: { message: BrowserOutgoingMessage; text: string; waiting: BrowserOutgoingMessage[] } | null =
    null;
  /** A compaction the feed shows as running: Antigravity asked for its summary (see `listenForCompactions`). */
  private compactionShown = false;
  private readonly stopListening: () => void;
  private lastStreamActivityAt = 0;
  private progressTimer: ReturnType<typeof setInterval> | null = null;
  private readonly translator: AcpToClaudeTranslator;
  private browserMessageCb: ((msg: BrowserIncomingMessage) => void) | null = null;
  private sessionMetaCb: ((meta: AntigravitySessionMeta) => void) | null = null;
  private disconnectCb: (() => void) | null = null;
  private connectCb: (() => void) | null = null;
  private initErrorCb: ((error: string) => void) | null = null;
  private modelSwitchCb: ((outcome: ClaudeModelSwitchOutcome) => void) | null = null;

  constructor(
    private readonly sessionId: string,
    private readonly options: AntigravityAdapterOptions,
  ) {
    this.model = options.model ?? "";
    this.permissionMode = options.permissionMode;
    this.translator = new AcpToClaudeTranslator(
      () => this.acpSessionId,
      () => this.model,
      (options.mcpServers ?? []).map((server) => server.name),
    );
    this.started = new Promise((resolve) => {
      this.settleStarted = resolve;
    });
    // Antigravity compacts silently over ACP; the gateway sees its summary request and answer.
    this.stopListening = listenForCompactions(sessionId, {
      started: () => this.showCompactionStarted(),
      finished: (summary) => this.showCompactionFinished(summary),
    });
    this.initialize().catch((err) => {
      const error = err instanceof Error ? err.message : String(err);
      console.error(`[antigravity-adapter] Init failed for session ${sessionId}: ${error}`);
      this.startError = error;
      this.settleStarted(false);
      this.stopProcess();
      this.options.onBackendExit?.(error);
      this.initErrorCb?.(error);
    });
  }

  sendBrowserMessage(msg: BrowserOutgoingMessage): boolean {
    if (serverWorkAdmission.isStopping()) return false;
    if (!this.connected) {
      this.pendingOutgoing.push(msg);
      return false;
    }
    return this.dispatchOutgoing(msg);
  }

  onBrowserMessage(cb: (msg: BrowserIncomingMessage) => void): void {
    this.browserMessageCb = cb;
  }

  onSessionMeta(cb: (meta: AntigravitySessionMeta) => void): void {
    this.sessionMetaCb = cb;
  }

  onDisconnect(cb: () => void): void {
    this.disconnectCb = cb;
  }

  onConnect(cb: () => void): void {
    this.connectCb = cb;
  }

  onInitError(cb: (error: string) => void): void {
    this.initErrorCb = cb;
  }

  /** Called when Antigravity accepted or refused a model switch. */
  onModelSwitch(cb: (outcome: ClaudeModelSwitchOutcome) => void): void {
    this.modelSwitchCb = cb;
  }

  /** Antigravity compacts on its own; the bridge's compact requests do not apply. */
  onCompactRequested(_cb: () => void): void {}

  isConnected(): boolean {
    return this.connected;
  }

  hasTurnInFlight(): boolean {
    return this.outstandingPrompts > 0 || this.openQuestion !== null;
  }

  discardPendingUserMessages(): number {
    const kept = this.pendingOutgoing.filter((msg) => msg.type !== "user_message");
    const discarded = this.pendingOutgoing.length - kept.length;
    this.pendingOutgoing = kept;
    return discarded;
  }

  drainPendingOutgoing(): BrowserOutgoingMessage[] {
    return this.pendingOutgoing.splice(0);
  }

  async disconnect(): Promise<void> {
    this.stopListening();
    this.connected = false;
    this.outstandingPrompts = 0;
    this.clearQuestion();
    this.stopProgress();
    this.pendingPermissions.clear();
    this.stopProcess();
  }

  // ─── Startup ────────────────────────────────────────────────────────────────

  private async initialize(): Promise<void> {
    if (serverWorkAdmission.isStopping()) {
      this.settleStarted(false);
      return;
    }
    const proc = this.options.start();
    this.proc = proc;
    // A write racing the process's exit fails here; unhandled, it would end the server.
    proc.stdin?.on("error", (err: Error) =>
      console.warn(`[antigravity-adapter] Writing to Antigravity failed for ${this.sessionId}: ${err.message}`),
    );
    proc.once("error", (err: unknown) => {
      this.startError = err instanceof Error ? err.message : String(err);
      this.handleDisconnect(`Antigravity failed: ${this.startError}`);
    });
    proc.once("exit", (code: number | null, signal: string | null) => {
      // 127: the shell found no `agy` on the machine's PATH.
      const reason =
        code === 127
          ? "The Antigravity CLI (`agy`) is not installed on the session's machine"
          : `Antigravity exited (${signal ?? `code ${code}`})`;
      this.handleDisconnect(reason);
    });
    proc.stderr?.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf-8").trim();
      if (text) console.warn(`[antigravity-adapter] ${this.sessionId.slice(0, 8)} stderr: ${text.slice(0, 2000)}`);
    });
    this.readLines(proc);

    await this.call("initialize", {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    });
    const session = await this.openSession();
    this.acpSessionId = session.sessionId;
    const currentModel = session.models?.currentModelId;
    if (this.options.model && this.options.model !== currentModel) {
      await this.call("session/set_model", { sessionId: this.acpSessionId, modelId: this.options.model });
    } else if (!this.options.model && currentModel) {
      this.model = currentModel;
    }
    const mode = acpModeFor(this.options.permissionMode);
    if (mode !== session.modes?.currentModeId) {
      await this.call("session/set_mode", { sessionId: this.acpSessionId, modeId: mode });
    }

    this.sessionMetaCb?.({ cliSessionId: this.acpSessionId, model: this.model });
    this.emit({
      type: "session_init",
      session: {
        session_id: this.acpSessionId,
        model: this.model,
        cwd: this.options.cwd,
        tools: [],
        permissionMode: this.options.permissionMode || "default",
        mcp_servers: (this.options.mcpServers ?? []).map((server) => ({ name: server.name, status: "configured" })),
        agents: [],
        slash_commands: [],
        skills: [],
      },
    } as unknown as BrowserIncomingMessage);
    this.connected = true;
    this.settleStarted(true);
    console.log(
      `[antigravity-adapter] Session ${this.sessionId} ready (conversation ${this.acpSessionId}, model ${this.model || "default"})`,
    );
    this.connectCb?.();
    for (const msg of this.pendingOutgoing.splice(0)) this.dispatchOutgoing(msg);
  }

  /**
   * Resume the saved conversation, or start one with Takode's instructions. A
   * resume that fails fails the start, so the bridge tries again: a busy or slow
   * Antigravity must not cost the agent its conversation. Only a conversation
   * Antigravity no longer lists is given up (`missingConversationError`), which
   * the launcher reports as a lost conversation and starts afresh.
   */
  private async openSession(): Promise<{ sessionId: string; models?: any; modes?: any }> {
    const base = { cwd: this.options.cwd, mcpServers: this.options.mcpServers ?? [] };
    const conversationId = this.options.cliSessionId;
    if (conversationId) {
      try {
        const resumed = await this.call("session/resume", { ...base, sessionId: conversationId });
        return { ...resumed, sessionId: conversationId };
      } catch (err) {
        // agy 1.5.20 answers a missing conversation like a failed read (-32603), so its list decides.
        if (await this.conversationIsGone(conversationId)) throw new Error(missingConversationError(conversationId));
        throw err;
      }
    }
    return this.call("session/new", {
      ...base,
      ...(this.options.instructions
        ? { _meta: { antigravity: { systemPrompt: { append: this.options.instructions } } } }
        : {}),
    });
  }

  /** Whether Antigravity's list of saved conversations lacks `conversationId`; false when the list fails. */
  private async conversationIsGone(conversationId: string): Promise<boolean> {
    let cursor: string | undefined;
    try {
      do {
        const page = await this.call("session/list", cursor ? { cursor } : {});
        const sessions: Array<{ sessionId?: string }> = Array.isArray(page?.sessions) ? page.sessions : [];
        if (sessions.some((entry) => entry.sessionId === conversationId)) return false;
        cursor = typeof page?.nextCursor === "string" && page.nextCursor ? page.nextCursor : undefined;
      } while (cursor);
      return true;
    } catch {
      return false;
    }
  }

  // ─── Outgoing ───────────────────────────────────────────────────────────────

  private dispatchOutgoing(msg: BrowserOutgoingMessage): boolean {
    if (!this.connected) return false;
    switch (msg.type) {
      case "user_message": {
        if (this.openQuestion) {
          this.afterQuestion.push(msg);
          return true;
        }
        if (this.compaction) {
          this.compaction.waiting.push(msg);
          return true;
        }
        const { content, vscodeSelection } = msg as { content?: unknown; vscodeSelection?: VsCodeSelectionMetadata };
        const parts = [
          typeof content === "string" ? content : "",
          vscodeSelection ? formatVsCodeSelectionPrompt(vscodeSelection) : "",
        ].filter((part) => part.trim());
        if (parts.length > 0) this.promptAfterCompactingIfFull(msg, parts.join("\n\n"));
        // The bridge counts the turn as started; with nothing to send, it ends here.
        else if (!this.hasTurnInFlight()) for (const result of this.translator.finishTurn({})) this.emit(result);
        return true;
      }
      case "permission_response": {
        const response = msg as { request_id: string; behavior: string; updated_input?: Record<string, unknown> };
        if (response.request_id === this.openQuestion?.requestId) {
          this.answerQuestion(response.behavior === "allow" ? response.updated_input : undefined);
          this.releaseAfterQuestion();
          return true;
        }
        const pending = this.pendingPermissions.get(response.request_id);
        if (!pending) return true;
        this.pendingPermissions.delete(response.request_id);
        const wanted = response.behavior === "allow" ? "allow_once" : "reject_once";
        const option =
          pending.options.find((o) => o.kind === wanted) ??
          pending.options.find((o) => o.kind?.startsWith(response.behavior === "allow" ? "allow" : "reject"));
        this.respond(
          pending.acpRequestId,
          option
            ? { outcome: { outcome: "selected", optionId: option.optionId } }
            : { outcome: { outcome: "cancelled" } },
        );
        return true;
      }
      case "interrupt":
        if (this.openQuestion) {
          this.emit({
            type: "control_cancel_request",
            request_id: this.openQuestion.requestId,
          } as unknown as BrowserIncomingMessage);
          this.answerQuestion(undefined, "cancelled");
        }
        this.notify("session/cancel", { sessionId: this.acpSessionId });
        // ACP: a cancelled turn's open permission requests are answered as cancelled.
        for (const [requestId, pending] of this.pendingPermissions) {
          this.respond(pending.acpRequestId, { outcome: { outcome: "cancelled" } });
          this.emit({ type: "control_cancel_request", request_id: requestId } as unknown as BrowserIncomingMessage);
        }
        this.pendingPermissions.clear();
        this.releaseAfterQuestion();
        return true;
      case "set_permission_mode":
        this.permissionMode = (msg as { mode: string }).mode;
        this.call("session/set_mode", {
          sessionId: this.acpSessionId,
          modeId: acpModeFor((msg as { mode: string }).mode),
        }).catch((err) => console.error(`[antigravity-adapter] set_mode failed for ${this.sessionId}:`, err));
        return true;
      case "set_model": {
        const model = (msg as { model: string }).model;
        this.call("session/set_model", { sessionId: this.acpSessionId, modelId: model }).then(
          () => {
            this.model = model;
            this.modelSwitchCb?.({ model, accepted: true });
          },
          (err: Error) => {
            console.error(`[antigravity-adapter] set_model failed for ${this.sessionId}:`, err.message);
            this.modelSwitchCb?.({ model, accepted: false, error: err.message });
          },
        );
        return true;
      }
      // The Copilot gateway applies the session's effort to every request, so a change needs nothing here.
      case "set_claude_reasoning_effort":
        return true;
      // The servers Takode starts Antigravity with (Antigravity's own config also applies). agy reports
      // no connection state, so they show as configured rather than connected.
      case "mcp_get_status":
        this.emit({
          type: "mcp_status",
          servers: (this.options.mcpServers ?? []).map(
            (server): McpServerDetail => ({
              name: server.name,
              status: "configured",
              config: { type: "stdio", command: server.command, args: server.args },
              scope: "session",
            }),
          ),
        } as BrowserIncomingMessage);
        return true;
      case "mcp_toggle":
      case "mcp_reconnect":
      case "mcp_sign_in":
      case "mcp_sign_in_callback":
      case "mcp_set_servers":
        // Consumed: an unhandled message would be queued again on every reconnect.
        this.emit({
          type: "error",
          message: "Managing MCP servers from Takode is not supported for Antigravity sessions.",
        } as unknown as BrowserIncomingMessage);
        return true;
      default:
        return false;
    }
  }

  private prompt(text: string): void {
    // A question's answer continues the turn the question was asked in.
    if (this.outstandingPrompts === 0 && !this.heldOutcome) this.translator.startTurn();
    this.heldOutcome = null;
    this.outstandingPrompts++;
    this.startProgress();
    this.call("session/prompt", { sessionId: this.acpSessionId, prompt: [{ type: "text", text }] }).then(
      (result: { stopReason?: string; usage?: AcpPromptUsage }) => this.promptSettled(result ?? {}),
      (err: Error) => this.promptSettled({ error: err.message }),
    );
  }

  /**
   * Send a message, first compacting the conversation when the message starts a turn
   * and would take its next request past Copilot's limit. The compaction belongs to
   * the message's turn. Like Claude Code, the message goes on after the compaction
   * even when it failed or was interrupted.
   */
  private promptAfterCompactingIfFull(message: BrowserOutgoingMessage, text: string): void {
    const bytes = this.hasTurnInFlight() ? null : overflowingRequestBytes(this.sessionId, text);
    if (bytes === null) {
      this.prompt(text);
      return;
    }
    console.log(
      `[antigravity-adapter] Compacting session ${this.sessionId} before its next message: its next model request ` +
        `would be ${bytes} bytes, over Copilot's limit`,
    );
    this.compaction = { message, text, waiting: [] };
    this.translator.startTurn();
    this.outstandingPrompts++;
    this.startProgress();
    this.call("session/prompt", { sessionId: this.acpSessionId, prompt: [{ type: "text", text: "/compact" }] }).then(
      () => this.compactionSettled(),
      (err: Error) => this.compactionSettled(err.message),
    );
  }

  private compactionSettled(error?: string): void {
    const compaction = this.compaction;
    // Gone with the process: `clearQuestion` queued the message for the next one.
    if (!compaction) return;
    this.compaction = null;
    if (error) console.warn(`[antigravity-adapter] Compaction failed for session ${this.sessionId}: ${error}`);
    this.endShownCompaction(error);
    // Sent while the compaction's prompt still counts, so the message continues its turn.
    this.prompt(compaction.text);
    this.outstandingPrompts--;
    for (const waiting of compaction.waiting) this.dispatchOutgoing(waiting);
  }

  /** Show a compaction as Takode shows Claude's: compacting, then a marker with the summary. */
  private showCompactionStarted(): void {
    if (this.compactionShown || !this.hasTurnInFlight()) return;
    this.compactionShown = true;
    this.emit({ type: "status_change", status: "compacting" } as unknown as BrowserIncomingMessage);
  }

  private showCompactionFinished(summary: string): void {
    if (!this.compactionShown) return;
    this.compactionShown = false;
    this.emit({
      type: "user",
      message: { role: "user", content: summary || "Antigravity compacted the conversation." },
      parent_tool_use_id: null,
    } as unknown as BrowserIncomingMessage);
    this.emit({ type: "status_change", status: null } as unknown as BrowserIncomingMessage);
  }

  /** A compaction shown as running that ended without a summary (it failed, or the turn ended). */
  private endShownCompaction(error?: string): void {
    if (this.compactionShown) {
      this.showCompactionFinished(`Antigravity's compaction did not finish${error ? `: ${error}` : ""}.`);
    }
  }

  private promptSettled(outcome: { stopReason?: string; usage?: AcpPromptUsage; error?: string }): void {
    if (this.outstandingPrompts === 0) return;
    this.outstandingPrompts--;
    // A later prompt continues this turn.
    if (this.outstandingPrompts > 0) return;
    this.stopProgress();
    this.endShownCompaction(outcome.error);
    if (this.openQuestion) {
      this.heldOutcome = outcome;
      return;
    }
    for (const msg of this.translator.finishTurn(outcome)) this.emit(msg);
  }

  /** Ask the user an `ask_question` through Takode's question card. */
  private askQuestion(toolCallId: string, rawInput: Record<string, unknown>): void {
    const { input } = mapAcpToolCall("ask_question", "other", rawInput, []);
    const requestId = randomUUID();
    this.askedQuestions.add(toolCallId);
    this.openQuestion = { requestId, toolCallId, input };
    const questions = input.questions as Array<{ question: string }>;
    const request: PermissionRequest = {
      request_id: requestId,
      tool_name: "AskUserQuestion",
      input,
      tool_use_id: toolCallId,
      timestamp: Date.now(),
      ...(questions[0]?.question ? { description: questions[0].question } : {}),
    };
    this.emit({ type: "permission_request", request } as unknown as BrowserIncomingMessage);
  }

  /**
   * The question card was answered (`answers` from its `updated_input`), dismissed,
   * or the turn interrupted: close the question and continue or end the held turn.
   */
  private answerQuestion(updatedInput: Record<string, unknown> | undefined, stopReason?: string): void {
    const question = this.openQuestion;
    if (!question) return;
    this.openQuestion = null;
    const answers = (updatedInput?.answers ?? {}) as Record<string, string>;
    const questions = question.input.questions as Array<{ question: string }>;
    const lines = questions
      .map((q, index) => [q.question, answers[String(index)] ?? answers[q.question]] as const)
      .filter(([, answer]) => typeof answer === "string" && answer.trim());
    const answerText = lines.map(([q, answer]) => (questions.length > 1 ? `${q}: ${answer}` : answer)).join("\n");
    for (const msg of this.translator.closeToolCall(
      question.toolCallId,
      answerText ? `Answered: ${answerText}` : "Not answered",
    ))
      this.emit(msg);
    if (answerText && !stopReason) {
      this.prompt(answerText);
    } else {
      const held = this.heldOutcome;
      this.heldOutcome = null;
      if (held && this.outstandingPrompts === 0) {
        for (const msg of this.translator.finishTurn(stopReason ? { ...held, stopReason } : held)) this.emit(msg);
      }
    }
  }

  /** Send the input that waited for a question, once it is closed (after an interrupt's cancel, too). */
  private releaseAfterQuestion(): void {
    for (const waiting of this.afterQuestion.splice(0)) this.dispatchOutgoing(waiting);
  }

  private clearQuestion(): void {
    this.openQuestion = null;
    this.heldOutcome = null;
    // Input that waited for the question or a compaction goes to the next process with the rest of the queue.
    this.pendingOutgoing.push(...this.afterQuestion.splice(0));
    if (this.compaction) this.pendingOutgoing.push(this.compaction.message, ...this.compaction.waiting);
    this.compaction = null;
  }

  // ─── Incoming ───────────────────────────────────────────────────────────────

  private handleNotification(method: string, params: any): void {
    if (method !== "session/update" || !params?.update) return;
    const update = params.update as AcpSessionUpdate;
    // Updates after a turn's result (a cancelled command reporting its end) belong to that
    // turn; shown now they would open a turn no result ever closes. Context usage still counts.
    if (this.outstandingPrompts === 0 && update.sessionUpdate !== "usage_update") return;
    this.noteStreaming(update);
    for (const msg of this.translator.update(update)) this.emit(msg);
    const rawInput = (update.rawInput ?? update.args) as Record<string, unknown> | undefined;
    const id = update.toolCallId;
    if (
      update.name === "ask_question" &&
      rawInput &&
      typeof id === "string" &&
      // An early report may not carry the questions yet.
      Array.isArray(rawInput.questions) &&
      rawInput.questions.length > 0 &&
      !this.askedQuestions.has(id) &&
      !this.openQuestion
    ) {
      if (update.status !== "completed" && update.status !== "failed") this.askQuestion(id, rawInput);
    }
  }

  private handleRequest(id: string | number, method: string, params: any): void {
    if (method !== "session/request_permission") {
      this.respondError(id, -32601, `Takode does not provide ${method}`);
      return;
    }
    const requestId = randomUUID();
    const { messages, mapped, toolUseId } = this.translator.permissionToolCall(params?.toolCall ?? {});
    for (const msg of messages) this.emit(msg);
    const options: PendingPermission["options"] = Array.isArray(params?.options) ? params.options : [];
    // A sub-agent's tool call ids carry its id as a prefix.
    const separator = toolUseId.indexOf(":");
    const subagentId = separator > 0 ? toolUseId.slice(0, separator) : undefined;
    // Full access: Claude and Codex never ask then, so neither does Antigravity's session. A long
    // sleep of the session itself still goes to Takode, whose guard turns it away; sub-agents may sleep.
    const longSleep =
      !subagentId && mapped.name === "Bash" && detectLongSleepBashCommand(String(mapped.input.command ?? ""));
    if (this.permissionMode === "bypassPermissions" && !longSleep) {
      const allow = options.find((o) => o.kind === "allow_once") ?? options.find((o) => o.kind?.startsWith("allow"));
      if (allow) {
        this.respond(id, { outcome: { outcome: "selected", optionId: allow.optionId } });
        return;
      }
    }
    // Registered before the prompt goes out: the bridge may approve it synchronously (Full access).
    this.pendingPermissions.set(requestId, { acpRequestId: id, options });
    const request: PermissionRequest = {
      request_id: requestId,
      tool_name: mapped.name,
      input: mapped.input,
      tool_use_id: toolUseId || randomUUID(),
      timestamp: Date.now(),
      ...(subagentId ? { agent_id: subagentId } : {}),
      ...(typeof params?.toolCall?.title === "string" ? { description: params.toolCall.title } : {}),
    };
    this.emit({ type: "permission_request", request } as unknown as BrowserIncomingMessage);
  }

  // ─── JSON-RPC over stdio ────────────────────────────────────────────────────

  private readLines(proc: AcpProcess): void {
    let buffered = "";
    proc.stdout?.setEncoding("utf-8");
    proc.stdout?.on("data", (chunk: string) => {
      buffered += chunk;
      let newline = buffered.indexOf("\n");
      while (newline >= 0) {
        const line = buffered.slice(0, newline).trim();
        buffered = buffered.slice(newline + 1);
        if (line) this.handleLine(line);
        newline = buffered.indexOf("\n");
      }
    });
  }

  private handleLine(line: string): void {
    this.options.recorder?.record(this.sessionId, "in", line, "cli", "antigravity", this.options.cwd);
    let msg: any;
    try {
      msg = JSON.parse(line);
    } catch {
      console.warn(`[antigravity-adapter] Ignoring non-JSON output for ${this.sessionId}: ${line.slice(0, 200)}`);
      return;
    }
    if (typeof msg.method === "string") {
      if (msg.id !== undefined) this.handleRequest(msg.id, msg.method, msg.params);
      else this.handleNotification(msg.method, msg.params);
      return;
    }
    const call = typeof msg.id === "number" ? this.calls.get(msg.id) : undefined;
    if (!call) return;
    this.calls.delete(msg.id);
    if (msg.error) call.reject(new Error(msg.error.message ?? JSON.stringify(msg.error)));
    else call.resolve(msg.result);
  }

  private call(method: string, params: Record<string, unknown>): Promise<any> {
    const id = this.nextRequestId++;
    return new Promise((resolve, reject) => {
      // Prompts run as long as the turn; setup calls must answer.
      const timer =
        method === "session/prompt"
          ? null
          : setTimeout(() => {
              if (this.calls.delete(id)) reject(new Error(`Antigravity did not answer ${method}`));
            }, SETUP_CALL_TIMEOUT_MS);
      this.calls.set(id, {
        resolve: (result) => {
          if (timer) clearTimeout(timer);
          resolve(result);
        },
        reject: (error) => {
          if (timer) clearTimeout(timer);
          reject(error);
        },
      });
      this.write({ jsonrpc: "2.0", id, method, params });
    });
  }

  private notify(method: string, params: Record<string, unknown>): void {
    this.write({ jsonrpc: "2.0", method, params });
  }

  private respond(id: string | number, result: unknown): void {
    this.write({ jsonrpc: "2.0", id, result });
  }

  private respondError(id: string | number, code: number, message: string): void {
    this.write({ jsonrpc: "2.0", id, error: { code, message } });
  }

  private write(message: Record<string, unknown>): void {
    const line = JSON.stringify(message);
    this.options.recorder?.record(this.sessionId, "out", line, "cli", "antigravity", this.options.cwd);
    const stdin = this.proc?.stdin;
    if (stdin && !stdin.destroyed && stdin.writable) stdin.write(`${line}\n`);
  }

  // ─── Helpers ────────────────────────────────────────────────────────────────

  private emit(msg: BrowserIncomingMessage): void {
    this.browserMessageCb?.(msg);
  }

  /**
   * Antigravity streams its reply and thinking in pieces, which the translator
   * shows whole once a tool call or the turn's end closes them. Meanwhile the
   * bridge would see no output and take a long answer for a stuck turn, so the
   * pieces also go out as stream deltas now and then: the bridge counts those as
   * activity and never sends them to browsers.
   */
  private noteStreaming(update: AcpSessionUpdate): void {
    const kind = update.sessionUpdate;
    if (kind !== "agent_message_chunk" && kind !== "agent_thought_chunk") return;
    const now = Date.now();
    if (now - this.lastStreamActivityAt < STREAM_ACTIVITY_INTERVAL_MS) return;
    this.lastStreamActivityAt = now;
    const content = update.content as { text?: unknown } | undefined;
    const text = typeof content?.text === "string" ? content.text : "";
    this.emit({
      type: "stream_event",
      event: {
        type: "content_block_delta",
        index: 0,
        delta:
          kind === "agent_message_chunk" ? { type: "text_delta", text } : { type: "thinking_delta", thinking: text },
      },
      parent_tool_use_id: null,
      uuid: randomUUID(),
      session_id: this.acpSessionId,
    } as unknown as BrowserIncomingMessage);
  }

  private startProgress(): void {
    if (this.progressTimer) return;
    this.progressTimer = setInterval(() => {
      for (const call of this.translator.runningToolCalls()) {
        this.emit({
          type: "tool_progress",
          tool_use_id: call.id,
          tool_name: call.name,
          parent_tool_use_id: call.parentToolUseId,
          elapsed_time_seconds: call.elapsedSeconds,
          uuid: randomUUID(),
          session_id: this.acpSessionId,
        } as unknown as BrowserIncomingMessage);
      }
    }, TOOL_PROGRESS_INTERVAL_MS);
  }

  private stopProgress(): void {
    if (this.progressTimer) clearInterval(this.progressTimer);
    this.progressTimer = null;
  }

  private stopProcess(): void {
    const proc = this.proc;
    this.proc = null;
    try {
      proc?.stdin?.end();
      proc?.kill("SIGTERM");
    } catch {
      /* already gone */
    }
  }

  private handleDisconnect(error: string): void {
    for (const [, call] of this.calls) call.reject(new Error(error));
    this.calls.clear();
    if (!this.proc) return; // disconnect() ended it on purpose
    this.proc = null;
    const wasConnected = this.connected;
    this.connected = false;
    this.outstandingPrompts = 0;
    this.endShownCompaction(error);
    this.clearQuestion();
    this.stopProgress();
    this.pendingPermissions.clear();
    if (!wasConnected) this.startError ??= error;
    this.settleStarted(false);
    if (!wasConnected) return; // startup reports its own failure
    console.warn(`[antigravity-adapter] Session ${this.sessionId} lost Antigravity: ${error}`);
    this.options.onBackendExit?.(error);
    this.disconnectCb?.();
  }
}

/** Antigravity's mode for a Takode permission mode; Full access is Takode approving every request. */
export function acpModeFor(permissionMode: string | undefined): "default" | "accept-edits" | "plan" {
  if (permissionMode === "plan") return "plan";
  if (permissionMode === "acceptEdits") return "accept-edits";
  return "default";
}
