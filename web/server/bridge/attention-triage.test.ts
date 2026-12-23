import { describe, expect, it, vi } from "vitest";
import {
  attentionLabelRequests,
  labelArrivedAt,
  labelAttentionItems,
  labelsLeft,
  markAttentionItemsSeen,
  projectedAttentionTriage,
  putOffAttentionItem,
  setUserAvailability,
  undoPutOff,
} from "./attention-triage.js";
import { questSources } from "../quest-source-index.js";
import { syncPutOffItems } from "./put-off-items.js";
import { urgentFrom } from "../../shared/attention-order.js";

// A leader session as the triage code reads it: its state, questions, unread results, marks and board.
function leader() {
  return {
    id: "leader",
    state: { isOrchestrator: true } as Record<string, any>,
    notifications: [] as any[],
    messageHistory: [] as any[],
    board: new Map<string, any>(),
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

function unread(
  session: ReturnType<typeof leader>,
  id: string,
  threadKey: string,
  timestamp: number,
  unreadReason: "answer" | "quest-complete" = "answer",
) {
  session.notifications.push({
    id,
    category: "review",
    summary: `Answer in ${threadKey} | Done`,
    timestamp,
    messageId: `m-${id}`,
    threadKey,
    questId: threadKey,
    unreadReason,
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

  // Later is pressed on a thread's one row, so what else waits in the thread goes with its question, and
  // comes back with it.
  it("puts off a thread's unread results with its question", () => {
    const session = leader();
    question(session, "n-1", "q-7", 1_000);
    unread(session, "n-2", "q-7", 1_500);
    unread(session, "n-3", "q-8", 1_500);
    const d = deps();
    putOffAttentionItem(session, "n-1", d, 3_000);
    syncPutOffItems(session, 3_100);
    expect(session.notifications.map((item) => item.later ?? false)).toEqual([true, true, false]);
    undoPutOff(session, "n-1", d, 3_200);
    syncPutOffItems(session, 3_300);
    expect(session.notifications.some((item) => item.later)).toBe(false);
  });

  // "It has landed" after a report nobody read yet used to take the whole thread to FYI (Dec 22).
  it("keeps an unread report's place when a later result asks for less", () => {
    const session = leader();
    unread(session, "n-1", "q-7", 1_000);
    const d = deps();
    const label = () => session.state.leaderTriage["q-7"].label;
    const give = (effort: "think" | "fyi", at: number) =>
      labelAttentionItems(
        session,
        [{ ...line("q-7"), effort, waits: "none", step: effort }],
        { through: at, now: at },
        d,
      );
    give("think", 2_000);
    unread(session, "n-2", "q-7", 3_000);
    give("fyi", 4_000);
    expect(label()).toMatchObject({ effort: "think", step: "think", through: 4_000 });
    // Judged again with nothing newer: a correction, which stands.
    give("fyi", 5_000);
    expect(label().effort).toBe("fyi");
    // The report was read: only the newer result is left to judge.
    give("think", 6_000);
    session.notifications.forEach((item) => (item.done = true));
    unread(session, "n-3", "q-7", 7_000);
    give("fyi", 8_000);
    expect(label().effort).toBe("fyi");
  });

  // What the order needs for Keep going: when the user last wrote in the item's thread, and in one it is
  // linked to (a quest filed there), from their own messages only and only while recent.
  it("projects where the user just wrote, and what is linked to it", () => {
    const session = leader();
    const now = Date.now();
    const said = (threadKey: string, minutesAgo: number, agentSource?: object) => ({
      type: "user_message",
      id: `u-${threadKey}-${minutesAgo}`,
      content: "Look into it",
      timestamp: now - minutesAgo * 60_000,
      threadKey,
      ...(threadKey.startsWith("q-") ? { questId: threadKey } : {}),
      ...(agentSource ? { agentSource } : {}),
    });
    session.messageHistory.push(said("q-9", 90), said("q-7", 5), said("q-9", 1, { sessionId: "timer" }));
    for (const thread of ["q-7", "q-8", "q-9"]) unread(session, `n-${thread}`, thread, now - 30_000);
    const source = vi
      .spyOn(questSources, "get")
      .mockImplementation((questId) =>
        questId === "q-8" ? { sessionId: "leader", messageId: "m", threadKey: "q-7", timestamp: 1 } : undefined,
      );
    const projected = projectedAttentionTriage(session);
    source.mockRestore();
    expect(projected["q-7"]).toMatchObject({ wroteAt: now - 5 * 60_000 });
    expect(projected["q-8"]).toEqual({ nearAt: now - 5 * 60_000 });
    expect(projected["q-9"]).toBeUndefined();
  });

  // At most 60 labels reach the browsers. Newer labels of threads already dealt with must not push out
  // the older one of a thread that still waits: its row would silently lose its second line.
  it("keeps the label of what waits when there are more than fit", () => {
    const session = leader();
    question(session, "n-1", "q-7");
    const d = deps();
    labelAttentionItems(session, [line("n-1")], { through: 1_000, now: 2_000 }, d);
    const dealtWith = Array.from({ length: 70 }, (_, index) => line(`q-${100 + index}`));
    labelAttentionItems(session, dealtWith, { through: 3_000, now: 4_000 }, d);
    const projected = projectedAttentionTriage(session);
    expect(Object.keys(projected)).toHaveLength(60);
    expect(projected["n-1"]?.label?.step).toBeTruthy();
  });

  // What a Scribe is asked to label beyond its message's new results: unlabelled questions, threads
  // with a result newer than their label, marked threads without one; and labels to redo after two
  // Not nows or a passed time.
  it("asks for labels that are missing, stale or put off twice", () => {
    const session = leader();
    question(session, "n-1", "q-1");
    unread(session, "n-2", "q-2", 3_000);
    unread(session, "n-3", "q-3", 3_000);
    session.state.leaderYourTurn = { "q-4": { note: "Pick one", setAt: 1_000 } };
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

  // An ask the user keeps looking at and leaving unanswered may be too big as it stands: after a few
  // looks since its label it is judged again, with the count, which further looks update without
  // making it a new occasion. A new label starts the count again.
  it("asks to label an item again once the user keeps looking at it without answering", () => {
    const session = leader();
    question(session, "n-1", "q-1");
    const d = deps();
    labelAttentionItems(session, [line("n-1")], { through: 1_000, now: 1_000 }, d);
    for (const at of [2_000, 3_000, 4_000]) markAttentionItemsSeen(session, ["n-1"], at - 500, d, at);
    expect(attentionLabelRequests(session, new Set(), 10_000).again).toEqual([]);

    markAttentionItemsSeen(session, ["n-1"], 4_500, d, 5_000);
    const fourth = attentionLabelRequests(session, new Set(), 10_000).again;
    expect(fourth).toEqual([
      expect.objectContaining({
        ref: "n-1",
        why: "the user keeps looking at it without answering",
        since: 2_000,
        looks: { count: 4, since: 2_000 },
      }),
    ]);
    markAttentionItemsSeen(session, ["n-1"], 5_500, d, 6_000);
    expect(attentionLabelRequests(session, new Set(), 10_000).again[0]).toMatchObject({
      why: fourth[0]!.why,
      since: 2_000,
      looks: { count: 5 },
    });

    labelAttentionItems(session, [line("n-1")], { through: 7_000, now: 7_000 }, d);
    markAttentionItemsSeen(session, ["n-1"], 7_500, d, 8_000);
    expect(session.state.leaderTriage["n-1"].looks).toEqual({ count: 1, since: 8_000 });
    expect(attentionLabelRequests(session, new Set(), 10_000).again).toEqual([]);
  });

  // A finished quest's notice follows the answer holding the decision by a minute or two: it must
  // not make that answer's fresh label stale (its step would vanish right after arriving). Alone, it
  // is still news to label.
  it("lets a finished quest's notice leave the answer's label current", () => {
    const session = leader();
    unread(session, "n-2", "q-2", 3_000);
    labelAttentionItems(session, [line("q-2")], { through: 3_500, now: 3_600 }, deps());
    unread(session, "n-3", "q-2", 4_000, "quest-complete");
    expect(attentionLabelRequests(session, new Set(), 10_000).unlabeled).toEqual([]);
    unread(session, "n-4", "q-9", 4_000, "quest-complete");
    expect(attentionLabelRequests(session, new Set(), 10_000).unlabeled.map((item) => item.ref)).toEqual(["q-9"]);
  });

  // An open question's step can change while the question stays open: a new overview arrives (read
  // or not), the user says something in its thread without answering it, or the board stops (or
  // starts) pausing work on it. Each asks once per occasion.
  it("asks to label an open question again when its thread or the board moves on", () => {
    const session = leader();
    question(session, "n-1", "q-1");
    session.board.set("q-1", { questId: "q-1", createdAt: 0, waitForInput: ["n-1"] });
    labelAttentionItems(session, [line("n-1")], { through: 2_000, now: 2_000 }, deps());
    expect(attentionLabelRequests(session, new Set(), 2_500).again).toEqual([]);

    unread(session, "n-2", "q-1", 3_000);
    session.notifications[1].done = true;
    expect(attentionLabelRequests(session, new Set(), 3_500).again).toEqual([
      expect.objectContaining({ ref: "n-1", why: "a new result arrived in its thread", since: 3_000 }),
    ]);
    labelAttentionItems(session, [line("n-1")], { through: 4_000, now: 4_000 }, deps());

    session.messageHistory.push({
      type: "user_message",
      content: "I haven't read the reports yet",
      timestamp: 5_000,
      threadRefs: [{ threadKey: "q-1", questId: "q-1", source: "explicit", attachedAt: 5_000 }],
    });
    expect(attentionLabelRequests(session, new Set(), 5_500).again).toEqual([
      expect.objectContaining({ ref: "n-1", why: "the user wrote in its thread without answering it" }),
    ]);
    labelAttentionItems(session, [line("n-1")], { through: 6_000, now: 6_000 }, deps());

    // The leader ends the checkpoint by hand: the question stays open but no longer pauses work.
    session.board.set("q-1", { questId: "q-1", createdAt: 0, openQuestions: ["n-1"] });
    expect(attentionLabelRequests(session, new Set(), 7_000).again).toEqual([
      expect.objectContaining({ ref: "n-1", why: "the board changed what it holds up" }),
    ]);
    // What the board said stays on the server.
    expect(projectedAttentionTriage(session)["n-1"]).not.toHaveProperty("board");
  });

  // After a Scribe's turn: which items its message asked it to label still have no label from it.
  it("tells which asked labels are still missing, and when each item arrived", () => {
    const session = leader();
    question(session, "n-1", "q-1", 1_000);
    unread(session, "n-2", "q-2", 1_500);
    unread(session, "n-3", "q-3", 1_500);
    labelAttentionItems(session, [line("q-3")], { through: 2_000, now: 2_500 }, deps());
    expect(labelsLeft(session, ["n-1", "q-2", "q-3"], 2_000)).toEqual(["n-1", "q-2"]);
    // Read meanwhile: it no longer needs one.
    session.notifications[1].done = true;
    expect(labelsLeft(session, ["n-1", "q-2", "q-3"], 2_000)).toEqual(["n-1"]);
    expect(labelArrivedAt(session, "n-1")).toBe(1_000);
    expect(labelArrivedAt(session, "q-3")).toBe(1_500);
    expect(labelArrivedAt(session, "q-404")).toBeUndefined();
  });

  // Attention order v2: the projection tells browsers what the server knows of each item's work. A
  // question a quest on the board waits on is paused; agent work runs in a thread its leader marked
  // Waiting, unless its quest is only wrapping up in Memory. The board alone doesn't count: quests
  // sit in Work while their workers wait on the user. FYI is refused for anything the user owes, and
  // a not-yet whose work finished asks the Scribe again.
  it("projects paused and working, refuses fyi on asks, and relabels a finished not-yet", () => {
    const session = leader();
    question(session, "n-1", "q-1");
    question(session, "n-2", "q-2");
    unread(session, "n-3", "q-3", 2_000);
    unread(session, "n-5", "q-5", 2_000);
    unread(session, "n-6", "q-6", 2_000);
    session.board.set("q-1", { questId: "q-1", createdAt: 0, status: "USER_CHECKPOINTING", waitForInput: ["n-1"] });
    session.board.set("q-3", { questId: "q-3", createdAt: 0, status: "WORKING" });
    session.board.set("q-5", { questId: "q-5", createdAt: 0, status: "WORKING" });
    session.board.set("q-6", { questId: "q-6", createdAt: 0, status: "MEMORY" });
    session.state.leaderThreadStatuses = {
      "q-2": { kind: "waiting" },
      "q-3": { kind: "waiting" },
      "q-6": { kind: "waiting", summary: "final Memory" },
    };
    session.state.leaderYourTurn = { "q-4": { note: "Pick one", setAt: 1_000 } };
    expect(projectedAttentionTriage(session)).toEqual({
      "n-1": { paused: true },
      "n-2": { working: true },
      "q-3": { working: true },
    });

    const result = labelAttentionItems(
      session,
      [
        { ...line("n-2"), effort: "fyi", waits: "none" },
        { ...line("q-4"), effort: "fyi", waits: "none" },
        { ...line("q-3"), effort: "fyi", waits: "none" },
        { ...line("n-2"), effort: "errand", waits: "not-yet", step: "After the fix lands, restart once" },
      ],
      { through: 3_000, now: 3_000 },
      deps(),
    );
    expect(result.saved).toEqual(["q-3", "n-2"]);
    expect(result.skipped.map((item) => item.ref)).toEqual(["n-2", "q-4"]);
    expect(attentionLabelRequests(session, new Set(), 4_000).again).toEqual([]);
    // The work it waited on finished: the Scribe is asked for the user's step.
    session.state.leaderThreadStatuses = {};
    expect(attentionLabelRequests(session, new Set(), 5_000).again).toEqual([
      expect.objectContaining({ ref: "n-2", why: "the work it waited on finished" }),
    ]);
  });

  // A marked thread's label given while its result was unread says what to do with the result. Once
  // the user has read it, the assistant is asked what is left, along with other news only (`rides`):
  // the rows already read right by rule. An unmarked thread has nothing left, and a new label ends it.
  it("asks what is left once the user has read a marked thread's result", () => {
    const session = leader();
    session.state.leaderYourTurn = { "q-1": { note: "Draft a question?", setAt: 1_000 } };
    unread(session, "n-1", "q-1", 1_000);
    unread(session, "n-2", "q-2", 1_000);
    const lines = [line("q-1"), line("q-2")];
    labelAttentionItems(session, lines, { through: 2_000, now: 2_000 }, deps());
    expect(attentionLabelRequests(session, new Set(), 3_000).again).toEqual([]);
    for (const notification of session.notifications) notification.done = true;
    expect(attentionLabelRequests(session, new Set(), 3_000).again).toEqual([
      expect.objectContaining({ ref: "q-1", why: "the user has read its result", rides: true }),
    ]);
    expect(projectedAttentionTriage(session)["q-1"]).toHaveProperty("beforeRead", true);
    labelAttentionItems(session, [line("q-1")], { through: 4_000, now: 4_000 }, deps());
    expect(attentionLabelRequests(session, new Set(), 5_000).again).toEqual([]);
  });

  // A thread's step labelled while work ran there waits as still being worked on; once the work
  // settles, the assistant is asked whether the step still stands (the work may have changed, done
  // or undone it). A `ready` label stood during the work, and an fyi one waits on nothing, so neither
  // is asked; a label given after the work settled ends the ask. The flag stays on the server.
  it("asks again once the work a thread's label was given during settles", () => {
    const session = leader();
    session.state.leaderYourTurn = {
      "q-1": { note: "Listen to an episode", setAt: 1_000 },
      "q-2": { note: "Try episodes 1-10", setAt: 1_000 },
    };
    unread(session, "n-3", "q-3", 1_000);
    session.state.leaderThreadStatuses = {
      "q-1": { kind: "waiting", summary: "ep11 recording" },
      "q-2": { kind: "waiting", summary: "ep11 recording" },
      "q-3": { kind: "waiting", summary: "ep11 recording" },
    };
    labelAttentionItems(
      session,
      [
        { ...line("q-1"), effort: "think", waits: "next", step: "Listen to an episode" },
        { ...line("q-2"), effort: "think", waits: "next", step: "Try episodes 1-10", ready: true },
        { ...line("q-3"), effort: "fyi", waits: "none", step: "Progress" },
      ],
      { through: 2_000, now: 2_000 },
      deps(),
    );
    expect(session.state.leaderTriage["q-2"].label.ready).toBe(true);
    expect(attentionLabelRequests(session, new Set(), 3_000).again).toEqual([]);
    expect(projectedAttentionTriage(session)["q-1"]).toEqual({
      label: expect.objectContaining({ step: "Listen to an episode" }),
      working: true,
    });

    session.state.leaderThreadStatuses = {};
    expect(attentionLabelRequests(session, new Set(), 4_000).again).toEqual([
      expect.objectContaining({ ref: "q-1", why: "the work in its thread settled" }),
    ]);
    labelAttentionItems(
      session,
      [{ ...line("q-1"), effort: "think", waits: "next" }],
      { through: 5_000, now: 5_000 },
      deps(),
    );
    expect(attentionLabelRequests(session, new Set(), 6_000).again).toEqual([]);
  });
});

describe("urgency in hours the user is around", () => {
  // The projection carries when a stated time makes an item urgent, counted in the hours the user is
  // usually around (only the server knows them); without that knowledge it carries nothing and the
  // order uses the clock window.
  it("projects urgentAt from the user's availability", () => {
    const session = leader();
    question(session, "n-1", "q-7");
    const by = new Date(2026, 11, 22, 9).getTime();
    labelAttentionItems(session, [{ ...line("n-1"), effort: "errand", by }], { through: 1_000, now: 2_000 }, deps());
    expect(projectedAttentionTriage(session)["n-1"]).not.toHaveProperty("urgentAt");
    const availability = { usualAway: { fromHour: 3, toHour: 10 } };
    setUserAvailability(() => availability);
    try {
      expect(projectedAttentionTriage(session)["n-1"]?.urgentAt).toBe(
        urgentFrom({ effort: "errand", by }, availability),
      );
      expect(projectedAttentionTriage(session)["n-1"]?.urgentAt).toBe(new Date(2026, 11, 22, 0).getTime());
      // Never stored: it follows the user's habits as they change.
      expect(session.state.leaderTriage["n-1"]).not.toHaveProperty("urgentAt");
    } finally {
      setUserAvailability(() => null);
    }
  });
});
