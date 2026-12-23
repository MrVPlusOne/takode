// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import { fingerTap } from "../test-fixtures/finger-tap.js";

const mockMarkNotificationDone = vi.fn(async (_sessionId: string, _notifId: string, _done = true) => ({ ok: true }));
// Like the server, answers with the changed notification.
const mockSetNotificationMuted = vi.fn(async (sessionId: string, notifId: string, muted: boolean) => ({
  ok: true,
  muted,
  changed: true,
  notification: { ...mockNotifications.get(sessionId)?.find((entry) => entry.id === notifId), id: notifId, muted },
}));
const mockSnoozeNotification = vi.fn(async (sessionId: string, notifId: string, durationMs: number) => ({
  ok: true,
  notification: {
    ...mockNotifications.get(sessionId)?.find((entry) => entry.id === notifId),
    id: notifId,
    muted: true,
    snoozedUntil: Date.now() + durationMs,
  },
}));
const mockRequestScrollToMessage = vi.fn();
const mockMarkSessionRead = vi.fn(async (_sessionId: string, _options?: any) => ({ ok: true }));
const mockSetExpandAllInTurn = vi.fn();
const mockNotifications = new Map<string, Array<any>>();
const mockSetSessionNotifications = vi.fn((sessionId: string, notifications: Array<any>) => {
  mockNotifications.set(sessionId, notifications);
});

const mockStoreState: Record<string, any> = {
  sessionNotifications: mockNotifications,
  messages: new Map(),
  threadWindowMessages: new Map(),
  quests: [],
  sessionBoards: new Map(),
  sessionCompletedBoards: new Map(),
  sessionNames: new Map(),
  sdkSessions: [],
  zoomLevel: 1,
  requestScrollToMessage: mockRequestScrollToMessage,
  setExpandAllInTurn: mockSetExpandAllInTurn,
  setSessionNotifications: mockSetSessionNotifications,
};

vi.mock("../store.js", () => {
  const useStore: any = (selector: (state: any) => unknown) => selector(mockStoreState);
  useStore.getState = () => mockStoreState;
  useStore.setState = (updater: any) => {
    const patch = typeof updater === "function" ? updater(mockStoreState) : updater;
    if (patch && patch !== mockStoreState) Object.assign(mockStoreState, patch);
  };
  return { useStore };
});

vi.mock("../api.js", () => ({
  api: {
    markNotificationDone: (sessionId: string, notifId: string, done = true) =>
      mockMarkNotificationDone(sessionId, notifId, done),
    setNotificationMuted: (sessionId: string, notifId: string, muted: boolean) =>
      mockSetNotificationMuted(sessionId, notifId, muted),
    snoozeNotification: (sessionId: string, notifId: string, durationMs: number) =>
      mockSnoozeNotification(sessionId, notifId, durationMs),
    markSessionRead: (sessionId: string, options?: any) => mockMarkSessionRead(sessionId, options),
  },
}));

// The list itself is tested where it lives (ThreadsList); the chip decides when it opens and where.
vi.mock("./sidebar-threads/LeaderThreadsList.js", () => ({
  LeaderThreadsList: ({ leaderId, onOpened }: { leaderId: string; onOpened: () => void }) => (
    <button data-testid="leader-list-row" onClick={onOpened}>
      {leaderId}
    </button>
  ),
}));

import { ATTENTION_NEXT_IN_SESSION_EVENT, NotificationChip } from "./NotificationChip.js";
import { resetAttentionCursorsForTest } from "../hooks/useAttentionNavigator.js";
import { resetLeaderThreadsForTest } from "../utils/leader-threads.js";

/** The leader's Threads list the chip opens. */
const LIST_NAME = "This leader's threads";

/** The chip's button: a next step while items are listed, otherwise the inbox toggle. */
function chipButton() {
  return within(screen.getByTestId("session-attention-chip")).getByRole("button");
}

/** Open the list the way a right-click or long-press does; a tap steps to the next item. */
function openList() {
  fireEvent.contextMenu(chipButton());
}

function setNotifications(sessionId: string, notifications: Array<any>) {
  mockNotifications.set(sessionId, notifications);
}

const LEADER = { sessionId: "s1", name: "Leader", state: "connected", cwd: "/", createdAt: 1, isOrchestrator: true };
const ask = (id: string, threadKey: string, timestamp: number) => ({
  id,
  category: "needs-input",
  summary: id,
  timestamp,
  messageId: `m-${id}`,
  threadKey,
  done: false,
});

describe("NotificationChip", () => {
  beforeEach(() => {
    mockNotifications.clear();
    mockStoreState.sessionNotifications = mockNotifications;
    mockStoreState.messages = new Map();
    mockStoreState.threadWindowMessages = new Map();
    mockStoreState.quests = [];
    mockStoreState.sessionNames = new Map();
    mockStoreState.sdkSessions = [];
    mockStoreState.sessionAttention = undefined;
    resetAttentionCursorsForTest();
    mockMarkSessionRead.mockClear();
    mockMarkNotificationDone.mockClear();
    mockSetNotificationMuted.mockClear();
    mockRequestScrollToMessage.mockClear();
    mockSetExpandAllInTurn.mockClear();
    mockSetSessionNotifications.mockClear();
    resetLeaderThreadsForTest();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders nothing when there are no active notifications", () => {
    // The floating bell should stay hidden when the inbox has only completed
    // notifications or no notifications at all.
    setNotifications("s1", [{ id: "done-1", category: "review", summary: "done", timestamp: Date.now(), done: true }]);
    const { container } = render(<NotificationChip sessionId="s1" />);
    expect(container).toBeEmptyDOMElement();
  });

  it("renders nothing for waiting-only status markers", () => {
    // Waiting markers are transient status, not unresolved notifications that
    // should create chip counts or resolver work.
    setNotifications("s1", [
      { id: "waiting-1", category: "waiting", summary: "Waiting on reviewer", timestamp: Date.now(), done: false },
    ]);

    const { container } = render(<NotificationChip sessionId="s1" />);

    expect(container).toBeEmptyDOMElement();
  });

  it("renders no lower-right chip for review-only notifications", () => {
    // Blue review state is owned by thread tabs, so a review-only inbox should
    // not create a lower-right count or panel entry.
    setNotifications("s1", [
      { id: "review-1", category: "review", summary: "Needs review", timestamp: Date.now(), done: false },
      { id: "review-2", category: "review", summary: "Also review", timestamp: Date.now(), done: true },
    ]);
    const { container } = render(<NotificationChip sessionId="s1" />);

    expect(container).toBeEmptyDOMElement();
  });

  it("prioritizes needs-input on the chip surface when needs-input and review are both active", () => {
    // Mixed inboxes should show only unresolved needs-input count. The review
    // nudge remains visible on thread tabs instead of the lower-right chip.
    setNotifications("s1", [
      { id: "review-1", category: "review", summary: "Needs review", timestamp: Date.now(), done: false },
      { id: "input-1", category: "needs-input", summary: "Need answer", timestamp: Date.now(), done: false },
      { id: "input-2", category: "needs-input", summary: "Need second answer", timestamp: Date.now(), done: false },
    ]);
    render(<NotificationChip sessionId="s1" />);

    // The chip now names the next item to open; reviews are not attention items here.
    const chip = chipButton();
    const needsInputBell = chip.querySelector("svg");
    expect(chip).toHaveTextContent("1/2·Next");
    expect(chip).not.toHaveTextContent("review");
    expect(needsInputBell?.className.baseVal ?? needsInputBell?.getAttribute("class")).toContain("text-cc-attention");
    expect(within(chip).queryByTestId("notification-chip-review")).not.toBeInTheDocument();
  });

  it("opens inside the chat feed, above the chip and never wider or taller than the feed", () => {
    // Jiayi's preference: the list belongs to the chat, so it opens over the feed, right-aligned
    // with the chip, and stops at the feed's left edge instead of covering the side column.
    mockStoreState.sdkSessions = [LEADER];
    setNotifications("s1", [ask("one", "q-1", 100)]);
    vi.stubGlobal("innerWidth", 1400);
    vi.stubGlobal("innerHeight", 900);
    let feedLeft = 300;
    const rect = (left: number, top: number, right: number, bottom: number) =>
      ({ left, top, right, bottom, x: left, y: top, width: right - left, height: bottom - top }) as DOMRect;
    const boxes = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.dataset.testid === "feed-box") return rect(feedLeft, 50, 1000, 850);
      if (this.dataset.testid === "session-attention-chip") return rect(900, 800, 990, 830);
      return rect(0, 0, 0, 0);
    });
    try {
      const feed = (
        <div data-testid="feed-box">
          <div data-feed-floating-stack="right">
            <NotificationChip sessionId="s1" />
          </div>
        </div>
      );
      const view = render(feed);
      openList();
      let style = screen.getByRole("dialog", { name: LIST_NAME }).style;
      expect([style.right, style.bottom, style.width, style.maxHeight]).toEqual(["410px", "108px", "448px", "576px"]);

      // A narrow feed (a wide side column beside it) gets a narrower list.
      fireEvent.keyDown(document, { key: "Escape" });
      feedLeft = 700;
      view.rerender(feed);
      openList();
      style = screen.getByRole("dialog", { name: LIST_NAME }).style;
      expect(style.width).toBe("282px");
    } finally {
      boxes.mockRestore();
    }
  });

  describe("session attention navigator", () => {
    it("steps through the session's prompts newest first on each tap and wraps around", () => {
      // A tap is a next step, not a list toggle: each one opens the next item
      // and the label names the one after it. No banner says where it went
      // (the user found it distracting): the opened item shows that.
      setNotifications("s1", [
        { id: "old", category: "needs-input", summary: "Older ask", timestamp: 100, messageId: "m-old", done: false },
        { id: "new", category: "needs-input", summary: "Newer ask", timestamp: 200, messageId: "m-new", done: false },
      ]);
      render(<NotificationChip sessionId="s1" />);

      expect(chipButton()).toHaveTextContent("1/2·Next");
      fireEvent.click(chipButton());
      expect(mockRequestScrollToMessage).toHaveBeenLastCalledWith("s1", "m-new");
      expect(screen.queryByRole("status")).not.toBeInTheDocument();
      expect(chipButton()).toHaveTextContent("2/2·Next");
      fireEvent.click(chipButton());
      expect(mockRequestScrollToMessage).toHaveBeenLastCalledWith("s1", "m-old");
      fireEvent.click(chipButton());
      expect(mockRequestScrollToMessage).toHaveBeenLastCalledWith("s1", "m-new");
      expect(screen.queryByRole("dialog", { name: LIST_NAME })).not.toBeInTheDocument();
    });

    it("steps on the Next Item in This Session shortcut for its own session only", () => {
      // The shortcut takes the same step as a tap on the chip of the session on
      // screen, and shares its position; other sessions' chips ignore it.
      setNotifications("s1", [
        { id: "old", category: "needs-input", summary: "Older ask", timestamp: 100, messageId: "m-old", done: false },
        { id: "new", category: "needs-input", summary: "Newer ask", timestamp: 200, messageId: "m-new", done: false },
      ]);
      render(<NotificationChip sessionId="s1" />);
      const shortcut = (sessionId: string) =>
        act(() => {
          window.dispatchEvent(new CustomEvent(ATTENTION_NEXT_IN_SESSION_EVENT, { detail: { sessionId } }));
        });

      shortcut("s2");
      expect(mockRequestScrollToMessage).not.toHaveBeenCalled();

      shortcut("s1");
      expect(mockRequestScrollToMessage).toHaveBeenLastCalledWith("s1", "m-new");
      expect(chipButton()).toHaveTextContent("2/2·Next");
      fireEvent.click(chipButton());
      expect(mockRequestScrollToMessage).toHaveBeenLastCalledWith("s1", "m-old");
      shortcut("s1");
      expect(mockRequestScrollToMessage).toHaveBeenLastCalledWith("s1", "m-new");
    });

    it("does nothing on the shortcut when nothing is left to step through", () => {
      // A tap with only a muted prompt goes to it; the shortcut leaves the feed alone instead, so a key
      // pressed in passing never moves it.
      setNotifications("s1", [
        { id: "muted", category: "needs-input", summary: "Muted", timestamp: 1, done: false, muted: true },
      ]);
      render(<NotificationChip sessionId="s1" />);
      act(() => {
        window.dispatchEvent(new CustomEvent(ATTENTION_NEXT_IN_SESSION_EVENT, { detail: { sessionId: "s1" } }));
      });
      expect(mockRequestScrollToMessage).not.toHaveBeenCalled();
      expect(screen.queryByRole("dialog", { name: LIST_NAME })).not.toBeInTheDocument();
    });

    it("keeps its place across remounts, like switching threads", () => {
      // The feed chip remounts when the selected thread changes; the walk must
      // not restart at the top each time.
      setNotifications("s1", [
        { id: "a", category: "needs-input", summary: "First", timestamp: 300, messageId: "m-a", done: false },
        { id: "b", category: "needs-input", summary: "Second", timestamp: 200, messageId: "m-b", done: false },
      ]);
      const view = render(<NotificationChip sessionId="s1" />);
      fireEvent.click(chipButton());
      view.unmount();
      render(<NotificationChip sessionId="s1" />);
      expect(chipButton()).toHaveTextContent("2/2·Next");
    });

    it("shows an unread result on its own and reads the session when opened", () => {
      // A session whose only attention is an unread result still gets the chip;
      // opening a session-level unread item marks the session read, as Next does.
      mockStoreState.sdkSessions = [{ sessionId: "s1", name: "Worker", state: "idle", cwd: "/", createdAt: 1 }];
      mockStoreState.sessionAttention = new Map([["s1", "review"]]);
      render(<NotificationChip sessionId="s1" />);

      expect(chipButton()).toHaveTextContent("1/1·Next");
      fireEvent.click(chipButton());
      expect(mockMarkSessionRead).toHaveBeenCalledWith("s1", { mode: "session-view" });
    });
  });

  describe("in a leader", () => {
    beforeEach(() => {
      mockStoreState.sdkSessions = [LEADER];
    });

    it("counts rows, so two questions in one thread are one place Next steps through", () => {
      // Tab, bell and Next all count rows of the Threads list (Dec 22).
      setNotifications("s1", [ask("a", "q-1", 300), ask("b", "q-2", 200), ask("c", "q-1", 100)]);
      render(<NotificationChip sessionId="s1" />);
      expect(chipButton()).toHaveTextContent("1/2·Next");
      fireEvent.click(chipButton());
      expect(mockRequestScrollToMessage).toHaveBeenLastCalledWith("s1", "m-a");
      expect(chipButton()).toHaveTextContent("1/2·Next");
      fireEvent.click(chipButton());
      expect(mockRequestScrollToMessage).toHaveBeenLastCalledWith("s1", "m-c");
      expect(chipButton()).toHaveTextContent("2/2·Next");
    });

    it("opens its threads on right-click or long-press without stepping, and a tap on a row or the chip closes them", () => {
      vi.useFakeTimers();
      try {
        setNotifications("s1", [ask("a", "q-1", 300)]);
        render(<NotificationChip sessionId="s1" />);
        // The click iOS emulates as the finger lifts after a long-press must not step.
        fireEvent.touchStart(chipButton(), { touches: [{ clientX: 5, clientY: 5 }] });
        act(() => {
          vi.advanceTimersByTime(600);
        });
        fireEvent.touchEnd(chipButton());
        fireEvent.click(chipButton());
        expect(screen.getByRole("dialog", { name: LIST_NAME })).toHaveTextContent("s1");
        expect(mockRequestScrollToMessage).not.toHaveBeenCalled();
        fingerTap(screen.getByTestId("leader-list-row"));
        expect(screen.queryByRole("dialog", { name: LIST_NAME })).not.toBeInTheDocument();

        openList();
        expect(screen.getByRole("dialog", { name: LIST_NAME })).toBeInTheDocument();
        act(() => vi.runAllTimers());
        fingerTap(chipButton());
        expect(screen.queryByRole("dialog", { name: LIST_NAME })).not.toBeInTheDocument();
      } finally {
        vi.useRealTimers();
      }
    });

    it("offers what waits in the other leaders once this one is done, and goes there", () => {
      // The user goes leader by leader (Dec 22), so a done leader hands on instead of ending the pass.
      mockStoreState.sdkSessions = [LEADER, { ...LEADER, sessionId: "s2", name: "Other" }];
      setNotifications("s1", []);
      setNotifications("s2", [ask("x", "q-8", 100), ask("y", "q-9", 90)]);
      render(<NotificationChip sessionId="s1" />);
      expect(chipButton()).toHaveTextContent("2 more in other leaders");
      expect(chipButton().dataset.kind).toBe("needs-input");
      fireEvent.click(chipButton());
      expect(mockRequestScrollToMessage).toHaveBeenLastCalledWith("s2", "m-x");
    });

    it("is gone when nothing is left anywhere, also with something put off", () => {
      setNotifications("s1", [{ ...ask("later", "q-1", 100), later: true }]);
      const { container } = render(<NotificationChip sessionId="s1" />);
      expect(container).toBeEmptyDOMElement();
    });
  });

  it("goes to a session's quiet question when nothing else is left there", () => {
    // A session without threads has no list to find a muted question in.
    setNotifications("s1", [
      { id: "m", category: "needs-input", summary: "Muted", timestamp: 1, messageId: "m-m", done: false, muted: true },
    ]);
    render(<NotificationChip sessionId="s1" />);
    expect(chipButton()).toHaveTextContent("1 later");
    fireEvent.click(chipButton());
    expect(mockRequestScrollToMessage).toHaveBeenLastCalledWith("s1", "m-m");
  });
});
