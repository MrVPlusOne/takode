import { asksAnAgent } from "../../shared/session-audience.js";
import type { SdkSessionInfo, SessionNotification } from "../types.js";
import { resolveNotificationOwnerThreadKey } from "./notification-thread.js";

export interface GlobalNeedsInputEntry {
  sessionId: string;
  sessionName: string;
  sessionNum: number | null;
  notification: SessionNotification;
}

export interface GlobalNeedsInputState {
  sessionNotifications: Map<string, SessionNotification[]>;
  sdkSessions: SdkSessionInfo[];
}

function hasFreshNotificationSummary(session: SdkSessionInfo): boolean {
  return session.notificationStatusVersion !== undefined || session.notificationStatusUpdatedAt !== undefined;
}

function allowsActiveNeedsInput(session: SdkSessionInfo): boolean {
  if (!hasFreshNotificationSummary(session)) return true;
  if (session.activeNeedsInputNotificationCount !== undefined) {
    return session.activeNeedsInputNotificationCount > 0;
  }
  if (session.notificationUrgency !== undefined) {
    return session.notificationUrgency === "needs-input";
  }
  if (session.activeNotificationCount !== undefined) {
    return session.activeNotificationCount > 0;
  }
  return true;
}

function allowsMutedNeedsInput(session: SdkSessionInfo): boolean {
  if (!hasFreshNotificationSummary(session)) return true;
  if (session.mutedNeedsInputNotificationCount !== undefined) {
    return session.mutedNeedsInputNotificationCount > 0;
  }
  return true;
}

function getSessionLabel(
  sessionId: string,
  sdkSession: SdkSessionInfo,
): {
  sessionName: string;
  sessionNum: number | null;
} {
  return {
    sessionName: sdkSession.name || `Session ${sessionId.slice(0, 8)}`,
    sessionNum: sdkSession.sessionNum ?? null,
  };
}

export function getGlobalNeedsInputEntries(state: GlobalNeedsInputState): GlobalNeedsInputEntry[] {
  return getNeedsInputEntries(state, "active");
}

export function getGlobalMutedNeedsInputEntries(state: GlobalNeedsInputState): GlobalNeedsInputEntry[] {
  return getNeedsInputEntries(state, "muted");
}

/**
 * A session that asks an agent (a herded worker or reviewer, a batch item, a council member), not the user: its
 * prompts stay out of the user's global attention: the bell and its list, the
 * browser-tab count and Next. This follows the current herd state, so a prompt
 * asked while the session was independent drops out once a leader herds it.
 */
export function isLeaderDirected(session: Pick<SdkSessionInfo, "herdedBy" | "batchItem">): boolean {
  return asksAnAgent(session);
}

function getNeedsInputEntries(state: GlobalNeedsInputState, mode: "active" | "muted"): GlobalNeedsInputEntry[] {
  const sdkById = new Map(state.sdkSessions.map((session) => [session.sessionId, session]));
  const entries: GlobalNeedsInputEntry[] = [];

  for (const [sessionId, notifications] of state.sessionNotifications) {
    const sdkSession = sdkById.get(sessionId);
    const allowed =
      mode === "active"
        ? sdkSession && allowsActiveNeedsInput(sdkSession)
        : sdkSession && allowsMutedNeedsInput(sdkSession);
    if (!sdkSession || sdkSession.archived || isLeaderDirected(sdkSession)) continue;
    const label = getSessionLabel(sessionId, sdkSession);

    for (const notification of notifications) {
      if (notification.done || notification.category !== "needs-input") continue;
      // One in Later isn't counted as active, but keeps its row in the list.
      if (!allowed && !(mode === "active" && notification.later)) continue;
      if (mode === "active" && notification.muted) continue;
      if (mode === "muted" && !notification.muted) continue;
      entries.push({
        sessionId,
        sessionName: label.sessionName,
        sessionNum: label.sessionNum,
        notification,
      });
    }
  }

  entries.sort((a, b) => b.notification.timestamp - a.notification.timestamp);
  return entries;
}

/** Questions asking for an answer now: the tab title and app badge. Ones in Later are left out. */
export function countGlobalNeedsInputNotifications(state: GlobalNeedsInputState): number {
  return getGlobalNeedsInputEntries(state).filter(({ notification }) => !notification.later).length;
}

/** The quest a question belongs to: the quest thread it was asked in, else the quest it names. */
export function questOf(entry: GlobalNeedsInputEntry): string | null {
  const threadKey = resolveNotificationOwnerThreadKey(entry.notification);
  if (/^q-\d+$/.test(threadKey)) return threadKey;
  return entry.notification.questId ?? null;
}
