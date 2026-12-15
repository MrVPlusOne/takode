// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { syncedProjectionEntryId } from "../../shared/synced-projection.js";
import { LEADER_THREAD_TABS_PROJECTION } from "../../shared/leader-thread-tabs-projection.js";
import { useStore } from "../store.js";
import { YourMoveStatusChip } from "./YourMoveRows.js";

/**
 * A thread that is the user's move shows a chip at its bottom, beside its status: the Scribe's note,
 * Done on the chip, and the note's menu with Done and Remind me later.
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

  it("shows the Scribe's note in full, with Done right on the chip", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<YourMoveStatusChip sessionId="leader" threadKey="topic:8df94bcb" mark={mark} />);
    expect(screen.getByTestId("your-move-status-note")).toHaveTextContent("Decide whether to buy the scanner");
    fireEvent.click(screen.getByTestId("your-move-chip-done"));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(...doneRequest));
  });

  it("opens the note with Done, which ends the mark on the server", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<YourMoveStatusChip sessionId="leader" threadKey="topic:8df94bcb" mark={mark} />);
    fireEvent.click(screen.getByRole("button", { name: "Your move: Decide whether to buy the scanner" }));
    expect(screen.getByTestId("your-move-chip-note")).toHaveTextContent("Your move · waiting 1h");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(...doneRequest));
  });

  it("says when a snoozed mark comes back instead of offering Done on the chip", () => {
    const snoozed = { ...mark, snoozedUntil: Date.now() + 3_600_000 };
    render(<YourMoveStatusChip sessionId="leader" threadKey="topic:8df94bcb" mark={snoozed} />);
    expect(screen.queryByTestId("your-move-chip-done")).not.toBeInTheDocument();
    expect(screen.getByTestId("your-move-status-chip")).toHaveTextContent(/back /);
  });
});
