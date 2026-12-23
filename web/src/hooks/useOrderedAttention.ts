import { useEffect, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { useStore } from "../store.js";
import { assistantAttentionOrder, attentionLeaders, type AssistantAttention } from "../utils/assistant-attention.js";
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
  return useMemo(
    () => ({ mode, queue: mode === "assistant" ? assistant.queue : byType, byType, assistant }),
    [mode, assistant, byType],
  );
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
