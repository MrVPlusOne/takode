import type { LeaderThreadTabsProjectionTab } from "../../shared/leader-thread-tabs-projection.js";
import { ORDER_SECTION_OF, type AttentionLane, type OrderSection } from "../../shared/attention-order.js";
import { attentionKindOf, type AttentionKind } from "../components/AttentionKind.js";
import type { OrderedAttention } from "../hooks/useOrderedAttention.js";
import { questOf } from "./global-needs-input.js";
import {
  attentionItemPlace,
  attentionPlaceKey,
  attentionSection,
  isQuietAttentionItem,
  placedAttentionItem,
  type NextAttentionItem,
} from "./next-attention.js";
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

/**
 * One row of the Threads list something waits in, with the section the list shows it in. The list's
 * sections, a leader's Your turn and To read tabs, Next and the bell all come from these rows, so they
 * agree on what is left, how much of it and in which order.
 */
export interface AttentionRow extends WaitingThread {
  section: OrderSection;
  /** Its lane in the assistant order. */
  lane?: AttentionLane;
  /** Shown in Keep going, above its section. */
  flow?: boolean;
}

/** The rows of `queue` in list order: with the assistant order by its lanes, else by what waits there. */
export function attentionRows(
  { mode, queue, assistant }: Pick<OrderedAttention, "mode" | "queue" | "assistant">,
  owners: AttentionThreadOwners,
): AttentionRow[] {
  return waitingThreads(queue, owners).map((thread) => {
    if (mode !== "assistant") return { ...thread, section: plainSectionOf(thread.items) };
    const place = assistant.places.get(attentionPlaceKey(thread.items[0]!));
    const lane = place?.lane ?? "read";
    return { ...thread, lane, section: ORDER_SECTION_OF[lane], ...(place?.flow ? { flow: true } : {}) };
  });
}

/** Without the assistant order: what asks for an answer or a step is the user's turn, the rest is to read. */
export function plainSectionOf(items: readonly NextAttentionItem[]): OrderSection {
  const first = items.find((item) => !isQuietAttentionItem(item));
  if (!first) return "else";
  const kind = attentionSection(first);
  return kind === "unread" || kind === "notify-me" ? "read" : "turn";
}

/** The rows the user goes through: Your turn, then To read. What is in Other is theirs to leave. */
export function openAttentionRows(rows: readonly AttentionRow[]): AttentionRow[] {
  return rows.filter((row) => row.section !== "else");
}

/** One leader's rows; its worker's question about one of its quests is among them. */
export function leaderAttentionRows(rows: readonly AttentionRow[], leaderId: string): AttentionRow[] {
  return rows.filter((row) => row.leader && row.sessionId === leaderId);
}

/**
 * The items of `rows` in the order Next opens them: row by row, each row's own in queue order. Placed by
 * their row first, so the navigators' cursor walks rows as the list shows them.
 */
export function walkedItems(rows: readonly AttentionRow[]): NextAttentionItem[] {
  return openAttentionRows(rows).flatMap(({ items }) => {
    const rowPlace = attentionItemPlace(items[0]!);
    return items
      .filter((item) => !isQuietAttentionItem(item))
      .map((item) => placedAttentionItem(item, [...rowPlace, ...attentionItemPlace(item)]));
  });
}

/** The items of Keep going's rows, by key: Next goes to one that just arrived before walking on. */
export function flowItemKeys(rows: readonly AttentionRow[]): Set<string> {
  return new Set(rows.flatMap((row) => (row.flow ? row.items.map((item) => item.key) : [])));
}

/** What a row asks for, for its colour: a question first, then its first item's kind; FYI is its own. */
export function attentionRowKind(row: Pick<AttentionRow, "items" | "lane">): AttentionKind {
  const items = row.items.filter((item) => !isQuietAttentionItem(item));
  if (items.some((item) => item.kind === "needs-input")) return "needs-input";
  if (row.lane === "fyi") return "fyi";
  return attentionKindOf(items[0] ?? row.items[0]!);
}

/** What several rows ask for together: the colour steps down as the user clears them (see `attentionRowCount`). */
const KIND_STEPS: readonly AttentionKind[] = ["needs-input", "urgent", "notify-me", "unread", "your-turn", "fyi"];

/** The most pressing kind among `rows`; null when there are none. */
export function topAttentionKind(rows: readonly Pick<AttentionRow, "items" | "lane">[]): AttentionKind | null {
  const kinds = new Set(rows.map(attentionRowKind));
  return KIND_STEPS.find((kind) => kinds.has(kind)) ?? null;
}

/** The count's one number and the kind its colour follows. */
export interface AttentionThreadCount {
  count: number;
  /** The most pressing kind waiting: yellow questions, red urgent, blue results, plain Your turn, light blue FYI. */
  kind: AttentionKind;
  /** Threads with an open question (the number while `kind` is a question). */
  questionThreads: number;
  /** Every thread something waits in. */
  threads: number;
}

/**
 * What the count shows of `rows`: while a question waits, the threads with an open question, so yellow
 * with a large number never hides that one needs an answer; otherwise every row of the first two
 * sections. Null when both are empty: the user is through.
 */
export function attentionThreadCount(rows: readonly AttentionRow[]): AttentionThreadCount | null {
  const open = openAttentionRows(rows);
  const kind = topAttentionKind(open);
  if (!kind) return null;
  const questionThreads = open.filter((row) => attentionRowKind(row) === "needs-input").length;
  return {
    count: kind === "needs-input" ? questionThreads : open.length,
    kind,
    questionThreads,
    threads: open.length,
  };
}
