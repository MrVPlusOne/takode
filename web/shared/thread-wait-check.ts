/**
 * Takode's reminder to a leader about threads it still marks Waiting although what they waited on
 * has ended, or nothing will end it (`server/bridge/leader-wait-check.ts`). The leader alone sets a
 * thread's status, so Takode asks it to settle the thread instead of clearing the status itself.
 */
export const THREAD_WAIT_CHECK_SOURCE = {
  sessionId: "system:leader-thread-wait-check",
  sessionLabel: "Waiting Check",
} as const;

/** First words of every Waiting Check message, which the feed chip reads its summary after. */
export const THREAD_WAIT_CHECK_TAG = "[Waiting check]";

/** One thread a Waiting Check asks the leader to settle. */
export interface WaitingCheckItem {
  /** The thread's address, such as `q-12` or `t-34`. */
  thread: string;
  /** When the leader marked it Waiting. */
  since: number;
  /** The leader's Waiting summary. */
  summary: string;
  /** Why nothing is left running for it, such as "q-12 is done". */
  why: string;
  /** User requests there still without an answer (`u12`). */
  pendingRequestIds: string[];
}

/** The text of a Waiting Check message, which the leader acts on. */
export function formatWaitingCheck(items: WaitingCheckItem[]): string {
  const lines = items.map((item) => {
    const since = new Date(item.since).toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
    });
    const owed =
      item.pendingRequestIds.length > 0 ? ` Unanswered requests there: ${item.pendingRequestIds.join(", ")}.` : "";
    return `- ${item.thread}, Waiting since ${since} ("${item.summary}"): ${item.why}.${owed}`;
  });
  return [
    `${THREAD_WAIT_CHECK_TAG} ${items.length === 1 ? "A thread you marked Waiting has" : `${items.length} threads you marked Waiting have`} nothing left running for them:`,
    ...lines,
    "For each one: if the user still needs something there (an answer to its requests, or the result), post it there as an answer, then mark the thread `{[(Thread Ready: <thread> | summary)]}`. If it still waits, mark `{[(Thread Waiting: <thread> | what it waits on)]}` naming the quest it waits on, and set a `takode timer` (with `--check` when you can) for anything outside Takode.",
    "Takode never changes a thread's status itself; it asks again tomorrow about a thread still Waiting with nothing tied to it.",
  ].join("\n");
}
