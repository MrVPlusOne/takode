import { keptThreadHistoryIndex } from "../shared/thread-history-index.js";
import { isRootAgentHistoryMessage } from "./root-agent-feed-message.js";
import type { BrowserIncomingMessage } from "./session-types.js";

/**
 * The few messages of a leader's history that say when the user and the leader last spoke: a
 * history with a kept index gives only those, any other gives every message, so readers still check
 * each message themselves.
 */

type History = ReadonlyArray<BrowserIncomingMessage>;

const keptIndex = (history: History) => keptThreadHistoryIndex(history, isRootAgentHistoryMessage);
const at = (history: History, rows: readonly number[]) => rows.map((row) => history[row]!);

/** Every message that may be the user's. */
export function userMessages(history: History): History {
  const index = keptIndex(history);
  return index ? at(history, index.users) : history;
}

/** Every message that may be an answer or a report to the user. */
export function answerMessages(history: History): History {
  const index = keptIndex(history);
  return index ? at(history, index.answers) : history;
}

/**
 * Whether a message is a settled leader answer that tells the user something. A quiet answer (`A-`)
 * settles their message with what they already know, so nothing treats it as a result: no unread, no
 * alert, no Notify Me result, and a quest that finishes after it still has its result to tell.
 */
export function isResultAnswer(
  message: BrowserIncomingMessage,
): message is Extract<BrowserIncomingMessage, { type: "assistant" }> {
  return message.type === "assistant" && message.threadAnswer !== undefined && !message.threadAnswer.quiet;
}

/** Both, not in history order. */
export function userAndAnswerMessages(history: History): History {
  const index = keptIndex(history);
  return index ? [...at(history, index.users), ...at(history, index.answers)] : history;
}
