import { describe, expect, it, vi } from "vitest";
import {
  clearYourTurnByAgent,
  endYourTurn,
  endYourTurnOnUserMessage,
  noteYourTurnLooksDone,
  openYourTurnMarks,
  restoreYourTurn,
  setYourTurn,
  snoozeYourTurn,
  YourTurnError,
} from "./your-turn.js";
import { restorePersistedSessions } from "./session-registry-controller.js";

// A leader session as the Your turn code reads it: state, its unread results and its history.
function leader() {
  return {
    id: "leader",
    state: { isOrchestrator: true } as Record<string, any>,
    notifications: [] as any[],
    messageHistory: [] as any[],
  };
}

/** An unread result (answer, report, finished quest) the leader posted in a thread. */
function result(session: ReturnType<typeof leader>, threadKey: string, messageId: string, timestamp: number) {
  session.notifications.push({
    id: `n-${session.notifications.length + 1}`,
    category: "review",
    summary: "Report",
    timestamp,
    messageId,
    threadKey,
    ...(threadKey.startsWith("q-") ? { questId: threadKey } : {}),
    done: true,
  });
  session.messageHistory.push({
    type: "assistant",
    message: { id: messageId, content: [{ type: "text", text: "Report" }] },
    timestamp,
    threadKey,
  });
}

/** The user's own message, sent in `threadKey`, optionally commenting on messages elsewhere. */
function userMessage(threadKey: string, timestamp: number, commentsOn: string[] = []) {
  return {
    type: "user_message" as const,
    content: "Let's go with milestone two",
    timestamp,
    id: `user-${timestamp}`,
    threadKey,
    ...(commentsOn.length
      ? {
          annotations: commentsOn.map((sourceMessageId, index) => ({
            id: `c-${index}`,
            selectedText: "Milestone two",
            comment: "This one",
            sourceMessageId,
          })),
        }
      : {}),
  };
}

const deps = () => ({ persistSession: vi.fn() });

describe("Your turn marks", () => {
  it("points a mark at the thread's newest result and keeps it, persisted, for the projection", () => {
    // The Scribe marks q-7 after its report: the mark opens at that report, and browsers get it
    // through the leader tab projection.
    const session = leader();
    const d = deps();
    result(session, "q-7", "m-1", 1_000);
    result(session, "q-7", "m-2", 2_000);
    setYourTurn(session, { threadKey: "Q-7", note: "  Choose a first   game milestone ", now: 3_000 }, d);
    expect(d.persistSession).toHaveBeenCalledWith(session);
    expect(openYourTurnMarks(session)).toEqual({
      "q-7": { note: "Choose a first game milestone", setAt: 3_000, messageId: "m-2" },
    });
  });

  it("points at the answer, not at the quest that finished a minute after it", () => {
    // Leaders close a quest right after its final answer: the mark must open the answer that asks
    // for the decision, not the quest-complete notice (Dec 18 deep brainstorm, bug in the old rule).
    const session = leader();
    const d = deps();
    result(session, "q-7", "answer", 1_000);
    result(session, "q-7", "completion", 1_060);
    session.notifications.at(-1)!.unreadReason = "quest-complete";
    setYourTurn(session, { threadKey: "q-7", note: "Decide whether to scale it up", now: 2_000 }, d);
    expect(openYourTurnMarks(session)["q-7"]).toMatchObject({ messageId: "answer" });

    // An answer the user already replied to is settled: the completion after their reply stands alone.
    const replied = leader();
    result(replied, "q-8", "answer", 1_000);
    replied.messageHistory.push(userMessage("q-8", 1_030));
    result(replied, "q-8", "completion", 1_060);
    replied.notifications.at(-1)!.unreadReason = "quest-complete";
    setYourTurn(replied, { threadKey: "q-8", note: "Try the build", now: 2_000 }, d);
    expect(openYourTurnMarks(replied)["q-8"]).toMatchObject({ messageId: "completion" });
  });

  it("refuses a mark the user already answered, and one on a result they marked Done", () => {
    // The Scribe hears of a result minutes later: a reply in the thread since then means the
    // user already took their step.
    const session = leader();
    const d = deps();
    result(session, "q-7", "m-1", 1_000);
    session.messageHistory.push(userMessage("q-7", 1_500));
    expect(() => setYourTurn(session, { threadKey: "q-7", note: "Pick one", now: 2_000 }, d)).toThrow(YourTurnError);

    // Done on a result keeps the Scribe from marking that same result again; a newer result may be.
    const other = leader();
    result(other, "q-8", "m-1", 1_000);
    setYourTurn(other, { threadKey: "q-8", note: "Pick one", now: 2_000 }, d);
    expect(endYourTurn(other, "q-8", "done", d, 3_000)).toBe(true);
    expect(() => setYourTurn(other, { threadKey: "q-8", note: "Pick one", now: 4_000 }, d)).toThrow(
      /already dealt with/,
    );
    result(other, "q-8", "m-2", 5_000);
    setYourTurn(other, { threadKey: "q-8", note: "Pick between the two new plans", now: 6_000 }, d);
    expect(openYourTurnMarks(other)["q-8"]).toMatchObject({ messageId: "m-2", setAt: 6_000 });
  });

  it("keeps how long a mark has waited when the Scribe only rewords it", () => {
    const session = leader();
    const d = deps();
    result(session, "q-7", "m-1", 1_000);
    setYourTurn(session, { threadKey: "q-7", note: "Pick one", now: 2_000 }, d);
    setYourTurn(session, { threadKey: "q-7", note: "Choose a first game milestone", now: 9_000 }, d);
    expect(openYourTurnMarks(session)["q-7"]).toEqual({
      note: "Choose a first game milestone",
      setAt: 2_000,
      messageId: "m-1",
    });
  });

  it("ends on the user's reply in the thread, and on a comment on its result sent from another thread", () => {
    const session = leader();
    const d = deps();
    result(session, "q-7", "m-7", 1_000);
    result(session, "q-8", "m-8", 1_000);
    setYourTurn(session, { threadKey: "q-7", note: "Pick a milestone", now: 2_000 }, d);
    setYourTurn(session, { threadKey: "q-8", note: "Adopt the changes?", now: 2_000 }, d);

    // Reading changes nothing; a message elsewhere without a comment leaves both open.
    expect(endYourTurnOnUserMessage(session, userMessage("q-9", 3_000), d)).toBe(0);
    // A comment on q-8's report, sent from q-9, ends q-8's mark (the user responded to it).
    expect(endYourTurnOnUserMessage(session, userMessage("q-9", 4_000, ["m-8"]), d)).toBe(1);
    expect(Object.keys(openYourTurnMarks(session))).toEqual(["q-7"]);
    // A reply in q-7 ends its mark.
    expect(endYourTurnOnUserMessage(session, userMessage("q-7", 5_000), d)).toBe(1);
    expect(openYourTurnMarks(session)).toEqual({});
    expect(session.state.leaderYourTurn["q-7"]).toMatchObject({ endedAt: 5_000, endedBy: "reply" });
    expect(session.state.leaderYourTurn["q-8"]).toMatchObject({ endedBy: "comment" });
  });

  it("works for plain threads, not only quests", () => {
    const session = leader();
    const d = deps();
    result(session, "topic:8df94bcb", "m-1", 1_000);
    setYourTurn(session, { threadKey: "topic:8df94bcb", note: "Decide whether to buy the scanner", now: 2_000 }, d);
    expect(Object.keys(openYourTurnMarks(session))).toEqual(["topic:8df94bcb"]);
    expect(endYourTurnOnUserMessage(session, userMessage("topic:8df94bcb", 3_000), d)).toBe(1);
  });

  it("snoozes a mark, which then still shows to the projection with its time, and ends it on Done", () => {
    const session = leader();
    const d = deps();
    result(session, "q-7", "m-1", 1_000);
    setYourTurn(session, { threadKey: "q-7", note: "Pick one", now: 2_000 }, d);
    expect(snoozeYourTurn(session, "q-7", 50_000, d)).toBe(true);
    expect(openYourTurnMarks(session)["q-7"]).toMatchObject({ snoozedUntil: 50_000 });
    expect(endYourTurn(session, "q-7", "done", d)).toBe(true);
    expect(endYourTurn(session, "q-7", "done", d)).toBe(false);
    expect(snoozeYourTurn(session, "q-7", 60_000, d)).toBe(false);
  });

  it("refuses a mark while a question in the thread waits for the user", () => {
    // The assistant once marked a thread "Log in to the map page, or choose rebuild or skip" while the
    // leader's question asking exactly that was open. The question already holds the user's
    // attention, so the mark is refused; a muted or answered question doesn't count.
    const session = leader();
    const d = deps();
    result(session, "q-7", "m-1", 1_000);
    session.notifications.push({ id: "q1", category: "needs-input", questId: "q-7", threadKey: "q-7", done: false });
    expect(() => setYourTurn(session, { threadKey: "q-7", note: "Log in", now: 2_000 }, d)).toThrow(/question/);
    session.notifications.at(-1).muted = true;
    expect(setYourTurn(session, { threadKey: "q-7", note: "Log in", now: 2_000 }, d).note).toBe("Log in");
  });

  it("rejects empty or long notes and unknown threads", () => {
    const session = leader();
    const d = deps();
    expect(() => setYourTurn(session, { threadKey: "q-7", note: "  " }, d)).toThrow(YourTurnError);
    expect(() => setYourTurn(session, { threadKey: "q-7", note: "x".repeat(200) }, d)).toThrow(/one short line/);
    expect(() => setYourTurn(session, { threadKey: "nonsense", note: "Pick" }, d)).toThrow(/Unknown thread/);
  });
  it("clears a snoozed mark on the user's word, and needs their words, briefly", () => {
    // The user told another agent the thread is done: a snoozed mark ends too, keeping who and why.
    const session = leader();
    const d = deps();
    result(session, "q-7", "m-1", 1_000);
    setYourTurn(session, { threadKey: "q-7", note: "Pick one", now: 2_000 }, d);
    snoozeYourTurn(session, "q-7", 9_000, d);
    expect(() => clearYourTurnByAgent(session, "q-7", { sessionId: "s-2", why: " " }, d)).toThrow(YourTurnError);
    expect(() => clearYourTurnByAgent(session, "q-7", { sessionId: "s-2", why: "x".repeat(301) }, d)).toThrow(
      /briefly/,
    );
    expect(clearYourTurnByAgent(session, "q-7", { sessionId: "s-2", why: "Done with it", now: 3_000 }, d)).toEqual({
      note: "Pick one",
      setAt: 2_000,
      messageId: "m-1",
      endedAt: 3_000,
      endedBy: "agent",
      clearedBy: { sessionId: "s-2", why: "Done with it" },
    });
    expect(openYourTurnMarks(session)).toEqual({});
    expect(clearYourTurnByAgent(session, "q-7", { sessionId: "s-2", why: "Done with it" }, d)).toBeNull();
  });

  it("keeps marks saved under their former name when the server restarts", async () => {
    // Session files written before the rename hold the marks as `leaderYourMove`. Losing them would
    // silently empty the user's list, so restoring carries them over and drops the old field.
    const mark = { note: "Pick one", setAt: 2_000, messageId: "m-1" };
    const persisted = {
      id: "leader",
      state: { backend_type: "claude-sdk", cwd: "/repo", leaderYourMove: { "q-7": mark } },
      messageHistory: [],
      pendingMessages: [],
      pendingPermissions: [],
    };
    const sessions = new Map<string, any>();
    await restorePersistedSessions(sessions, [persisted], {
      recoverToolStartTimesFromHistory: vi.fn(),
      finalizeRecoveredDisconnectedTerminalTools: vi.fn(),
      scheduleCodexToolResultWatchdogs: vi.fn(),
      reconcileRestoredBoardState: vi.fn(async () => {}),
    });
    const restored = sessions.get("leader");
    expect(openYourTurnMarks(restored)).toEqual({ "q-7": mark });
    expect(restored.state).not.toHaveProperty("leaderYourMove");
  });
});
