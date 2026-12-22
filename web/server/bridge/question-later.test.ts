import { describe, expect, it } from "vitest";
import type { AttentionTriage } from "../../shared/attention-triage.js";
import type { SessionNotification } from "../session-types.js";
import { syncQuestionsInLater } from "./question-later.js";

function notif(id: string, overrides: Partial<SessionNotification> = {}): SessionNotification {
  return {
    id,
    category: "needs-input",
    timestamp: 1_000,
    messageId: null,
    done: false,
    threadKey: "q-7",
    ...overrides,
  };
}

function session(notifications: SessionNotification[], triage: AttentionTriage) {
  return { notifications, state: { leaderTriage: { "n-1": triage } } };
}

// The user's Later is kept in the leader's triage; the flag on the question is what quiets its amber,
// counts, badge, ring and reminders, so the two must agree at every change.
describe("syncQuestionsInLater", () => {
  it("quiets a question put in Later, and its ring with it, until it is brought back", () => {
    const question = notif("n-1", { ringDue: true });
    const leader = session([question], { notNowAt: 2_000 });
    expect(syncQuestionsInLater(leader, 3_000)).toBe(true);
    expect(question.later).toBe(true);
    expect(question.ringDue).toBeUndefined();
    expect(syncQuestionsInLater(leader, 3_000)).toBe(false);

    leader.state.leaderTriage["n-1"] = { notNowAt: 2_000, bringAt: 4_000 };
    expect(syncQuestionsInLater(leader, 4_000)).toBe(true);
    expect(question.later).toBeUndefined();
  });

  it("ends when something newer waits in its thread, not in another thread", () => {
    const question = notif("n-1");
    const other = notif("n-2", { category: "review", timestamp: 5_000, threadKey: "q-8" });
    const leader = session([question, other], { notNowAt: 2_000 });
    syncQuestionsInLater(leader, 6_000);
    expect(question.later).toBe(true);
    leader.notifications.push(notif("n-3", { category: "review", timestamp: 7_000 }));
    syncQuestionsInLater(leader, 8_000);
    expect(question.later).toBeUndefined();
  });

  it("ends at the time it was put off until", () => {
    const question = notif("n-1");
    const leader = session([question], { notNowAt: 2_000, laterUntil: 9_000 });
    syncQuestionsInLater(leader, 8_999);
    expect(question.later).toBe(true);
    syncQuestionsInLater(leader, 9_000);
    expect(question.later).toBeUndefined();
  });
});
