import { syncedProjectionEntryId } from "../../shared/synced-projection.js";
import { LEADER_THREAD_TABS_PROJECTION } from "../../shared/leader-thread-tabs-projection.js";
import type { YourMoveMark } from "../../shared/your-move.js";
import type { SdkSessionInfo } from "../types.js";
import { buildAttentionBacklog, buildNextAttentionQueue, countAttentionPlaces } from "./next-attention.js";
import { collectYourMoves } from "./your-move.js";

/** Browser state with one leader tab projection per leader, holding its Your move marks. */
function yourMoveSource(leaders: Record<string, Record<string, YourMoveMark>>, archived: string[] = []) {
  const keys = new Set<string>();
  const values = new Map<string, unknown>();
  for (const [leaderId, marks] of Object.entries(leaders)) {
    const entryId = syncedProjectionEntryId(LEADER_THREAD_TABS_PROJECTION, leaderId);
    keys.add(entryId);
    values.set(entryId, {
      currentQuestStateVersion: 1,
      tabState: null,
      tabs: [],
      mainAttention: { needsInput: false, mutedNeedsInput: false, reviewUnread: false, updatedAt: 0, changedAt: 0 },
      threadStatuses: {},
      activePhaseSummary: [],
      yourMove: marks,
    });
  }
  const sdkSessions = Object.keys(leaders).map(
    (sessionId) =>
      ({
        sessionId,
        state: "connected",
        cwd: "/",
        createdAt: 1,
        isOrchestrator: true,
        ...(archived.includes(sessionId) ? { archived: true } : {}),
      }) as SdkSessionInfo,
  );
  return { sdkSessions, syncedProjectionKeys: keys, syncedProjectionValues: values } as never;
}

describe("collectYourMoves", () => {
  it("lists every leader's open marks oldest first, puts snoozed ones apart and skips archived leaders", () => {
    const source = yourMoveSource(
      {
        daily: {
          "q-1": { note: "Choose a first game milestone", setAt: 100, messageId: "m-1" },
          "topic:8df94bcb": { note: "Decide on the scanner", setAt: 300 },
        },
        devbox: {
          "q-2": { note: "Adopt the brainstorm's changes?", setAt: 200 },
          "q-3": { note: "Pick a restart guard", setAt: 50, snoozedUntil: 5_000 },
        },
        old: { "q-9": { note: "Forgotten", setAt: 1 } },
      },
      ["old"],
    );
    const { shown, snoozed } = collectYourMoves(source, 1_000);
    expect(shown.map((item) => [item.sessionId, item.threadKey])).toEqual([
      ["daily", "q-1"],
      ["devbox", "q-2"],
      ["daily", "topic:8df94bcb"],
    ]);
    expect(snoozed.map((item) => item.threadKey)).toEqual(["q-3"]);
    // Once its time has passed, a snoozed mark shows again by itself.
    expect(collectYourMoves(source, 6_000).shown.map((item) => item.threadKey)).toContain("q-3");
  });
});

describe("Your move in the attention queue", () => {
  it("comes last, oldest first, and leaves out a thread already listed for a question or unread result", () => {
    // Answering the question is a reply in the thread, which ends the mark anyway.
    const source = yourMoveSource({
      leader: {
        "q-1": { note: "Pick a milestone", setAt: 100 },
        "q-2": { note: "Adopt the changes?", setAt: 200 },
        "q-3": { note: "Read the walkthroughs", setAt: 50 },
        "q-4": { note: "Choose a scanner", setAt: 300 },
      },
    });
    const queue = buildNextAttentionQueue({
      needsInput: [
        {
          sessionId: "leader",
          sessionName: "Leader",
          sessionNum: 7,
          notification: {
            id: "n-1",
            category: "needs-input",
            summary: "Which one?",
            timestamp: 300,
            messageId: "m",
            threadKey: "q-2",
            questId: "q-2",
            done: false,
          },
        },
      ],
      notifyMe: [],
      // q-4's report is still unread: the mark shows once the user has read it.
      unread: [{ sessionId: "leader", threadKey: "q-4", label: "Scanner", timestamp: 400 }],
      yourMove: collectYourMoves(source, 1_000).shown,
    });
    expect(queue.map((item) => [item.kind, item.threadKey])).toEqual([
      ["needs-input", "q-2"],
      ["unread", "q-4"],
      ["your-move", "q-3"],
      ["your-move", "q-1"],
    ]);
    // Each counts as its own place, so the pill counts them; snoozed ones wait in the backlog.
    expect(countAttentionPlaces(queue)).toBe(4);
    const backlog = buildAttentionBacklog({
      muted: [],
      tracked: [],
      yourMoveSnoozed: collectYourMoves(source, 1_000).snoozed,
    });
    expect(backlog.yourMoveSnoozed).toEqual([]);
  });
});
