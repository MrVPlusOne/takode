// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { syncedProjectionEntryId } from "../../shared/synced-projection.js";
import { LEADER_THREAD_TABS_PROJECTION } from "../../shared/leader-thread-tabs-projection.js";
import { useStore } from "../store.js";
import { YourMoveChip } from "./YourMoveRows.js";

/**
 * A thread that is the user's move shows a quiet chip on its strip; it opens the Scribe's note with
 * Done and Remind me later, so the user can drop the mark right where they read the result.
 */
describe("YourMoveChip", () => {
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

  it("shows nothing for a thread without a mark", () => {
    render(<YourMoveChip sessionId="leader" threadKey="q-7" />);
    expect(screen.queryByTestId("your-move-chip")).not.toBeInTheDocument();
  });

  it("opens the note with Done, which ends the mark on the server", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<YourMoveChip sessionId="leader" threadKey="topic:8df94bcb" />);
    fireEvent.click(screen.getByRole("button", { name: "Your move: Decide whether to buy the scanner" }));
    expect(screen.getByTestId("your-move-chip-note")).toHaveTextContent("Your move · waiting 1h");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/sessions/leader/your-move/done",
        expect.objectContaining({ body: JSON.stringify({ threadKey: "topic:8df94bcb" }) }),
      ),
    );
    vi.unstubAllGlobals();
  });
});
