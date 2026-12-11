import { syncedProjectionEntryId } from "../../shared/synced-projection.js";
import { LEADER_THREAD_TABS_PROJECTION } from "../../shared/leader-thread-tabs-projection.js";
import type { YourMoveMark } from "../../shared/your-move.js";
import type { SdkSessionInfo } from "../types.js";
import {
  buildAttentionBacklog,
  buildNextAttentionQueue,
  collectThreadReminders,
  countAttentionPlaces,
} from "./next-attention.js";
import { collectYourMoves } from "./your-move.js";

/** Browser state with one leader tab projection per leader, holding its Your move marks. */
function yourMoveSource(
  leaders: Record<string, Record<string, YourMoveMark>>,
  archived: string[] = [],
  reminders: Record<string, Record<string, { remindAt: number }>> = {},
) {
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
      ...(reminders[leaderId] ? { threadReminders: reminders[leaderId] } : {}),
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
  /** One unread answer (or report) of `leader` in `threadKey`. */
  const unread = (threadKey: string, id: string, timestamp: number, leader = "leader") => ({
    sessionId: leader,
    threadKey,
    label: threadKey,
    timestamp,
    notification: {
      id,
      category: "review" as const,
      summary: id,
      timestamp,
      messageId: `m-${id}`,
      threadKey,
      done: false,
    },
  });
  const question = (threadKey: string) => ({
    sessionId: "leader",
    sessionName: "Leader",
    sessionNum: 7,
    notification: {
      id: `ask-${threadKey}`,
      category: "needs-input" as const,
      summary: "Which one?",
      timestamp: 300,
      messageId: "m",
      threadKey,
      questId: threadKey,
      done: false,
    },
  });
  const queueOf = (
    source: ReturnType<typeof yourMoveSource>,
    unreadItems: ReturnType<typeof unread>[],
    needsInput: ReturnType<typeof question>[] = [],
  ) =>
    buildNextAttentionQueue({
      needsInput,
      notifyMe: [],
      unread: unreadItems,
      yourMove: collectYourMoves(source, 1_000).shown,
    });

  it("counts each thread once: the mark rides on the unread row until its results are read", () => {
    // The Dec 11 deep-brainstorm rule. A late mark on an unread report adds a line to the Unread
    // row, not a second place; reading one of two results keeps it there; reading the last moves
    // the thread to the Your move section, counted the same.
    const source = yourMoveSource({ leader: { "q-4": { note: "Choose a scanner", setAt: 300 } } });
    const both = queueOf(source, [unread("q-4", "a", 400), unread("q-4", "b", 500)]);
    expect(both.map((item) => item.kind)).toEqual(["unread", "unread"]);
    expect(both.filter((item) => item.yourMove).map((item) => item.yourMove!.note)).toEqual(["Choose a scanner"]);
    expect(countAttentionPlaces(both)).toBe(1);

    const one = queueOf(source, [unread("q-4", "b", 500)]);
    expect(one[0]!.yourMove?.note).toBe("Choose a scanner");
    expect(countAttentionPlaces(one)).toBe(1);

    const read = queueOf(source, []);
    expect(read.map((item) => [item.kind, item.threadKey])).toEqual([["your-move", "q-4"]]);
    expect(countAttentionPlaces(read)).toBe(1);
  });

  it("puts the marks' own rows last, oldest first, and gives a thread with a question to the question", () => {
    // Answering the question is a reply in the thread, which ends the mark anyway.
    const source = yourMoveSource({
      leader: {
        "q-1": { note: "Pick a milestone", setAt: 100 },
        "q-2": { note: "Adopt the changes?", setAt: 200 },
        "q-3": { note: "Read the walkthroughs", setAt: 50 },
      },
    });
    const queue = queueOf(source, [unread("q-9", "x", 600)], [question("q-2")]);
    expect(queue.map((item) => [item.kind, item.threadKey])).toEqual([
      ["needs-input", "q-2"],
      ["unread", "q-9"],
      ["your-move", "q-3"],
      ["your-move", "q-1"],
    ]);
    expect(queue.some((item) => item.yourMove)).toBe(false);
  });

  it("keeps the same thread key of different leaders apart", () => {
    const source = yourMoveSource({
      daily: { "q-4": { note: "Daily's move", setAt: 100 } },
      devbox: { "q-4": { note: "DevBox's move", setAt: 200 } },
    });
    const queue = queueOf(source, [unread("q-4", "a", 400, "daily")]);
    expect(queue.map((item) => [item.kind, item.sessionId, item.yourMove?.note ?? null])).toEqual([
      ["unread", "daily", "Daily's move"],
      ["your-move", "devbox", null],
    ]);
  });

  it("works for plain threads", () => {
    const source = yourMoveSource({ leader: { "topic:8df94bcb": { note: "Decide on the scanner", setAt: 100 } } });
    expect(queueOf(source, [unread("topic:8df94bcb", "a", 400)])[0]!.yourMove?.note).toBe("Decide on the scanner");
    expect(queueOf(source, []).map((item) => item.kind)).toEqual(["your-move"]);
  });

  it("puts a mark off with its thread's Remind me later: one Snoozed entry carrying the note", () => {
    // The live bug: Remind me later on an unread row set a reminder and read the results, which
    // brought the Your move row straight back. Now the reminder carries the mark, in Snoozed and when
    // it comes due; cancelling the reminder brings the mark back on its own.
    const source = yourMoveSource({ leader: { "q-4": { note: "Choose a scanner", setAt: 300 } } }, [], {
      leader: { "q-4": { remindAt: 9_000 } },
    });
    expect(collectYourMoves(source, 1_000)).toEqual({ shown: [], snoozed: [] });
    const reminders = collectThreadReminders(source);
    expect(reminders.map((item) => [item.threadKey, item.yourMove?.note])).toEqual([["q-4", "Choose a scanner"]]);

    const cancelled = yourMoveSource({ leader: { "q-4": { note: "Choose a scanner", setAt: 300 } } });
    expect(collectYourMoves(cancelled, 1_000).shown.map((item) => item.threadKey)).toEqual(["q-4"]);
    expect(collectThreadReminders(cancelled)).toEqual([]);

    // When it comes due, the reminder's row in the list carries the mark; acknowledged, the mark
    // shows on its own.
    const due = buildNextAttentionQueue({
      needsInput: [],
      notifyMe: [
        {
          sessionId: "leader",
          sessionName: "Leader",
          sessionNum: 7,
          threadKey: "q-4",
          title: "q-4 Scanner",
          trackedAt: 10,
          pending: { id: "3", messageId: "m-a", timestamp: 9_000, summary: "Reminder", reminder: true },
        },
      ],
      unread: [],
      yourMove: collectYourMoves(cancelled, 1_000).shown,
    });
    expect(due.map((item) => [item.kind, item.yourMove?.note])).toEqual([["notify-me", "Choose a scanner"]]);
    const backlog = buildAttentionBacklog({ muted: [], tracked: [], reminders });
    expect(backlog.reminders[0]!.yourMove?.note).toBe("Choose a scanner");
  });
});
