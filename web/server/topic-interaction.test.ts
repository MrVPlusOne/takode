import { describe, expect, it } from "vitest";
import { threadInteractionTimes } from "./topic-interaction.js";
import type { BrowserIncomingMessage } from "./session-types.js";

/**
 * The sessions panel's Topics mode orders topics by the rule Recent orders leaders by: when the user
 * and the thread last dealt with each other (their own message, or the leader answering or asking
 * them there). Commentary and herd events don't move a topic.
 */
const user = (threadKey: string, timestamp: number, extra: Record<string, unknown> = {}) =>
  ({ type: "user_message", content: "hi", timestamp, threadKey, ...extra }) as unknown as BrowserIncomingMessage;
const assistant = (threadKey: string, timestamp: number, extra: Record<string, unknown> = {}) =>
  ({
    type: "assistant",
    timestamp,
    threadKey,
    message: { content: [] },
    ...extra,
  }) as unknown as BrowserIncomingMessage;

describe("threadInteractionTimes", () => {
  it("counts the user's messages, answers to them and questions, and nothing else", () => {
    const history = [
      user("q-1", 100),
      assistant("q-1", 150), // commentary
      user("q-2", 200, { agentSource: { sessionId: "herd-events" } }), // a herd event
      assistant("q-2", 300, { threadAnswer: { answerUserMessageIds: ["u7"] } }), // an answer
      assistant("topic:abcdef12", 400, { notification: { category: "needs-input", summary: "?" } }), // a question
    ];
    const times = threadInteractionTimes(history);
    expect(Object.fromEntries(times)).toEqual({ "q-1": 100, "q-2": 300, "topic:abcdef12": 400 });
  });

  it("reads only new messages into what it already knows", () => {
    const history = [user("q-1", 100)];
    const times = threadInteractionTimes(history);
    history.push(user("q-1", 500), user("q-3", 600));
    threadInteractionTimes(history, 1, times);
    expect(Object.fromEntries(times)).toEqual({ "q-1": 500, "q-3": 600 });
  });
});
