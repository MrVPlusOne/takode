import { buildPersistedSessionPayload, restorePersistedSessions } from "./bridge/session-registry-controller.js";
import { resumeRecoveryDeliveryTransfers } from "./bridge/recovery-delivery-transfer.js";
import { getRecoveryDeliveryTransferDepsForBridge } from "./bridge/ws-bridge-recovery-delivery-transfer-deps.js";
import type { Session } from "./bridge/ws-bridge-session.js";
import type { PersistedSession } from "./session-store.js";

/**
 * Sessions whose saved history could not be read whole when the server started. Rather than stop Takode, or start
 * the session over empty and save that over its history, the session is there without it (`unreadableHistory`):
 * it shows why, takes no input and no backend, and the store saves nothing for it. Opening it in a browser reads
 * the history again, and once that works the session is restored as at startup.
 */

/** Restore the saved sessions into the bridge; called once at startup. */
export async function restoreSessionsFromDisk(host: any): Promise<number> {
  if (!host.store) return 0;
  return restoreInto(host, host.sessions, await host.store.loadAll());
}

/** Read the history of a session that has none for now again, and restore the session when it is whole. */
export async function retryUnreadableSession(host: any, sessionId: string): Promise<void> {
  const session = host.sessions.get(sessionId) as Session | undefined;
  if (session?.unreadableHistory === undefined) return;
  const persisted = (await host.store.load(sessionId).catch(() => null)) as PersistedSession | null; // logged there
  if (!persisted) return;
  const restored = new Map<string, Session>();
  await restoreInto(host, restored, [persisted]);
  // Another browser may have opened it meanwhile.
  if (host.sessions.get(sessionId) !== session) return;
  const whole = restored.get(sessionId)!;
  whole.browserSockets = session.browserSockets;
  host.sessions.set(sessionId, whole);
  host.store.historyReadable(sessionId);
  console.log(`[ws-bridge] Read the history of session ${sessionId} after all; it works as usual again`);
  host.getSyncedProjectionController().invalidateSession(whole);
  host.invalidateLeaderThreadTabsForSessionQuestState(sessionId);
  // Its process may have gone on since before the restart.
  if (host.launcher?.hostTakeovers?.isAwaiting(sessionId)) void host.launcher.relaunch(sessionId);
}

function restoreInto(host: any, sessions: Map<string, Session>, persisted: PersistedSession[]): Promise<number> {
  return restorePersistedSessions(sessions as Parameters<typeof restorePersistedSessions>[0], persisted, {
    recoverToolStartTimesFromHistory: (session) => host.recoverToolStartTimesFromHistory(session),
    finalizeRecoveredDisconnectedTerminalTools: (session, reason) =>
      host.finalizeRecoveredDisconnectedTerminalTools(session, reason),
    getLauncherSessionInfo: (sessionId) => host.launcher?.getSession(sessionId),
    scheduleCodexToolResultWatchdogs: (session, reason) => host.scheduleCodexToolResultWatchdogs(session, reason),
    reconcileRestoredBoardState: (session) => host.reconcileRestoredBoardState(session),
    setLastUserMessageAt: (sessionId, timestamp) => host.launcher?.setLastUserMessageAt(sessionId, timestamp),
    resumeRecoveryDeliveryTransfers: (session) =>
      resumeRecoveryDeliveryTransfers(session as Session, getRecoveryDeliveryTransferDepsForBridge(host)),
    persistHistoryMetadataRepair: async (session, expectedFrozenCount) => {
      await host.store.rewriteFrozenHistoryMetadata(buildPersistedSessionPayload(session), expectedFrozenCount);
    },
  });
}
