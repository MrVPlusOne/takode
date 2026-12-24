import { describe, expect, it } from "vitest";
import type { AttentionTriage } from "../shared/attention-triage.js";
import { buildAttentionList } from "./attention-list.js";

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;

/** The list of a leader whose q-7 has an open question and, unless `read`, a newer unread result. */
function listWith(question: AttentionTriage, read = false) {
  const base = { threadKey: "q-7", questId: "q-7", messageId: null };
  const session = {
    id: "leader",
    state: { isOrchestrator: true, leaderTriage: { "n-1": question } },
    board: new Map(),
    completedBoard: new Map(),
    messageHistory: [],
    notifications: [
      { ...base, id: "n-1", category: "needs-input", summary: "Which cover?", timestamp: NOW - 4 * HOUR, done: false },
      { ...base, id: "n-2", category: "review", summary: "The film", timestamp: NOW - HOUR, done: read },
    ],
  };
  const source = { sessionId: "leader", sessionNum: 7, name: "Leader", isLeader: true, herded: false, session };
  return buildAttentionList([{ ...source, titleOf: () => "Film" }], NOW).map(({ lane, kind }) => `${lane}:${kind}`);
}

const label = { effort: "think" as const, waits: "next" as const, step: "Pick a cover", at: NOW - 3 * HOUR };

// The server's list (the assistant, briefings, result sounds) follows the browsers' rule: nothing unread
// is in Other, so a question there doesn't stand for its thread's results.
describe("buildAttentionList: an unread result in a thread with an open question", () => {
  it("has its own place while the question is dated for later", () => {
    expect(listWith({ label: { ...label, from: NOW + 48 * HOUR } })).toEqual(["read:unread", "scheduled:question"]);
    expect(listWith({ label: { ...label, from: NOW + 48 * HOUR } }, true)).toEqual(["scheduled:question"]);
  });

  it("goes with a question the user can answer now", () => {
    expect(listWith({ label })).toEqual(["step:question"]);
  });
});
