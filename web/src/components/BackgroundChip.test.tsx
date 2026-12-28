// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, fireEvent } from "@testing-library/react";
import "@testing-library/jest-dom";
import type { SdkSessionInfo, SessionTimer } from "../types.js";
import type { SessionWait } from "../../shared/session-waits.js";
import { SecondaryFeedContext } from "./secondary-feed.js";
import { fingerTap } from "../test-fixtures/finger-tap.js";

// Mock the cancel API so tests don't make real HTTP calls.
vi.mock("../api.js", () => ({
  api: {
    cancelTimer: vi.fn(() => Promise.resolve()),
  },
}));

const { BackgroundChip, BackgroundPopover } = await import("./BackgroundChip.js");
const { api } = await import("../api.js");
const { useStore } = await import("../store.js");

interface StoreSetup {
  sessionTimers?: Map<string, SessionTimer[]>;
  sdkSessions?: Array<{ sessionId: string; isOrchestrator?: boolean; waits?: SessionWait[] }>;
}

function resetStore({ sessionTimers = new Map(), sdkSessions = [] }: StoreSetup = {}) {
  useStore.getState().reset();
  useStore.setState({ sessionTimers, sdkSessions: sdkSessions as SdkSessionInfo[] });
}

beforeEach(() => {
  resetStore();
  localStorage.clear();
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

// ─── Helpers ─────────────────────────────────────────────────────────────────

function makeTimer(overrides: Partial<SessionTimer> = {}): SessionTimer {
  return {
    id: "t1",
    sessionId: "s1",
    title: "Check the build status",
    description: "Inspect the latest failing shard if the build is red.",
    type: "delay",
    originalSpec: "30m",
    nextFireAt: Date.now() + 1_800_000, // 30m from now
    createdAt: Date.now() - 600_000,
    fireCount: 0,
    ...overrides,
  };
}

// ─── BackgroundChip ──────────────────────────────────────────────────────────

describe("BackgroundChip", () => {
  it("renders nothing when nothing goes on", () => {
    const { container } = render(<BackgroundChip sessionId="s1" />);
    expect(container.innerHTML).toBe("");
  });

  it("is an icon and a count, with what it counts on hover", () => {
    // It sits over the conversation's first line, so its words stay in the list (Jiayi, Dec 24).
    resetStore({
      sessionTimers: new Map([["s1", [makeTimer({ id: "t1" }), makeTimer({ id: "t2" })]]]),
      sdkSessions: [{ sessionId: "s1", waits: [{ kind: "job", description: "Build", startedAt: 0 }] }],
    });
    render(<BackgroundChip sessionId="s1" />);
    const chip = screen.getByTestId("background-chip");
    expect(chip).toHaveTextContent(/^3$/);
    expect(chip).toHaveAttribute("title", "In the background: 1 wait, 2 timers");
    expect(chip).toHaveAttribute("data-wait-kind", "job");
  });

  it("shows a leader's thread only its own timers, and Main those of no thread", () => {
    // A council or timer of one thread used to show in every thread of its leader.
    const setup = (isOrchestrator: boolean) =>
      resetStore({
        sessionTimers: new Map([
          [
            "s1",
            [
              makeTimer({ id: "t1", title: "Quest timer", threadKey: "q-7" }),
              makeTimer({ id: "t2", title: "Unassociated timer" }),
              makeTimer({ id: "t3", title: "Main timer", threadKey: "main" }),
            ],
          ],
        ]),
        sdkSessions: [
          { sessionId: "s1", isOrchestrator, waits: [{ kind: "queue", resource: "dev-server", position: 1 }] },
        ],
      });
    const listed = (threadKey: string) => {
      const view = render(<BackgroundPopover sessionId="s1" threadKey={threadKey} onClose={() => {}} />);
      const rows = screen.queryAllByTestId("waiting-row").map((row) => row.querySelector("p")!.textContent);
      view.unmount();
      return rows.sort();
    };
    setup(true);
    expect(listed("q-7")).toEqual(["Quest timer"]);
    expect(listed("main")).toEqual(["Main timer", "Unassociated timer", "dev-server"]);
    const { container } = render(<BackgroundChip sessionId="s1" threadKey="q-8" />);
    expect(container.innerHTML).toBe("");
    act(() => setup(false));
    expect(listed("main")).toHaveLength(4);
  });

  it("never counts an AI council, which has its own card", () => {
    const council: SessionWait = {
      kind: "job",
      description: 'AI council "Next"',
      startedAt: 0,
      councilId: "ac-1",
      threadKey: "q-7",
    };
    resetStore({ sdkSessions: [{ sessionId: "s1", waits: [council] }] });
    const { container } = render(<BackgroundChip sessionId="s1" />);
    expect(container.innerHTML).toBe("");
    act(() =>
      resetStore({
        sdkSessions: [{ sessionId: "s1", waits: [council, { kind: "job", description: "Build", startedAt: 0 }] }],
      }),
    );
    expect(screen.getByTestId("background-chip")).toHaveTextContent(/^1$/);
  });

  it("leaves the session's waits out of a conversation in the side column", () => {
    // They show once, in the main view.
    resetStore({ sessionTimers: new Map([["s1", [makeTimer()]]]) });
    const { container } = render(
      <SecondaryFeedContext.Provider value="side-feed">
        <BackgroundChip sessionId="s1" />
      </SecondaryFeedContext.Provider>,
    );
    expect(container.innerHTML).toBe("");
  });

  it("says how a check last went, with its command and output on request", () => {
    // The user reads what is waited for in plain words; the shell command and its output only
    // matter when the check looks wrong, so they open with Show check.
    resetStore({
      sessionTimers: new Map([
        [
          "s1",
          [
            makeTimer({
              type: "recurring",
              originalSpec: "5m",
              check: {
                command: "cat w1.status; grep -q passed w1.status",
                host: "cobalt",
                checksSinceWake: 7,
                lastResult: { at: Date.now() - 120_000, exitCode: 1, output: "old line\nbaking 227/337\n" },
              },
              reminder: { afterMs: 3_000_000, at: Date.now() + 1_500_000 },
            }),
          ],
        ],
      ]),
    });
    render(<BackgroundChip sessionId="s1" />);
    fireEvent.click(screen.getByRole("button"));
    const wait = screen.getByTestId("timer-wait");
    expect(wait).toHaveTextContent(
      "Takode checks this on cobalt every 5m without waking the session. Not yet, checked 2m ago.",
    );
    // A bare countdown read as the session being woken every 5 minutes.
    expect(screen.getByTestId("waiting-row")).toHaveTextContent(/next check in \d+:\d\d/);
    expect(wait).toHaveTextContent("Reminds the session in 25m if nothing has happened");
    expect(wait).not.toHaveTextContent("grep");

    fireEvent.click(screen.getByRole("button", { name: "Show check" }));
    expect(wait).toHaveTextContent("cat w1.status; grep -q passed w1.status");
    expect(wait).toHaveTextContent("baking 227/337");
  });

  it("lists an event wait first, with the event step by step", () => {
    // It comes before a plain timer due soon: it says what the session is really waiting for.
    resetStore({
      sessionTimers: new Map([
        [
          "s1",
          [
            makeTimer({ id: "t1", nextFireAt: Date.now() + 60_000 }),
            makeTimer({
              id: "t2",
              title: "Check batches live",
              type: "event",
              originalSpec: "live:q-3704",
              nextFireAt: null,
              waitsFor: [
                {
                  event: "live",
                  target: "q-3704",
                  steps: [
                    { text: "q-3704 landed", done: true },
                    { text: "your next Restart Server", done: false },
                  ],
                },
              ],
            }),
          ],
        ],
      ]),
    });
    render(<BackgroundChip sessionId="s1" />);
    fireEvent.click(screen.getByRole("button"));
    expect(screen.getAllByTestId("waiting-row")[0]).toHaveTextContent("Check batches live");
    const wait = screen.getByTestId("timer-wait");
    expect(wait).toHaveTextContent("q-3704 landed");
    expect(wait).toHaveTextContent("Waiting for your next Restart Server");
    expect(screen.getByText(/^since /)).toBeInTheDocument();
  });

  it("closes the timer list when the chip is tapped again", () => {
    // The list closes on presses outside it and a tap sends the press before
    // the click, so the chip must count as inside: its tap closes the list
    // instead of closing and reopening it.
    resetStore({ sessionTimers: new Map([["s1", [makeTimer()]]]) });
    vi.useFakeTimers();
    try {
      render(<BackgroundChip sessionId="s1" />);
      const chip = screen.getByTestId("background-chip");

      fingerTap(chip);
      // Lets the list attach its deferred outside-press listener.
      act(() => vi.advanceTimersByTime(1));
      expect(screen.getByRole("dialog", { name: "In the background" })).toBeInTheDocument();

      fingerTap(chip);
      expect(screen.queryByRole("dialog", { name: "In the background" })).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});

// ─── BackgroundPopover ──────────────────────────────────────────────────────────

describe("BackgroundPopover", () => {
  it("renders timer title with only the first description line by default", () => {
    // Verifies the anchored timer view separates title from description and collapses
    // the description to its first line for scan-friendly reading.
    const description = "First line summary\nSecond line detail\nThird line detail";
    resetStore({
      sessionTimers: new Map([["s1", [makeTimer({ title: "Check the build status", description })]]]),
    });
    const onClose = vi.fn();
    render(<BackgroundPopover sessionId="s1" onClose={onClose} />);
    expect(screen.getByText("Check the build status")).toBeInTheDocument();
    expect(screen.getByText("First line summary")).toBeInTheDocument();
    expect(screen.queryByText("Second line detail")).toBeNull();
    expect(screen.getByRole("button", { name: "Expand timer t1 description" })).toBeInTheDocument();
  });

  it("expands the timer description on demand", () => {
    // Verifies additional detail stays hidden until the user explicitly expands it.
    const description = "First line summary\nSecond line detail";
    resetStore({
      sessionTimers: new Map([["s1", [makeTimer({ description })]]]),
    });
    render(<BackgroundPopover sessionId="s1" onClose={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "Expand timer t1 description" }));

    expect(screen.getByText(/Second line detail/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Collapse timer t1 description" })).toBeInTheDocument();
  });

  it("shows type labels for recurring and at timers, but not for delay", () => {
    // Delay timers only show countdown; recurring/at timers show schedule info.
    resetStore({
      sessionTimers: new Map([
        [
          "s1",
          [
            makeTimer({ id: "t1", type: "delay", originalSpec: "30m" }),
            makeTimer({ id: "t2", type: "recurring", originalSpec: "10m" }),
            makeTimer({ id: "t3", type: "at", originalSpec: "3pm" }),
          ],
        ],
      ]),
    });
    render(<BackgroundPopover sessionId="s1" onClose={vi.fn()} />);
    expect(screen.getByText("every 10m")).toBeInTheDocument();
    expect(screen.getByText("at 3pm")).toBeInTheDocument();
    // "delay" type should NOT show "30m" as a schedule label (only as countdown).
    expect(screen.queryByText("30m")).not.toBeInTheDocument();
  });

  it("shows empty state when nothing goes on", () => {
    render(<BackgroundPopover sessionId="s1" onClose={vi.fn()} />);
    expect(screen.getByText("Nothing is going on")).toBeInTheDocument();
  });

  it("closes on Escape key", () => {
    resetStore({
      sessionTimers: new Map([["s1", [makeTimer()]]]),
    });
    const onClose = vi.fn();
    render(<BackgroundPopover sessionId="s1" onClose={onClose} />);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes on outside click", async () => {
    resetStore({
      sessionTimers: new Map([["s1", [makeTimer()]]]),
    });
    const onClose = vi.fn();
    render(<BackgroundPopover sessionId="s1" onClose={onClose} />);
    fireEvent.pointerDown(document.body);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("does not close when clicking inside the anchored timer view", () => {
    resetStore({
      sessionTimers: new Map([["s1", [makeTimer()]]]),
    });
    const onClose = vi.fn();
    render(<BackgroundPopover sessionId="s1" onClose={onClose} />);
    // Tapping the timer title inside the popover should not trigger close.
    fingerTap(screen.getByText("Check the build status"));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("calls cancelTimer API when cancel button is clicked", () => {
    resetStore({
      sessionTimers: new Map([["s1", [makeTimer({ id: "t1" })]]]),
    });
    render(<BackgroundPopover sessionId="s1" onClose={vi.fn()} />);
    const cancelBtn = screen.getByTitle("Cancel timer");
    fireEvent.click(cancelBtn);
    expect(api.cancelTimer).toHaveBeenCalledWith("s1", "t1");
  });

  it("shows timer count in header", () => {
    resetStore({
      sessionTimers: new Map([["s1", [makeTimer({ id: "t1" }), makeTimer({ id: "t2" })]]]),
    });
    render(<BackgroundPopover sessionId="s1" onClose={vi.fn()} />);
    expect(screen.getByText("(2)")).toBeInTheDocument();
  });
});

// ─── Server-reported waits ───────────────────────────────────────────────────

describe("BackgroundChip with server-reported waits", () => {
  it("lists every wait, server-reported ones first, then the timers with their cancel controls", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-15T09:00:00Z"));
    resetStore({
      sessionTimers: new Map([["s1", [makeTimer({ id: "t1" })]]]),
      sdkSessions: [
        {
          sessionId: "s1",
          waits: [
            { kind: "answer", questId: "q-7" },
            { kind: "job", description: "classify all 1,600 tasks", startedAt: Date.now() - 90_000 },
            { kind: "landing" },
            { kind: "queue", resource: "agent-browser", position: 3 },
          ],
        },
      ],
    });
    render(<BackgroundChip sessionId="s1" />);
    fireEvent.click(screen.getByTestId("background-chip"));
    const dialog = screen.getByRole("dialog", { name: "In the background" });
    expect(screen.getByText("(5)")).toBeInTheDocument();
    expect(
      Array.from(dialog.querySelectorAll('[data-testid="waiting-row"]')).map((row) =>
        row.getAttribute("data-wait-kind"),
      ),
    ).toEqual(["answer", "job", "landing", "queue", "timer"]);
    expect(screen.getByText("Your answer on q-7")).toBeInTheDocument();
    expect(screen.getByText("classify all 1,600 tasks")).toBeInTheDocument();
    expect(screen.getByText("Background job · running 1m")).toBeInTheDocument();
    expect(screen.getByText("#3 in line")).toBeInTheDocument();
    expect(screen.getByTitle("Cancel timer")).toBeInTheDocument();

    // The run time keeps counting while the list is open.
    act(() => vi.advanceTimersByTime(60 * 60_000));
    expect(screen.getByText("Background job · running 1h 1m")).toBeInTheDocument();
  });

  it("shows nothing for another session's waits", () => {
    resetStore({
      sdkSessions: [{ sessionId: "other", waits: [{ kind: "job", description: "Build", startedAt: 0 }] }],
    });
    const { container } = render(<BackgroundChip sessionId="s1" />);
    expect(container.innerHTML).toBe("");
  });
});
