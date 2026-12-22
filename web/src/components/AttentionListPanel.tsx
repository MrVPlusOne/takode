import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useOutsidePress } from "../hooks/useOutsidePress.js";
import { createPortal } from "./conversation-portal.js";
import { useHeldAttentionOrder, useRecordAssistantOrder } from "../hooks/useOrderedAttention.js";
import { useStore } from "../store.js";
import { useAttentionThreadTitles, type AttentionThreadTitles } from "../hooks/useAttentionThreadTitles.js";
import {
  ATTENTION_SECTIONS,
  attentionPlaceKey,
  countAttentionPlaces,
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
import { ORDER_SECTION_OF, ORDER_SECTION_TITLE, ORDER_SECTIONS } from "../../shared/attention-order.js";
import type { AssistantAttention } from "../utils/assistant-attention.js";
import type { AttentionListOrder } from "../hooks/useOrderedAttention.js";
import { NextChevron } from "./AttentionKind.js";
import { openYourMove, type YourMoveItem } from "../utils/your-move.js";
import { YourMoveRow, type YourMoveRowProps } from "./YourMoveRows.js";

/**
 * The feed's Next chip's list, for one session: no session numbers, each row names its topic, placed
 * by the chip. (Across sessions, the attention list is the Threads list, `ThreadsList`.) `inline`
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
  /** The topic each row names, and where the panel goes (beside its chip). */
  session: {
    topicFor: (item: NextAttentionItem) => string | null | undefined;
    position: { className: string; style: CSSProperties };
  };
  /** Thread titles, for the Playground, which has no real quests. */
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
  const threads = threadsOverride ?? storeThreads;
  // Every row is the session: naming it would only repeat it.
  const rowProps: BacklogRowProps = {
    sessionLabelFor: () => undefined,
    sessionTagFor: () => undefined,
    topicFor: session.topicFor,
    threads,
  };

  // Your move rows open their thread at the result; the list closes like any other row's.
  const yourMoveRowProps: YourMoveRowProps = {
    onOpen: (item: YourMoveItem) => {
      openYourMove(item, sdkSessions);
      onClose();
    },
    threads,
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

  useRecordAssistantOrder(order, items, "attention-here");

  // Counts are places, as on the pill; Next still steps through every message inside a place.
  const placeCount = countAttentionPlaces(items);
  const panel = (
    <div
      ref={panelRef}
      role="dialog"
      aria-label="What needs attention here"
      data-testid="attention-list-panel"
      data-scope="session"
      style={inline ? undefined : session.position.style}
      className={`flex flex-col overflow-hidden rounded-2xl border border-cc-border bg-cc-card/95 shadow-[0_25px_60px_rgba(0,0,0,0.5)] backdrop-blur-xl font-sans-ui ${
        inline ? "w-full max-h-[32rem]" : session.position.className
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
      <div className="flex-1 overflow-y-auto" data-ui-list="attention-here">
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

/** The assistant order's sections, each with its items in queue order. */
function assistantLaneGroups(items: readonly NextAttentionItem[], assistant: AssistantAttention): AttentionGroup[] {
  const sectionOf = (item: NextAttentionItem) => {
    const lane = assistant.places.get(attentionPlaceKey(item))?.lane;
    return lane ? ORDER_SECTION_OF[lane] : undefined;
  };
  return ORDER_SECTIONS.map((section) => ({
    id: section,
    title: ORDER_SECTION_TITLE[section],
    ariaLabel: `${ORDER_SECTION_TITLE[section]}: waiting on you`,
    items: items.filter((item) => sectionOf(item) === section),
  }));
}

function assistFor(item: NextAttentionItem, order: AttentionListOrder): AssistantRowInfo | undefined {
  const place = order.assistant.places.get(attentionPlaceKey(item));
  if (!place) return undefined;
  return { place };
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
      aria-label="Not now: move the item you opened to Later, then go to the next"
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
