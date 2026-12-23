import type { BrowserIncomingMessage, SessionPauseState } from "../session-types.js";
import { clearCodexOutageRecoveryState } from "../codex-process-reconnect.js";
import { pauseSessionState, queuePausedUserMessage, unpauseSessionState } from "../session-pause.js";
import { handleBrowserIngressMessage, type BrowserTransportDeps } from "./browser-transport-controller.js";
import {
  beginRecoveryDeliveryTransferHandoff,
  deliverRecoveryDeliveryTransfer,
  type RecoveryDeliveryTransferDeps,
} from "./recovery-delivery-transfer.js";
import { backendAttached } from "./session-registry-controller.js";
import { notifyCodexWorkerV2RolloutActivity } from "../codex-worker-v2-rollout-hooks.js";
import type { Session } from "./ws-bridge-session.js";

interface SessionPauseDeliveryDeps extends RecoveryDeliveryTransferDeps {
  broadcastToBrowsers: (session: Session, msg: BrowserIncomingMessage) => void;
  persistSession: (session: Session) => void;
  getBrowserTransportDeps: () => BrowserTransportDeps;
  onCLIRelaunchNeeded?: (sessionId: string) => void;
  queueCodexPendingStartBatch?: (session: Session, reason: string) => void;
}

export function pauseSessionForDelivery(
  session: Session,
  options: { pausedBy?: string; reason?: string } | undefined,
  deps: Pick<SessionPauseDeliveryDeps, "broadcastToBrowsers" | "persistSession">,
): SessionPauseState {
  const pause = pauseSessionState(session, options);
  const recoveryUpdate = session.backendType === "codex" ? (clearCodexOutageRecoveryState(session) ?? {}) : {};
  if (session.state.backend_state === "recovering") {
    session.state.backend_state = "disconnected";
    session.state.backend_error = null;
    recoveryUpdate.backend_state = "disconnected";
    recoveryUpdate.backend_error = null;
  }
  deps.broadcastToBrowsers(session, { type: "session_update", session: { pause, ...recoveryUpdate } });
  deps.persistSession(session);
  return pause;
}

/**
 * End a just paused session's turn. What other sources sent during the turn waits in Claude's own queue
 * and would start the next turn at once, so the pause takes it back and holds it first.
 */
export async function stopTurnForPause(
  session: Session,
  deps: Pick<SessionPauseDeliveryDeps, "broadcastToBrowsers" | "persistSession"> & {
    interrupt: () => Promise<unknown>;
  },
): Promise<void> {
  const withdrawn =
    (await session.claudeSdkAdapter?.withdrawQueuedPrompts?.((message) => message.agentSource !== undefined)) ?? [];
  for (const { client_msg_id: _delivered, ...message } of withdrawn) {
    queuePausedUserMessage(session, "programmatic", message);
  }
  if (withdrawn.length > 0) {
    deps.broadcastToBrowsers(session, { type: "session_update", session: { pause: session.state.pause } });
    deps.persistSession(session);
  }
  await deps.interrupt();
}

export async function unpauseSessionForDelivery(
  session: Session,
  deps: SessionPauseDeliveryDeps,
): Promise<{ queued: number }> {
  const queued = [...(session.state.pause?.queuedMessages ?? [])];
  const recoveryItems = queued.filter((item) => item.message.autoPauseRecoveries?.length);
  const ordinaryItemIds = new Set(
    queued.filter((item) => !item.message.autoPauseRecoveries?.length).map((item) => item.id),
  );
  let transfers = new Map<string, string>();
  if (recoveryItems.length > 0) {
    try {
      transfers = await beginRecoveryDeliveryTransferHandoff(
        session,
        recoveryItems.map((item) => ({
          sourceOwnerKind: "manual_pause" as const,
          sourceOwnerId: item.id,
          message: item.message,
        })),
        {
          removeAdditionalSourceOwners: () => {
            const pause = session.state.pause;
            if (!pause || ordinaryItemIds.size === 0) return;
            pause.queuedMessages = pause.queuedMessages.filter((item) => !ordinaryItemIds.has(item.id));
            if (pause.queuedMessages.length === 0) session.state.pause = null;
          },
          onSourceOwnersRemoved: () => {
            deps.broadcastToBrowsers(session, {
              type: "session_update",
              session: { pause: session.state.pause ?? null },
            });
          },
        },
        deps,
      );
    } catch (err) {
      console.error("[session-pause] Failed to persist recovery delivery transfer:", err);
      deps.broadcastToBrowsers(session, {
        type: "error",
        message: "Paused inputs remain held because their recovery transfer could not be persisted.",
      });
      deps.persistSession(session);
      return { queued: queued.length };
    }
  } else {
    unpauseSessionState(session);
    deps.broadcastToBrowsers(session, { type: "session_update", session: { pause: null } });
    deps.persistSession(session);
  }
  for (const item of queued) {
    const transferId = transfers.get(item.id);
    if (transferId) await deliverRecoveryDeliveryTransfer(session, transferId, deps);
    else await handleBrowserIngressMessage(session, item.message, undefined, deps.getBrowserTransportDeps());
  }
  // What Codex had not started when the pause began was left waiting.
  if (session.backendType === "codex") deps.queueCodexPendingStartBatch?.(session, "session_unpaused");
  if (queued.length === 0 && !backendAttached(session)) {
    deps.onCLIRelaunchNeeded?.(session.id);
  }
  notifyCodexWorkerV2RolloutActivity(session.id, "session_unpaused");
  return { queued: queued.length };
}
