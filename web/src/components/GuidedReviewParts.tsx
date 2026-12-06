import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import {
  GUIDED_REVIEW_TIERS,
  guidedReviewFocus,
  parseGuidedReviewDiff,
  guidedReviewSummaryFiles,
  type GuidedReviewCodeRef,
  type GuidedReviewFileStatus,
  type GuidedReviewMap,
  type GuidedReviewMeta,
  type GuidedReviewStop,
  type GuidedReviewSummary,
  type GuidedReviewTier,
} from "../../shared/guided-review.js";
import {
  GUIDED_REVIEW_REACTIONS,
  closeGuidedReview,
  lineCommentCovers,
  setGuidedReviewAnswer,
  setGuidedReviewMessage,
  useGuidedReviewState,
  type GuidedReviewTarget,
} from "../guided-review-state.js";
import { sendGuidedReviewAnswers } from "../guided-review-send.js";
import { useStore } from "../store.js";
import { DiffViewer, type DiffLineEmphasis, type DiffLineNumbers } from "./DiffViewer.js";
import { FileStatusBadge, renamedFromLabel } from "./FileStatusBadge.js";
import { reviewCodeAttributes } from "./GuidedReviewLineComments.js";
import { MarkdownContent } from "./MarkdownContent.js";
import { VoiceAnswerField } from "./NeedsInputAnswerField.js";
import { useLiveReviewSnippet } from "../utils/guided-review-live-context.js";

/** The pieces a guided review is drawn from, shared by the feed card and the viewer's layouts. */

export const TIER_LABELS: Record<GuidedReviewTier, string> = {
  decide: "Needs your decision",
  check: "Worth a careful look",
  checked: "Checked by the agent",
};
export const TIER_DOT_CLASSES: Record<GuidedReviewTier, string> = {
  decide: "bg-cc-warning",
  check: "bg-cc-info",
  checked: "bg-cc-success",
};
/** Text and code use the chat feed's sizes, so a review reads like the conversation around it. */
export const NOTE_CLASS = "max-w-3xl leading-relaxed text-cc-fg";
const ANSWER_TEXTAREA_CLASS =
  "min-h-[36px] min-w-0 flex-1 resize-none overflow-y-hidden rounded-lg border border-cc-border bg-cc-bg/70 px-2.5 py-1.5 text-[14px] sm:text-[15px] text-cc-fg outline-none transition-colors placeholder:text-cc-muted/60 focus:border-cc-primary";

/** The parts of a review: its stop tiers, then the summaries. */
export type ReviewPart = GuidedReviewTier | "summaries";

export interface IndexedStop {
  stop: GuidedReviewStop;
  /** Position in the map's stops, which answers are keyed by. */
  index: number;
}

/** The stops the user walks through: the decisions first, then the careful looks. */
export function tourStops(map: GuidedReviewMap): IndexedStop[] {
  return [...indexedStops(map.stops, "decide"), ...indexedStops(map.stops, "check")];
}

export function indexedStops(stops: GuidedReviewStop[], tier: GuidedReviewTier): IndexedStop[] {
  return stops.flatMap((stop, index) => (stop.tier === tier ? [{ stop, index }] : []));
}

const PART_LABELS: Record<ReviewPart, [one: string, many: string]> = {
  decide: ["decision for you", "decisions for you"],
  check: ["to look at", "to look at"],
  checked: ["checked by the agent", "checked by the agent"],
  summaries: ["summarized", "summarized"],
};
const SUMMARY_DOT_CLASS = "bg-cc-muted/40";

/**
 * What the review asks of the reader, stated so someone new to Takode gets it from a screenshot:
 * the agent read every changed line, then four equal tiles count the decisions, the careful looks,
 * what it checked and what it summarized, each with its share of the lines. In the review a tile
 * jumps to its part.
 */
export function ReviewCounts({
  meta,
  onJump,
  compact = false,
}: {
  meta: GuidedReviewMeta;
  onJump?: (part: ReviewPart) => void;
  compact?: boolean;
}) {
  const { stats, map } = meta;
  const changed = stats.additions + stats.deletions;
  const parts = [
    ...GUIDED_REVIEW_TIERS.map((tier) => ({
      part: tier as ReviewPart,
      count: map.stops.filter((stop) => stop.tier === tier).length,
      lines: stats.linesByTier[tier],
      dot: TIER_DOT_CLASSES[tier],
    })),
    {
      part: "summaries" as const,
      count: map.summaries.length,
      lines: changed - stats.linesInStops,
      dot: SUMMARY_DOT_CLASS,
    },
  ];
  return (
    <div>
      <div className="text-[13px] text-cc-muted">
        An agent read all <span className="font-semibold text-cc-fg">{changed.toLocaleString()}</span> changed line
        {changed === 1 ? "" : "s"} and sorted them by what they need from you
      </div>
      <div className="mt-2 grid grid-cols-2 gap-1.5 sm:grid-cols-4">
        {parts.map(({ part, count, lines, dot }) => {
          const body = (
            <>
              <span className="flex items-center gap-1.5">
                <span className={`h-2 w-2 rounded-full ${dot}`} />
                <span
                  className={`${compact ? "text-[20px]" : "text-[24px]"} font-semibold leading-none tabular-nums text-cc-fg`}
                >
                  {count}
                </span>
              </span>
              <span className="mt-1 block text-[13px] leading-snug text-cc-fg">
                {PART_LABELS[part][count === 1 ? 0 : 1]}
              </span>
              <span className="block text-[12px] tabular-nums text-cc-muted">
                {lines.toLocaleString()} line{lines === 1 ? "" : "s"}
              </span>
            </>
          );
          const tileClass = "rounded-lg border border-cc-border bg-cc-bg/40 px-2.5 py-2 text-left";
          return onJump && count > 0 ? (
            <button
              key={part}
              type="button"
              className={`${tileClass} hover:bg-cc-hover`}
              onClick={() => onJump(part)}
              data-testid="guided-review-count"
            >
              {body}
            </button>
          ) : (
            <div key={part} className={tileClass} data-testid="guided-review-count">
              {body}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Review text (the overview, notes, summaries and sent answers), rendered as chat renders it so
 * Takode links work, quest links with their thread icon. A link to a session, message or quest
 * thread closes the review, which would otherwise cover the conversation the link opened.
 */
export function ReviewMarkdown({ text, sessionId }: { text: string; sessionId: string }) {
  return (
    <MarkdownContent
      text={text}
      sessionId={sessionId}
      onSessionNavigate={closeGuidedReview}
      questLinkSurface="chat-feed"
    />
  );
}

/** A stop's kind, its question or title, and the agent's note on why it matters. */
export function StopHeading({ stop, sessionId }: { stop: GuidedReviewStop; sessionId: string }) {
  return (
    <>
      <div className="flex items-center gap-1.5 text-[12px] text-cc-muted">
        <span className={`h-2 w-2 rounded-full ${TIER_DOT_CLASSES[stop.tier]}`} />
        {TIER_LABELS[stop.tier]}
      </div>
      <div className="mt-1 text-[16px] font-semibold leading-snug text-cc-fg">{stop.question ?? stop.title}</div>
      {stop.question && <div className="mt-0.5 text-[14px] text-cc-muted">{stop.title}</div>}
      <div className={`mt-2 ${NOTE_CLASS}`}>
        <ReviewMarkdown text={stop.note} sessionId={sessionId} />
      </div>
    </>
  );
}

/**
 * The user's answer to a stop: suggestion buttons that fill one field, which also takes typing and
 * voice. Once the review is sent it shows the answer instead.
 */
export function StopAnswer({
  target,
  stop,
  index,
  stacked = false,
  placeholder,
  onNext,
}: {
  target: GuidedReviewTarget;
  stop: GuidedReviewStop;
  index: number;
  /** Suggestions one per row at every width, for narrow columns. */
  stacked?: boolean;
  placeholder?: string;
  /** Called on the user's send key in the field: the answer is already kept, so this moves on. */
  onNext?: () => void;
}) {
  const { sessionId, meta } = target;
  const draft = useGuidedReviewState((state) => state.drafts[meta.reviewId]);
  const answer = draft?.answers[index] ?? "";
  const suggestions = stop.answers ?? [...GUIDED_REVIEW_REACTIONS];
  const setAnswer = (text: string) => setGuidedReviewAnswer(sessionId, meta.reviewId, index, text);
  const focusedContext = useMemo(
    () =>
      [
        `Guided code review: ${meta.map.title}`,
        `${stop.question ? `Question: ${stop.question}` : `Stop: ${stop.title}`}`,
        `Why it matters: ${stop.note}`,
        `Suggested answers: ${suggestions.join(", ")}`,
      ].join("\n"),
    [meta.map.title, stop, suggestions],
  );
  if (draft?.sentAt !== undefined) {
    return (
      <div className="text-[14px] text-cc-fg">
        <div className="text-cc-muted">Your answer</div>
        {answer ? <ReviewMarkdown text={answer} sessionId={sessionId} /> : "Not answered"}
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <div className={`grid gap-1.5 ${stacked ? "" : "sm:grid-flow-col sm:auto-cols-fr"}`}>
        {suggestions.map((suggestion) => (
          <button
            key={suggestion}
            type="button"
            aria-pressed={answer === suggestion}
            onClick={() => setAnswer(answer === suggestion ? "" : suggestion)}
            className={`min-h-9 rounded-lg border px-2.5 py-1.5 text-left text-[14px] leading-snug ${stacked ? "" : "sm:text-center"} ${
              answer === suggestion
                ? "border-cc-primary bg-cc-primary/15 text-cc-fg"
                : "border-cc-primary/20 bg-cc-primary/5 text-cc-fg hover:border-cc-primary/40 hover:bg-cc-primary/10"
            }`}
          >
            {suggestion}
          </button>
        ))}
      </div>
      <VoiceAnswerField
        sessionId={sessionId}
        value={answer}
        onChange={setAnswer}
        placeholder={
          placeholder ??
          (stop.question ? "Your answer, or pick one above" : "Optional: a question or a change you want")
        }
        ariaLabel={`Answer for ${stop.question ?? stop.title}`}
        focusedContext={focusedContext}
        voiceTarget={{ kind: "guided-review", reviewId: meta.reviewId, stopKey: String(index) }}
        resetKey={`${meta.reviewId}:${index}`}
        threadKey={target.threadKey}
        textareaClassName={ANSWER_TEXTAREA_CLASS}
        onClickStopsPropagation={false}
        onSubmit={onNext}
      />
    </div>
  );
}

/** A message usually runs longer than an answer, so its field starts taller. */
const MESSAGE_TEXTAREA_CLASS = ANSWER_TEXTAREA_CLASS.replace("min-h-[36px]", "min-h-[72px]");

/**
 * The user's message about the review as a whole, sent with the answers: anything the stops did
 * not cover, including what should happen next. Once sent it shows the message instead.
 */
export function ReviewMessage({ target }: { target: GuidedReviewTarget }) {
  const { sessionId, meta } = target;
  const draft = useGuidedReviewState((state) => state.drafts[meta.reviewId]);
  const message = draft?.message ?? "";
  const focusedContext = useMemo(
    () =>
      [
        `Guided code review: ${meta.map.title}`,
        "The user's message about the whole review, such as what should happen next.",
      ].join("\n"),
    [meta.map.title],
  );
  return (
    <div className="space-y-2" data-testid="guided-review-message">
      <div>
        <div className="text-[13px] font-medium uppercase tracking-wide text-cc-muted">Your message</div>
        <div className="text-[13px] text-cc-muted">
          Anything about the review as a whole, including what should happen next. Optional.
        </div>
      </div>
      {draft?.sentAt !== undefined ? (
        <div className="whitespace-pre-wrap text-[14px] text-cc-fg">{message || "No message"}</div>
      ) : (
        <VoiceAnswerField
          sessionId={sessionId}
          value={message}
          onChange={(text) => setGuidedReviewMessage(sessionId, meta.reviewId, text)}
          placeholder="Your message to the agent"
          ariaLabel="Message about the whole review"
          focusedContext={focusedContext}
          voiceTarget={{ kind: "guided-review", reviewId: meta.reviewId, stopKey: "message" }}
          resetKey={`${meta.reviewId}:message`}
          threadKey={target.threadKey}
          textareaClassName={MESSAGE_TEXTAREA_CLASS}
          onClickStopsPropagation={false}
        />
      )}
    </div>
  );
}

/** A session as people know it, such as "Daily Leader #2957"; null for no session. */
export function useSessionLabel(sessionId: string | null): string | null {
  const session = useStore((state) =>
    sessionId ? state.sdkSessions.find((entry) => entry.sessionId === sessionId) : undefined,
  );
  if (!sessionId) return null;
  const name = session?.name?.trim();
  const number = typeof session?.sessionNum === "number" ? `#${session.sessionNum}` : null;
  return [name, number].filter(Boolean).join(" ") || "the review's session";
}

/** Answers so far and sending them: one message to where the review's answers go, once. */
export function useReviewSend(target: GuidedReviewTarget) {
  const { reviewId, map } = target.meta;
  const draft = useGuidedReviewState((state) => state.drafts[reviewId]);
  const [failed, setFailed] = useState(false);
  const questions = map.stops.filter((stop) => stop.tier === "decide").length;
  const answered = map.stops.filter((stop, index) => stop.tier === "decide" && draft?.answers[index]?.trim()).length;
  const comments = draft?.lineComments ?? [];
  const commentCount = comments.length ? ` · ${comments.length} comment${comments.length === 1 ? "" : "s"}` : "";
  const status =
    draft?.sentAt !== undefined
      ? "Answers sent"
      : failed
        ? "Not sent: can't reach the review's session. Your answers are saved; try again."
        : (questions ? `${answered} of ${questions} answered` : "Answers are optional") + commentCount;
  const destination = useSessionLabel(target.sessionId);
  return {
    status,
    /** Where the answers go, or went. */
    destination: `${draft?.sentAt !== undefined ? "Sent to" : "Answers go to"} ${destination}${
      target.questId ? `, in ${target.questId}` : ""
    }`,
    failed,
    sent: draft?.sentAt !== undefined,
    canSend:
      Boolean(draft?.message?.trim()) ||
      comments.length > 0 ||
      Object.values(draft?.answers ?? {}).some((answer) => answer.trim()),
    /** Whether the stop has an answer or a comment on its code. */
    isAnswered: (index: number) =>
      Boolean(draft?.answers[index]?.trim()) || comments.some((comment) => comment.stop === index),
    send: () => {
      const ok = sendGuidedReviewAnswers(target);
      setFailed(!ok);
      if (ok) closeGuidedReview();
    },
  };
}

export const SEND_BUTTON_CLASS =
  "h-10 shrink-0 rounded-lg bg-cc-primary px-5 text-[14px] text-white disabled:opacity-40";

/**
 * The changes with no walkthrough stop of their own: what the agent checked and what it summarized.
 * They belong to the overview of the change, so the overview shows them under the agent's text
 * (Jiayi, Dec 5: on the wrap-up they hid the shape of the change at the end, and the wrap-up is for
 * wrapping up). A count tile scrolls to its section through `data-review-part`.
 */
export function ReviewOtherChanges({
  target,
  onOpenFullDiff,
}: {
  target: GuidedReviewTarget;
  onOpenFullDiff: () => void;
}) {
  const { map } = target.meta;
  const checked = indexedStops(map.stops, "checked");
  return (
    <>
      {checked.length > 0 && (
        <Section
          part="checked"
          title={`${TIER_LABELS.checked} (${checked.length})`}
          intro="Things that looked risky and were verified. Open one for the evidence and the code it is about."
        >
          <div className="divide-y divide-cc-border rounded-xl border border-cc-border">
            {checked.map(({ stop, index }) => (
              <CheckedRow key={index} stop={stop} index={index} target={target} />
            ))}
          </div>
        </Section>
      )}
      {map.summaries.length > 0 && (
        <Section
          part="summaries"
          title={`Summarized (${map.summaries.length})`}
          intro="Routine changes, described instead of shown. Their code is in the full diff."
        >
          {map.summaries.map((summary, index) => (
            <div key={index} className="rounded-xl border border-cc-border bg-cc-card/40 px-3 py-2.5">
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-[15px] font-medium text-cc-fg">{summary.title}</span>
                <span className="shrink-0 text-[12px] tabular-nums text-cc-muted">
                  {summary.paths.length} file{summary.paths.length === 1 ? "" : "s"}
                </span>
              </div>
              <div className={`mt-1 ${NOTE_CLASS}`}>
                <ReviewMarkdown text={summary.text} sessionId={target.sessionId} />
              </div>
              <SummaryFiles summary={summary} />
            </div>
          ))}
          <button type="button" onClick={onOpenFullDiff} className="text-[14px] text-cc-primary hover:underline">
            Open the full diff
          </button>
        </Section>
      )}
    </>
  );
}

/**
 * The files a summary covers, each with the lines it summarizes, counted from the diff when the
 * review was published, and whether the change added, deleted or renamed it. Reviews published
 * before those were recorded list less.
 */
function SummaryFiles({ summary }: { summary: GuidedReviewSummary }) {
  return (
    <ul
      className="mt-2 max-w-3xl border-t border-cc-border/60 pt-1.5 text-[13px]"
      aria-label={`Files in ${summary.title}`}
    >
      {guidedReviewSummaryFiles(summary).map((file) => {
        const slash = file.path.lastIndexOf("/");
        return (
          <li key={file.path} className="flex items-baseline gap-2 py-0.5">
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              <span className="text-cc-fg">{file.path.slice(slash + 1)}</span>
              {slash > 0 && <span className="ml-1.5 text-cc-muted">{file.path.slice(0, slash)}</span>}
              {file.oldPath && (
                <span className="ml-1.5 text-cc-muted">{renamedFromLabel(file.path, file.oldPath)}</span>
              )}
            </span>
            {file.status && <FileStatusBadge status={file.status} />}
            {file.alsoInStops && <span className="shrink-0 text-[12px] text-cc-muted">also in stops</span>}
            {file.additions !== undefined && (
              <span className="shrink-0 tabular-nums">
                <span className="text-cc-success">+{file.additions}</span>{" "}
                <span className="text-cc-error">−{file.deletions}</span>
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** A checked stop: one line that opens, like any disclosure, to its evidence and code. */
function CheckedRow({ stop, index, target }: { stop: GuidedReviewStop; index: number; target: GuidedReviewTarget }) {
  const [open, setOpen] = useState(false);
  const files = stopFiles(stop);
  return (
    <div className="px-3 py-2.5">
      <button
        type="button"
        className="flex w-full items-start gap-2 text-left"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Chevron open={open} />
        <span className="min-w-0">
          <span className="block text-[15px] text-cc-fg">{stop.title}</span>
          <span className="flex min-w-0 items-center gap-1 text-[12px] text-cc-muted">
            {files.map(({ name, status }, index) => (
              <span key={name} className="flex min-w-0 items-center gap-1">
                <span className="truncate">
                  {name}
                  {index < files.length - 1 ? "," : ""}
                </span>
                {status && <FileStatusBadge status={status} />}
              </span>
            ))}
          </span>
        </span>
      </button>
      {open && (
        <div className="pl-6">
          <div className={`mt-1 ${NOTE_CLASS}`}>
            <ReviewMarkdown text={stop.note} sessionId={target.sessionId} />
          </div>
          <ReviewCode refs={stop.code} target={target} stop={index} />
        </div>
      )}
    </div>
  );
}

/**
 * The names of the files a stop's code is in, each with whether the change added, deleted or
 * renamed it, read from the header of its saved code.
 */
function stopFiles(stop: GuidedReviewStop): { name: string; status?: GuidedReviewFileStatus }[] {
  const files = new Map<string, GuidedReviewFileStatus | undefined>();
  for (const ref of stop.code) {
    const name = ref.path.split("/").pop() ?? ref.path;
    if (!files.has(name)) files.set(name, ref.snippet ? parseGuidedReviewDiff(ref.snippet)[0]?.status : undefined);
  }
  return [...files].map(([name, status]) => ({ name, status }));
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      aria-hidden="true"
      className={`mt-1 h-4 w-4 shrink-0 text-cc-muted transition-transform ${open ? "rotate-90" : ""}`}
    >
      <path d="M6 3.5 10.5 8 6 12.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function Section({
  part,
  title,
  intro,
  children,
}: {
  part: ReviewPart;
  title: string;
  intro: string;
  children: ReactNode;
}) {
  return (
    <div className="scroll-mt-4 space-y-2 pt-2" data-review-part={part}>
      <div>
        <div className="text-[13px] font-medium uppercase tracking-wide text-cc-muted">{title}</div>
        <div className="text-[13px] text-cc-muted">{intro}</div>
      </div>
      {children}
    </div>
  );
}

/**
 * The code a stop points at, with the code around it read live from git (its saved lines when git
 * can't be reached) and the lines the user commented on marked.
 */
export function ReviewCode({
  refs,
  target,
  stop,
  full = false,
}: {
  refs: GuidedReviewCodeRef[];
  target: GuidedReviewTarget;
  /** The stop's index in the map, which comments on this code belong to. */
  stop: number;
  full?: boolean;
}) {
  if (refs.some((ref) => ref.snippet === undefined)) {
    return (
      <div className="mt-2 text-[13px] text-cc-muted">
        This review was published before reviews kept their code; use Full diff to see it.
      </div>
    );
  }
  return (
    <div className="space-y-2">
      {refs.map((ref, index) => (
        <div key={`${ref.path}:${ref.lines?.join("-") ?? "all"}:${index}`} {...reviewCodeAttributes(stop, ref.path)}>
          <ReviewSnippet codeRef={ref} full={full} target={target} />
        </div>
      ))}
    </div>
  );
}

/**
 * One snippet, shown like the chat feed's code blocks: long lines scroll sideways instead of
 * wrapping, and a tall snippet shows a scrollable window with a bar below that expands it to full
 * height. `full` shows all of it from the start. The lines the stop is about carry a bar and the
 * code around them, read live from git, is dimmed; "Show more lines above" at the top and "below"
 * at the bottom widen it on their side (Jiayi, Nov 14: one button at the bottom for both ways
 * meant scrolling down to see more above).
 */
function ReviewSnippet({
  codeRef,
  full,
  target,
}: {
  codeRef: GuidedReviewCodeRef;
  full: boolean;
  target: GuidedReviewTarget;
}) {
  const reviewId = target.meta.reviewId;
  const live = useLiveReviewSnippet(target.sessionId, reviewId, codeRef);
  const diff = live.snippet;
  const path = codeRef.path;
  const lineEmphasis = useMemo(() => {
    const focus = guidedReviewFocus({ ...codeRef, snippet: diff });
    if (!focus) return undefined;
    return (_file: string, line: DiffLineNumbers): DiffLineEmphasis =>
      (line.newLineNo !== undefined ? focus.newLines.has(line.newLineNo) : focus.oldLines.has(line.oldLineNo!))
        ? "focus"
        : "context";
  }, [codeRef, diff]);
  const frameRef = useRef<HTMLDivElement>(null);
  const comments = useGuidedReviewState((state) => state.drafts[reviewId]?.lineComments);
  const isLineMarked = useMemo(() => {
    const here = comments?.filter((comment) => comment.path === path) ?? [];
    return here.length
      ? (_file: string, line: DiffLineNumbers) => here.some((comment) => lineCommentCovers(comment, line))
      : undefined;
  }, [comments, path]);
  const [overflows, setOverflows] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const open = full || expanded;
  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (!frame || open) return;
    const measure = () => setOverflows(frame.scrollHeight > frame.clientHeight + 1);
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(frame);
    return () => observer?.disconnect();
  }, [open]);
  const changed = changedLineCount(diff);
  // New lines above push down the ones being read; keep those where they are on screen. The
  // browser's own scroll anchoring, where there is any, is paused meanwhile: it picks its own
  // anchor, which may be a line that moves, and would add to this correction.
  const showMoreAbove = () => {
    const frame = frameRef.current;
    const anchor = frame && firstVisibleLine(frame);
    if (!frame || !anchor) return live.showMore("above");
    const before = anchor.getBoundingClientRect().top;
    const selector = lineSelector(anchor);
    const outer = scrollParent(frame) ?? document.scrollingElement;
    const scrollers = [...(open ? [] : [frame]), ...(outer instanceof HTMLElement ? [outer] : [])];
    for (const scroller of scrollers) scroller.style.overflowAnchor = "none";
    flushSync(() => live.showMore("above"));
    for (const scroller of scrollers) {
      const moved = (frame.querySelector(selector)?.getBoundingClientRect().top ?? before) - before;
      scroller.scrollTop += moved / screenScale(scroller);
      scroller.style.overflowAnchor = "";
    }
  };
  const collapse = () => {
    setExpanded(false);
    requestAnimationFrame(() => {
      const frame = frameRef.current;
      if (frame && frame.getBoundingClientRect().top < 0) frame.scrollIntoView({ block: "start" });
    });
  };
  return (
    <div className="overflow-hidden rounded-[10px] text-[12px] sm:[&_.diff-viewer]:text-[13px]">
      {live.more.above > 0 && (
        <button
          type="button"
          onClick={showMoreAbove}
          className="flex w-full items-center justify-center gap-1.5 rounded-t-[10px] border border-b-0 border-cc-border bg-cc-code-bg/80 py-1.5 text-xs text-cc-muted hover:text-cc-fg"
          data-testid="guided-review-show-more-above"
        >
          Show {moreLinesLabel(live.more.above)} above
        </button>
      )}
      <div
        ref={frameRef}
        // No overscroll containment, as for chat code blocks: scrolling past the snippet's edge, or
        // over one that fits, moves the page.
        className={open ? "" : "max-h-[22rem] overflow-y-auto"}
        data-testid="guided-review-snippet"
      >
        <DiffViewer
          unifiedDiff={diff}
          mode="full"
          showLineNumbers
          stickyFileHeaders
          isLineMarked={isLineMarked}
          lineEmphasis={lineEmphasis}
        />
      </div>
      {live.unavailable && (
        // Jiayi's pick: say when the code around the change can't be read, with an on-demand Retry.
        <div
          className="flex items-center gap-2 border border-t-0 border-cc-border bg-cc-code-bg/80 px-3 py-1.5 text-xs text-cc-muted last:rounded-b-[10px]"
          data-testid="guided-review-context-unavailable"
        >
          <span className="min-w-0 flex-1">
            {live.unavailable === "too_large"
              ? "The file's change is too large to show the code around it."
              : "Code around this change isn't available."}
          </span>
          {live.unavailable === "unreachable" && (
            <button type="button" onClick={live.retry} className="shrink-0 text-cc-primary hover:underline">
              Retry
            </button>
          )}
        </div>
      )}
      {live.more.below > 0 && (
        <button
          type="button"
          onClick={() => live.showMore("below")}
          className="flex w-full items-center justify-center gap-1.5 border border-t-0 border-cc-border bg-cc-code-bg/80 py-1.5 text-xs text-cc-muted last:rounded-b-[10px] hover:text-cc-fg"
          data-testid="guided-review-show-more-below"
        >
          Show {moreLinesLabel(live.more.below)} below
        </button>
      )}
      {!full && (overflows || expanded) && (
        <button
          type="button"
          onClick={() => (expanded ? collapse() : setExpanded(true))}
          aria-expanded={expanded}
          className="flex w-full items-center justify-center gap-1.5 rounded-b-[10px] border border-t-0 border-cc-border bg-cc-code-bg/80 py-1.5 text-xs text-cc-muted hover:text-cc-fg"
        >
          {expanded ? "Collapse" : `Show all ${changed} changed lines`}
        </button>
      )}
    </div>
  );
}

function changedLineCount(diff: string): number {
  return diff.split("\n").filter((line) => /^[+-](?![+-]{2} )/.test(line)).length;
}

function moreLinesLabel(count: number): string {
  return `${count} more line${count === 1 ? "" : "s"}`;
}

/** The first code line in the snippet frame that shows on screen. */
function firstVisibleLine(frame: HTMLElement): HTMLElement | null {
  const top = Math.max(frame.getBoundingClientRect().top, 0);
  for (const line of frame.querySelectorAll<HTMLElement>(".diff-line")) {
    if (line.getBoundingClientRect().bottom > top) return line;
  }
  return null;
}

/** Finds the same code line again after the snippet re-renders, by its line numbers. */
function lineSelector(line: HTMLElement): string {
  const { oldLine, newLine } = line.dataset;
  return `.diff-line${oldLine ? `[data-old-line="${oldLine}"]` : ":not([data-old-line])"}${
    newLine ? `[data-new-line="${newLine}"]` : ":not([data-new-line])"
  }`;
}

/**
 * How much larger an element shows on screen than its own CSS pixels, which its scroll offset is
 * in: the app's zoom setting scales the whole page.
 */
function screenScale(element: HTMLElement): number {
  return element.offsetHeight ? element.getBoundingClientRect().height / element.offsetHeight : 1;
}

/** The nearest ancestor that scrolls vertically, or null for the window. */
function scrollParent(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node; node = node.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(node).overflowY)) return node;
  }
  return null;
}
