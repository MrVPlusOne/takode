// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { syncedProjectionEntryId } from "../../shared/synced-projection.js";
import { LEADER_THREAD_TABS_PROJECTION } from "../../shared/leader-thread-tabs-projection.js";
import { useStore } from "../store.js";
import { YourMoveRow, YourMoveStatusChip } from "./YourMoveRows.js";

/**
 * A thread that is the user's move shows a chip at its bottom, beside its status: the Scribe's note,
 * Dismiss on the chip, and the note's menu with Dismiss and Remind me later.
 */
describe("YourMoveStatusChip", () => {
  beforeEach(() => {
    const entryId = syncedProjectionEntryId(LEADER_THREAD_TABS_PROJECTION, "leader");
    useStore.setState({
      sdkSessions: [{ sessionId: "leader", state: "connected", cwd: "/", createdAt: 1, isOrchestrator: true }],
      syncedProjectionKeys: new Set([entryId]),
      syncedProjectionValues: new Map([
        [
          entryId,
          {
            currentQuestStateVersion: 1,
            tabState: null,
            tabs: [],
            mainAttention: {
              needsInput: false,
              mutedNeedsInput: false,
              reviewUnread: false,
              updatedAt: 0,
              changedAt: 0,
            },
            threadStatuses: {},
            activePhaseSummary: [],
            yourMove: {
              "topic:8df94bcb": { note: "Decide whether to buy the scanner", setAt: Date.now() - 3_600_000 },
            },
          },
        ],
      ]),
    });
  });

  const mark = { note: "Decide whether to buy the scanner", setAt: Date.now() - 3_600_000 };
  const doneRequest = [
    "/api/sessions/leader/your-move/done",
    expect.objectContaining({ body: JSON.stringify({ threadKey: "topic:8df94bcb" }) }),
  ];

  afterEach(() => vi.unstubAllGlobals());

  it("shows the Scribe's note in full, with Dismiss right on the chip", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<YourMoveStatusChip sessionId="leader" threadKey="topic:8df94bcb" mark={mark} />);
    expect(screen.getByTestId("your-move-status-note")).toHaveTextContent("Decide whether to buy the scanner");
    fireEvent.click(screen.getByTestId("your-move-chip-dismiss"));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(...doneRequest));
  });

  it("opens the note with Dismiss, which ends the mark on the server", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<YourMoveStatusChip sessionId="leader" threadKey="topic:8df94bcb" mark={mark} />);
    fireEvent.click(screen.getByRole("button", { name: "Your move: Decide whether to buy the scanner" }));
    expect(screen.getByTestId("your-move-chip-note")).toHaveTextContent("Your move · waiting 1h");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(...doneRequest));
  });

  // In the assistant order the chip says what the thread's row says: an optional step is Optional and
  // one put off is Later, in the assistant's current words for the step (Dec 22: a row under To read
  // beside a chip saying Your move about something optional confused the user).
  it("names the thread as its row in the assistant order does", () => {
    const at = mark.setAt + 1000;
    const show = (triage: object) => {
      const entryId = syncedProjectionEntryId(LEADER_THREAD_TABS_PROJECTION, "leader");
      const value = useStore.getState().syncedProjectionValues.get(entryId) as object;
      useStore.setState({
        assistantOrderEnabled: true,
        syncedProjectionValues: new Map([[entryId, { ...value, triage: { "topic:8df94bcb": triage } }]]) as never,
      });
    };
    const label = { effort: "quick", waits: "none", step: "Say yes to order the scanner", at };
    try {
      show({ label });
      const { rerender } = render(<YourMoveStatusChip sessionId="leader" threadKey="topic:8df94bcb" mark={mark} />);
      const chip = () => screen.getByTestId("your-move-chip");
      expect(chip()).toHaveTextContent("Optional · Say yes to order the scanner");
      expect(chip().title).toMatch(/nothing is held up/);
      act(() => show({ label: { ...label, waits: "next" } }));
      expect(chip()).toHaveTextContent("Your move · Say yes to order the scanner");
      act(() => show({ label, notNowAt: at + 1000 }));
      expect(chip()).toHaveTextContent("Later · Say yes to order the scanner");
      expect(screen.getByTestId("your-move-chip-actions")).toHaveTextContent(/^Bring backDismiss$/);
      // Marked again since its label: the mark's note is the newer ask.
      act(() => show({ label: { ...label, waits: "next", at: mark.setAt - 1000 } }));
      rerender(<YourMoveStatusChip sessionId="leader" threadKey="topic:8df94bcb" mark={mark} />);
      expect(chip()).toHaveTextContent("Your move · Decide whether to buy the scanner");
    } finally {
      useStore.setState({ assistantOrderEnabled: false });
    }
  });

  // Once work went on in the thread, the message that asks can sit far above the chip: its menu
  // opens the thread at that message. A mark without one (set before marks kept it) offers nothing.
  it("offers the message that asks in its menu", () => {
    const { unmount } = render(<YourMoveStatusChip sessionId="leader" threadKey="topic:8df94bcb" mark={mark} />);
    fireEvent.click(screen.getByRole("button", { name: "Your move: Decide whether to buy the scanner" }));
    expect(screen.queryByRole("button", { name: "Show the message that asks" })).not.toBeInTheDocument();
    unmount();

    render(
      <YourMoveStatusChip sessionId="leader" threadKey="topic:8df94bcb" mark={{ ...mark, messageId: "msg-ask" }} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Your move: Decide whether to buy the scanner" }));
    fireEvent.click(screen.getByRole("button", { name: "Show the message that asks" }));
    expect(decodeURIComponent(window.location.hash)).toContain("msg-ask");
  });

  it("says when a snoozed mark comes back instead of offering Dismiss on the chip", () => {
    const snoozed = { ...mark, snoozedUntil: Date.now() + 3_600_000 };
    render(<YourMoveStatusChip sessionId="leader" threadKey="topic:8df94bcb" mark={snoozed} />);
    expect(screen.queryByTestId("your-move-chip-dismiss")).not.toBeInTheDocument();
    expect(screen.getByTestId("your-move-status-chip")).toHaveTextContent(/back /);
  });

  it("shows evidence an agent saw that it looks done, so Dismiss beside it settles it in one tap", async () => {
    // A colleague's Slack update implied the user decided; the briefing noted it on the mark.
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    const evidence = "Sam in #evals: after talking it over with you, the scanner is ordered";
    render(
      <YourMoveStatusChip sessionId="leader" threadKey="topic:8df94bcb" mark={{ ...mark, looksDone: evidence }} />,
    );
    expect(screen.getByTestId("your-move-looks-done")).toHaveTextContent(`Looks done: ${evidence}`);
    fireEvent.click(screen.getByTestId("your-move-chip-dismiss"));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(...doneRequest));
  });
});

describe("YourMoveRow", () => {
  it("shows the evidence that it looks done under the thread, with Dismiss beside the row", () => {
    // The Needs attention row is where the user sees the mark, so the evidence sits there too.
    render(
      <YourMoveRow
        item={{
          key: "your-move:leader:q-12",
          sessionId: "leader",
          threadKey: "q-12",
          note: "Choose a first game milestone",
          setAt: Date.now() - 3_600_000,
          looksDone: "Sam in #games: milestone two it is",
        }}
        onOpen={() => {}}
      />,
    );
    expect(screen.getByTestId("your-move-looks-done")).toHaveTextContent(
      "Looks done: Sam in #games: milestone two it is",
    );
    expect(screen.getByTestId("your-move-dismiss")).toBeInTheDocument();
  });
});
