// @vitest-environment jsdom
/**
 * The attention count and the Threads card it drops (Dec 19: the top bar's Needs attention list
 * became this count, and the Threads list is the one attention list). The count is the bell and one
 * number in one colour; it sits where the list drops (joined to ≡ while the desktop panel is closed or
 * folded, in the panel's view row while it shows Spaces or Recent, nowhere while it shows Threads, at
 * the phone top bar's right); the card holds only the Threads list and never changes the panel.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom";

vi.mock("../api.js", () => ({
  api: {
    getSessionNotifications: vi.fn().mockResolvedValue([]),
    getQuestTitles: vi.fn().mockResolvedValue({ quests: [], missingQuestIds: [] }),
    setNotificationMuted: vi.fn(() => new Promise(() => {})),
    updateSettings: vi.fn().mockResolvedValue({}),
  },
}));
vi.mock("../api/threads.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/threads.js")>();
  return {
    ...actual,
    threadApi: {
      ...actual.threadApi,
      threads: vi.fn().mockResolvedValue({ threads: [] }),
      homeLines: vi.fn().mockResolvedValue({ lines: {} }),
    },
  };
});

import { buildThreadMonitoringProjection } from "../../server/thread-monitoring-projection.js";
import { THREAD_MONITORING_PROJECTION } from "../../shared/thread-monitoring.js";
import { resetAttentionCursorsForTest } from "../hooks/useAttentionNavigator.js";
import { useStore } from "../store.js";
import type { SessionNotification } from "../types.js";
import { resetRememberedFoldsForTest } from "../utils/remembered-folds.js";
import { ATTENTION_LIST_HASH, ATTENTION_OPEN_EVENT } from "../utils/routing.js";
import {
  ATTENTION_NEXT_EVENT,
  AttentionShortcuts,
  SidebarMenuGroup,
  ThreadsCountButton,
  setThreadsDropdownOpen,
  threadsCountPlace,
} from "./AttentionCount.js";

function question(id: string, summary: string, timestamp: number, extra: Partial<SessionNotification> = {}) {
  return { id, category: "needs-input", summary, timestamp, messageId: `m-${id}`, done: false, ...extra };
}

/** Two sessions with no leader, each asking the user something; s2's question is newer. */
function twoQuestions(extra: { muted?: boolean } = {}) {
  useStore.setState({
    sdkSessions: [
      { sessionId: "s1", state: "connected", cwd: "/repo", createdAt: 10, sessionNum: 101, name: "Worker One" },
      { sessionId: "s2", state: "connected", cwd: "/repo", createdAt: 20, sessionNum: 102, name: "Worker Two" },
    ] as never,
    sessionNotifications: new Map([
      ["s1", [question("n-1", "Pick deployment window", 1)]],
      ["s2", [question("n-2", "Confirm rollback plan", 2, extra.muted ? { muted: true } : {})]],
    ]) as never,
  });
}

function renderTopBarCount() {
  return render(
    <>
      <SidebarMenuGroup />
      <AttentionShortcuts />
    </>,
  );
}

beforeEach(() => {
  window.innerWidth = 1280;
  window.location.hash = "";
  localStorage.clear();
  resetRememberedFoldsForTest();
  act(() => setThreadsDropdownOpen(false));
  useStore.setState({
    sdkSessions: [],
    sessionNotifications: new Map(),
    sessionAttention: new Map(),
    syncedProjectionKeys: new Set(),
    syncedProjectionValues: new Map(),
    sidebarOpen: false,
    sidebarLocked: true,
    sidebarViewMode: "recent",
    currentSessionId: null,
  });
});

describe("threadsCountPlace", () => {
  it("puts the count where the list would drop, and nowhere while the docked panel shows Threads", () => {
    const desktop = { desktop: true, sidebarOpen: true, sidebarLocked: true };
    expect(threadsCountPlace({ ...desktop, sidebarViewMode: "threads" })).toBe("none");
    expect(threadsCountPlace({ ...desktop, sidebarViewMode: "recent" })).toBe("view-row");
    expect(threadsCountPlace({ ...desktop, sidebarViewMode: "recent" })).toBe("view-row");
    // Closed, or unlocked and folded to its top row: beside ≡.
    expect(threadsCountPlace({ ...desktop, sidebarOpen: false, sidebarViewMode: "threads" })).toBe("top-bar");
    expect(threadsCountPlace({ ...desktop, sidebarLocked: false, sidebarViewMode: "threads" })).toBe("top-bar");
    // Phones: always the top bar, whatever the drawer shows.
    expect(threadsCountPlace({ ...desktop, desktop: false, sidebarViewMode: "threads" })).toBe("top-bar");
  });
});

describe("SidebarMenuGroup", () => {
  it("is ≡ alone while nothing waits, muted or tracked", () => {
    renderTopBarCount();
    expect(screen.getByTestId("topbar-sidebar-toggle")).toBeInTheDocument();
    expect(screen.queryByTestId("attention-list-button")).not.toBeInTheDocument();
  });

  it("joins the bell and one number to ≡, in the colour of what waits most urgently", () => {
    twoQuestions();
    renderTopBarCount();
    const group = screen.getByTestId("threads-count-group");
    const count = within(group).getByTestId("attention-list-button");
    // The bell keeps it recognisable as the old attention bell (Jiayi, Dec 19); one number, amber.
    expect(count.querySelector("svg")).not.toBeNull();
    expect(count).toHaveTextContent(/^2$/);
    expect(count.className).toContain("text-cc-attention");
    expect(count).toHaveAccessibleName("Threads: 2 threads with a question");
    // ≡ keeps its one job.
    fireEvent.click(within(group).getByTestId("topbar-sidebar-toggle"));
    expect(useStore.getState().sidebarOpen).toBe(true);
  });

  it("rings its bell once when a new question arrives, not for one already waiting", () => {
    // Jiayi (Nov 3): a brief cue says something new came in; questions loaded with the page don't.
    useStore.setState({
      sdkSessions: [{ sessionId: "s1", state: "connected", cwd: "/repo", createdAt: 1, name: "One" }] as never,
      sessionNotifications: new Map([["s1", [question("n-1", "Old", 1)]]]) as never,
    });
    renderTopBarCount();
    const bell = () => screen.getByTestId("attention-list-button").querySelector(".cc-cue-bell")!;
    expect(bell()).not.toHaveAttribute("data-cue");
    act(() => {
      useStore.setState({
        sdkSessions: [
          { sessionId: "s1", state: "connected", cwd: "/repo", createdAt: 1, name: "One" },
          { sessionId: "s2", state: "connected", cwd: "/repo", createdAt: 2, name: "Two" },
        ] as never,
        sessionNotifications: new Map([
          ["s1", [question("n-1", "Old", 1)]],
          ["s2", [question("n-2", "New", Date.now())]],
        ]) as never,
      });
    });
    expect(bell()).toHaveAttribute("data-cue");
  });

  it("has no bell with only a muted question, which the open list keeps under its quiet line", () => {
    // Nothing is left to go through, so the bell is gone (Dec 22); a muted question is still in the list.
    useStore.setState({
      sdkSessions: [{ sessionId: "s2", state: "connected", cwd: "/repo", createdAt: 20, name: "Worker Two" }] as never,
      sessionNotifications: new Map([["s2", [question("n-2", "Confirm rollback plan", 2, { muted: true })]]]) as never,
    });
    renderTopBarCount();
    expect(screen.queryByTestId("attention-list-button")).not.toBeInTheDocument();
    act(() => setThreadsDropdownOpen(true));

    const card = screen.getByTestId("threads-dropdown");
    expect(within(card).getByTestId("threads-caught-up")).toBeInTheDocument();
    fireEvent.click(within(card).getByTestId("threads-backlog-toggle"));
    expect(within(card).getByTestId("threads-backlog-toggle")).toHaveTextContent("Set aside: 1 muted");
    expect(within(card).getByText("Muted: Confirm rollback plan")).toBeInTheDocument();
  });
});

describe("Notify Me threads without a result", () => {
  // Jiayi (Dec 19): tracking lasts until Stop tracking, so these never cleared from the Threads list;
  // a new result shows as an ordinary waiting thread, so nothing of them needs the count or the line.
  it("are neither counted nor listed: with only those, there is no bell", () => {
    useStore.setState({
      sdkSessions: [{ sessionId: "leader", state: "connected", cwd: "/repo", createdAt: 1, name: "Leader" }] as never,
    });
    useStore.getState().applySyncedProjectionSnapshot({
      projection: THREAD_MONITORING_PROJECTION,
      key: "leader",
      generation: "attention-count-test",
      revision: 1,
      value: buildThreadMonitoringProjection({
        state: {
          leaderOpenThreadTabs: {
            version: 1,
            orderedOpenThreadKeys: ["q-1"],
            closedThreadTombstones: [],
            updatedAt: 0,
          },
          threadMonitoring: {
            revision: 1,
            alertVersion: 1,
            threads: { "q-1": { trackedAt: 10, afterHistoryIndex: 0, pending: null } },
          },
        },
      }),
    });
    renderTopBarCount();
    expect(screen.queryByTestId("attention-list-button")).not.toBeInTheDocument();
  });
});

describe("the Threads card", () => {
  it("drops the Threads list alone under the count, one row per waiting thread, newest question first", () => {
    twoQuestions();
    renderTopBarCount();
    fireEvent.click(screen.getByTestId("attention-list-button"));

    const card = screen.getByRole("dialog", { name: "Threads" });
    // No search, view switch, Leaders or Other sessions: only thread rows.
    expect(within(card).queryByTestId("sidebar-view-dropdown")).not.toBeInTheDocument();
    expect(within(card).queryByTestId("threads-mode-leaders")).not.toBeInTheDocument();
    const rows = within(card).getAllByTestId("threads-mode-row");
    // Sessions with no leader get rows of their own (named as the session) among the waiting ones.
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("Worker Two"),
      expect.stringContaining("Worker One"),
    ]);
    expect(rows.every((row) => row.dataset.waiting === "true")).toBe(true);
    // The panel never changed.
    expect(useStore.getState().sidebarOpen).toBe(false);
  });

  it("opens a row at its question and closes", () => {
    twoQuestions();
    renderTopBarCount();
    fireEvent.click(screen.getByTestId("attention-list-button"));
    fireEvent.click(within(screen.getByTestId("threads-dropdown")).getAllByTestId("threads-mode-row")[1]!);
    expect(window.location.hash).toContain("m-n-1");
    expect(screen.queryByTestId("threads-dropdown")).not.toBeInTheDocument();
  });

  it("closes on a second press, Escape or a press outside, but not on its row menu", () => {
    twoQuestions();
    renderTopBarCount();
    const count = () => screen.getByTestId("attention-list-button");
    fireEvent.click(count());
    fireEvent.click(count());
    expect(screen.queryByTestId("threads-dropdown")).not.toBeInTheDocument();

    fireEvent.click(count());
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId("threads-dropdown")).not.toBeInTheDocument();

    fireEvent.click(count());
    // A row's menu starts with what waits there (the question's Mute), and using it keeps the card open.
    fireEvent.contextMenu(within(screen.getByTestId("threads-dropdown")).getAllByTestId("threads-mode-row")[0]!);
    const mute = screen.getByRole("button", { name: "Mute" });
    fireEvent.pointerDown(mute);
    fireEvent.click(mute);
    expect(screen.getByTestId("threads-dropdown")).toBeInTheDocument();

    fireEvent.pointerDown(document.body);
    expect(screen.queryByTestId("threads-dropdown")).not.toBeInTheDocument();
  });

  it("says nothing is left while open when the last waiting thread clears", () => {
    twoQuestions();
    renderTopBarCount();
    fireEvent.click(screen.getByTestId("attention-list-button"));
    act(() => {
      useStore.setState({ sessionNotifications: new Map() });
    });
    // The card stays (nothing pulls it away mid-read) and says so; the count is a bell without a number.
    expect(within(screen.getByTestId("threads-dropdown")).getByTestId("threads-caught-up")).toBeInTheDocument();
    expect(screen.getByTestId("attention-list-button")).toHaveTextContent("");
  });

  it("closes on the phone's back gesture without leaving the page", async () => {
    window.innerWidth = 430;
    twoQuestions();
    render(
      <>
        <ThreadsCountButton place="top-bar" compact />
        <AttentionShortcuts />
      </>,
    );
    const before = history.length;
    fireEvent.click(screen.getByTestId("attention-list-button"));
    expect(screen.getByTestId("threads-dropdown")).toHaveAttribute("data-place", "phone");
    await waitFor(() => expect(history.length).toBe(before + 1));
    act(() => history.back());
    await waitFor(() => expect(screen.queryByTestId("threads-dropdown")).not.toBeInTheDocument());
  });
});

describe("ThreadsCountButton in the panel's view row", () => {
  it("shows while the docked panel shows Spaces or Recent, and not while it shows Threads", () => {
    twoQuestions();
    useStore.setState({ sidebarOpen: true });
    const { rerender } = render(<ThreadsCountButton place="view-row" />);
    expect(screen.getByTestId("attention-list-button")).toHaveTextContent("2");
    act(() => useStore.setState({ sidebarViewMode: "threads" }));
    rerender(<ThreadsCountButton place="view-row" />);
    expect(screen.queryByTestId("attention-list-button")).not.toBeInTheDocument();
  });
});

describe("AttentionShortcuts", () => {
  it("opens the card from a reminder link at startup, and on the running app's event", () => {
    twoQuestions();
    window.location.hash = ATTENTION_LIST_HASH;
    renderTopBarCount();
    expect(screen.getByTestId("threads-dropdown")).toBeInTheDocument();
    expect(window.location.hash).toBe("#/");

    fireEvent.keyDown(document, { key: "Escape" });
    act(() => {
      window.dispatchEvent(new Event(ATTENTION_OPEN_EVENT));
    });
    expect(screen.getByTestId("threads-dropdown")).toBeInTheDocument();
  });

  it("walks the attention order from the keyboard shortcut without opening the card", () => {
    resetAttentionCursorsForTest();
    twoQuestions();
    renderTopBarCount();
    act(() => {
      window.dispatchEvent(new Event(ATTENTION_NEXT_EVENT));
    });
    expect(window.location.hash).toContain("m-n-2");
    expect(screen.queryByTestId("threads-dropdown")).not.toBeInTheDocument();
  });
});
