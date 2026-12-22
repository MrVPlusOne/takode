/**
 * Where a linked notification stands for the user, kept current wherever links to it show.
 *
 * The browser holds the notifications of the conversations it opened and of leaders with something
 * open, but not a question another session closed long ago. So a link asks the server for its own
 * notification, together with the other links that appeared at the same time, and again when that
 * session's notifications change while it was still open.
 */
import { useEffect, useSyncExternalStore } from "react";
import { api } from "../api.js";
import { formatSnoozeUntil } from "../components/NeedsInputSnoozeControl.js";
import { useStore } from "../store.js";
import type { SessionNotification } from "../types.js";

export type LinkedNotification = SessionNotification | "missing";

const known = new Map<string, LinkedNotification>();
/** IDs to ask for in the next request, by session. */
const wanted = new Map<string, Set<string>>();
const listeners = new Set<() => void>();
let scheduled = false;

const keyOf = (sessionId: string, id: string) => `${sessionId}:${id}`;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function want(sessionId: string, id: string): void {
  const ids = wanted.get(sessionId) ?? new Set<string>();
  wanted.set(sessionId, ids.add(id));
  if (scheduled) return;
  scheduled = true;
  queueMicrotask(() => {
    scheduled = false;
    const requests = [...wanted];
    wanted.clear();
    for (const [session, asked] of requests) void load(session, [...asked]);
  });
}

async function load(sessionId: string, ids: string[]): Promise<void> {
  try {
    const found = new Map(
      (await api.getSessionNotifications(sessionId, { ids })).map((notification) => [notification.id, notification]),
    );
    for (const id of ids) known.set(keyOf(sessionId, id), found.get(id) ?? "missing");
    for (const listener of listeners) listener();
  } catch (error) {
    console.warn(`[links] Could not load notifications ${ids.join(", ")}:`, error);
  }
}

/** The linked notification for a click that comes before it loaded. */
export async function loadLinkedNotification(sessionId: string, id: string): Promise<LinkedNotification | null> {
  await load(sessionId, [id]);
  return known.get(keyOf(sessionId, id)) ?? null;
}

/**
 * The linked notification as last known; null until it first loads. `version` changes whenever one of
 * the session's notifications does (`notificationStatusVersion` of its row).
 */
export function useLinkedNotification(
  sessionId: string | null,
  id: string,
  version: number | undefined,
): LinkedNotification | null {
  const live = useStore((s) =>
    sessionId ? s.sessionNotifications.get(sessionId)?.find((entry) => entry.id === id) : undefined,
  );
  const loaded = useSyncExternalStore(subscribe, () => (sessionId ? known.get(keyOf(sessionId, id)) : undefined));
  // A closed one stays closed; reopened, it is in the live list again.
  const settled = loaded !== undefined && loaded !== "missing" && loaded.done;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` is when to ask again
  useEffect(() => {
    if (sessionId && !live && !settled) want(sessionId, id);
  }, [sessionId, id, live, settled, version]);
  // Kept for when it leaves the live list, so the link doesn't fall back to an older state.
  useEffect(() => {
    if (sessionId && live) known.set(keyOf(sessionId, id), live);
  }, [sessionId, id, live]);
  return live ?? loaded ?? null;
}

export type NotificationLinkState = "waiting" | "later" | "answered" | "dismissed" | "replaced" | "unread" | "read";

export function notificationLinkState(notification: SessionNotification): NotificationLinkState {
  if (notification.category !== "needs-input") return notification.done ? "read" : "unread";
  if (notification.replacedBy) return "replaced";
  if (notification.done) return isDismissed(notification) ? "dismissed" : "answered";
  return notification.later || notification.muted || notification.snoozedUntil !== undefined ? "later" : "waiting";
}

/** Closed by the user without an answer. One an agent closed was answered in an ordinary message. */
function isDismissed(notification: SessionNotification): boolean {
  return notification.userDoneAt !== undefined && notification.resolutionNotice?.source === "manual";
}

/** The state in the words the Threads list uses. */
export const NOTIFICATION_LINK_STATE_LABELS: Record<NotificationLinkState, string> = {
  waiting: "Your turn",
  later: "Later",
  answered: "Answered",
  dismissed: "Dismissed",
  replaced: "Replaced",
  unread: "Unread",
  read: "Read",
};

/** The state's words, with until when it is put off. */
export function notificationLinkStatusLabel(notification: SessionNotification): string {
  const state = notificationLinkState(notification);
  const label = NOTIFICATION_LINK_STATE_LABELS[state];
  return state === "later" && notification.snoozedUntil !== undefined
    ? `${label}, until ${formatSnoozeUntil(notification.snoozedUntil)}`
    : label;
}

export function resetLinkedNotificationsForTest(): void {
  known.clear();
  wanted.clear();
}
