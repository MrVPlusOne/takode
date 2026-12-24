import { useEffect, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { useStore } from "../store.js";
import {
  assistantAttentionOrder,
  attentionLeaders,
  waitsInOther,
  type AssistantAttention,
} from "../utils/assistant-attention.js";
import type { NextAttentionItem } from "../utils/next-attention.js";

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
 * assistant order setting picks. Places are judged when the queue or a leader's labels change. The queue
 * (`build`, stable while what it holds is) depends on the order in one thing: a question the order has in
 * Other doesn't stand for its thread's unread results.
 */
export function useOrderedAttention(
  build: (inOther?: (item: NextAttentionItem) => boolean) => NextAttentionItem[],
): OrderedAttention {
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
  const byTypeOnly = useMemo(() => (mode === "assistant" ? null : build()), [mode, build]);
  const ordered = useMemo(() => {
    if (mode !== "assistant") return null;
    const leaders = attentionLeaders(source);
    const now = Date.now();
    const byType = build((item) => waitsInOther(item, leaders, now));
    return { byType, assistant: assistantAttentionOrder(byType, leaders, now) };
    // `tick` only marks time passing.
  }, [mode, build, source, tick]);
  return useMemo(() => {
    const byType = ordered?.byType ?? byTypeOnly ?? [];
    const assistant = ordered?.assistant ?? NO_ORDER;
    return { mode, queue: ordered ? assistant.queue : byType, byType, assistant };
  }, [mode, ordered, byTypeOnly]);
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
