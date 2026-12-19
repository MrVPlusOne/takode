import { useRef } from "react";
import type { AttentionLane } from "../../../shared/attention-order.js";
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

/** A row of the list as the assistant order places it. */
export interface ThreadListEntry<Row> {
  row: Row;
  /** Its lane, for a thread that waits on the user. */
  lane?: AttentionLane;
  /** Its first place in the attention list: the Scribe's label and where a Not now goes. */
  place?: AssistantPlace;
  /** That place's first item: opening the row opens it, at the ask, as the attention list does. */
  item?: NextAttentionItem;
  /** Everything that waits in the thread, for its menu's actions and a second question. */
  thread?: WaitingThread;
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
        ...(place ? { lane: place.lane, place } : {}),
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
      // Only its place and lane hold: its words (news, the Scribe's step) stay live.
      const { lane: _lane, ...live } = entry;
      return { at: index, entry: { ...live, ...(before.lane ? { lane: before.lane } : {}) } };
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

/** `entries`, held as they were when `holding` turned on until it turns off (`holdThreadEntries`). */
export function useHeldThreadEntries<Row extends { key: string }>(
  entries: ThreadListEntry<Row>[],
  holding: boolean,
): ThreadListEntry<Row>[] {
  const held = useRef<ThreadListEntry<Row>[] | null>(null);
  if (!holding) {
    held.current = null;
    return entries;
  }
  held.current ??= entries;
  return holdThreadEntries(entries, held.current);
}

/**
 * `entries` with the row of the thread the user has open (`openKey`) kept where it stood when they
 * opened it, lane included, until they leave it: reading its results or putting it off never moves
 * the row under them while they are in it.
 */
export function useOpenRowHeld<Row extends { key: string }>(
  entries: ThreadListEntry<Row>[],
  openKey: string | null,
): ThreadListEntry<Row>[] {
  const pinned = useRef<{ key: string; index: number; lane: AttentionLane } | null>(null);
  if (pinned.current?.key !== openKey) {
    // Where it stands as the user opens it; the row they leave goes back to its own place.
    const index = openKey ? entries.findIndex((entry) => entry.row.key === openKey) : -1;
    const lane = index >= 0 ? entries[index]!.lane : undefined;
    // Only a row something waits in can move under the user; until the list knows it (still loading), none is held.
    pinned.current = openKey && lane ? { key: openKey, index, lane } : null;
  }
  const pin = pinned.current;
  const at = pin ? entries.findIndex((entry) => entry.row.key === pin.key) : -1;
  if (!pin || at < 0) return entries;
  const { lane: _lane, ...live } = entries[at]!;
  const result = entries.filter((_, index) => index !== at);
  result.splice(Math.min(pin.index, result.length), 0, { ...live, lane: pin.lane });
  return result;
}
