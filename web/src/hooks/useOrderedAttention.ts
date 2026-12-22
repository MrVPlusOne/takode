import { useEffect, useMemo, useRef, useState } from "react";
import type { AttentionLane } from "../../shared/attention-order.js";
import { useShallow } from "zustand/react/shallow";
import { UI_LOG_ID_PATTERN } from "../../shared/ui-log.js";
import { putOffAttentionItem } from "../api/attention.js";
import { useStore } from "../store.js";
import { assistantAttentionOrder, attentionLeaders, type AssistantAttention } from "../utils/assistant-attention.js";
import { attentionPlaceKey, type NextAttentionItem } from "../utils/next-attention.js";
import { recordUiLogEvent } from "../utils/ui-log-sink.js";
import type { AttentionNavigator } from "./useAttentionNavigator.js";

/** Today's order (sections by kind) or the assistant order (lanes from the assistant's labels). */
export type AttentionOrderMode = "by-type" | "assistant";

const NO_ORDER: AssistantAttention = { queue: [], places: new Map() };

export interface OrderedAttention {
  mode: AttentionOrderMode;
  /** The queue the list shows and Next walks, in the order the setting picks. */
  queue: NextAttentionItem[];
  /** Today's order (by type): what counts, colours and the pill follow either way. */
  byType: NextAttentionItem[];
  /** The assistant order; empty while the setting is off. */
  assistant: AssistantAttention;
}

/**
 * Today's attention queue and its assistant order (`utils/assistant-attention.ts`), with the one the
 * assistant order setting picks. Places are judged when the queue or a leader's labels change.
 */
export function useOrderedAttention(byType: NextAttentionItem[]): OrderedAttention {
  const mode: AttentionOrderMode = useStore((s) => s.assistantOrderEnabled) ? "assistant" : "by-type";
  const source = useStore(
    useShallow((s) => ({
      sdkSessions: s.sdkSessions,
      syncedProjectionValues: s.syncedProjectionValues,
      syncedProjectionKeys: s.syncedProjectionKeys,
    })),
  );
  // A stated time coming close is the one thing the clock moves: judged again every minute and when
  // the window comes back, not only when the queue or a label changes.
  const tick = useMinuteTick(mode === "assistant");
  // Off, nothing is ordered: the lists show today's order and nothing else reads the assistant one.
  const assistant = useMemo(
    () => (mode === "assistant" ? assistantAttentionOrder(byType, attentionLeaders(source), Date.now()) : NO_ORDER),
    // `tick` only marks time passing.
    [mode, byType, source, tick],
  );
  return { mode, queue: mode === "assistant" ? assistant.queue : byType, byType, assistant };
}

/** A number that changes every minute and when the window takes focus, while `enabled`. */
function useMinuteTick(enabled: boolean): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const bump = () => setTick((value) => value + 1);
    const timer = setInterval(bump, 60_000);
    window.addEventListener("focus", bump);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", bump);
    };
  }, [enabled]);
  return tick;
}

/** What a list needs for its order and, in the assistant order, its lanes and Not now. */
export interface AttentionListOrder {
  mode: AttentionOrderMode;
  assistant: AssistantAttention;
  /** Today's order of the same items, which the UI log records beside the assistant order shown. */
  byType: readonly NextAttentionItem[];
  /** Not now on a place (its first item); the list leaves it out where nothing can be put off. */
  onNotNow: (item: NextAttentionItem) => void;
  /** The item last opened: what the bar's Not now puts off before stepping on. */
  current?: NextAttentionItem | null;
  /** Not now on the item last opened, then the next step. */
  onNotNowAndNext?: () => void;
}

/** The order and Not now for a list over `attention` (the global list or one session's). */
export function attentionListOrder(attention: OrderedAttention & AttentionNavigator): AttentionListOrder {
  const onNotNow = (item: NextAttentionItem) => {
    const ref = attention.assistant.places.get(attentionPlaceKey(item))?.ref;
    if (!ref) return;
    putOffAttentionItem(ref.sessionId, ref.ref).catch((error) => console.warn("[attention] Not now failed:", error));
  };
  return {
    mode: attention.mode,
    assistant: attention.assistant,
    byType: attention.byType,
    onNotNow,
    current: attention.current,
    onNotNowAndNext: () => {
      if (attention.current) onNotNow(attention.current);
      attention.goNext();
    },
  };
}

/**
 * The assistant order as a list shows it while it stays open: each place keeps the lane and position
 * it had when the list opened (or when it first appeared), so a label arriving meanwhile never moves
 * a row under the user's finger; the next opening shows the current order. Its label still shows.
 * Places that leave are dropped; new ones go after the place they follow in the current order.
 */
export function useHeldAttentionOrder(
  order: AttentionListOrder | undefined,
  items: readonly NextAttentionItem[],
): { order: AttentionListOrder | undefined; items: readonly NextAttentionItem[] } {
  const held = useRef<Map<string, { rank: number; lane: AttentionLane }> | null>(null);
  return useMemo(() => {
    if (order?.mode !== "assistant") {
      held.current = null;
      return { order, items };
    }
    const opening = !held.current;
    const seen = held.current ?? new Map<string, { rank: number; lane: AttentionLane }>();
    held.current = seen;
    const ranks = new Map<string, number>();
    let previous = -1;
    for (const key of new Set(items.map(attentionPlaceKey))) {
      let place = seen.get(key);
      if (!place) {
        // On opening, in order; later, just after the place it follows now, ahead of anything later.
        place = {
          rank: opening ? previous + 1 : previous + 1e-3,
          lane: order.assistant.places.get(key)?.lane ?? "read",
        };
        seen.set(key, place);
      }
      previous = place.rank;
      ranks.set(key, place.rank);
    }
    const places = new Map(order.assistant.places);
    for (const [key, place] of places) {
      const lane = seen.get(key)?.lane;
      if (lane) places.set(key, { ...place, lane });
    }
    const rank = (item: NextAttentionItem) => ranks.get(attentionPlaceKey(item)) ?? 0;
    const sorted = items
      .map((item, index) => ({ item, index }))
      .sort((a, b) => rank(a.item) - rank(b.item) || a.index - b.index)
      .map(({ item }) => item);
    return { order: { ...order, assistant: { ...order.assistant, places } }, items: sorted };
  }, [order, items]);
}

/**
 * While a list shows the assistant order, the UI log records it with each place's lane beside the
 * same places in today's order, whenever either changes, so what the user then opens can be compared
 * with where today's order would have put it. Places are named as the rows name them
 * (`attentionPlaceKey`); a no-op while the UI log is off.
 */
export function useRecordAssistantOrder(
  order: AttentionListOrder | undefined,
  shown: readonly NextAttentionItem[],
  list: string,
): void {
  const record = order?.mode === "assistant" ? orderRecord(order, shown) : null;
  const signature = record ? JSON.stringify(record) : "";
  const recordRef = useRef(record);
  recordRef.current = record;
  useEffect(() => {
    const current = recordRef.current;
    if (current) recordUiLogEvent({ k: "order", t: Date.now(), list, ...current });
  }, [signature, list]);
}

/** Most places one record names, as many as a list offer holds. */
const ORDER_RECORD_MAX = 200;

function orderRecord(order: AttentionListOrder, shown: readonly NextAttentionItem[]) {
  const places = (items: readonly NextAttentionItem[]) =>
    [...new Set(items.map(attentionPlaceKey))].filter((key) => UI_LOG_ID_PATTERN.test(key)).slice(0, ORDER_RECORD_MAX);
  return {
    shown: places(shown).map((item) => ({ item, lane: order.assistant.places.get(item)?.lane ?? "read" })),
    byType: places(order.byType),
  };
}
