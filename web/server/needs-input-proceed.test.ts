import { describe, expect, it, vi } from "vitest";
import { NO_ANSWER_TAG } from "../shared/working-ahead.js";
import { holdNotificationProceed } from "./bridge/session-notification-controller.js";
import { defaultItems, ProceedAhead } from "./needs-input-proceed.js";
import type { BoardRow, SessionNotification } from "./session-types.js";

const T0 = 1_800_000_000_000;
const MINUTE = 60_000;

function question(overrides: Partial<SessionNotification> = {}): SessionNotification {
  return {
    id: "n-3",
    category: "needs-input",
    summary: "Build the rain check next?",
    questionOnly: true,
    suggestedAnswers: ["Yes, build it", "Not yet"],
    defaultAnswer: "Yes, build it",
    proceedAt: T0 + 30 * MINUTE,
    timestamp: T0,
    messageId: null,
    threadKey: "q-12",
    questId: "q-12",
    done: false,
    ...overrides,
  };
}

function setup(notification: SessionNotification, board = new Map<string, BoardRow>(), messageHistory: any[] = []) {
  const session = { id: "leader-1", notifications: [notification], board, completedBoard: new Map(), messageHistory };
  const clock = { now: T0 };
  const inject = vi.fn();
  const persistSession = vi.fn();
  const proceed = new ProceedAhead({
    sessions: () => [session],
    isLive: () => true,
    sessionNum: () => 7,
    isLeader: () => true,
    herdedBy: () => undefined,
    guardedQuests: () => ["q-12"],
    userStatusLine: () => "The user has been inactive for 40m (last on phone).",
    notificationDeps: { persistSession, broadcastToBrowsers: vi.fn() },
    inject,
    now: () => clock.now,
  });
  return { session, clock, inject, persistSession, proceed };
}

describe("ProceedAhead", () => {
  // Nothing happens before the question's time; at the time, the asker is told to go ahead with the
  // default in the question's thread, once, and the question stays open.
  it("hands an unanswered question back to its asker once, in its thread", () => {
    const notification = question();
    const { clock, inject, proceed } = setup(notification);

    clock.now = T0 + 29 * MINUTE;
    expect(proceed.check()).toBe(0);
    clock.now = T0 + 31 * MINUTE;
    expect(proceed.check()).toBe(1);
    expect(proceed.check()).toBe(0);

    expect(inject).toHaveBeenCalledTimes(1);
    const [sessionId, text, route] = inject.mock.calls[0]!;
    expect(sessionId).toBe("leader-1");
    expect(text).toContain(NO_ANSWER_TAG);
    expect(text).toContain("This is not the user's approval");
    expect(text).toContain("[Build the rain check next?](session:7:notification:3)");
    expect(text).toContain('-> "Yes, build it"');
    expect(text).toContain("inactive for 40m");
    expect(route).toEqual({ threadKey: "q-12", questId: "q-12" });
    expect(notification).toMatchObject({ done: false, proceededAt: T0 + 31 * MINUTE });
  });

  // Answered questions, and ones the user held with Wait for me, never go ahead.
  it("skips answered and held questions", () => {
    const answered = setup(question({ done: true }));
    answered.clock.now = T0 + 40 * MINUTE;
    expect(answered.proceed.check()).toBe(0);

    const held = setup(question());
    expect(holdNotificationProceed(held.session, "n-3", { persistSession: vi.fn() })).toBe(true);
    held.clock.now = T0 + 40 * MINUTE;
    expect(held.proceed.check()).toBe(0);
    expect(held.inject).not.toHaveBeenCalled();
  });

  /** A row held in a User Checkpoint by n-3: one Takode added, or a planned one. */
  function checkpointRow(automatic: boolean): BoardRow {
    return {
      questId: "q-12",
      status: "USER_CHECKPOINTING",
      createdAt: 1,
      updatedAt: 1,
      waitForInput: ["n-3"],
      ...(automatic ? { autoCheckpoint: { checkpointIndex: 1 } } : {}),
      journey: {
        mode: "active",
        phaseIds: ["work", "user-checkpoint", "work", "memory"],
        activePhaseIndex: 1,
        currentPhaseId: "user-checkpoint",
      },
    };
  }

  // A leader's question that holds its quest in a User Checkpoint Takode added stops blocking when it
  // goes ahead; a planned checkpoint is an approval step and keeps its link.
  it("releases a User Checkpoint Takode added, not a planned one", () => {
    const added = checkpointRow(true);
    const addedRun = setup(question(), new Map([["q-12", added]]));
    addedRun.clock.now = T0 + 31 * MINUTE;
    addedRun.proceed.check();
    expect(added).toMatchObject({ status: "WORKING", openQuestions: ["n-3"] });

    const planned = checkpointRow(false);
    const plannedRun = setup(question(), new Map([["q-12", planned]]));
    plannedRun.clock.now = T0 + 31 * MINUTE;
    plannedRun.proceed.check();
    expect(planned).toMatchObject({ status: "USER_CHECKPOINTING", waitForInput: ["n-3"] });
  });

  // One default must not release the other questions on the card: the quest stays blocked and the
  // message names what still waits.
  it("keeps the quest blocked while another question on the card has no default", () => {
    const row = checkpointRow(true);
    const card = question({
      defaultAnswer: undefined,
      questions: [
        { prompt: "Launch the training job?", suggestedAnswers: ["Launch", "Wait"] },
        { prompt: "Layout?", suggestedAnswers: ["A", "B"], defaultAnswer: "A" },
      ],
    });
    const { clock, inject, proceed } = setup(card, new Map([["q-12", row]]));
    clock.now = T0 + 31 * MINUTE;
    proceed.check();
    expect(row).toMatchObject({ status: "USER_CHECKPOINTING", waitForInput: ["n-3"] });
    const text = inject.mock.calls[0]![1] as string;
    expect(text).toContain('- Layout? -> "A"');
    expect(text).toContain("still wait for the user");
    expect(text).toContain("- Launch the training job?");
  });

  // The user wrote in the question's thread after it was asked: the asker decides what that means,
  // so the timer holds instead of saying nobody answered.
  it("holds a question the user replied to in its thread", () => {
    const reply = {
      type: "user_message",
      content: "No, not A. Let me think",
      timestamp: T0 + 20 * MINUTE,
      threadKey: "q-12",
    };
    const elsewhere = { type: "user_message", content: "Unrelated", timestamp: T0 + 21 * MINUTE, threadKey: "q-99" };
    const replied = setup(question(), new Map(), [reply]);
    replied.clock.now = T0 + 31 * MINUTE;
    expect(replied.proceed.check()).toBe(1);
    expect(replied.inject).not.toHaveBeenCalled();
    expect(replied.session.notifications[0]!.proceedHeldAt).toBeDefined();

    const other = setup(question(), new Map(), [elsewhere]);
    other.clock.now = T0 + 31 * MINUTE;
    other.proceed.check();
    expect(other.inject).toHaveBeenCalledTimes(1);
  });

  // A Codex leader's reply still waiting for delivery counts as a reply too, and the hold says why.
  it("holds a question whose reply is still pending delivery", () => {
    const run = setup(question());
    (run.session as any).pendingCodexInputs = [{ content: "Not A", timestamp: T0 + 25 * MINUTE, threadKey: "q-12" }];
    run.clock.now = T0 + 31 * MINUTE;
    run.proceed.check();
    expect(run.inject).not.toHaveBeenCalled();
    expect(run.session.notifications[0]).toMatchObject({ proceedHeldBy: "reply" });
  });

  // The quests the question guards are recorded, and the message names them.
  it("records and names the quests it guards", () => {
    const run = setup(question());
    run.clock.now = T0 + 31 * MINUTE;
    run.proceed.check();
    expect(run.session.notifications[0]!.guardedQuestIds).toEqual(["q-12"]);
    expect(run.inject.mock.calls[0]![1]).toContain("Takode refuses Work -> Memory, landing and completing q-12");
  });

  // Only questions with a default are named; a single question uses the summary.
  it("lists each question with a default answer", () => {
    expect(
      defaultItems(
        question({
          defaultAnswer: undefined,
          questions: [
            { prompt: "Run the smoke on the shared pool?", suggestedAnswers: ["Yes", "No"] },
            { prompt: "Build the rain check?", suggestedAnswers: ["Yes", "No"], defaultAnswer: "Yes" },
          ],
        }),
      ),
    ).toEqual([{ prompt: "Build the rain check?", defaultAnswer: "Yes" }]);
    expect(defaultItems(question())).toEqual([
      { prompt: "Build the rain check next?", defaultAnswer: "Yes, build it" },
    ]);
  });
});
