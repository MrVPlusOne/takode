import type { LeaderProfilePortrait } from "../../shared/leader-profile-portraits.js";
import type { YourTurnMark } from "../../shared/your-turn.js";
import { isTopicViewKey } from "../../shared/topic-thread-key.js";
import { dismissYourTurn } from "../api/your-turn.js";
import type { AttentionThreadTitles } from "../hooks/useAttentionThreadTitles.js";
import { LEADER_LOG_LABEL, MAIN_THREAD_KEY } from "../utils/thread-projection.js";
import type { YourTurnFace } from "../utils/attention-state.js";
import { yourTurnMenuItems, type YourTurnItem } from "../utils/your-turn.js";
import { AttentionRowButton, NextMark, withPlaceActions } from "./AttentionItemRows.js";
import { YourTurnIcon, waitedText } from "./AttentionKind.js";
import { assistantRowParts, type AssistantRowInfo } from "./AttentionAssistantParts.js";
import { LeaderProfilePortraitImage } from "./LeaderProfilePortraitButton.js";
import { NewThreadIcon } from "./library/library-icons.js";
import { formatSnoozeUntil } from "./RemindLaterChoices.js";

const QUEST_THREAD = /^q-\d+$/;

export interface YourTurnRowProps {
  onOpen: (item: YourTurnItem) => void;
  threads?: AttentionThreadTitles;
  /** The short session reference, in the list across sessions. */
  sessionTagFor?: (item: YourTurnItem) => string | undefined;
  portraitFor?: (item: YourTurnItem) => LeaderProfilePortrait | undefined;
}

/**
 * One thread waiting on the user's turn: the assistant's note first (what to come back for), then the
 * thread and how long it has waited, and evidence an agent saw that it looks done. Tapping opens the
 * result; Dismiss sits beside the row, outside its button; right-click or long-press adds Remind me
 * later. A snoozed one says when it comes back.
 */
export function YourTurnRow({
  item,
  onOpen,
  threads,
  sessionTagFor,
  portraitFor,
  isNext = false,
  assist,
}: {
  item: YourTurnItem;
  isNext?: boolean;
  /** In the assistant order: the assistant's step and Not now in the menu. */
  assist?: AssistantRowInfo;
} & YourTurnRowProps) {
  const name = yourTurnThreadName(item, threads);
  const portrait = portraitFor?.(item);
  const snoozed = item.snoozedUntil !== undefined && item.snoozedUntil > Date.now();
  const meta = [
    sessionTagFor?.(item),
    snoozed ? `back ${formatSnoozeUntil(item.snoozedUntil!)}` : `waiting ${waitedText(Date.now() - item.setAt)}`,
  ].filter(Boolean);
  const parts = assistantRowParts(assist, item);
  if (parts.extra) meta.push(parts.extra);
  return (
    <div className="flex items-stretch" data-testid="your-turn-row">
      <div className="min-w-0 flex-1">
        <AttentionRowButton
          name={`${name}: ${item.note}`}
          onOpen={() => onOpen(item)}
          menuItems={() => withPlaceActions(yourTurnMenuItems(item.sessionId, item.threadKey), assist)}
          isNext={isNext}
          testId="your-turn-row-open"
          kind="your-turn"
          place={item}
        >
          <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center text-cc-fg/70">
            {portrait ? <LeaderProfilePortraitImage portrait={portrait} size="sm" /> : <YourTurnIcon />}
          </span>
          <span className="block min-w-0 flex-1">
            <span className="flex min-w-0 items-start gap-2">
              <span
                className="min-w-0 flex-1 truncate text-[12px] text-cc-fg/90"
                title={item.note}
                data-testid="your-turn-note"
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
 * (`takode your-turn looks-done`), shown with the mark so Dismiss beside it settles it in one tap.
 */
export function LooksDoneLine({ evidence, className }: { evidence: string; className: string }) {
  return (
    <span
      className={`block min-w-0 text-[10px] text-cc-muted ${className}`}
      title={`Looks done: ${evidence}`}
      data-testid="your-turn-looks-done"
    >
      <span className="font-medium text-cc-fg/70">Looks done:</span> {evidence}
    </span>
  );
}

/**
 * Dismiss beside a Your turn row, outside its button: done with it, or decided not to take the step.
 */
function DismissButton({ item, name, className }: { item: YourTurnItem; name: string; className: string }) {
  return (
    <button
      type="button"
      onClick={() => void dismissYourTurn(item.sessionId, item.threadKey).catch(() => {})}
      className={`${className} inline-flex shrink-0 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-cc-muted transition-colors hover:bg-cc-hover hover:text-cc-fg cursor-pointer`}
      aria-label={`Dismiss ${name}`}
      title="Dismiss: done with it, or not doing it"
      data-testid="your-turn-dismiss"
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
export function yourTurnThreadName(
  item: Pick<YourTurnItem, "sessionId" | "threadKey">,
  threads?: AttentionThreadTitles,
) {
  const key = item.threadKey;
  if (key === MAIN_THREAD_KEY) return LEADER_LOG_LABEL;
  const title = threads?.titleFor(item.sessionId, key);
  if (QUEST_THREAD.test(key)) return title || key;
  return title || "Thread";
}

/** What the menu of the message box's Your turn line opens with: how long it has waited (or when it comes back) and the assistant's note. */
export function YourTurnNoteHeader({ mark, face }: { mark: YourTurnMark; face: YourTurnFace }) {
  const snoozed = mark.snoozedUntil !== undefined && mark.snoozedUntil > Date.now();
  const state = snoozed
    ? `back ${formatSnoozeUntil(mark.snoozedUntil!)}`
    : `waiting ${waitedText(Date.now() - mark.setAt)}`;
  return (
    <div className="border-b border-cc-border/50 px-3 pb-2 pt-1" data-testid="composer-your-turn-menu-note">
      <div className="flex items-center gap-1 text-[10px] font-medium text-cc-muted">
        <YourTurnIcon className="h-3 w-3" />
        {face.name} · {state}
      </div>
      <div className="mt-0.5 text-[12px] text-cc-fg">{face.text}</div>
      {mark.looksDone && <LooksDoneLine evidence={mark.looksDone} className="mt-1 whitespace-normal break-words" />}
    </div>
  );
}
