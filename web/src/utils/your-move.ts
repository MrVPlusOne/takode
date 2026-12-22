import { useEffect, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { dismissYourMove, resolveYourMoveTarget, snoozeYourMove } from "../api/your-move.js";
import type { ContextMenuItem } from "../components/ContextMenu.js";
import { itemRemindPresets } from "../components/RemindLaterChoices.js";
import { useStore } from "../store.js";
import type { SdkSessionInfo } from "../types.js";
import { isYourMoveShown, type YourMoveMark } from "../../shared/your-move.js";
import { normalizeThreadKey } from "../../shared/leader-projection.js";
import { plainYourMoveFace, yourMoveFace, type YourMoveFace } from "./attention-state.js";
import { threadForMessagesOf } from "./leader-threads.js";
import {
  resolveLeaderThreadTabsProjection,
  type LeaderThreadTabsProjectionSource,
} from "./leader-thread-tabs-resolver.js";
import { navigateToSessionMessageId, navigateToSessionThread, routeSessionRefForId } from "./routing.js";

/**
 * A leader thread whose next step is the user's ("Your move", set by the assistant; see
 * `shared/your-move.ts`), as the attention lists, thread strips and Home show it.
 */
export interface YourMoveItem extends YourMoveMark {
  key: string;
  sessionId: string;
  threadKey: string;
}

/** Every leader's Your move marks from their tab projections: shown now (oldest first) and snoozed (soonest back first). */
export function collectYourMoves(
  state: LeaderThreadTabsProjectionSource & { sdkSessions: readonly SdkSessionInfo[] },
  now: number,
): { shown: YourMoveItem[]; snoozed: YourMoveItem[] } {
  const shown: YourMoveItem[] = [];
  const snoozed: YourMoveItem[] = [];
  for (const session of state.sdkSessions) {
    if (session.archived || !session.isOrchestrator) continue;
    const projection = resolveLeaderThreadTabsProjection(state, session.sessionId).value;
    for (const [threadKey, mark] of Object.entries(projection?.yourMove ?? {})) {
      // Put off together with the thread's Remind me later: its reminder (in Snoozed, then due)
      // carries the mark, so it is one entry with one time (`collectThreadReminders`).
      if (projection?.threadReminders?.[threadKey]) continue;
      const item = {
        ...mark,
        key: `your-move:${session.sessionId}:${threadKey}`,
        sessionId: session.sessionId,
        threadKey,
      };
      (isYourMoveShown(mark, now) ? shown : snoozed).push(item);
    }
  }
  shown.sort((a, b) => a.setAt - b.setAt);
  snoozed.sort((a, b) => (a.snoozedUntil ?? 0) - (b.snoozedUntil ?? 0));
  return { shown, snoozed };
}

/**
 * Every leader's Your move marks, shown and snoozed, redrawn when a snooze runs out (the server keeps
 * the time; a snoozed mark comes back by itself, without an alert).
 */
export function useYourMoves(): { shown: YourMoveItem[]; snoozed: YourMoveItem[] } {
  const source = useStore(
    useShallow((s) => ({
      sdkSessions: s.sdkSessions,
      syncedProjectionValues: s.syncedProjectionValues,
      syncedProjectionKeys: s.syncedProjectionKeys,
    })),
  );
  const [now, setNow] = useState(() => Date.now());
  const moves = useMemo(() => collectYourMoves(source, now), [source, now]);
  const nextWake = moves.snoozed[0]?.snoozedUntil;
  useEffect(() => {
    if (nextWake === undefined) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, nextWake - Date.now()) + 500);
    return () => window.clearTimeout(timer);
  }, [nextWake]);
  return moves;
}

/** One thread's open mark, shown or snoozed; null when it has none. */
export function useThreadYourMove(sessionId: string | null | undefined, threadKey: string | null | undefined) {
  return useStore((s) => {
    if (!sessionId || !threadKey) return null;
    const marks = resolveLeaderThreadTabsProjection(s, sessionId).value?.yourMove;
    return marks?.[normalizeThreadKey(threadKey)] ?? null;
  });
}

/** How a mark reads where it shows alone (its thread's chip, a thread list's row): as its row in the list does. */
export function useYourMoveFace(leaderId: string, threadKey: string, mark: YourMoveMark): YourMoveFace {
  const ordered = useStore((s) => s.assistantOrderEnabled);
  const triage = useStore((s) =>
    ordered ? resolveLeaderThreadTabsProjection(s, leaderId).value?.triage?.[normalizeThreadKey(threadKey)] : undefined,
  );
  return ordered ? yourMoveFace(mark, triage) : plainYourMoveFace(mark);
}

/**
 * Opens the thread at the result the mark is about, else at its latest messages. A mark whose result
 * ID was too long for the projection carries its fingerprint: the thread opens at once, then jumps to
 * the result when the server names it, if the user is still there.
 */
export function openYourMove(
  item: Pick<YourMoveItem, "sessionId" | "threadKey" | "messageId" | "messageIdHash">,
  sdkSessions: SdkSessionInfo[],
): Promise<void> | undefined {
  const { sessionId, threadKey, messageId, messageIdHash } = item;
  const routeSessionId = routeSessionRefForId(sessionId, sdkSessions);
  const options = { routeSessionId, threadKey, preserveMainThreadRoute: true };
  if (messageId) {
    navigateToSessionMessageId(sessionId, messageId, options);
    return;
  }
  navigateToSessionThread(sessionId, threadForMessagesOf(sessionId, threadKey), false, routeSessionId, {
    preserveMainThreadRoute: true,
  });
  if (!messageIdHash) return;
  const opened = window.location.hash;
  return resolveYourMoveTarget(sessionId, threadKey, messageIdHash)
    .then((target) => {
      if (target && window.location.hash === opened) {
        navigateToSessionMessageId(sessionId, target, { ...options, replace: true });
      }
    })
    .catch(logFailure("Open result"));
}

/** Dismiss and Remind me later, for a row's menu and the thread strip's chip. */
export function yourMoveMenuItems(sessionId: string, threadKey: string): ContextMenuItem[] {
  return [
    { label: "Dismiss", onClick: () => void dismissYourMove(sessionId, threadKey).catch(logFailure("Dismiss")) },
    {
      label: "Remind me later",
      onClick: () => {},
      children: itemRemindPresets().map((preset) => ({
        label: preset.label,
        onClick: () =>
          void snoozeYourMove(sessionId, threadKey, preset.durationMs).catch(logFailure("Remind me later")),
      })),
    },
  ];
}

function logFailure(action: string) {
  return (error: unknown) => console.warn(`[your-move] ${action} failed:`, error);
}
