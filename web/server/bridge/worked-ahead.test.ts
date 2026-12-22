import { describe, expect, it } from "vitest";
import type { SessionNotification } from "../session-types.js";
import {
  openWorkedAheadQuestions,
  questsGuardedBy,
  questWorkerOf,
  userWaitBlockError,
  workedAheadBlockError,
  workedAheadBlockForWorker,
  workedAheadQuestBlock,
} from "./worked-ahead.js";

function question(overrides: Partial<SessionNotification> = {}): SessionNotification {
  return {
    id: "n-3",
    category: "needs-input",
    summary: "Layout A or B?",
    timestamp: 1,
    messageId: null,
    questId: "q-12",
    done: false,
    ...overrides,
  };
}

// Work done ahead of a question the user has not answered must not land or move the quest on.
describe("worked-ahead guard", () => {
  it("blocks while a question that went ahead is open, for the leader's quest question or the worker's own", () => {
    const leader = { id: "leader", notifications: [question({ proceededAt: 5 })] };
    const worker = { id: "worker", notifications: [question({ id: "n-1", questId: undefined, proceededAt: 5 })] };

    expect(openWorkedAheadQuestions({ leader, questId: "q-12" })).toHaveLength(1);
    expect(openWorkedAheadQuestions({ leader, questId: "q-99" })).toHaveLength(0);
    expect(openWorkedAheadQuestions({ worker })).toHaveLength(1);
    expect(workedAheadBlockError({ leader, questId: "q-12" })).toContain('"Layout A or B?"');
  });

  it("passes once the question is answered, and for questions that never went ahead", () => {
    const answered = { id: "leader", notifications: [question({ proceededAt: 5, done: true })] };
    const noDefault = { id: "leader", notifications: [question()] };
    expect(workedAheadBlockError({ leader: answered, questId: "q-12" })).toBeNull();
    expect(workedAheadBlockError({ leader: noDefault, questId: "q-12" })).toBeNull();
  });

  it("reports an unresolved User Checkpoint first, then work done ahead", () => {
    const leader = { id: "leader", notifications: [question({ proceededAt: 5 })] };
    const base = {
      getSession: (id: string) => (id === "leader" ? leader : undefined),
      leaderSessionId: "leader",
      workerSessionId: "worker",
      questId: "q-12",
      checkpointError: "checkpoint open",
    };
    expect(userWaitBlockError({ ...base, row: { waitForInput: ["n-4"] } })).toBe("checkpoint open");
    expect(userWaitBlockError({ ...base, row: {} })).toContain("refuses Work -> Memory, landing");
  });

  it("names the worker of the quest a leader's question is about", () => {
    const leader = {
      id: "leader",
      board: new Map([["q-12", { questId: "q-12", worker: "worker", createdAt: 1, updatedAt: 1 }]]),
    };
    expect(questWorkerOf(leader, question())).toBe("worker");
    expect(questWorkerOf(leader, question({ questId: "q-99" }))).toBeUndefined();
  });

  // A question asked in a t-N thread and linked to the quest's row (an open question) guards it too.
  it("guards a quest through a question linked to its row, and every row of a worker landing without a quest", () => {
    const row = { questId: "q-12", worker: "worker", createdAt: 1, updatedAt: 1, openQuestions: ["n-5"] };
    const leader = {
      id: "leader",
      board: new Map([["q-12", row]]),
      notifications: [question({ id: "n-5", questId: undefined, threadKey: "t-5", proceededAt: 5 })],
    };
    expect(workedAheadBlockError({ leader, questId: "q-12" })).not.toBeNull();
    expect(workedAheadBlockForWorker([leader, { id: "worker" }], "worker")).not.toBeNull();
    expect(workedAheadBlockForWorker([leader, { id: "other" }], "other")).toBeNull();
    expect(questsGuardedBy(leader, leader.notifications[0]!, [leader])).toEqual(["q-12"]);
    // A worker's own question guards the rows it works on; a question tied to nothing guards none.
    expect(questsGuardedBy({ id: "worker" }, question({ questId: undefined }), [leader])).toEqual(["q-12"]);
    expect(questsGuardedBy({ id: "x" }, question({ questId: undefined }), [leader])).toEqual([]);
  });
  // Queued landings and completions find the quest's leader from its row; a quest with no row falls back
  // to the leader that asks (a forced completion), whose question tagged with the quest still counts.
  it("finds the leader of a quest from its row, else the given leader", () => {
    const leader = {
      id: "leader",
      board: new Map([["q-12", { questId: "q-12", worker: "worker", createdAt: 1, updatedAt: 1 }]]),
      notifications: [question({ proceededAt: 5 })],
    };
    expect(
      workedAheadQuestBlock([{ id: "worker" }, leader], { questId: "q-12", workerSessionId: "worker" }),
    ).not.toBeNull();
    const rowless = { id: "leader", notifications: [question({ proceededAt: 5 })] };
    expect(workedAheadQuestBlock([rowless], { questId: "q-12" })).toBeNull();
    expect(workedAheadQuestBlock([rowless], { questId: "q-12", leaderSessionId: "leader" })).not.toBeNull();
  });
});
