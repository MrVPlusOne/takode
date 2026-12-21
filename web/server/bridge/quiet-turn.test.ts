/**
 * Tests for the server-side quiet decision at turn end: the worker's marker is a
 * request, and Takode delivers the turn normally whenever the leader may need it.
 */
import { describe, it, expect } from "vitest";
import { resolveQuietTurn, type QuietTurnSession } from "./quiet-turn.js";
import type { TakodeTurnEndEventData } from "../session-types.js";
import { HOST_EXEC_MESSAGE_SOURCE } from "../../shared/host-exec.js";
import { MEMORY_CORRECTION_MESSAGE_SOURCE } from "../../shared/memory-correction.js";

const MARKED_TEXT = "No alert (2 PM check).\n\n{[(Quiet: 2 PM check, nothing new)]}";

function assistant(text: string, extra: Record<string, unknown> = {}) {
  return { type: "assistant", message: { content: [{ type: "text", text }] }, ...extra };
}

/** A worker turn started by its own timer firing, ending with `lastText`. */
function timerTurn(lastText = MARKED_TEXT, overrides: Partial<QuietTurnSession> = {}): QuietTurnSession {
  return {
    id: "worker-1",
    messageCountAtTurnStart: 1,
    userMessageIdsThisTurn: [1],
    messageHistory: [
      assistant("earlier turn"),
      { type: "user_message", content: "[⏰ Timer t1 reminder]", agentSource: { sessionId: "timer:t1" } },
      assistant(lastText),
    ],
    ...overrides,
  };
}

const RESULT: TakodeTurnEndEventData = { reason: "result", duration_ms: 1000 };
const WITH_TIMER = { hasResumeSource: () => true };

describe("resolveQuietTurn", () => {
  it("accepts the marker on a timer-started turn that something will resume", () => {
    expect(resolveQuietTurn(timerTurn(), RESULT, 0, WITH_TIMER)).toEqual({
      quiet: { summary: "2 PM check, nothing new" },
    });
  });

  it("returns nothing for a turn without the marker, so it reaches the leader as today", () => {
    expect(resolveQuietTurn(timerTurn("Found a new alert."), RESULT, 0, WITH_TIMER)).toEqual({});
  });

  it("ignores a marker that is not in the turn's last text", () => {
    // A finding written after the marker must not hide behind it.
    const session = timerTurn();
    session.messageHistory.push(assistant("Wait, a new alert appeared."));
    expect(resolveQuietTurn(session, RESULT, 0, WITH_TIMER)).toEqual({});
  });

  it("ignores subagent messages when finding the turn's last text", () => {
    const session = timerTurn();
    session.messageHistory.push(assistant("subagent output", { parent_tool_use_id: "tool-1" }));
    expect(resolveQuietTurn(session, RESULT, 0, WITH_TIMER).quiet?.summary).toBe("2 PM check, nothing new");
  });

  it("delivers turns that answered a leader or user message", () => {
    const fromLeader = timerTurn(MARKED_TEXT, {
      messageHistory: [
        assistant("earlier turn"),
        { type: "user_message", content: "status?", agentSource: { sessionId: "leader-session-id" } },
        assistant(MARKED_TEXT),
      ],
    });
    const fromUser = timerTurn(MARKED_TEXT, {
      messageHistory: [assistant("earlier turn"), { type: "user_message", content: "hi" }, assistant(MARKED_TEXT)],
    });
    for (const session of [fromLeader, fromUser]) {
      expect(resolveQuietTurn(session, RESULT, 0, WITH_TIMER)).toEqual({
        quiet_ignored: "the turn answered a leader or user message",
      });
    }
  });

  it("accepts the marker on turns started only by `takode exec` completions and timers", () => {
    // A worker running many background commands is woken by each completion notice;
    // reacting to one is not answering a leader or user, so its quiet marker holds.
    const execDone = { type: "user_message", content: "Command finished", agentSource: HOST_EXEC_MESSAGE_SOURCE };
    const timerFired = {
      type: "user_message",
      content: "[⏰ Timer t1 reminder]",
      agentSource: { sessionId: "timer:t1" },
    };
    const execOnly = timerTurn(MARKED_TEXT, {
      userMessageIdsThisTurn: [1, 2],
      messageHistory: [assistant("earlier turn"), execDone, execDone, assistant(MARKED_TEXT)],
    });
    const execAndTimer = timerTurn(MARKED_TEXT, {
      userMessageIdsThisTurn: [1, 2],
      messageHistory: [assistant("earlier turn"), execDone, timerFired, assistant(MARKED_TEXT)],
    });
    for (const session of [execOnly, execAndTimer]) {
      expect(resolveQuietTurn(session, RESULT, 0, WITH_TIMER)).toEqual({
        quiet: { summary: "2 PM check, nothing new" },
      });
    }

    // A leader message joining the same turn still forces delivery.
    const execAndLeader = timerTurn(MARKED_TEXT, {
      userMessageIdsThisTurn: [1, 2],
      messageHistory: [
        assistant("earlier turn"),
        execDone,
        { type: "user_message", content: "status?", agentSource: { sessionId: "leader-session-id" } },
        assistant(MARKED_TEXT),
      ],
    });
    expect(resolveQuietTurn(execAndLeader, RESULT, 0, WITH_TIMER)).toEqual({
      quiet_ignored: "the turn answered a leader or user message",
    });
  });

  it("delivers when nothing will resume the worker", () => {
    // Without a timer, job or queue, a quiet worker would silently stop.
    expect(resolveQuietTurn(timerTurn(), RESULT, 0, { hasResumeSource: () => false })).toEqual({
      quiet_ignored: "nothing will resume the worker",
    });
  });

  it.each<[string, TakodeTurnEndEventData, Partial<QuietTurnSession>, string]>([
    ["interrupted", { ...RESULT, interrupted: true }, {}, "the turn was interrupted"],
    ["ended without a result", { ...RESULT, reason: "cli_disconnect" }, {}, "the turn was interrupted"],
    ["failed", { ...RESULT, is_error: true }, {}, "the turn failed"],
    ["asked a decision", { ...RESULT, awaiting_decision: true }, {}, "the turn asked a question"],
    [
      "created a needs-input notification",
      RESULT,
      { notifications: [{ category: "needs-input", timestamp: 500 }] },
      "the turn asked a question",
    ],
    ["has an open permission", RESULT, { pendingPermissions: { size: 1 } }, "a permission request is open"],
    [
      "changed the quest status",
      { ...RESULT, questChange: { questId: "q-1", from: "in_progress", to: "done" } },
      {},
      "the quest status changed",
    ],
  ])("delivers a quiet-marked turn that %s", (_label, turn, overrides, reason) => {
    expect(resolveQuietTurn(timerTurn(MARKED_TEXT, overrides), turn, 100, WITH_TIMER)).toEqual({
      quiet_ignored: reason,
    });
  });

  it("keeps a Scribe's routine turns silent without a marker, but delivers its questions and replies to its leader", () => {
    const scribe = { hasResumeSource: () => false, isScribe: () => true };
    const libraryRequest = timerTurn("Updated the T7 run page.", {
      messageHistory: [
        assistant("earlier turn"),
        { type: "user_message", content: "Update the topic pages", agentSource: { sessionId: "library" } },
        assistant("Updated the T7 run page."),
      ],
    });
    // Takode resumes a Scribe with its next request, so nothing else needs to.
    expect(resolveQuietTurn(libraryRequest, RESULT, 0, scribe)).toEqual({
      quiet: { summary: "Scribe update", silent: true },
    });
    expect(resolveQuietTurn(libraryRequest, { ...RESULT, is_error: true }, 0, scribe)).toEqual({
      quiet_ignored: "the turn failed",
    });
    const leaderAsked = timerTurn("Done: I re-filed the twin's quests.", {
      messageHistory: [
        assistant("earlier turn"),
        { type: "user_message", content: "Re-file the twin", agentSource: { sessionId: "leader-1" } },
        assistant("Done: I re-filed the twin's quests."),
      ],
    });
    expect(resolveQuietTurn(leaderAsked, RESULT, 0, scribe)).toEqual({
      quiet_ignored: "the turn answered a leader or user message",
    });
  });

  describe("leader notes that need no reply", () => {
    const note = {
      type: "user_message",
      content: "No need to report each one",
      agentSource: { sessionId: "leader-1" },
    };

    it("accepts the marker on a turn that only took in a no-reply note, even with nothing to resume the worker", () => {
      // The leader sent the note and expects no answer, so a quiet acknowledgment hides nothing.
      const session = timerTurn("Understood.\n\n{[(Quiet: noted)]}", {
        messageHistory: [
          assistant("earlier turn"),
          { ...note, noReply: true },
          assistant("Understood.\n\n{[(Quiet: noted)]}"),
        ],
      });
      expect(resolveQuietTurn(session, RESULT, 0, { hasResumeSource: () => false })).toEqual({
        quiet: { summary: "noted" },
      });
    });

    it("still needs something to resume the worker when the note only joined a turn a timer started", () => {
      // The waiver is for acknowledging the note; a timer turn may have done real work after it.
      const session = timerTurn("Checked.\n\n{[(Quiet: noted)]}", {
        userMessageIdsThisTurn: [1, 2],
        messageHistory: [
          assistant("earlier turn"),
          { type: "user_message", content: "[⏰ Timer t1 reminder]", agentSource: { sessionId: "timer:t1" } },
          { ...note, noReply: true },
          assistant("Checked.\n\n{[(Quiet: noted)]}"),
        ],
      });
      expect(resolveQuietTurn(session, RESULT, 0, { hasResumeSource: () => false })).toEqual({
        quiet_ignored: "nothing will resume the worker",
      });
    });

    it("still delivers a turn that answered the same note sent as an ordinary message", () => {
      const session = timerTurn("Understood.\n\n{[(Quiet: noted)]}", {
        messageHistory: [assistant("earlier turn"), note, assistant("Understood.\n\n{[(Quiet: noted)]}")],
      });
      expect(resolveQuietTurn(session, RESULT, 0, WITH_TIMER)).toEqual({
        quiet_ignored: "the turn answered a leader or user message",
      });
    });
  });

  it("accepts the marker on a turn started by a memory correction", () => {
    // Rereading a corrected note and finding nothing changed is not answering anyone.
    const session = timerTurn(MARKED_TEXT, {
      messageHistory: [
        assistant("earlier turn"),
        { type: "user_message", content: "[Memory correction] ...", agentSource: MEMORY_CORRECTION_MESSAGE_SOURCE },
        assistant(MARKED_TEXT),
      ],
    });
    expect(resolveQuietTurn(session, RESULT, 0, WITH_TIMER)).toEqual({ quiet: { summary: "2 PM check, nothing new" } });
  });
});
