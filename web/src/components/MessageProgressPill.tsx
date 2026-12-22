import { useMemo, useRef } from "react";
import { useStore } from "../store.js";
import { useAttentionThreadTitles } from "../hooks/useAttentionThreadTitles.js";
import { useNow } from "../hooks/useNow.js";
import { useReportInView } from "../utils/in-view.js";
import { normalizeThreadKey } from "../utils/thread-projection.js";
import { MESSAGE_STEP_LABELS, type MessageProgress } from "../../shared/message-progress.js";
import { ActivityDot } from "./LoadingIndicators.js";
import { BubbleStatusPill } from "./BubbleStatusPill.js";
import { formatElapsed } from "./message-feed-utils.js";

interface MessageProgressProps {
  sessionId: string;
  messageId: string;
  sentAt: number;
  /** The thread of the feed it shows in. */
  threadKey?: string;
}

/**
 * Under your message to a leader, until it writes in that thread: that the leader has it, and what
 * it is doing right now. It takes over the place of the pending message's "Sending…".
 */
export function MessageProgressPill(props: MessageProgressProps) {
  const progress = useStore((s) =>
    s.sessions.get(props.sessionId)?.leader_message_progress?.find((item) => item.messageId === props.messageId),
  );
  return progress ? <ProgressPill {...props} progress={progress} /> : null;
}

function ProgressPill({
  sessionId,
  sentAt,
  threadKey,
  progress,
}: MessageProgressProps & { progress: MessageProgress }) {
  const pill = useRef<HTMLSpanElement>(null);
  const queued = progress.step === "queued";
  useReportInView(pill, queued ? null : messageProgressInViewKey(sessionId, threadKey), 10);
  return (
    <BubbleStatusPill testId="message-progress" ref={pill}>
      <ActivityDot key={progress.step} className={queued ? "opacity-60" : "text-cc-primary"} active={!queued} />
      <span className="truncate" role="status">
        {MESSAGE_STEP_LABELS[progress.step]}
        {progress.behind && <BehindThread sessionId={sessionId} behind={progress.behind} />}
      </span>
      {!queued && <SinceSent sentAt={sentAt} />}
    </BubbleStatusPill>
  );
}

function SinceSent({ sentAt }: { sentAt: number }) {
  const elapsed = Math.max(0, useNow(1000) - sentAt);
  return <span className="shrink-0 tabular-nums text-cc-muted/75">{formatElapsed(elapsed)}</span>;
}

/** The thread the leader is finishing something in first, by its name. */
function BehindThread({ sessionId, behind }: { sessionId: string; behind: NonNullable<MessageProgress["behind"]> }) {
  const items = useMemo(() => [{ sessionId, threadKey: behind.threadKey }], [sessionId, behind.threadKey]);
  const title = useAttentionThreadTitles(items).titleFor(sessionId, behind.threadKey) ?? behind.questId;
  return title ? <>, after {title}</> : null;
}

/** While a thread's progress line is on screen, the feed's corner chip needn't say the leader is active there. */
export function messageProgressInViewKey(sessionId: string, threadKey = "main"): string {
  return `message-progress:${sessionId}:${normalizeThreadKey(threadKey)}`;
}
