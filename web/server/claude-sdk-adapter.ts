import { serverWorkAdmission } from "./server-work-admission.js";
/**
 * Claude SDK Adapter
 *
 * Bridges between the Agent SDK's stdio transport (via @anthropic-ai/claude-agent-sdk)
 * and The Companion's BrowserIncomingMessage/BrowserOutgoingMessage types.
 *
 * This is the only supported Claude transport (see docs/claude-backend.md). Liveness
 * follows the process lifecycle; the bridge handles disconnect/relaunch and
 * generation-state edge cases above the adapter layer. Follows the same pattern as
 * CodexAdapter for consistency.
 */

import { randomUUID } from "node:crypto";
import type {
  EffortLevel,
  Options as SdkQueryOptions,
  PermissionMode as SdkPermissionMode,
  Query as SdkQuery,
} from "@anthropic-ai/claude-agent-sdk";
import { CLAUDE_POLICY_ENV, inheritedLaunchEnv, withNonInteractiveGitEditorEnv } from "./cli-launcher-env.js";
import { getEnrichedPath } from "./path-resolver.js";
import { recordClaudeModelCatalog } from "./claude-model-catalog.js";
import { CopilotWebTools } from "./claude-copilot-web-tools.js";
import { claudeLongSleepHook } from "./bridge/bash-sleep-policy.js";
import { claudeReadImageHook } from "./claude-read-image-hook.js";
import { claudeEmptySlackThreadHook } from "./slack-thread-read-hint.js";
import {
  formatVsCodeSelectionPrompt,
  type BrowserIncomingMessage,
  type BrowserOutgoingMessage,
  type PermissionRequest,
  type PermissionUpdate,
  type VsCodeSelectionMetadata,
} from "./session-types.js";
import type { RecorderManager } from "./recorder.js";
import { trafficStats } from "./traffic-stats.js";
import { ClaudeMcpManager, type ClaudeMcpQuery } from "./claude-mcp-manager.js";
import type {
  BackendAdapter,
  BackgroundTaskAwareAdapter,
  BackgroundTaskInfo,
  BackgroundTaskKind,
  BackgroundTaskSnapshot,
  CompactRequestedAwareAdapter,
  ClaudeTurnAwareAdapter,
  PendingOutgoingAwareAdapter,
} from "./bridge/adapter-interface.js";

/** The server an MCP control message from the browser is about. */
type McpTarget = { serverName: string };

/**
 * Claude Code retries a failed model request 10 times by default (about 3
 * minutes when the connection is refused) and clamps this setting to 15
 * (about 6 minutes; measured with 2.1.289). Its maximum lets most network
 * outages end inside the original turn, so Takode rarely has to send a hidden
 * continue. Any explicitly configured value wins.
 */
const CLAUDE_MAX_RETRIES_DEFAULT = "15";
/**
 * The longest `timeout` an agent may give a Bash call, foreground or
 * `run_in_background`. Claude Code caps it at 10 minutes, and a background
 * command at 2 hours, unless this is set (checked in 2.1.289), so a
 * `takode exec` build or evaluation running for hours could not be waited
 * for at all. Defaults stay as they are: 2 minutes in the foreground and 30
 * in the background unless the call asks for more. Any explicitly configured
 * value wins.
 */
const BASH_MAX_TIMEOUT_MS_DEFAULT = String(24 * 60 * 60_000);

// ─── Types ──────────────────────────────────────────────────────────────────────

export interface ClaudeSdkAdapterOptions {
  model?: string;
  cwd: string;
  permissionMode?: string;
  reasoningEffort?: string;
  betas?: string[];
  /**
   * Compact the conversation before it grows past this many tokens; Claude Code's own window when
   * unset. Read once when the process starts: a later flag-settings change does not move it.
   */
  autoCompactWindow?: number;
  cliSessionId?: string;
  /** When resuming, keep only conversation history through this assistant message UUID (Revert). */
  resumeSessionAt?: string;
  env?: Record<string, string | undefined>;
  /** Claude Code program to run; a bare `claude` for a remote host, which resolves it itself. */
  claudeBinary?: string;
  /**
   * Start the Claude process through a host's `takode node` (a registered
   * remote host, or this machine's own node) instead of as a child here.
   */
  spawnProcess?: (options: {
    command: string;
    args: string[];
    cwd?: string;
    env: Record<string, string | undefined>;
    signal: AbortSignal;
  }) => unknown;
  /**
   * `spawnProcess` hands over a Claude process a previous coordinator started,
   * still running under a host's node after a coordinator restart. Claude answers
   * the SDK's `initialize` with "Already initialized" and the permission
   * requests it is still waiting for, which the SDK then asks again.
   */
  reattach?: boolean;
  debugFile?: string;
  recorder?: RecorderManager | null;
  /** Plugin directories to pass to Claude Code */
  pluginDirs?: string[];
  /** Tools Claude may use without asking (`--allowedTools`). */
  allowedTools?: string[];
  /** The built-in tools Claude has at all; every one when unset. MCP servers' tools are unaffected. */
  tools?: string[];
  /** Companion instructions injected via appendSystemPrompt in the control init. */
  instructions?: string;
  /**
   * Called once when the Claude process fails to start or ends unexpectedly.
   * Not called for an intentional `disconnect()`. Lets the launcher keep its
   * lifecycle state truthful; the bridge's own failure callbacks are separate.
   */
  onBackendExit?: (error: string) => void;
}

export interface ClaudeSdkSessionMeta {
  cliSessionId?: string;
  model?: string;
  tools?: string[];
  permissionMode?: string;
}

/**
 * What the running Claude Code did with a model switch. It checks the model
 * with a small request first and keeps its current model when it refuses, for
 * example when the model needs a newer Claude Code or settings it was not
 * launched with.
 */
export type ClaudeModelSwitchOutcome =
  | {
      model: string;
      accepted: true;
      /** The model's context window as Claude Code counts it. */
      contextWindow?: number;
    }
  | { model: string; accepted: false; error: string };

type PermissionDecision =
  | { behavior: "allow"; updatedInput?: Record<string, unknown>; updatedPermissions?: PermissionUpdate[] }
  | { behavior: "deny"; message: string };

/** Options the Agent SDK passes to `canUseTool` (note the SDK's `toolUseID`/`agentID` casing). */
type CanUseToolOptions = {
  signal: AbortSignal;
  suggestions?: any[];
  description?: string;
  toolUseID?: string;
  agentID?: string;
};

type BrowserUserMessage = Extract<BrowserOutgoingMessage, { type: "user_message" }>;

/** The SDK has this call but leaves it out of its types. True when the prompt was still in Claude's queue. */
interface CancelableQueue {
  cancelAsyncMessage?: (uuid: string) => Promise<boolean>;
}

/** A prompt Claude has not run yet, with the message it came from. */
type UnconsumedPrompt = { uuid: string; source?: BrowserUserMessage };

/** Claude's own queue takes a prompt back only while it answers; past this, the interrupt goes out anyway. */
const WITHDRAW_PROMPT_TIMEOUT_MS = 1_000;

interface PendingPermission {
  resolve: (result: PermissionDecision) => void;
  reject: (err: Error) => void;
  requestId: string;
  toolName: string;
  /** Original tool input — used as updatedInput fallback when browser approves
   *  without providing modified input. The CLI's Zod schema requires updatedInput
   *  to be a Record matching the tool's input shape, not undefined or {}. */
  originalInput: Record<string, unknown>;
}

/** A user message on Claude's stream-json input. */
type ClaudeInputMessage = {
  type: "user";
  message: { role: "user"; content: Array<{ type: "text"; text: string }> };
  parent_tool_use_id: null;
  session_id: string;
  /** Claude lists it in the result of the turn that consumed this prompt (`user_message_uuids`). */
  uuid: string;
};

/**
 * Claude's input for the whole process lifetime: the SDK reads prompts from it
 * as they arrive, and ending it closes Claude's stdin.
 */
class PromptStream implements AsyncIterable<ClaudeInputMessage> {
  private queued: ClaudeInputMessage[] = [];
  private waiting: ((result: IteratorResult<ClaudeInputMessage>) => void) | null = null;
  private ended = false;

  push(msg: ClaudeInputMessage): void {
    if (this.ended) return;
    const waiting = this.waiting;
    this.waiting = null;
    if (waiting) waiting({ value: msg, done: false });
    else this.queued.push(msg);
  }

  end(): void {
    this.ended = true;
    const waiting = this.waiting;
    this.waiting = null;
    waiting?.({ value: undefined, done: true });
  }

  [Symbol.asyncIterator](): AsyncIterator<ClaudeInputMessage> {
    return {
      next: () => {
        const msg = this.queued.shift();
        if (msg) return Promise.resolve({ value: msg, done: false });
        if (this.ended) return Promise.resolve({ value: undefined, done: true });
        return new Promise((resolve) => {
          this.waiting = resolve;
        });
      },
    };
  }
}

// ─── Adapter ────────────────────────────────────────────────────────────────────

export class ClaudeSdkAdapter
  implements
    BackendAdapter<ClaudeSdkSessionMeta>,
    PendingOutgoingAwareAdapter,
    CompactRequestedAwareAdapter,
    ClaudeTurnAwareAdapter,
    BackgroundTaskAwareAdapter
{
  private sessionId: string;
  private options: ClaudeSdkAdapterOptions;
  /** The SDK query driving the Claude process; also its control channel. */
  private sdkQuery: SdkQuery | null = null;
  private prompts: Pick<PromptStream, "push" | "end"> | null = null;
  /** Settles true once the Claude process has spawned, false if startup failed. */
  readonly started: Promise<boolean>;
  /** Why the Claude process could not start, when the spawn reported it. */
  startError?: string;
  private settleStarted: (started: boolean) => void = () => {};
  private connected = false;
  private browserMessageCb: ((msg: BrowserIncomingMessage) => void) | null = null;
  private sessionMetaCb: ((meta: ClaudeSdkSessionMeta) => void) | null = null;
  private disconnectCb: (() => void) | null = null;
  private connectCb: (() => void) | null = null;
  private initErrorCb: ((error: string) => void) | null = null;
  private compactRequestedCb: (() => void) | null = null;
  private modelSwitchCb: ((outcome: ClaudeModelSwitchOutcome) => void) | null = null;
  private pendingPermissions = new Map<string, PendingPermission>();
  private pendingOutgoing: BrowserOutgoingMessage[] = [];
  /** True from handing Claude a prompt until its turn's result arrives. */
  private turnInFlight = false;
  /**
   * Prompts handed to Claude that no result has consumed yet, oldest first. Claude folds a prompt
   * sent mid-turn into that turn or runs it as its own turn afterwards; each result says which.
   */
  private unconsumedPrompts: UnconsumedPrompt[] = [];
  /** Cached MCP servers from the last session_init, used to respond to mcp_get_status. */
  private mcpManager: ClaudeMcpManager;
  /** Live background tasks of this Claude process, by task id (see `updateBackgroundTasks`). */
  private backgroundTasks = new Map<string, BackgroundTaskInfo>();
  private backgroundTasksChangedAt = 0;
  private backgroundTasksChangedCb: ((cause: "reported" | "process_ended") => void) | null = null;
  /** Sub-agents started by another sub-agent, from their `task_started`, which `background_tasks_changed` does not say. */
  private readonly nestedTaskIds = new Set<string>();
  /** Each task's starting tool call, from its `task_started`, which `background_tasks_changed` does not say. */
  private readonly taskToolUseIds = new Map<string, string>();
  /**
   * Sub-agents whose Agent call blocks the turn, which `background_tasks_changed` leaves
   * out, by task id: from `task_started` until they end, move to the background, or the
   * turn ends.
   */
  private readonly foregroundAgents = new Map<string, BackgroundTaskInfo>();

  constructor(sessionId: string, options: ClaudeSdkAdapterOptions) {
    this.sessionId = sessionId;
    this.options = options;
    this.mcpManager = new ClaudeMcpManager(
      () => this.sdkQuery as unknown as ClaudeMcpQuery | null,
      (msg) => this.emitBrowserMessage(msg),
      sessionId,
    );
    this.started = new Promise((resolve) => {
      this.settleStarted = resolve;
    });
    // Start initialization asynchronously
    this.initialize().catch((err) => {
      console.error(`[claude-sdk-adapter] Init failed for session ${sessionId}:`, err);
      const error = err instanceof Error ? err.message : String(err);
      this.settleStarted(false);
      this.options.onBackendExit?.(error);
      this.initErrorCb?.(error);
    });
  }

  // ─── Public interface (matches CodexAdapter) ────────────────────────────────

  /** Accept a message from the browser and send it to the CLI */
  /** `source` is the message a prompt was made from, which `withdrawQueuedPrompts` gives back. */
  sendBrowserMessage(msg: BrowserOutgoingMessage, source?: BrowserUserMessage): boolean {
    if (serverWorkAdmission.isStopping()) return false;
    if (!this.connected || !this.sdkQuery) {
      this.pendingOutgoing.push(msg);
      return false;
    }
    return this.dispatchOutgoing(msg, source);
  }

  onBrowserMessage(cb: (msg: BrowserIncomingMessage) => void): void {
    this.browserMessageCb = cb;
  }

  onSessionMeta(cb: (meta: ClaudeSdkSessionMeta) => void): void {
    this.sessionMetaCb = cb;
  }

  onDisconnect(cb: () => void): void {
    this.disconnectCb = cb;
  }

  /** Called once startup has made the adapter connected (see `isConnected`). */
  onConnect(cb: () => void): void {
    this.connectCb = cb;
  }

  onInitError(cb: (error: string) => void): void {
    this.initErrorCb = cb;
  }

  onCompactRequested(cb: () => void): void {
    this.compactRequestedCb = cb;
  }

  /** Called when the running Claude Code accepted or refused a `set_model`. */
  onModelSwitch(cb: (outcome: ClaudeModelSwitchOutcome) => void): void {
    this.modelSwitchCb = cb;
  }

  isConnected(): boolean {
    return this.connected;
  }

  /** The auto-compact window the process was launched with (the assistant's context limit), if any. */
  get autoCompactWindow(): number | undefined {
    return this.options.autoCompactWindow;
  }

  /** Whether this adapter took over a running Claude process (see `reattach`). */
  get reattached(): boolean {
    return !!this.options.reattach;
  }

  async disconnect(): Promise<void> {
    this.connected = false;
    this.turnInFlight = false;
    this.unconsumedPrompts = [];
    this.clearBackgroundTasks();
    try {
      // Ends Claude's input, then stops the process after a short grace period.
      this.mcpManager.dispose();
      this.sdkQuery?.close();
      this.prompts?.end();
    } catch {
      /* ignore */
    }
    // Reject any pending permissions
    for (const [, pending] of this.pendingPermissions) {
      pending.reject(new Error("Session disconnected"));
    }
    this.pendingPermissions.clear();
  }

  drainPendingOutgoing(): BrowserOutgoingMessage[] {
    return this.pendingOutgoing.splice(0);
  }

  /** Whether Claude has a prompt from Takode that has not produced a result yet. */
  hasTurnInFlight(): boolean {
    return this.turnInFlight;
  }

  getBackgroundTasks(): BackgroundTaskSnapshot {
    return { tasks: [...this.backgroundTasks.values()], changedAt: this.backgroundTasksChangedAt };
  }

  /** Sub-agents running in the foreground of the current turn, which {@link getBackgroundTasks} leaves out. */
  getForegroundAgents(): BackgroundTaskInfo[] {
    return [...this.foregroundAgents.values()];
  }

  onBackgroundTasksChanged(cb: (cause: "reported" | "process_ended") => void): void {
    this.backgroundTasksChangedCb = cb;
  }

  /** Drop user messages still waiting for the process to start; returns how many. */
  discardPendingUserMessages(): number {
    const kept = this.pendingOutgoing.filter((msg) => msg.type !== "user_message");
    const discarded = this.pendingOutgoing.length - kept.length;
    this.pendingOutgoing = kept;
    return discarded;
  }

  /**
   * Take back prompts sent while a turn runs, which Claude keeps in its own queue and would run as soon
   * as the turn is interrupted. Returns the messages of those it had not started on.
   */
  async withdrawQueuedPrompts(matches: (message: BrowserUserMessage) => boolean): Promise<BrowserUserMessage[]> {
    const query = this.sdkQuery as (SdkQuery & CancelableQueue) | null;
    if (!query?.cancelAsyncMessage) return [];
    const withdrawn: BrowserUserMessage[] = [];
    const requests = this.unconsumedPrompts.map(async ({ uuid, source }) => {
      if (!source || !matches(source) || !(await query.cancelAsyncMessage!(uuid))) return;
      this.unconsumedPrompts = this.unconsumedPrompts.filter((prompt) => prompt.uuid !== uuid);
      withdrawn.push(source);
    });
    const settled = Promise.allSettled(requests).then((results) => {
      for (const result of results) {
        if (result.status === "rejected")
          console.warn(`[claude-sdk-adapter] Could not take back a queued prompt:`, result.reason);
      }
    });
    await Promise.race([settled, new Promise((resolve) => setTimeout(resolve, WITHDRAW_PROMPT_TIMEOUT_MS))]);
    return withdrawn;
  }

  /**
   * A result, with how many prompts Claude still runs as turns of their own after it
   * (`prompts_waiting`), when Claude says which prompts the turn consumed. Without that, every
   * prompt counts as consumed, as before.
   */
  private withPromptsWaiting(result: any): any {
    const consumed: unknown = result.user_message_uuids;
    if (!Array.isArray(consumed)) {
      this.unconsumedPrompts = [];
      this.turnInFlight = false;
      return result;
    }
    this.unconsumedPrompts = this.unconsumedPrompts.filter((prompt) => !consumed.includes(prompt.uuid));
    this.turnInFlight = this.unconsumedPrompts.length > 0;
    return { ...result, prompts_waiting: this.unconsumedPrompts.length };
  }

  // ─── Initialization ─────────────────────────────────────────────────────────

  private async initialize(): Promise<void> {
    // Dynamic import keeps SDK loading off the server startup path.
    const sdk = await import("@anthropic-ai/claude-agent-sdk");
    if (serverWorkAdmission.isStopping()) {
      this.settleStarted(false);
      return;
    }

    // Merge process.env (inherits ANTHROPIC_BASE_URL, ANTHROPIC_AUTH_TOKEN from
    // claude.sh) with session-specific vars (COMPANION_SESSION_ID, etc.), minus
    // a parent Claude Code session's variables (see inheritedLaunchEnv).
    // Enrich PATH so the SDK can find the `claude` binary and companion skills
    // (e.g., quest CLI in ~/.companion/bin). Without this, SDK sessions can't
    // find binaries that aren't on the default system PATH.
    const mergedEnv: Record<string, string | undefined> = withNonInteractiveGitEditorEnv({
      CLAUDE_CODE_MAX_RETRIES: CLAUDE_MAX_RETRIES_DEFAULT,
      BASH_MAX_TIMEOUT_MS: BASH_MAX_TIMEOUT_MS_DEFAULT,
      ...inheritedLaunchEnv(process.env),
      ...(this.options.env || {}),
      // The environment variable rather than the `settings` option, which would replace a
      // launcher's own --settings (see the flag-settings overlay below).
      ...(this.options.autoCompactWindow
        ? { CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(this.options.autoCompactWindow) }
        : {}),
      ...CLAUDE_POLICY_ENV,
      PATH: getEnrichedPath({ serverId: this.options.env?.COMPANION_SERVER_ID }),
    });

    // Build the plugins list from pluginDirs
    const plugins = (this.options.pluginDirs ?? []).map((path) => ({ type: "local" as const, path }));
    const resuming = !!this.options.cliSessionId;
    // Claude on GitHub Copilot gets a working web search; others are unaffected.
    const copilotWebTools = new CopilotWebTools(mergedEnv);

    // NOTE: Always provide canUseTool, even in bypassPermissions mode.
    // The ws-bridge permission pipeline handles mode-based auto-approval
    // (including bypassPermissions) while still routing interactive tools
    // (ExitPlanMode, AskUserQuestion) to the browser for user interaction.
    // Without canUseTool, the CLI handles permissions internally and these
    // interactive tools fail silently — the user never sees the plan
    // approval dialog or question form.
    const queryOptions: SdkQueryOptions = {
      cwd: this.options.cwd,
      permissionMode: this.mapPermissionMode(this.options.permissionMode) as SdkQueryOptions["permissionMode"],
      env: mergedEnv,
      canUseTool: this.handleCanUseTool.bind(this) as unknown as SdkQueryOptions["canUseTool"],
      hooks: {
        ...copilotWebTools.hooks,
        PreToolUse: [...(copilotWebTools.hooks.PreToolUse ?? []), claudeLongSleepHook],
        PostToolUse: [...(copilotWebTools.hooks.PostToolUse ?? []), claudeEmptySlackThreadHook, claudeReadImageHook],
      },
      settingSources: ["user", "project", "local"],
      // query() starts from an empty system prompt unless told otherwise; keep
      // Claude Code's own prompt, with Takode's instructions appended.
      systemPrompt: {
        type: "preset",
        preset: "claude_code",
        // Claude Code otherwise records the conversation's first system prompt
        // and ignores the instructions of every later launch until compaction,
        // so a relaunched session would never get Takode's new instructions.
        snapshot: false,
        ...(this.options.instructions ? { append: this.options.instructions } : {}),
      },
      ...(plugins.length > 0 ? { plugins } : {}),
      ...(this.options.allowedTools?.length ? { allowedTools: this.options.allowedTools } : {}),
      ...(this.options.tools ? { tools: this.options.tools } : {}),
      // Otherwise Claude Code reads the model from settings.json (loaded via settingSources).
      ...(this.options.model ? { model: this.options.model } : {}),
      // Without a configured binary the SDK runs the Claude Code bundled with it.
      ...(this.options.claudeBinary ? { pathToClaudeCodeExecutable: this.options.claudeBinary } : {}),
      ...(this.options.spawnProcess
        ? { spawnClaudeCodeProcess: this.options.spawnProcess as SdkQueryOptions["spawnClaudeCodeProcess"] }
        : {}),
      ...(this.options.debugFile ? { debugFile: this.options.debugFile } : {}),
      ...(this.options.reasoningEffort ? { effort: this.options.reasoningEffort as SdkQueryOptions["effort"] } : {}),
      ...(this.options.betas?.length ? { betas: this.options.betas as SdkQueryOptions["betas"] } : {}),
      ...(resuming ? { resume: this.options.cliSessionId } : {}),
      // Revert: keep only the conversation through this assistant message.
      ...(resuming && this.options.resumeSessionAt ? { resumeSessionAt: this.options.resumeSessionAt } : {}),
    };

    console.log(
      `[claude-sdk-adapter] Creating session ${this.sessionId} with options:`,
      JSON.stringify({
        cwd: this.options.cwd,
        permissionMode: queryOptions.permissionMode,
        model: queryOptions.model ?? "(from settings.json)",
        reasoningEffort: this.options.reasoningEffort ?? null,
        betas: this.options.betas ?? [],
        settingSources: queryOptions.settingSources,
        plugins: plugins.map((p) => p.path),
        claudeBinary: this.options.claudeBinary ?? "(default)",
        debugFile: this.options.debugFile ?? null,
        appendSystemPrompt: this.options.instructions?.length ?? 0,
      }),
    );

    // Starts the process right away (the session passes `cwd` to the spawn
    // itself, so a remote host gets its own path); prompts follow on `prompts`.
    const prompts = new PromptStream();
    const sdkQuery = sdk.query({ prompt: prompts as AsyncIterable<any>, options: queryOptions });
    this.prompts = prompts;
    this.sdkQuery = sdkQuery;
    // Commits and PRs made in Takode sessions carry no Claude attribution
    // ("Co-Authored-By: Claude", "Generated with Claude Code"); Claude Code's
    // own instructions otherwise ask for it. This goes through the flag-settings
    // overlay rather than the `settings` option, which would become a second
    // --settings flag and replace a launcher's own (such as the Copilot
    // launcher's credentials) instead of merging with it.
    sdkQuery.applyFlagSettings({ attribution: { commit: "", pr: "" } }).catch((err: Error) => {
      console.error(`[claude-sdk-adapter] Turning off commit attribution failed for session ${this.sessionId}:`, err);
    });
    copilotWebTools.attach(sdkQuery).then(
      (copilot) => {
        if (copilot)
          console.log(`[claude-sdk-adapter] Session ${this.sessionId} runs on GitHub Copilot: web search added`);
      },
      (err: Error) => {
        console.error(`[claude-sdk-adapter] Copilot web tools setup failed for session ${this.sessionId}:`, err);
      },
    );

    this.connected = true;
    this.watchProcessStart();
    // A reattached process answers `initialize` with an error, so it reports no catalog.
    if (!this.options.reattach) this.recordModelCatalog();
    console.log(`[claude-sdk-adapter] Session ${this.sessionId} initialized${resuming ? " (resumed)" : ""}`);
    this.connectCb?.();

    // Flush pending outgoing messages
    for (const msg of this.pendingOutgoing.splice(0)) {
      this.dispatchOutgoing(msg);
    }

    void this.streamMessages(sdkQuery);
  }

  // ─── Message streaming ──────────────────────────────────────────────────────

  /**
   * Relay Claude's output for the life of the process. The query yields every
   * turn's messages and ends only once Claude's output closes (the process
   * exited or was killed), or throws when the process fails.
   */
  private async streamMessages(sdkQuery: AsyncIterable<unknown>): Promise<void> {
    try {
      for await (const msg of sdkQuery) {
        this.handleSdkMessage(msg);
      }
      if (this.connected) {
        console.warn(`[claude-sdk-adapter] Claude output ended for session ${this.sessionId}`);
      }
      this.handleDisconnect();
    } catch (err) {
      if (this.connected) {
        const errMsg = err instanceof Error ? `${err.message}\n${err.stack}` : String(err);
        console.error(`[claude-sdk-adapter] Stream error for session ${this.sessionId}: ${errMsg}`);
        this.handleDisconnect(err instanceof Error ? err.message : String(err));
      }
    }
  }

  // ─── SDK Message → BrowserIncomingMessage translation ───────────────────────

  private handleSdkMessage(msg: any): void {
    if (!msg || typeof msg.type !== "string") return;

    // Record raw incoming message
    const raw = JSON.stringify(msg);
    this.options.recorder?.record(this.sessionId, "in", raw, "cli", "claude-sdk", this.options.cwd);
    trafficStats.record({
      sessionId: this.sessionId,
      channel: "cli",
      direction: "in",
      messageType: typeof msg.subtype === "string" && msg.subtype ? `${msg.type}.${msg.subtype}` : msg.type,
      payloadBytes: Buffer.byteLength(raw, "utf-8"),
    });

    switch (msg.type) {
      case "system": {
        if (msg.subtype === "init") {
          // Extract session metadata
          const meta: ClaudeSdkSessionMeta = {
            cliSessionId: msg.session_id,
            model: msg.model,
            tools: msg.tools,
            permissionMode: msg.permissionMode,
          };
          this.sessionMetaCb?.(meta);

          // Shown until the first live status answer.
          this.mcpManager.seed(msg.mcp_servers || []);

          // Forward as session_init
          this.emitBrowserMessage({
            type: "session_init",
            session: {
              session_id: msg.session_id,
              model: msg.model,
              cwd: msg.cwd || this.options.cwd,
              tools: msg.tools || [],
              permissionMode: msg.permissionMode || "default",
              claude_code_version: msg.claude_code_version,
              mcp_servers: msg.mcp_servers || [],
              agents: msg.agents || [],
              slash_commands: msg.slash_commands || [],
              skills: msg.skills || [],
            },
          } as any);
        } else if (msg.subtype === "status") {
          this.emitBrowserMessage({
            type: "status_change",
            status: msg.status || "idle",
          } as any);
        } else if (msg.subtype === "task_notification") {
          this.foregroundAgents.delete(msg.task_id);
          this.taskToolUseIds.delete(msg.task_id);
          // Forward background agent completion notifications so the bridge
          // can persist them and the browser can show sub-agent chip state.
          this.emitBrowserMessage({
            type: "task_notification",
            task_id: msg.task_id,
            tool_use_id: msg.tool_use_id,
            status: msg.status,
            output_file: msg.output_file,
            summary: msg.summary,
          } as any);
        } else if (msg.subtype === "task_started") {
          if (typeof msg.spawn_depth === "number" && msg.spawn_depth > 1) this.nestedTaskIds.add(msg.task_id);
          this.taskStarted(msg);
        } else if (msg.subtype === "task_updated") {
          const patch = msg.patch ?? {};
          if (patch.is_backgrounded || (patch.status && patch.status !== "running" && patch.status !== "pending")) {
            this.foregroundAgents.delete(msg.task_id);
          }
        } else if (msg.subtype === "background_tasks_changed") {
          this.updateBackgroundTasks(msg.tasks);
        } else if (msg.subtype === "compact_boundary") {
          // Forward compaction boundary markers so the bridge can track
          // compaction state for SDK sessions.
          this.emitBrowserMessage(msg as BrowserIncomingMessage);
        } else if (msg.subtype === "api_retry") {
          // Claude retries failed model requests itself; the bridge uses these
          // to show that a turn is waiting for the network.
          this.emitBrowserMessage(msg as BrowserIncomingMessage);
        } else if (msg.subtype === "model_refusal_fallback" || msg.subtype === "model_refusal_no_fallback") {
          // The model's safeguards refused a request (`bridge/claude-safeguard-fallback.ts`).
          this.emitBrowserMessage(msg as BrowserIncomingMessage);
        }
        break;
      }

      case "result":
        if (isTaskBookkeepingResult(msg)) break;
        // A turn's foreground calls end with it, whatever their own end said.
        this.foregroundAgents.clear();
        this.emitBrowserMessage(this.withPromptsWaiting(msg) as BrowserIncomingMessage);
        break;

      case "assistant":
      case "stream_event":
      case "tool_progress":
      case "tool_use_summary":
      case "keep_alive":
        // These types match directly between SDK and our protocol
        this.emitBrowserMessage(msg as BrowserIncomingMessage);
        break;

      default:
        // Forward unknown types as-is — the browser can handle or ignore them
        this.emitBrowserMessage(msg as BrowserIncomingMessage);
        break;
    }
  }

  // ─── Permission bridging ────────────────────────────────────────────────────

  /** Called by the Agent SDK when a tool needs permission */
  private handleCanUseTool(
    toolName: string,
    input: Record<string, unknown>,
    options: CanUseToolOptions,
  ): Promise<PermissionDecision> {
    return this.requestPermission(randomUUID(), toolName, input, options);
  }

  private async requestPermission(
    requestId: string,
    toolName: string,
    input: Record<string, unknown>,
    options: CanUseToolOptions,
  ): Promise<PermissionDecision> {
    const toolUseId = options.toolUseID || randomUUID();

    // Create a permission request and emit it to the browser
    const permRequest: PermissionRequest = {
      request_id: requestId,
      tool_name: toolName,
      input,
      tool_use_id: toolUseId,
      timestamp: Date.now(),
      ...(options.description ? { description: options.description } : {}),
      ...(options.agentID ? { agent_id: options.agentID } : {}),
      ...(options.suggestions ? { permission_suggestions: options.suggestions } : {}),
    };

    // Wait for the browser/server to respond.
    // IMPORTANT: Register the pending promise BEFORE emitting the permission
    // request. The server may auto-approve mode-based permissions (Write in
    // acceptEdits mode) synchronously within the emitBrowserMessage call chain,
    // which calls sendBrowserMessage → dispatchOutgoing → pendingPermissions.get().
    // If the promise isn't registered yet, the approval is silently dropped and
    // the tool hangs until the SDK's abort signal fires (~3.5 minutes).
    return new Promise((resolve) => {
      this.pendingPermissions.set(requestId, {
        resolve,
        reject: (err: Error) => {
          // On unexpected errors, resolve with deny (never reject — rejected promises
          // confuse the SDK's retry logic and cause the session to loop through
          // alternative approaches without permission).
          resolve({ behavior: "deny", message: err.message || "Permission request failed" });
        },
        requestId,
        toolName,
        originalInput: input,
      });

      // Handle abort signal — resolve with deny, don't reject
      options.signal.addEventListener(
        "abort",
        () => {
          // Claude withdrew the request (e.g. the turn was interrupted); let the
          // bridge retire its pending banner like any other cancelled request.
          if (this.pendingPermissions.delete(requestId)) {
            this.emitBrowserMessage({ type: "control_cancel_request", request_id: requestId } as any);
          }
          resolve({ behavior: "deny", message: "Permission request aborted" });
        },
        { once: true },
      );

      // Now emit the permission request — this may trigger synchronous auto-approval
      this.emitBrowserMessage({
        type: "permission_request",
        request: permRequest,
      } as any);
    });
  }

  // ─── Outgoing message dispatch ──────────────────────────────────────────────

  private dispatchOutgoing(msg: BrowserOutgoingMessage, source?: BrowserUserMessage): boolean {
    if (serverWorkAdmission.isStopping()) return false;
    if (!this.sdkQuery || !this.prompts || !this.connected) return false;

    const msgType = (msg as any).type;
    trafficStats.record({
      sessionId: this.sessionId,
      channel: "cli",
      direction: "out",
      messageType: typeof msgType === "string" && msgType ? msgType : "unknown",
      payloadBytes: Buffer.byteLength(JSON.stringify(msg), "utf-8"),
    });

    switch (msgType) {
      case "user_message": {
        const content = (msg as any).content;
        const vscodeSelection = (msg as any).vscodeSelection as VsCodeSelectionMetadata | undefined;
        const selectionText = vscodeSelection ? formatVsCodeSelectionPrompt(vscodeSelection) : null;
        if (!content && !selectionText) return true;

        // /compact interception is handled by ws-bridge.routeBrowserMessage
        // before timestamp tagging. The adapter just forwards it to the CLI.
        // Raw image payloads are rejected by routeBrowserMessage's ingress
        // guard before reaching this adapter -- no image handling needed here.

        // A VSCode selection rides along as a second text block so the model
        // sees both the user text and the selection hint.
        const blocks: Array<{ type: "text"; text: string }> = [{ type: "text", text: content }];
        if (selectionText) blocks.push({ type: "text", text: selectionText });
        this.turnInFlight = true;
        const uuid = randomUUID();
        this.unconsumedPrompts.push({ uuid, source });
        this.prompts.push({
          type: "user",
          message: { role: "user", content: blocks },
          parent_tool_use_id: null,
          session_id: "",
          uuid,
        });
        return true;
      }

      case "permission_response": {
        const requestId = (msg as any).request_id;
        const behavior = (msg as any).behavior;
        const pending = this.pendingPermissions.get(requestId);
        if (pending) {
          this.pendingPermissions.delete(requestId);
          if (behavior === "allow") {
            const updatedInput = (msg as any).updated_input;
            const updatedPermissions = (msg as any).updated_permissions as PermissionUpdate[] | undefined;
            // Always provide updatedInput — the CLI's Zod schema requires a Record,
            // not undefined. Use browser-provided input if non-empty, otherwise fall
            // back to the original tool input from the permission request.
            pending.resolve({
              behavior: "allow",
              updatedInput: updatedInput && Object.keys(updatedInput).length > 0 ? updatedInput : pending.originalInput,
              // Chosen "Always allow" suggestions persist as Claude permission rules.
              ...(updatedPermissions?.length ? { updatedPermissions } : {}),
            });
          } else {
            pending.resolve({
              behavior: "deny",
              message: (msg as any).message || "Denied by user",
            });
          }
        }
        return true;
      }

      case "interrupt": {
        // Sends a control_request {subtype:"interrupt"} to the CLI process.
        this.sdkQuery.interrupt().catch((err: Error) => {
          console.error(`[claude-sdk-adapter] Interrupt failed for session ${this.sessionId}:`, err);
        });
        console.log(`[claude-sdk-adapter] Interrupt sent for session ${this.sessionId}`);
        return true;
      }

      case "set_permission_mode": {
        // The CLI's own mode decides which tool calls reach canUseTool at all:
        // bypassPermissions never asks, and auto lets Claude's classifier approve
        // safe actions itself. A server-only change would leave the CLI in its old
        // mode, so forward it.
        const mode = (this.mapPermissionMode((msg as any).mode) ?? "default") as SdkPermissionMode;
        this.sdkQuery.setPermissionMode(mode).catch((err: Error) => {
          console.error(`[claude-sdk-adapter] setPermissionMode failed for session ${this.sessionId}:`, err);
        });
        console.log(`[claude-sdk-adapter] Permission mode changed to "${mode}" for session ${this.sessionId}`);
        return true;
      }

      case "set_model":
        void this.switchModel(this.sdkQuery, (msg as { model: string }).model);
        return true;

      case "set_claude_reasoning_effort": {
        // Effort set through the flag-settings layer replaces the process's
        // live effort, including one passed as --effort at launch; null
        // returns to Claude's default.
        const effortLevel = ((msg as { effort: string }).effort || null) as EffortLevel | null;
        this.sdkQuery.applyFlagSettings({ effortLevel }).catch((err: Error) => {
          console.error(`[claude-sdk-adapter] Effort change failed for session ${this.sessionId}:`, err);
        });
        return true;
      }

      case "mcp_get_status":
        void this.mcpManager.handleGetStatus();
        return true;

      case "mcp_toggle":
        void this.mcpManager.handleToggle((msg as McpTarget).serverName, (msg as { enabled: boolean }).enabled);
        return true;

      case "mcp_reconnect":
        void this.mcpManager.handleReconnect((msg as McpTarget).serverName);
        return true;

      case "mcp_sign_in":
        void this.mcpManager.handleSignIn((msg as McpTarget).serverName);
        return true;

      case "mcp_sign_in_callback":
        void this.mcpManager.handleSignInCallback(
          (msg as McpTarget).serverName,
          (msg as { callbackUrl: string }).callbackUrl,
        );
        return true;

      case "mcp_set_servers":
        // Consume rather than return false: an unhandled message would be
        // re-queued and replayed on every reconnect.
        this.emitBrowserMessage({
          type: "error",
          message: "Adding MCP servers from Takode is not supported for Claude sessions.",
        });
        return true;

      default:
        console.log(`[claude-sdk-adapter] Unhandled outgoing message type: ${msgType}`);
        return false;
    }
  }

  // ─── Helpers ────────────────────────────────────────────────────────────────

  private emitBrowserMessage(msg: BrowserIncomingMessage): void {
    // Don't record here — the bridge's broadcastToBrowsers records the
    // sequenced message after assigning a seq number. Recording in both
    // places doubles every entry in the recording file (one without seq
    // from here, one with seq from the bridge).
    this.browserMessageCb?.(msg);
  }

  /**
   * Settle `started` from the spawned Claude process. The SDK reports a missing
   * or unlaunchable executable only through the process `error` event, after
   * session creation has already returned.
   */
  private watchProcessStart(): void {
    // The SDK's internal process transport; not a public contract.
    const proc = (this.sdkQuery as any)?.transport?.process;
    if (typeof proc?.once !== "function") {
      // SDK internals changed: startup cannot be observed, so keep treating the
      // created session as started. Later failures still arrive as disconnects.
      console.warn(`[claude-sdk-adapter] Cannot observe Claude process startup for session ${this.sessionId}`);
      this.settleStarted(true);
      return;
    }
    proc.once("spawn", () => this.settleStarted(true));
    proc.once("error", (err: unknown) => {
      this.startError = err instanceof Error ? err.message : String(err);
      this.settleStarted(false);
    });
  }

  /** Record the CLI's model catalog once initialization completes, so model menus list what this CLI offers. */
  private recordModelCatalog(): void {
    const query = this.sdkQuery;
    if (typeof query?.supportedModels !== "function") return;
    query.supportedModels().then(recordClaudeModelCatalog, (err: unknown) => {
      console.warn(
        `[claude-sdk-adapter] Could not read the model catalog for session ${this.sessionId}:`,
        err instanceof Error ? err.message : err,
      );
    });
  }

  /**
   * Switch the running Claude Code to `model` and report the outcome. On
   * success the context window comes from Claude Code itself (the summary
   * answer makes no model request), since the model name doesn't tell it.
   */
  private async switchModel(query: SdkQuery, model: string): Promise<void> {
    try {
      await query.setModel(model);
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      console.error(
        `[claude-sdk-adapter] Claude Code refused model "${model}" for session ${this.sessionId}: ${error}`,
      );
      this.modelSwitchCb?.({ model, accepted: false, error });
      return;
    }
    console.log(`[claude-sdk-adapter] Model changed to "${model}" for session ${this.sessionId}`);
    let contextWindow: number | undefined;
    try {
      const usage = await query.getContextUsage({ detail: "summary" });
      if (usage?.rawMaxTokens > 0) contextWindow = usage.rawMaxTokens;
    } catch (err) {
      console.warn(
        `[claude-sdk-adapter] Could not read the context window of "${model}" for session ${this.sessionId}:`,
        err instanceof Error ? err.message : err,
      );
    }
    this.modelSwitchCb?.({ model, accepted: true, contextWindow });
  }

  /**
   * Replace the live background task set with Claude's `background_tasks_changed`
   * level signal, which lists every live task after each change. The level is
   * per process, so a new adapter starts empty. Ambient tasks (watchers,
   * housekeeping) are not work the agent waits on and are left out.
   */
  private updateBackgroundTasks(tasks: unknown): void {
    if (!Array.isArray(tasks)) return;
    const now = Date.now();
    const next = new Map<string, BackgroundTaskInfo>();
    for (const task of tasks) {
      if (typeof task?.task_id !== "string" || task.ambient) continue;
      next.set(
        task.task_id,
        this.backgroundTasks.get(task.task_id) ?? {
          taskId: task.task_id,
          description: typeof task.description === "string" ? task.description : "",
          startedAt: now,
          kind: backgroundTaskKind(task.task_type),
          ...(this.nestedTaskIds.has(task.task_id) ? { nested: true } : {}),
          ...(this.taskToolUseIds.has(task.task_id) ? { toolUseId: this.taskToolUseIds.get(task.task_id) } : {}),
        },
      );
    }
    const changed =
      next.size !== this.backgroundTasks.size || [...next.keys()].some((id) => !this.backgroundTasks.has(id));
    this.backgroundTasks = next;
    if (changed) {
      this.backgroundTasksChangedAt = now;
      this.backgroundTasksChangedCb?.("reported");
    }
  }

  /** Remember a task's tool call, and a sub-agent that runs in the foreground. */
  private taskStarted(msg: {
    task_id: string;
    tool_use_id?: string;
    description?: string;
    task_type?: string;
    is_backgrounded?: boolean;
  }): void {
    if (typeof msg.tool_use_id === "string") this.taskToolUseIds.set(msg.task_id, msg.tool_use_id);
    if (msg.task_type !== "local_agent" || msg.is_backgrounded !== false) return;
    this.foregroundAgents.set(msg.task_id, {
      taskId: msg.task_id,
      description: typeof msg.description === "string" ? msg.description : "",
      startedAt: Date.now(),
      kind: "agent",
      ...(this.nestedTaskIds.has(msg.task_id) ? { nested: true } : {}),
      ...(typeof msg.tool_use_id === "string" ? { toolUseId: msg.tool_use_id } : {}),
    });
  }

  /** The process is gone, and its background tasks with it. */
  private clearBackgroundTasks(): void {
    this.foregroundAgents.clear();
    this.taskToolUseIds.clear();
    if (this.backgroundTasks.size === 0) return;
    this.backgroundTasks.clear();
    this.nestedTaskIds.clear();
    this.backgroundTasksChangedAt = Date.now();
    this.backgroundTasksChangedCb?.("process_ended");
  }

  private handleDisconnect(error = "Claude process ended"): void {
    if (!this.connected) return;
    this.connected = false;
    this.turnInFlight = false;
    this.unconsumedPrompts = [];
    this.clearBackgroundTasks();
    this.settleStarted(false);
    // Reject pending permissions
    for (const [, pending] of this.pendingPermissions) {
      pending.reject(new Error("Session disconnected"));
    }
    this.pendingPermissions.clear();
    this.options.onBackendExit?.(error);
    this.disconnectCb?.();
  }

  private mapPermissionMode(mode?: string): string | undefined {
    switch (mode) {
      case "default":
      case "bypassPermissions":
      case "acceptEdits":
      case "plan":
      case "auto":
      case "delegate":
      case "dontAsk":
        return mode;
      default:
        return "default";
    }
  }
}

/** What kind of background task Claude's `task_type` names. */
function backgroundTaskKind(taskType: unknown): BackgroundTaskKind {
  if (taskType === "local_agent") return "agent";
  if (taskType === "local_bash") return "shell";
  return "other";
}

/**
 * Whether a result ends no turn. A resumed Claude process first records the
 * background tasks that ended with the process before it, and reports that as
 * a result although it asked the model nothing. Counted as a turn's end, it
 * would end the turn of the message waiting behind it, whose real work follows.
 */
function isTaskBookkeepingResult(msg: any): boolean {
  return msg.origin?.kind === "task-notification" && msg.subtype === "success" && msg.num_turns === 0 && !msg.result;
}
