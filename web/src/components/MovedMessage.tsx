import { createContext, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { markdownToPlainText } from "../../shared/markdown-plain-text.js";
import { useStore } from "../store.js";
import type { ChatMessage } from "../types.js";
import { useSdkSessionRow } from "../hooks/useSdkSessionRow.js";
import {
  notificationLinkState,
  NOTIFICATION_LINK_STATE_LABELS,
  useLinkedNotification,
} from "../utils/question-link-state.js";
import { getNotificationTitle } from "../utils/notification-source-context.js";
import { navigateToSessionMessageId } from "../utils/routing.js";
import { isAllThreadsKey, isMainThreadKey } from "../utils/thread-projection.js";
import { THREAD_STATE_LABELS, useThreadState, type ThreadState } from "../utils/thread-state.js";
import { LinkStatusMarker } from "./LinkStatusMarker.js";
import { NOTIFICATION_LINK_LOOKS } from "./NotificationInlineLink.js";
import { useThreadDestinations } from "../utils/leader-threads.js";
import { getMessageThreadKey, getMessageThreadLinkKey, useMessageThreadLinkKey } from "./MessageThreadHeader.js";
import { MovedNoteContext } from "./MovedNoteContext.js";
import { MessageTimeLabel, isValidMessageTimestamp } from "./MessageTimestamp.js";
import { useThreadPlace } from "./side-column/thread-names.js";
import type { ThreadResponseReferencedUserMessage } from "./thread-response-presentation.js";

/**
 * An answer or question given in another thread, for a request the user made in this one and that moved
 * there. In full it read as this thread's own ending, although the conversation goes on over there, so
 * here it is a short note: which thread, how that thread stands now, and what was said, one click away.
 * "Show here" unfolds it in place. What the user still has to answer or read shows in full, under the
 * same note, so nothing waiting for them is folded away; it folds on a later visit. Everything else
 * renders as it is (`children`).
 */
export function MovedMessage({
  message,
  referencedMessages,
  sessionId,
  currentThreadKey,
  children,
}: {
  message: ChatMessage;
  /** The requests it answers, when they are loaded: one shown in this thread proves it began here. */
  referencedMessages?: readonly ThreadResponseReferencedUserMessage[];
  sessionId?: string;
  currentThreadKey?: string;
  children: ReactNode;
}) {
  const movedTo = useMessageThreadLinkKey(message, sessionId, currentThreadKey);
  const noted = useContext(MovedNoteContext);
  // Main never takes a request over: an answer the leader wrote there belongs to this thread's request.
  const moved = !noted && !!movedTo && !isMainThreadKey(movedTo) && canMove(message, currentThreadKey);
  if (!moved || !sessionId || referencedMessages?.every((request) => request.homeThreadKey)) return <>{children}</>;
  return (
    <MovedNote message={message} sessionId={sessionId} threadKey={movedTo}>
      {children}
    </MovedNote>
  );
}

/** Whether a message of another thread shows in this one only because it answers a request. */
function canMove(message: ChatMessage, currentThreadKey: string | undefined): boolean {
  return (
    !!currentThreadKey &&
    !isAllThreadsKey(currentThreadKey) &&
    !isMainThreadKey(currentThreadKey) &&
    message.role === "assistant" &&
    (message.metadata?.threadAnswer?.answerUserMessageIds?.length ?? 0) > 0
  );
}

/** What the notes of one feed share. */
const MovedFeedContext = createContext<{
  /** The last message each other thread gave here, by that thread's key. */
  last: ReadonlyMap<string, string>;
  /** Keeps an element where it is on screen while the feed changes below it. */
  holdPlace?: (element: HTMLElement) => void;
} | null>(null);

/**
 * Around a feed: when several answers came from the same thread, only the last one's note says how that
 * thread stands, so its state isn't repeated down the feed.
 */
export function MovedMessagesProvider({
  messages,
  sessionId,
  currentThreadKey,
  holdPlace,
  children,
}: {
  messages: readonly ChatMessage[];
  sessionId: string;
  currentThreadKey?: string;
  holdPlace?: (element: HTMLElement) => void;
  children: ReactNode;
}) {
  const destinations = useThreadDestinations(sessionId);
  const last = useMemo(() => {
    const byThread = new Map<string, string>();
    for (const message of messages) {
      if (!canMove(message, currentThreadKey)) continue;
      const own = getMessageThreadKey(message);
      const key = getMessageThreadLinkKey(message, currentThreadKey, own ? destinations.get(own) : null);
      if (key && !isMainThreadKey(key)) byThread.set(key, message.id);
    }
    return byThread;
  }, [currentThreadKey, destinations, messages]);
  const shared = useMemo(() => ({ last, holdPlace }), [last, holdPlace]);
  return <MovedFeedContext.Provider value={shared}>{children}</MovedFeedContext.Provider>;
}

const STATE_COLORS: Record<ThreadState, string> = {
  question: "bg-cc-attention",
  "your-turn": "bg-cc-attention",
  unread: "bg-cc-info",
  "in-progress": "bg-cc-success",
  done: "bg-cc-muted/60",
  idle: "bg-cc-muted/60",
};

function MovedNote({
  message,
  sessionId,
  threadKey,
  children,
}: {
  message: ChatMessage;
  sessionId: string;
  threadKey: string;
  children: ReactNode;
}) {
  const [chosen, setChosen] = useState<boolean | null>(null);
  const waits = useWaitsOnUser(sessionId, message);
  // Kept for as long as it is on screen: answering or reading it must not fold it under the user.
  const [waited, setWaited] = useState(waits);
  if (waits && !waited) setWaited(true);
  const open = chosen ?? waited;
  const place = useThreadPlace(sessionId, threadKey);
  const feed = useContext(MovedFeedContext);
  const last = feed?.last.get(threadKey);
  const noteRef = useRef<HTMLDivElement>(null);
  const threadState = useThreadState(sessionId, place.key);
  const state = !last || last === message.id ? threadState : null;
  const go = () => navigateToSessionMessageId(sessionId, message.id, { threadKey: place.key });
  return (
    <div ref={noteRef} data-moved-message={open ? "open" : "folded"} data-testid="moved-message">
      <div className="flex min-w-0 items-center gap-1.5 text-[13px] leading-5 text-cc-muted">
        <MovedIcon />
        <button
          type="button"
          onClick={go}
          className="group inline-flex min-w-0 cursor-pointer items-center whitespace-pre text-left"
          title="Open that thread at this message"
          data-testid="moved-message-thread"
        >
          <span className="shrink-0">Continued in </span>
          <span className="min-w-0 truncate font-medium text-cc-primary group-hover:underline">{place.name}</span>
        </button>
        {state && (
          <span
            className="ml-auto inline-flex shrink-0 items-center gap-1.5 pl-2 text-[12px]"
            title="Where that thread stands now"
            data-testid="moved-message-state"
            data-state={state}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${STATE_COLORS[state]}`} />
            {THREAD_STATE_LABELS[state]}
          </span>
        )}
      </div>
      <div className="mt-0.5 flex min-w-0 items-baseline gap-1.5 pl-[1.125rem] text-[12px] leading-5 text-cc-muted">
        {!open && isValidMessageTimestamp(message.timestamp) && (
          <MessageTimeLabel id={message.id} side="assistant" timestamp={message.timestamp} inline />
        )}
        <span className="min-w-0 flex-1 truncate">
          <MovedGist message={message} sessionId={sessionId} />
        </span>
        <button
          type="button"
          onClick={() => {
            if (noteRef.current) feed?.holdPlace?.(noteRef.current);
            setChosen(!open);
          }}
          aria-expanded={open}
          className="shrink-0 cursor-pointer text-cc-primary hover:underline pointer-coarse:-my-2 pointer-coarse:py-2"
          data-testid="moved-message-toggle"
        >
          {open ? "Hide" : "Show here"}
        </button>
      </div>
      {open && (
        <div className="mt-2 border-t border-cc-border/50 pt-2">
          <MovedNoteContext.Provider value={true}>{children}</MovedNoteContext.Provider>
        </div>
      )}
    </div>
  );
}

/** Whether the user still has to answer this question or read this answer. */
function useWaitsOnUser(sessionId: string, message: ChatMessage): boolean {
  return useStore(
    (state) =>
      state.sessionNotifications.get(sessionId)?.some((notification) => {
        if (notification.messageId !== message.id || notification.done) return false;
        const link = notificationLinkState(notification);
        return link === "waiting" || link === "unread";
      }) ?? false,
  );
}

/** What was said there: the question with where it stands, or the answer's first line. */
function MovedGist({ message, sessionId }: { message: ChatMessage; sessionId: string }) {
  const question = message.notification?.category === "needs-input" ? message.notification : null;
  const version = useSdkSessionRow(sessionId, null)?.notificationStatusVersion;
  const linked = useLinkedNotification(question ? sessionId : null, question?.id ?? "", version);
  if (!question) return <>{firstLine(message.content)}</>;
  const known = linked && linked !== "missing" ? linked : null;
  const state = known ? notificationLinkState(known) : null;
  return (
    <>
      <LinkStatusMarker
        {...(state ? NOTIFICATION_LINK_LOOKS[state] : {})}
        testId="moved-message-question"
        status={state ?? "loading"}
      />
      {state && (
        <span className={state === "waiting" ? "text-cc-attention" : ""}>
          {NOTIFICATION_LINK_STATE_LABELS[state]}:{" "}
        </span>
      )}
      {getNotificationTitle(known ?? { category: "needs-input", summary: question.summary })}
    </>
  );
}

function firstLine(markdown: string): string {
  return (
    markdownToPlainText(markdown)
      .split("\n")
      .find((line) => line.trim()) ?? ""
  );
}

function MovedIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-3 w-3 shrink-0"
      aria-hidden="true"
    >
      <path d="M3 3v4.5a2 2 0 0 0 2 2h7.5M9.5 6.5l3 3-3 3" />
    </svg>
  );
}
