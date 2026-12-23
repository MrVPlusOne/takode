/**
 * When the user's message to a leader needs no answer of its own (`leader-thread-response.ts` decides what
 * an answer covers). Both cases used to force a message that told the user nothing, "got it" after a
 * button they pressed and "see the report above", which then stood among their unread results.
 */
import { leaderResponseOwnerThreadKey } from "../shared/leader-thread-response-routing.js";
import { isRootAgentHistoryMessage } from "./root-agent-feed-message.js";
import type { BrowserIncomingMessage } from "./session-types.js";
import { routeFromHistoryEntry, routeKey, threadRouteForTarget } from "./thread-routing-metadata.js";

type UserMessage = Extract<BrowserIncomingMessage, { type: "user_message" }>;

const STARTS_WORK_PATTERN = /\btakode\s+(?:send|spawn|answer|board\s+(?:set|advance|promote)|batch\s+create)\b/;

/** Whether a leader command hands work to someone, after which an earlier Ready no longer describes the thread. */
export function startsWork(entry: BrowserIncomingMessage): boolean {
  if (entry.type !== "assistant" || entry.parent_tool_use_id !== null) return false;
  return entry.message.content.some(
    (block) => block.type === "tool_use" && STARTS_WORK_PATTERN.test(String(block.input?.command ?? "")),
  );
}

/** A reply to a needs-input card that only picks answers it suggested: a decision, not a request. */
export function isPickedAnswer(message: Pick<UserMessage, "replyContext">): boolean {
  return message.replyContext?.picked === true;
}

/**
 * Whether the request at `index`, in the thread that owns it, is settled without an answer:
 * - a report was published there since: it is the answer;
 * - it only picked a card's suggested answer, and the leader started no work there since. Work it
 *   released is owed: its result is answered once, when it exists.
 */
export function settledWithoutAnswer(history: readonly BrowserIncomingMessage[], index: number): boolean {
  const request = history[index];
  if (request?.type !== "user_message") return false;
  const thread = routeKey(threadRouteForTarget(leaderResponseOwnerThreadKey(request) ?? "main"));
  const picked = isPickedAnswer(request);
  let released = false;
  for (let next = index + 1; next < history.length; next += 1) {
    const entry = history[next]!;
    if (entry.type !== "markdown_report" && !(picked && !released && startsWork(entry))) continue;
    if (!isRootAgentHistoryMessage(entry)) continue;
    const route = routeFromHistoryEntry(entry);
    if (!route || routeKey(route) !== thread) continue;
    if (entry.type === "markdown_report") return true;
    released = true;
  }
  return picked && !released;
}
