// @vitest-environment jsdom
/**
 * The Threads view in the assistant order (the Assistant Order setting): threads something waits on
 * the user in come first, in the attention list's order and lanes, the rest after them in today's
 * order; and while the list is in use, rows hold their place and lane so none moves under the pointer.
 */
import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { AssistantAttention, AssistantPlace } from "../../utils/assistant-attention.js";
import { attentionPlaceKey, type NextAttentionItem } from "../../utils/next-attention.js";
import {
  assistantThreadEntries,
  holdThreadEntries,
  threadOfAttention,
  threadRowKey,
  useHeldThreadEntries,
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

describe("threadOfAttention", () => {
  const own = new Set(["q-1"]);
  it("puts a leader's items in their thread, Main when none, and a worker's question in the leader's quest", () => {
    expect(threadOfAttention(unread("u", "lead", "q-2"), "lead", own)).toBe("q-2");
    expect(threadOfAttention(unread("u", "lead", null), "lead", own)).toBe("main");
    const workerQuestion = {
      kind: "needs-input",
      key: "n",
      sessionId: "worker",
      threadKey: null,
      label: "n",
      timestamp: 1,
      entry: { notification: { id: "n-1", questId: "q-1" } },
    } as unknown as NextAttentionItem;
    expect(threadOfAttention(workerQuestion, "lead", own)).toBe("q-1");
    // Another leader's or session's items aren't this leader's.
    expect(threadOfAttention(unread("u", "other", "q-1"), "lead", own)).toBeNull();
    expect(threadOfAttention(workerQuestion, "lead", new Set())).toBeNull();
  });

  it("reads Main's items in the leader log row", () => {
    expect(threadRowKey("lead", "main")).toBe("lead:all");
    expect(threadRowKey("lead", "q-1")).toBe("lead:q-1");
  });
});

describe("assistantThreadEntries", () => {
  it("lists rows by their first place in the assistant queue, in its lane, then the rest in today's order", () => {
    // Today's order: q-1, q-2, q-3, q-4. The assistant order puts q-3 first (Now), then q-1 twice.
    const rows = ["q-1", "q-2", "q-3", "q-4"].map((key) => row(key));
    const items = [unread("a", "lead", "q-3"), unread("b", "lead", "q-1"), unread("c", "lead", "q-1")];
    const places = new Map<string, AssistantPlace>([
      [attentionPlaceKey(items[0]!), place("now", "Answer today")],
      // q-1's two results are one place.
      [attentionPlaceKey(items[1]!), place("think")],
    ]);
    const assistant: AssistantAttention = { queue: items, places };
    const entries = assistantThreadEntries(rows, assistant, (item) => item.threadKey);
    expect(entries.map((entry) => [entry.row.key, entry.lane ?? null])).toEqual([
      ["q-3", "now"],
      // Its two results are one row, where its place is.
      ["q-1", "think"],
      ["q-2", null],
      ["q-4", null],
    ]);
    expect(entries[0]!.place?.label?.step).toBe("Answer today");
  });

  it("leaves out items of threads the list doesn't show", () => {
    const entries = assistantThreadEntries(
      [row("q-1")],
      { queue: [unread("x", "lead", "q-9")], places: new Map() },
      (item) => item.threadKey,
    );
    expect(entries.map((entry) => entry.row.key)).toEqual(["q-1"]);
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
});
