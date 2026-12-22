import { useEffect } from "react";
import { create } from "zustand";
import { threadApi } from "../api/threads.js";
import { normalizeThreadKey } from "./thread-projection.js";

/**
 * The retired Library topics old addresses name (`topic:<handle>` in a link, search result or
 * history entry): their name and whether messages were written in them. Such an address opens the
 * topic's own messages read-only, or Home when it has none, and is never kept as the open thread.
 * Learned per leader and key from the server; null for a key that is no retired topic.
 */
export interface RetiredTopic {
  name: string;
  messages: boolean;
}

const useRetiredTopicsStore = create<{ byKey: Record<string, RetiredTopic | null> }>(() => ({ byKey: {} }));
const asked = new Set<string>();

function cacheKey(leaderId: string, threadKey: string): string {
  return `${leaderId} ${normalizeThreadKey(threadKey)}`;
}

/** Whether a leader's thread key is known to name a retired topic (false while unknown). */
export function isRetiredTopicKey(leaderId: string, threadKey: string): boolean {
  return !!useRetiredTopicsStore.getState().byKey[cacheKey(leaderId, threadKey)];
}

/**
 * The retired topic a leader's thread key names: undefined until known, null for a thread or any
 * other key. Asks the server once per key while `enabled`.
 */
export function useRetiredTopic(
  leaderId: string,
  threadKey: string,
  enabled: boolean,
): RetiredTopic | null | undefined {
  const key = cacheKey(leaderId, threadKey);
  const known = useRetiredTopicsStore((state) => state.byKey[key]);
  useEffect(() => {
    if (!enabled || asked.has(key)) return;
    asked.add(key);
    const remember = (topic: RetiredTopic | null) =>
      useRetiredTopicsStore.setState((state) => ({ byKey: { ...state.byKey, [key]: topic } }));
    threadApi
      .retiredTopic(leaderId, threadKey)
      .then((topic) => remember({ name: topic.name, messages: topic.messages }))
      .catch(() => remember(null));
  }, [enabled, key, leaderId, threadKey]);
  return enabled ? known : null;
}

/** For tests: forget everything. */
export function resetRetiredTopicsForTest(): void {
  useRetiredTopicsStore.setState({ byKey: {} });
  asked.clear();
}
