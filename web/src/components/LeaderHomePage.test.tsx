// @vitest-environment jsdom
/**
 * A leader's Home, where its Main conversation was: its threads (the Threads list for this leader
 * alone, plus its older finished quests and moved threads), links to the leader log and the topics,
 * over a message box whose first message starts a new thread with the leader, which then opens in
 * the main view. How the list orders and draws its rows is in `ThreadsList.home.test.tsx`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
const startThread = vi.hoisted(() => vi.fn());
const homeLines = vi.hoisted(() => vi.fn());
vi.mock("../api/topics.js", () => ({
  topicApi: {
    startThread,
    homeLines,
    list: vi.fn(() => new Promise(() => {})),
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
vi.mock("../utils/routing.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../utils/routing.js")>()),
  navigateToSessionThread,
}));
import { LEADER_THREAD_TABS_PROJECTION } from "../../shared/leader-thread-tabs-projection.js";
import { useStore } from "../store.js";
import {
  createLeaderThreadTabsProjectionTab,
  createLeaderThreadTabsProjectionValue,
} from "../test-fixtures/leader-thread-tabs-projection.js";
import { rememberThreads, resetLeaderTopicsForTest } from "../utils/leader-topics.js";
import { useSideColumnStore } from "../utils/side-column.js";
import { useTopicPanel } from "../utils/topic-panel.js";
import { useHomeLinesCache } from "./home/HomeExtras.js";
import { LeaderHomePage } from "./LeaderHomePage.js";
import { SideHome } from "./side-column/SideHome.js";

/** A leader session the browser knows, with its quest threads in its synced tab projection. */
function leader(leaderId: string, questIds: string[] = []) {
  useStore.setState((state) => ({
    sdkSessions: [
      ...state.sdkSessions,
      { sessionId: leaderId, state: "connected", cwd: "/repo", createdAt: 1, isOrchestrator: true, name: leaderId },
    ] as never,
  }));
  useStore.getState().applySyncedProjectionSnapshot({
    projection: LEADER_THREAD_TABS_PROJECTION,
    key: leaderId,
    generation: "home",
    revision: 1,
    value: createLeaderThreadTabsProjectionValue({
      // Nothing waits in Main, so the leader log is not a row.
      mainAttention: { reviewUnread: false },
      threadStatuses: {},
      tabs: questIds.map((questId) =>
        createLeaderThreadTabsProjectionTab(questId, { title: `Quest ${questId}`, completed: true, updatedAt: 20 }),
      ),
    }),
  });
}

const rowKeys = () => screen.getAllByTestId("threads-mode-row").map((row) => row.dataset.threadKey);

beforeEach(() => {
  homeLines.mockResolvedValue({ lines: {} });
});

afterEach(() => {
  resetLeaderTopicsForTest();
  cleanup();
  useStore.setState({
    sdkSessions: [],
    syncedProjectionKeys: new Set(),
    syncedProjectionValues: new Map(),
    questTitlePreviews: new Map(),
  });
  useHomeLinesCache.setState({ byLeader: {} });
  useSideColumnStore.setState({ items: [], focus: undefined, focusAt: undefined });
  startThread.mockReset();
  navigateToSessionThread.mockReset();
});

describe("LeaderHomePage", () => {
  it("says so when the leader has no threads yet, and links to the leader log and the topics", () => {
    leader("l1");
    render(<LeaderHomePage leaderId="l1" />);
    expect(screen.getByTestId("leader-home-empty").textContent).toBe("No threads yet. Write below to start one.");
    fireEvent.click(screen.getByTestId("leader-home-log"));
    expect(navigateToSessionThread).toHaveBeenCalledWith("l1", "all");
    // Topics are browsed beside: the side column opens on their list.
    fireEvent.click(screen.getByTestId("leader-home-topics"));
    expect(useTopicPanel.getState().open).toBe(true);
  });

  it("keeps its list and links on the element a scenic background gives a sheet", () => {
    // Jiayi (Dec 20): on a phone the rows have no card, so over a scenic painting they need the
    // sheet `scenic.css` gives `[data-home-sheet]`.
    leader("l1", ["q-4"]);
    render(<LeaderHomePage leaderId="l1" />);
    const sheet = screen.getByTestId("threads-mode-threads").closest("[data-home-sheet]");
    expect(sheet).not.toBeNull();
    expect(within(sheet as HTMLElement).getByTestId("leader-home-log")).toBeTruthy();
  });

  it("shows the leader's Next chip at its lower right, as a conversation does", () => {
    // Jiayi (Nov 3): the Next chip was missing on a leader's Home.
    leader("l1");
    render(<LeaderHomePage leaderId="l1" />);
    expect(within(screen.getByTestId("leader-home-next")).getByTestId("next-chip").textContent).toBe("l1");
  });

  it("starts a new thread from its message box and opens it in the main view", async () => {
    leader("l1");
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

  it("opens in Recent on every visit, By topic one press away", () => {
    // Jiayi (Dec 20): a topic lookup on one leader's Home left the next leader's Home in By topic,
    // since the choice was remembered for the whole browser.
    leader("l1", ["q-4"]);
    const { unmount } = render(<LeaderHomePage leaderId="l1" />);
    fireEvent.click(screen.getByTestId("home-view-topic"));
    expect(screen.getByTestId("idle-by-topic")).toBeTruthy();
    unmount();
    render(<LeaderHomePage leaderId="l1" />);
    expect(screen.getByTestId("home-view-recent").getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByTestId("idle-by-topic")).toBeNull();
  });

  it("offers Move to side on the list's first line, where the board strip had it", () => {
    leader("l1", ["q-4"]);
    const onMoveToSide = vi.fn();
    render(<LeaderHomePage leaderId="l1" onMoveToSide={onMoveToSide} />);
    fireEvent.click(within(screen.getByTestId("home-list-header")).getByTestId("thread-move-to-side"));
    expect(onMoveToSide).toHaveBeenCalledWith(false);
  });

  it("lists the leader's finished quests that fell out of its quest threads, without cancelled ones", () => {
    // Threads disappeared from Home: the quest threads are the server's latest 50, so every quest
    // opened or answered past that pushed the oldest one out. Home lists the rest of the leader's
    // completed board as quiet rows, by when they finished, once each; a cancelled quest stays out.
    leader("l1", ["q-80", "q-84"]);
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
    try {
      render(<LeaderHomePage leaderId="l1" />);
      expect(rowKeys()).toEqual(["q-80", "q-84", "q-83", "q-81"]);
      const rows = screen.getAllByTestId("threads-mode-row");
      // The preview's title where loaded, else the board row's.
      expect(rows[2]!.textContent).toContain("Row q-83");
      expect(rows[3]!.textContent).toContain("Relay fix");
      expect(rows[3]!.dataset.group).toBe("idle");
      expect(hydrateQuestTitles).toHaveBeenCalledWith(["q-81", "q-82", "q-83"]);
    } finally {
      useStore.getState().setSessionCompletedBoard("l1", []);
      useStore.setState({ hydrateQuestTitles: original });
    }
  });

  it("lists a thread whose quest Home leaves out under its own name", () => {
    // A thread handed off to a quest shows as that quest, so a cancelled quest (left out of Home)
    // took the conversation the user started with it. It comes back under its own name; one handed
    // to a listed quest, or joined onto a thread shown already, stays folded into that one.
    leader("l1", ["q-80"]);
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
    render(<LeaderHomePage leaderId="l1" />);
    expect(rowKeys()).toEqual(["q-80", "topic:aaaa0001"]);
    expect(screen.getAllByTestId("threads-mode-row")[1]!.textContent).toContain("Scanner choice");
  });
});

describe("SideHome", () => {
  it("lists another leader's threads, and opens them in the main view", () => {
    // Jiayi (Nov 1): a Home in the side column switches the main view between a leader's threads.
    leader("l2", ["q-7"]);
    render(<SideHome leaderId="l2" />);
    const row = screen.getByTestId("threads-mode-row");
    expect(row.textContent).toContain("Quest q-7");
    // No message box under it: the column has its own New thread.
    expect(screen.queryByTestId("composer")).toBeNull();
    fireEvent.click(row);
    expect(navigateToSessionThread).toHaveBeenCalledWith("l2", "q-7", false, "l2", { preserveMainThreadRoute: true });
  });
});
