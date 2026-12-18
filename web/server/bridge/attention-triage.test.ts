import { describe, expect, it, vi } from "vitest";
import {
  attentionLabelRequests,
  labelAttentionItems,
  projectedAttentionTriage,
  putOffAttentionItem,
} from "./attention-triage.js";

// A leader session as the triage code reads it: its state, questions, unread results and marks.
function leader() {
  return {
    id: "leader",
    state: { isOrchestrator: true } as Record<string, any>,
    notifications: [] as any[],
    messageHistory: [] as any[],
  };
}

function question(session: ReturnType<typeof leader>, id: string, threadKey: string, timestamp = 1_000) {
  session.notifications.push({
    id,
    category: "needs-input",
    summary: "Ship it?",
    timestamp,
    messageId: null,
    threadKey,
    done: false,
  });
}

function unread(session: ReturnType<typeof leader>, id: string, threadKey: string, timestamp: number) {
  session.notifications.push({
    id,
    category: "review",
    summary: `Answer in ${threadKey} | Done`,
    timestamp,
    messageId: `m-${id}`,
    threadKey,
    questId: threadKey,
    unreadReason: "answer",
    done: false,
  });
}

const deps = () => ({ persistSession: vi.fn() });
const line = (ref: string) => ({ ref, effort: "quick" as const, waits: "agent" as const, step: "Say go" });

describe("attention triage", () => {
  // The Scribe labels questions by notification ID and threads by address; a label for something
  // that changed (an answered question) is skipped with the reason instead of landing on it.
  it("labels open questions and threads, and skips answered questions and unknown refs", () => {
    const session = leader();
    question(session, "n-1", "q-7");
    question(session, "n-2", "q-8");
    session.notifications[1].done = true;
    const d = deps();
    const result = labelAttentionItems(
      session,
      [line("n-1"), line("n-2"), line("Q-9"), line("not a thread ref!")],
      { through: 4_000, now: 5_000 },
      d,
    );
    expect(result.saved).toEqual(["n-1", "Q-9"]);
    expect(result.skipped.map((item) => item.ref)).toEqual(["n-2", "not a thread ref!"]);
    expect(d.persistSession).toHaveBeenCalledWith(session);
    // A thread's label covers the results its message listed: those before it was sent.
    expect(session.state.leaderTriage["q-9"].label).toMatchObject({ effort: "quick", at: 5_000, through: 4_000 });
    expect(session.state.leaderTriage["n-1"].label.through).toBeUndefined();
  });

  // Not now counts up and is kept with the label; the projection carries open questions only.
  it("puts items off, counts it, and projects only what still waits", () => {
    const session = leader();
    question(session, "n-1", "q-7");
    const d = deps();
    labelAttentionItems(session, [line("n-1"), line("q-7")], { through: 1_000, now: 2_000 }, d);
    expect(putOffAttentionItem(session, "n-1", d, 3_000)).toMatchObject({ notNowAt: 3_000, notNowCount: 1 });
    expect(putOffAttentionItem(session, "n-1", d, 4_000)).toMatchObject({ notNowAt: 4_000, notNowCount: 2 });
    expect(putOffAttentionItem(session, "n-404", d)).toBeNull();
    expect(Object.keys(projectedAttentionTriage(session)).sort()).toEqual(["n-1", "q-7"]);
    session.notifications[0].done = true;
    expect(Object.keys(projectedAttentionTriage(session))).toEqual(["q-7"]);
  });

  // What a Scribe is asked to label beyond its message's new results: unlabelled questions, threads
  // with a result newer than their label, marked threads without one; and labels to redo after two
  // Not nows or a passed time.
  it("asks for labels that are missing, stale or put off twice", () => {
    const session = leader();
    question(session, "n-1", "q-1");
    unread(session, "n-2", "q-2", 3_000);
    unread(session, "n-3", "q-3", 3_000);
    session.state.leaderYourMove = { "q-4": { note: "Pick one", setAt: 1_000 } };
    const d = deps();
    labelAttentionItems(session, [line("q-2")], { through: 2_000, now: 2_500 }, d);
    labelAttentionItems(session, [line("q-3")], { through: 3_500, now: 3_600 }, d);
    const asks = attentionLabelRequests(session, new Set(), 10_000);
    // q-2's label predates its newest result; q-3's covers it.
    expect(asks.unlabeled.map((item) => item.ref)).toEqual(["n-1", "q-2", "q-4"]);
    expect(asks.again).toEqual([]);

    putOffAttentionItem(session, "q-3", d, 4_000);
    putOffAttentionItem(session, "q-3", d, 5_000);
    const again = attentionLabelRequests(session, new Set(["q-2"]), 10_000);
    expect(again.unlabeled.map((item) => item.ref)).toEqual(["n-1", "q-4"]);
    expect(again.again).toEqual([expect.objectContaining({ ref: "q-3", why: "the user put it off 2 times" })]);
  });
});
