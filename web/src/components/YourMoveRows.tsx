import { useRef } from "react";
import type { LeaderProfilePortrait } from "../../shared/leader-profile-portraits.js";
import type { YourMoveMark } from "../../shared/your-move.js";
import { isTopicViewKey } from "../../shared/topic-thread-key.js";
import { dismissYourMove } from "../api/your-move.js";
import type { AttentionThreadTitles } from "../hooks/useAttentionThreadTitles.js";
import { LEADER_LOG_LABEL, MAIN_THREAD_KEY, normalizeThreadKey } from "../utils/thread-projection.js";
import { AttentionLaterControl, useAskLook, type AskStanding } from "./AttentionLaterControl.js";
import type { YourMoveFace } from "../utils/attention-state.js";
import { openYourMove, useYourMoveFace, yourMoveMenuItems, type YourMoveItem } from "../utils/your-move.js";
import { useStore } from "../store.js";
import { AttentionRowButton, NextMark, withPlaceActions } from "./AttentionItemRows.js";
import { YourMoveIcon, waitedText } from "./AttentionKind.js";
import { assistantRowParts, type AssistantRowInfo } from "./AttentionAssistantParts.js";
import { ContextMenu, useMenuButton } from "./ContextMenu.js";
import { LeaderProfilePortraitImage } from "./LeaderProfilePortraitButton.js";
import { NewThreadIcon } from "./library/library-icons.js";
import { formatSnoozeUntil } from "./RemindLaterChoices.js";

const QUEST_THREAD = /^q-\d+$/;

export interface YourMoveRowProps {
  onOpen: (item: YourMoveItem) => void;
  threads?: AttentionThreadTitles;
  /** The short session reference, in the list across sessions. */
  sessionTagFor?: (item: YourMoveItem) => string | undefined;
  portraitFor?: (item: YourMoveItem) => LeaderProfilePortrait | undefined;
}

/**
 * One thread waiting on the user's move: the assistant's note first (what to come back for), then the
 * thread and how long it has waited, and evidence an agent saw that it looks done. Tapping opens the
 * result; Dismiss sits beside the row, outside its button; right-click or long-press adds Remind me
 * later. A snoozed one says when it comes back.
 */
export function YourMoveRow({
  item,
  onOpen,
  threads,
  sessionTagFor,
  portraitFor,
  isNext = false,
  assist,
}: {
  item: YourMoveItem;
  isNext?: boolean;
  /** In the assistant order: the assistant's step and Not now in the menu. */
  assist?: AssistantRowInfo;
} & YourMoveRowProps) {
  const name = yourMoveThreadName(item, threads);
  const portrait = portraitFor?.(item);
  const snoozed = item.snoozedUntil !== undefined && item.snoozedUntil > Date.now();
  const meta = [
    sessionTagFor?.(item),
    snoozed ? `back ${formatSnoozeUntil(item.snoozedUntil!)}` : `waiting ${waitedText(Date.now() - item.setAt)}`,
  ].filter(Boolean);
  const parts = assistantRowParts(assist, item);
  if (parts.extra) meta.push(parts.extra);
  return (
    <div className="flex items-stretch" data-testid="your-move-row">
      <div className="min-w-0 flex-1">
        <AttentionRowButton
          name={`${name}: ${item.note}`}
          onOpen={() => onOpen(item)}
          menuItems={() => withPlaceActions(yourMoveMenuItems(item.sessionId, item.threadKey), assist)}
          isNext={isNext}
          testId="your-move-row-open"
          kind="your-move"
          place={item}
        >
          <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center text-cc-fg/70">
            {portrait ? <LeaderProfilePortraitImage portrait={portrait} size="sm" /> : <YourMoveIcon />}
          </span>
          <span className="block min-w-0 flex-1">
            <span className="flex min-w-0 items-start gap-2">
              <span
                className="min-w-0 flex-1 truncate text-[12px] text-cc-fg/90"
                title={item.note}
                data-testid="your-move-note"
              >
                {parts.step ?? item.note}
              </span>
              {isNext && <NextMark />}
            </span>
            <span className="mt-0.5 flex min-w-0 items-baseline gap-1 text-[10px] text-cc-muted">
              <span className="min-w-0 truncate font-medium text-cc-fg/70" title={name}>
                {isTopicViewKey(item.threadKey) && (
                  <NewThreadIcon className="mr-1 inline h-3 w-3 align-[-1px] text-cc-primary" />
                )}
                {name}
              </span>
              <span className="shrink-0">· {meta.join(" · ")}</span>
            </span>
            {item.looksDone && <LooksDoneLine evidence={item.looksDone} className="mt-0.5 line-clamp-2" />}
          </span>
        </AttentionRowButton>
      </div>
      {!snoozed && <DismissButton item={item} name={name} className="mr-2 my-auto h-8" />}
    </div>
  );
}

/**
 * Evidence an agent saw outside Takode that the user may already have taken the step
 * (`takode your-move looks-done`), shown with the mark so Dismiss beside it settles it in one tap.
 */
function LooksDoneLine({ evidence, className }: { evidence: string; className: string }) {
  return (
    <span
      className={`block min-w-0 text-[10px] text-cc-muted ${className}`}
      title={`Looks done: ${evidence}`}
      data-testid="your-move-looks-done"
    >
      <span className="font-medium text-cc-fg/70">Looks done:</span> {evidence}
    </span>
  );
}

/**
 * Dismiss beside a Your move row, outside its button: done with it, or decided not to take the step.
 */
function DismissButton({ item, name, className }: { item: YourMoveItem; name: string; className: string }) {
  return (
    <button
      type="button"
      onClick={() => void dismissYourMove(item.sessionId, item.threadKey).catch(() => {})}
      className={`${className} inline-flex shrink-0 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-cc-muted transition-colors hover:bg-cc-hover hover:text-cc-fg cursor-pointer`}
      aria-label={`Dismiss ${name}`}
      title="Dismiss: done with it, or not doing it"
      data-testid="your-move-dismiss"
    >
      <svg
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        className="h-3 w-3"
        aria-hidden="true"
      >
        <path d="M3.5 8.5 6.5 11.5 12.5 4.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      Dismiss
    </button>
  );
}

/** A quest by its title, a plain thread by its name, Main as the leader log. */
export function yourMoveThreadName(
  item: Pick<YourMoveItem, "sessionId" | "threadKey">,
  threads?: AttentionThreadTitles,
) {
  const key = item.threadKey;
  if (key === MAIN_THREAD_KEY) return LEADER_LOG_LABEL;
  const title = threads?.titleFor(item.sessionId, key);
  if (QUEST_THREAD.test(key)) return title || key;
  return title || "Thread";
}

/**
 * At the bottom of the thread while it is the user's move, where the thread's status chip sits: the
 * assistant's note in full, with Dismiss right on the chip. The rest of the chip opens the note with
 * the message that asks, Dismiss and Remind me later. A snoozed mark says when it comes back instead
 * of offering Dismiss.
 */
export function YourMoveStatusChip({
  sessionId,
  threadKey,
  mark,
  standingPreview,
}: {
  sessionId: string;
  threadKey: string;
  mark: YourMoveMark;
  /** The Playground's stand-in for the assistant order's standing, which shows Not now or Bring back. */
  standingPreview?: AskStanding;
}) {
  const { menu, toggle, close } = useMenuButton();
  const face = useYourMoveFace(sessionId, threadKey, mark);
  const snoozed = mark.snoozedUntil !== undefined && mark.snoozedUntil > Date.now();
  const chipRef = useRef<HTMLDivElement>(null);
  const askRef = normalizeThreadKey(threadKey);
  // In the assistant order: the chip's look (it lets the row offer Later) and Not now beside Dismiss.
  useAskLook(chipRef, { leaderId: sessionId, askRef, active: !snoozed });
  return (
    <div
      ref={chipRef}
      // Its own font and size: the thread status footer it sits in is monospace and tiny. The assistant's
      // note takes the room and the actions sit together at the end; on a phone they wrap under the
      // note to the right, within thumb reach (Jiayi, Dec 20: on the iPhone the note was squeezed
      // into a narrow column beside four equal-looking cells).
      className="flex max-w-full flex-wrap items-center gap-1 rounded-2xl border border-cc-border/60 bg-cc-card/80 p-1 font-sans-ui text-[12px] leading-snug shadow-[0_8px_20px_rgba(0,0,0,0.18)]"
      data-thread-status-chip="your-move"
      data-testid="your-move-status-chip"
    >
      <button
        type="button"
        onClick={toggle}
        className="flex min-w-0 flex-1 basis-[15rem] cursor-pointer items-start gap-1.5 rounded-xl px-2 py-1 text-left hover:bg-cc-hover/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cc-primary/50"
        aria-label={`${face.name}: ${face.text}`}
        aria-expanded={!!menu}
        title={face.meaning ?? "Your next step here. Clears when you reply or Dismiss it."}
        data-testid="your-move-chip"
      >
        <YourMoveIcon
          className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${snoozed || face.quiet ? "text-cc-muted" : "text-cc-fg/75"}`}
        />
        <span className="min-w-0 whitespace-normal break-words">
          <span className={`font-medium ${snoozed || face.quiet ? "text-cc-muted" : "text-cc-fg/85"}`}>
            {face.name}
            {face.reason && ` · ${face.reason.text}`}
          </span>
          <span className="text-cc-muted"> · </span>
          <span className="text-cc-muted" data-testid="your-move-status-note">
            {face.text}
          </span>
          {mark.looksDone && (
            <LooksDoneLine evidence={mark.looksDone} className="mt-0.5 whitespace-normal break-words" />
          )}
        </span>
      </button>
      <div
        className="ml-auto flex shrink-0 flex-wrap items-stretch justify-end divide-x divide-cc-border/60 overflow-hidden rounded-full border border-cc-border/60 text-[11px]"
        data-testid="your-move-chip-actions"
      >
        {!snoozed && (
          <AttentionLaterControl
            leaderId={sessionId}
            askRef={askRef}
            arrivedAt={mark.setAt}
            mark
            variant="chip"
            {...(standingPreview ? { standingOverride: standingPreview } : {})}
          />
        )}
        {snoozed ? (
          <span className="flex shrink-0 items-center px-2.5 py-1 text-cc-muted">
            back {formatSnoozeUntil(mark.snoozedUntil!)}
          </span>
        ) : (
          <button
            type="button"
            onClick={() => void dismissYourMove(sessionId, threadKey).catch(() => {})}
            className="flex shrink-0 cursor-pointer items-center gap-1 px-2.5 py-1 font-medium text-cc-fg/75 hover:bg-cc-hover/70 hover:text-cc-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cc-primary/50 max-sm:min-h-8"
            aria-label="Dismiss: nothing more to do here"
            title="Dismiss: done with it, or not doing it"
            data-testid="your-move-chip-dismiss"
          >
            <svg
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              className="h-3 w-3"
              aria-hidden="true"
            >
              <path d="M3.5 8.5 6.5 11.5 12.5 4.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            Dismiss
          </button>
        )}
      </div>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          anchor={menu.anchor}
          onClose={close}
          items={[
            // The ask can sit far above the chip once work went on in the thread.
            ...(mark.messageId || mark.messageIdHash
              ? [
                  {
                    label: "Show the message that asks",
                    onClick: () =>
                      void openYourMove({ ...mark, sessionId, threadKey }, useStore.getState().sdkSessions),
                  },
                ]
              : []),
            ...yourMoveMenuItems(sessionId, threadKey),
          ]}
          widthClassName="w-[min(18rem,calc(100vw-1.5rem))]"
          header={<YourMoveNoteHeader mark={mark} face={face} />}
        />
      )}
    </div>
  );
}

/** What the chip's menu opens with: how long it has waited (or when it comes back) and the assistant's note. */
export function YourMoveNoteHeader({ mark, face }: { mark: YourMoveMark; face: YourMoveFace }) {
  const snoozed = mark.snoozedUntil !== undefined && mark.snoozedUntil > Date.now();
  const state = snoozed
    ? `back ${formatSnoozeUntil(mark.snoozedUntil!)}`
    : `waiting ${waitedText(Date.now() - mark.setAt)}`;
  return (
    <div className="border-b border-cc-border/50 px-3 pb-2 pt-1" data-testid="your-move-chip-note">
      <div className="flex items-center gap-1 text-[10px] font-medium text-cc-muted">
        <YourMoveIcon className="h-3 w-3" />
        {face.name} · {state}
      </div>
      <div className="mt-0.5 text-[12px] text-cc-fg">{face.text}</div>
      {mark.looksDone && <LooksDoneLine evidence={mark.looksDone} className="mt-1 whitespace-normal break-words" />}
    </div>
  );
}
