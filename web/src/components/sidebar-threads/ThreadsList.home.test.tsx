// @vitest-environment jsdom
/**
 * The Threads list as a leader's Home shows it (Jiayi, Dec 20: Home had become a second list with its
 * own order, rows and filters, and drifted from the Threads view): the same list, for that leader
 * alone. Which leader a waiting item belongs to is decided among all leaders before Home keeps its
 * own, so a worker's question about the leader's quest shows there and another leader's never does.
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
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
    open: queue.open,
  }),
}));
vi.mock("../../utils/global-needs-input.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  questOf: (entry: { questId?: string }) => entry.questId ?? null,
}));
const homeLines = vi.hoisted(() => vi.fn(async () => ({ lines: {} })));
vi.mock("../../api/threads.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/threads.js")>();
  return {
    ...actual,
    threadApi: {
      ...actual.threadApi,
      homeLines,
      list: vi.fn(() => new Promise(() => {})),
      questMap: vi.fn(() => new Promise(() => {})),
    },
  };
});
import type { LeaderThreadTabsProjectionTab } from "../../../shared/leader-thread-tabs-projection.js";
import { useStore } from "../../store.js";
import type { AssistantPlace } from "../../utils/assistant-attention.js";
import { threadOwnersOf } from "./SidebarThreadsMode.js";
import { attentionPlaceKey, type NextAttentionItem } from "../../utils/next-attention.js";
import type { RecentSessionNode } from "../../utils/recent-sessions.js";
import { resetRememberedFoldsForTest } from "../../utils/remembered-folds.js";
import { useHomeLinesCache } from "../home/HomeExtras.js";
import type { LeaderThreadsInput, ThreadRow } from "./SidebarThreadsMode.js";
import { ThreadsBacklog } from "./ThreadsBacklog.js";
import { ThreadRowButton, ThreadsList, type HomeListOptions } from "./ThreadsList.js";

afterEach(() => {
  useHomeLinesCache.setState({ byLeader: {} });
  useStore.setState({ sdkSessions: [], sessionNotifications: new Map() });
  resetRememberedFoldsForTest();
  cleanup();
  queue.items = [];
  queue.assistant = null;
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
const LEADERS: LeaderThreadsInput[] = [
  {
    node: TAKODE,
    tabs: [
      tab("q-1", { groupChangedAt: 10 }),
      tab("q-2", { completed: true, groupChangedAt: 50 }),
      tab("q-4", { groupChangedAt: 20, workerSessionNum: 4084 }),
    ],
    runningQuestIds: ["q-4"],
    threads: [
      {
        id: "aa",
        key: "topic:aa",
        name: "Phone can't reach Takode",
        leaderId: "takode",
        createdAt: 90,
        activityAt: 90,
      },
      { id: "bb", key: "topic:bb", name: "Old question", leaderId: "takode", createdAt: 5, activityAt: 5 },
    ],
    // When the user last dealt with each thread; q-2 never (the leader filed and finished it).
    userInteractionAt: { "q-1": 10, "q-4": 70 },
  },
  {
    node: node("acme", "Daily Leader"),
    tabs: [tab("q-3", { completed: true, groupChangedAt: 30 })],
    runningQuestIds: [],
    threads: [],
    userInteractionAt: { "q-3": 60 },
  },
];

/** A finished quest older than the status row's 50, as Home adds it. */
function olderQuest(questId: string, activityAt: number): ThreadRow {
  return {
    key: `takode:${questId}`,
    leader: TAKODE,
    threadKey: questId,
    questId,
    title: `Older ${questId}`,
    counts: { permission: 0, unread: 0, running: 0 },
    group: "idle",
    at: 0,
    activityAt,
  };
}

function question(key: string, sessionId: string, questId: string, timestamp: number): NextAttentionItem {
  return {
    kind: "needs-input",
    key,
    sessionId,
    threadKey: questId,
    label: key,
    timestamp,
    entry: {
      sessionId,
      sessionName: "",
      sessionNum: null,
      questId,
      notification: { id: key, category: "needs-input", summary: `Ask ${key}`, timestamp, done: false },
    },
  } as unknown as NextAttentionItem;
}

function renderHome(options: Partial<HomeListOptions> = {}) {
  return render(
    <ThreadsList
      leaders={LEADERS}
      currentSessionId={null}
      onOpened={() => {}}
      home={{
        leaderId: "takode",
        extraRows: [olderQuest("q-90", 2)],
        headerEnd: <span data-testid="header-end">Changes</span>,
        empty: <p data-testid="home-empty">No threads yet.</p>,
        ...options,
      }}
    />,
  );
}

const rowKeys = () => screen.getAllByTestId("threads-mode-row").map((row) => row.dataset.threadKey);

describe("ThreadsList on a leader's Home", () => {
  /**
   * The assistant order with three waiting items: a worker's question about takode's q-1 (Now), an
   * unread result in takode's q-4 (New), and a Your turn in the other leader's q-3 (Now).
   */
  function setUpAssistantOrder() {
    const workerAsks = question("n-1", "worker", "q-1", 40);
    const unreadInQ4 = { kind: "unread", key: "u-4", sessionId: "takode", threadKey: "q-4", label: "", timestamp: 60 };
    const otherLeaders = {
      kind: "your-turn",
      key: "ym-3",
      sessionId: "acme",
      threadKey: "q-3",
      label: "",
      timestamp: 50,
      mark: {},
    };
    queue.items = [workerAsks, unreadInQ4, otherLeaders];
    const places = new Map<string, AssistantPlace>([
      [attentionPlaceKey(workerAsks), { lane: "blocked", since: 40 } as AssistantPlace],
      [attentionPlaceKey(otherLeaders as never), { lane: "blocked", since: 50 } as AssistantPlace],
      [attentionPlaceKey(unreadInQ4 as never), { lane: "read", since: 60 } as AssistantPlace],
    ]);
    queue.assistant = { queue: [workerAsks, otherLeaders, unreadInQ4], places };
  }

  it("lists only this leader's threads: what waits first in the assistant's sections, then the rest, then Home's older quests", () => {
    setUpAssistantOrder();
    renderHome();
    // The worker's question counts in takode's q-1; the other leader's q-3 is not on this Home.
    expect(rowKeys()).toEqual(["q-1", "q-4", "topic:aa", "topic:bb", "q-2", "q-90"]);
    const list = screen.getByTestId("threads-mode-threads");
    const lanes = within(list).getAllByTestId("threads-mode-lane");
    expect(lanes.map((lane) => lane.textContent?.replace("Changes", ""))).toEqual([
      "Your turn",
      "To read",
      // The threads nothing waits in are the third section, named Other where the line was.
      "Other",
    ]);
    // The header's end shares the first section's line instead of taking a line of its own.
    expect(within(lanes[0]!).getByTestId("header-end")).toBeTruthy();
    expect(screen.queryByTestId("home-list-header")).toBeNull();
    expect(within(list).queryByTestId("threads-mode-pinned-end")).toBeNull();
  });

  // What is muted or snoozed needs no look now, so its line is under Other, once; with nothing waiting,
  // Other is still named, and Home's first line shares it.
  it("keeps the Set aside line in Other, also when nothing waits", () => {
    const muted = { id: "n-1", category: "needs-input", summary: "Ask", timestamp: 1, messageId: "m-1", done: false };
    useStore.setState({
      sdkSessions: [
        { sessionId: "takode", state: "connected", cwd: "/r", createdAt: 1, isOrchestrator: true },
      ] as never,
      sessionNotifications: new Map([["takode", [{ ...muted, muted: true, threadKey: "q-1" }]]]) as never,
    });
    const other = () => screen.getAllByTestId("threads-mode-lane").at(-1)!;
    const expectSetAsideInOther = () => {
      expect(other().dataset.section).toBe("else");
      const line = screen.getAllByTestId("threads-backlog");
      expect(line).toHaveLength(1);
      expect(other().compareDocumentPosition(line[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(screen.queryByTestId("threads-mode-pinned-end")).toBeNull();
    };
    setUpAssistantOrder();
    const { unmount } = renderHome();
    expectSetAsideInOther();
    unmount();
    queue.items = [];
    queue.assistant = { queue: [], places: new Map() };
    renderHome();
    expect(screen.getAllByTestId("threads-mode-lane")).toHaveLength(1);
    expectSetAsideInOther();
    expect(within(other()).getByTestId("header-end")).toBeTruthy();
  });

  it("opens a waiting row at what waits there, as the Threads view does", () => {
    setUpAssistantOrder();
    renderHome();
    fireEvent.click(screen.getAllByTestId("threads-mode-row")[0]!);
    expect(queue.open).toHaveBeenCalledWith(expect.objectContaining({ key: "n-1" }));
  });

  it("puts waiting threads first without lanes when the assistant order is off, under its own first line", () => {
    queue.items = [question("n-1", "worker", "q-1", 40), question("n-3", "acme", "q-3", 30)];
    renderHome();
    // Then by the user's last dealing: topic:aa (started at 90) before q-4 (70).
    expect(rowKeys()).toEqual(["q-1", "topic:aa", "q-4", "topic:bb", "q-2", "q-90"]);
    expect(screen.queryByTestId("threads-mode-lane")).toBeNull();
    expect(within(screen.getByTestId("home-list-header")).getByTestId("header-end")).toBeTruthy();
  });

  it("draws each row without a status mark: its quest number first, a running quest's phase in words", () => {
    // Jiayi (Dec 21): a bare ring where the portrait was looked like a picture that failed to load.
    // Of three real builds (a dot, no mark, a tinted number) she picked no mark: what waits has its
    // lane and counts, and what runs says its phase at the right, on phones too.
    renderHome();
    const rows = screen.getAllByTestId("threads-mode-row");
    const rowOf = (key: string) => rows.find((row) => row.dataset.threadKey === key)!;
    for (const row of rows) expect(within(row).queryByTestId("threads-mode-row-status")).toBeNull();
    const running = rowOf("q-4");
    expect(within(running).queryByRole("img", { name: /DevBox/ })).toBeNull();
    // The phase shows on every width; the worker and the time only from the container query's width.
    const details = within(running).getByTestId("home-row-details");
    expect(details.className).not.toMatch(/(^| )hidden( |$)/);
    expect(within(details).getByTestId("home-row-phase").textContent).toBe("Working");
    expect(within(details).getByText("#4084").className).toContain("hidden");
    // The quest's number leads the title on every width, so a quest can be found by it (Jiayi, Dec 20).
    expect(within(running).getByTestId("home-row-quest").textContent).toBe("q-4");
    expect(details.textContent).not.toContain("q-4");
    // A finished quest shows no phase, and its time only on wide screens.
    const done = within(rowOf("q-2")).getByTestId("home-row-details");
    expect(done.className).toMatch(/(^| )hidden( |$)/);
    expect(within(done).queryByTestId("home-row-phase")).toBeNull();
    // A plain thread has no number: a chat bubble stands in its place.
    const plain = rowOf("topic:aa");
    expect(within(plain).queryByTestId("home-row-quest")).toBeNull();
    expect(within(plain).getByTestId("home-row-thread-mark")).toBeTruthy();
  });

  it("says Working for a running thread with no quest phase", () => {
    const row: ThreadRow = {
      key: "takode:topic:aa",
      leader: TAKODE,
      threadKey: "topic:aa",
      questId: null,
      title: "Phone can't reach Takode",
      counts: { permission: 0, unread: 0, running: 1 },
      group: "in-progress",
      at: 90,
      activityAt: 90,
    };
    render(
      <ThreadRowButton
        row={row}
        look="home"
        current={false}
        onOpen={() => {}}
        onOpenMenu={() => {}}
        onHoverStart={() => {}}
        onHoverEnd={() => {}}
      />,
    );
    expect(screen.getByTestId("home-row-phase").textContent).toBe("Working");
  });

  it("shows every quiet thread up to forty, the rest behind N older", () => {
    renderHome({ extraRows: Array.from({ length: 45 }, (_, index) => olderQuest(`q-${100 + index}`, 2)) });
    // takode's own five threads (q-4 is running, so always shown) and 36 of the older quests.
    expect(screen.getAllByTestId("threads-mode-row")).toHaveLength(41);
    const more = screen.getByTestId("threads-mode-more");
    expect(more.textContent).toBe("9 older");
    fireEvent.click(more);
    expect(screen.getAllByTestId("threads-mode-row")).toHaveLength(50);
  });

  it("says when the leader has no threads", () => {
    render(
      <ThreadsList
        leaders={[{ ...LEADERS[0]!, node: node("empty", "New Leader"), tabs: [], threads: [], runningQuestIds: [] }]}
        currentSessionId={null}
        onOpened={() => {}}
        home={{
          leaderId: "empty",
          extraRows: [],
          headerEnd: null,
          empty: <p data-testid="home-empty" />,
        }}
      />,
    );
    expect(screen.getByTestId("home-empty")).toBeTruthy();
    expect(screen.queryByTestId("threads-mode-row")).toBeNull();
  });
});

describe("ThreadsBacklog on a leader's Home", () => {
  it("counts and lists only what this leader's threads set aside", () => {
    // A muted question in each leader's quest: Home's Set aside line holds only its own leader's.
    const muted = (id: string, questId: string) => ({
      id,
      category: "needs-input",
      summary: `Ask ${id}`,
      timestamp: 1,
      messageId: `m-${id}`,
      done: false,
      muted: true,
      threadKey: questId,
    });
    useStore.setState({
      sdkSessions: [
        { sessionId: "takode", state: "connected", cwd: "/r", createdAt: 1, isOrchestrator: true },
        { sessionId: "acme", state: "connected", cwd: "/r", createdAt: 1, isOrchestrator: true },
      ] as never,
      sessionNotifications: new Map([
        ["takode", [muted("n-1", "q-1")]],
        ["acme", [muted("n-3", "q-3")]],
      ]) as never,
    });
    const owners = threadOwnersOf(LEADERS);
    const { unmount } = render(
      <ThreadsBacklog owners={owners} leaders={LEADERS} leaderId="takode" onOpen={() => {}} />,
    );
    expect(screen.getByTestId("threads-backlog-toggle").textContent).toBe("Set aside: 1 muted");
    unmount();
    // The sessions panel's list holds both.
    render(<ThreadsBacklog owners={owners} leaders={LEADERS} onOpen={() => {}} />);
    expect(screen.getByTestId("threads-backlog-toggle").textContent).toBe("Set aside: 2 muted");
  });
});
