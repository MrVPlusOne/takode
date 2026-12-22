import { describe, expect, it, vi } from "vitest";
import { attentionPlaceRefs, putOffForUser } from "./attention-later.js";
import { wakeDueLaterItems } from "./bridge/attention-triage.js";

/**
 * A leader puts something off for the user (`takode attention later`): what a ref stands for, and a
 * timed Later that goes back to its place when due. The route test (`routes/attention.test.ts`)
 * covers who may do it and the list it changes.
 */
function leaderSession(state: Record<string, unknown>, notifications: unknown[] = []) {
  return {
    id: "leader",
    state: { isOrchestrator: true, ...state } as Record<string, any>,
    notifications: notifications as any[],
  };
}

const question = (id: string, threadKey: string) => ({
  id,
  category: "needs-input",
  summary: `ask ${id}`,
  timestamp: 1,
  threadKey,
  done: false,
});
const answer = (id: string, threadKey: string) => ({ id, category: "review", timestamp: 1, threadKey, done: false });
const by = { sessionId: "leader", why: "remind me tomorrow" };

describe("attentionPlaceRefs", () => {
  // A thread goes whole: its open questions and, when anything else waits there, the thread itself.
  it("stands for a thread's questions and the thread, and for nothing where nothing waits", () => {
    const session = leaderSession({}, [question("n-1", "q-7"), answer("n-2", "q-7"), question("n-3", "q-8")]);
    expect(attentionPlaceRefs(session, "q-7")).toEqual(["n-1", "q-7"]);
    expect(attentionPlaceRefs(session, "q-8")).toEqual(["n-3"]);
    expect(attentionPlaceRefs(session, "n-3")).toEqual(["n-3"]);
    expect(attentionPlaceRefs(session, "q-9")).toEqual([]);
    const marked = leaderSession({ leaderYourMove: { "q-9": { setAt: 1, note: "Pick one" } } });
    expect(attentionPlaceRefs(marked, "q-9")).toEqual(["q-9"]);
  });
});

describe("putOffForUser and wakeDueLaterItems", () => {
  // Nothing is read: the answer stays unread, the question open. When the time comes both go back
  // to their place (brought back) and the phone is told, once per item.
  it("puts a whole thread in Later until a time, then brings it back with a phone alert", () => {
    const session = leaderSession({}, [question("n-1", "q-7"), answer("n-2", "q-7")]);
    const persistSession = vi.fn();
    const triage = putOffForUser(session, "q-7", { until: 5_000, by }, { persistSession }, 1_000);
    expect(triage).toMatchObject({ notNowAt: 1_000, laterUntil: 5_000, putOffBy: by });
    expect(session.state.leaderTriage).toMatchObject({
      "n-1": { laterUntil: 5_000, putOffBy: by },
      "q-7": { laterUntil: 5_000, putOffBy: by },
    });
    expect(session.notifications.every((n) => !n.done)).toBe(true);

    const scheduleNotification = vi.fn();
    expect(wakeDueLaterItems([session], 4_999, { persistSession, scheduleNotification })).toBe(0);
    expect(wakeDueLaterItems([session], 5_000, { persistSession, scheduleNotification })).toBe(2);
    expect(session.state.leaderTriage["n-1"]).toMatchObject({ notNowAt: 1_000, bringAt: 5_000 });
    expect(session.state.leaderTriage["n-1"].laterUntil).toBeUndefined();
    // One alert for the thread: its question.
    expect(scheduleNotification.mock.calls.map(([, category, detail, options]) => [category, detail, options])).toEqual(
      [["question", "Reminder: ask n-1", { skipReadCheck: true, threadKey: "q-7", notificationId: "n-1" }]],
    );
    // Woken once.
    expect(wakeDueLaterItems([session], 9_000, { persistSession, scheduleNotification })).toBe(0);
  });

  // A thread read meanwhile has nothing to remind of: it is brought back quietly.
  it("tells the phone only of what still waits", () => {
    const session = leaderSession({}, [answer("n-2", "q-8")]);
    putOffForUser(session, "q-8", { until: 5_000, by }, { persistSession: () => {} }, 1_000);
    session.notifications[0].done = true;
    const scheduleNotification = vi.fn();
    expect(wakeDueLaterItems([session], 5_000, { persistSession: () => {}, scheduleNotification })).toBe(1);
    expect(scheduleNotification).not.toHaveBeenCalled();
    expect(session.state.leaderTriage["q-8"].laterUntil).toBeUndefined();
  });

  it("does nothing where nothing waits", () => {
    const session = leaderSession({});
    expect(putOffForUser(session, "q-1", { by }, { persistSession: () => {} })).toBeNull();
    expect(putOffForUser(session, "n-1", { by }, { persistSession: () => {} })).toBeNull();
    expect(session.state.leaderTriage).toBeUndefined();
  });
});
