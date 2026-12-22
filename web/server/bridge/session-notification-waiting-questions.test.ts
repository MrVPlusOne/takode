import { describe, expect, it } from "vitest";
import { listWaitingUserQuestions } from "./session-notification-controller.js";

// Follow-up reminders summarize the questions still waiting for the user. Only open, unmuted needs-input
// prompts count (a snoozed prompt is muted until it wakes), and only from sessions the caller says address
// the user, which leaves out archived sessions and herded workers.

const notif = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  category: "needs-input",
  timestamp: 1000,
  messageId: null,
  done: false,
  ...extra,
});

describe("listWaitingUserQuestions", () => {
  it("lists open, unmuted questions from sessions addressed to the user", () => {
    const sessions = [
      {
        id: "leader",
        notifications: [
          notif("n-1", { questId: "q-7", timestamp: 2000 }),
          notif("n-2", { done: true }),
          notif("n-3", { muted: true }),
          notif("n-4", { muted: true, snoozedUntil: 9_999_999 }),
          notif("n-5", { category: "review" }),
        ],
      },
      { id: "worker", notifications: [notif("n-1")] },
      { id: "plain", notifications: [notif("n-9", { timestamp: 500 })] },
    ];

    const waiting = listWaitingUserQuestions(sessions, (sessionId) => sessionId !== "worker");

    expect(waiting).toEqual([
      {
        key: "leader:n-1",
        sessionId: "leader",
        questId: "q-7",
        askedAt: 2000,
        // A reminder naming only questions is cleared from the phone once each subject is settled.
        subject: { kind: "question", sessionId: "leader", notificationId: "n-1" },
      },
      {
        key: "plain:n-9",
        sessionId: "plain",
        questId: undefined,
        askedAt: 500,
        subject: { kind: "question", sessionId: "plain", notificationId: "n-9" },
      },
    ]);
  });

  // A question in the user's Later until a time is held like a snooze: no follow-ups until then
  // (the Later sweep alerts for it when the time comes); one in Later until news still counts.
  it("leaves out a question in a timed Later until its time", () => {
    const sessions = [
      {
        id: "leader",
        state: {
          leaderTriage: {
            "n-1": { notNowAt: 1_000, laterUntil: 10_000 },
            "n-2": { notNowAt: 1_000 },
          },
        },
        notifications: [notif("n-1"), notif("n-2")],
      },
    ];
    const keys = (now: number) => listWaitingUserQuestions(sessions, () => true, now).map((q) => q.key);
    expect(keys(5_000)).toEqual(["leader:n-2"]);
    expect(keys(10_000)).toEqual(["leader:n-1", "leader:n-2"]);
  });
});
