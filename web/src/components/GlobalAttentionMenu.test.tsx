// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import { buildThreadMonitoringProjection } from "../../server/thread-monitoring-projection.js";
import {
  THREAD_MONITORING_PROJECTION,
  type MonitoredThreadResult,
  type ThreadMonitoringEntry,
} from "../../shared/thread-monitoring.js";

vi.mock("../api.js", () => ({
  api: {
    getSessionNotifications: vi.fn().mockResolvedValue([]),
    getQuestTitles: vi.fn().mockResolvedValue({ quests: [], missingQuestIds: [] }),
  },
}));

import { useStore } from "../store.js";
import { setUiLogSink } from "../utils/ui-log-sink.js";
import { GlobalAttentionMenu } from "./GlobalAttentionMenu.js";
import { syncedProjectionEntryId } from "../../shared/synced-projection.js";
import { LEADER_THREAD_TABS_PROJECTION } from "../../shared/leader-thread-tabs-projection.js";
import type { YourMoveMark } from "../../shared/your-move.js";
import type { AttentionTriage } from "../../shared/attention-triage.js";
import { ATTENTION_OPEN_EVENT } from "../utils/routing.js";

const RESULT: MonitoredThreadResult = {
  id: "5",
  messageId: "m-result",
  timestamp: 50,
  summary: "Comparison ready",
};

function entry(threadKey: string, title: string, pending: MonitoredThreadResult | null): ThreadMonitoringEntry {
  return {
    sessionId: "leader",
    sessionName: "Leader",
    sessionNum: 7,
    threadKey,
    title,
    trackedAt: 10,
    pending,
  };
}

/** Publishes Notify Me state through the real server projection, as the server would. */
function publishTracked(threads: Record<string, MonitoredThreadResult | null>, generation = "attention-menu-test") {
  useStore.getState().applySyncedProjectionSnapshot({
    projection: THREAD_MONITORING_PROJECTION,
    key: "leader",
    generation,
    revision: 1,
    value: buildThreadMonitoringProjection({
      state: {
        leaderOpenThreadTabs: {
          version: 1,
          orderedOpenThreadKeys: Object.keys(threads),
          closedThreadTombstones: [],
          updatedAt: 0,
        },
        threadMonitoring: {
          revision: 1,
          alertVersion: 1,
          threads: Object.fromEntries(
            Object.entries(threads).map(([key, pending]) => [key, { trackedAt: 10, afterHistoryIndex: 0, pending }]),
          ),
        },
      },
    }),
  });
}

beforeEach(() => {
  vi.unstubAllGlobals();
  useStore.setState({
    sdkSessions: [
      {
        sessionId: "leader",
        state: "connected",
        cwd: "/repo",
        createdAt: 1,
        sessionNum: 7,
        name: "Leader",
      },
    ],
    sessionNotifications: new Map(),
    sessionAttention: new Map(),
    syncedProjectionKeys: new Set(),
    syncedProjectionValues: new Map(),
  });
});

describe("GlobalAttentionMenu", () => {
  it("is hidden while nothing is waiting, muted or tracked", () => {
    render(<GlobalAttentionMenu />);
    expect(screen.queryByTestId("attention-list-button")).not.toBeInTheDocument();
  });

  // With only a muted prompt nothing needs the user, so the button is a quiet
  // bell without a count, and the prompt sits in the collapsed muted section.
  it("keeps muted prompts reachable through a quiet bell", () => {
    useStore.setState({
      sessionNotifications: new Map([
        [
          "leader",
          [
            {
              id: "n-1",
              category: "needs-input",
              summary: "Rename later?",
              timestamp: 5,
              messageId: "m1",
              done: false,
              muted: true,
            },
          ],
        ],
      ]),
    });
    render(<GlobalAttentionMenu />);

    const bell = screen.getByRole("button", {
      name: "Muted questions, tracked tasks and reminders",
    });
    expect(bell).toHaveTextContent("");
    fireEvent.click(bell);

    const list = screen.getByRole("dialog", {
      name: "Everything that needs attention",
    });
    expect(within(list).getByText("Nothing needs attention.")).toBeInTheDocument();
    expect(within(list).queryByText("Rename later?")).not.toBeInTheDocument();
    fireEvent.click(within(list).getByRole("button", { name: /Muted questions/ }));
    expect(within(list).getByRole("region", { name: "Muted questions" })).toHaveTextContent("Rename later?");
  });

  it("rings its bell once when a new question arrives, not for one already waiting", () => {
    // Jiayi (Nov 3): a brief cue says something new came in; questions loaded with the page don't.
    const question = (id: string, timestamp: number) => ({
      id,
      category: "needs-input" as const,
      summary: `Question ${id}`,
      timestamp,
      messageId: `m-${id}`,
      done: false,
    });
    useStore.setState({ sessionNotifications: new Map([["leader", [question("old", 5)]]]) });
    render(<GlobalAttentionMenu />);
    const bell = () => screen.getByTestId("attention-list-button").querySelector(".cc-cue-bell")!;
    expect(bell().hasAttribute("data-cue")).toBe(false);
    act(() => {
      useStore.setState({
        sessionNotifications: new Map([["leader", [question("old", 5), question("new", Date.now())]]]),
      });
    });
    expect(bell().hasAttribute("data-cue")).toBe(true);
  });

  // "All tracked" from the removed Notify Me menu: threads with a result stay in the
  // Notify Me group only, and the tracked section lists the rest, across result pages.
  it("lists tracked threads without a result below the queue, without repeating ones that have a result", async () => {
    publishTracked({ "q-42": RESULT, "q-43": null });
    const fetch = vi.fn(async (url: string) => {
      const body = url.includes("filter=pending")
        ? {
            entries: [entry("q-42", "q-42 Compare designs", RESULT)],
            total: 1,
            nextOffset: null,
          }
        : url.includes("offset=0")
          ? {
              entries: [entry("q-42", "q-42 Compare designs", RESULT)],
              total: 2,
              nextOffset: 1,
            }
          : {
              entries: [entry("q-43", "q-43 Faster restarts", null)],
              total: 2,
              nextOffset: null,
            };
      return { ok: true, json: async () => body };
    });
    vi.stubGlobal("fetch", fetch);

    render(<GlobalAttentionMenu />);
    const pill = await screen.findByTestId("attention-list-button");
    // The count arrives with the fetched queue, after the pill first renders.
    await waitFor(() => expect(pill).toHaveTextContent("1"));
    fireEvent.click(pill);

    const list = screen.getByRole("dialog", {
      name: "Everything that needs attention",
    });
    await waitFor(() =>
      expect(within(list).getByRole("region", { name: "Notify Me results" })).toHaveTextContent("Comparison ready"),
    );
    fireEvent.click(within(list).getByRole("button", { name: /Tracked, no result yet/ }));
    const tracked = within(list).getByRole("region", {
      name: "Tracked, no result yet",
    });
    await waitFor(() => expect(tracked).toHaveTextContent("Faster restarts"));
    expect(tracked).not.toHaveTextContent("Compare designs");
    expect(within(tracked).getAllByTestId("attention-item-row")).toHaveLength(1);
  });

  // Follow-up phone reminders link to the attention list. A tap that starts the app lands on the
  // link's hash; the list opens over the home view and the hash is cleared. Notifications have not
  // loaded yet at that point, and the list must stay open until they arrive.
  it("opens the list from a reminder link at startup and keeps it open while items load", () => {
    // No tracked threads (a new generation replaces what an earlier test published).
    publishTracked({}, "attention-link-test");
    window.history.replaceState(null, "", "#/attention");
    render(<GlobalAttentionMenu />);

    const list = screen.getByRole("dialog", {
      name: "Everything that needs attention",
    });
    expect(window.location.hash).toBe("#/");
    expect(within(list).getByText("Nothing needs attention.")).toBeInTheDocument();

    act(() =>
      useStore.setState({
        sessionNotifications: new Map([
          [
            "leader",
            [
              {
                id: "n-1",
                category: "needs-input",
                summary: "Ship it?",
                timestamp: 5,
                messageId: "m1",
                done: false,
                muted: true,
              },
            ],
          ],
        ]),
      }),
    );
    expect(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: /Muted questions/,
      }),
    ).toBeInTheDocument();

    // Once everything is handled the list closes, as before.
    act(() => useStore.setState({ sessionNotifications: new Map() }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  // A running app gets the reminder tap from the service worker as an event, so the
  // current view stays put.
  it("opens the list on the attention-open event", () => {
    render(<GlobalAttentionMenu />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    act(() => {
      window.dispatchEvent(new Event(ATTENTION_OPEN_EVENT));
    });
    expect(screen.getByRole("dialog", { name: "Everything that needs attention" })).toBeInTheDocument();
  });

  // "Your move" (Jiayi, Dec 10): a thread whose next step is the user's counts in the pill and Next
  // visits it (she chose "count it" at the design checkpoint), but it waits on no one, so it comes
  // last, in a quiet grey rather than amber or blue, and stays, with Done beside each row, until the user acts.
  it("counts threads that are the user's move in a quiet pill and lists them last, with Dismiss", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    publishYourMove({
      "q-12": { note: "Choose a first game milestone", setAt: Date.now() - 2 * 86_400_000, messageId: "m-1" },
      "q-13": { note: "Pick a restart guard", setAt: 1, snoozedUntil: Date.now() + 3_600_000 },
    });
    render(<GlobalAttentionMenu />);

    const pill = screen.getByRole("button", { name: "Everything that needs attention (1)" });
    expect(pill).toHaveTextContent("1");
    // Grey, not the blue of unread results or the amber of questions.
    expect(pill.className).toContain("text-cc-fg/80");
    expect(pill.className).not.toContain("text-cc-info");
    fireEvent.click(pill);
    const list = screen.getByRole("dialog", { name: "Everything that needs attention" });
    const section = within(list).getByRole("region", { name: "Threads waiting on your move" });
    // Next visits it.
    expect(within(list).getByTestId("attention-list-next")).toHaveTextContent("1/1");
    expect(section).toHaveTextContent("Choose a first game milestone");
    expect(section).toHaveTextContent("waiting 2d");
    // The snoozed one waits in Snoozed, collapsed, saying when it comes back.
    expect(section).not.toHaveTextContent("Pick a restart guard");
    fireEvent.click(within(list).getByRole("button", { name: /Snoozed/ }));
    expect(within(list).getByRole("region", { name: "Snoozed" })).toHaveTextContent("Pick a restart guard");

    fireEvent.click(within(section).getByRole("button", { name: /Dismiss / }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/sessions/leader/your-move/done",
        expect.objectContaining({ method: "POST", body: JSON.stringify({ threadKey: "q-12" }) }),
      ),
    );
  });

  // The assistant order (Dec 18 deep brainstorm; a server setting, off by default): lanes from the
  // Scribe's labels, the Scribe's step as the row's first line, a tinted Your move badge and Not now in
  // the row's menu; the pill keeps today's count and colour, and turning it off restores the sections.
  it("shows lanes, steps and Not now with the assistant order on, and today's sections off", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    useStore.setState({ assistantOrderEnabled: true });
    const uiLog = vi.fn();
    setUiLogSink(uiLog);
    try {
      publishYourMove(
        { "q-12": { note: "Choose a first game milestone", setAt: Date.now() - 2 * 86_400_000, messageId: "m-1" } },
        { "q-12": { label: { effort: "quick", waits: "next", step: "Say which milestone", at: Date.now() } } },
      );
      render(<GlobalAttentionMenu />);
      const pill = screen.getByRole("button", { name: "Everything that needs attention (1)" });
      expect(pill.className).toContain("text-cc-fg/80");
      fireEvent.click(pill);
      const list = screen.getByRole("dialog", { name: "Everything that needs attention" });
      // A mark stands alone once its result was read, so it counts as looked at: Quick, not New.
      const lane = within(list).getByRole("region", { name: "Quick: waiting on you" });
      expect(within(lane).getByTestId("your-move-badge")).toHaveTextContent("Your move");
      // The UI log (when on) records the order shown with its lanes beside today's, by place.
      expect(uiLog).toHaveBeenCalledWith(
        expect.objectContaining({
          k: "order",
          list: "attention",
          shown: [{ item: "your-move:leader:q-12", lane: "quick" }],
          byType: ["your-move:leader:q-12"],
        }),
      );
      expect(within(lane).getByTestId("your-move-note")).toHaveTextContent(/^Say which milestone$/);
      fireEvent.contextMenu(within(lane).getByTestId("your-move-row-open"));
      const notNow = await screen.findByRole("button", { name: "Not now" });
      // Named for the UI log, which never records labels; a looked-at item also offers Bring to top.
      expect(notNow).toHaveAttribute("data-testid", "attention-not-now");
      expect(screen.getByRole("button", { name: "Bring to top" })).toHaveAttribute(
        "data-testid",
        "attention-bring-to-top",
      );
      fireEvent.click(notNow);
      await waitFor(() =>
        expect(fetchMock).toHaveBeenCalledWith(
          "/api/sessions/leader/attention/not-now",
          expect.objectContaining({ method: "POST", body: JSON.stringify({ ref: "q-12" }) }),
        ),
      );

      act(() => useStore.setState({ assistantOrderEnabled: false }));
      expect(within(list).getByRole("region", { name: "Threads waiting on your move" })).toBeInTheDocument();
      expect(within(list).getByTestId("your-move-note")).toHaveTextContent("Choose a first game milestone");
    } finally {
      setUiLogSink(null);
      useStore.setState({ assistantOrderEnabled: false });
    }
  });

  // Labels now arrive within seconds, often while the list is open: rows keep their lanes and order
  // until the list closes, so nothing moves under the user's finger; reopening shows the new order.
  it("holds the assistant order while the list is open", () => {
    useStore.setState({ assistantOrderEnabled: true });
    const at = Date.now() - 60_000;
    const marks = {
      "q-12": { note: "Pick a milestone", setAt: at, messageId: "m-1" },
      "q-13": { note: "Read the roadmap", setAt: at, messageId: "m-2" },
    };
    const label = (effort: "quick" | "think", step: string) => ({
      label: { effort, waits: "next" as const, step, at },
    });
    const lanes = (list: HTMLElement) =>
      ["Quick", "Think"].map((name) => {
        const lane = within(list).queryByRole("region", { name: `${name}: waiting on you` });
        return lane
          ? within(lane)
              .queryAllByTestId("your-move-note")
              .map((note) => note.textContent)
          : [];
      });
    try {
      publishYourMove(marks, { "q-12": label("quick", "Say which"), "q-13": label("think", "Read it") });
      render(<GlobalAttentionMenu />);
      const pill = screen.getByRole("button", { name: "Everything that needs attention (2)" });
      fireEvent.click(pill);
      const list = screen.getByRole("dialog", { name: "Everything that needs attention" });
      expect(lanes(list)).toEqual([["Say which"], ["Read it"]]);
      // The Scribe relabels q-12 as think while the list is open: it stays put, its new step shows.
      act(() => publishYourMove(marks, { "q-12": label("think", "Read first"), "q-13": label("think", "Read it") }));
      expect(lanes(list)).toEqual([["Read first"], ["Read it"]]);
      fireEvent.click(within(list).getByTestId("attention-list-close"));
      fireEvent.click(pill);
      expect(lanes(screen.getByRole("dialog", { name: "Everything that needs attention" }))).toEqual([
        [],
        expect.arrayContaining(["Read first", "Read it"]),
      ]);
    } finally {
      useStore.setState({ assistantOrderEnabled: false });
    }
  });

  // Dec 11 deep brainstorm: a thread that is both unread and the user's move shows and counts once,
  // under Unread with a quiet Your move line. "Dismiss Your move" in its menu ends only the mark: a
  // wrong mark is fixed without marking unseen results read.
  it("puts the mark on the thread's unread row and clears it without reading the results", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    publishYourMove({ "q-12": { note: "Choose a first game milestone", setAt: Date.now() - 60_000 } });
    useStore.setState({
      sessionNotifications: new Map([
        [
          "leader",
          [
            {
              id: "n-7",
              category: "review",
              summary: "Report in q-12 | Game dev roadmap",
              timestamp: Date.now() - 120_000,
              messageId: "m-report",
              threadKey: "q-12",
              questId: "q-12",
              done: false,
            },
          ],
        ],
      ]),
    });
    render(<GlobalAttentionMenu />);
    // One place, blue: the unread result leads.
    const pill = screen.getByRole("button", { name: "Everything that needs attention (1)" });
    expect(pill.className).toContain("text-cc-info");
    fireEvent.click(pill);
    const list = screen.getByRole("dialog", { name: "Everything that needs attention" });
    expect(within(list).queryByRole("region", { name: "Threads waiting on your move" })).not.toBeInTheDocument();
    const row = within(list).getByTestId("attention-place-row");
    expect(within(row).getByTestId("attention-your-move-line")).toHaveTextContent(
      /Your move\s*· Choose a first game milestone/,
    );
    fireEvent.contextMenu(row);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss Your move" }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/sessions/leader/your-move/done", expect.anything()),
    );
    // Only the mark ended: nothing asked to mark the result read.
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual(["/api/sessions/leader/your-move/done"]);
  });
});

/** Publishes the leader's Your move marks in its tab projection, as the server would. */
function publishYourMove(marks: Record<string, YourMoveMark>, triage?: Record<string, AttentionTriage>) {
  const entryId = syncedProjectionEntryId(LEADER_THREAD_TABS_PROJECTION, "leader");
  useStore.setState((state) => ({
    sdkSessions: state.sdkSessions.map((session) => ({ ...session, isOrchestrator: true })),
    syncedProjectionKeys: new Set([entryId]),
    syncedProjectionValues: new Map([
      [
        entryId,
        {
          currentQuestStateVersion: 1,
          tabState: null,
          tabs: [],
          mainAttention: { needsInput: false, mutedNeedsInput: false, reviewUnread: false, updatedAt: 0, changedAt: 0 },
          threadStatuses: {},
          activePhaseSummary: [],
          yourMove: marks,
          ...(triage ? { triage } : {}),
        },
      ],
    ]),
  }));
}
