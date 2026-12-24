import { createContext, useContext, useMemo, useRef, type ReactNode } from "react";
import type { ActiveTurnRoute, ChatMessage } from "../types.js";
import { useStore } from "../store.js";
import type { AppState } from "../store-types.js";
import { useAttentionThreadTitles } from "../hooks/useAttentionThreadTitles.js";
import { useNow } from "../hooks/useNow.js";
import { useReportInView } from "../utils/in-view.js";
import { normalizeThreadKey, threadViewShows } from "../utils/thread-projection.js";
import { isSessionSentSourceId } from "../../shared/injected-event-message.js";
import { messageStepLabel, type MessageStep } from "../../shared/message-progress.js";
import { ActivityDot } from "./LoadingIndicators.js";
import { BubbleStatusPill } from "./BubbleStatusPill.js";
import { useIsLeaderSession } from "./PeerLeaderMessage.js";
import { formatElapsed } from "./message-feed-utils.js";

/**
 * What the session is doing right now, in one place at a time: under the newest message to it in the
 * conversation on screen, or, while that message is out of view, in the chip at the feed's lower left
 * (`ElapsedTimer`). Both say the same words.
 */
export type TurnLineState =
  /** At work on what this conversation is about. */
  | { place: "here"; step: MessageStep; since: number }
  /** The leader has the message, and finishes something in another thread first. */
  | { place: "next"; behind?: ActiveTurnRoute }
  /** The leader works in another thread, and nothing here waits for it. */
  | { place: "elsewhere"; step: MessageStep; since: number; target: ActiveTurnRoute };

/** The message the feed shows the line under; null when that message isn't loaded. */
export const TurnLineMessageContext = createContext<ChatMessage | null>(null);

/** Gives a feed's bubbles and corner chip the message the line belongs under. */
export function TurnLinePlace({
  messages,
  isLeader,
  children,
}: {
  /** The conversation's newest messages; empty while an older part of it is loaded. */
  messages: readonly ChatMessage[];
  isLeader: boolean;
  children: ReactNode;
}) {
  const message = useMemo(() => newestTurnLineMessage(messages, isLeader), [messages, isLeader]);
  return <TurnLineMessageContext.Provider value={message}>{children}</TurnLineMessageContext.Provider>;
}

/**
 * The newest message someone wrote to the session: the user's, or in a worker also its leader's.
 * Another leader's message in a leader's feed is an aside, not what the conversation is about.
 */
function newestTurnLineMessage(messages: readonly ChatMessage[], isLeader: boolean): ChatMessage | null {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!;
    if (message.role !== "user" || message.pendingState) continue;
    const source = message.agentSource?.sessionId;
    if (source === undefined || (!isLeader && isSessionSentSourceId(source))) return message;
  }
  return null;
}

/** What to say in this conversation, or null while no turn runs. `message` is the one the line belongs under. */
export function useTurnLine(sessionId: string, threadKey: string, message: ChatMessage | null): TurnLineState | null {
  const progress = useStore((s) => s.sessions.get(sessionId)?.turn_progress ?? null);
  const isLeader = useIsLeaderSession(sessionId);
  const route = useStore((s) => s.activeTurnRoutes?.get(sessionId) ?? null);
  const turnStartedAt = useStore((s) => s.streamingStartedAt.get(sessionId));
  if (!progress) return null;
  const sentAt = message?.timestamp ?? 0;
  const waiting = message && progress.messages.find((item) => item.messageId === message.id);
  if (waiting?.step === "queued") return { place: "next", behind: waiting.behind };
  if (waiting) return { place: "here", step: waiting.step, since: sentAt };
  const turnStart = turnStartedAt ?? Date.now();
  if (isLeader && route?.threadKey && !threadViewShows(threadKey, normalizeThreadKey(route.threadKey))) {
    return { place: "elsewhere", step: progress.step, since: turnStart, target: route };
  }
  // The clock doesn't jump back to the turn's start when the first answer to a message arrives.
  return { place: "here", step: progress.step, since: Math.max(turnStart, sentAt) };
}

/** Whether something is wrong with the turn, which the corner chip says instead. */
export function turnInTrouble(s: AppState, sessionId: string): boolean {
  const session = s.sessions.get(sessionId);
  return (
    !!s.sessionStuck.get(sessionId) ||
    !!s.streamingPauseStartedAt.get(sessionId) ||
    !!session?.codex_stream_retry ||
    !!session?.claude_network_wait ||
    !!session?.claude_api_retry
  );
}

/** While the line is on screen under its message, the feed's corner chip needn't say the same. */
export function turnLineInViewKey(sessionId: string, threadKey = "main"): string {
  return `turn-line:${sessionId}:${normalizeThreadKey(threadKey)}`;
}

/** The line under `message`, when it is the one the feed shows it under. */
export function TurnLine(props: TurnLineProps) {
  const place = useContext(TurnLineMessageContext);
  return place?.id === props.message.id ? <Line {...props} /> : null;
}

interface TurnLineProps {
  sessionId: string;
  message: ChatMessage;
  /** The thread of the feed it shows in. */
  threadKey?: string;
  onSelectThread?: (threadKey: string) => void;
}

function Line({ sessionId, message, threadKey = "main", onSelectThread }: TurnLineProps) {
  const line = useTurnLine(sessionId, threadKey, message);
  // What is wrong with a turn shows in the corner chip, with what to do about it.
  const inTrouble = useStore((s) => turnInTrouble(s, sessionId));
  if (!line || inTrouble) return null;
  return (
    <LinePill
      line={line}
      sessionId={sessionId}
      threadKey={threadKey}
      aboutUsersMessage={!message.agentSource}
      onSelectThread={onSelectThread}
    />
  );
}

function LinePill({
  line,
  sessionId,
  threadKey,
  aboutUsersMessage,
  onSelectThread,
}: Omit<TurnLineProps, "message"> & { line: TurnLineState; aboutUsersMessage: boolean }) {
  const pill = useRef<HTMLSpanElement>(null);
  useReportInView(pill, turnLineInViewKey(sessionId, threadKey), 10, { shownUntilMeasured: true });
  const contents = <TurnLineContents line={line} sessionId={sessionId} aboutUsersMessage={aboutUsersMessage} />;
  const target = line.place === "elsewhere" ? line.target : null;
  return (
    <BubbleStatusPill testId="turn-line" ref={pill}>
      {target && onSelectThread ? (
        <button
          type="button"
          data-testid="turn-line-go"
          title="Go to the thread the leader is working in"
          onClick={() => onSelectThread(normalizeThreadKey(target.threadKey))}
          // The press area reaches past the small pill, so a finger finds it.
          className="relative flex min-w-0 cursor-pointer items-center gap-1.5 before:absolute before:-inset-x-2 before:-inset-y-2.5 hover:text-cc-fg"
        >
          {contents}
          <span aria-hidden="true">›</span>
        </button>
      ) : (
        contents
      )}
    </BubbleStatusPill>
  );
}

/** The dot, the words and the clock, the same under a message and in the corner chip. */
export function TurnLineContents({
  line,
  sessionId,
  aboutUsersMessage,
  inCorner = false,
}: {
  line: TurnLineState;
  sessionId: string;
  aboutUsersMessage: boolean;
  /** In the corner chip, which has room only for the other thread's name. */
  inCorner?: boolean;
}) {
  if (line.place === "next") {
    return (
      <>
        <ActivityDot className="opacity-60" active={false} />
        <span className="truncate" role="status">
          Up next
          {line.behind && (
            <>
              , after <ThreadName sessionId={sessionId} route={line.behind} />
            </>
          )}
        </span>
      </>
    );
  }
  const elsewhere = line.place === "elsewhere";
  return (
    <>
      <ActivityDot
        key={line.step}
        className={elsewhere ? "text-cc-primary opacity-60" : "text-cc-primary"}
        active={!elsewhere}
      />
      {elsewhere && (
        <span className="min-w-0 truncate">
          Busy in <ThreadName sessionId={sessionId} route={line.target} />
        </span>
      )}
      {!(elsewhere && inCorner) && (
        <span className={elsewhere ? "shrink-0" : "truncate"} role="status">
          {elsewhere && "· "}
          {messageStepLabel(line.step, aboutUsersMessage && !elsewhere)}
        </span>
      )}
      <Since start={line.since} />
    </>
  );
}

function Since({ start }: { start: number }) {
  const elapsed = Math.max(0, useNow(1000) - start);
  return <span className="shrink-0 whitespace-nowrap tabular-nums text-cc-muted/75">{formatElapsed(elapsed)}</span>;
}

/** A leader's thread by its name. */
function ThreadName({ sessionId, route }: { sessionId: string; route: ActiveTurnRoute }) {
  const items = useMemo(() => [{ sessionId, threadKey: route.threadKey }], [sessionId, route.threadKey]);
  const title = useAttentionThreadTitles(items).titleFor(sessionId, route.threadKey);
  return <>{title ?? route.questId ?? (normalizeThreadKey(route.threadKey) === "main" ? "Main" : "another thread")}</>;
}
