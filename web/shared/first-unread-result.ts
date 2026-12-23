import type { SessionNotification } from "../server/session-types.js";

/**
 * The first result the user hasn't read yet among the open review notifications with an
 * anchor message that `inThread` accepts. Opening an unread thread lands here.
 *
 * Answers and reports come first, oldest first; a finished quest only when nothing else is
 * unread. The leader's answer after a quest completes is what the user waits for, and the
 * Quest complete card sits right above it, so landing on the answer shows both.
 */
export function firstUnreadResult<
  T extends Pick<SessionNotification, "category" | "done" | "messageId" | "timestamp" | "unreadReason">,
>(notifications: ReadonlyArray<T> | undefined, inThread: (notification: T) => boolean): T | null {
  let first: T | null = null;
  for (const notification of notifications ?? []) {
    if (notification.category !== "review" || notification.done || !notification.messageId) continue;
    if (!inThread(notification)) continue;
    if (!first || readsBefore(notification, first)) first = notification;
  }
  return first;
}

type RankedResult = Pick<SessionNotification, "timestamp" | "unreadReason">;

function readsBefore(a: RankedResult, b: RankedResult): boolean {
  const aCompletion = a.unreadReason === "quest-complete";
  if (aCompletion !== (b.unreadReason === "quest-complete")) return !aCompletion;
  return a.timestamp < b.timestamp;
}
