import type { BrowserIncomingMessage } from "../session-types.js";
import { runStuckSessionWatchdogSweep, type InterruptSource } from "./generation-lifecycle.js";
import { backendConnected as backendConnectedController } from "./session-registry-controller.js";
import type { Session } from "./ws-bridge-session.js";
import { hostIsOnline } from "../remote-host/session-machine.js";
import { getCodexTurnInRecovery } from "./codex-turn-queue.js";
import { sweepTurnStallAlerts } from "./turn-stall-alerts.js";
import { batchItemOwner, batchItemQueuedForSlot, noteBatchItemStalled } from "../batch-registry.js";
import { execBackgroundTasks } from "../remote-host/host-exec.js";
import type { TakodeTurnStalledEventData } from "../takode-event-types.js";
import {
  markCodexTurnRecoveryActionRequired,
  markCodexTurnRecoveryOnDisconnect,
} from "./codex-interrupted-turn-recovery.js";

const STUCK_GENERATION_THRESHOLD_MS = 120_000; // 2 minutes
const STUCK_PENDING_DELIVERY_MS = 60_000;

interface LauncherSessionInfo {
  archived?: boolean;
  killedByIdleManager?: boolean;
  isOrchestrator?: boolean;
  herdedBy?: string;
}

export interface StuckSessionWatchdogBridgeDeps {
  sessions: Iterable<Session>;
  now: number;
  launcher?: { getSession: (sessionId: string) => LauncherSessionInfo | undefined } | null;
  recorder?: {
    recordServerEvent: (
      sessionId: string,
      reason: string,
      payload: Record<string, unknown>,
      backendType: Session["backendType"],
      cwd?: string,
    ) => void;
  } | null;
  herdEventDispatcher?: { forceFlushPendingEvents?: (sessionId: string) => number } | null;
  requestCodexAutoRecovery: (session: Session, reason: string) => boolean;
  broadcastToBrowsers: (session: Session, message: BrowserIncomingMessage) => void;
  /** Tell a worker's leader its running turn has made no progress for a while. */
  emitTurnStalled?: (sessionId: string, data: TakodeTurnStalledEventData) => void;
  persistSession: (session: Session) => void;
  setAttentionError: (session: Session) => void;
  markTurnInterrupted: (session: Session, source: InterruptSource) => void;
  setGenerating: (session: Session, generating: boolean, reason: string) => void;
  pokeStaleCodexPendingDelivery?: (session: Session, reason: string) => boolean;
  restartBackend?: (session: Session) => void;
}

export function runWsBridgeStuckSessionWatchdogSweep(deps: StuckSessionWatchdogBridgeDeps): void {
  // A session whose remote host is offline is waiting for the host, not stuck;
  // its output replays when the host reconnects.
  const all = [...deps.sessions];
  const onHostOnline = (session: Session) => !session.state.host_id || hostIsOnline(session.state.host_id);
  const sessions = all.filter(onHostOnline);
  const emitTurnStalled = deps.emitTurnStalled;
  if (emitTurnStalled) {
    sweepTurnStallAlerts(all, deps.now, {
      hostOnline: (session) => onHostOnline(session as Session),
      // A batch item is watched for its batch's owner, which hears through the batch.
      herdedBy: (sessionId) => {
        const info = deps.launcher?.getSession(sessionId);
        return info?.archived ? undefined : (info?.herdedBy ?? batchItemOwner(sessionId));
      },
      commands: (sessionId) => execBackgroundTasks(sessionId)?.tasks ?? [],
      queuedForSlot: batchItemQueuedForSlot,
      emit: (sessionId, data) => {
        if (!batchItemOwner(sessionId)) return emitTurnStalled(sessionId, data);
        noteBatchItemStalled(sessionId, data.runningTools?.join("; ") || "no tool call running");
      },
    });
  }
  runStuckSessionWatchdogSweep(sessions, deps.now, {
    stuckPendingDeliveryMs: STUCK_PENDING_DELIVERY_MS,
    stuckThresholdMs: STUCK_GENERATION_THRESHOLD_MS,
    autoRecoverMs: 300_000,
    autoRecoverOrchestratorMs: STUCK_GENERATION_THRESHOLD_MS,
    requestCodexAutoRecovery: deps.requestCodexAutoRecovery,
    broadcastMessage: (session, message) => deps.broadcastToBrowsers(session, message as BrowserIncomingMessage),
    recordServerEvent: (session, reason, payload) =>
      deps.recorder?.recordServerEvent(session.id, reason, payload, session.backendType, session.state.cwd),
    getLauncherSessionInfo: (sessionId) => deps.launcher?.getSession(sessionId),
    forceFlushPendingEvents: (sessionId) => deps.herdEventDispatcher?.forceFlushPendingEvents?.(sessionId) ?? 0,
    backendConnected: (session) => backendConnectedController(session),
    markTurnInterrupted: deps.markTurnInterrupted,
    setGenerating: deps.setGenerating,
    getRecoverableActiveCodexTurnId: getRecoverableActiveCodexTurnId,
    pokeStaleCodexPendingDelivery: deps.pokeStaleCodexPendingDelivery,
    restartBackend: deps.restartBackend,
    recoverStuckOrchestratorCodexTurn: (session) => {
      const pending = getCodexTurnInRecovery(session);
      if (!pending) return false;
      const recoveryDeps = {
        broadcastToBrowsers: deps.broadcastToBrowsers,
        persistSession: deps.persistSession,
        setAttentionError: deps.setAttentionError,
      };
      markCodexTurnRecoveryOnDisconnect(session, pending, recoveryDeps);
      if (session.state.codex_turn_recovery?.status !== "recovering") return false;
      if (deps.requestCodexAutoRecovery(session, "stuck_auto_recovery")) return true;
      markCodexTurnRecoveryActionRequired(session, "recovery_failed", recoveryDeps);
      return false;
    },
  });
}

function getRecoverableActiveCodexTurnId(session: Session): string | null {
  if (session.backendType !== "codex") return null;
  if (session.codexAdapter?.isConnected?.() !== true) return null;
  const activeTurnId = session.codexAdapter.getCurrentTurnId();
  if (activeTurnId) return activeTurnId;

  // Codex can publish thread/status/changed=idle before a terminal turn result.
  // The adapter correctly clears its stale currentTurnId in that shape, but the
  // exact backend-acknowledged queue owner still preserves the provider turn id
  // needed to classify activity-bearing leader work without blind replay.
  if (session.state.isOrchestrator !== true) return null;
  const pending = getCodexTurnInRecovery(session);
  if (pending?.status !== "backend_acknowledged") return null;
  return pending.turnId ?? null;
}
