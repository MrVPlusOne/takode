import type { MessageJumpLanding } from "../store-types.js";
import type { SdkSessionInfo, SessionNotification } from "../types.js";
import { attentionLedgerMessageIdForNotificationId } from "./attention-records.js";
import { resolveNotificationOwnerThreadKey } from "./notification-thread.js";
import { navigateToSessionMessageId, navigateToSessionThread, routeSessionRefForId } from "./routing.js";
import { MAIN_THREAD_KEY } from "./thread-projection.js";
import { threadForMessagesOf } from "./leader-threads.js";

export { firstUnreadResult } from "../../shared/first-unread-result.js";

/**
 * Open a notification's session on its owner thread and scroll to the card's anchor message.
 * Unanchored quest-thread prompts fall back to their attention-ledger row; unanchored Main
 * prompts just open the thread.
 */
export function navigateToNotification(
  sessionId: string,
  notification: Pick<SessionNotification, "id" | "messageId" | "threadKey" | "questId" | "unreadReason">,
  sdkSessions: SdkSessionInfo[],
  options: {
    /** The conversation to show the notification in, when not its own thread (its topic's). */
    viewKey?: string;
  } = {},
): void {
  const threadKey = resolveNotificationOwnerThreadKey(notification);
  const routeSessionId = routeSessionRefForId(sessionId, sdkSessions);
  const fallbackMessageId =
    !notification.messageId && threadKey !== MAIN_THREAD_KEY
      ? attentionLedgerMessageIdForNotificationId(notification.id)
      : null;
  const messageId = notification.messageId ?? fallbackMessageId;

  if (messageId) {
    navigateToSessionMessageId(sessionId, messageId, {
      routeSessionId,
      threadKey: options.viewKey ?? threadKey,
      preserveMainThreadRoute: true,
      landing: resultLanding(notification),
    });
    return;
  }

  // Main's messages are read in a leader's log (its Main is a Home).
  navigateToSessionThread(sessionId, threadForMessagesOf(sessionId, threadKey), false, routeSessionId, {
    preserveMainThreadRoute: true,
  });
}

/**
 * Where opening a result lands. A finished quest's result is its Quest complete card, which is
 * not a message: its notification names the last message before the quest completed, often
 * the leader's commentary, so the jump lands on the card instead.
 */
export function resultLanding(notification: Pick<SessionNotification, "unreadReason">): MessageJumpLanding | undefined {
  return notification.unreadReason === "quest-complete" ? "quest-completion" : undefined;
}
