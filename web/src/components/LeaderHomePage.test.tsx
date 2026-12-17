// @vitest-environment jsdom
/**
 * A leader's Home, where its Main conversation was: its threads in one list (questions on top, then
 * by when the user last dealt with them), links to the leader log and the topics, over a message
 * box whose first message starts a new thread with the leader, which then opens in the main view.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
const startThread = vi.hoisted(() => vi.fn());
const homeLines = vi.hoisted(() => vi.fn());
const topicList = vi.hoisted(() => vi.fn());
vi.mock("../api/topics.js", () => ({
  topicApi: {
    startThread,
    homeLines,
    list: topicList,
    questMap: vi.fn(() => new Promise(() => {})),
    threads: vi.fn(() => new Promise(() => {})),
  },
}));
type NewThread = { start: (text: string) => Promise<string | null>; started: (threadKey: string) => void };
const composer = vi.hoisted(() => ({ props: null as null | { newThread: NewThread; threadKey: string } }));
vi.mock("./Composer.js", () => ({
  Composer: (props: { newThread: NewThread; threadKey: string }) => {
    composer.props = props;
    return <div data-testid="composer" />;
  },
}));
vi.mock("./NotificationChip.js", () => ({
  NotificationChip: ({ sessionId }: { sessionId: string }) => <div data-testid="next-chip">{sessionId}</div>,
}));
vi.mock("./side-column/thread-names.js", () => ({ threadNameFromMessage: (text: string) => `named: ${text}` }));
const navigateToSessionThread = vi.hoisted(() => vi.fn());
vi.mock("../utils/routing.js", () => ({ navigateToSessionThread }));
const activityPreview = vi.hoisted(() => vi.fn());
vi.mock("../api.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api.js")>();
  return { ...actual, api: { ...actual.api, getSessionActivityPreview: activityPreview } };
});
const EMPTY_TABS_VALUE = {
  currentQuestStateVersion: 1 as const,
  tabState: null,
  tabs: [],
  mainAttention: { needsInput: false, mutedNeedsInput: false, reviewUnread: false, updatedAt: 0, changedAt: 0 },
  threadStatuses: {},
  activePhaseSummary: [],
};
import { rememberThreads, resetLeaderTopicsForTest } from "../utils/leader-topics.js";
import { scopedSetItem } from "../utils/scoped-storage.js";
import { useSideColumnStore } from "../utils/side-column.js";
import { useTopicPanel } from "../utils/topic-panel.js";
import { LEADER_THREAD_TABS_PROJECTION } from "../../shared/leader-thread-tabs-projection.js";
import { useStore } from "../store.js";
import { LeaderHomePage } from "./LeaderHomePage.js";
import { shownBeforeMore, useHomeLinesCache } from "./home/HomeExtras.js";
import { SideHome } from "./side-column/SideHome.js";
import { useLeaderThreadMembers, type PrimaryThreadChip } from "./WorkBoardThreadTabs.js";

function member(threadKey: string, overrides: Partial<PrimaryThreadChip> = {}): PrimaryThreadChip {
  return {
    threadKey,
    title: `Thread ${threadKey}`,
    needsInput: false,
    mutedNeedsInput: false,
    blueNudge: false,
    canClose: false,
    updatedAt: 1,
    ...overrides,
  };
}

beforeEach(() => {
  homeLines.mockResolvedValue({ lines: {} });
  topicList.mockReturnValue(new Promise(() => {}));
});

afterEach(() => {
  localStorage.clear();
  resetLeaderTopicsForTest();
  cleanup();
  useLeaderThreadMembers.setState({ byLeader: {} });
  useHomeLinesCache.setState({ byLeader: {} });
  useSideColumnStore.setState({ items: [], focus: undefined, focusAt: undefined });
  startThread.mockReset();
  navigateToSessionThread.mockReset();
});

describe("LeaderHomePage", () => {
  it("lists each thread once, questions and unread results on top, then by when the user last dealt with it", () => {
    // Jiayi (Nov 1): Home's groups overlapped (an unread quest under Unread and Idle). It is one
    // list like the sessions panel's Threads view, in the same order: questions, then unread results
    // (Jiayi, Dec 8), then the user's own dealings (from the leader's tab projection).
    useStore.getState().applySyncedProjectionSnapshot({
      projection: LEADER_THREAD_TABS_PROJECTION,
      key: "l1",
      generation: "home",
      revision: 1,
      value: { ...EMPTY_TABS_VALUE, userInteractionAt: { "q-2": 50, "q-4": 10 } },
    });
    useLeaderThreadMembers.setState({
      byLeader: {
        l1: [
          member("q-4", { questId: "q-4", title: "Fix the relay", needsInput: true, running: false }),
          member("topic:aaaa0001", { title: "Quick question", blueNudge: true, userStartedAt: 30, running: false }),
          member("q-2", { questId: "q-2", title: "Old work", completed: true }),
          member("q-9", { questId: "q-9", title: "Never touched", completed: true, updatedAt: 99 }),
        ],
      },
    });
    render(<LeaderHomePage leaderId="l1" />);
    const rows = () => screen.getAllByTestId("home-thread-row").map((row) => row.dataset.threadKey);
    expect(rows()).toEqual(["q-4", "topic:aaaa0001", "q-2", "q-9"]);
    // One line, under the unread thread, where the order by the user's dealings starts.
    expect(screen.getAllByTestId("home-pinned-end")).toHaveLength(1);
    expect(screen.getAllByTestId("home-thread-row")[1]!.nextElementSibling?.getAttribute("data-testid")).toBe(
      "home-pinned-end",
    );
    fireEvent.click(screen.getAllByTestId("home-thread-row")[0]!);
    expect(navigateToSessionThread).toHaveBeenCalledWith("l1", "q-4");
    // Filters narrow the same list; a filter with nothing in it is left out.
    fireEvent.click(screen.getByText("New"));
    expect(rows()).toEqual(["topic:aaaa0001"]);
    expect(screen.queryAllByTestId("home-filter").map((chip) => chip.dataset.filter)).toEqual([
      "all",
      "needs-input",
      "new",
    ]);
  });

  it("keeps every unread result on top, the newest first, dated by its result", () => {
    // Jiayi (Dec 3): the Unread list had a daily briefing a leader's timer started, but Home sank it
    // below the 40 threads shown, since the user had never dealt with it. An unread thread is dated
    // by its result, as the Unread list dates it, and stays above every quiet thread (Jiayi, Dec 8),
    // even one whose result is older than them all.
    const now = Date.now();
    const quiet = Array.from({ length: 45 }, (_, index) =>
      member(`q-${100 + index}`, { questId: `q-${100 + index}`, completed: true }),
    );
    useStore.getState().applySyncedProjectionSnapshot({
      projection: LEADER_THREAD_TABS_PROJECTION,
      key: "l1",
      generation: "home-unread",
      revision: 1,
      value: {
        ...EMPTY_TABS_VALUE,
        userInteractionAt: {
          ...Object.fromEntries(quiet.map((tab, index) => [tab.threadKey, now - (10 + index) * 60_000 - 30_000])),
          "q-7": now - 5 * 86_400_000,
        },
      },
    });
    useLeaderThreadMembers.setState({
      byLeader: {
        l1: [
          ...quiet,
          // Started by the leader's timer, never opened: its report arrived 36 minutes ago.
          member("q-3", { questId: "q-3", title: "Daily briefing", blueNudge: true, updatedAt: now - 36 * 60_000 }),
          // Dealt with five days ago; its new result is two days old, older than every quiet thread.
          member("q-7", { questId: "q-7", title: "Old request", blueNudge: true, updatedAt: now - 2 * 86_400_000 }),
        ],
      },
    });
    render(<LeaderHomePage leaderId="l1" />);
    const rows = screen.getAllByTestId("home-thread-row");
    expect(rows.slice(0, 4).map((row) => row.dataset.threadKey)).toEqual(["q-3", "q-7", "q-100", "q-101"]);
    expect(within(rows[0]!).getByText("36m ago")).toBeTruthy();
    // The 2 unread ones and 40 quiet threads; the other 5 quiet ones wait behind "5 older".
    expect(rows).toHaveLength(42);
    expect(screen.getByTestId("home-more").textContent).toBe("5 older");
  });

  it("opens a row's thread menu on right-click, as the Threads view's rows do", () => {
    // Home rows are a leader's threads, so they get the Threads view's thread actions in place of
    // the browser's menu; a question from another session only opens that question.
    const openQuestion = vi.fn();
    useLeaderThreadMembers.setState({
      byLeader: {
        l1: [
          member("q-4", { questId: "q-4", title: "Fix the relay", blueNudge: true }),
          member("q-8", { questId: "q-8", title: "Asked elsewhere", needsInput: true, onOpen: openQuestion }),
        ],
      },
    });
    render(<LeaderHomePage leaderId="l1" />);
    const row = (key: string) =>
      screen.getAllByTestId("home-thread-row").find((candidate) => candidate.dataset.threadKey === key)!;
    const labels = () =>
      Array.from(document.querySelectorAll("[data-context-menu] button"), (button) => button.textContent);
    expect(fireEvent.contextMenu(row("q-4"), { clientX: 5, clientY: 5 })).toBe(false);
    expect(labels()).toEqual([
      "Open",
      "Open quest",
      "Mark as read",
      expect.stringContaining("Remind me later"),
      "Copy link",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(navigateToSessionThread).toHaveBeenCalledWith("l1", "q-4");
    fireEvent.contextMenu(row("q-8"), { clientX: 5, clientY: 5 });
    expect(labels()).toEqual(["Open"]);
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(openQuestion).toHaveBeenCalled();
  });

  it("shows the question asked, a running quest's worker at work, and a finished quest's commits", async () => {
    // Home has room the sessions panel lacks: what the thread asks, what its worker is doing now.
    activityPreview.mockResolvedValue({
      lines: [{ historyIndex: 3, kind: "tool", toolName: "Bash", text: "Run the relay tests", timestamp: 1 }],
      lastActivityAt: 1,
    });
    useStore.setState({
      sessionNotifications: new Map([
        [
          "l1",
          [
            {
              id: "n-1",
              category: "needs-input",
              summary: "Which grading?",
              timestamp: 1,
              messageId: null,
              threadKey: "q-4",
              done: false,
            },
          ],
        ],
      ]),
      sessionBoardRowStatuses: new Map([
        ["l1", { "q-3": { worker: { sessionId: "w-3", sessionNum: 33, status: "running" } } }],
      ]),
    } as never);
    useStore.getState().upsertQuestTitlePreview({ questId: "q-2", title: "Relay", version: 1, commitShas: ["a", "b"] });
    useLeaderThreadMembers.setState({
      byLeader: {
        l1: [
          member("q-4", { questId: "q-4", needsInput: true }),
          member("q-3", { questId: "q-3", stateLabel: "Work", running: true }),
          member("q-2", { questId: "q-2", stateLabel: "Done", completed: true }),
        ],
      },
    });
    render(<LeaderHomePage leaderId="l1" />);
    const status = (key: string) =>
      within(screen.getAllByTestId("home-thread-row").find((row) => row.dataset.threadKey === key)!).getByTestId(
        "home-row-status",
      ).textContent;
    expect(status("q-4")).toBe("Asks: Which grading?");
    expect(status("q-2")).toBe("Done · 2 commits");
    await waitFor(() => expect(status("q-3")).toContain("Bash: Run the relay tests"));
    expect(status("q-3")).toContain("#33");
    expect(activityPreview).toHaveBeenCalledWith("w-3");
    useStore.setState({ sessionNotifications: new Map(), sessionBoardRowStatuses: new Map() } as never);
  });

  it("says so when the leader has no threads yet, and links to the leader log and the topics", () => {
    render(<LeaderHomePage leaderId="l1" />);
    expect(screen.getByTestId("leader-home-empty")).toBeTruthy();
    fireEvent.click(screen.getByTestId("leader-home-log"));
    expect(navigateToSessionThread).toHaveBeenCalledWith("l1", "all");
    // Topics are browsed beside: the side column opens on their list.
    fireEvent.click(screen.getByTestId("leader-home-topics"));
    expect(useTopicPanel.getState().open).toBe(true);
  });

  it("shows the leader's Next chip at its lower right, as a conversation does", () => {
    // Jiayi (Nov 3): the Next chip was missing on a leader's Home.
    render(<LeaderHomePage leaderId="l1" />);
    expect(within(screen.getByTestId("leader-home-next")).getByTestId("next-chip").textContent).toBe("l1");
  });

  it("starts a new thread from its message box and opens it in the main view", async () => {
    startThread.mockResolvedValue({
      thread: { id: "b1", key: "topic:bbbb0001", name: "named", leaderId: "l1", createdAt: 1, activityAt: 1 },
    });
    render(<LeaderHomePage leaderId="l1" />);
    await expect(composer.props!.newThread.start("Is the eval stalled?")).resolves.toBe("topic:bbbb0001");
    // From Home, so it started from no quest or topic.
    expect(startThread).toHaveBeenCalledWith("l1", "named: Is the eval stalled?", undefined, "Is the eval stalled?");
    composer.props!.newThread.started("topic:bbbb0001");
    expect(navigateToSessionThread).toHaveBeenCalledWith("l1", "topic:bbbb0001");
  });

  it("shows each thread's line of news and what changed since the user last looked", async () => {
    // Jiayi: Home had room for more than the sessions panel's list. Each row carries its newest
    // update (the Scribe's line, or a stand-in), and one line sums up what changed since last time.
    scopedSetItem("cc-home-seen:l1", "100");
    homeLines.mockResolvedValue({
      lines: { "q-4": { text: "Waiting on your pick of the grading.", at: 5, source: "scribe" } },
    });
    useLeaderThreadMembers.setState({
      byLeader: {
        l1: [
          member("q-4", { questId: "q-4", needsInput: true, groupChangedAt: 200 }),
          member("q-2", { questId: "q-2", completed: true, groupChangedAt: 300 }),
          member("q-3", { questId: "q-3", completed: true, groupChangedAt: 50 }),
        ],
      },
    });
    render(<LeaderHomePage leaderId="l1" />);
    await waitFor(() =>
      expect(screen.getAllByTestId("home-row-line")[0]!.textContent).toBe("Waiting on your pick of the grading."),
    );
    // One line, cut at the end (Jiayi, Nov 1: wrapped news lines made rows uneven); the full text
    // shows on hover (TruncatedLine.test.tsx).
    expect(screen.getAllByTestId("home-row-line")[0]!.className).toContain("truncate");
    // Marked as the thread's update (Jiayi, Nov 3).
    expect(
      screen.getAllByTestId("home-thread-row")[0]!.querySelector('[data-testid="thread-update-mark"]'),
    ).not.toBeNull();
    expect(homeLines).toHaveBeenCalledWith("l1", ["q-2", "q-3", "q-4"]);
    expect(screen.getByTestId("home-since-last-looked").textContent).toContain("1 question · 1 finished");
  });

  it("shows the news lines last loaded at once when Home opens again, refreshing them meanwhile", async () => {
    // Jiayi (Nov 2): on her phone every visit to Home took a moment before its rows' news showed,
    // since each visit loaded the lines again before showing any. They are kept between visits.
    homeLines.mockResolvedValue({ lines: { "q-4": { text: "Waiting on your pick.", at: 5, source: "scribe" } } });
    useLeaderThreadMembers.setState({ byLeader: { l1: [member("q-4", { questId: "q-4" })] } });
    const first = render(<LeaderHomePage leaderId="l1" />);
    await waitFor(() => expect(screen.getByTestId("home-row-line").textContent).toBe("Waiting on your pick."));
    first.unmount();
    // The next load never answers: the row still shows its line on the first render.
    homeLines.mockReturnValue(new Promise(() => {}));
    const calls = homeLines.mock.calls.length;
    render(<LeaderHomePage leaderId="l1" />);
    expect(screen.getByTestId("home-row-line").textContent).toBe("Waiting on your pick.");
    expect(homeLines.mock.calls.length).toBe(calls + 1);
  });

  it("marks the leader's newer Waiting words as in progress, and follows the leader's status changes", async () => {
    // Jiayi (Dec 1): after a new request, a row kept telling the last finished one while the leader
    // worked on it. The server sends the leader's newer Waiting words instead; they read as work
    // in progress, change as soon as this browser hears the status change, and go when it goes.
    useHomeLinesCache.setState({ byLeader: {} });
    homeLines.mockResolvedValue({
      lines: { "q-7": { text: "Worker is revising the seventh version", at: 9, source: "waiting" } },
    });
    useLeaderThreadMembers.setState({ byLeader: { l1: [member("q-7", { questId: "q-7" })] } });
    render(<LeaderHomePage leaderId="l1" />);
    await waitFor(() =>
      expect(screen.getByTestId("home-row-line").textContent).toBe("Worker is revising the seventh version"),
    );
    const mark = screen.getByTestId("home-thread-row").querySelector('[data-testid="thread-update-mark"]')!;
    expect(mark.getAttribute("aria-label")).toBe("In progress");

    // The status was cleared and the quest has no other line yet: the row's line goes at once.
    homeLines.mockResolvedValue({ lines: {} });
    const calls = homeLines.mock.calls.length;
    useStore.getState().setThreadStatus("l1", "q-7", null);
    await waitFor(() => expect(homeLines.mock.calls.length).toBe(calls + 1));
    await waitFor(() => expect(screen.queryByTestId("home-row-line")).toBeNull());
  });

  it("lists the threads in order or by topic, remembering the choice", async () => {
    topicList.mockResolvedValue({
      topics: [{ id: "t1", name: "Relay", questIds: ["q-2"], activityAt: 1, summary: "The phone reaches it again." }],
    });
    useLeaderThreadMembers.setState({
      byLeader: {
        l1: [
          member("q-2", { questId: "q-2", completed: true, groupChangedAt: 2 }),
          member("q-3", { questId: "q-3", completed: true, groupChangedAt: 3 }),
        ],
      },
    });
    const view = render(<LeaderHomePage leaderId="l1" />);
    expect(screen.getAllByTestId("home-thread-row")).toHaveLength(2);
    fireEvent.click(screen.getByTestId("home-view-topic"));
    const topics = await screen.findAllByTestId("idle-topic");
    await waitFor(() => expect(screen.getAllByTestId("idle-topic")[0]!.textContent).toContain("Relay"));
    expect(screen.getByTestId("idle-topic-summary").textContent).toBe("The phone reaches it again.");
    expect(topics.at(-1)!.textContent).toContain("No topic");
    view.unmount();
    render(<LeaderHomePage leaderId="l1" />);
    expect(screen.getByTestId("idle-by-topic")).toBeTruthy();
  });

  it("lists the leader's finished quests that fell out of its status row, without cancelled ones", () => {
    // Threads disappeared from Home: the status row's quest threads are the server's latest 50, so
    // every quest opened or answered past that pushed the oldest one out of Home. Home lists the
    // rest of the leader's completed board as quiet done rows, by when they finished, once each; a
    // cancelled quest stays out as it does from the members.
    const hydrateQuestTitles = vi.fn(async () => {});
    const original = useStore.getState().hydrateQuestTitles;
    useStore.setState({
      hydrateQuestTitles,
      questTitlePreviews: new Map([
        ["q-81", { questId: "q-81", title: "Relay fix", version: 1 }],
        ["q-82", { questId: "q-82", title: "Dropped idea", version: 1, cancelled: true as const }],
      ]),
    });
    const row = (questId: string, completedAt: number) => ({
      questId,
      title: `Row ${questId}`,
      createdAt: 1,
      updatedAt: 1,
      completedAt,
    });
    useStore
      .getState()
      .setSessionCompletedBoard("l1", [row("q-80", 9), row("q-81", 5), row("q-82", 6), row("q-83", 7)]);
    useLeaderThreadMembers.setState({
      byLeader: {
        l1: [
          member("q-80", { questId: "q-80", completed: true, updatedAt: 20 }),
          member("q-84", { questId: "q-84", updatedAt: 20 }),
        ],
      },
    });
    try {
      render(<LeaderHomePage leaderId="l1" />);
      const rows = screen.getAllByTestId("home-thread-row");
      expect(rows.map((element) => element.dataset.threadKey)).toEqual(["q-80", "q-84", "q-83", "q-81"]);
      // The preview's title where loaded, else the board row's; both read as done.
      expect(rows[2]!.textContent).toContain("Row q-83");
      expect(rows[3]!.textContent).toContain("Relay fix");
      expect(rows[3]!.dataset.group).toBe("idle");
      expect(hydrateQuestTitles).toHaveBeenCalledWith(["q-81", "q-82", "q-83"]);
    } finally {
      useStore.getState().setSessionCompletedBoard("l1", []);
      useStore.setState({ hydrateQuestTitles: original, questTitlePreviews: new Map() });
    }
  });
  it("lists a thread whose quest Home leaves out under its own name", () => {
    // A thread handed off to a quest shows as that quest, so a cancelled quest (left out of Home)
    // took the conversation the user started with it. It comes back under its own name; one handed
    // to a listed quest, or joined onto a thread shown already, stays folded into that one.
    const thread = (id: string, name: string, extra: object) => ({
      id,
      key: `topic:${id}`,
      name,
      leaderId: "l1",
      createdAt: 1,
      activityAt: 5,
      ...extra,
    });
    rememberThreads("l1", [
      thread("aaaa0001", "Scanner choice", { quest: "q-90" }),
      thread("aaaa0002", "Relay fix", { quest: "q-80" }),
      thread("aaaa0003", "Scanner follow-up", { joinedInto: "topic:aaaa0001" }),
    ]);
    useLeaderThreadMembers.setState({ byLeader: { l1: [member("q-80", { questId: "q-80", completed: true })] } });
    try {
      render(<LeaderHomePage leaderId="l1" />);
      const rows = screen.getAllByTestId("home-thread-row");
      expect(rows.map((row) => row.dataset.threadKey)).toEqual(["topic:aaaa0001", "q-80"]);
      expect(rows[0]!.textContent).toContain("Scanner choice");
    } finally {
      rememberThreads("l1", []);
    }
  });
});

describe("shownBeforeMore", () => {
  // Jiayi (Nov 2): By topic showed a topic's first three threads only, so two running quests hid
  // behind a finished one. Every thread with something going on shows; quiet ones up to the limit.
  it("shows every running, unread or asking thread, and quiet ones up to the limit", () => {
    const thread = (key: string, overrides: Partial<PrimaryThreadChip> = {}) => ({
      tab: member(key, { questId: key, ...overrides }),
      at: 0,
      activityAt: 0,
    });
    const threads = [
      thread("q-1"),
      thread("q-2", { completed: true }),
      thread("q-3", { completed: true }),
      thread("q-4"),
      thread("q-5", { completed: true, blueNudge: true }),
      thread("q-6", { completed: true, needsInput: true }),
      thread("q-7", { completed: true }),
    ];
    expect(shownBeforeMore(threads, 2).map(({ tab }) => tab.threadKey)).toEqual([
      "q-1",
      "q-2",
      "q-3",
      "q-4",
      "q-5",
      "q-6",
    ]);
  });
});

describe("SideHome", () => {
  it("lists another leader's threads from its projection, and opens them in the main view", () => {
    // Jiayi (Nov 1): a Home in the side column switches the main view between a leader's threads.
    // That leader's status row isn't on screen, so the side Home reads its threads itself.
    const attention = { needsInput: false, mutedNeedsInput: false, reviewUnread: true, updatedAt: 5, changedAt: 5 };
    useStore.getState().applySyncedProjectionSnapshot({
      projection: LEADER_THREAD_TABS_PROJECTION,
      key: "l2",
      generation: "side-home",
      revision: 1,
      value: {
        ...EMPTY_TABS_VALUE,
        tabState: { version: 1 },
        tabs: [
          {
            threadKey: "q-7",
            questId: "q-7",
            title: "Relay outage",
            boardStatus: null,
            journey: null,
            sourceLeaderSessionId: "l2",
            sourceRowCreatedAt: null,
            workerSessionId: null,
            workerSessionNum: null,
            ownership: null,
            active: true,
            queued: false,
            proposed: false,
            neverStartedScheduled: false,
            completed: false,
            canClose: false,
            attention,
            updatedAt: 5,
            groupChangedAt: 5,
          },
        ],
      } as never,
    });
    render(<SideHome leaderId="l2" />);
    const row = screen.getByTestId("home-thread-row");
    expect(row.textContent).toContain("Relay outage");
    // No message box under it: the column has its own New thread.
    expect(screen.queryByTestId("composer")).toBeNull();
    fireEvent.click(row);
    expect(navigateToSessionThread).toHaveBeenCalledWith("l2", "q-7");
  });
});
