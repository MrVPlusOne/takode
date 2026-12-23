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
    // Today's order: q-1, q-2, q-3, q-4. The assistant order puts q-3 first (urgent), then q-1's two results.
    const rows = ["q-1", "q-2", "q-3", "q-4"].map((key) => row(key));
    const items = [unread("a", "lead", "q-3"), unread("b", "lead", "q-1"), unread("c", "lead", "q-1")];
    const places = new Map<string, AssistantPlace>([
      [attentionPlaceKey(items[0]!), place("urgent", "Answer today")],
      // q-1's two results are one place.
      [attentionPlaceKey(items[1]!), place("later")],
    ]);
    const entries = waitingThreadEntries(
      rows,
      [waiting("q-3", items[0]!), waiting("q-1", items[1]!, items[2]!)],
      (item) => places.get(attentionPlaceKey(item)),
      (thread) => row(thread.key),
    );
    expect(entries.map((entry) => [entry.row.key, entry.lane ?? null, entry.item?.key ?? null])).toEqual([
      ["q-3", "urgent", "a"],
      // Its two results are one row, opened at its first.
      ["q-1", "later", "b"],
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
    const held = [entry("q-1", "step"), entry("q-2", "read"), entry("q-3")];
    // A Scribe's label moved q-2 up to urgent, and q-3 got a result in Later.
    const now = [
      { ...entry("q-2", "urgent"), place: place("urgent", "new step") },
      entry("q-1", "step"),
      entry("q-3", "later"),
    ];
    const shown = holdThreadEntries(now, held);
    expect(shown.map((item) => [item.row.key, item.lane ?? null])).toEqual([
      ["q-1", "step"],
      ["q-2", "read"],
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
    const { result, rerender } = renderHook(({ entries, holding }) => useHeldThreadEntries(entries, holding, null), {
      initialProps: { entries: first, holding: true },
    });
    rerender({ entries: swapped, holding: true });
    expect(result.current.map((item) => item.row.key)).toEqual(["q-1", "q-2"]);
    rerender({ entries: swapped, holding: false });
    expect(result.current.map((item) => item.row.key)).toEqual(["q-2", "q-1"]);
  });
});

describe("useOpenRowHeld", () => {
  const entry = (key: string, lane?: AssistantPlace["lane"]): ThreadListEntry<Row> => ({
    row: row(key),
    ...(lane ? { lane, place: place(lane) } : {}),
  });
  type Props = { entries: ThreadListEntry<Row>[]; open: string | null; inUse?: boolean };
  /** The list as `ThreadsList` drives it: each render is given what the one before showed. */
  function openList(initialProps: Props) {
    let shown: ThreadListEntry<Row>[] | null = null;
    const { rerender } = renderHook(
      ({ entries, open, inUse = false }: Props) => {
        shown = useOpenRowHeld(useHeldThreadEntries(entries, inUse, shown), open, inUse, shown);
      },
      { initialProps },
    );
    return { rerender, rows: () => shown!.map((item) => [item.row.key, item.lane ?? null, item.moved ?? null]) };
  }
  const keys = (rows: ReturnType<ReturnType<typeof openList>["rows"]>) => rows.map(([key]) => key);

  // The user (Dec 22): opening one To read row after another, the pressed row went down by one and the
  // row below it came in front. And (Dec 23): the rows read before it stayed, dimmed, long after the user
  // had left them. So each goes as soon as the next is opened, and the opened one stays before its neighbour.
  it("lets the row read before go when the next is opened, which stays before its neighbour", () => {
    const { rerender, rows } = openList({
      entries: [entry("q-1", "read"), entry("q-2", "read"), entry("q-3", "read"), entry("q-9")],
      open: "q-1",
    });
    const oneRead = [entry("q-2", "read"), entry("q-3", "read"), entry("q-1"), entry("q-9")];
    const twoRead = [entry("q-3", "read"), entry("q-2"), entry("q-1"), entry("q-9")];
    const allRead = [entry("q-3"), entry("q-2"), entry("q-1"), entry("q-9")];
    rerender({ entries: oneRead, open: "q-1" });
    expect(keys(rows())).toEqual(["q-1", "q-2", "q-3", "q-9"]);
    expect(rows()[0]).toEqual(["q-1", "read", "held"]);
    rerender({ entries: oneRead, open: "q-2" });
    expect(keys(rows())).toEqual(["q-2", "q-3", "q-1", "q-9"]);
    rerender({ entries: twoRead, open: "q-2" });
    expect(rows()).toEqual([
      ["q-2", "read", "held"],
      ["q-3", "read", null],
      ["q-1", null, null],
      ["q-9", null, null],
    ]);
    rerender({ entries: allRead, open: "q-3" });
    expect(rows()[0]).toEqual(["q-3", "read", "held"]);
    expect(rows().filter(([, , moved]) => moved)).toHaveLength(1);
  });

  // The mouse is still over the list right after a press: nothing may move under it.
  it("keeps the row read before in place while the list is in use, then lets it go", () => {
    const { rerender, rows } = openList({ entries: [entry("q-1", "read"), entry("q-2", "read")], open: "q-1" });
    const oneRead = [entry("q-2", "read"), entry("q-1")];
    rerender({ entries: oneRead, open: "q-1", inUse: true });
    rerender({ entries: oneRead, open: "q-2", inUse: true });
    expect(rows()).toEqual([
      ["q-1", "read", "held"],
      ["q-2", "read", null],
    ]);
    rerender({ entries: oneRead, open: "q-2" });
    expect(rows()).toEqual([
      ["q-2", "read", null],
      ["q-1", null, null],
    ]);
    // A new result there is news: it comes after the open row, not back above it.
    rerender({ entries: [entry("q-1", "read"), entry("q-2", "read")], open: "q-2" });
    expect(keys(rows())).toEqual(["q-2", "q-1"]);
  });

  // An answered question whose thread has a new result, or a result the assistant judges FYI, is further
  // down the list now: a row above the open one goes there too, unread as it is.
  it("lets a row above go to a lower section it still waits in", () => {
    const { rerender, rows } = openList({ entries: [entry("q-1", "step"), entry("q-2", "read")], open: "q-2" });
    rerender({ entries: [entry("q-2", "read"), entry("q-1", "fyi")], open: "q-2" });
    expect(rows()).toEqual([
      ["q-2", "read", null],
      ["q-1", "fyi", null],
    ]);
  });

  it("lets a row dealt with go when the user opens one above it", () => {
    const { rerender, rows } = openList({
      entries: [entry("q-1", "read"), entry("q-2", "read"), entry("q-3", "read")],
      open: "q-2",
    });
    const read = [entry("q-1", "read"), entry("q-3", "read"), entry("q-2")];
    rerender({ entries: read, open: "q-2" });
    expect(keys(rows())).toEqual(["q-1", "q-2", "q-3"]);
    rerender({ entries: read, open: "q-1" });
    expect(rows()).toEqual([
      ["q-1", "read", null],
      ["q-3", "read", null],
      ["q-2", null, null],
    ]);
  });

  it("puts news of its own section after the open row, and news of a section above where it belongs", () => {
    const { rerender, rows } = openList({
      entries: [entry("q-1", "step"), entry("q-2", "read"), entry("q-3", "read"), entry("q-8"), entry("q-9")],
      open: "q-2",
    });
    // q-8 finished (To read is newest first), and q-9 asks something more pressing than q-1.
    rerender({
      entries: [
        entry("q-9", "blocked"),
        entry("q-1", "step"),
        entry("q-8", "read"),
        entry("q-3", "read"),
        entry("q-2"),
      ],
      open: "q-2",
    });
    expect(rows()).toEqual([
      ["q-9", "blocked", null],
      ["q-1", "step", null],
      ["q-2", "read", "held"],
      ["q-8", "read", null],
      ["q-3", "read", null],
    ]);
  });

  it("lets a row above the open one go up when something new waits there", () => {
    const { rerender, rows } = openList({
      entries: [entry("q-1", "step"), entry("q-2", "read"), entry("q-3", "read")],
      open: "q-3",
    });
    rerender({ entries: [entry("q-2", "blocked"), entry("q-1", "step"), entry("q-3", "read")], open: "q-3" });
    expect(keys(rows())).toEqual(["q-2", "q-1", "q-3"]);
  });

  // Viewing a thread moves it to the top of those nothing waits in; not while it is the open one.
  it("keeps a row nothing waits in where it was opened, until something waits there", () => {
    const { rerender, rows } = openList({ entries: [entry("q-1", "read"), entry("q-2"), entry("q-3")], open: "q-3" });
    rerender({ entries: [entry("q-1", "read"), entry("q-3"), entry("q-2")], open: "q-3" });
    expect(keys(rows())).toEqual(["q-1", "q-2", "q-3"]);
    rerender({ entries: [entry("q-3", "blocked"), entry("q-1", "read"), entry("q-2")], open: "q-3" });
    expect(keys(rows())).toEqual(["q-3", "q-1", "q-2"]);
  });
});
