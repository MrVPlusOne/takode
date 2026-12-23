import type { BrowserIncomingMessage } from "../session-types.js";
import { nextLeaderUserMessageId } from "../leader-user-message-id.js";
import type { AdapterBrowserRoutingDeps, AdapterBrowserRoutingSessionLike } from "./adapter-browser-routing-types.js";
import { readThreadOnReply } from "./session-notification-controller.js";
import { clearLeaderThreadStatusForCoveredUserMessage } from "./thread-routing-reminder.js";
import { endYourTurnOnUserMessage } from "./your-turn.js";

/**
 * The user's message to a leader is a request: it gets its session-scoped ID (`uN`) and expects an
 * answer. Writing it in a thread also reads that thread's earlier results (an answer on a question's card
 * doesn't) and ends its Your turn.
 */
export function markLeaderUserRequest(
  session: AdapterBrowserRoutingSessionLike,
  entry: Extract<BrowserIncomingMessage, { type: "user_message" }>,
  threadKey: string,
  deps: AdapterBrowserRoutingDeps,
): void {
  entry.leaderResponseCoverageVersion = 1;
  entry.leaderUserMessageId = nextLeaderUserMessageId(
    session.messageHistory,
    session.pendingCodexInputs.map((input) => input.leaderUserMessageId),
  );
  if (clearLeaderThreadStatusForCoveredUserMessage(session, entry)) {
    deps.invalidateLeaderThreadTabsForSession?.(session.id);
  }
  // Replying in a thread reads its earlier results. Answering a question's card doesn't: it can be done from
  // the message box without the report above ever having been on screen (the user's decision, Dec 22).
  if (!entry.replyContext?.notificationId) readThreadOnReply(session, threadKey, entry.timestamp, deps);
  // Replying there, or commenting on one of its messages from anywhere, ends a thread's Your turn.
  endYourTurnOnUserMessage(session, entry, deps);
}
