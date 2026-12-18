import { useEffect, useMemo, useRef } from "react";
import { useShallow } from "zustand/react/shallow";
import { UI_LOG_ID_PATTERN } from "../../shared/ui-log.js";
import { putOffAttentionItem } from "../api/attention.js";
import { useStore } from "../store.js";
import { assistantAttentionOrder, attentionLeaders, type AssistantAttention } from "../utils/assistant-attention.js";
import { attentionPlaceKey, type NextAttentionItem } from "../utils/next-attention.js";
import { recordUiLogEvent } from "../utils/ui-log-sink.js";
import type { AttentionNavigator } from "./useAttentionNavigator.js";

/** Today's order (sections by kind) or the assistant order (lanes from the Scribes' labels). */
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
  // Off, nothing is ordered: the lists show today's order and nothing else reads the assistant one.
  const assistant = useMemo(
    () => (mode === "assistant" ? assistantAttentionOrder(byType, attentionLeaders(source), Date.now()) : NO_ORDER),
    [mode, byType, source],
  );
  return { mode, queue: mode === "assistant" ? assistant.queue : byType, byType, assistant };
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
    shown: places(shown).map((item) => ({ item, lane: order.assistant.places.get(item)?.lane ?? "unsorted" })),
    byType: places(order.byType),
  };
}
