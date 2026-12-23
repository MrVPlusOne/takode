import { isQuietNotification } from "../shared/quiet-notification.js";
import { useStore } from "./store.js";
import type { SdkSessionInfo, SessionNotification } from "./types.js";

export type NotificationUrgency = "needs-input" | "review" | null;

export interface NotificationStatusSnapshot {
  notificationUrgency?: NotificationUrgency;
  activeNotificationCount?: number;
  activeNeedsInputNotificationCount?: number;
  activeReviewNotificationCount?: number;
  mutedNeedsInputNotificationCount?: number;
  notificationStatusVersion?: number;
  notificationStatusUpdatedAt?: number;
}

export function isActionableNotificationCategory(category: unknown): category is SessionNotification["category"] {
  return category === "needs-input" || category === "review";
}

export function isActionableSessionNotification(notification: SessionNotification): boolean {
  return isActionableNotificationCategory(notification.category);
}

function summarizeNotifications(
  notifications: ReadonlyArray<SessionNotification>,
): Required<NotificationStatusSnapshot> {
  let activeNotificationCount = 0;
  let activeNeedsInputNotificationCount = 0;
  let activeReviewNotificationCount = 0;
  let mutedNeedsInputNotificationCount = 0;
  let hasNeedsInput = false;
  let hasReview = false;
  for (const notification of notifications) {
    if (notification.done || (notification.category === "review" && notification.later)) continue;
    if (!isActionableSessionNotification(notification)) continue;
    activeNotificationCount += 1;
    if (notification.category === "needs-input") {
      if (isQuietNotification(notification)) {
        mutedNeedsInputNotificationCount += 1;
        activeNotificationCount -= 1;
        continue;
      }
      hasNeedsInput = true;
      activeNeedsInputNotificationCount += 1;
    }
    if (notification.category === "review") {
      hasReview = true;
      activeReviewNotificationCount += 1;
    }
  }
  return {
    notificationUrgency: hasNeedsInput ? "needs-input" : hasReview ? "review" : null,
    activeNotificationCount,
    activeNeedsInputNotificationCount,
    activeReviewNotificationCount,
    mutedNeedsInputNotificationCount,
    notificationStatusVersion: 0,
    notificationStatusUpdatedAt: 0,
  };
}

export function summarizeNotificationStatus(
  notifications: ReadonlyArray<SessionNotification>,
  status: NotificationStatusSnapshot = {},
  options: { authoritativeStatus?: boolean } = {},
): NotificationStatusSnapshot {
  const summary = summarizeNotifications(notifications);
  const authoritative = options.authoritativeStatus === true;
  return {
    notificationUrgency:
      authoritative && status.notificationUrgency !== undefined
        ? status.notificationUrgency
        : summary.notificationUrgency,
    activeNotificationCount:
      authoritative && status.activeNotificationCount !== undefined
        ? status.activeNotificationCount
        : summary.activeNotificationCount,
    activeNeedsInputNotificationCount:
      authoritative && status.activeNeedsInputNotificationCount !== undefined
        ? status.activeNeedsInputNotificationCount
        : summary.activeNeedsInputNotificationCount,
    activeReviewNotificationCount:
      authoritative && status.activeReviewNotificationCount !== undefined
        ? status.activeReviewNotificationCount
        : summary.activeReviewNotificationCount,
    mutedNeedsInputNotificationCount:
      authoritative && status.mutedNeedsInputNotificationCount !== undefined
        ? status.mutedNeedsInputNotificationCount
        : summary.mutedNeedsInputNotificationCount,
    notificationStatusVersion: status.notificationStatusVersion,
    notificationStatusUpdatedAt: status.notificationStatusUpdatedAt,
  };
}

function hasNotificationStatus(snapshot: NotificationStatusSnapshot): boolean {
  return (
    snapshot.notificationUrgency !== undefined ||
    snapshot.activeNotificationCount !== undefined ||
    snapshot.activeNeedsInputNotificationCount !== undefined ||
    snapshot.activeReviewNotificationCount !== undefined ||
    snapshot.mutedNeedsInputNotificationCount !== undefined ||
    snapshot.notificationStatusVersion !== undefined ||
    snapshot.notificationStatusUpdatedAt !== undefined
  );
}

function notificationStatusFromSession(
  session: NotificationStatusSnapshot | SdkSessionInfo | undefined,
): NotificationStatusSnapshot {
  if (!session) return {};
  return {
    notificationUrgency: session.notificationUrgency,
    activeNotificationCount: session.activeNotificationCount,
    activeNeedsInputNotificationCount: session.activeNeedsInputNotificationCount,
    activeReviewNotificationCount: session.activeReviewNotificationCount,
    mutedNeedsInputNotificationCount: session.mutedNeedsInputNotificationCount,
    notificationStatusVersion: session.notificationStatusVersion,
    notificationStatusUpdatedAt: session.notificationStatusUpdatedAt,
  };
}

function isIncomingNotificationStatusStale(
  current: NotificationStatusSnapshot,
  incoming: NotificationStatusSnapshot,
): boolean {
  if (!hasNotificationStatus(incoming)) return false;
  const currentVersion = current.notificationStatusVersion;
  const incomingVersion = incoming.notificationStatusVersion;
  if (currentVersion !== undefined) {
    if (incomingVersion === undefined) return true;
    if (incomingVersion < currentVersion) return true;
    if (incomingVersion > currentVersion) return false;
  }
  const currentUpdatedAt = current.notificationStatusUpdatedAt;
  const incomingUpdatedAt = incoming.notificationStatusUpdatedAt;
  if (currentUpdatedAt !== undefined && incomingUpdatedAt !== undefined) {
    return incomingUpdatedAt < currentUpdatedAt;
  }
  return false;
}

function applyNotificationStatus(session: SdkSessionInfo, status: NotificationStatusSnapshot): SdkSessionInfo {
  const updates = Object.fromEntries(
    Object.entries(notificationStatusFromSession(status)).filter(([, value]) => value !== undefined),
  ) as Partial<SdkSessionInfo>;
  if (Object.entries(updates).every(([key, value]) => session[key as keyof SdkSessionInfo] === value)) return session;
  return { ...session, ...updates };
}

function preserveCurrentNotificationStatus(
  incoming: SdkSessionInfo,
  current: SdkSessionInfo | undefined,
): SdkSessionInfo {
  const currentStatus = notificationStatusFromSession(current);
  const incomingStatus = notificationStatusFromSession(incoming);
  if (!hasNotificationStatus(incomingStatus) && hasNotificationStatus(currentStatus)) {
    return applyNotificationStatus(incoming, currentStatus);
  }
  if (!isIncomingNotificationStatusStale(currentStatus, incomingStatus)) return incoming;
  return applyNotificationStatus(incoming, currentStatus);
}

export function setSdkSessionsWithNotificationFreshness(sessions: SdkSessionInfo[]): void {
  const state = useStore.getState();
  const currentById = new Map(state.sdkSessions.map((session) => [session.sessionId, session]));
  const nextSessions = sessions.map((session) =>
    preserveCurrentNotificationStatus(session, currentById.get(session.sessionId)),
  );
  state.setSdkSessions(nextSessions);
  clearCachedActiveNotificationsForClearedStatuses(nextSessions);
}

export function applyNotificationStatusUpdate(sessionId: string, status: NotificationStatusSnapshot): boolean {
  if (!hasNotificationStatus(status)) return true;
  let applied = false;
  useStore.setState((state) => {
    const index = state.sdkSessions.findIndex((session) => session.sessionId === sessionId);
    if (index === -1) {
      if (isClearedNotificationStatus(status)) {
        const sessionNotifications = clearCachedActiveNotifications(state.sessionNotifications, sessionId);
        if (sessionNotifications !== state.sessionNotifications) return { sessionNotifications };
      }
      applied = true;
      return state;
    }
    const current = state.sdkSessions[index]!;
    if (isIncomingNotificationStatusStale(notificationStatusFromSession(current), status)) return state;
    const nextSession = applyNotificationStatus(current, status);
    const sessionNotifications = isClearedNotificationStatus(nextSession)
      ? clearCachedActiveNotifications(state.sessionNotifications, sessionId)
      : state.sessionNotifications;
    if (nextSession === current && sessionNotifications === state.sessionNotifications) {
      applied = true;
      return state;
    }
    const sdkSessions = state.sdkSessions.slice();
    sdkSessions[index] = nextSession;
    applied = true;
    return sessionNotifications === state.sessionNotifications
      ? { sdkSessions }
      : { sdkSessions, sessionNotifications };
  });
  return applied;
}

export function isClearedNotificationStatus(status: NotificationStatusSnapshot): boolean {
  return (
    status.activeNotificationCount === 0 &&
    (status.mutedNeedsInputNotificationCount ?? 0) === 0 &&
    (status.notificationStatusVersion !== undefined || status.notificationStatusUpdatedAt !== undefined)
  );
}

function hasActiveCachedNotifications(notifications: SessionNotification[] | undefined): boolean {
  return (
    notifications?.some((notification) => !notification.done && isActionableSessionNotification(notification)) ?? false
  );
}

function clearCachedActiveNotifications(
  sessionNotifications: Map<string, SessionNotification[]>,
  sessionId: string,
): Map<string, SessionNotification[]> {
  if (!hasActiveCachedNotifications(sessionNotifications.get(sessionId))) return sessionNotifications;
  const next = new Map(sessionNotifications);
  next.delete(sessionId);
  return next;
}

function clearCachedActiveNotificationsForClearedStatuses(sessions: SdkSessionInfo[]): void {
  const clearedSessionIds = sessions
    .filter((session) => isClearedNotificationStatus(notificationStatusFromSession(session)))
    .map((session) => session.sessionId);
  if (clearedSessionIds.length === 0) return;
  useStore.setState((state) => {
    let sessionNotifications = state.sessionNotifications;
    for (const sessionId of clearedSessionIds) {
      sessionNotifications = clearCachedActiveNotifications(sessionNotifications, sessionId);
    }
    if (sessionNotifications === state.sessionNotifications) return state;
    return { sessionNotifications };
  });
}

export function applySessionNotifications(
  sessionId: string,
  notifications: SessionNotification[],
  status: NotificationStatusSnapshot,
  options: { authoritativeStatus?: boolean } = {},
): boolean {
  const actionableNotifications = notifications.filter(isActionableSessionNotification);
  const incoming = summarizeNotificationStatus(actionableNotifications, status, options);
  let applied = false;
  useStore.setState((state) => {
    const sdkSession = state.sdkSessions.find((session) => session.sessionId === sessionId);
    if (isIncomingNotificationStatusStale(notificationStatusFromSession(sdkSession), incoming)) return state;

    let sessionNotifications = state.sessionNotifications;
    if (actionableNotifications.length === 0) {
      if (sessionNotifications.has(sessionId)) {
        sessionNotifications = new Map(sessionNotifications);
        sessionNotifications.delete(sessionId);
      }
    } else if (sessionNotifications.get(sessionId) !== actionableNotifications) {
      sessionNotifications = new Map(sessionNotifications);
      sessionNotifications.set(sessionId, actionableNotifications);
    }

    const index = state.sdkSessions.findIndex((session) => session.sessionId === sessionId);
    if (index === -1) {
      applied = true;
      return sessionNotifications === state.sessionNotifications ? state : { sessionNotifications };
    }
    const currentSession = state.sdkSessions[index]!;
    const nextSession = applyNotificationStatus(currentSession, incoming);
    applied = true;
    if (nextSession === currentSession && sessionNotifications === state.sessionNotifications) return state;
    const sdkSessions = nextSession === currentSession ? state.sdkSessions : state.sdkSessions.slice();
    if (nextSession !== currentSession) sdkSessions[index] = nextSession;
    return sessionNotifications === state.sessionNotifications
      ? { sdkSessions }
      : { sessionNotifications, sdkSessions };
  });
  if (applied && options.authoritativeStatus) {
    // An authoritative list holds every user-visible notification, so a needs-input
    // draft whose prompt is done or absent is finished. The server prunes its copy itself.
    useStore
      .getState()
      .retainNeedsInputDrafts(
        sessionId,
        new Set(notifications.filter((notification) => !notification.done).map((notification) => notification.id)),
      );
  }
  return applied;
}

/** Store a server-returned notification after a request that changed it, such as snooze or its cancellation. */
export function applyServerNotification(sessionId: string, notification: SessionNotification): void {
  const state = useStore.getState();
  const notifications = state.sessionNotifications.get(sessionId);
  if (!notifications) return;
  const next = notifications.map((entry) => (entry.id === notification.id ? notification : entry));
  const session = state.sdkSessions.find((entry) => entry.sessionId === sessionId);
  applySessionNotifications(sessionId, next, notificationStatusFromSession(session));
}
