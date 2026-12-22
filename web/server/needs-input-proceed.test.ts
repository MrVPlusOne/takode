import { describe, expect, it, vi } from "vitest";
import { PROCEED_AHEAD_TAG } from "../shared/working-ahead.js";
import { holdNotificationProceed } from "./bridge/session-notification-controller.js";
import { defaultItems, ProceedAhead } from "./needs-input-proceed.js";
import type { BoardRow, SessionNotification } from "./session-types.js";

const T0 = 1_800_000_000_000;
const MINUTE = 60_000;

function question(overrides: Partial<SessionNotification> = {}): SessionNotification {
  return {
    id: "n-3",
    category: "needs-input",
    summary: "Build the play judge next?",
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

function setup(notification: SessionNotification, board = new Map<string, BoardRow>()) {
  const session = { id: "leader-1", notifications: [notification], board, completedBoard: new Map() };
  const clock = { now: T0 };
  const inject = vi.fn();
  const persistSession = vi.fn();
  const proceed = new ProceedAhead({
    sessions: () => [session],
    isLive: () => true,
    sessionNum: () => 7,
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
    expect(text).toContain(PROCEED_AHEAD_TAG);
    expect(text).toContain("[Build the play judge next?](session:7:notification:3)");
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

  // A leader's question that holds its quest in a User Checkpoint stops blocking when it goes ahead.
  it("releases the quest's User Checkpoint", () => {
    const row: BoardRow = {
      questId: "q-12",
      status: "USER_CHECKPOINTING",
      createdAt: 1,
      updatedAt: 1,
      waitForInput: ["n-3"],
      autoCheckpoint: { checkpointIndex: 1 },
      journey: {
        mode: "active",
        phaseIds: ["work", "user-checkpoint", "work", "memory"],
        activePhaseIndex: 1,
        currentPhaseId: "user-checkpoint",
      },
    };
    const { clock, proceed } = setup(question(), new Map([["q-12", row]]));
    clock.now = T0 + 31 * MINUTE;
    proceed.check();
    expect(row).toMatchObject({ status: "WORKING", openQuestions: ["n-3"] });
  });

  // Only questions with a default are named; a single question uses the summary.
  it("lists each question with a default answer", () => {
    expect(
      defaultItems(
        question({
          defaultAnswer: undefined,
          questions: [
            { prompt: "Run the smoke on the shared pool?", suggestedAnswers: ["Yes", "No"] },
            { prompt: "Build the play judge?", suggestedAnswers: ["Yes", "No"], defaultAnswer: "Yes" },
          ],
        }),
      ),
    ).toEqual([{ prompt: "Build the play judge?", defaultAnswer: "Yes" }]);
    expect(defaultItems(question())).toEqual([
      { prompt: "Build the play judge next?", defaultAnswer: "Yes, build it" },
    ]);
  });
});
