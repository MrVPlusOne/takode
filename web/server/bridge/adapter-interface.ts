import type { BrowserIncomingMessage, BrowserOutgoingMessage } from "../session-types.js";

type BrowserUserMessage = Extract<BrowserOutgoingMessage, { type: "user_message" }>;

export interface TurnStartFailureInfo {
  recoverable: boolean;
  message: string;
}

export type TurnSteerFailureInfo =
  | { kind: "no_active_turn"; expectedTurnId: string }
  | { kind: "active_turn_mismatch"; expectedTurnId: string; foundTurnId: string }
  | { kind: "other"; expectedTurnId: string; message: string };

/** Metadata updates adapters can emit as they initialize or reconnect. */
export interface AdapterSessionMeta {
  cliSessionId?: string;
  model?: string;
  cwd?: string;
}

/**
 * Shared backend adapter contract consumed by ws-bridge.
 * Adapters translate between backend protocols and Browser* messages.
 */
export interface BackendAdapter<TMeta extends AdapterSessionMeta = AdapterSessionMeta> {
  sendBrowserMessage(msg: BrowserOutgoingMessage): boolean;
  onBrowserMessage(cb: (msg: BrowserIncomingMessage) => void): void;
  onSessionMeta(cb: (meta: TMeta) => void): void;
  onDisconnect(cb: () => void): void;
  onInitError(cb: (error: string) => void): void;
  isConnected(): boolean;
  disconnect(): Promise<void>;
}

export interface TurnStartFailedAwareAdapter {
  onTurnStartFailed(cb: (msg: BrowserOutgoingMessage, info?: TurnStartFailureInfo) => void): void;
}

export interface TurnStartedAwareAdapter {
  onTurnStarted(cb: (turnId: string, source?: "local" | "codex_goal_continuation") => void): void;
}

export interface TurnSteeredAwareAdapter {
  onTurnSteered(cb: (turnId: string, pendingInputIds: string[], clientUserMessageId?: string) => void): void;
}

export interface TurnSteerFailedAwareAdapter {
  onTurnSteerFailed(
    cb: (pendingInputIds: string[], info?: TurnSteerFailureInfo, clientUserMessageId?: string) => void,
  ): void;
}

export interface CompactRequestedAwareAdapter {
  onCompactRequested(cb: () => void): void;
}

/** Claude adapter state that lets the bridge end a turn Claude never received. */
export interface ClaudeTurnAwareAdapter {
  hasTurnInFlight(): boolean;
  discardPendingUserMessages(): number;
  /** Take back prompts the running turn has not reached; absent where the backend keeps no queue of its own. */
  withdrawQueuedPrompts?(matches: (message: BrowserUserMessage) => boolean): Promise<BrowserUserMessage[]>;
}

/** A background task (shell command, subagent, workflow) whose end the agent is notified about. */
export interface BackgroundTaskInfo {
  taskId: string;
  description: string;
  /** When Takode first saw the task running. */
  startedAt: number;
  /** Its latest sign of life, such as output, when Takode sees one; its wait limit counts from the later of the two. */
  activeAt?: number;
  /**
   * How long the session said it expects the job to take (`takode run|exec --notify-after`): it counts
   * as a wait at least until then, however quiet, since the soft limit wakes the session at that time.
   */
  expectedMs?: number;
  /** A sub-agent (resumable after its process ends), a shell command, or another kind; absent when not reported. */
  kind?: import("../../shared/stopped-background-tasks.js").BackgroundTaskKind;
  /** It is an AI council the session called: its ID and the thread it was asked in. */
  council?: { id: string; threadKey: string };
  /** A sub-agent started by another sub-agent rather than by the session's own agent. */
  nested?: boolean;
  /** A sub-agent's Agent tool call, which its own messages in the history name as their parent. */
  toolUseId?: string;
}

export type { BackgroundTaskKind } from "../../shared/stopped-background-tasks.js";

/** The backend process's live background tasks, and when that set last changed (0 if never). */
export interface BackgroundTaskSnapshot {
  tasks: readonly BackgroundTaskInfo[];
  changedAt: number;
}

export interface BackgroundTaskAwareAdapter {
  getBackgroundTasks(): BackgroundTaskSnapshot;
  /**
   * Called whenever the set of live background tasks changes: `reported` when
   * the backend listed them, `process_ended` when they ended with its process.
   */
  onBackgroundTasksChanged(cb: (cause: "reported" | "process_ended") => void): void;
}

export interface PendingOutgoingAwareAdapter {
  drainPendingOutgoing(): BrowserOutgoingMessage[];
}

export interface CurrentTurnIdAwareAdapter {
  getCurrentTurnId(): string | null;
}

export interface RateLimitsAwareAdapter {
  getRateLimits(): {
    primary: { usedPercent: number; windowDurationMins: number; resetsAt: number } | null;
    secondary: { usedPercent: number; windowDurationMins: number; resetsAt: number } | null;
  } | null;
}
