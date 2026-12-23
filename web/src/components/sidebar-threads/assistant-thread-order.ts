import { useEffect, useRef, useState } from "react";
import {
  ORDER_SECTION_OF,
  ORDER_SECTIONS,
  type AttentionLane,
  type OrderSection,
} from "../../../shared/attention-order.js";
import type { AssistantPlace } from "../../utils/assistant-attention.js";
import type { WaitingThread } from "../../utils/attention-threads.js";
import type { NextAttentionItem } from "../../utils/next-attention.js";

export { threadRowKey } from "../../utils/attention-threads.js";

/**
 * The Threads view's order: the threads something waits on the user in come first, in the attention
 * queue's order (with the Assistant Order setting, `utils/assistant-attention.ts`: the same lanes and
 * the same order), each in the lane of its first place there; then every other thread in today's
 * order.
 */

/** Where a row stands in the list: its lane, or Keep going on top of the sections, whatever its lane is. */
export type ListLane = AttentionLane | "flow";
export type ListSection = OrderSection | "flow";

export const LIST_SECTIONS: readonly ListSection[] = ["flow", ...ORDER_SECTIONS];

export function listSectionOf(lane: ListLane): ListSection {
  return lane === "flow" ? "flow" : ORDER_SECTION_OF[lane];
}

/** A row of the list as the assistant order places it. */
export interface ThreadListEntry<Row> {
  row: Row;
  /** Its lane, for a thread that waits on the user. */
  lane?: ListLane;
  /** Its first place in the attention list: the assistant's label and where a Not now goes. */
  place?: AssistantPlace;
  /** That place's first item: opening the row opens it, at the ask, as the attention list does. */
  item?: NextAttentionItem;
  /** Everything that waits in the thread, for its menu's actions and a second question. */
  thread?: WaitingThread;
  /**
   * The row is held where it was while it belongs further down: the user read, answered or put off
   * what waited there, or only something less pressing waits now. `leaving` once it is no longer held:
   * it folds away here before it shows below.
   */
  moved?: "held" | "leaving";
  /** In Recently viewed, when the user last viewed it. */
  viewedAt?: number;
}

const sectionRank = (lane: ListLane | undefined) => LIST_SECTIONS.indexOf(lane ? listSectionOf(lane) : "else");

const listLaneOf = (place: AssistantPlace): ListLane => (place.flow ? "flow" : place.lane);

/** Whether a row held in `held` belongs further down now, and is not only out of Keep going's half hour. */
function leftFor(live: ListLane | undefined, held: ListLane | undefined): boolean {
  return held === "flow" ? sectionRank(live) === sectionRank(undefined) : sectionRank(live) > sectionRank(held);
}

/** `entry` shown in `lane`, the one it had when it began to be held; everything else about it stays live. */
function heldIn<Row>(entry: ThreadListEntry<Row>, lane: ListLane | undefined): ThreadListEntry<Row> {
  const { lane: live, moved: _moved, ...rest } = entry;
  return {
    ...rest,
    ...(lane ? { lane } : {}),
    ...(leftFor(live, lane) ? { moved: "held" as const } : {}),
  };
}

/**
 * `rows` (in today's order) with the threads something waits in first, in `waiting`'s order (the
 * queue's: the assistant order's lanes, or today's sections), each at its first item and, in the
 * assistant order, in that item's lane (`placeOf`); then the rest in today's order. A thread no row
 * stands for yet (its thread list still loading, a session that is no leader's) gets one from
 * `rowFor`, so every waiting item has a row.
 */
export function waitingThreadEntries<Row extends { key: string }>(
  rows: readonly Row[],
  waiting: readonly WaitingThread[],
  placeOf: (item: NextAttentionItem) => AssistantPlace | undefined,
  rowFor: (thread: WaitingThread) => Row,
): ThreadListEntry<Row>[] {
  const byKey = new Map(rows.map((row) => [row.key, row]));
  const listed = new Set(waiting.map((thread) => thread.key));
  return [
    ...waiting.map((thread): ThreadListEntry<Row> => {
      const item = thread.items[0]!;
      const place = placeOf(item);
      return {
        row: byKey.get(thread.key) ?? rowFor(thread),
        item,
        thread,
        ...(place ? { lane: listLaneOf(place), place } : {}),
      };
    }),
    ...rows.filter((row) => !listed.has(row.key)).map((row) => ({ row })),
  ];
}

/**
 * `entries` as they stood in `held`: rows keep the place and lane they had, so nothing moves under
 * the pointer while the list is in use; a row that came since goes after the row before it now.
 * Rows that left are gone.
 */
export function holdThreadEntries<Row extends { key: string }>(
  entries: readonly ThreadListEntry<Row>[],
  held: readonly ThreadListEntry<Row>[],
): ThreadListEntry<Row>[] {
  const heldAt = new Map(held.map((entry, index) => [entry.row.key, { index, entry }]));
  const kept: ThreadListEntry<Row>[] = entries
    .filter((entry) => heldAt.has(entry.row.key))
    .map((entry) => {
      const { index, entry: before } = heldAt.get(entry.row.key)!;
      // Only its place and lane hold: its words (news, the assistant's step) stay live.
      return { at: index, entry: heldIn(entry, before.lane) };
    })
    .sort((a, b) => a.at - b.at)
    .map(({ entry }) => entry);
  entries.forEach((entry, index) => {
    if (heldAt.has(entry.row.key)) return;
    const previous = entries[index - 1];
    const after = previous ? kept.findIndex((candidate) => candidate.row.key === previous.row.key) : -1;
    kept.splice(after + 1, 0, entry);
  });
  return kept;
}

/**
 * `entries`, held as they were `shown` when `holding` turned on (a row already held for being open
 * included) until it turns off (`holdThreadEntries`).
 */
export function useHeldThreadEntries<Row extends { key: string }>(
  entries: ThreadListEntry<Row>[],
  holding: boolean,
  shown: ThreadListEntry<Row>[] | null,
): ThreadListEntry<Row>[] {
  const held = useRef<ThreadListEntry<Row>[] | null>(null);
  if (!holding) {
    held.current = null;
    return entries;
  }
  held.current ??= shown && !shown.some((entry) => entry.moved === "leaving") ? shown : entries;
  return holdThreadEntries(entries, held.current);
}

/** The open thread's row and the rows still waiting that the list showed above it, each in the lane it had. */
interface OpenRowPin {
  key: string;
  lane: ListLane | undefined;
  above: { key: string; lane: ListLane | undefined }[];
}

/**
 * `entries` with the row of the thread the user has open (`openKey`) between the neighbours the list
 * showed it with (`shown`) when they opened it, until they leave it: opening it, reading its results or
 * putting it off never moves it past another row. The rows above it keep it there, so they stay above it
 * in their order (Jiayi, Dec 22: held by its rank instead, the pressed row fell behind the next one).
 *
 * A row above it that belongs further down now, such as the thread read just before, goes there at once
 * (Jiayi, Dec 23: rows dealt with stayed, dimmed, long after they had left those threads). Only while the
 * list is in use (`inUse`) does it stay, so nothing moves under the mouse.
 *
 * What can still move the open row down is news in a section above its own (a question in Your turn while
 * a row of To read is open); news in its own section comes right after it. A row nothing waited in goes up
 * when something new waits there.
 */
export function useOpenRowHeld<Row extends { key: string }>(
  entries: ThreadListEntry<Row>[],
  openKey: string | null,
  inUse: boolean,
  shown: ThreadListEntry<Row>[] | null,
): ThreadListEntry<Row>[] {
  const pinned = useRef<OpenRowPin | null>(null);
  const live = new Map(entries.map((entry) => [entry.row.key, entry]));
  if (pinned.current?.key !== openKey) {
    // Until the list knows the row (still loading), none is held.
    pinned.current = openKey ? (pinRow(shown ?? [], openKey) ?? pinRow(entries, openKey)) : null;
  }
  const open = openKey ? live.get(openKey) : undefined;
  if (!pinned.current || !open) return entries;
  if (!pinned.current.lane && sectionRank(open.lane) < sectionRank(undefined)) {
    pinned.current = pinRow(entries, open.row.key)!;
  }
  // For good: what arrives there later is news, which comes after the open row.
  if (!inUse) {
    pinned.current.above = pinned.current.above.filter(({ key, lane }) => !leftFor(live.get(key)?.lane, lane));
  }
  const pin = pinned.current;
  const held = [...pin.above, pin].flatMap(({ key, lane }) => {
    const entry = live.get(key);
    // Something new waits in a row above: it goes up, which leaves the open row where it is.
    if (!entry || (key !== pin.key && sectionRank(entry.lane) < sectionRank(lane))) return [];
    return [heldIn(liveLane(entry), lane)];
  });
  const heldKeys = new Set(held.map((entry) => entry.row.key));
  const rest = entries.filter((entry) => !heldKeys.has(entry.row.key));
  const place = new Map(entries.map((entry, index) => [entry.row.key, index]));
  return LIST_SECTIONS.flatMap((_, section) => {
    const inSection = (entry: ThreadListEntry<Row>) => sectionRank(entry.lane) === section;
    const result = held.filter(inSection);
    // Above the open row's section, other rows go where the order puts them among the rows still in it.
    const placed = section < sectionRank(pin.lane) ? result.filter((entry) => inSection(live.get(entry.row.key)!)) : [];
    for (const entry of rest.filter(inSection)) {
      const next = placed.find((candidate) => place.get(candidate.row.key)! > place.get(entry.row.key)!);
      result.splice(next ? result.indexOf(next) : result.length, 0, entry);
    }
    return result;
  });
}

function pinRow<Row extends { key: string }>(list: readonly ThreadListEntry<Row>[], key: string): OpenRowPin | null {
  const at = list.findIndex((entry) => entry.row.key === key);
  if (at < 0) return null;
  return { key, lane: list[at]!.lane, above: list.slice(0, at).map(({ row, lane }) => ({ key: row.key, lane })) };
}

/** An entry with its own lane back, where an earlier hold replaced it (`place` keeps what it is now). */
function liveLane<Row>(entry: ThreadListEntry<Row>): ThreadListEntry<Row> {
  if (!entry.moved) return entry;
  const { lane: _lane, ...rest } = entry;
  return { ...rest, ...(entry.place ? { lane: listLaneOf(entry.place) } : {}) };
}

/** How long a held row takes to fold away once nothing holds it. */
export const ROW_LEAVE_MS = 280;

/**
 * `entries` with the rows that were held in a section they had left (`moved`) folding away there for
 * `leaveMs` once nothing holds them, before they show where they belong. A row jumping away at the
 * moment the user left it gave no hint of what became of it.
 */
export function useLeavingRows<Row extends { key: string }>(
  entries: ThreadListEntry<Row>[],
  leaveMs: number,
): ThreadListEntry<Row>[] {
  const before = useRef<ThreadListEntry<Row>[]>([]);
  /** `above`: the rows shown above it as it began to fold away, nearest first. */
  const leaving = useRef(new Map<string, { lane: ListLane; above: string[]; until: number }>());
  const [, redraw] = useState(0);
  const now = Date.now();
  if (leaveMs > 0) {
    before.current.forEach((entry, index) => {
      if (entry.moved !== "held" || !entry.lane || leaving.current.has(entry.row.key)) return;
      const current = entries.find((candidate) => candidate.row.key === entry.row.key);
      if (!current || current.moved) return;
      const above = before.current.slice(0, index).map((candidate) => candidate.row.key);
      leaving.current.set(entry.row.key, { lane: entry.lane, above: above.reverse(), until: now + leaveMs });
    });
  }
  let result = entries;
  for (const [key, { lane, above, until }] of leaving.current) {
    const entry = result.find((candidate) => candidate.row.key === key);
    // Gone, held again, or folded away: back to where it belongs.
    if (!entry || entry.moved || until <= now) {
      leaving.current.delete(key);
      continue;
    }
    result = placeBelow(
      result.filter((candidate) => candidate !== entry),
      { ...entry, lane, moved: "leaving" },
      above,
    );
  }
  const next = Math.min(...[...leaving.current.values()].map((row) => row.until));
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(() => redraw((count) => count + 1), Math.max(0, next - Date.now()) + 10);
    return () => clearTimeout(timer);
  }, [next]);
  before.current = result;
  return result;
}

/** `entries` with `entry` under the nearest row of `above` that is in its section, else first in its section. */
function placeBelow<Row extends { key: string }>(
  entries: ThreadListEntry<Row>[],
  entry: ThreadListEntry<Row>,
  above: readonly string[],
): ThreadListEntry<Row>[] {
  const section = sectionRank(entry.lane);
  const inSection = new Map(
    entries.flatMap(({ row, lane }, index) => (sectionRank(lane) === section ? [[row.key, index] as const] : [])),
  );
  const neighbour = above.find((key) => inSection.has(key));
  const start = entries.findIndex(({ lane }) => sectionRank(lane) >= section);
  const at = neighbour !== undefined ? inSection.get(neighbour)! + 1 : start < 0 ? entries.length : start;
  return [...entries.slice(0, at), entry, ...entries.slice(at)];
}
