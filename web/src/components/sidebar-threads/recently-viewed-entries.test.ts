import { describe, expect, it } from "vitest";
import type { AttentionThreadTitles } from "../../hooks/useAttentionThreadTitles.js";
import type { RecentSessionNode } from "../../utils/recent-sessions.js";
import type { ThreadListEntry } from "./assistant-thread-order.js";
import { recentlyViewedEntries } from "./recently-viewed-entries.js";
import type { ThreadRow } from "./SidebarThreadsMode.js";

// Recently viewed (Jiayi, Dec 22: a thread just read jumped from the top of the list to the middle of
// Other): the places the user viewed, in that order, drawn with the Threads list's own rows.

const node = (id: string, name: string, sessionNum: number) =>
  ({ leader: { id, name, sessionNum } }) as unknown as RecentSessionNode;
const NODES = new Map([
  ["lead", node("lead", "DevBox takode", 2851)],
  ["worker", node("worker", "Fix the tabs", 9)],
]);
const titles: AttentionThreadTitles = {
  titleFor: (_sessionId, threadKey) => (threadKey === "q-3" ? "An old finished quest" : undefined),
  hasThreadTabs: () => true,
};
const listed = (threadKey: string, extra: Partial<ThreadListEntry<ThreadRow>> = {}) =>
  ({
    row: { key: `lead:${threadKey}`, threadKey, title: `Listed ${threadKey}` },
    ...extra,
  }) as ThreadListEntry<ThreadRow>;

const entriesOf = (views: Parameters<typeof recentlyViewedEntries>[0], entries: ThreadListEntry<ThreadRow>[] = []) =>
  recentlyViewedEntries(views, entries, (id) => NODES.get(id), titles);

describe("recentlyViewedEntries", () => {
  it("keeps the order of the views and the list's own rows, whatever waits in them", () => {
    // In the list q-1 leads, since a result waits there; here the thread viewed last does.
    const waiting = listed("q-1", { lane: "read" });
    const quiet = listed("q-2");
    const entries = entriesOf(
      [
        { sessionId: "lead", threadKey: "q-2", viewedAt: 20 },
        { sessionId: "lead", threadKey: "q-1", viewedAt: 10 },
      ],
      [waiting, quiet, listed("q-9")],
    );
    expect(entries).toEqual([
      { ...quiet, viewedAt: 20 },
      { ...waiting, viewedAt: 10 },
    ]);
  });

  it("shows a quest handed between leaders once, as its keeper's row at the last view", () => {
    const kept = { row: { key: "other:q-5", threadKey: "q-5", questId: "q-5" } } as ThreadListEntry<ThreadRow>;
    const entries = entriesOf(
      [
        { sessionId: "lead", threadKey: "q-5", viewedAt: 30 },
        { sessionId: "other", threadKey: "q-5", viewedAt: 10 },
      ],
      [kept],
    );
    expect(entries).toEqual([{ ...kept, viewedAt: 30 }]);
  });

  it("gives a row to a place the list doesn't have, and leaves out sessions this browser doesn't know", () => {
    const entries = entriesOf([
      { sessionId: "lead", threadKey: "q-3", viewedAt: 40 },
      { sessionId: "worker", threadKey: null, viewedAt: 30 },
      { sessionId: "lead", threadKey: "main", viewedAt: 20 },
      { sessionId: "gone", threadKey: null, viewedAt: 10 },
    ]);
    expect(entries.map(({ row }) => [row.title, row.threadKey, row.questId, !!row.session])).toEqual([
      ["An old finished quest", "q-3", "q-3", false],
      ["Fix the tabs", "main", null, true],
      // Main's messages are read in the leader log.
      ["Leader log", "all", null, false],
    ]);
  });
});
