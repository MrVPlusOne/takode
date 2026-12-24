import { openTurnStartedAt } from "../remote-host/host-restart-gate.js";
import { serverWorkAdmission } from "../server-work-admission.js";
import { sessionTag } from "../session-tag.js";
import { handleClaudeNetworkWaitMessage } from "./claude-network-wait.js";
import { type ClaudeUploadGuardDeps, handleClaudeUploadGuardMessage } from "./claude-upload-guard.js";
import { handleClaudeRequestCutMessage } from "./claude-request-cut.js";
import {
  handleClaudeSafeguardMessage,
  handleClaudeSafeguardModelSwitch,
  type ClaudeSafeguardDeps,
} from "./claude-safeguard-fallback.js";
import { browserSessionInitState } from "../session-types.js";
import type { BackgroundTaskInfo } from "./adapter-interface.js";
import type { ClaudeModelSwitchOutcome } from "../claude-sdk-adapter.js";
import type { FinishedBackgroundTask } from "../../shared/stopped-background-tasks.js";

export interface ClaudeSdkAdapterLifecycleDeps {
  getOrCreateSession: (sessionId: string, backendType: SdkAdapterBackend) => any;
  getLauncherSessionInfo: (sessionId: string) => any;
  onOrchestratorTurnEnd: (sessionId: string) => void;
  touchActivity: (sessionId: string) => void;
  clearOptimisticRunningTimer: (session: any, reason: string) => void;
  hasPendingForceCompact: (session: any) => boolean;
  broadcastToBrowsers: (session: any, msg: Record<string, unknown>) => void;
  handleSdkBrowserMessage: (session: any, msg: any) => boolean;
  refreshGitInfoThenRecomputeDiff: (session: any, options: { notifyPoller: boolean }) => void;
  persistSession: (session: any) => void;
  handleSdkPermissionRequest: (session: any, request: any) => void;
  setCliSessionId: (sessionId: string, cliSessionId: string) => void;
  markTurnInterrupted: (session: any, source: "user" | "leader" | "system") => void;
  setGenerating: (session: any, generating: boolean, reason: string) => void;
  requestCliRelaunch?: (sessionId: string) => void;
  isCurrentSession: (sessionId: string, session: any) => boolean;
  onSessionActivityStateChanged: (sessionId: string, reason: string) => void;
  /** Republish the session's status row, e.g. when its background jobs change. */
  invalidateSessionNavigation?: (sessionId: string) => void;
  /**
   * Tell the new backend what Takode rebuilt for the session before any other
   * input, then run `then`; false when there is nothing to tell.
   */
  deliverSessionRecoveryNotice?: (session: any, then: () => void) => boolean;
  /** The session's Claude process listed every background task it runs now. */
  backgroundTasksReported?: (sessionId: string, tasks: readonly BackgroundTaskInfo[]) => void;
  /** A command or sub-agent finished; Claude goes on to read a background one's result. */
  backgroundTaskFinished?: (sessionId: string, taskId: string, task: FinishedBackgroundTask) => void;
  /** Claude's next model request carries every background result it had until now; true when there was one. */
  backgroundResultsRead?: (sessionId: string) => boolean;
  /** The session's Claude process ended, and the background tasks it ran with it (see `StoppedBackgroundTasks`). */
  backendProcessEnded?: (sessionId: string) => void;
  /** A new Claude process started for the session without taking the old one over. */
  backendProcessStarted?: (sessionId: string) => void;
  /** The process accepted or refused a model switch; `processRunning` says whether it still serves the session. */
  claudeModelSwitched?: (session: any, outcome: ClaudeModelSwitchOutcome, processRunning: () => boolean) => void;
  /** Continue a turn whose request the provider cut, with a visible notice (see `claude-request-cut.ts`). */
  continueAfterRequestCut: (session: any, content: string) => void;
  /** Continue a turn whose conversation got too slow to upload (see `claude-upload-guard.ts`). */
  claudeUploadGuard: ClaudeUploadGuardDeps;
  /** Continue a turn the model's safeguards stopped on another model (see `claude-safeguard-fallback.ts`). */
  claudeSafeguard: ClaudeSafeguardDeps;
  /** The session's own Claude effort: a live change, else its launch effort; null for Claude's default. */
  claudeSessionEffort: (session: any) => string | null;
  maxAdapterRelaunchFailures: number;
  adapterFailureResetWindowMs: number;
}

/** Backends whose adapter fills the SDK adapter slot (see `usesSdkAdapter`). */
export type SdkAdapterBackend = "claude-sdk" | "antigravity";

export function attachClaudeSdkAdapterLifecycle(
  sessionId: string,
  adapter: any,
  deps: ClaudeSdkAdapterLifecycleDeps,
  backendType: SdkAdapterBackend = "claude-sdk",
): void {
  const session = deps.getOrCreateSession(sessionId, backendType);
  session.backendType = backendType;
  session.state.backend_type = backendType;
  if (session.claudeSdkAdapter && session.claudeSdkAdapter !== adapter) {
    const pendingAware = session.claudeSdkAdapter as any;
    if (typeof pendingAware.drainPendingOutgoing === "function") {
      for (const queuedMsg of pendingAware.drainPendingOutgoing()) {
        const raw = JSON.stringify(queuedMsg);
        const alreadyQueued = session.pendingMessages.some((queued: string) => queued === raw);
        if (!alreadyQueued) {
          session.pendingMessages.push(raw);
        }
      }
    }
    session.claudeSdkAdapter.disconnect().catch(() => {});
  }
  const launcherInfo = deps.getLauncherSessionInfo(sessionId);
  if (launcherInfo?.isWorktree) {
    session.state.is_worktree = true;
    if (launcherInfo.repoRoot) session.state.repo_root = launcherInfo.repoRoot;
  }
  if (launcherInfo?.model && !session.state.model) {
    session.state.model = launcherInfo.model;
  }
  session.claudeSdkAdapter = adapter;
  session.cliInitReceived = true;
  // Permission requests restored from disk or left by a previous adapter cannot
  // be answered through this one. A reattached Claude process asks its open
  // requests again.
  if (session.pendingPermissions.size > 0) {
    for (const [requestId] of session.pendingPermissions) {
      deps.broadcastToBrowsers(session, { type: "permission_cancelled", request_id: requestId });
    }
    session.pendingPermissions.clear();
    deps.persistSession(session);
  }
  const isActiveAdapter = () => session.claudeSdkAdapter === adapter && deps.isCurrentSession(sessionId, session);
  // Sidebar and board rows show an idle session's background jobs as what it is waiting for.
  adapter.onBackgroundTasksChanged?.((cause: "reported" | "process_ended") => {
    if (!isActiveAdapter()) return;
    deps.invalidateSessionNavigation?.(sessionId);
    if (cause === "reported") deps.backgroundTasksReported?.(sessionId, adapter.getBackgroundTasks().tasks);
  });

  // The resume window ends once the backend has been quiet for the debounce
  // period. Restart it on every backend message so any replay finishes first.
  const scheduleResumeSettled = () => {
    if (session.cliResumingClearTimer) clearTimeout(session.cliResumingClearTimer);
    session.cliResumingClearTimer = setTimeout(() => {
      if (!isActiveAdapter()) return;
      session.cliResumingClearTimer = null;
      session.cliResuming = false;
      session.dropReplayHistoryAfterRevert = false;
      console.log(`[ws-bridge] cliResuming cleared for SDK session ${sessionTag(session.id)} — replay done`);
      const compactPending = deps.hasPendingForceCompact(session);
      session.forceCompactPending = compactPending;
      session.state.is_compacting = compactPending;
      session.awaitingCompactSummary = false;
      session.compactedDuringTurn = false;
      if (compactPending) {
        deps.broadcastToBrowsers(session, { type: "status_change", status: "compacting" });
      }
      releaseQueuedSdkInput(session, adapter, deps, `after SDK replay done for session ${sessionTag(session.id)}`);
      const launcherInfoAfterReplay = deps.getLauncherSessionInfo(session.id);
      if (launcherInfoAfterReplay?.isOrchestrator) {
        deps.onOrchestratorTurnEnd(session.id);
      }
    }, 2000);
  };

  // The resume window belongs to the process that opened it. One that failed
  // inside it (a resume that found no conversation) leaves it open, and a fresh
  // process sends nothing that would close it, so its input would wait forever.
  if (session.cliResumingClearTimer) clearTimeout(session.cliResumingClearTimer);
  session.cliResumingClearTimer = null;
  session.cliResuming = false;

  // A reattached process replays nothing: everything it sends is new output. Nor does
  // Antigravity's resume, so its input need not wait out a replay window.
  if (
    !!launcherInfo?.cliSessionId &&
    session.messageHistory.length > 0 &&
    !adapter.reattached &&
    backendType !== "antigravity"
  ) {
    session.cliResuming = true;
    // A resumed SDK process emits nothing until it receives input, so the
    // window must also close without any backend output. Otherwise input
    // queued before the relaunch (such as a restart continuation) would wait
    // forever for a replay that only that input can trigger.
    scheduleResumeSettled();
  }

  // A process taken over after a server restart may still be in the turn its
  // history shows open. Restored sessions are idle, and the CLI sends nothing
  // more until that turn produces output, so mark it running now.
  if (adapter.reattached && !session.isGenerating && openTurnStartedAt(session.messageHistory) !== null) {
    deps.setGenerating(session, true, "claude_reattach");
    deps.broadcastToBrowsers(session, { type: "status_change", status: "running" });
  }

  if (!session.cliResuming) {
    releaseQueuedSdkInput(session, adapter, deps, `on SDK adapter attach for session ${sessionTag(sessionId)}`);
  }

  if (!session.cliResuming) {
    const orchInfo = deps.getLauncherSessionInfo(session.id);
    if (orchInfo?.isOrchestrator) {
      deps.onOrchestratorTurnEnd(session.id);
    }
  }

  adapter.onBrowserMessage((msg: any) => {
    if (!isActiveAdapter()) return;
    // Heartbeats are not activity: a stuck turn must stay detectable.
    if (msg.type === "keep_alive") return;

    deps.touchActivity(session.id);
    session.lastCliMessageAt = Date.now();
    deps.clearOptimisticRunningTimer(session, `sdk_output:${msg.type}`);

    if (session.cliResuming) scheduleResumeSettled();

    if (msg.type === "result") {
      session.consecutiveAdapterFailures = 0;
      session.lastAdapterFailureAt = null;
    }

    if (handleClaudeUploadGuardMessage(session, msg, deps.claudeUploadGuard)) return;
    if (
      handleClaudeRequestCutMessage(session, msg, {
        continueTurn: deps.continueAfterRequestCut,
        sessionEffort: deps.claudeSessionEffort,
      })
    )
      return;
    if (handleClaudeNetworkWaitMessage(session, msg, { broadcastToBrowsers: deps.broadcastToBrowsers })) return;
    if (handleClaudeSafeguardMessage(session, msg, deps.claudeSafeguard)) return;

    if (msg.type === "task_notification") {
      deps.backgroundTaskFinished?.(sessionId, msg.task_id, { summary: msg.summary, outputFile: msg.output_file });
    }
    if (msg.type === "session_init" || (msg.type === "user" && !msg.parent_tool_use_id)) {
      const hadResults = deps.backgroundResultsRead?.(sessionId);
      // Claude starts a turn on them by itself. Until the model answers, which can take minutes, this
      // init is the turn's only sign, and a session that looks idle could be stopped meanwhile.
      if (hadResults && !session.isGenerating && !session.cliResuming) {
        deps.setGenerating(session, true, "cli_initiated_turn");
        deps.broadcastToBrowsers(session, { type: "status_change", status: "running" });
      }
    }

    if (msg.type === "session_init") {
      const initMsg = msg as any;
      if (initMsg.session) {
        const companionSessionId = session.state.session_id;
        const launchCwd = session.state.cwd;
        const launchPermissionMode = session.state.permissionMode;
        session.state = { ...session.state, ...initMsg.session, backend_type: backendType };
        session.state.session_id = companionSessionId;
        if (launchCwd) {
          session.state.cwd = launchCwd;
        }
        if (launchPermissionMode) {
          session.state.permissionMode = launchPermissionMode;
        }
        if (session.state.permissionMode) {
          session.state.uiMode = session.state.permissionMode === "plan" ? "plan" : "agent";
        }
        // Claude Code sends this init at the start of every turn; browsers replace their session
        // copy with it, so they get the whole state, not just the backend's fields.
        initMsg.session = browserSessionInitState(
          session.state,
          deps.getLauncherSessionInfo(session.id)?.isOrchestrator === true,
        );
      }
      session.cliInitReceived = true;
      deps.refreshGitInfoThenRecomputeDiff(session, { notifyPoller: true });
      deps.persistSession(session);
      const launcherInfoAfterInit = deps.getLauncherSessionInfo(session.id);
      if (launcherInfoAfterInit?.isOrchestrator) {
        deps.onOrchestratorTurnEnd(session.id);
      }
      deps.onSessionActivityStateChanged(session.id, "system_init");
    }

    if (msg.type === "permission_request") {
      deps.handleSdkPermissionRequest(session, (msg as any).request);
      return;
    }

    if (deps.handleSdkBrowserMessage(session, msg)) {
      return;
    }

    deps.broadcastToBrowsers(session, msg);
  });

  adapter.onModelSwitch?.((outcome: ClaudeModelSwitchOutcome) => {
    if (!isActiveAdapter()) return;
    const failedFallback = handleClaudeSafeguardModelSwitch(session, outcome, deps.claudeSafeguard);
    if (!failedFallback) deps.claudeModelSwitched?.(session, outcome, isActiveAdapter);
    else if (failedFallback.result) deps.handleSdkBrowserMessage(session, failedFallback.result);
  });

  adapter.onSessionMeta((meta: any) => {
    if (!isActiveAdapter()) return;
    if (meta.cliSessionId) {
      deps.setCliSessionId(sessionId, meta.cliSessionId);
    }
    if (meta.model) session.state.model = meta.model;
  });

  const handleAdapterFailure = (
    reason: "sdk_disconnect" | "sdk_init_error",
    options?: { idleKilled?: boolean; error?: string },
  ): void => {
    const now = Date.now();
    if (
      session.lastAdapterFailureAt !== null &&
      now - session.lastAdapterFailureAt > deps.adapterFailureResetWindowMs
    ) {
      session.consecutiveAdapterFailures = 0;
    }
    session.lastAdapterFailureAt = now;
    session.consecutiveAdapterFailures++;
    const idleKilled = options?.idleKilled === true;
    const errorSuffix = options?.error ? `: ${options.error}` : "";
    if (reason === "sdk_init_error") {
      console.error(
        `[ws-bridge] Claude SDK adapter init failed for session ${sessionTag(sessionId)}${errorSuffix} ` +
          `(consecutive failures: ${session.consecutiveAdapterFailures})`,
      );
    } else {
      console.log(
        `[ws-bridge] Claude SDK adapter disconnected for session ${sessionTag(sessionId)}${idleKilled ? " (idle limit)" : ""} ` +
          `(consecutive failures: ${session.consecutiveAdapterFailures})`,
      );
    }
    session.claudeSdkAdapter = null;
    session.cliInitReceived = false;
    deps.markTurnInterrupted(session, "system");
    deps.setGenerating(session, false, reason);
    deps.broadcastToBrowsers(session, {
      type: "backend_disconnected",
      ...(idleKilled ? { reason: "idle_limit" } : {}),
    });
    deps.broadcastToBrowsers(session, { type: "status_change", status: "idle" });

    // Clear stale pending permissions so they don't accumulate across adapter
    // reconnects. Without this, takode answer picks the stale entry (whose
    // request_id doesn't exist in the new adapter) and silently fails to
    // unblock the worker.
    for (const [reqId] of session.pendingPermissions) {
      deps.broadcastToBrowsers(session, { type: "permission_cancelled", request_id: reqId });
    }
    if (session.pendingPermissions.size > 0) {
      session.pendingPermissions.clear();
      deps.persistSession(session);
    }

    // Input held while the host was offline needs a backend even with no browser open.
    if (
      !idleKilled &&
      deps.requestCliRelaunch &&
      (session.browserSockets.size > 0 || session.pendingMessages.length > 0) &&
      deps.isCurrentSession(sessionId, session) &&
      session.consecutiveAdapterFailures <= deps.maxAdapterRelaunchFailures
    ) {
      console.log(
        `[ws-bridge] SDK adapter disconnected for active browser; requesting relaunch for session ${sessionTag(sessionId)} (attempt ${session.consecutiveAdapterFailures}/${deps.maxAdapterRelaunchFailures})`,
      );
      deps.requestCliRelaunch(sessionId);
    } else if (session.consecutiveAdapterFailures > deps.maxAdapterRelaunchFailures) {
      console.error(
        `[ws-bridge] SDK adapter for session ${sessionTag(sessionId)} exceeded ${deps.maxAdapterRelaunchFailures} consecutive failures — stopping auto-relaunch`,
      );
      deps.broadcastToBrowsers(session, {
        type: "error",
        message: `Session stopped after ${deps.maxAdapterRelaunchFailures} consecutive launch failures. Use the relaunch button to try again.`,
      });
    }
  };

  adapter.onDisconnect(() => {
    if (!isActiveAdapter()) return;
    // First: telling the session about stopped sub-agents queues input, which relaunches it.
    deps.backendProcessEnded?.(sessionId);
    const idleKilled = deps.getLauncherSessionInfo(sessionId)?.killedByIdleManager;
    handleAdapterFailure("sdk_disconnect", { idleKilled });
  });

  adapter.onInitError((error: string) => {
    if (!isActiveAdapter()) return;
    handleAdapterFailure("sdk_init_error", { error });
  });

  // Browsers are told at attach so a starting session shows no disconnect, but
  // the adapter connects only after its asynchronous startup. A browser that
  // subscribed in between got a state snapshot saying disconnected, so announce
  // the real connection too; otherwise that browser keeps the label for good.
  adapter.onConnect?.(() => {
    if (isActiveAdapter()) deps.broadcastToBrowsers(session, { type: "backend_connected" });
  });

  deps.broadcastToBrowsers(session, { type: "backend_connected" });
  console.log(`[ws-bridge] Claude SDK adapter attached for session ${sessionTag(sessionId)}`);
  // A new process has none of the old one's sub-agents; a process taken over after a restart keeps them.
  if (!adapter.reattached) deps.backendProcessStarted?.(sessionId);
}

/**
 * Hand the user messages held while a session's host was offline to its
 * backend, which kept running there. A backend the host lost instead
 * disconnects, and its relaunch takes them.
 */
export function flushHeldSdkMessages(session: any): void {
  const adapter = session.claudeSdkAdapter;
  // Messages behind an undelivered recovery notice go after it, when the backend is ready.
  if (!adapter || session.cliResuming || session.recoveryNoticeInFlight || session.pendingMessages.length === 0) return;
  flushQueuedSdkMessages(session, adapter, `for session ${sessionTag(session.id)} now that its host is back`);
}

/**
 * The backend can take input now: first the recovery notice, when Takode
 * rebuilt something for the session, then the messages queued for it.
 */
function releaseQueuedSdkInput(session: any, adapter: any, deps: ClaudeSdkAdapterLifecycleDeps, reason: string): void {
  const flush = () => {
    if (session.claudeSdkAdapter !== adapter || session.pendingMessages.length === 0) return;
    flushQueuedSdkMessages(session, adapter, reason);
  };
  if (!deps.deliverSessionRecoveryNotice?.(session, flush)) flush();
}

function flushQueuedSdkMessages(session: any, adapter: any, reason: string): void {
  // Keep accepted input queued for the next server instead of handing it to a
  // backend that refuses dispatch during shutdown.
  if (serverWorkAdmission.isStopping()) return;
  console.log(`[ws-bridge] Flushing ${session.pendingMessages.length} queued message(s) ${reason}`);
  const queued = session.pendingMessages.splice(0);
  for (const raw of queued) {
    try {
      adapter.sendBrowserMessage(fromLegacyQueuedMessage(JSON.parse(raw)));
    } catch {
      console.warn(
        `[ws-bridge] Skipping corrupt queued message for session ${sessionTag(session.id)}: ${String(raw).substring(0, 80)}`,
      );
    }
  }
}

/**
 * Sessions saved by the retired WebSocket backend queued raw CLI `user` NDJSON.
 * Convert text-only entries to the browser message the SDK adapter accepts.
 */
function fromLegacyQueuedMessage(msg: any): any {
  if (msg?.type !== "user" || typeof msg.message?.content !== "string") return msg;
  return { type: "user_message", content: msg.message.content };
}
