import { useRef } from "react";
import type { LeaderProfilePortrait } from "../../shared/leader-profile-portraits.js";
import type { YourMoveMark } from "../../shared/your-move.js";
import { isTopicViewKey } from "../../shared/topic-thread-key.js";
import { dismissYourMove } from "../api/your-move.js";
import type { AttentionThreadTitles } from "../hooks/useAttentionThreadTitles.js";
import { LEADER_LOG_LABEL, MAIN_THREAD_KEY, normalizeThreadKey } from "../utils/thread-projection.js";
import { AttentionLaterControl, useAskLook } from "./AttentionLaterControl.js";
import { yourMoveMenuItems, type YourMoveItem } from "../utils/your-move.js";
import { AttentionRowButton, NextMark, withPlaceActions } from "./AttentionItemRows.js";
import { YourMoveBadge, YourMoveIcon, waitedText } from "./AttentionKind.js";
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
 * One thread waiting on the user's move: the Scribe's note first (what to come back for), then the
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
  /** In the assistant order: the tinted Your move badge, the Scribe's step and Not now in the menu. */
  assist?: AssistantRowInfo;
} & YourMoveRowProps) {
  const name = yourMoveThreadName(item, threads);
  const portrait = portraitFor?.(item);
  const snoozed = item.snoozedUntil !== undefined && item.snoozedUntil > Date.now();
  const meta = [
    sessionTagFor?.(item),
    snoozed ? `back ${formatSnoozeUntil(item.snoozedUntil!)}` : `waiting ${waitedText(Date.now() - item.setAt)}`,
  ].filter(Boolean);
  const parts = assistantRowParts(assist);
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
              {assist && <YourMoveBadge />}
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
 * Scribe's note in full, with Dismiss right on the chip. The rest of the chip opens the note with
 * Dismiss and Remind me later. A snoozed mark says when it comes back instead of offering Dismiss.
 */
export function YourMoveStatusChip({
  sessionId,
  threadKey,
  mark,
}: {
  sessionId: string;
  threadKey: string;
  mark: YourMoveMark;
}) {
  const { menu, toggle, close } = useMenuButton();
  const snoozed = mark.snoozedUntil !== undefined && mark.snoozedUntil > Date.now();
  const chipRef = useRef<HTMLDivElement>(null);
  const askRef = normalizeThreadKey(threadKey);
  // In the assistant order: the chip's look (after Bring to top) and Not now beside Dismiss.
  useAskLook(chipRef, { leaderId: sessionId, askRef, active: !snoozed });
  return (
    <div
      ref={chipRef}
      className="inline-flex max-w-full items-stretch rounded-full border border-cc-border/60 bg-cc-card/70 text-[11px] leading-tight shadow-[0_8px_20px_rgba(0,0,0,0.18)]"
      data-thread-status-chip="your-move"
      data-testid="your-move-status-chip"
    >
      <button
        type="button"
        onClick={toggle}
        className="flex min-w-0 cursor-pointer flex-wrap items-center gap-x-1.5 gap-y-0.5 rounded-l-full py-1 pl-2.5 pr-2 text-left hover:bg-cc-hover/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cc-primary/50 max-sm:min-h-8"
        aria-label={`Your move: ${mark.note}`}
        aria-expanded={!!menu}
        title="Dismiss or Remind me later"
        data-testid="your-move-chip"
      >
        <YourMoveIcon className={`h-3 w-3 shrink-0 ${snoozed ? "text-cc-muted" : "text-cc-fg/75"}`} />
        <span className={`shrink-0 font-medium ${snoozed ? "text-cc-muted" : "text-cc-fg/75"}`}>Your move</span>
        <span
          className="min-w-0 basis-full whitespace-normal break-words text-cc-muted/80 sm:basis-auto"
          data-testid="your-move-status-note"
        >
          {mark.note}
        </span>
        {mark.looksDone && (
          <LooksDoneLine evidence={mark.looksDone} className="basis-full whitespace-normal break-words" />
        )}
      </button>
      {!snoozed && (
        <AttentionLaterControl leaderId={sessionId} askRef={askRef} arrivedAt={mark.setAt} mark variant="chip" />
      )}
      {snoozed ? (
        <span className="flex shrink-0 items-center border-l border-cc-border/60 px-2.5 text-cc-muted">
          back {formatSnoozeUntil(mark.snoozedUntil!)}
        </span>
      ) : (
        <button
          type="button"
          onClick={() => void dismissYourMove(sessionId, threadKey).catch(() => {})}
          className="flex shrink-0 cursor-pointer items-center gap-1 rounded-r-full border-l border-cc-border/60 pl-2 pr-2.5 font-medium text-cc-fg/75 hover:bg-cc-hover/70 hover:text-cc-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cc-primary/50 max-sm:min-w-[4rem] max-sm:justify-center"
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
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          anchor={menu.anchor}
          onClose={close}
          items={yourMoveMenuItems(sessionId, threadKey)}
          widthClassName="w-[min(18rem,calc(100vw-1.5rem))]"
          header={<YourMoveNoteHeader mark={mark} />}
        />
      )}
    </div>
  );
}

/** What the chip's menu opens with: how long it has waited (or when it comes back) and the Scribe's note. */
export function YourMoveNoteHeader({ mark }: { mark: YourMoveMark }) {
  const snoozed = mark.snoozedUntil !== undefined && mark.snoozedUntil > Date.now();
  const state = snoozed
    ? `back ${formatSnoozeUntil(mark.snoozedUntil!)}`
    : `waiting ${waitedText(Date.now() - mark.setAt)}`;
  return (
    <div className="border-b border-cc-border/50 px-3 pb-2 pt-1" data-testid="your-move-chip-note">
      <div className="flex items-center gap-1 text-[10px] font-medium text-cc-muted">
        <YourMoveIcon className="h-3 w-3" />
        Your move · {state}
      </div>
      <div className="mt-0.5 text-[12px] text-cc-fg">{mark.note}</div>
      {mark.looksDone && <LooksDoneLine evidence={mark.looksDone} className="mt-1 whitespace-normal break-words" />}
    </div>
  );
}
