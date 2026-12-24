import { describe, expect, it } from "vitest";
import type { BrowserIncomingMessage } from "../session-types.js";
import type { TurnProgress } from "../../shared/message-progress.js";
import { turnProgress, updateTurnProgress, type TurnProgressSession } from "./message-progress.js";

const START = 1_000_000;

/** A leader's running turn, as the bridge keeps it: history plus the indexes of the messages it took in. */
function turn(startedAt = START): TurnProgressSession & {
  userMessageIdsThisTurn: number[];
  messageHistory: BrowserIncomingMessage[];
} {
  return {
    isGenerating: true,
    generationStartedAt: startedAt,
    messageCountAtTurnStart: 0,
    messageHistory: [],
    userMessageIdsThisTurn: [],
    queuedTurnUserMessageIds: [],
    activeTurnRoute: null,
    state: { isOrchestrator: true },
  };
}

function ask(session: ReturnType<typeof turn>, id: string, threadKey: string, at = START, queued = false) {
  session.messageHistory.push({
    type: "user_message",
    id,
    content: "please",
    timestamp: at,
    threadKey,
    leaderUserMessageId: id,
  } as BrowserIncomingMessage);
  const index = session.messageHistory.length - 1;
  if (queued) session.queuedTurnUserMessageIds = [...session.queuedTurnUserMessageIds, [index]];
  else session.userMessageIdsThisTurn.push(index);
}

function act(session: ReturnType<typeof turn>, threadKey: string, content: { run?: string; say?: string }) {
  const message = {
    type: "assistant",
    parent_tool_use_id: null,
    timestamp: START + 5000,
    threadKey,
    message: {
      id: `m${session.messageHistory.length}`,
      content: [
        ...(content.say ? [{ type: "text", text: content.say }] : []),
        ...(content.run ? [{ type: "tool_use", id: "t", name: "Bash", input: { command: content.run } }] : []),
      ],
    },
  } as unknown as BrowserIncomingMessage;
  session.messageHistory.push(message);
  session.activeTurnRoute = { threadKey };
  return message;
}

/** The steps of the messages the leader hasn't answered yet. */
function messageLines(session: TurnProgressSession, connected = true) {
  return turnProgress(session, connected)?.messages ?? [];
}

describe("turnProgress", () => {
  it("follows a request from reading to its first words in the thread", () => {
    const session = turn();
    ask(session, "u1", "q-1");
    expect(messageLines(session)).toEqual([{ messageId: "u1", step: "reading" }]);
    session.modelAnsweringTurn = START;
    expect(messageLines(session)).toEqual([{ messageId: "u1", step: "thinking" }]);
    act(session, "q-1", { run: "quest create x" });
    expect(messageLines(session)).toEqual([{ messageId: "u1", step: "new-quest" }]);
    act(session, "q-1", { say: "Two quests are under way." });
    expect(messageLines(session)).toEqual([]);
  });

  it("ends with the turn, also when the leader never wrote in the thread", () => {
    const session = turn();
    ask(session, "u1", "q-1");
    session.isGenerating = false;
    expect(messageLines(session)).toEqual([]);
  });

  it("keeps following the request into a quest the leader files for it", () => {
    // The turn began with this message, so work routed to the new quest's thread is still about it.
    const session = turn();
    ask(session, "u1", "q-1");
    act(session, "q-2", { run: "takode board set q-2 --worker 5" });
    expect(messageLines(session)).toEqual([{ messageId: "u1", step: "worker" }]);
  });

  it("ends with words in either thread once the request was handed to a quest", () => {
    // The request shows in both: where it was written, and in the quest that took it over.
    for (const thread of ["q-1", "q-2"]) {
      const session = turn();
      ask(session, "u1", "q-1");
      Object.assign(session.messageHistory[0]!, {
        threadRefs: [{ threadKey: "q-2", questId: "q-2", source: "explicit", attachedAt: START + 1 }],
      });
      act(session, thread, { say: "On it." });
      expect(messageLines(session)).toEqual([]);
    }
  });

  it("says a message sent mid-turn is up next, after the thread being worked on, until the leader gets to it", () => {
    const session = turn();
    ask(session, "u1", "q-1");
    act(session, "q-1", { run: "quest create x" });
    ask(session, "u2", "q-9", START + 20_000, true);
    act(session, "q-1", { run: "takode spawn" });
    expect(messageLines(session)).toEqual([
      { messageId: "u1", step: "worker" },
      { messageId: "u2", step: "queued", behind: { threadKey: "q-1" } },
    ]);
    act(session, "q-9", { run: "takode peek 4" });
    expect(messageLines(session)).toEqual([
      { messageId: "u1", step: "queued", behind: { threadKey: "q-9" } },
      { messageId: "u2", step: "check-workers" },
    ]);
  });

  it("starts over as the message's own turn when the leader takes it up after the current one", () => {
    // The queued turn is promoted: it starts after the message was sent, and after the work of the
    // turn before, which was not about this message.
    const session = turn(START + 60_000);
    ask(session, "u2", "q-9", START + 20_000);
    act(session, "q-1", { run: "takode spawn" });
    session.messageCountAtTurnStart = session.messageHistory.length;
    expect(messageLines(session)).toEqual([{ messageId: "u2", step: "reading" }]);
  });

  it("shows under the newest of several messages in one thread, and never under an agent's or an older turn's", () => {
    const session = turn();
    session.messageHistory.push({
      type: "user_message",
      id: "old",
      content: "earlier",
      timestamp: 1,
      threadKey: "q-3",
      leaderUserMessageId: "old",
    } as BrowserIncomingMessage);
    session.messageHistory.push({ type: "user_message", id: "herd", content: "1 event", timestamp: START } as never);
    session.userMessageIdsThisTurn.push(1);
    ask(session, "u1", "q-1");
    ask(session, "u2", "q-1", START + 500);
    expect(messageLines(session).map((item) => item.messageId)).toEqual(["u2"]);
  });

  it("says so while the leader's program is starting or its context is condensed", () => {
    const session = turn();
    ask(session, "u1", "q-1");
    expect(messageLines(session, false)[0]?.step).toBe("starting");
    session.state.is_compacting = true;
    expect(messageLines(session)[0]?.step).toBe("condensing");
  });

  it("goes on saying what the turn does once the message is answered", () => {
    // Work often goes on after a first short answer; the line used to end there.
    const session = turn();
    ask(session, "u1", "q-1");
    act(session, "q-1", { say: "On it." });
    expect(turnProgress(session)).toEqual({ step: "thinking", messages: [] });
    act(session, "q-1", { run: "takode spawn" });
    expect(turnProgress(session)).toEqual({ step: "worker", messages: [] });
  });

  it("covers a turn no message started, such as one for worker events", () => {
    const session = turn();
    expect(turnProgress(session)).toEqual({ step: "reading", messages: [] });
    act(session, "q-1", { run: "takode peek 4" });
    expect(turnProgress(session)?.step).toBe("check-workers");
  });

  it("follows a worker, whose messages come from its leader and have no thread", () => {
    const session = turn();
    session.state.isOrchestrator = false;
    const leader = { sessionId: "188a55a7-7eb4-4ca0-a351-b8986242948f", sessionLabel: "#1 Leader" };
    session.messageHistory.push({
      type: "user_message",
      id: "w1",
      content: "Work on it",
      timestamp: START,
      agentSource: leader,
    } as BrowserIncomingMessage);
    session.userMessageIdsThisTurn.push(0);
    const work = (content: { run?: string; say?: string }) => {
      const message = act(session, "main", content) as { threadKey?: string };
      delete message.threadKey;
    };
    work({ run: "bun run test src/a.test.ts" });
    expect(turnProgress(session)).toEqual({ step: "tests", messages: [{ messageId: "w1", step: "tests" }] });
    work({ say: "The tests pass." });
    work({ run: "git commit -m done" });
    expect(turnProgress(session)).toEqual({ step: "commit", messages: [] });
  });

  it("leaves out what Takode itself sends a worker, such as a timer", () => {
    const session = turn();
    session.state.isOrchestrator = false;
    session.messageHistory.push({
      type: "user_message",
      id: "t1",
      content: "Timer",
      timestamp: START,
      agentSource: { sessionId: "timer:t1" },
    } as BrowserIncomingMessage);
    session.userMessageIdsThisTurn.push(0);
    expect(turnProgress(session)).toEqual({ step: "reading", messages: [] });
  });
});

describe("updateTurnProgress", () => {
  it("publishes changes only, and only for messages that can change it", () => {
    const session = turn();
    const published: Array<TurnProgress | null> = [];
    const update = (message: BrowserIncomingMessage | null) =>
      updateTurnProgress(session, message, true, (progress) => published.push(progress));
    ask(session, "u1", "q-1");
    update(null);
    update({ type: "tool_progress" } as never);
    // The first streamed event says the model began its answer; later ones say nothing new.
    update({ type: "stream_event", event: {}, parent_tool_use_id: null });
    update({ type: "stream_event", event: {}, parent_tool_use_id: null });
    update(act(session, "q-1", { run: "takode peek 1" }));
    update(act(session, "q-1", { run: "takode peek 2" }));
    session.isGenerating = false;
    update({ type: "status_change", status: "idle" });
    expect(published.map((progress) => progress?.step ?? null)).toEqual(["reading", "thinking", "check-workers", null]);
    expect(session.state.turn_progress).toBeNull();
  });
});
