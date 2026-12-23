// @vitest-environment jsdom
/**
 * The sessions panel's Threads view: every leader's threads (quest threads from each leader's synced
 * tab projection, its other threads, the leader log while Main waits) in one list, questions and
 * unread results kept on top, then the one the user last dealt with first; each row with its
 * leader's picture, news line and counts; then the leaders and the other sessions. Jiayi (Nov 1):
 * the panel is for finding the thread just used, like a chat app. Jiayi (Dec 8): unread results
 * sank below threads already read, so they join the questions on top, as on each leader's Home.
 */
import { useHomeLinesCache } from "../home/HomeExtras.js";
import { act, cleanup, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
// Today's attention queue, and with the Assistant Order setting on, its assistant order.
const queue = vi.hoisted(() => ({
  items: [] as unknown[],
  assistant: null as null | { queue: unknown[]; places: Map<string, unknown> },
  open: vi.fn(),
}));
vi.mock("../../hooks/useNextAttention.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../hooks/useNextAttention.js")>()),
  useNextAttention: () => ({
    queue: queue.assistant?.queue ?? queue.items,
    byType: queue.items,
    mode: queue.assistant ? "assistant" : "by-type",
    assistant: queue.assistant ?? { queue: [], places: new Map() },
    rows: [],
    open: queue.open,
  }),
}));
vi.mock("../../utils/global-needs-input.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  questOf: (entry: { questId?: string }) => entry.questId ?? null,
}));
// Home's news lines (`GET /topics/home-lines`), per leader: q-1 has the Scribe's line, q-4 none.
type HomeLineResponse = { text: string; at: number; source: string };
const homeLines = vi.hoisted(() =>
  vi.fn(
    async (leader: string, _quests: readonly string[]): Promise<{ lines: Record<string, HomeLineResponse> }> => ({
      lines:
        leader === "takode" ? { "q-1": { text: "Waiting on your pick of the layout", at: 1, source: "scribe" } } : {},
    }),
  ),
);
vi.mock("../../api/threads.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/threads.js")>();
  return { ...actual, threadApi: { ...actual.threadApi, homeLines } };
});
const putOffAttentionItem = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../../api/attention.js", () => ({ putOffAttentionItem }));
const navigateToSessionThread = vi.hoisted(() => vi.fn());
vi.mock("../../utils/routing.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/routing.js")>()),
  navigateToSessionThread,
}));
import type { LeaderThreadTabsProjectionTab } from "../../../shared/leader-thread-tabs-projection.js";
import { useStore } from "../../store.js";
import { resetRememberedFoldsForTest } from "../../utils/remembered-folds.js";
import type { RecentSessionNode } from "../../utils/recent-sessions.js";
import type { CommonSessionItemProps } from "../ArchivedSessionSection.js";
import { LEADER_THREAD_TABS_PROJECTION } from "../../../shared/leader-thread-tabs-projection.js";
import {
  createLeaderThreadTabsProjectionTab,
  createLeaderThreadTabsProjectionValue,
} from "../../test-fixtures/leader-thread-tabs-projection.js";
import { attentionPlaceKey, type NextAttentionItem } from "../../utils/next-attention.js";
import type { AssistantPlace } from "../../utils/assistant-attention.js";
import { attentionRows } from "../../utils/attention-threads.js";
import {
  SidebarThreadsMode,
  ThreadsModeNewButton,
  leaderCounts,
  threadOwnersOf,
  threadRows,
  useThreadsModeData,
  type LeaderThreadsInput,
} from "./SidebarThreadsMode.js";

afterEach(() => {
  useHomeLinesCache.setState({ byLeader: {} });
  cleanup();
  queue.items = [];
  queue.assistant = null;
  navigateToSessionThread.mockReset();
  putOffAttentionItem.mockClear();
  queue.open.mockClear();
});

function node(id: string, name: string): RecentSessionNode {
  return {
    leader: { id, name, isOrchestrator: true, sessionNum: 7, createdAt: 0 },
    workers: [],
    spaceId: "s",
    spaceName: "Takode",
    recentAt: 0,
  } as unknown as RecentSessionNode;
}

function tab(questId: string, overrides: Partial<LeaderThreadTabsProjectionTab> = {}): LeaderThreadTabsProjectionTab {
  return {
    threadKey: questId,
    questId,
    title: `Quest ${questId}`,
    journey: { currentPhaseId: "work" },
    completed: false,
    updatedAt: 1,
    groupChangedAt: 1,
    ...overrides,
  } as unknown as LeaderThreadTabsProjectionTab;
}

const TAKODE = node("takode", "DevBox takode");
const Acme = node("acme", "Daily Leader");
const LEADERS: LeaderThreadsInput[] = [
  {
    node: TAKODE,
    tabs: [
      tab("q-1", { groupChangedAt: 10 }),
      tab("q-2", { completed: true, groupChangedAt: 50 }),
      tab("q-4", { groupChangedAt: 20 }),
    ],
    runningQuestIds: ["q-4"],
    threads: [
      // Just started: the leader is answering in it.
      {
        id: "aa",
        key: "topic:aa",
        name: "Phone can't reach Takode",
        leaderId: "takode",
        createdAt: 90,
        activityAt: 90,
      },
      {
        id: "bb",
        key: "topic:bb",
        name: "Old question",
        leaderId: "takode",
        createdAt: 5,
        activityAt: 5,
        settledAt: 6,
      },
    ],
    writingThreadKey: "topic:aa",
    // When the user last dealt with each thread; q-2 never (the leader filed and finished it).
    userInteractionAt: { "q-1": 10, "q-4": 70, main: 40 },
  },
  {
    node: Acme,
    tabs: [tab("q-3", { completed: true, groupChangedAt: 30 })],
    runningQuestIds: [],
    threads: [],
    userInteractionAt: { "q-3": 60 },
  },
];

describe("threadRows", () => {
  it("keeps questions, then unread results on top by when they came, then lists by the user's last dealing", () => {
    queue.items = [
      // A worker's question about q-1 counts in q-1.
      {
        kind: "needs-input",
        key: "n",
        sessionId: "worker",
        entry: { questId: "q-1", notification: {} },
        threadKey: "q-1",
        timestamp: 5,
      },
      // q-3's result came before the user last looked at q-3 (60): the result's time places it.
      { kind: "unread", key: "u", sessionId: "acme", threadKey: "q-3", timestamp: 20 },
      // Main's answer waits in the leader log; it came after q-3's result.
      { kind: "unread", key: "m", sessionId: "takode", threadKey: "main", timestamp: 80 },
    ];
    const rows = threadRows(LEADERS, queue.items as never);
    expect(rows.map((row) => [row.threadKey, row.group])).toEqual([
      // A question for the user stays on top, though the user dealt with q-1 longest ago.
      ["q-1", "needs-input"],
      // Then the unread results, the newest result first: the leader log's, then q-3's.
      ["all", "new-results"],
      ["q-3", "new-results"],
      // Then by the user's last dealing: the thread they just started, from its start...
      ["topic:aa", "in-progress"],
      ["q-4", "in-progress"],
      ["topic:bb", "idle"],
      // ...and last a thread the user never dealt with.
      ["q-2", "idle"],
    ]);
    const counts = Object.fromEntries(rows.map((row) => [row.threadKey, row.counts]));
    expect(counts["q-1"]).toMatchObject({ permission: 1, unread: 0, running: 0 });
    expect(counts["q-4"]).toMatchObject({ permission: 0, unread: 0, running: 1 });
    // The thread the leader is answering in shows as running.
    expect(counts["topic:aa"]).toMatchObject({ permission: 0, unread: 0, running: 1 });
    // No phase words: a quest has no label (its dot says where it stands); a thread says so.
    expect(rows.find((row) => row.threadKey === "q-4")!.label).toBeUndefined();
    expect(rows.find((row) => row.threadKey === "topic:aa")!.label).toBe("Thread");
  });
});

describe("threadRows with thread statuses", () => {
  // Jiayi (Nov 25): a thread the leader marked Waiting is In progress though its quest is done (it
  // may wait on side quests whose results come back to it); Ready or no status leaves it Idle. A
  // status sent live since the lists loaded takes the loaded one's place.
  it("counts a Waiting thread as running, quest or not, and lets a live status replace it", () => {
    const status = (threadKey: string, kind: "waiting" | "ready") => ({
      kind,
      label: kind === "waiting" ? ("Thread Waiting" as const) : ("Thread Ready" as const),
      threadKey,
      summary: "waiting for side quests",
      messageId: `m-${threadKey}`,
      timestamp: 1,
      updatedAt: 1,
    });
    const input: LeaderThreadsInput = {
      node: Acme,
      tabs: [tab("q-3", { completed: true }), tab("q-5", { completed: true })],
      runningQuestIds: [],
      threads: [
        {
          id: "cc",
          key: "topic:cc",
          name: "Waiting on a side quest",
          leaderId: "acme",
          createdAt: 1,
          activityAt: 1,
          status: status("topic:cc", "waiting"),
        },
      ],
      threadStatuses: { "q-3": status("q-3", "waiting"), "q-5": status("q-5", "ready") },
    };
    const groups = (leader: LeaderThreadsInput) =>
      Object.fromEntries(threadRows([leader], []).map((row) => [row.threadKey, row.group]));
    expect(groups(input)).toEqual({ "q-3": "in-progress", "q-5": "idle", "topic:cc": "in-progress" });
    const live = new Map([
      ["q-3", status("q-3", "ready")],
      ["topic:cc", null],
    ]);
    expect(groups({ ...input, liveThreadStatuses: live })).toEqual({
      "q-3": "idle",
      "q-5": "idle",
      "topic:cc": "idle",
    });
  });
});

describe("leaderCounts", () => {
  const countsOf = (leaderId: string) =>
    leaderCounts(
      leaderId,
      threadRows(LEADERS, queue.items as never),
      attentionRows(
        { mode: "by-type", queue: queue.items as never, assistant: { queue: [], places: new Map() } },
        threadOwnersOf(LEADERS),
      ),
    );

  it("counts threads, as the leader's status row does, not answers or questions", () => {
    // Jiayi (Nov 3): a leader's row said 9 unread while its status row's tab said 3 threads.
    queue.items = [
      // Three answers in q-2 and one in Main's log: two threads with something unread.
      { kind: "unread", key: "u1", sessionId: "takode", threadKey: "q-2", timestamp: 1 },
      { kind: "unread", key: "u2", sessionId: "takode", threadKey: "q-2", timestamp: 2 },
      { kind: "unread", key: "u3", sessionId: "takode", threadKey: "q-2", timestamp: 3 },
      { kind: "unread", key: "u4", sessionId: "takode", threadKey: "main", timestamp: 4 },
      // Two questions in q-1, one of them from its worker: one thread needs the user.
      {
        kind: "needs-input",
        key: "n1",
        sessionId: "takode",
        entry: { notification: {} },
        threadKey: "q-1",
        timestamp: 5,
      },
      {
        kind: "needs-input",
        key: "n2",
        sessionId: "worker",
        entry: { questId: "q-1", notification: {} },
        threadKey: "q-1",
        timestamp: 6,
      },
      // Another leader's answer doesn't count here.
      { kind: "unread", key: "u5", sessionId: "acme", threadKey: "q-3", timestamp: 7 },
      // A Notify Me result is a row of To read like the others, so it counts in the tab and here.
      { kind: "notify-me", key: "t1", sessionId: "takode", entry: {}, threadKey: "q-4", timestamp: 8 },
    ];
    // Running: q-4 and the thread being answered in.
    expect(countsOf("takode")).toEqual({
      permission: 1,
      unread: 3,
      running: 2,
    });
    // As in the status row, a running quest with an unread answer is under To read and In progress,
    // and a thread with a question and an answer only under Your turn.
    queue.items = [
      { kind: "unread", key: "u", sessionId: "takode", threadKey: "q-4", timestamp: 1 },
      { kind: "unread", key: "v", sessionId: "takode", threadKey: "q-1", timestamp: 2 },
      {
        kind: "needs-input",
        key: "n",
        sessionId: "takode",
        entry: { notification: {} },
        threadKey: "q-1",
        timestamp: 3,
      },
    ];
    expect(countsOf("takode")).toEqual({
      permission: 1,
      unread: 1,
      running: 2,
    });
  });
});

describe("useThreadsModeData", () => {
  it("leaves cancelled quests out, as each leader's status row and Home do", () => {
    useStore.getState().applySyncedProjectionSnapshot({
      projection: LEADER_THREAD_TABS_PROJECTION,
      key: "takode",
      generation: "threads-view",
      revision: 1,
      value: createLeaderThreadTabsProjectionValue({
        tabs: [createLeaderThreadTabsProjectionTab("q-7"), createLeaderThreadTabsProjectionTab("q-8")],
      }),
    });
    useStore.getState().upsertQuestTitlePreview({ questId: "q-7", title: "Dropped", version: 2, cancelled: true });
    const { result } = renderHook(() => useThreadsModeData([TAKODE], false));
    expect(result.current.leaders[0]!.tabs.map((item) => item.threadKey)).toEqual(["q-8"]);
    useStore.getState().reset();
  });
});

describe("useThreadsModeData title previews", () => {
  it("loads the title previews it lacks for every leader's quest threads while shown", () => {
    // Other leaders' threads have no view of theirs loading them: their cancelled marks and a
    // reopened quest's round title come from these previews.
    const original = useStore.getState().hydrateQuestTitles;
    const hydrate = vi.fn(async () => {});
    useStore.setState({ hydrateQuestTitles: hydrate });
    useStore.getState().applySyncedProjectionSnapshot({
      projection: LEADER_THREAD_TABS_PROJECTION,
      key: "takode",
      generation: "threads-view-previews",
      revision: 1,
      value: createLeaderThreadTabsProjectionValue({
        tabs: [createLeaderThreadTabsProjectionTab("q-7"), createLeaderThreadTabsProjectionTab("q-8")],
      }),
    });
    useStore.getState().upsertQuestTitlePreview({ questId: "q-7", title: "Loaded", version: 1 });
    renderHook(() => useThreadsModeData([TAKODE], true));
    expect(hydrate).toHaveBeenCalledWith(["q-8"]);
    useStore.getState().reset();
    useStore.setState({ hydrateQuestTitles: original });
  });
});

describe("threadRows across leaders", () => {
  it("lists a quest in two leaders' tabs once, under the leader whose board holds it", () => {
    const rows = threadRows(
      [
        { node: TAKODE, tabs: [tab("q-7", { ownership: "other-leader" })], runningQuestIds: [], threads: [] },
        { node: Acme, tabs: [tab("q-7", { ownership: "own" })], runningQuestIds: [], threads: [] },
      ],
      [],
    );
    expect(rows.map((row) => [row.threadKey, row.leader.leader.id])).toEqual([["q-7", "acme"]]);
  });
});

// The Assistant Order setting (q-3627's lanes in the bell's list): the threads that wait on the user
// come first, in that list's order and lanes, the Scribe's next step as their second line; the rest
// follow in today's order.
describe("SidebarThreadsMode in the assistant order", () => {
  const yourTurn = (key: string, threadKey: string): NextAttentionItem =>
    ({
      kind: "your-turn",
      key,
      sessionId: "takode",
      threadKey,
      label: key,
      timestamp: 50,
      mark: { note: key, setAt: 50 },
    }) as never;
  const ref = { sessionId: "takode", ref: "q-2" };

  function setUpAssistantOrder() {
    const moveInQ2 = yourTurn("ym-2", "q-2");
    const unreadInQ4 = { kind: "unread", key: "u-4", sessionId: "takode", threadKey: "q-4", label: "", timestamp: 60 };
    const moveInMain = yourTurn("ym-main", "main");
    queue.items = [unreadInQ4, moveInQ2, moveInMain];
    const places = new Map<string, AssistantPlace>([
      [
        attentionPlaceKey(moveInQ2),
        {
          lane: "blocked",
          since: 50,
          label: { effort: "quick", waits: "person", step: "Reply to Nora", at: 51 },
          ref,
          // The user opened it and left it: its row shows Later.
          lookedAt: true,
        },
      ],
      // Not labelled yet: sorting at the end of To read, with its news line.
      [
        attentionPlaceKey(unreadInQ4 as never),
        { lane: "arriving", since: 60, ref: { sessionId: "takode", ref: "q-4" } },
      ],
      [attentionPlaceKey(moveInMain), { lane: "fyi", since: 50 }],
    ]);
    queue.assistant = { queue: [moveInQ2, unreadInQ4, moveInMain], places };
  }

  it("shows an unread FYI in its own section, with a quieter count than what is worth reading", () => {
    setUpAssistantOrder();
    // q-4's unread result turns out to be just so you know: still unread and counted, but no longer in To read.
    const unread = queue.items[0] as Parameters<typeof attentionPlaceKey>[0];
    const places = new Map(queue.assistant!.places);
    places.set(attentionPlaceKey(unread), { lane: "fyi", since: 60, ref: { sessionId: "takode", ref: "q-4" } });
    queue.assistant = { ...queue.assistant!, places };
    render(
      <SidebarThreadsMode
        data={{ leaders: LEADERS, others: [] }}
        currentSessionId={null}
        onOpened={() => {}}
        otherSessions={() => null}
      />,
    );
    const list = screen.getByTestId("threads-mode-threads");
    const row = within(list)
      .getAllByTestId("threads-mode-row")
      .find((candidate) => candidate.dataset.threadKey === "q-4")!;
    expect(within(row).getByTestId("status-count-unread").dataset.fyi).toBe("true");
    expect(
      within(list)
        .getAllByTestId("threads-mode-lane")
        .map((label) => label.textContent),
    ).toEqual(["Your turn", "FYI", "Other"]);
  });

  it("lists waiting threads in the attention list's sections and order, then the rest in today's order", () => {
    setUpAssistantOrder();
    render(
      <SidebarThreadsMode
        data={{ leaders: LEADERS, others: [] }}
        currentSessionId={null}
        onOpened={() => {}}
        otherSessions={() => null}
      />,
    );
    const list = screen.getByTestId("threads-mode-threads");
    const rows = within(list).getAllByTestId("threads-mode-row");
    expect(rows.map((row) => row.dataset.threadKey)).toEqual([
      "q-2",
      "q-4",
      // Main's Your turn puts the leader log in the list, as in the attention list.
      "all",
      // Nothing waits in these: by the user's last dealing, as today.
      "topic:aa",
      "q-3",
      "q-1",
      "topic:bb",
    ]);
    expect(
      within(list)
        .getAllByTestId("threads-mode-lane")
        .map((label) => label.textContent),
    ).toEqual(["Your turn", "To read", "FYI", "Other"]);
    // The Scribe's step is q-2's second line; a done quest that is the user's turn doesn't look idle.
    expect(within(rows[0]!).getByTestId("threads-mode-line").textContent).toBe("Reply to Nora");
    // A quick step someone waits on is a reply: its icon says so in the arrow's place, and the row's
    // menu says what the icon means (a phone has no hover).
    expect(within(rows[0]!).getByTestId("threads-mode-step-kind").dataset.kind).toBe("reply");
    expect(within(rows[0]!).queryByTestId("threads-mode-step-mark")).toBeNull();
    expect(rows[0]!.dataset.uiKind).toBe("blocked:idle");
    // Each row says why it is where it is: someone waits on q-2's reply, which presses, in words;
    // q-4 still being sorted and the FYI as symbols, so their text gets the row's width (Dec 22).
    expect(rows.slice(0, 3).map((row) => within(row).queryByTestId("threads-mode-reason")?.textContent)).toEqual([
      "Someone is waiting",
      undefined,
      undefined,
    ]);
    const symbols = rows.slice(1, 3).map((row) => within(row).getByTestId("threads-mode-state"));
    expect(symbols.map((symbol) => symbol.dataset.symbol)).toEqual(["sorting", "news"]);
    expect(symbols[0]!.title).toMatch(/^Sorting: Just arrived/);
    expect(rows[0]!.textContent).toContain("Quest q-2");
    // Every label and symbol explains itself on hover: the section's name, the reason, the ring, the count.
    for (const label of within(list).getAllByTestId("threads-mode-lane")) {
      expect(label.querySelector("[title]")?.getAttribute("title")).toBeTruthy();
    }
    expect(within(rows[0]!).getByTestId("threads-mode-reason").title).toMatch(/waiting to hear from you/);
    expect(within(rows[0]!).getByTestId("threads-mode-row-status").closest("[title]")?.getAttribute("title")).toBe(
      "Gray ring: nothing is going on here",
    );
    expect(within(rows[1]!).getByTestId("status-count-unread").title).toBe("1 result you haven't read");
    // A phone has no hover: the row's menu says the same, folded under its first line.
    fireEvent.contextMenu(rows[0]!, { clientX: 20, clientY: 30 });
    fireEvent.click(screen.getByRole("button", { name: "What this row shows" }));
    expect(screen.getAllByTestId("threads-mode-meaning").map((note) => note.textContent?.split(":")[0])).toEqual([
      "Your turn",
      "Someone is waiting",
      "Quick reply",
      "Gray ring",
    ]);
    // Other is one list: no line between what was put aside and the threads nothing waits in
    // (Dec 22: the user saw no reason for it). Only the order without sections has a line.
    expect(within(list).queryByTestId("threads-mode-pinned-end")).toBeNull();
  });

  // The user (Dec 22) wants the assistant under Leaders here, always last. Folded, or scrolled out of
  // the group's view, its row can't say the list isn't being kept up, so the group's header does.
  it("keeps the assistant last under Leaders, and its trouble on the header while the row can't be seen", () => {
    let report: (ratio: number) => void = () => {};
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(callback: (entries: Array<{ intersectionRatio: number }>) => void) {
          report = (ratio) => callback([{ intersectionRatio: ratio }]);
        }
        observe() {}
        disconnect() {}
      },
    );
    const before = useStore.getState();
    useStore.setState({
      sdkSessions: [{ sessionId: "assistant-1", assistant: true, archived: false, createdAt: 1, state: "connected" }],
      assistantStatus: { paused: true },
    } as unknown as Partial<ReturnType<typeof useStore.getState>>);
    try {
      const onSelect = vi.fn();
      render(
        <SidebarThreadsMode
          data={{ leaders: LEADERS, others: [] }}
          currentSessionId={null}
          onOpened={() => {}}
          otherSessions={() => null}
          sessionRowProps={{ onSelect } as unknown as CommonSessionItemProps}
        />,
      );
      const place = screen.getByTestId("assistant-place");
      expect(screen.getByTestId("threads-mode-leaders").lastElementChild).toBe(place);
      expect(place.textContent).toContain("Paused");
      expect(screen.queryByTestId("leaders-assistant-trouble")).toBeNull();
      fireEvent.click(place);
      expect(onSelect).toHaveBeenCalledWith("assistant-1");
      act(() => report(0));
      expect(screen.getByTestId("leaders-assistant-trouble").textContent).toContain("Assistant paused");
      act(() => report(1));
      expect(screen.queryByTestId("leaders-assistant-trouble")).toBeNull();
      const header = screen
        .getAllByTestId("stacked-pane-header")
        .find((item) => item.textContent?.startsWith("Leaders"))!;
      fireEvent.click(header);
      expect(screen.queryByTestId("assistant-place")).toBeNull();
      expect(header.textContent).toContain("Assistant paused");
      act(() => useStore.setState({ assistantStatus: { paused: false } }));
      expect(screen.queryByTestId("leaders-assistant-trouble")).toBeNull();
    } finally {
      resetRememberedFoldsForTest();
      localStorage.removeItem("cc-folds");
      vi.unstubAllGlobals();
      useStore.setState({ sdkSessions: before.sdkSessions, assistantStatus: before.assistantStatus });
    }
  });

  it("offers one Later in a waiting thread's menu, with the same choices as its button", () => {
    setUpAssistantOrder();
    render(
      <SidebarThreadsMode
        data={{ leaders: LEADERS, others: [] }}
        currentSessionId={null}
        onOpened={() => {}}
        otherSessions={() => null}
      />,
    );
    const row = screen.getAllByTestId("threads-mode-row").find((item) => item.dataset.threadKey === "q-2")!;
    fireEvent.contextMenu(row, { clientX: 20, clientY: 30 });
    // Its Your turn's own Remind me later would be a second way to do the same.
    expect(screen.queryByRole("button", { name: /Remind me later/ })).toBeNull();
    // The row's own Later button is the first; the menu's comes after it.
    fireEvent.click(screen.getAllByRole("button", { name: /^Later/ }).at(-1)!);
    fireEvent.click(screen.getByRole("button", { name: "Until something new arrives" }));
    expect(putOffAttentionItem).toHaveBeenCalledWith("takode", "q-2", undefined);
  });

  // Later in plain sight (u2178: snoozing must be easy to find for anyone): on a row the user opened
  // and left it shows without hover; its menu offers only the ways to put it off, Until something new
  // arrives first.
  it("shows Later on a row the user looked at and left, with Until something new arrives first", () => {
    setUpAssistantOrder();
    render(
      <SidebarThreadsMode
        data={{ leaders: LEADERS, others: [] }}
        currentSessionId={null}
        onOpened={() => {}}
        otherSessions={() => null}
      />,
    );
    const rows = screen.getAllByTestId("threads-mode-row");
    const rowOf = (key: string) => rows.find((item) => item.dataset.threadKey === key)!;
    const later = within(rowOf("q-2")).getByTestId("threads-mode-later");
    expect(later.className).not.toMatch(/(^| )hidden( |$)/);
    // Not looked at: there only on hover. Main's FYI is in Other already and offers none.
    expect(within(rowOf("q-4")).getByTestId("threads-mode-later").className).toMatch(/(^| )hidden( |$)/);
    expect(within(rowOf("all")).queryByTestId("threads-mode-later")).toBeNull();
    fireEvent.click(later);
    const untilNews = screen.getByRole("button", { name: "Until something new arrives" });
    const remind = screen.getByRole("button", { name: /Remind me later/ });
    expect(untilNews.compareDocumentPosition(remind) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Only the ways to put it off: the row's other actions stay in its menu.
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Until something new arrives" }));
    expect(putOffAttentionItem).toHaveBeenCalledWith("takode", "q-2", undefined);
  });

  // A waiting row opens at what waits there (its question, its first unread result), as the bell's
  // list does, rather than wherever the thread was left (attention order v2).
  it("opens a waiting thread at its first item", () => {
    setUpAssistantOrder();
    queue.open.mockClear();
    render(
      <SidebarThreadsMode
        data={{ leaders: LEADERS, others: [] }}
        currentSessionId={null}
        onOpened={() => {}}
        otherSessions={() => null}
      />,
    );
    const row = screen.getAllByTestId("threads-mode-row").find((item) => item.dataset.threadKey === "q-2")!;
    fireEvent.click(row);
    expect(queue.open).toHaveBeenCalledWith(expect.objectContaining({ key: "ym-2" }));
  });

  // Jiayi (Dec 21): once the open thread's result was read, its row (held in its lane while it stays open)
  // had nothing waiting in it, and the line that ends what waits was drawn above it, splitting New.
  it("keeps the start of Other under the open thread's row after its item is read", () => {
    const unreadInQ4 = { kind: "unread", key: "u-4", sessionId: "takode", threadKey: "q-4", label: "", timestamp: 60 };
    const moveInQ1 = yourTurn("ym-1", "q-1");
    const setQueue = (items: NextAttentionItem[]) => {
      queue.items = items;
      queue.assistant = {
        queue: items,
        places: new Map(items.map((item) => [attentionPlaceKey(item), { lane: "step", since: item.timestamp }])),
      };
    };
    // q-4 opened second among the next steps, under q-1.
    setQueue([moveInQ1, unreadInQ4 as never]);
    window.location.hash = "#/session/takode?thread=q-4";
    const view = () => (
      <SidebarThreadsMode
        data={{ leaders: LEADERS, others: [] }}
        currentSessionId="takode"
        onOpened={() => {}}
        otherSessions={() => null}
      />
    );
    const { rerender } = render(view());
    // The user reads q-4's result: nothing waits there any more, but its row stays where it was opened.
    setQueue([moveInQ1]);
    rerender(view());
    const list = screen.getByTestId("threads-mode-threads");
    const rows = within(list).getAllByTestId("threads-mode-row");
    expect(rows.slice(0, 2).map((row) => row.dataset.threadKey)).toEqual(["q-1", "q-4"]);
    expect(
      within(list)
        .getAllByTestId("threads-mode-lane")
        .map((label) => label.textContent),
    ).toEqual(["Your turn", "Other"]);
    const other = within(list)
      .getAllByTestId("threads-mode-lane")
      .find((label) => label.textContent === "Other")!;
    // Dealt with, it says so where it stands: a check, dimmed, nothing to put off.
    expect(rows[1]!.dataset.moved).toBe("held");
    expect(within(rows[1]!).getByTestId("threads-mode-done").title).toMatch(/moves to Other/);
    expect(within(rows[1]!).queryByTestId("threads-mode-later")).toBeNull();
    // Other (where the line was) comes after both rows, not between them.
    expect(rows[1]!.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    window.location.hash = "";
  });
});

describe("a thread the user reads that leaves them an optional step", () => {
  // The user's case (Dec 22): read, it stayed under To read with the eye and its old look, while its
  // chip said Your turn. Its row changes at once where it stands, and says the same as its chip.
  it("changes its row in place, then shows it under Other as optional", () => {
    const at = Date.now();
    const label = { effort: "quick" as const, waits: "none" as const, step: "Draft a question to Theo?", at };
    const mark = { sessionId: "takode", threadKey: "q-4", key: "ym-4", note: "Xbox assets: next step?", setAt: at - 5 };
    const base = { sessionId: "takode", threadKey: "q-4", label: "" };
    const unread = { ...base, kind: "unread", key: "u-4", timestamp: at - 9, yourTurn: mark };
    const turn = { ...base, kind: "your-turn", key: "ym-4", timestamp: at - 5, mark };
    const show = (item: unknown, lane: AssistantPlace["lane"]) => {
      const items = [item as NextAttentionItem];
      queue.items = items;
      const place: AssistantPlace = { lane, label, since: at, ref: { sessionId: "takode", ref: "q-4" } };
      queue.assistant = {
        queue: items,
        places: new Map(items.map((shown) => [attentionPlaceKey(shown), place])),
      };
    };
    const view = () => (
      <SidebarThreadsMode
        data={{ leaders: LEADERS, others: [] }}
        currentSessionId="takode"
        onOpened={() => {}}
        otherSessions={() => null}
      />
    );
    const row = () => screen.getAllByTestId("threads-mode-row").find((item) => item.dataset.threadKey === "q-4")!;
    const sections = () => screen.getAllByTestId("threads-mode-lane").map((label) => label.textContent);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: at });
    try {
      show(unread, "read");
      window.location.hash = "#/session/takode?thread=q-4";
      const { rerender } = render(view());
      expect(within(row()).getByTestId("threads-mode-step-kind").dataset.kind).toBe("look");
      show(turn, "optional");
      rerender(view());
      expect(sections()).toEqual(["To read", "Other"]);
      expect(row().dataset.moved).toBe("held");
      expect(within(row()).getByTestId("threads-mode-done")).toBeTruthy();
      const go = (hash: string) =>
        act(() => {
          window.location.hash = hash;
          window.dispatchEvent(new HashChangeEvent("hashchange"));
        });
      // Left for another thread: it folds away where it stood, then stands under Other, its step now a reply.
      go("#/session/takode?thread=q-1");
      expect(row().dataset.moved).toBe("leaving");
      act(() => vi.advanceTimersByTime(400));
      expect(row().dataset.moved).toBeUndefined();
      expect(sections()).toEqual(["Other"]);
      expect(within(row()).getByTestId("threads-mode-step-kind").dataset.kind).toBe("reply");
      expect(within(row()).getByTestId("threads-mode-line").textContent).toBe("Draft a question to Theo?");
      // Optional isn't written on the row, which took its room; the row's menu says it.
      expect(within(row()).queryByTestId("threads-mode-reason")).toBeNull();
      fireEvent.contextMenu(row(), { clientX: 20, clientY: 30 });
      fireEvent.click(screen.getByRole("button", { name: "What this row shows" }));
      expect(screen.getAllByTestId("threads-mode-meaning").map((note) => note.textContent)).toContainEqual(
        expect.stringMatching(/^Optional: /),
      );
    } finally {
      vi.useRealTimers();
      window.location.hash = "";
    }
  });
});

describe("reading one To read thread after another", () => {
  // The user's screenshot (Dec 23): rows stood dimmed under Your turn with a new unread result in them.
  it("never dims a row held where it was while something new is unread in it", () => {
    const at = Date.now();
    const unread = { kind: "unread", key: "u-4", sessionId: "takode", threadKey: "q-4", label: "", timestamp: at - 9 };
    const show = (lane: AssistantPlace["lane"]) => {
      const items = [unread as unknown as NextAttentionItem];
      queue.items = items;
      queue.assistant = {
        queue: items,
        places: new Map(items.map((i) => [attentionPlaceKey(i), { lane, since: at }])),
      };
    };
    const view = () => (
      <SidebarThreadsMode
        data={{ leaders: LEADERS, others: [] }}
        currentSessionId="takode"
        onOpened={() => {}}
        otherSessions={() => null}
      />
    );
    const row = () => screen.getAllByTestId("threads-mode-row").find((item) => item.dataset.threadKey === "q-4")!;
    window.location.hash = "#/session/takode?thread=q-4";
    show("step");
    const { rerender } = render(view());
    show("fyi");
    rerender(view());
    expect(row().dataset.moved).toBe("held");
    expect(row().className).not.toContain("opacity-55");
    expect(within(row()).queryByTestId("threads-mode-done")).toBeNull();
    expect(screen.queryByTestId("threads-caught-up")).toBeNull();
    window.location.hash = "";
  });

  // The user (Dec 22): "every time I click a To read thread, its row moves down by one". The mouse
  // pressed the row and went to the conversation: the row read before began to leave from above it, and the
  // next one came in front. Then (Dec 23) the rows read before stayed until the user left the list: "why not
  // put them in their new place the moment I leave?" So the row read before goes, once the mouse is off the
  // list, and nothing else changes.
  it("lets only the row read before go, once the mouse has left the list", () => {
    const at = Date.now();
    const result = (threadKey: string, age: number) => ({
      kind: "unread",
      key: `u-${threadKey}`,
      sessionId: "takode",
      threadKey,
      label: "",
      timestamp: at - age,
    });
    const setUnread = (threads: string[]) => {
      const items = threads.map((thread, index) => result(thread, index + 1) as NextAttentionItem);
      queue.items = items;
      queue.assistant = {
        queue: items,
        places: new Map(items.map((item) => [attentionPlaceKey(item), { lane: "read", since: item.timestamp }])),
      };
    };
    const view = () => (
      <SidebarThreadsMode
        data={{ leaders: LEADERS, others: [] }}
        currentSessionId="takode"
        onOpened={() => {}}
        otherSessions={() => null}
      />
    );
    // jsdom has no PointerEvent, so `pointerType` is set by hand; React makes enter and leave of these.
    const mouse = (type: "pointerover" | "pointerout") => {
      const event = new MouseEvent(type, { bubbles: true, relatedTarget: document.body });
      Object.defineProperty(event, "pointerType", { value: "mouse" });
      act(() => void screen.getByTestId("threads-mode-threads").dispatchEvent(event));
    };
    const press = (thread: string) =>
      act(() => {
        window.location.hash = `#/session/takode?thread=${thread}`;
        window.dispatchEvent(new HashChangeEvent("hashchange"));
      });
    const order = () => screen.getAllByTestId("threads-mode-row").map((item) => item.dataset.threadKey);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: at });
    try {
      const threads = ["q-1", "q-4", "q-2"];
      setUnread(threads);
      window.location.hash = "#/session/takode";
      const { rerender } = render(view());
      const before = order();
      expect(before.slice(0, 3)).toEqual(threads);
      const waiting = () => order().slice(0, 3);
      for (const [index, thread] of threads.entries()) {
        const shown = waiting();
        mouse("pointerover");
        press(thread);
        expect(waiting()).toEqual(shown);
        // Off the list, the row read before folds away, then is gone from above the open one.
        mouse("pointerout");
        expect(waiting()).toEqual(shown);
        act(() => vi.advanceTimersByTime(400));
        expect(order().slice(0, 3 - index)).toEqual(threads.slice(index));
        setUnread(threads.slice(index + 1));
        rerender(view());
        expect(order().slice(0, 3 - index)).toEqual(threads.slice(index));
        expect(screen.getAllByTestId("threads-mode-done")).toHaveLength(1);
      }
    } finally {
      vi.useRealTimers();
      window.location.hash = "";
    }
  });
});

describe("SidebarThreadsMode", () => {
  it("lists the threads with their title, news line and counts, then the leaders and other sessions", async () => {
    queue.items = [
      {
        kind: "needs-input",
        key: "n",
        sessionId: "takode",
        entry: { questId: "q-1", notification: {} },
        threadKey: "q-1",
        // Asked after the user was last in q-1 (at 10), so the row opens at it.
        timestamp: 50,
      },
    ];
    const onOpened = vi.fn();
    render(
      <SidebarThreadsMode
        data={{ leaders: LEADERS, others: [] }}
        currentSessionId={null}
        onOpened={onOpened}
        otherSessions={() => <div data-testid="other-sessions" />}
      />,
    );
    const rows = within(screen.getByTestId("threads-mode-threads")).getAllByTestId("threads-mode-row");
    expect(rows[0]!.dataset.threadKey).toBe("q-1");
    // Jiayi (Oct 31): the most informative recent update on the second line, and no topic or phase
    // label (the dot's color says where it stands). Jiayi (Nov 1): no quest number before the title,
    // so the title gets the room; its hover card shows the number with the whole title.
    expect(within(rows[0]!).queryByTestId("threads-mode-quest")).toBeNull();
    expect(await within(rows[0]!).findByText("Waiting on your pick of the layout")).toBeTruthy();
    expect(homeLines).toHaveBeenCalledWith("takode", expect.arrayContaining(["q-1"]));
    expect(rows[0]!.textContent).not.toContain("Work");
    expect(within(rows[0]!).queryByTestId("threads-mode-topic")).toBeNull();
    expect(within(rows[0]!).getByTestId("status-count-permission").textContent).toBe("1");
    // The leader's portrait leads the row, ringed in its status group's color, never its phase's
    // (Jiayi, Oct 31; the ring replaced the dot on Nov 3).
    const status = within(rows[0]!).getByTestId("threads-mode-row-status");
    expect(status.className).toContain("ring-amber-400/80");
    expect(status.dataset.status).toBe("needs-input");
    // A thread something waits in opens at it (its question), in either order (Dec 19: the Threads
    // list is the one attention list); one nothing waits in opens as it is.
    fireEvent.click(rows[0]!);
    expect(queue.open).toHaveBeenCalledWith(queue.items[0]);
    expect(onOpened).toHaveBeenCalled();
    fireEvent.click(rows.find((row) => row.dataset.threadKey === "q-4")!);
    expect(navigateToSessionThread).toHaveBeenCalledWith("takode", "q-4", false, "takode", {
      preserveMainThreadRoute: true,
    });
    expect(screen.getAllByTestId("threads-mode-leader").map((row) => row.textContent)).toEqual([
      expect.stringContaining("DevBox takode"),
      expect.stringContaining("Daily Leader"),
    ]);
    expect(screen.getByTestId("other-sessions")).toBeTruthy();
  });

  // Jiayi (Nov 23): a thread row counts only what waits for the user (questions, unread results);
  // work going on shows only as the ring, which turns green over blue while a thread with unread
  // results is still working. Here q-4 runs with an unread result, and topic:aa is where the leader
  // is writing with nothing unread.
  it("shows work only in the ring, green over blue, and never as a count", () => {
    queue.items = [{ kind: "unread", key: "u", sessionId: "takode", threadKey: "q-4", timestamp: 1 }];
    render(
      <SidebarThreadsMode
        data={{ leaders: LEADERS, others: [] }}
        currentSessionId={null}
        onOpened={() => {}}
        otherSessions={() => null}
      />,
    );
    const rows = within(screen.getByTestId("threads-mode-threads")).getAllByTestId("threads-mode-row");
    const row = (key: string) => rows.find((candidate) => candidate.dataset.threadKey === key)!;
    // Still listed as an unread thread, but its ring says it is working.
    expect(row("q-4").dataset.group).toBe("new-results");
    const ring = within(row("q-4")).getByTestId("threads-mode-row-status");
    expect(ring.dataset.status).toBe("in-progress");
    expect(ring.className).toContain("ring-emerald-500/80");
    expect(within(row("q-4")).getByTestId("status-count-unread").textContent).toBe("1");
    expect(within(row("q-4")).queryByTestId("status-count-running")).toBeNull();
    // Working with nothing unread: a green ring and no count at all.
    expect(within(row("topic:aa")).getByTestId("threads-mode-row-status").dataset.status).toBe("in-progress");
    expect(within(row("topic:aa")).queryByTestId("status-count-running")).toBeNull();
  });

  // Jiayi (Nov 3): one title per thread, then its update, marked as one. A reopened quest is named
  // by its quest title like any other.
  it("marks a thread's news line as its update, under its one title", () => {
    useStore.getState().upsertQuestTitlePreview({ questId: "q-4", title: "Quest q-4", version: 3, updatedAt: 3 });
    useHomeLinesCache.setState({ byLeader: { [TAKODE.leader.id]: { "q-4": { text: "Landed." } } } });
    render(
      <SidebarThreadsMode
        data={{ leaders: LEADERS, others: [] }}
        currentSessionId={null}
        onOpened={() => {}}
        otherSessions={() => null}
      />,
    );
    const row = screen.getAllByTestId("threads-mode-row").find((candidate) => candidate.dataset.threadKey === "q-4")!;
    expect(within(row).getByTestId("threads-mode-line").textContent).toBe("Landed.");
    expect(within(row).getByTestId("thread-update-mark")).toBeTruthy();
    // Without a news line, a row's second line is no update and has no mark.
    const plain = screen.getAllByTestId("threads-mode-row").find((candidate) => candidate.dataset.threadKey === "q-1")!;
    expect(within(plain).queryByTestId("thread-update-mark")).toBeNull();
    useStore.getState().reset();
  });

  // Jiayi (Dec 1): after a new request, the update kept telling the last finished one while the
  // leader worked on it. The leader's newer Waiting words stand in, marked as work in progress.
  it("marks the leader's newer Waiting words as in progress on the row and in its hover card", async () => {
    const scribeLines = homeLines.getMockImplementation()!;
    try {
      const waiting: Record<string, HomeLineResponse> = {
        "topic:aa": { text: "Checking the relay", at: 2, source: "waiting" },
      };
      homeLines.mockImplementation(async (leader: string) => ({ lines: leader === "takode" ? waiting : {} }));
      render(
        <SidebarThreadsMode
          data={{ leaders: LEADERS, others: [] }}
          currentSessionId={null}
          onOpened={() => {}}
          otherSessions={() => null}
        />,
      );
      const row = () =>
        screen.getAllByTestId("threads-mode-row").find((candidate) => candidate.dataset.threadKey === "topic:aa")!;
      await vi.waitFor(() =>
        expect(within(row()).getByTestId("threads-mode-line").textContent).toBe("Checking the relay"),
      );
      expect(within(row()).getByTestId("thread-update-mark").getAttribute("aria-label")).toBe("In progress");
      fireEvent.mouseEnter(row());
      const update = within(screen.getByTestId("thread-hover-card")).getByTestId("thread-hover-update");
      expect(update.textContent).toBe("In progressChecking the relay");
    } finally {
      homeLines.mockImplementation(scribeLines);
    }
  });

  it("shows the newest Idle threads, the rest behind N older", () => {
    const many: LeaderThreadsInput = {
      node: TAKODE,
      tabs: Array.from({ length: 35 }, (_, index) =>
        tab(`q-${index + 10}`, { completed: true, groupChangedAt: index }),
      ),
      runningQuestIds: [],
      threads: [],
    };
    render(
      <SidebarThreadsMode
        data={{ leaders: [many], others: [] }}
        currentSessionId={null}
        onOpened={() => {}}
        otherSessions={() => null}
      />,
    );
    expect(screen.getAllByTestId("threads-mode-row")).toHaveLength(30);
    expect(screen.getAllByTestId("threads-mode-row")[0]!.dataset.threadKey).toBe("q-44");
    fireEvent.click(screen.getByTestId("threads-mode-more"));
    expect(screen.getAllByTestId("threads-mode-row")).toHaveLength(35);
  });

  it("gives thread rows Takode's own menu on right-click, with the thread's actions", () => {
    // Jiayi (Nov 1): right-clicking a row showed the browser's menu. A thread row now has its
    // actions: open it (also in the side column), its quest and worker, read state, remind, link.
    useStore.setState({
      sessionBoards: new Map([["takode", [{ questId: "q-4", worker: "w-4", workerNum: 44 } as never]]]),
    });
    const onOpened = vi.fn();
    render(
      <SidebarThreadsMode
        data={{ leaders: LEADERS, others: [] }}
        currentSessionId={null}
        onOpened={onOpened}
        otherSessions={() => null}
      />,
    );
    const row = screen.getAllByTestId("threads-mode-row").find((item) => item.dataset.threadKey === "q-4")!;
    const event = fireEvent.contextMenu(row, { clientX: 20, clientY: 30 });
    expect(event).toBe(false); // the browser's own menu is prevented
    for (const label of ["Open", "Open quest", "Open worker #44", "Remind me later", "Copy link"]) {
      expect(screen.getByRole("button", { name: label })).toBeTruthy();
    }
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(navigateToSessionThread).toHaveBeenCalledWith("takode", "q-4");
    expect(onOpened).toHaveBeenCalled();
    useStore.setState({ sessionBoards: new Map() });
  });

  it("gives leader rows the session cards' menu, with rename in the row", () => {
    // The same session menu as the leader's card in the Spaces and Recent views (archive, rename...).
    const onContextMenu = vi.fn();
    const sessionRowProps = {
      onContextMenu,
      editingSessionId: null,
      editingName: "",
      setEditingName: vi.fn(),
      onConfirmRename: vi.fn(),
      onCancelRename: vi.fn(),
    } as never;
    const view = render(
      <SidebarThreadsMode
        data={{ leaders: LEADERS, others: [] }}
        currentSessionId={null}
        onOpened={() => {}}
        otherSessions={() => null}
        sessionRowProps={sessionRowProps}
      />,
    );
    fireEvent.contextMenu(screen.getAllByTestId("threads-mode-leader")[1]!, { clientX: 5, clientY: 6 });
    expect(onContextMenu).toHaveBeenCalledWith(expect.objectContaining({ clientX: 5, clientY: 6 }), "acme");
    view.rerender(
      <SidebarThreadsMode
        data={{ leaders: LEADERS, others: [] }}
        currentSessionId={null}
        onOpened={() => {}}
        otherSessions={() => null}
        sessionRowProps={{ ...(sessionRowProps as object), editingSessionId: "acme", editingName: "Daily" } as never}
      />,
    );
    expect((screen.getByTestId("threads-mode-leader-rename") as HTMLInputElement).value).toBe("Daily");
  });

  it("opens the session cards' hover card for a leader row, not a plain tooltip", () => {
    // Jiayi (Dec 4): leader rows showed only a "Name: Home" tooltip here, while the other views
    // show the leader's session card. The row now asks the Sidebar for that same card.
    const onHoverStart = vi.fn();
    const onHoverEnd = vi.fn();
    render(
      <SidebarThreadsMode
        data={{ leaders: LEADERS, others: [] }}
        currentSessionId={null}
        onOpened={() => {}}
        otherSessions={() => null}
        sessionRowProps={{ onHoverStart, onHoverEnd } as never}
      />,
    );
    const row = screen.getAllByTestId("threads-mode-leader")[1]!;
    expect(row.getAttribute("title")).toBeNull();
    fireEvent.mouseEnter(row);
    expect(onHoverStart).toHaveBeenCalledWith("acme", expect.anything());
    fireEvent.mouseLeave(row);
    expect(onHoverEnd).toHaveBeenCalled();
  });

  it("opens a leader's Home from New, its message box ready for a new thread, and closes the panel", () => {
    // Jiayi (Nov 1): New with a leader landed on the leader's last thread (a bare leader address
    // restores it), not on a new thread. It now names Home outright and asks Home's message box,
    // which starts a new thread, to take focus once it appears.
    const onOpened = vi.fn();
    render(<ThreadsModeNewButton leaders={[TAKODE]} spaces={[]} onCreateSession={() => {}} onOpened={onOpened} />);
    fireEvent.click(screen.getByRole("button", { name: "New thread or session" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /DevBox takode/ }));
    expect(navigateToSessionThread).toHaveBeenCalledWith("takode", "main", false, "takode", {
      preserveMainThreadRoute: true,
    });
    expect(useStore.getState().focusComposerPending).toBe("takode#side:home");
    expect(onOpened).toHaveBeenCalled();
    useStore.setState({ focusComposerPending: null });
  });

  // Jiayi (Nov 3): the plain-text tooltip of title and update looked ugly; a tooltip is only a
  // button's label. Hovering a row opens a card like the session cards instead.
  it("shows a hover card with the thread's title, status, question, latest update and work", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    queue.items = [
      {
        kind: "needs-input",
        key: "n",
        sessionId: "takode",
        entry: { questId: "q-1", notification: { summary: "Pick a layout", questions: [{ prompt: "Which layout?" }] } },
        threadKey: "q-1",
        timestamp: 5,
      },
    ];
    const withWorker: LeaderThreadsInput[] = [
      { ...LEADERS[0]!, tabs: [tab("q-1", { groupChangedAt: 10, workerSessionId: "w1", workerSessionNum: 12 })] },
    ];
    render(
      <SidebarThreadsMode
        data={{ leaders: withWorker, others: [] }}
        currentSessionId={null}
        onOpened={() => {}}
        otherSessions={() => null}
      />,
    );
    const row = screen.getAllByTestId("threads-mode-row").find((candidate) => candidate.dataset.threadKey === "q-1")!;
    // No plain tooltip on the row.
    expect(row.getAttribute("title")).toBeNull();
    fireEvent.mouseEnter(row);
    const card = screen.getByTestId("thread-hover-card");
    expect(card.textContent).toContain("q-1");
    expect(card.textContent).toContain("DevBox takode #7");
    expect(card.textContent).toContain("Quest q-1");
    expect(within(card).getByTestId("thread-hover-status").textContent).toContain("Needs you");
    expect(within(card).getByTestId("thread-hover-question").textContent).toContain("Which layout?");
    expect(await within(card).findByText("Waiting on your pick of the layout")).toBeTruthy();
    // A quest thread names its phase and worker.
    expect(within(card).getByTestId("thread-hover-work").textContent).toContain("Work");
    expect(within(card).getByTestId("thread-hover-work").textContent).toContain("Worker#12");
    // Moving from the row onto the card keeps it open; leaving the card closes it.
    fireEvent.mouseLeave(row);
    fireEvent.mouseEnter(card);
    vi.advanceTimersByTime(200);
    expect(screen.getByTestId("thread-hover-card")).toBeTruthy();
    fireEvent.mouseLeave(card);
    expect(screen.queryByTestId("thread-hover-card")).toBeNull();
    // Leaving the row closes it shortly after; a plain thread has no work section.
    const plain = screen
      .getAllByTestId("threads-mode-row")
      .find((candidate) => candidate.dataset.threadKey === "topic:aa")!;
    fireEvent.mouseEnter(plain);
    expect(within(screen.getByTestId("thread-hover-card")).getByTestId("thread-hover-status").textContent).toContain(
      "In progress",
    );
    expect(screen.queryByTestId("thread-hover-work")).toBeNull();
    fireEvent.mouseLeave(plain);
    vi.advanceTimersByTime(150);
    await vi.waitFor(() => expect(screen.queryByTestId("thread-hover-card")).toBeNull());
    vi.useRealTimers();
  });
});

// Dec 19: the Threads list became the one attention list (the top bar's list turned into a count that
// drops it). Every waiting item has a row first, in today's order too, and what only the old list
// offered moved into the rows.
describe("SidebarThreadsMode as the one attention list", () => {
  const question = (key: string, sessionId: string, questId: string | undefined, timestamp: number) =>
    ({
      kind: "needs-input",
      key,
      sessionId,
      threadKey: questId ?? "main",
      label: key,
      timestamp,
      entry: {
        sessionId,
        sessionName: "",
        sessionNum: null,
        ...(questId ? { questId } : {}),
        notification: { id: key, category: "needs-input", summary: `Ask ${key}`, timestamp, done: false },
      },
    }) as unknown as NextAttentionItem;
  const renderList = () =>
    render(
      <SidebarThreadsMode
        data={{ leaders: LEADERS, others: [] }}
        currentSessionId={null}
        onOpened={() => {}}
        otherSessions={() => null}
      />,
    );

  it("lists every waiting item first in today's order, a session that is no leader's included", () => {
    queue.items = [
      question("n-solo", "solo", undefined, 9),
      { kind: "notify-me", key: "t-4", sessionId: "takode", entry: {}, threadKey: "q-4", label: "", timestamp: 8 },
      { kind: "your-turn", key: "ym-3", sessionId: "acme", threadKey: "q-3", label: "", timestamp: 7, mark: {} },
    ] as never;
    renderList();
    const list = screen.getByTestId("threads-mode-threads");
    const rows = within(list).getAllByTestId("threads-mode-row");
    expect(rows.slice(0, 3).map((row) => [row.dataset.uiItem, row.dataset.waiting])).toEqual([
      ["session:solo", "true"],
      ["q-4", "true"],
      ["q-3", "true"],
    ]);
    expect(rows[3]!.dataset.waiting).toBeUndefined();
    // A Your turn thread with nothing unread still reads as waiting, not as an idle thread.
    expect(within(rows[2]!).getByText("Quest q-3").className).toContain("text-cc-fg");
    expect(within(list).getAllByTestId("threads-mode-pinned-end")).toHaveLength(1);
  });

  it("names a leader listed itself and says why, instead of calling it the leader log", () => {
    const failed = { kind: "unread", key: "u", sessionId: "takode", threadKey: null, label: "", timestamp: 9 } as const;
    queue.items = [{ ...failed, leaderMark: "error" }];
    renderList();
    const row = screen.getAllByTestId("threads-mode-row")[0]!;
    expect(row.textContent).toContain("DevBox takode");
    expect(within(row).getByTestId("threads-mode-line").textContent).toBe("Stopped with an error");
    expect(screen.queryByText("Leader log")).toBeNull();
    fireEvent.click(row);
    expect(queue.open).toHaveBeenCalledWith(queue.items[0]);
  });

  // Jiayi (Dec 19): a thread with an open question jumped back to it on every visit, undoing their
  // scrolling to the bottom. It opens at the question only until they have been in the thread since.
  it("opens a waiting thread at its question only until the user has been in it since", () => {
    // q-1: the user was last in it at 10 (LEADERS); this question came at 5, before that visit.
    queue.items = [question("n-old", "takode", "q-1", 5)];
    const { unmount } = renderList();
    fireEvent.click(screen.getAllByTestId("threads-mode-row").find((row) => row.dataset.threadKey === "q-1")!);
    expect(queue.open).not.toHaveBeenCalled();
    expect(navigateToSessionThread).toHaveBeenCalledWith("takode", "q-1", false, "takode", {
      preserveMainThreadRoute: true,
    });
    unmount();

    // A question that came after the last visit still opens at itself.
    queue.items = [question("n-new", "takode", "q-1", 50)];
    renderList();
    fireEvent.click(screen.getAllByTestId("threads-mode-row").find((row) => row.dataset.threadKey === "q-1")!);
    expect(queue.open).toHaveBeenCalledWith(queue.items[0]);
  });

  it("opens the second question from the row's count when a thread has two", () => {
    queue.items = [question("n-1", "takode", "q-1", 5), question("n-2", "takode", "q-1", 4)];
    renderList();
    const row = screen.getAllByTestId("threads-mode-row").find((item) => item.dataset.threadKey === "q-1")!;
    fireEvent.click(within(row).getByTestId("threads-mode-row-next"));
    expect(queue.open).toHaveBeenCalledTimes(1);
    expect(queue.open).toHaveBeenCalledWith(queue.items[1]);
  });

  // One way to put a question off, as on its card: Later replaces both its snooze and Not now.
  it("offers a question's row one Later in the assistant order", () => {
    const item = question("n-1", "takode", "q-1", 5);
    queue.items = [item];
    const place = { lane: "blocked", since: 5, ref: { sessionId: "takode", ref: "n-1" } } as AssistantPlace;
    queue.assistant = { queue: [item], places: new Map([[attentionPlaceKey(item), place]]) };
    renderList();
    const row = screen.getAllByTestId("threads-mode-row").find((entry) => entry.dataset.threadKey === "q-1")!;
    fireEvent.contextMenu(row, { clientX: 20, clientY: 30 });
    expect(screen.queryByRole("button", { name: /Remind me later|Not now/ })).toBeNull();
    const menu = document.querySelector("[data-context-menu]") as HTMLElement;
    fireEvent.click(within(menu).getByRole("button", { name: /^Later/ }));
    fireEvent.click(screen.getByRole("button", { name: "Until something new arrives" }));
    expect(putOffAttentionItem).toHaveBeenCalledWith("takode", "n-1", undefined);
  });

  it("starts a waiting row's menu with the actions of what waits there, each item's own when there are two", () => {
    queue.items = [question("n-1", "takode", "q-1", 5)];
    const { unmount } = renderList();
    let row = screen.getAllByTestId("threads-mode-row").find((item) => item.dataset.threadKey === "q-1")!;
    fireEvent.contextMenu(row, { clientX: 20, clientY: 30 });
    const labels = () =>
      within(document.querySelector("[data-context-menu]") as HTMLElement)
        .getAllByRole("button")
        .map((button) => button.textContent);
    // First the one line that explains the row's labels and symbols, folded.
    expect(labels().slice(0, 4)).toEqual(["What this row shows", "Mute", "Remind me later", "Open"]);
    // The question's own Remind me later takes the thread's place.
    expect(labels().filter((label) => label === "Remind me later")).toHaveLength(1);
    unmount();

    queue.items = [question("n-1", "takode", "q-1", 5), question("n-2", "takode", "q-1", 4)];
    renderList();
    row = screen.getAllByTestId("threads-mode-row").find((item) => item.dataset.threadKey === "q-1")!;
    fireEvent.contextMenu(row, { clientX: 20, clientY: 30 });
    expect(labels().slice(1, 3)).toEqual(["Question: Ask n-1", "Question: Ask n-2"]);
  });
});

/** Renders as the phone shell does (an overlay panel under 768 px), restoring the width after. */
function onPhone(run: () => void) {
  const width = window.innerWidth;
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 430 });
  try {
    run();
  } finally {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
    localStorage.removeItem("cc-folds");
  }
}

describe("SidebarThreadsMode on the phone", () => {
  // Jiayi (Dec 20): on the phone the stacked groups left about 5.7 thread rows. The groups stay, but
  // Leaders and Other sessions start folded, so the threads get the height; Leaders opens in place
  // to see every leader. Sessions being created show above the threads, outside the folded group.
  it("starts with Leaders and Other sessions folded, sessions being created above the threads", () => {
    onPhone(() => {
      render(
        <SidebarThreadsMode
          data={{ leaders: LEADERS, others: [Acme] }}
          currentSessionId={null}
          onOpened={() => {}}
          pendingSessions={<div data-testid="pending-sessions" />}
          otherSessions={() => <div data-testid="other-sessions" />}
        />,
      );
      const pane = (id: string) => screen.getAllByTestId("stacked-pane").find((each) => each.dataset.pane === id)!;
      expect(pane("threads").dataset.folded).toBe("false");
      expect(within(pane("threads")).getByTestId("pending-sessions")).toBeTruthy();
      expect(pane("leaders").dataset.folded).toBe("true");
      expect(pane("sessions").dataset.folded).toBe("true");
      expect(screen.queryByTestId("threads-mode-leader")).toBeNull();
      expect(screen.queryByTestId("other-sessions")).toBeNull();
      fireEvent.click(within(pane("leaders")).getByTestId("stacked-pane-header"));
      expect(screen.getAllByTestId("threads-mode-leader")).toHaveLength(2);
    });
  });

  // The panel closes on every press and keeps its list. Opened again, it starts from what waits now:
  // only the open thread's row is still where it was pressed.
  it("clears what was read before from the panel opened again, keeping the open thread's row", () => {
    const setUnread = (threads: string[]) => {
      const items = threads.map(
        (threadKey, index) =>
          ({
            kind: "unread",
            key: `u-${threadKey}`,
            sessionId: "takode",
            threadKey,
            label: "",
            timestamp: 90 - index,
          }) as unknown as NextAttentionItem,
      );
      queue.items = items;
      queue.assistant = {
        queue: items,
        places: new Map(items.map((item) => [attentionPlaceKey(item), { lane: "read", since: item.timestamp }])),
      };
    };
    const openPanel = (open: boolean) => act(() => useStore.setState({ sidebarOpen: open }));
    const press = (thread: string) => {
      act(() => {
        window.location.hash = `#/session/takode?thread=${thread}`;
        window.dispatchEvent(new HashChangeEvent("hashchange"));
      });
      openPanel(false);
    };
    const rows = () =>
      screen
        .getAllByTestId("threads-mode-row")
        .slice(0, 3)
        .map((row) => [row.dataset.threadKey, row.dataset.moved ?? null]);
    onPhone(() => {
      try {
        const view = () => (
          <SidebarThreadsMode
            data={{ leaders: LEADERS, others: [] }}
            currentSessionId="takode"
            onOpened={() => {}}
            otherSessions={() => null}
          />
        );
        setUnread(["q-1", "q-4", "q-2"]);
        openPanel(true);
        const { rerender } = render(view());
        press("q-1");
        setUnread(["q-4", "q-2"]);
        rerender(view());
        openPanel(true);
        expect(rows()).toEqual([
          ["q-1", "held"],
          ["q-4", null],
          ["q-2", null],
        ]);
        press("q-4");
        setUnread(["q-2"]);
        rerender(view());
        openPanel(true);
        expect(rows().slice(0, 2)).toEqual([
          ["q-4", "held"],
          ["q-2", null],
        ]);
      } finally {
        window.location.hash = "";
      }
    });
  });

  it("keeps the desktop panel's stacked groups, sessions being created in Other sessions", () => {
    render(
      <SidebarThreadsMode
        data={{ leaders: LEADERS, others: [] }}
        currentSessionId={null}
        onOpened={() => {}}
        pendingSessions={<div data-testid="pending-sessions" />}
        otherSessions={() => <div data-testid="other-sessions" />}
      />,
    );
    const sessions = screen.getAllByTestId("stacked-pane").find((pane) => pane.dataset.pane === "sessions")!;
    expect(within(sessions).getByTestId("pending-sessions")).toBeTruthy();
    expect(within(sessions).getByTestId("other-sessions")).toBeTruthy();
  });
});
