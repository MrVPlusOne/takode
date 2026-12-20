import { afterEach, describe, expect, it } from "vitest";
import { finalizeRoutedLeaderResponseMessage } from "./leader-thread-response.js";
import type { BrowserIncomingMessage } from "./session-types.js";
import { questSources } from "./quest-source-index.js";
import {
  findSourceCandidates,
  formatOwnConversationLine,
  ownConversationLine,
  questThreadNote,
  recordLeaderQuestFiling,
  resetQuestSourceHintsForTest,
  threadHoldsNothingForUser,
  type QuestSourceHintSession,
} from "./quest-source-hints.js";

// Producer-shaped leader history rows: the user's requests with their persisted uN, herd events
// and timer firings (inputs that start leader turns), and settled answers and reports.
function request(
  userMessageId: string,
  timestamp: number,
  threadKey: string,
  content = "Fix the feed jump",
): BrowserIncomingMessage {
  return {
    type: "user_message",
    id: `msg-${userMessageId}`,
    content,
    timestamp,
    leaderResponseCoverageVersion: 1,
    leaderUserMessageId: userMessageId,
    threadKey,
    ...(threadKey === "main" ? {} : { questId: threadKey }),
  } as BrowserIncomingMessage;
}

function herdEvent(timestamp: number, threadKey: string): BrowserIncomingMessage {
  return {
    type: "user_message",
    id: `herd-${timestamp}`,
    content: "1 event from 1 session",
    timestamp,
    agentSource: { sessionId: "herd-events", sessionLabel: "Herd Events" },
    threadKey,
    questId: threadKey,
  } as BrowserIncomingMessage;
}

function timerFiring(timestamp: number, threadKey: string): BrowserIncomingMessage {
  return {
    type: "user_message",
    id: `timer-${timestamp}`,
    content: "Check the build",
    timestamp,
    agentSource: { sessionId: "timer:leader", sessionLabel: "Timer" },
    threadKey,
    questId: threadKey,
  } as BrowserIncomingMessage;
}

function answer(messageId: string, timestamp: number, threadKey: string, ids: string[]): BrowserIncomingMessage {
  return {
    type: "assistant",
    message: {
      id: messageId,
      type: "message",
      role: "assistant",
      model: "test",
      content: [{ type: "text", text: `Answer ${messageId}` }],
      stop_reason: "end_turn",
      usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    },
    parent_tool_use_id: null,
    timestamp,
    threadKey,
    ...(threadKey === "main" ? {} : { questId: threadKey }),
    leaderThreadRole: "answer",
    threadAnswer: { version: 2, answerUserMessageIds: ids, observedHistoryLength: 0, authoredThreadKey: threadKey },
  } as BrowserIncomingMessage;
}

/** Appends the leader's answer to these requests as the server settles one, so it covers them. */
function settle(history: BrowserIncomingMessage[], threadKey: string, ids: string[]): void {
  const settled = answer(`settled-${history.length}`, NOW - 500, threadKey, ids) as Record<string, unknown>;
  delete settled.threadAnswer;
  Object.assign(settled, {
    leaderAnswerUserMessageIds: ids,
    leaderAnswerObservedHistoryLength: history.length,
    threadRefs: [{ threadKey, questId: threadKey, source: "explicit", attachedAt: NOW - 500 }],
  });
  history.push(settled as BrowserIncomingMessage);
  const target = { id: "leader", messageHistory: history };
  expect(finalizeRoutedLeaderResponseMessage(target, settled as never)).toMatchObject({ finalized: true });
}

function leader(
  history: BrowserIncomingMessage[],
  turnInputs: number[] = [],
): QuestSourceHintSession & { board: Map<string, BoardTimes>; completedBoard: Map<string, BoardTimes> } {
  return {
    id: "leader",
    messageHistory: history,
    userMessageIdsThisTurn: turnInputs,
    board: new Map(),
    completedBoard: new Map(),
  };
}

type BoardTimes = { createdAt: number; completedAt?: number };

const NOW = 10_000_000;

afterEach(() => {
  resetQuestSourceHintsForTest();
});

describe("requests a quest filed without a source probably answers", () => {
  it("names the request still open in the thread a worker event arrived in (the Dec 19 case)", () => {
    // The user asked u236 in q-61's thread; 43 minutes later a worker event in that thread started
    // the turn that filed the fix quests. The turn's own input is not the user's, so only the
    // open request in its thread can name the request.
    const history = [
      request("u236", NOW - 2_580_000, "q-61", "我觉得 in general 这几个都应该修"),
      herdEvent(NOW - 1000, "q-61"),
    ];
    expect(findSourceCandidates(leader(history, [1]), [], NOW)).toEqual([
      { userMessageId: "u236", threadKey: "q-61", quote: "我觉得 in general 这几个都应该修" },
    ]);
  });

  it("names the user's message the turn received first, then requests open in the threads it works with", () => {
    const history = [
      request("u5", NOW - 5000, "q-3"),
      request("u6", NOW - 100, "main", "Split this into three quests please"),
    ];
    const session = leader(history, [1]);
    session.activeTurnRoute = { threadKey: "q-3", questId: "q-3" };
    expect(findSourceCandidates(session, [], NOW).map((entry) => entry.userMessageId)).toEqual(["u6", "u5"]);
  });

  it("names the source of a sibling quest filed in the same turn", () => {
    // A shell helper filed several quests from one request; one of them got the source.
    const session = leader([request("u7", NOW - 100, "main"), herdEvent(NOW - 50, "q-8")], [1]);
    recordLeaderQuestFiling(session, { questId: "q-20", createdAt: NOW - 10 }, "u7", NOW - 10);
    expect(findSourceCandidates(session, [], NOW).map((entry) => entry.userMessageId)).toEqual(["u7"]);
  });

  it("names nothing for a turn started by a timer or another leader, or for requests older than a week or in Main", () => {
    // Daily briefings and relayed work rightly have no source here.
    const history = [request("u1", NOW - 100, "q-4"), timerFiring(NOW - 10, "q-4")];
    expect(findSourceCandidates(leader(history, [1]), ["q-4"], NOW)).toEqual([]);
    const stale = [
      request("u2", NOW - 8 * 24 * 60 * 60 * 1000, "q-5"),
      request("u3", NOW - 100, "main"),
      herdEvent(NOW - 10, "q-5"),
    ];
    expect(findSourceCandidates(leader(stale, [2]), [], NOW)).toEqual([]);
  });

  it("looks in a follow-up quest's thread, but not at a request already answered", () => {
    const history = [request("u1", NOW - 900, "q-6"), request("u2", NOW - 800, "q-6")];
    settle(history, "q-6", ["u1"]);
    history.push(herdEvent(NOW - 10, "q-9"));
    expect(findSourceCandidates(leader(history, [3]), ["q-6"], NOW).map((entry) => entry.userMessageId)).toEqual([
      "u2",
    ]);
  });
});

describe("the create line", () => {
  it("says the quest is its own conversation, and how to record a likely request", () => {
    expect(formatOwnConversationLine("q-57", [])).toBe(
      "q-57 is its own conversation (no --source-message): its completion makes its thread unread, so post its results there.",
    );
    expect(
      formatOwnConversationLine("q-62", [{ userMessageId: "u236", threadKey: "q-61", quote: "我觉得 in general…" }]),
    ).toBe(
      'q-62 is its own conversation (no --source-message): its completion makes its thread unread. If it helps answer u236 ("我觉得 in general…" in q-61), record that request: `quest edit q-62 --source-message u236`.',
    );
  });

  it("is shown for a quest this leader filed without a source, until it gets one", () => {
    const session = leader([request("u1", NOW - 100, "main")], [0]);
    recordLeaderQuestFiling(session, { questId: "q-9001", createdAt: NOW }, undefined, NOW);
    expect(ownConversationLine("leader", "q-9001")).toContain("--source-message u1");
    expect(ownConversationLine("other-leader", "q-9001")).toBeNull();
    questSources.record([
      {
        questId: "q-9001",
        relationships: { startedFrom: { sessionId: "leader", messageId: "msg-u1", threadKey: "main", timestamp: 1 } },
      },
    ]);
    expect(ownConversationLine("leader", "q-9001")).toBeNull();
  });
});

describe("news about a quest filed without a source", () => {
  it("repeats the create line once, on the quest's first worker event, while the request is still open", () => {
    // Shell pipes hid the create output in two of four incidents; the worker event can't be piped away.
    const history = [request("u236", NOW - 3000, "q-61"), herdEvent(NOW - 1000, "q-61")];
    const session = leader(history, [1]);
    recordLeaderQuestFiling(session, { questId: "q-9002", createdAt: NOW - 500 }, undefined, NOW - 500);
    session.board.set("q-9002", { createdAt: NOW - 400 });
    expect(questThreadNote(session, "q-9002", NOW)).toContain("`quest edit q-9002 --source-message u236`");
    expect(questThreadNote(session, "q-9002", NOW)).toBeNull();
  });

  it("stays quiet on the first worker event once the request was answered after the quest was filed", () => {
    const history: BrowserIncomingMessage[] = [request("u236", NOW - 3000, "q-61"), herdEvent(NOW - 1000, "q-61")];
    const session = leader(history, [1]);
    recordLeaderQuestFiling(session, { questId: "q-9003", createdAt: NOW - 500 }, undefined, NOW - 500);
    history.push(herdEvent(NOW - 200, "q-61"), answer("a-1", NOW - 100, "q-61", ["u236"]));
    session.board.set("q-9003", { createdAt: NOW - 400 });
    expect(questThreadNote(session, "q-9003", NOW)).toBeNull();
  });

  it("says once, on news after it completed, that its thread holds nothing for the user", () => {
    // Three threads turned unread with only a Quest complete card; the completion event now says so.
    const history = [request("u236", NOW - 3000, "q-61"), herdEvent(NOW - 1000, "q-61")];
    const session = leader(history, [1]);
    recordLeaderQuestFiling(session, { questId: "q-9004", createdAt: NOW - 500 }, undefined, NOW - 500);
    session.completedBoard.set("q-9004", { createdAt: NOW - 400, completedAt: NOW - 50 });
    const note = questThreadNote(session, "q-9004", NOW);
    expect(note).toContain(
      "q-9004 is done, and its completion made its thread unread with nothing in it written for the user",
    );
    expect(note).toContain("`quest edit q-9004 --source-message u236`");
    expect(note).toContain("Otherwise post its result in q-9004 as an answer.");
    expect(questThreadNote(session, "q-9004", NOW)).toBeNull();
  });

  it("says nothing at completion when the thread has an answer, or for a completion long past", () => {
    const history = [request("u1", NOW - 3000, "main"), answer("a-1", NOW - 100, "q-9005", [])];
    const session = leader(history);
    session.completedBoard.set("q-9005", { createdAt: NOW - 400, completedAt: NOW - 50 });
    session.completedBoard.set("q-9006", { createdAt: NOW - 400, completedAt: NOW - 2 * 24 * 60 * 60 * 1000 });
    expect(questThreadNote(session, "q-9005", NOW)).toBeNull();
    expect(questThreadNote(session, "q-9006", NOW)).toBeNull();
  });
});

describe("whether a quest's thread holds anything for the user", () => {
  it("counts the user's messages, leader answers and reports since the round started", () => {
    const report = {
      type: "markdown_report",
      id: "r-1",
      timestamp: 500,
      content: "# Findings",
      source: { sourcePath: "report.md", sessionId: "leader" },
      threadKey: "q-3",
      questId: "q-3",
    } as unknown as BrowserIncomingMessage;
    expect(threadHoldsNothingForUser([request("u1", 100, "q-3")], "q-3", 50)).toBe(false);
    // An earlier round's conversation doesn't count for the new round.
    expect(threadHoldsNothingForUser([request("u1", 100, "q-3"), answer("a", 120, "q-3", ["u1"])], "q-3", 200)).toBe(
      true,
    );
    expect(threadHoldsNothingForUser([report], "q-3", 200)).toBe(false);
    expect(threadHoldsNothingForUser([answer("a", 300, "q-3", [])], "q-3", 200)).toBe(false);
    // A request handed off to the quest is its conversation, whenever it was written.
    const handedOff = request("u2", 10, "main");
    (handedOff as { threadRefs?: unknown }).threadRefs = [
      { threadKey: "q-3", questId: "q-3", source: "explicit", attachedAt: 20, attachedBy: "leader" },
    ];
    expect(threadHoldsNothingForUser([handedOff], "q-3", 200)).toBe(false);
  });
});
