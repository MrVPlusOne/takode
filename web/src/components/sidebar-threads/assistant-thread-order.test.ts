// @vitest-environment jsdom
/**
 * The Threads view's order: threads something waits on the user in come first, in the attention
 * queue's order (and, with the Assistant Order setting, its lanes), the rest after them in today's
 * order; and while the list is in use, rows hold their place and lane so none moves under the pointer.
 */
import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { AssistantPlace } from "../../utils/assistant-attention.js";
import type { WaitingThread } from "../../utils/attention-threads.js";
import { attentionPlaceKey, type NextAttentionItem } from "../../utils/next-attention.js";
import {
  holdThreadEntries,
  useHeldThreadEntries,
  waitingThreadEntries,
  useOpenRowHeld,
  type ThreadListEntry,
} from "./assistant-thread-order.js";

type Row = { key: string };
const row = (key: string): Row => ({ key });

function unread(key: string, sessionId: string, threadKey: string | null): NextAttentionItem {
  return { kind: "unread", key, sessionId, threadKey, label: key, timestamp: 1 };
}

function place(lane: AssistantPlace["lane"], step?: string): AssistantPlace {
  return {
    lane,
    since: 1,
    ...(step ? { label: { effort: "quick", waits: "next", step, at: 1 } } : {}),
    ref: { sessionId: "lead", ref: "q-1" },
  };
}

describe("waitingThreadEntries", () => {
  // The waiting threads as `waitingThreads` gives them: in the queue's order, each with its items.
  const waiting = (key: string, ...items: NextAttentionItem[]): WaitingThread => ({
    key,
    sessionId: "lead",
    threadKey: key,
    leader: true,
    items,
  });

  it("lists waiting threads first in the queue's order and lane, then the rest in today's order", () => {
    // Today's order: q-1, q-2, q-3, q-4. The assistant order puts q-3 first (Now), then q-1's two results.
    const rows = ["q-1", "q-2", "q-3", "q-4"].map((key) => row(key));
    const items = [unread("a", "lead", "q-3"), unread("b", "lead", "q-1"), unread("c", "lead", "q-1")];
    const places = new Map<string, AssistantPlace>([
      [attentionPlaceKey(items[0]!), place("now", "Answer today")],
      // q-1's two results are one place.
      [attentionPlaceKey(items[1]!), place("think")],
    ]);
    const entries = waitingThreadEntries(
      rows,
      [waiting("q-3", items[0]!), waiting("q-1", items[1]!, items[2]!)],
      (item) => places.get(attentionPlaceKey(item)),
      (thread) => row(thread.key),
    );
    expect(entries.map((entry) => [entry.row.key, entry.lane ?? null, entry.item?.key ?? null])).toEqual([
      ["q-3", "now", "a"],
      // Its two results are one row, opened at its first.
      ["q-1", "think", "b"],
      ["q-2", null, null],
      ["q-4", null, null],
    ]);
    expect(entries[0]!.place?.label?.step).toBe("Answer today");
    expect(entries[1]!.thread?.items.map((item) => item.key)).toEqual(["b", "c"]);
  });

  it("gives a waiting thread the list has no row for a row of its own, so nothing that waits is left out", () => {
    // q-9's thread list hasn't loaded (or it is a session that is no leader's): it still gets a row.
    const entries = waitingThreadEntries(
      [row("q-1")],
      [waiting("q-9", unread("x", "lead", "q-9"))],
      () => undefined,
      (thread) => row(`made:${thread.key}`),
    );
    expect(entries.map((entry) => entry.row.key)).toEqual(["made:q-9", "q-1"]);
  });
});

describe("holdThreadEntries", () => {
  const entry = (key: string, lane?: AssistantPlace["lane"]): ThreadListEntry<Row> => ({
    row: row(key),
    ...(lane ? { lane, place: place(lane, `${key} step`) } : {}),
  });

  it("keeps each row's place and lane while held, with its words live", () => {
    const held = [entry("q-1", "quick"), entry("q-2", "errand"), entry("q-3")];
    // A Scribe's label moved q-2 up into Now, and q-3 got a result in Think.
    const now = [
      { ...entry("q-2", "now"), place: place("now", "new step") },
      entry("q-1", "quick"),
      entry("q-3", "think"),
    ];
    const shown = holdThreadEntries(now, held);
    expect(shown.map((item) => [item.row.key, item.lane ?? null])).toEqual([
      ["q-1", "quick"],
      ["q-2", "errand"],
      ["q-3", null],
    ]);
    expect(shown[1]!.place?.label?.step).toBe("new step");
  });

  it("puts a row that came since after the row before it now, and drops rows that left", () => {
    const held = [entry("q-1"), entry("q-2"), entry("q-3")];
    const shown = holdThreadEntries([entry("q-3"), entry("q-9"), entry("q-1")], held);
    expect(shown.map((item) => item.row.key)).toEqual(["q-1", "q-3", "q-9"]);
    expect(holdThreadEntries([entry("q-9"), entry("q-2")], held).map((item) => item.row.key)).toEqual(["q-9", "q-2"]);
  });
});

describe("useHeldThreadEntries", () => {
  it("holds the order from when holding started until it stops", () => {
    const first = [{ row: row("q-1") }, { row: row("q-2") }];
    const swapped = [{ row: row("q-2") }, { row: row("q-1") }];
    const { result, rerender } = renderHook(({ entries, holding }) => useHeldThreadEntries(entries, holding), {
      initialProps: { entries: first, holding: true },
    });
    rerender({ entries: swapped, holding: true });
    expect(result.current.map((item) => item.row.key)).toEqual(["q-1", "q-2"]);
    rerender({ entries: swapped, holding: false });
    expect(result.current.map((item) => item.row.key)).toEqual(["q-2", "q-1"]);
  });
});

describe("useOpenRowHeld", () => {
  // Reading the open thread's results (or putting it off) can move its row; it stays where it stood
  // when the user opened it, lane included, until they leave the thread.
  it("keeps the open thread's row where it was until the user leaves it", () => {
    const entry = (key: string, lane?: AssistantPlace["lane"]): ThreadListEntry<Row> => ({
      row: row(key),
      ...(lane ? { lane } : {}),
    });
    const before = [entry("q-1", "new"), entry("q-2", "new"), entry("q-3", "quick")];
    const { result, rerender } = renderHook(({ entries, open }) => useOpenRowHeld(entries, open), {
      initialProps: { entries: before, open: null as string | null },
    });
    rerender({ entries: before, open: "q-1" });
    // Read: q-1 drops into Quick in the live order.
    const after = [entry("q-2", "new"), entry("q-3", "quick"), entry("q-1", "quick")];
    rerender({ entries: after, open: "q-1" });
    expect(result.current.map((item) => [item.row.key, item.lane])).toEqual([
      ["q-1", "new"],
      ["q-2", "new"],
      ["q-3", "quick"],
    ]);
    rerender({ entries: after, open: "q-2" });
    expect(result.current.map((item) => item.row.key)).toEqual(["q-2", "q-3", "q-1"]);
  });

  // Jiayi (Dec 20): the open thread's row, held at its old index in the whole list, ended up among
  // Think's rows once a row above it left, and the list named its FYI group a second time there.
  it("keeps the open row inside its own lane's run, so each lane is named once", () => {
    const entry = (key: string, lane?: AssistantPlace["lane"]): ThreadListEntry<Row> => ({
      row: row(key),
      ...(lane ? { lane } : {}),
    });
    const before = [entry("q-1", "new"), entry("q-2", "errand"), entry("q-3", "fyi"), entry("q-4", "think")];
    const { result, rerender } = renderHook(({ entries, open }) => useOpenRowHeld(entries, open), {
      initialProps: { entries: before, open: "q-3" as string | null },
    });
    // q-1 is answered and q-4 moves up into Think; q-5 arrives in FYI.
    const after = [entry("q-2", "errand"), entry("q-4", "think"), entry("q-5", "fyi"), entry("q-3", "fyi")];
    rerender({ entries: after, open: "q-3" });
    expect(result.current.map((item) => [item.row.key, item.lane])).toEqual([
      ["q-2", "errand"],
      ["q-4", "think"],
      // First in FYI, as when opened, not at index 2 between Errands and Think.
      ["q-3", "fyi"],
      ["q-5", "fyi"],
    ]);
    // Its lane emptied of other rows: it goes where FYI comes in the lane order, before rows nothing waits in.
    rerender({ entries: [entry("q-2", "errand"), entry("q-3", "quick"), entry("q-9")], open: "q-3" });
    expect(result.current.map((item) => [item.row.key, item.lane ?? null])).toEqual([
      ["q-2", "errand"],
      ["q-3", "fyi"],
      ["q-9", null],
    ]);
  });
});
