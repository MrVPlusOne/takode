import { useRef } from "react";
import type { AttentionLane } from "../../../shared/attention-order.js";
import type { AssistantAttention, AssistantPlace } from "../../utils/assistant-attention.js";
import { attentionPlaceKey, type NextAttentionItem } from "../../utils/next-attention.js";
import { ALL_THREADS_KEY, MAIN_THREAD_KEY, normalizeThreadKey } from "../../utils/thread-projection.js";
import { questOf } from "../library/topic-questions.js";

/**
 * The Threads view in the assistant order (the Assistant Order setting): the threads something waits
 * on the user in come first, in the order of the attention list (`utils/assistant-attention.ts`, the
 * same lanes and the same order), each in the lane of its first place there; then every other thread
 * in today's order.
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
}

/**
 * The thread of a leader's attention item, as its rows count them: a question the leader asks in
 * its quest's thread, else in its own thread (Main when none); a question another session (its
 * worker) asks about one of the leader's quests, in that quest; any other item of the leader's in its
 * thread. Null for items that aren't the leader's.
 */
export function threadOfAttention(
  item: NextAttentionItem,
  leaderId: string,
  ownThreads: ReadonlySet<string>,
): string | null {
  if (item.kind === "needs-input") {
    const quest = questOf(item.entry);
    if (item.sessionId === leaderId) return normalizeThreadKey(quest ?? item.threadKey ?? MAIN_THREAD_KEY);
    return quest && ownThreads.has(normalizeThreadKey(quest)) ? normalizeThreadKey(quest) : null;
  }
  return item.sessionId === leaderId ? normalizeThreadKey(item.threadKey ?? MAIN_THREAD_KEY) : null;
}

/**
 * `rows` (in today's order) in the assistant order: each row an item of `assistant`'s queue falls in
 * (`rowOf`) at that item's place, in its lane; the rest after them, in today's order.
 */
export function assistantThreadEntries<Row extends { key: string }>(
  rows: readonly Row[],
  assistant: AssistantAttention,
  rowOf: (item: NextAttentionItem) => string | null,
): ThreadListEntry<Row>[] {
  const byKey = new Map(rows.map((row) => [row.key, row]));
  const waiting = new Map<string, ThreadListEntry<Row>>();
  for (const item of assistant.queue) {
    const key = rowOf(item);
    const row = key ? byKey.get(key) : undefined;
    if (!row || waiting.has(row.key)) continue;
    const place = assistant.places.get(attentionPlaceKey(item));
    waiting.set(row.key, { row, item, ...(place ? { lane: place.lane, place } : {}) });
  }
  return [...waiting.values(), ...rows.filter((row) => !waiting.has(row.key)).map((row) => ({ row }))];
}

/** A leader's row key for a thread (Main's items are read in the leader log). */
export function threadRowKey(leaderId: string, threadKey: string): string {
  return `${leaderId}:${threadKey === MAIN_THREAD_KEY ? ALL_THREADS_KEY : threadKey}`;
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
