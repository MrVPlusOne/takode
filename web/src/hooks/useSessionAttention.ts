import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { THREAD_MONITORING_PROJECTION, type ThreadMonitoringEntry } from "../../shared/thread-monitoring.js";
import { useStore } from "../store.js";
import { getSyncedProjectionValue } from "../store-synced-projections.js";
import type { SessionNotification } from "../types.js";
import type { AttentionKind } from "../components/AttentionKind.js";
import {
  flowItemKeys,
  leaderAttentionRows,
  openAttentionRows,
  topAttentionKind,
  walkedItems,
  type AttentionRow,
} from "../utils/attention-threads.js";
import {
  attentionPlaceKey,
  buildSessionAttentionQueue,
  collectUnreadAttention,
  isQuietAttentionItem,
  type NextAttentionItem,
  type UnreadAttentionCandidate,
} from "../utils/next-attention.js";
import { MAIN_THREAD_KEY } from "../utils/thread-projection.js";
import { useAttentionNavigator, type AttentionNavigator } from "./useAttentionNavigator.js";
import { useNextAttention, usePendingNotifyMeEntries } from "./useNextAttention.js";

/** Fixed Notify Me and unread data for the Playground, which has no server; steps then do not navigate. */
export interface SessionAttentionPreview {
  notifyMe: ThreadMonitoringEntry[];
  unread: UnreadAttentionCandidate[];
}

/** What waits in one session, as its Next chip steps through it. */
export interface SessionAttention extends AttentionNavigator {
  /** What Next steps through, row by row: a leader's Your turn, then its To read. */
  rows: AttentionRow[];
  /** For a leader with nothing left: what waits in the others, and one press on to it. */
  elsewhere: { count: number; kind: AttentionKind; leadersOnly: boolean; openFirst: () => void } | null;
}

/**
 * What waits in one session, for the feed's Next chip. For a leader these are its rows of the Threads
 * list, in its order, so Next, its Your turn and To read tabs and the list always agree; when they are
 * done, Next offers the other leaders' (Jiayi's usual way: one leader, then the next). Another session
 * has no threads: its own prompts (`needsInput`, which the chip loads anyway) and results are the rows.
 */
export function useSessionAttention(
  sessionId: string,
  needsInput: readonly SessionNotification[],
  preview?: SessionAttentionPreview,
): SessionAttention {
  const { rows: allRows, open: openAnywhere } = useNextAttention();
  const source = useStore(
    useShallow((s) => ({
      session: s.sdkSessions.find((entry) => entry.sessionId === sessionId),
      sessionAttention: s.sessionAttention,
      sessionNotifications: s.sessionNotifications,
      syncedProjectionValues: s.syncedProjectionValues,
      syncedProjectionKeys: s.syncedProjectionKeys,
    })),
  );
  const isLeader = !preview && !!source.session?.isOrchestrator;
  const monitoring = getSyncedProjectionValue(source, THREAD_MONITORING_PROJECTION, sessionId);
  const liveNotifyMe = usePendingNotifyMeEntries(
    isLeader ? 0 : (monitoring?.pendingCount ?? 0),
    String(monitoring?.revision ?? ""),
  );
  const rows = useMemo(() => {
    if (isLeader) return openAttentionRows(leaderAttentionRows(allRows, sessionId));
    const { session } = source;
    return itemRows(
      buildSessionAttentionQueue({
        sessionId,
        sessionName: session?.name ?? "",
        sessionNum: session?.sessionNum ?? null,
        needsInput,
        notifyMe: preview?.notifyMe ?? liveNotifyMe,
        unread: preview?.unread ?? (session ? collectUnreadAttention({ ...source, sdkSessions: [session] }) : []),
      }),
    );
  }, [isLeader, allRows, sessionId, source, needsInput, preview, liveNotifyMe]);
  const walked = useMemo(() => walkedItems(rows), [rows]);
  const flow = useMemo(() => flowItemKeys(rows), [rows]);
  const elsewhere = useMemo(() => {
    if (!isLeader || rows.length > 0) return null;
    const others = openAttentionRows(allRows);
    const first = walkedItems(others)[0];
    const kind = topAttentionKind(others);
    if (!first || !kind) return null;
    const leadersOnly = others.every((row) => row.leader);
    return { count: others.length, kind, leadersOnly, openFirst: () => openAnywhere(first) };
  }, [isLeader, rows, allRows, openAnywhere]);
  return { ...useAttentionNavigator(`session:${sessionId}`, walked, { navigate: !preview, flow }), rows, elsewhere };
}

/** A session's queue as rows, one per place: it has no threads to group them by. */
function itemRows(queue: readonly NextAttentionItem[]): AttentionRow[] {
  const byPlace = new Map<string, AttentionRow>();
  for (const item of queue) {
    if (isQuietAttentionItem(item)) continue;
    const key = attentionPlaceKey(item);
    const row = byPlace.get(key);
    if (row) row.items.push(item);
    else {
      byPlace.set(key, {
        key,
        sessionId: item.sessionId,
        threadKey: item.threadKey ?? MAIN_THREAD_KEY,
        leader: false,
        items: [item],
        section: item.kind === "needs-input" ? "turn" : "read",
      });
    }
  }
  return [...byPlace.values()];
}
