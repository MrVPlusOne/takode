import type { BrowserIncomingMessage } from "../session-types.js";
import { currentThreadStatusFor, type LeaderThreadStatus } from "../../shared/thread-status-marker.js";
import { setLeaderThreadStatusChangeListener } from "./thread-routing-reminder.js";

/**
 * How long a status the turn's own activity cleared stays in browsers. A turn often ends right
 * after a line of commentary, which puts the status back: telling browsers both made it blink.
 */
const CLEAR_HOLD_MS = 500;

interface LeaderThreadStatusSession {
  state: { leaderThreadStatuses?: Record<string, LeaderThreadStatus> };
}

interface LeaderThreadStatusBroadcastBridge<Session> {
  getSession(sessionId: string): Session | undefined;
  broadcastToBrowsers(session: Session, message: BrowserIncomingMessage): void;
  getSyncedProjectionController(): { invalidateLeaderThreadTabsForSession(sessionId: string): boolean };
}

/**
 * Sends every change of a leader's thread statuses to its browsers as it happens: a feed shows
 * its thread's status, which its window brings when the feed opens. The status row's tabs take
 * theirs from the thread-tabs projection, refreshed here too. A clear that may be undone at once
 * waits a moment first.
 */
export function installLeaderThreadStatusBroadcast<Session extends LeaderThreadStatusSession>(
  bridge: LeaderThreadStatusBroadcastBridge<Session>,
): void {
  const held = new Map<string, ReturnType<typeof setTimeout>>();
  /** Sends the statuses these threads have now, so a held clear never overrides a later change. */
  const send = (sessionId: string, threadKeys: readonly string[]) => {
    const session = bridge.getSession(sessionId);
    if (!session) return;
    for (const threadKey of threadKeys) {
      bridge.broadcastToBrowsers(session, {
        type: "leader_thread_status",
        thread_key: threadKey,
        status: currentThreadStatusFor(session.state.leaderThreadStatuses, threadKey),
      });
    }
    bridge.getSyncedProjectionController().invalidateLeaderThreadTabsForSession(sessionId);
  };
  setLeaderThreadStatusChangeListener((sessionId, changes) => {
    const now: string[] = [];
    for (const { threadKey, mayReturn } of changes) {
      const key = `${sessionId}:${threadKey}`;
      clearTimeout(held.get(key));
      held.delete(key);
      if (!mayReturn) {
        now.push(threadKey);
        continue;
      }
      const release = () => {
        held.delete(key);
        send(sessionId, [threadKey]);
      };
      held.set(key, setTimeout(release, CLEAR_HOLD_MS));
    }
    if (now.length > 0) send(sessionId, now);
  });
}
