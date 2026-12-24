import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { isQuietNotification } from "../../shared/quiet-notification.js";
import type { YourTurnMark } from "../../shared/your-turn.js";
import { putOffAttentionItem } from "../api/attention.js";
import { dismissYourTurn } from "../api/your-turn.js";
import { useStore } from "../store.js";
import type { SessionNotification } from "../types.js";
import { resolveNotificationOwnerThreadKey } from "../utils/notification-thread.js";
import { useQuestionSeen } from "../hooks/use-question-seen.js";
import { useQuestionsOffScreen } from "../utils/question-in-view.js";
import { normalizeThreadKey } from "../utils/thread-projection.js";
import { openYourTurn, useShownYourTurn, useYourTurnFace, yourTurnMenuItems } from "../utils/your-turn.js";
import { laterMenuItem, putOffChoices } from "./AttentionAssistantParts.js";
import { YourTurnIcon } from "./AttentionKind.js";
import { AttentionLaterControl, useAskLook, useAskStanding, type AskStanding } from "./AttentionLaterControl.js";
import { ComposerVisibilityContext } from "./ComposerMinimizer.js";
import { ContextMenu, useMenuButton } from "./ContextMenu.js";
import { NotificationMarker } from "./NotificationMarker.js";
import { navigateToNotification } from "../utils/notification-navigation.js";
import { useWayBack, type WayBack } from "./feed-way-back.js";
import { formatSnoozeUntil } from "./RemindLaterChoices.js";
import { LooksDoneLine, YourTurnNoteHeader } from "./YourTurnRows.js";

const ACTION_CLASS =
  "flex shrink-0 cursor-pointer items-center justify-center gap-1 px-2.5 text-[11px] font-medium hover:bg-cc-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cc-primary/50 max-sm:min-w-11";
export const LINE_CLASS =
  "overflow-hidden rounded-t-[13px] border-b border-cc-border font-sans-ui text-[12px] leading-snug";
/** An open question's colours on the line. */
const QUESTION_TINT = { line: "bg-cc-attention/10", text: "text-cc-attention" };
const BACK_MEANING = "Go back to where you were reading";
const REACHED_MS = 1000;
const NO_NOTIFICATIONS: SessionNotification[] = [];

/**
 * The message box's top line: what the thread asks of the user, right where they answer, in view
 * wherever the conversation is scrolled. It is part of the box, so the conversation ends above it
 * and nothing lies under it. One line at most, however much is open, so the box never grows over the
 * reading: the thread's open questions share it with a count, and its Your turn waits for them. Its main
 * press goes to what it stands for in the conversation, where the explanation is; the same press then goes
 * back to where the user was reading.
 */
export function ComposerTopLine({
  sessionId,
  threadKey,
  onExpandBox,
}: {
  sessionId: string;
  threadKey: string;
  onExpandBox: (expanded: boolean) => void;
}) {
  const move = useShownYourTurn(sessionId, threadKey);
  const { open, pending } = useThreadQuestions(sessionId, threadKey);
  const wayBack = useWayBack(sessionId, threadKey);
  if (pending.length === 0 && move) return <ComposerYourTurn {...move} wayBack={wayBack} />;
  return (
    <ComposerQuestions
      wayBack={wayBack}
      sessionId={sessionId}
      threadKey={threadKey}
      open={open}
      pending={pending}
      onExpandBox={onExpandBox}
    />
  );
}

/**
 * The thread's Your turn on the line, named and worded as in the lists (`YourTurnFace`), in two rows
 * at most (the menu has it in full), with Dismiss, and on a wide screen Later. A step the user can
 * skip or has put off is quiet.
 */
export function ComposerYourTurn({
  sessionId,
  threadKey,
  mark,
  wayBack,
  standingPreview,
}: {
  sessionId: string;
  threadKey: string;
  mark: YourTurnMark;
  wayBack?: WayBack;
  /** The Playground's stand-in for the assistant order's standing, which shows Later or Bring back. */
  standingPreview?: AskStanding;
}) {
  const root = useRef<HTMLDivElement>(null);
  const { menu, toggle, close } = useMenuButton();
  const askRef = normalizeThreadKey(threadKey);
  const live = useAskStanding(sessionId, askRef, mark.setAt, { mark: true });
  const standing = standingPreview ?? live;
  const snoozed = mark.snoozedUntil !== undefined && mark.snoozedUntil > Date.now();
  const face = useYourTurnFace(sessionId, threadKey, mark);
  const putOff = snoozed || standing?.inLater === true;
  const quiet = putOff || face.quiet;
  const result = mark.messageId ?? mark.messageIdHash;
  const atResult = !!result && wayBack?.from === result;
  const showResult = () => {
    const go = () => void openYourTurn({ ...mark, sessionId, threadKey }, useStore.getState().sdkSessions);
    if (result && wayBack) wayBack.leaveFor(result, go, atResult);
    else go();
  };
  useAskLook(root, { leaderId: sessionId, askRef, active: !snoozed });
  useDockHeight(root);
  return (
    <div
      ref={root}
      className={`flex items-stretch ${LINE_CLASS} ${quiet ? "bg-cc-hover/40" : "bg-cc-primary/10"}`}
      data-testid="composer-your-turn"
      data-composer-top-line
      // A press here acts on the step; it does not also expand the message box.
      onMouseDown={(event) => event.preventDefault()}
    >
      <button
        type="button"
        onClick={toggle}
        className="flex min-w-0 flex-1 cursor-pointer items-start gap-2 py-1.5 pl-4 pr-2 text-left hover:bg-cc-hover/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cc-primary/50 max-sm:min-h-9 max-sm:items-center"
        aria-label={`${face.name}: ${face.text}`}
        aria-expanded={!!menu}
        title={face.meaning ?? "Your next step here. Clears when you reply or Dismiss it."}
        data-testid="composer-your-turn-open"
      >
        <YourTurnIcon
          className={`mt-0.5 h-3.5 w-3.5 shrink-0 max-sm:mt-0 ${quiet ? "text-cc-muted" : "text-cc-primary"}`}
        />
        <span className="min-w-0">
          <span
            className={`break-words ${mark.looksDone || putOff ? "line-clamp-1" : "line-clamp-2"} ${quiet ? "text-cc-muted" : "text-cc-fg"}`}
          >
            <span className="font-medium">
              {face.name}
              {face.reason && ` · ${face.reason.text}`}
            </span>
            <span className="text-cc-muted"> · </span>
            <span data-testid="composer-your-turn-note">{face.text}</span>
          </span>
          {mark.looksDone && <LooksDoneLine evidence={mark.looksDone} className="truncate" />}
        </span>
      </button>
      <div className="flex shrink-0 items-stretch divide-x divide-cc-border/60">
        {snoozed ? (
          <span className="flex items-center px-3 text-[11px] text-cc-muted">
            back {formatSnoozeUntil(mark.snoozedUntil!)}
          </span>
        ) : (
          <>
            {wayBack?.from && <BackButton wayBack={wayBack} tone="text-cc-primary" />}
            {result && !atResult && !putOff && (
              <button
                type="button"
                onClick={showResult}
                className={`${ACTION_CLASS} text-cc-primary`}
                title="Go to the result that asks for this"
                data-testid="composer-your-turn-go"
              >
                Go to
              </button>
            )}
            {/* A phone keeps the width for the note: there Later is in the menu. */}
            <div className={`items-stretch text-[11px] sm:flex ${putOff ? "flex" : "hidden"}`}>
              <AttentionLaterControl
                leaderId={sessionId}
                askRef={askRef}
                arrivedAt={mark.setAt}
                mark
                variant="chip"
                {...(standingPreview ? { standingOverride: standingPreview } : {})}
              />
            </div>
            <button
              type="button"
              onClick={() => void dismissYourTurn(sessionId, threadKey).catch(() => {})}
              className={`${ACTION_CLASS} text-cc-fg/75 hover:text-cc-fg sm:pr-3.5`}
              aria-label="Dismiss: nothing more to do here"
              title="Dismiss: done with it, or not doing it"
              data-testid="composer-your-turn-dismiss"
            >
              <svg
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                className="h-3 w-3 max-sm:h-4 max-sm:w-4"
                aria-hidden="true"
              >
                <path d="M3.5 8.5 6.5 11.5 12.5 4.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <span className="max-sm:hidden">Dismiss</span>
            </button>
          </>
        )}
      </div>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          anchor={menu.anchor}
          onClose={close}
          items={[
            ...(result
              ? [
                  {
                    label: "Show the message that asks",
                    onClick: showResult,
                  },
                ]
              : []),
            // In the assistant order it is put off one way, as its row is: Later, until news or a time.
            ...(standing && !putOff
              ? [
                  laterMenuItem(
                    putOffChoices(
                      (until) => void putOffAttentionItem(sessionId, askRef, until).catch(() => {}),
                      standing.triage?.label?.by,
                    ),
                  ),
                  ...yourTurnMenuItems(sessionId, threadKey).filter((item) => item.label !== "Remind me later"),
                ]
              : yourTurnMenuItems(sessionId, threadKey)),
          ]}
          widthClassName="w-[min(18rem,calc(100vw-1.5rem))]"
          header={<YourTurnNoteHeader mark={mark} face={face} />}
        />
      )}
    </div>
  );
}

/** Goes back to where the user was reading before the line took them to something. */
function BackButton({ wayBack, tone, className = "" }: { wayBack: WayBack; tone: string; className?: string }) {
  return (
    <button
      type="button"
      onClick={wayBack.goBack}
      className={`${ACTION_CLASS} ${tone} ${className}`}
      title={BACK_MEANING}
      data-testid="composer-way-back"
    >
      Back
    </button>
  );
}

/** The line once what it took the user to is dealt with, and only the way back is left. */
export function ComposerWayBackLine({ onBack, onDismiss }: { onBack: () => void; onDismiss: () => void }) {
  const root = useRef<HTMLDivElement>(null);
  useDockHeight(root);
  return (
    <div
      ref={root}
      className={`flex items-stretch ${LINE_CLASS} bg-cc-hover/40`}
      data-testid="composer-way-back-line"
      data-composer-top-line
      onMouseDown={(event) => event.preventDefault()}
    >
      <button
        type="button"
        onClick={onBack}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 py-1.5 pl-4 pr-2 text-left text-cc-primary hover:bg-cc-hover/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cc-primary/50 max-sm:min-h-9"
        title={BACK_MEANING}
        data-testid="composer-way-back"
      >
        <svg
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          className="h-3.5 w-3.5 shrink-0"
          aria-hidden="true"
        >
          <path d="M6.5 4 3 7.5 6.5 11M3 7.5h6.5a3.5 3.5 0 0 1 0 7" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <span className="min-w-0 truncate font-medium">Back to where you were reading</span>
      </button>
      <button
        type="button"
        onClick={onDismiss}
        className={`${ACTION_CLASS} text-cc-muted hover:text-cc-fg`}
        title="Stay here"
        aria-label="Stay here"
        data-testid="composer-way-back-dismiss"
      >
        <svg
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          className="h-3 w-3"
          aria-hidden="true"
        >
          <path d="M4 4l8 8M12 4l-8 8" strokeLinecap="round" />
        </svg>
      </button>
    </div>
  );
}

/** A mouse layout reserves the collapsed composer's height, so the line's height is added to it. */
export function useDockHeight(root: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const line = root.current;
    const dock = line?.closest<HTMLElement>(".composer-dock");
    if (!line || !dock) return;
    const measure = () => dock.style.setProperty("--composer-your-turn-height", `${line.offsetHeight}px`);
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(line);
    return () => {
      observer?.disconnect();
      dock.style.removeProperty("--composer-your-turn-height");
    };
  }, [root]);
}

/**
 * The thread's open questions in the order they were asked: all of them, and those still pending,
 * without the ones the user put off (Later, Remind me later, muted).
 */
function useThreadQuestions(sessionId: string, threadKey: string) {
  const key = normalizeThreadKey(threadKey);
  const notifications = useStore((s) => s.sessionNotifications?.get(sessionId) ?? NO_NOTIFICATIONS);
  return useMemo(() => {
    const open = notifications.filter(
      (n) => n.category === "needs-input" && !n.done && resolveNotificationOwnerThreadKey(n) === key,
    );
    return { open, pending: open.filter((n) => !isQuietNotification(n)) };
  }, [notifications, key]);
}

/**
 * The questions the line stands in for: those whose own card is off screen. In view, a card is the
 * only copy shown, except the one the line took the user to: it stays, with Back where Go to was. Answer
 * unfolds the question's card in the box, and the arrow steps to the next.
 */
function ComposerQuestions({
  wayBack,
  sessionId,
  threadKey,
  open,
  pending,
  onExpandBox,
}: {
  wayBack: WayBack;
  sessionId: string;
  threadKey: string;
  open: SessionNotification[];
  pending: SessionNotification[];
  onExpandBox: (expanded: boolean) => void;
}) {
  const [shownId, setShownId] = useState<string | null>(null);
  const [unfoldedId, setUnfoldedId] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const offScreen = useQuestionsOffScreen(sessionId, open);
  const unfoldedInView = unfoldedId !== null && !offScreen.has(unfoldedId);
  useEffect(() => {
    // Its card came back on screen; an answer being typed here is never taken away.
    if (unfoldedInView && !root.current?.contains(document.activeElement)) setUnfoldedId(null);
  }, [unfoldedInView]);
  // The unfolded question and the full message box take turns, so together they never fill the
  // screen. What was typed in either stays.
  const boxExpanded = useContext(ComposerVisibilityContext);
  useEffect(() => {
    if (boxExpanded) setUnfoldedId(null);
  }, [boxExpanded]);

  // The question the line took the user to: they are at it from the press until its card, once it stayed on
  // screen, is off it again. A jump that loads another part of the conversation draws the card twice.
  const [reachedId, setReachedId] = useState<string | null>(null);
  const visited = wayBack.from;
  const visitedInView = visited !== null && open.some((n) => n.id === visited) && !offScreen.has(visited);
  useEffect(() => {
    if (!visitedInView) return;
    const timer = setTimeout(() => setReachedId(visited), REACHED_MS);
    return () => clearTimeout(timer);
  }, [visited, visitedInView]);
  const atVisited = visitedInView || (visited !== null && reachedId !== visited);

  // The unfolded one stays even when the user puts it off from its card, until it is folded.
  const waiting = open.filter(
    (n) => n.id === unfoldedId || (n.id === visited && atVisited) || (offScreen.has(n.id) && pending.includes(n)),
  );
  const index = Math.max(
    0,
    waiting.findIndex((n) => n.id === shownId),
  );
  const question = waiting[index];
  if (!question) return visited ? <ComposerWayBackLine onBack={wayBack.goBack} onDismiss={wayBack.forget} /> : null;
  const unfolded = question.id === unfoldedId && !boxExpanded;
  const atQuestion = question.id === visited && atVisited;
  return (
    <ComposerQuestionLine
      root={root}
      sessionId={sessionId}
      threadKey={threadKey}
      question={question}
      position={index + 1}
      count={waiting.length}
      unfolded={unfolded}
      atQuestion={atQuestion}
      wayBack={visited ? wayBack : undefined}
      onGo={() => {
        setShownId(question.id);
        setUnfoldedId(null);
        setReachedId(null);
        wayBack.leaveFor(
          question.id,
          () => navigateToNotification(sessionId, question, useStore.getState().sdkSessions),
          atVisited,
        );
      }}
      onToggle={() => {
        setShownId(question.id);
        setUnfoldedId(unfolded ? null : question.id);
        if (!unfolded) onExpandBox(false);
      }}
      onNext={() => {
        const next = waiting[(index + 1) % waiting.length]!;
        setShownId(next.id);
        if (unfolded) setUnfoldedId(next.id);
      }}
    />
  );
}

/**
 * One question on the line, with its place among those waiting. Pressing it goes to the question in the
 * conversation, and, there (`atQuestion`), back. Unfolded, its card scrolls inside a fixed share of the screen.
 */
export function ComposerQuestionLine({
  root,
  sessionId,
  threadKey,
  question,
  position,
  count,
  unfolded,
  atQuestion = false,
  wayBack,
  onGo,
  onToggle,
  onNext,
}: {
  root: RefObject<HTMLDivElement | null>;
  sessionId: string;
  threadKey: string;
  question: SessionNotification;
  position: number;
  count: number;
  unfolded: boolean;
  atQuestion?: boolean;
  /** Set while there is a place to go back to. */
  wayBack?: WayBack;
  onGo: () => void;
  onToggle: () => void;
  onNext: () => void;
}) {
  useDockHeight(root);
  useQuestionSeen(root, { sessionId, notificationId: question.id, due: question.ringDue === true });
  const unfoldTitle = unfolded ? "Fold the question again" : "Answer it here, without going to it";
  return (
    <div
      ref={root}
      className={`${LINE_CLASS} ${QUESTION_TINT.line}`}
      data-testid="composer-question"
      data-composer-top-line
      onMouseDown={(event) => {
        if (!(event.target as HTMLElement).closest("textarea, input, [contenteditable]")) event.preventDefault();
      }}
    >
      <div className="flex items-stretch">
        <button
          type="button"
          onClick={atQuestion && wayBack ? wayBack.goBack : onGo}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 py-1.5 pl-4 pr-2.5 text-left hover:bg-cc-hover/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cc-primary/50 max-sm:min-h-9"
          title={atQuestion ? BACK_MEANING : "Go to the question in the conversation, with its explanation"}
          data-testid={atQuestion ? "composer-way-back" : "composer-question-go"}
        >
          <svg
            viewBox="0 0 16 16"
            fill="currentColor"
            className={`h-3.5 w-3.5 shrink-0 ${QUESTION_TINT.text}`}
            aria-hidden="true"
          >
            <path d="M8 1.5a4 4 0 0 0-4 4v2.6L2.8 10.4a.6.6 0 0 0 .5.9h9.4a.6.6 0 0 0 .5-.9L12 8.1V5.5a4 4 0 0 0-4-4ZM6.5 12.5a1.5 1.5 0 0 0 3 0Z" />
          </svg>
          <span className="min-w-0 flex-1 truncate text-cc-fg">
            <span className={`font-medium ${QUESTION_TINT.text}`}>
              {/* A phone keeps the width for the question; the bell says what it counts. */}
              {count > 1 ? (
                <>
                  <span className="max-sm:hidden">Question </span>
                  {position} of {count}
                </>
              ) : (
                "Question"
              )}
            </span>
            {/* The unfolded card names it. */}
            {!unfolded && (
              <>
                <span className="text-cc-muted"> · </span>
                {question.summary}
              </>
            )}
          </span>
          <span className={`shrink-0 font-medium ${QUESTION_TINT.text}`}>{atQuestion ? "Back" : "Go to"}</span>
        </button>
        {!atQuestion && wayBack && (
          <BackButton wayBack={wayBack} tone={QUESTION_TINT.text} className="border-l border-cc-border/60" />
        )}
        {!atQuestion && (
          <button
            type="button"
            onClick={onToggle}
            // With Back there too, a phone has no room for it; the question's own card is one press away.
            className={`${ACTION_CLASS} border-l border-cc-border/60 text-cc-fg/75 hover:text-cc-fg ${wayBack && !unfolded ? "max-sm:hidden" : ""}`}
            title={unfoldTitle}
            aria-expanded={unfolded}
            data-testid="composer-question-open"
          >
            {unfolded ? "Fold" : "Answer"}
          </button>
        )}
        {count > 1 && (
          <button
            type="button"
            onClick={onNext}
            className={`${ACTION_CLASS} border-l border-cc-border/60 ${QUESTION_TINT.text}`}
            title="Show the next open question"
            aria-label="Show the next open question"
            data-testid="composer-question-next"
          >
            <svg
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              className="h-3.5 w-3.5"
              aria-hidden="true"
            >
              <path d="M6 3.5 10.5 8 6 12.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        )}
      </div>
      {unfolded && (
        <div
          key={question.id}
          className="max-h-[min(calc(var(--app-height,100dvh)*0.38),20rem)] overflow-y-auto overscroll-contain px-3 pb-2 [&>div]:mt-0 [&>div]:!w-full"
          data-testid="composer-question-card"
        >
          <NotificationMarker
            category="needs-input"
            summary={question.summary}
            sessionId={sessionId}
            notificationId={question.id}
            currentThreadKey={threadKey}
            inComposer
          />
        </div>
      )}
    </div>
  );
}
