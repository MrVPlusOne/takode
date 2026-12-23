import { describe, expect, it } from "vitest";
import type { AttentionTriage } from "../../shared/attention-triage.js";
import type { SessionNotification } from "../session-types.js";
import { keepPutOffThroughTurn, syncPutOffItems } from "./put-off-items.js";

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
describe("syncPutOffItems", () => {
  it("quiets a question put in Later, and its ring with it, until it is brought back", () => {
    const question = notif("n-1", { ringDue: true });
    const leader = session([question], { notNowAt: 2_000 });
    expect(syncPutOffItems(leader, 3_000)).toBe(true);
    expect(question.later).toBe(true);
    expect(question.ringDue).toBeUndefined();
    expect(syncPutOffItems(leader, 3_000)).toBe(false);

    leader.state.leaderTriage["n-1"] = { notNowAt: 2_000, bringAt: 4_000 };
    expect(syncPutOffItems(leader, 4_000)).toBe(true);
    expect(question.later).toBeUndefined();
  });

  it("without a time, comes back for good when something newer waits in its thread, not in another", () => {
    const question = notif("n-1");
    const other = notif("n-2", { category: "review", timestamp: 5_000, threadKey: "q-8" });
    const leader = session([question, other], { notNowAt: 2_000 });
    syncPutOffItems(leader, 6_000);
    expect(question.later).toBe(true);
    leader.notifications.push(notif("n-3", { category: "review", timestamp: 7_000 }));
    syncPutOffItems(leader, 8_000);
    expect(question.later).toBeUndefined();
    // Reading that result doesn't put the question away again.
    leader.notifications.at(-1)!.done = true;
    syncPutOffItems(leader, 9_000);
    expect(question.later).toBeUndefined();
    expect(leader.state.leaderTriage["n-1"]).toMatchObject({ bringAt: 8_000 });
  });

  // The user told their leader some covers could wait until Saturday, while its thread went on
  // bringing results every day.
  it("waits for its time whatever arrives in its thread, whose own results come back at once", () => {
    const question = notif("n-1");
    const result = notif("n-2", { category: "review" });
    const leader = session([question, result], { notNowAt: 2_000, laterUntil: 9_000 });
    leader.state.leaderTriage = {
      ...leader.state.leaderTriage,
      "q-7": { notNowAt: 2_000, laterUntil: 9_000 },
    } as never;
    syncPutOffItems(leader, 3_000);
    expect([question.later, result.later]).toEqual([true, true]);
    leader.notifications.push(notif("n-3", { category: "review", timestamp: 7_000 }));
    syncPutOffItems(leader, 8_000);
    expect([question.later, result.later]).toEqual([true, undefined]);
  });

  // The leader puts it off, then says so in its answer, which settles as the turn ends.
  it("stays away through the answer of the turn that put it off, not through a later one", () => {
    const question = notif("n-1");
    const leader = {
      id: "leader",
      ...session([question], { notNowAt: 2_000, putOffBy: { sessionId: "leader", why: "covers can wait" } }),
    };
    keepPutOffThroughTurn(leader, 1_500, 3_000);
    leader.notifications.push(notif("n-2", { category: "review", timestamp: 2_900 }));
    syncPutOffItems(leader, 3_000);
    expect(question.later).toBe(true);
    keepPutOffThroughTurn(leader, 4_000, 5_000);
    leader.notifications.push(notif("n-3", { category: "review", timestamp: 4_900 }));
    syncPutOffItems(leader, 5_000);
    expect(question.later).toBeUndefined();
  });

  it("ends at the time it was put off until", () => {
    const question = notif("n-1");
    const leader = session([question], { notNowAt: 2_000, laterUntil: 9_000 });
    syncPutOffItems(leader, 8_999);
    expect(question.later).toBe(true);
    syncPutOffItems(leader, 9_000);
    expect(question.later).toBeUndefined();
  });
});
