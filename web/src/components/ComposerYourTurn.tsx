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
import { formatSnoozeUntil } from "./RemindLaterChoices.js";
import { LooksDoneLine, YourTurnNoteHeader } from "./YourTurnRows.js";

const ACTION_CLASS =
  "flex shrink-0 cursor-pointer items-center justify-center gap-1 px-2.5 text-[11px] font-medium hover:bg-cc-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cc-primary/50 max-sm:min-w-11";
export const LINE_CLASS =
  "overflow-hidden rounded-t-[13px] border-b border-cc-border font-sans-ui text-[12px] leading-snug";
/** An open question's colours on the line. */
const QUESTION_TINT = { line: "bg-cc-attention/10", text: "text-cc-attention" };
const NO_NOTIFICATIONS: SessionNotification[] = [];

/**
 * The message box's top line: what the thread asks of the user, right where they answer, in view
 * wherever the conversation is scrolled. It is part of the box, so the conversation ends above it
 * and nothing lies under it. One line at most, however much is open, so the box never grows over the
 * reading: the thread's open questions share it with a count, and its Your turn waits for them.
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
  if (pending.length === 0 && move) return <ComposerYourTurn {...move} />;
  if (open.length === 0) return null;
  return (
    <ComposerQuestions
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
  standingPreview,
}: {
  sessionId: string;
  threadKey: string;
  mark: YourTurnMark;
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
  const showResult = () => void openYourTurn({ ...mark, sessionId, threadKey }, useStore.getState().sdkSessions);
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
            {(mark.messageId || mark.messageIdHash) && !putOff && (
              <button
                type="button"
                onClick={showResult}
                className={`${ACTION_CLASS} text-cc-primary`}
                title="Go to the result that asks for this"
                data-testid="composer-your-turn-show"
              >
                Show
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
            ...(mark.messageId || mark.messageIdHash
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
 * only copy shown. Answer unfolds the question's card in the box, and the arrow steps to the next.
 */
function ComposerQuestions({
  sessionId,
  threadKey,
  open,
  pending,
  onExpandBox,
}: {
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

  // The unfolded one stays even when the user puts it off from its card, until it is folded.
  const waiting = open.filter((n) => n.id === unfoldedId || (offScreen.has(n.id) && pending.includes(n)));
  const index = Math.max(
    0,
    waiting.findIndex((n) => n.id === shownId),
  );
  const question = waiting[index];
  if (!question) return null;
  const unfolded = question.id === unfoldedId && !boxExpanded;
  return (
    <ComposerQuestionLine
      root={root}
      sessionId={sessionId}
      threadKey={threadKey}
      question={question}
      position={index + 1}
      count={waiting.length}
      unfolded={unfolded}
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

/** One question on the line, with its place among those waiting. Unfolded, its card scrolls inside a fixed share of the screen. */
export function ComposerQuestionLine({
  root,
  sessionId,
  threadKey,
  question,
  position,
  count,
  unfolded,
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
  onToggle: () => void;
  onNext: () => void;
}) {
  useDockHeight(root);
  useQuestionSeen(root, { sessionId, notificationId: question.id, due: question.ringDue === true });
  const name = count > 1 ? `Question ${position} of ${count}` : "Question";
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
          onClick={onToggle}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 py-1.5 pl-4 pr-3.5 text-left hover:bg-cc-hover/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cc-primary/50 max-sm:min-h-9"
          aria-expanded={unfolded}
          data-testid="composer-question-open"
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
            <span className={`font-medium ${QUESTION_TINT.text}`}>{name}</span>
            {/* The unfolded card names it. */}
            {!unfolded && (
              <>
                <span className="text-cc-muted"> · </span>
                {question.summary}
              </>
            )}
          </span>
          <span className={`shrink-0 font-medium ${QUESTION_TINT.text}`}>{unfolded ? "Fold" : "Answer"}</span>
        </button>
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
