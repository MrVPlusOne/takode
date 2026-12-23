import type { LeaderThreadTabsProjectionTab } from "../../shared/leader-thread-tabs-projection.js";
import { attentionKindOf, type AttentionKind } from "../components/AttentionKind.js";
import { questOf } from "./global-needs-input.js";
import type { NextAttentionItem } from "./next-attention.js";
import { ALL_THREADS_KEY, MAIN_THREAD_KEY, normalizeThreadKey } from "./thread-projection.js";

/**
 * What waits on the user, by thread: the rows of the Threads view's waiting part and what its count
 * counts, from one function so the number and the rows always agree. A leader's items are in its
 * threads (a question asked in a quest's thread, else in the thread it was asked in; Main's in the
 * leader log), a question another session (a leader's worker) asks about one of a leader's quests in
 * that quest, and everything else of a session that is no leader's in one row for that session. A
 * leader has such a row too when it is listed itself (`leaderMark`), not a thread of its.
 */

/** The leaders whose threads the list shows, with the quest threads in their status rows. */
export interface AttentionThreadOwners {
  leaders: readonly { leaderId: string; ownThreads: ReadonlySet<string> }[];
  /**
   * The leader whose row stands for a quest in more than one leader's tabs (handed from one to the
   * other): the one whose board holds it, else the first listed.
   */
  questLeader: ReadonlyMap<string, string>;
}

/** One place in the list: a leader's thread, or a session that is no leader's. */
export interface AttentionThreadRef {
  /** The row's key (`threadRowKey` for a leader's thread). */
  key: string;
  sessionId: string;
  /** The row's thread: `ALL_THREADS_KEY` for a leader's Main (its leader log). */
  threadKey: string;
  /** False for a session as a whole: one that is no leader's, or a leader listed itself (`leaderMark`). */
  leader: boolean;
}

/** A thread something waits in, with its items in queue order. */
export interface WaitingThread extends AttentionThreadRef {
  items: NextAttentionItem[];
}

/** The owners of `leaders`' threads, in the order the list shows the leaders. */
export function attentionThreadOwners(
  leaders: readonly {
    leaderId: string;
    tabs: readonly Pick<LeaderThreadTabsProjectionTab, "threadKey" | "questId" | "ownership">[];
  }[],
): AttentionThreadOwners {
  const questLeader = new Map<string, string>();
  const firstListed = new Map<string, string>();
  for (const { leaderId, tabs } of leaders) {
    for (const tab of tabs) {
      if (!tab.questId) continue;
      const questId = normalizeThreadKey(tab.questId);
      if (tab.ownership === "own") questLeader.set(questId, leaderId);
      if (!firstListed.has(questId)) firstListed.set(questId, leaderId);
    }
  }
  for (const [questId, leaderId] of firstListed) if (!questLeader.has(questId)) questLeader.set(questId, leaderId);
  return {
    leaders: leaders.map(({ leaderId, tabs }) => ({
      leaderId,
      ownThreads: new Set(tabs.map((tab) => normalizeThreadKey(tab.threadKey))),
    })),
    questLeader,
  };
}

/** A leader's row key for a thread (Main's items are read in the leader log). */
export function threadRowKey(leaderId: string, threadKey: string): string {
  return `${leaderId}:${threadKey === MAIN_THREAD_KEY ? ALL_THREADS_KEY : threadKey}`;
}

/** The row of a session as a whole. */
export function sessionRowKey(sessionId: string): string {
  return `session:${sessionId}`;
}

/** The place `item` is in (see the module comment). */
export function attentionThreadOf(item: NextAttentionItem, owners: AttentionThreadOwners): AttentionThreadRef {
  const leaderThread = (leaderId: string, threadKey: string): AttentionThreadRef => {
    // A quest's row is under the leader that holds it.
    const keeper = owners.questLeader.get(threadKey) ?? leaderId;
    const rowThread = threadKey === MAIN_THREAD_KEY ? ALL_THREADS_KEY : threadKey;
    return { key: threadRowKey(keeper, rowThread), sessionId: keeper, threadKey: rowThread, leader: true };
  };
  const isLeader = owners.leaders.some((leader) => leader.leaderId === item.sessionId);
  if (item.kind === "needs-input") {
    const quest = questOf(item.entry);
    if (isLeader) return leaderThread(item.sessionId, normalizeThreadKey(quest ?? item.threadKey ?? MAIN_THREAD_KEY));
    const questKey = quest ? normalizeThreadKey(quest) : null;
    const owner = questKey ? owners.leaders.find((leader) => leader.ownThreads.has(questKey)) : undefined;
    if (owner && questKey) return leaderThread(owner.leaderId, questKey);
  } else if (isLeader && item.threadKey) {
    return leaderThread(item.sessionId, normalizeThreadKey(item.threadKey));
  }
  return { key: sessionRowKey(item.sessionId), sessionId: item.sessionId, threadKey: MAIN_THREAD_KEY, leader: false };
}

/** The threads `queue`'s items are in, in queue order (a thread at its first item). */
export function waitingThreads(queue: readonly NextAttentionItem[], owners: AttentionThreadOwners): WaitingThread[] {
  const byKey = new Map<string, WaitingThread>();
  for (const item of queue) {
    const ref = attentionThreadOf(item, owners);
    const thread = byKey.get(ref.key);
    if (thread) thread.items.push(item);
    else byKey.set(ref.key, { ...ref, items: [item] });
  }
  return [...byKey.values()];
}

/** The count's one number and the kind its colour follows. */
export interface AttentionThreadCount {
  count: number;
  /** The most urgent kind waiting, as today's order puts it first: amber questions, red urgent, blue results, plain Your turn. */
  kind: AttentionKind;
  /** Threads with an open question (the number while `kind` is a question). */
  questionThreads: number;
  /** Every thread something waits in. */
  threads: number;
}

/**
 * What the count shows, by today's order (`byType`) in either order mode: while a question waits,
 * the threads with an open question, so amber with a large number never hides that one needs an
 * answer; otherwise every thread something waits in. Null when nothing waits.
 */
export function attentionThreadCount(
  byType: readonly NextAttentionItem[],
  owners: AttentionThreadOwners,
): AttentionThreadCount | null {
  // A question in Later asks for nothing until it comes back.
  const waiting = byType.filter((item) => item.kind !== "needs-input" || !item.entry.notification.later);
  const top = waiting[0];
  if (!top) return null;
  const threads = waitingThreads(waiting, owners);
  const questionThreads = threads.filter((thread) => thread.items.some((item) => item.kind === "needs-input")).length;
  const kind = attentionKindOf(top);
  return {
    count: kind === "needs-input" ? questionThreads : threads.length,
    kind,
    questionThreads,
    threads: threads.length,
  };
}
