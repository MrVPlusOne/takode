import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type Ref } from "react";
import type { LeaderProfilePortrait } from "../../shared/leader-profile-portraits.js";
import { useOutsidePress } from "../hooks/useOutsidePress.js";
import { createPortal } from "./conversation-portal.js";
import { useGlobalNeedsInputEntries } from "../hooks/useGlobalNeedsInputEntries.js";
import { useAttentionCue } from "../utils/attention-cue.js";
import { useNextAttention, useTrackedNotifyMeEntries } from "../hooks/useNextAttention.js";
import { attentionListOrder, useHeldAttentionOrder, useRecordAssistantOrder } from "../hooks/useOrderedAttention.js";
import { useStore } from "../store.js";
import { useAttentionThreadTitles, type AttentionThreadTitles } from "../hooks/useAttentionThreadTitles.js";
import { useShallow } from "zustand/react/shallow";
import {
  attentionPlaceIndex,
  attentionPlaceKey,
  buildAttentionBacklog,
  countAttentionPlaces,
  collectThreadReminders,
  type AttentionBacklog,
  type NextAttentionItem,
} from "../utils/next-attention.js";
import {
  AttentionItemRow,
  AttentionItemSections,
  attentionSectionGroups,
  type AttentionGroup,
} from "./AttentionItemRows.js";
import type { AssistantRowInfo } from "./AttentionAssistantParts.js";
import { ATTENTION_LANE_TITLE, ATTENTION_LANES } from "../../shared/attention-order.js";
import type { AssistantAttention } from "../utils/assistant-attention.js";
import type { AttentionListOrder } from "../hooks/useOrderedAttention.js";
import {
  AttentionKindIcon,
  BellIcon,
  NextChevron,
  attentionKindOf,
  attentionTone,
  type AttentionKind,
} from "./AttentionKind.js";
import { useNotifyMeSummary } from "./NotifyMe.js";
import { ATTENTION_LIST_HASH, ATTENTION_OPEN_EVENT } from "../utils/routing.js";
import { openYourMove, useYourMoves, type YourMoveItem } from "../utils/your-move.js";
import { YourMoveRow, type YourMoveRowProps } from "./YourMoveRows.js";

import { ATTENTION_SECTIONS } from "../utils/next-attention.js";

/** Dispatched by the "Next Item Across Sessions" keyboard shortcut. */
export const ATTENTION_NEXT_EVENT = "takode:attention-next";

/**
 * The top bar's attention list: a count that opens everything across sessions
 * that needs the user, grouped by priority, with a Next step (and keyboard
 * shortcut) that walks the whole list. Below it, collapsed, sit muted prompts,
 * tracked Notify Me threads without a result and threads snoozed with "Remind me
 * later", which Next skips. With only those, the button stays as a quiet bell
 * without a count; with nothing at all it is hidden. `compact` is the phone top bar's larger form.
 */
export function GlobalAttentionMenu({ compact = false }: { compact?: boolean }) {
  const attention = useNextAttention();
  const { queue, byType, next, goNext, open: openItem } = attention;
  const { mutedEntries } = useGlobalNeedsInputEntries();
  const notifyMe = useNotifyMeSummary();
  const [open, setOpen] = useState(false);
  // Pending results are a subset of tracked threads, and already in the queue.
  const waitingTrackedCount = notifyMe.tracked - notifyMe.pending;
  const trackedEntries = useTrackedNotifyMeEntries(open && waitingTrackedCount > 0, notifyMe.signature);
  const reminderSource = useStore(
    useShallow((s) => ({
      sdkSessions: s.sdkSessions,
      syncedProjectionValues: s.syncedProjectionValues,
      syncedProjectionKeys: s.syncedProjectionKeys,
    })),
  );
  const reminders = useMemo(() => collectThreadReminders(reminderSource), [reminderSource]);
  const yourMoves = useYourMoves();
  const backlog = useMemo(
    () =>
      buildAttentionBacklog({
        muted: mutedEntries,
        tracked: trackedEntries,
        reminders,
        yourMoveSnoozed: yourMoves.snoozed,
      }),
    [mutedEntries, trackedEntries, reminders, yourMoves],
  );
  const hasAnything =
    queue.length > 0 ||
    mutedEntries.length > 0 ||
    waitingTrackedCount > 0 ||
    reminders.length > 0 ||
    yourMoves.snoozed.length > 0;
  const triggerRef = useRef<HTMLButtonElement>(null);

  // No banner says where a step went: the session and tab it opens show that.
  const step = useCallback(() => {
    goNext();
  }, [goNext]);

  useEffect(() => {
    window.addEventListener(ATTENTION_NEXT_EVENT, step);
    return () => window.removeEventListener(ATTENTION_NEXT_EVENT, step);
  }, [step]);

  // A phone reminder links here (`ATTENTION_LIST_HASH`): a cold start lands on the hash, a running app gets the event.
  useEffect(() => {
    const openList = () => setOpen(true);
    if (window.location.hash === ATTENTION_LIST_HASH) {
      window.history.replaceState(window.history.state, "", "#/");
      openList();
    }
    window.addEventListener(ATTENTION_OPEN_EVENT, openList);
    return () => window.removeEventListener(ATTENTION_OPEN_EVENT, openList);
  }, []);

  // Close once everything is handled, but not while the list is still loading (a reminder can open it at startup).
  const hadAnything = useRef(hasAnything);
  useEffect(() => {
    if (hadAnything.current && !hasAnything) setOpen(false);
    hadAnything.current = hasAnything;
  }, [hasAnything]);

  // While a question is open the pill counts only questions, so amber with a
  // large number never hides that just one needs an answer. The list still has everything.
  // The pill follows today's order in both order modes: the assistant order never changes its colour.
  const topKind = byType[0] ? attentionKindOf(byType[0]) : undefined;
  // Otherwise it counts places (a topic with three new answers is one), not messages.
  const questions = byType.filter((item) => item.kind === "needs-input");
  const count = topKind === "needs-input" ? questions.length : countAttentionPlaces(byType);
  // Something new plays a brief cue (Jiayi, Nov 3), as in the side column: a new question rings the
  // bell; more answers pop the count. A thread becoming the user's move counts but stays quiet.
  const newestAt = (items: readonly { timestamp: number }[]) => Math.max(0, ...items.map((item) => item.timestamp));
  const questionCue = useAttentionCue(questions.length, newestAt(questions));
  const countCue = useAttentionCue(count, newestAt(byType.filter((item) => item.kind !== "your-move")));

  return (
    <>
      {hasAnything && (
        <AttentionListPill
          ref={triggerRef}
          count={count}
          topKind={topKind}
          questionCue={questionCue}
          countCue={topKind === "needs-input" ? 0 : countCue}
          compact={compact}
          open={open}
          onClick={() => setOpen((value) => !value)}
        />
      )}
      {open && (
        <AttentionListPanel
          items={queue}
          nextKey={next?.item.key ?? null}
          nextPosition={next ? attentionPlaceIndex(queue, next.item) + 1 : null}
          backlog={backlog}
          trackedCount={waitingTrackedCount}
          trigger={triggerRef.current}
          onClose={() => setOpen(false)}
          onNext={step}
          onOpen={(item) => {
            openItem(item);
            setOpen(false);
          }}
          order={attentionListOrder(attention)}
        />
      )}
    </>
  );
}

/**
 * The count button, tinted by the most urgent kind waiting. `count` is the open
 * questions when `topKind` is needs-input, else everything waiting. Without a
 * `topKind` nothing waits, and it is a quiet bell that opens the muted and
 * tracked sections. Separate so the Playground can show its states.
 */
export function AttentionListPill({
  ref,
  count,
  topKind,
  compact = false,
  open = false,
  onClick,
  questionCue = 0,
  countCue = 0,
}: {
  ref?: Ref<HTMLButtonElement>;
  count: number;
  topKind: AttentionKind | undefined;
  /** Rises once per new question: the bell rings (`useAttentionCue`). */
  questionCue?: number;
  /** Rises once per new answer counted: the count pops. */
  countCue?: number;
  compact?: boolean;
  open?: boolean;
  onClick?: () => void;
}) {
  const tone = topKind ? attentionTone(topKind) : QUIET_TONE;
  const countLabel = topKind === "needs-input" ? `${count} ${count === 1 ? "question" : "questions"} open` : `${count}`;
  const iconClass = compact ? "h-4 w-4" : "h-3.5 w-3.5";
  return (
    <button
      ref={ref}
      type="button"
      onClick={onClick}
      data-testid="attention-list-button"
      aria-label={
        topKind ? `Everything that needs attention (${countLabel})` : "Muted questions, tracked tasks and reminders"
      }
      aria-expanded={open}
      title={topKind ? "Everything that needs attention" : "Nothing needs attention"}
      className={`inline-flex shrink-0 items-center gap-1 rounded-full border font-semibold transition-colors hover:opacity-90 cursor-pointer ${tone.border} ${tone.bg} ${tone.text} ${
        compact ? "h-9 px-2.5 text-[12px]" : "h-7 px-2 text-[11px]"
      }`}
    >
      {topKind ? (
        <>
          <span
            key={`bell:${questionCue}`}
            className="cc-cue-bell inline-flex"
            data-cue={topKind === "needs-input" && questionCue > 0 ? "" : undefined}
          >
            <AttentionKindIcon kind={topKind} className={iconClass} />
          </span>
          <span key={`count:${countCue}`} className="cc-cue-pill tabular-nums" data-cue={countCue > 0 ? "" : undefined}>
            {count}
          </span>
        </>
      ) : (
        <BellIcon className={`${iconClass} shrink-0`} />
      )}
      <svg
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        className={`${compact ? "h-3.5 w-3.5" : "h-3 w-3"} transition-transform ${open ? "rotate-180" : ""}`}
        aria-hidden="true"
      >
        <path d="M4 6l4 4 4-4" />
      </svg>
    </button>
  );
}

/**
 * The list itself: the top bar's, across sessions, and the feed's Next chip's, for one session
 * (`session` set: no session numbers, each row names its topic, placed by the chip). `inline`
 * renders in place for the Playground.
 */
export function AttentionListPanel({
  items: liveItems,
  nextKey,
  nextPosition,
  trigger,
  onClose,
  onNext,
  onOpen,
  backlog,
  trackedCount = backlog?.tracked.length ?? 0,
  session,
  sessionsOverride,
  threadsOverride,
  inline = false,
  order: liveOrder,
}: {
  items: readonly NextAttentionItem[];
  nextKey: string | null;
  nextPosition: number | null;
  backlog?: AttentionBacklog;
  /** Tracked threads without a result; known before their list loads. */
  trackedCount?: number;
  trigger?: HTMLElement | null;
  onClose: () => void;
  onNext: () => void;
  onOpen: (item: NextAttentionItem) => void;
  /** One session's list: the topic each row names, and where the panel goes (beside its chip). */
  session?: {
    topicFor: (item: NextAttentionItem) => string | null | undefined;
    position: { className: string; style: CSSProperties };
  };
  /** Session numbers and names, and thread titles, for the Playground, which has no real sessions or quests. */
  sessionsOverride?: ReadonlyArray<{
    sessionId: string;
    sessionNum?: number | null;
    name?: string;
    leaderProfilePortrait?: LeaderProfilePortrait;
  }>;
  threadsOverride?: AttentionThreadTitles;
  inline?: boolean;
  /** The order switch and, in the assistant order, its lanes and Not now. Without it, today's sections. */
  order?: AttentionListOrder;
}) {
  // Rows keep their places while the list is open; labels that arrive meanwhile apply next time.
  const { items, order } = useHeldAttentionOrder(liveOrder, liveItems);
  const panelRef = useRef<HTMLDivElement>(null);
  const sdkSessions = useStore((s) => s.sdkSessions);
  const titledItems = useMemo(
    () => (backlog ? [...items, ...backlog.muted, ...backlog.reminders, ...backlog.yourMoveSnoozed] : items),
    [items, backlog],
  );
  const storeThreads = useAttentionThreadTitles(titledItems);
  const sessionInfo = useMemo(() => {
    const info = new Map<string, { tag?: string; label?: string; portrait?: LeaderProfilePortrait }>();
    for (const session of sessionsOverride ?? sdkSessions) {
      const { sessionId, sessionNum, name, leaderProfilePortrait } = session;
      const tag = sessionNum != null ? `#${sessionNum}` : undefined;
      info.set(sessionId, {
        tag,
        label: [tag, name].filter(Boolean).join(" ") || undefined,
        ...(leaderProfilePortrait ? { portrait: leaderProfilePortrait } : {}),
      });
    }
    return info;
  }, [sdkSessions, sessionsOverride]);

  const threads = threadsOverride ?? storeThreads;
  // In one session's list every row is that session: naming it would only repeat it.
  const rowProps: BacklogRowProps = session
    ? { sessionLabelFor: () => undefined, sessionTagFor: () => undefined, topicFor: session.topicFor, threads }
    : {
        sessionLabelFor: (item) => sessionInfo.get(item.sessionId)?.label,
        sessionTagFor: (item) => sessionInfo.get(item.sessionId)?.tag,
        portraitFor: (item) => sessionInfo.get(item.sessionId)?.portrait,
        threads,
      };

  // Your move rows open their thread at the result; the list closes like any other row's.
  const yourMoveRowProps: YourMoveRowProps = {
    onOpen: (item: YourMoveItem) => {
      openYourMove(item, sdkSessions);
      onClose();
    },
    threads,
    ...(session
      ? {}
      : {
          sessionTagFor: (item: YourMoveItem) => sessionInfo.get(item.sessionId)?.tag,
          portraitFor: (item: YourMoveItem) => sessionInfo.get(item.sessionId)?.portrait,
        }),
  };

  // A row's context menu lives in a portal; using it must not close the list.
  useOutsidePress([panelRef, trigger, "[data-context-menu]"], onClose, !inline);
  useEffect(() => {
    if (inline) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [inline, onClose]);

  useRecordAssistantOrder(order, items, session ? "attention-here" : "attention");

  // Counts are places, as on the pill; Next still steps through every message inside a place.
  const placeCount = countAttentionPlaces(items);
  const panel = (
    <div
      ref={panelRef}
      role="dialog"
      aria-label={session ? "What needs attention here" : "Everything that needs attention"}
      data-testid="attention-list-panel"
      data-scope={session ? "session" : "global"}
      style={inline ? undefined : session?.position.style}
      className={`flex flex-col overflow-hidden rounded-2xl border border-cc-border bg-cc-card/95 shadow-[0_25px_60px_rgba(0,0,0,0.5)] backdrop-blur-xl font-sans-ui ${
        inline
          ? "w-full max-h-[32rem]"
          : (session?.position.className ??
            "fixed right-3 top-14 z-50 w-[min(28rem,calc(100vw-1.5rem))] max-h-[min(70dvh,36rem)]")
      }`}
    >
      <div className="flex items-center justify-between gap-2 border-b border-cc-border/50 px-3 py-2.5">
        <h2 className="text-[13px] font-medium text-cc-fg">
          Needs attention
          {items.length > 0 && <span className="ml-1 text-[11px] font-normal text-cc-muted">({placeCount})</span>}
        </h2>
        <div className="flex items-center gap-1.5">
          {order && <NotNowNextButton order={order} />}
          {nextPosition !== null && (
            <button
              type="button"
              onClick={onNext}
              data-testid="attention-list-next"
              aria-label={`Go to the next item that needs attention, ${nextPosition} of ${placeCount}`}
              className="inline-flex items-center gap-1 rounded-full border border-cc-border px-2 py-0.5 text-[11px] font-medium text-cc-fg transition-colors hover:bg-cc-hover cursor-pointer"
            >
              Next
              <span className="tabular-nums text-cc-muted">
                {nextPosition}/{placeCount}
              </span>
              <NextChevron className="h-3 w-3" />
            </button>
          )}
          <button
            data-testid="attention-list-close"
            type="button"
            onClick={onClose}
            className="-mr-1 p-1 text-cc-muted transition-colors hover:text-cc-fg cursor-pointer"
            aria-label="Close"
          >
            <svg
              className="h-3.5 w-3.5"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            >
              <path d="M4 4l8 8M12 4l-8 8" />
            </svg>
          </button>
        </div>
      </div>
      <div className="flex-1 overflow-y-auto" data-ui-list={session ? "attention-here" : "attention"}>
        {items.length === 0 && <p className="px-3 py-3 text-[12px] text-cc-muted">Nothing needs attention.</p>}
        <AttentionItemSections
          groups={
            order?.mode === "assistant"
              ? assistantLaneGroups(items, order.assistant)
              : attentionSectionGroups(items, ATTENTION_SECTIONS)
          }
          assistFor={order?.mode === "assistant" ? (item) => assistFor(item, order) : undefined}
          onOpen={onOpen}
          nextKey={nextKey}
          sessionLabelFor={rowProps.sessionLabelFor}
          sessionTagFor={rowProps.sessionTagFor}
          topicFor={rowProps.topicFor}
          portraitFor={rowProps.portraitFor}
          threads={rowProps.threads}
        />
        {backlog && (
          <>
            <BacklogSection title="Muted questions" items={backlog.muted} onOpen={onOpen} rowProps={rowProps} />
            <BacklogSection
              title="Tracked, no result yet"
              items={backlog.tracked}
              count={trackedCount}
              onOpen={onOpen}
              rowProps={rowProps}
            />
            <BacklogSection
              title="Snoozed"
              items={backlog.reminders}
              count={backlog.reminders.length + backlog.yourMoveSnoozed.length}
              onOpen={onOpen}
              rowProps={rowProps}
              yourMove={backlog.yourMoveSnoozed}
              yourMoveRowProps={yourMoveRowProps}
            />
          </>
        )}
      </div>
    </div>
  );
  return inline ? panel : createPortal(panel, document.body);
}

const QUIET_TONE = { text: "text-cc-muted", border: "border-cc-border", bg: "bg-transparent" };

/** The assistant order's lanes, each with its items in queue order. */
function assistantLaneGroups(items: readonly NextAttentionItem[], assistant: AssistantAttention): AttentionGroup[] {
  return ATTENTION_LANES.map((lane) => ({
    id: lane,
    title: ATTENTION_LANE_TITLE[lane],
    ariaLabel: `${ATTENTION_LANE_TITLE[lane]}: waiting on you`,
    items: items.filter((item) => assistant.places.get(attentionPlaceKey(item))?.lane === lane),
  }));
}

function assistFor(item: NextAttentionItem, order: AttentionListOrder): AssistantRowInfo | undefined {
  const place = order.assistant.places.get(attentionPlaceKey(item));
  if (!place) return undefined;
  return { place, ...(place.ref ? { onNotNow: () => order.onNotNow(item) } : {}) };
}

/**
 * In the assistant order, beside Next: Not now for the item last opened, then the next step. Absent
 * until an item that can be put off (a leader's) was opened.
 */
function NotNowNextButton({ order }: { order: AttentionListOrder }) {
  const canPutOff =
    order.mode === "assistant" &&
    !!order.current &&
    !!order.onNotNowAndNext &&
    !!order.assistant.places.get(attentionPlaceKey(order.current))?.ref;
  if (!canPutOff) return null;
  return (
    <button
      type="button"
      onClick={order.onNotNowAndNext}
      aria-label="Not now: move the item you opened behind the rest of its group, then go to the next"
      data-testid="attention-not-now-next"
      className="inline-flex items-center gap-1 rounded-full border border-cc-border px-2 py-0.5 text-[11px] font-medium text-cc-fg transition-colors hover:bg-cc-hover cursor-pointer"
    >
      Not now
      <NextChevron className="h-3 w-3" />
    </button>
  );
}

interface BacklogRowProps {
  sessionLabelFor: (item: NextAttentionItem) => string | undefined;
  sessionTagFor: (item: NextAttentionItem) => string | undefined;
  topicFor?: (item: NextAttentionItem) => string | null | undefined;
  portraitFor?: (item: NextAttentionItem) => LeaderProfilePortrait | undefined;
  threads: AttentionThreadTitles;
}

/** A collapsed group below the queue. `count` can be known before `items` load. */
function BacklogSection({
  title,
  items,
  count = items.length,
  onOpen,
  rowProps,
  yourMove = [],
  yourMoveRowProps,
}: {
  title: string;
  items: readonly NextAttentionItem[];
  count?: number;
  onOpen: (item: NextAttentionItem) => void;
  rowProps: BacklogRowProps;
  /** Your move marks put off with Remind me later (the Snoozed group lists them after reminders). */
  yourMove?: readonly YourMoveItem[];
  yourMoveRowProps?: YourMoveRowProps;
}) {
  const [expanded, setExpanded] = useState(false);
  if (count === 0) return null;
  return (
    <section className="border-t border-cc-border/60" aria-label={title}>
      <button
        data-testid="attention-backlog-toggle"
        type="button"
        onClick={() => setExpanded((value) => !value)}
        aria-expanded={expanded}
        className="flex w-full items-center gap-1.5 bg-cc-hover/20 px-3 py-1.5 text-left cursor-pointer hover:bg-cc-hover/40"
      >
        <NextChevron className={`h-3 w-3 text-cc-muted transition-transform ${expanded ? "rotate-90" : ""}`} />
        <span className="flex-1 text-[11px] font-medium text-cc-muted">{title}</span>
        <span className="text-[10px] text-cc-muted/70">{count}</span>
      </button>
      {expanded &&
        (items.length + yourMove.length === 0 ? (
          <p className="px-3 py-2 text-[11px] text-cc-muted">Loading…</p>
        ) : (
          <div className="divide-y divide-cc-border/20">
            {items.map((item) => (
              <AttentionItemRow
                key={item.key}
                item={item}
                onOpen={onOpen}
                sessionLabel={rowProps.sessionLabelFor(item)}
                sessionTag={rowProps.sessionTagFor(item)}
                topic={rowProps.topicFor?.(item)}
                threads={rowProps.threads}
              />
            ))}
            {yourMoveRowProps &&
              yourMove.map((item) => <YourMoveRow key={item.key} item={item} {...yourMoveRowProps} />)}
          </div>
        ))}
    </section>
  );
}
