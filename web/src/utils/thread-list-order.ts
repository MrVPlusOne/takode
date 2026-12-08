import type { ThreadGroupId } from "../components/ThreadTabGroups.js";

/**
 * The one order of a leader's threads in a list: the sessions panel's Threads view (every leader's)
 * and each leader's Home (its own) sort by it, so both agree.
 *
 * Threads that need the user stay on top so none sinks below threads the user already dealt with:
 * questions first, then unread results, each newest first. The rest follow the user's last interaction,
 * like a chat app, so a thread just read stays near the top after its result is read.
 */

/** A thread as the order reads it. */
export interface ThreadOrderItem {
  /** Its status: a question for the user, an unread result, work going on, or none. */
  group: ThreadGroupId;
  /** When the user last dealt with it (wrote, read a result, answered, viewed); 0 when never. */
  at: number;
  /** When its question or unread result came, for a thread that needs the user; else 0. */
  noticeAt: number;
  /** Its own latest activity, between threads the user dealt with at the same time. */
  activityAt: number;
}

/** Whether a thread in this group is kept on top: it has a question or an unread result. */
export function isThreadKeptOnTop(group: ThreadGroupId): boolean {
  return group === "needs-input" || group === "new-results";
}

/**
 * Sorts threads: questions, then unread results, each by when it came, then the rest by when the
 * user last dealt with them; newest first in each.
 */
export function orderThreads<T>(items: readonly T[], of: (item: T) => ThreadOrderItem): T[] {
  const keyed = items.map((item) => {
    const thread = of(item);
    const rank = thread.group === "needs-input" ? 2 : thread.group === "new-results" ? 1 : 0;
    return { item, rank, time: rank ? thread.noticeAt || thread.at : thread.at, activityAt: thread.activityAt };
  });
  keyed.sort((a, b) => b.rank - a.rank || b.time - a.time || b.activityAt - a.activityAt);
  return keyed.map((entry) => entry.item);
}
