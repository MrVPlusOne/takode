// @vitest-environment jsdom
import type { CSSProperties } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import type { SessionState } from "../types.js";
import { useStore } from "../store.js";
import type { CodexTerminalEntry } from "./MessageFeedLiveActivity.js";
import { MessageFeedTopControls, ONE_ROW_TOP_ROOM_PX } from "./MessageFeedTopControls.js";

const terminal: CodexTerminalEntry = {
  toolUseId: "terminal-1",
  input: { command: "bun test" },
  timestamp: 10,
  preview: "bun test",
  result: null,
  progress: { elapsedSeconds: 2 },
};

/** One live terminal, as the feed passes it. */
function liveTerminal(onSelectTerminal = vi.fn()) {
  return {
    terminals: [terminal],
    subagents: [],
    onSelectTerminal,
    onSelectSubagent: vi.fn(),
    onDismissSubagent: vi.fn(),
  };
}

function installSession(withChild: boolean) {
  useStore.setState({
    sessions: new Map([
      [
        "session-1",
        {
          session_id: "session-1",
          backend_type: "codex",
          ...(withChild
            ? {
                codex_native_subagents: {
                  revision: 1,
                  coverage: "partial",
                  session: {
                    total: 1,
                    statusCounts: {
                      starting: 0,
                      working: 1,
                      waiting: 0,
                      done: 0,
                      failed: 0,
                      interrupted: 0,
                      unknown: 0,
                    },
                    activeCount: 1,
                    unresolvedCount: 0,
                  },
                  turns: {},
                  children: [
                    {
                      childId: "child-1",
                      rootTurnId: "turn-1",
                      agentPath: "/root/probe",
                      displayName: "probe",
                      depth: 1,
                      spawnOrder: 1,
                      status: "working",
                      statusObservedAt: 10,
                      transcriptAvailability: "available",
                    },
                  ],
                },
              }
            : {}),
        } as SessionState,
      ],
    ]),
    codexSubagentInspector: null,
  });
}

const originalInnerWidth = window.innerWidth;

function setViewportWidth(width: number) {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
}

function installNeedsInput() {
  useStore.setState({
    sessionNotifications: new Map([
      [
        "session-1",
        [{ id: "n-1", category: "needs-input", summary: "Pick one", timestamp: 1, messageId: "m-1", done: false }],
      ],
    ]),
  });
}

/** The frame hides itself when it holds nothing (`empty:hidden`), so nothing covers the feed. */
function expectNoFrame() {
  const frame = screen.getByTestId("feed-background-chips");
  expect(frame).toBeEmptyDOMElement();
  expect(frame).toHaveClass("empty:hidden");
}

describe("MessageFeedTopControls", () => {
  beforeEach(() => {
    // Phone width by default: the attention chip joins this row only on desktop.
    setViewportWidth(430);
  });

  afterEach(() => {
    setViewportWidth(originalInnerWidth);
    useStore.setState({ sessions: new Map(), codexSubagentInspector: null, sessionNotifications: new Map() });
  });

  it("never shows the session's Next chip, which sits at the feed's lower right on every screen", () => {
    // Desktop used to show it here (and a leader's chat after its tabs); Jiayi moved it to the
    // feed's lower right on desktop too, as on phones (FeedStatusPill).
    installSession(true);
    installNeedsInput();
    const props = {
      sessionId: "session-1",
      live: liveTerminal(),
    };
    const view = render(<MessageFeedTopControls {...props} />);
    expect(screen.queryByTestId("session-attention-chip")).toBeNull();
    setViewportWidth(1280);
    view.rerender(<MessageFeedTopControls {...props} />);
    expect(screen.queryByTestId("session-attention-chip")).toBeNull();
    expect(screen.getByTestId("feed-codex-subagents")).toBeInTheDocument();
  });

  it("holds the background chip and the Codex sub-agents in one frame at the top", () => {
    installSession(true);
    const onSelect = vi.fn();

    render(
      <div className="relative h-64 w-[430px]">
        <MessageFeedTopControls sessionId="session-1" live={liveTerminal(onSelect)} />
      </div>,
    );

    const chips = screen.getByTestId("feed-background-chips");
    expect(screen.getByTestId("message-feed-top-overlay")).toHaveClass("absolute", "inset-x-2", "pointer-events-none");
    expect(chips).toHaveClass("pointer-events-auto");

    fireEvent.click(within(chips).getByTestId("background-chip"));
    fireEvent.click(screen.getByTestId("codex-live-terminal-chip"));
    expect(onSelect).toHaveBeenCalledWith("terminal-1");
    fireEvent.click(within(chips).getByTestId("feed-codex-subagents"));
    expect(useStore.getState().codexSubagentInspector).toEqual({ sessionId: "session-1" });
  });

  it("leaves the Codex sub-agents out when no genuine child data exists", () => {
    installSession(false);
    render(<MessageFeedTopControls sessionId="session-1" live={liveTerminal()} />);

    expect(screen.getByTestId("background-chip")).toBeInTheDocument();
    expect(screen.queryByTestId("feed-codex-subagents")).toBeNull();
  });

  it("leaves the Codex sub-agents out of a search preview while keeping live activity", () => {
    installSession(true);
    const view = render(<MessageFeedTopControls sessionId="session-1" showCodexSubagents={false} />);
    expectNoFrame();

    view.rerender(<MessageFeedTopControls sessionId="session-1" live={liveTerminal()} showCodexSubagents={false} />);
    expect(screen.getByTestId("background-chip")).toBeInTheDocument();
    expect(screen.queryByTestId("feed-codex-subagents")).toBeNull();
  });

  it("shows no frame when nothing goes on", () => {
    installSession(false);
    const view = render(<MessageFeedTopControls sessionId="session-1" />);

    expectNoFrame();
  });

  it("floats a quest thread's chips at the top right and asks the feed for room above its content", () => {
    // Jiayi (Nov 1): the chips at the top left covered the conversation's first line. They now sit
    // at the right, where they cover less, and the feed leaves their height (plus a gap) above its
    // earliest content, so scrolled to the top nothing is under them.
    installSession(false);
    // A chip row taller than one row (two lines of chips), so the measured height wins.
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(60);
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockReturnValue(4);
    const onTopRoomChange = vi.fn();
    const props = {
      sessionId: "session-1",
      onTopRoomChange,
    };
    const view = render(<MessageFeedTopControls {...props} questChips={<span data-testid="chips">Work</span>} />);
    expect(within(screen.getByTestId("feed-background-chips")).getByTestId("chips")).toBeInTheDocument();
    expect(screen.getByTestId("message-feed-top-controls")).toHaveClass("justify-end");
    expect(onTopRoomChange).toHaveBeenLastCalledWith(4 + 60 + 8);
    // Without chips the feed still keeps one row of room (Jiayi, Nov 14: one extra line of
    // overscroll), so chips appearing during a turn never move a short conversation down.
    view.unmount();
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(0);
    render(<MessageFeedTopControls {...props} />);
    expect(onTopRoomChange).toHaveBeenLastCalledWith(ONE_ROW_TOP_ROOM_PX);
    vi.restoreAllMocks();
  });

  it("keeps one row of room under chips no taller than a row, such as the live terminal chips", () => {
    // Only a quest thread's chips used to get room: the Codex subagent control and the live chips
    // of a running turn covered the feed's first line at its top.
    installSession(false);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(30);
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockReturnValue(4);
    const onTopRoomChange = vi.fn();
    render(<MessageFeedTopControls sessionId="session-1" live={liveTerminal()} onTopRoomChange={onTopRoomChange} />);
    expect(onTopRoomChange).toHaveBeenLastCalledWith(ONE_ROW_TOP_ROOM_PX);
    vi.restoreAllMocks();
  });

  it("asks for no room below a pinned strip, where the controls start under the strip", () => {
    installSession(false);
    const onTopRoomChange = vi.fn();
    render(
      <MessageFeedTopControls
        sessionId="session-1"
        onTopRoomChange={onTopRoomChange}
        questChips={<span>Work</span>}
        belowPinnedStrip
      />,
    );
    expect(onTopRoomChange).toHaveBeenLastCalledWith(0);
  });

  it("leaves a pinned report bar out of the room it asks for", () => {
    // While a report's collapse bar is pinned the controls move below it (`--feed-pinned-bar`).
    // That is room while reading the report, not at the feed's top: counting it would change the
    // feed's top padding, and with it where the bar pins (Jiayi, Nov 1: a gap above the bar).
    installSession(false);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(30);
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockReturnValue(4 + 26);
    // The bar's height reaches the overlay as an inherited custom property, which jsdom doesn't
    // compute: the browser's value is stubbed.
    const computed = window.getComputedStyle;
    vi.spyOn(window, "getComputedStyle").mockImplementation((element) => {
      const style = computed(element);
      return { ...style, getPropertyValue: (name: string) => (name === "--feed-pinned-bar" ? "26px" : "") } as never;
    });
    const onTopRoomChange = vi.fn();
    render(
      <div style={{ "--feed-pinned-bar": "26px" } as CSSProperties}>
        <MessageFeedTopControls
          sessionId="session-1"
          onTopRoomChange={onTopRoomChange}
          questChips={<span>Work</span>}
        />
      </div>,
    );
    expect(onTopRoomChange).toHaveBeenLastCalledWith(Math.max(ONE_ROW_TOP_ROOM_PX, 4 + 30 + 8));
    vi.restoreAllMocks();
  });

  describe("day pill placement", () => {
    const pill = <span data-testid="day-pill">Sun, Oct 25 · 2 days ago</span>;
    const baseProps = {
      sessionId: "session-1",
    };

    it("puts the pill on its own line under a quest's chips, which can reach the middle", () => {
      installSession(false);
      render(<MessageFeedTopControls {...baseProps} questChips={<span>Work</span>} dayPill={pill} />);
      const row = screen.getByTestId("message-feed-top-controls");
      const pillSlot = screen.getByTestId("day-pill").parentElement!;
      expect(pillSlot.className).not.toContain("absolute");
      expect(row.nextElementSibling).toBe(pillSlot);
    });

    it("starts below a topic conversation's pinned quest strip", () => {
      // The strip covered the Next chip; the controls start below it (its height is the overlay's
      // --feed-pinned-top). Elsewhere they keep their usual offset, below a pinned report bar only.
      installSession(false);
      const { rerender } = render(<MessageFeedTopControls {...baseProps} dayPill={pill} />);
      expect(screen.getByTestId("message-feed-top-overlay").className).toContain(
        "top-[calc(var(--feed-pinned-bar,0px)+0.25rem)]",
      );
      rerender(<MessageFeedTopControls {...baseProps} dayPill={pill} belowPinnedStrip />);
      const overlay = screen.getByTestId("message-feed-top-overlay");
      expect(overlay.className).toContain("top-[calc(var(--feed-pinned-top)+var(--feed-pinned-bar,0px)+1.5rem)]");
    });

    it("sits level with the background chips, which leave the middle free", () => {
      installSession(true);
      render(<MessageFeedTopControls {...baseProps} live={liveTerminal()} dayPill={pill} />);
      expect(screen.getByTestId("day-pill").parentElement).toHaveClass("absolute", "top-0");
    });
  });
});
