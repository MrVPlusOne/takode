import type { LeaderProfilePortrait } from "../../shared/leader-profile-portraits.js";
import type { YourMoveMark } from "../../shared/your-move.js";
import { isTopicViewKey } from "../../shared/topic-thread-key.js";
import { finishYourMove } from "../api/your-move.js";
import type { AttentionThreadTitles } from "../hooks/useAttentionThreadTitles.js";
import { LEADER_LOG_LABEL, MAIN_THREAD_KEY } from "../utils/thread-projection.js";
import { useThreadYourMove, yourMoveMenuItems, type YourMoveItem } from "../utils/your-move.js";
import { AttentionRowButton, NextMark } from "./AttentionItemRows.js";
import { YourMoveIcon } from "./AttentionKind.js";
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
 * thread and how long it has waited. Tapping opens the result; Done sits beside the row, outside its
 * button; right-click or long-press adds Remind me later. A snoozed one says when it comes back.
 */
export function YourMoveRow({
  item,
  onOpen,
  threads,
  sessionTagFor,
  portraitFor,
  isNext = false,
}: { item: YourMoveItem; isNext?: boolean } & YourMoveRowProps) {
  const name = yourMoveThreadName(item, threads);
  const portrait = portraitFor?.(item);
  const snoozed = item.snoozedUntil !== undefined && item.snoozedUntil > Date.now();
  const meta = [
    sessionTagFor?.(item),
    snoozed ? `back ${formatSnoozeUntil(item.snoozedUntil!)}` : `waiting ${waitedText(Date.now() - item.setAt)}`,
  ].filter(Boolean);
  return (
    <div className="flex items-stretch" data-testid="your-move-row">
      <div className="min-w-0 flex-1">
        <AttentionRowButton
          name={`${name}: ${item.note}`}
          onOpen={() => onOpen(item)}
          menuItems={() => yourMoveMenuItems(item.sessionId, item.threadKey)}
          isNext={isNext}
          testId="your-move-row-open"
          kind="your-move"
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
                {item.note}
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
          </span>
        </AttentionRowButton>
      </div>
      {!snoozed && (
        <button
          type="button"
          onClick={() => void finishYourMove(item.sessionId, item.threadKey).catch(() => {})}
          className="mr-2 my-auto inline-flex h-8 shrink-0 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-cc-muted transition-colors hover:bg-cc-hover hover:text-cc-fg cursor-pointer"
          aria-label={`Done with ${name}`}
          title="Done: read it, nothing more to do there"
          data-testid="your-move-done"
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
          Done
        </button>
      )}
    </div>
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

/** "40m", "5h", "2d". */
export function waitedText(ms: number): string {
  const hours = Math.floor(ms / 3_600_000);
  if (hours < 1) return `${Math.max(1, Math.floor(ms / 60_000))}m`;
  if (hours < 48) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

/**
 * On the thread's strip while it is the user's move: a quiet chip that opens the Scribe's note with
 * Done and Remind me later, so after reading the user can drop it right where they are. Nothing
 * when the thread has no mark.
 */
export function YourMoveChip({ sessionId, threadKey }: { sessionId: string; threadKey: string }) {
  const mark = useThreadYourMove(sessionId, threadKey);
  if (!mark) return null;
  return <YourMoveChipView sessionId={sessionId} threadKey={threadKey} mark={mark} />;
}

/** The chip itself, for the Playground. */
export function YourMoveChipView({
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
  return (
    <>
      <button
        type="button"
        onClick={toggle}
        className={`inline-flex h-6 shrink-0 items-center gap-1 rounded-full border border-cc-border px-1.5 text-[11px] font-medium transition-colors hover:bg-cc-hover cursor-pointer max-sm:-my-1 max-sm:h-8 max-sm:min-w-8 max-sm:justify-center ${snoozed ? "text-cc-muted" : "text-cc-fg/80"}`}
        aria-label={`Your move: ${mark.note}`}
        aria-expanded={!!menu}
        title={`Your move: ${mark.note}`}
        data-testid="your-move-chip"
      >
        <YourMoveIcon className="h-3.5 w-3.5 shrink-0" />
        <span className="max-sm:hidden">Your move</span>
      </button>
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
    </>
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
    </div>
  );
}
