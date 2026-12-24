import { useCallback, useEffect, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import type { ThreadMonitoringEntry } from "../../shared/thread-monitoring.js";
import { fetchThreadMonitoring } from "../api/thread-monitoring.js";
import { useNotifyMeSummary } from "../components/NotifyMe.js";
import { useGlobalNeedsInputEntries } from "./useGlobalNeedsInputEntries.js";
import { useStore } from "../store.js";
import { buildNextAttentionQueue, collectUnreadAttention, type NextAttentionItem } from "../utils/next-attention.js";
import { useAttentionNavigator, type AttentionNavigator } from "./useAttentionNavigator.js";
import { useYourTurns } from "../utils/your-turn.js";
import {
  attentionRows,
  attentionThreadOwners,
  flowItemKeys,
  walkedItems,
  type AttentionRow,
  type AttentionThreadOwners,
} from "../utils/attention-threads.js";
import { resolveLeaderThreadTabsProjection } from "../utils/leader-thread-tabs-resolver.js";
import { useOrderedAttention, type OrderedAttention } from "./useOrderedAttention.js";

export { openAttentionItem, type NextAttentionLanding } from "./useAttentionNavigator.js";

/** What waits across sessions, as `useNextAttention` gives it. */
export interface AttentionAcrossSessions extends OrderedAttention {
  /** The Threads list's rows something waits in, each with its section (`attentionRows`). */
  rows: AttentionRow[];
}

/**
 * Everything across sessions that needs the user: the queue, its rows in the Threads list, and a Next
 * that walks the sections before Other. See `utils/next-attention.ts` for what is included and in which order.
 */
export function useNextAttention(): AttentionNavigator & AttentionAcrossSessions {
  const { entries: needsInput } = useGlobalNeedsInputEntries();
  const { pending, signature } = useNotifyMeSummary();
  const notifyMe = usePendingNotifyMeEntries(pending, signature);
  const unreadSource = useStore(
    useShallow((s) => ({
      sdkSessions: s.sdkSessions,
      sessionAttention: s.sessionAttention,
      sessionNotifications: s.sessionNotifications,
      syncedProjectionValues: s.syncedProjectionValues,
      syncedProjectionKeys: s.syncedProjectionKeys,
    })),
  );
  const unread = useMemo(() => collectUnreadAttention(unreadSource), [unreadSource]);
  const { shown: yourTurn } = useYourTurns();
  const build = useCallback(
    (inOther?: (item: NextAttentionItem) => boolean) =>
      buildNextAttentionQueue({ needsInput, notifyMe, unread, yourTurn, ...(inOther ? { inOther } : {}) }),
    [needsInput, notifyMe, unread, yourTurn],
  );
  const ordered = useOrderedAttention(build);
  const owners = useStoreThreadOwners();
  const rows = useMemo(() => attentionRows(ordered, owners), [ordered, owners]);
  const walked = useMemo(() => walkedItems(rows), [rows]);
  const flow = useMemo(() => flowItemKeys(rows), [rows]);
  return { ...ordered, rows, ...useAttentionNavigator("global", walked, { flow }) };
}

/** The leaders' quest threads, which say whose thread each item is in. */
function useStoreThreadOwners(): AttentionThreadOwners {
  const source = useStore(
    useShallow((s) => ({
      sdkSessions: s.sdkSessions,
      syncedProjectionValues: s.syncedProjectionValues,
      syncedProjectionKeys: s.syncedProjectionKeys,
    })),
  );
  return useMemo(
    () =>
      attentionThreadOwners(
        source.sdkSessions
          .filter((session) => session.isOrchestrator && !session.archived)
          .map((session) => ({
            leaderId: session.sessionId,
            tabs: resolveLeaderThreadTabsProjection(source, session.sessionId).value?.tabs ?? [],
          })),
      ),
    [source],
  );
}

/**
 * Pending Notify Me results, refetched whenever `signature` (the synchronized
 * monitoring revisions the caller watches) changes. Nothing loads while `pending` is 0.
 */
export function usePendingNotifyMeEntries(pending: number, signature: string): ThreadMonitoringEntry[] {
  const [entries, setEntries] = useState<ThreadMonitoringEntry[]>([]);

  useEffect(() => {
    if (pending === 0) {
      setEntries([]);
      return;
    }
    const controller = new AbortController();
    fetchThreadMonitoring("pending", 0, controller.signal)
      .then((page) => {
        if (!controller.signal.aborted) setEntries(page.entries);
      })
      .catch((error) => {
        if (!controller.signal.aborted) console.warn("[next-attention] Notify Me results failed to load:", error);
      });
    return () => controller.abort();
  }, [pending, signature]);

  return entries;
}
