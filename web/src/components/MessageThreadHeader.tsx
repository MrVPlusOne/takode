import { createContext } from "react";
import type { ChatMessage } from "../types.js";
import { leaderMessageThreadKey } from "../../shared/leader-thread-response-routing.js";
import { navigateToSessionMessageId } from "../utils/routing.js";
import { isAllThreadsKey, normalizeThreadKey, threadViewShows } from "../utils/thread-projection.js";
import { isTopicViewKey } from "../../shared/topic-thread-key.js";
import { useThreadDestination } from "../utils/leader-threads.js";
import { TopicThreadLabel } from "./MessageTopicLabel.js";

/**
 * Set by a row that renders a message's header line itself (answer rows), so
 * the message bubble inside it does not repeat the thread link.
 */
export const MessageThreadHeaderOwnedContext = createContext(false);

/**
 * The one thread a message belongs to (see `leaderMessageThreadKey`). Messages
 * with no thread metadata at all (non-leader sessions) belong to no thread.
 */
export function getMessageThreadKey(message: ChatMessage): string | null {
  const metadata = message.metadata;
  if (!metadata) return null;
  const hasThreadMetadata =
    metadata.threadAnswer?.authoredThreadKey ||
    metadata.threadKey !== undefined ||
    metadata.questId !== undefined ||
    (metadata.threadRefs?.length ?? 0) > 0;
  return hasThreadMetadata ? leaderMessageThreadKey(metadata) : null;
}

/**
 * The thread a message's header should link to while `currentThreadKey` is
 * viewed: the message's own thread, unless that is the viewed thread. Without
 * a single selected thread (All Threads), always the message's own thread.
 * `movedTo` is the conversation the message's thread became, if it became one.
 */
export function getMessageThreadLinkKey(
  message: ChatMessage,
  currentThreadKey?: string,
  movedTo?: string | null,
): string | null {
  const threadKey = movedTo ?? getMessageThreadKey(message);
  if (!threadKey || !currentThreadKey || isAllThreadsKey(currentThreadKey)) return threadKey;
  // In a topic conversation the quest strip in the feed already names each message's quest.
  return threadViewShows(currentThreadKey, threadKey) ? null : threadKey;
}

/**
 * `getMessageThreadLinkKey` in a leader's feed: a message written in a thread that was handed off to
 * a quest, or joined onto another thread, belongs to that conversation now. In it the message needs
 * no link; elsewhere the link names that conversation, never the old thread's name.
 */
export function useMessageThreadLinkKey(
  message: ChatMessage | undefined,
  sessionId: string | undefined,
  currentThreadKey?: string,
): string | null {
  const own = message ? getMessageThreadKey(message) : null;
  const movedTo = useThreadDestination(sessionId ?? "", own ?? "");
  return message ? getMessageThreadLinkKey(message, currentThreadKey, movedTo) : null;
}

/**
 * Header line of a feed message: a clickable link to the message's thread. With the message's
 * session and ID, it opens that thread at the message, where the reader expects to land.
 */
export function MessageThreadHeader({
  threadKey,
  onSelectThread,
  message,
}: {
  threadKey: string | null;
  onSelectThread?: (threadKey: string) => void;
  message?: { sessionId?: string; id: string };
}) {
  if (!threadKey) return null;
  // A topic's own thread is named by its topic, and opens its conversation at the message.
  if (isTopicViewKey(threadKey) && message?.sessionId) {
    return <TopicThreadLabel sessionId={message.sessionId} messageId={message.id} topicKey={threadKey} view="" />;
  }
  return (
    <div className="mb-1.5 flex min-w-0" data-testid="message-thread-header">
      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          if (onSelectThread && message?.sessionId) {
            navigateToSessionMessageId(message.sessionId, message.id, { threadKey, preserveMainThreadRoute: true });
          } else onSelectThread?.(threadKey);
        }}
        disabled={!onSelectThread}
        className="cc-thread-link min-w-0 truncate font-mono-code text-[11px] leading-none transition-colors hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cc-primary/35 disabled:cursor-default disabled:no-underline"
        title={`Open thread:${threadKey}`}
        data-testid="thread-source-badge"
      >
        thread:{threadKey}
      </button>
    </div>
  );
}
