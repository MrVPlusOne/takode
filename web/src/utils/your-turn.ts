import { useEffect, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { dismissYourTurn, resolveYourTurnTarget, snoozeYourTurn } from "../api/your-turn.js";
import type { ContextMenuItem } from "../components/ContextMenu.js";
import { itemRemindPresets } from "../components/RemindLaterChoices.js";
import { useStore } from "../store.js";
import type { SdkSessionInfo } from "../types.js";
import { threadStatusMessageIdHash } from "../../shared/thread-status-marker.js";
import { isYourTurnShown, type YourTurnMark } from "../../shared/your-turn.js";
import { normalizeThreadKey } from "../../shared/leader-projection.js";
import { isAllThreadsKey } from "./thread-projection.js";
import { selectThreadStatus } from "./thread-status-store.js";
import { plainYourTurnFace, yourTurnFace, type YourTurnFace } from "./attention-state.js";
import { threadForMessagesOf } from "./leader-threads.js";
import {
  resolveLeaderThreadTabsProjection,
  type LeaderThreadTabsProjectionSource,
} from "./leader-thread-tabs-resolver.js";
import { navigateToSessionMessageId, navigateToSessionThread, routeSessionRefForId } from "./routing.js";

/**
 * A leader thread whose next step is the user's ("Your turn", set by the assistant; see
 * `shared/your-turn.ts`), as the attention lists, thread strips and Home show it.
 */
export interface YourTurnItem extends YourTurnMark {
  key: string;
  sessionId: string;
  threadKey: string;
}

/** Every leader's Your turn marks from their tab projections: shown now (oldest first) and snoozed (soonest back first). */
export function collectYourTurns(
  state: LeaderThreadTabsProjectionSource & { sdkSessions: readonly SdkSessionInfo[] },
  now: number,
): { shown: YourTurnItem[]; snoozed: YourTurnItem[] } {
  const shown: YourTurnItem[] = [];
  const snoozed: YourTurnItem[] = [];
  for (const session of state.sdkSessions) {
    if (session.archived || !session.isOrchestrator) continue;
    const projection = resolveLeaderThreadTabsProjection(state, session.sessionId).value;
    for (const [threadKey, mark] of Object.entries(projection?.yourTurn ?? {})) {
      // Put off together with the thread's Remind me later: its reminder (in Snoozed, then due)
      // carries the mark, so it is one entry with one time (`collectThreadReminders`).
      if (projection?.threadReminders?.[threadKey]) continue;
      const item = {
        ...mark,
        key: `your-turn:${session.sessionId}:${threadKey}`,
        sessionId: session.sessionId,
        threadKey,
      };
      (isYourTurnShown(mark, now) ? shown : snoozed).push(item);
    }
  }
  shown.sort((a, b) => a.setAt - b.setAt);
  snoozed.sort((a, b) => (a.snoozedUntil ?? 0) - (b.snoozedUntil ?? 0));
  return { shown, snoozed };
}

/**
 * Every leader's Your turn marks, shown and snoozed, redrawn when a snooze runs out (the server keeps
 * the time; a snoozed mark comes back by itself, without an alert).
 */
export function useYourTurns(): { shown: YourTurnItem[]; snoozed: YourTurnItem[] } {
  const source = useStore(
    useShallow((s) => ({
      sdkSessions: s.sdkSessions,
      syncedProjectionValues: s.syncedProjectionValues,
      syncedProjectionKeys: s.syncedProjectionKeys,
    })),
  );
  const [now, setNow] = useState(() => Date.now());
  const moves = useMemo(() => collectYourTurns(source, now), [source, now]);
  const nextWake = moves.snoozed[0]?.snoozedUntil;
  useEffect(() => {
    if (nextWake === undefined) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, nextWake - Date.now()) + 500);
    return () => window.clearTimeout(timer);
  }, [nextWake]);
  return moves;
}

/** One thread's open mark, shown or snoozed; null when it has none. */
export function useThreadYourTurn(sessionId: string | null | undefined, threadKey: string | null | undefined) {
  return useStore((s) => {
    if (!sessionId || !threadKey) return null;
    const marks = resolveLeaderThreadTabsProjection(s, sessionId).value?.yourTurn;
    return marks?.[normalizeThreadKey(threadKey)] ?? null;
  });
}

/** How a mark reads where it shows alone (its thread's message box, a thread list's row): as its row in the list does. */
export function useYourTurnFace(leaderId: string, threadKey: string, mark: YourTurnMark): YourTurnFace {
  const ordered = useStore((s) => s.assistantOrderEnabled);
  const triage = useStore((s) =>
    ordered ? resolveLeaderThreadTabsProjection(s, leaderId).value?.triage?.[normalizeThreadKey(threadKey)] : undefined,
  );
  return ordered ? yourTurnFace(mark, triage) : plainYourTurnFace(mark);
}

/**
 * Whether a thread asks for its mark's step now, by the list's own rule: not while the step waits for
 * work running there. A step the assistant says stands now, or that a person outside waits for, shows
 * although the leader marked the thread Waiting; hidden, the list sent the user to a thread that said
 * nothing about it (Dec 22). Without the assistant order, a Waiting thread's step always waits.
 */
function useYourTurnStands(sessionId: string, threadKey: string, mark: YourTurnMark | null): boolean {
  const key = normalizeThreadKey(threadKey);
  return useStore((state) => {
    if (!mark) return false;
    if (!state.assistantOrderEnabled) return selectThreadStatus(state, sessionId, key)?.kind !== "waiting";
    const triage = resolveLeaderThreadTabsProjection(state, sessionId).value?.triage?.[key];
    return !yourTurnFace(mark, triage).waitsForWork;
  });
}

/**
 * The mark a thread's own view shows (`useYourTurnStands`). All Threads mixes every thread and shows none.
 */
export function useShownYourTurn(
  sessionId: string,
  threadKey: string,
): { sessionId: string; threadKey: string; mark: YourTurnMark } | null {
  const key = normalizeThreadKey(threadKey);
  const mark = useThreadYourTurn(sessionId, key);
  const stands = useYourTurnStands(sessionId, key, mark);
  return useMemo(
    () => (mark && stands && !isAllThreadsKey(key) ? { sessionId, threadKey: key, mark } : null),
    [mark, stands, key, sessionId],
  );
}

/** The mark a result asks for, shown where the result starts; null when it asks for none now. */
export function useYourTurnOfResult(
  sessionId: string | undefined,
  messageId: string | undefined,
): { threadKey: string; mark: YourTurnMark } | null {
  const marks = useStore((s) =>
    sessionId ? resolveLeaderThreadTabsProjection(s, sessionId).value?.yourTurn : undefined,
  );
  const found = useMemo(() => {
    if (!marks || !messageId) return null;
    const entry = Object.entries(marks).find(
      ([, mark]) =>
        mark.messageId === messageId ||
        (!!mark.messageIdHash && mark.messageIdHash === threadStatusMessageIdHash(messageId)),
    );
    return entry ? { threadKey: entry[0], mark: entry[1] } : null;
  }, [marks, messageId]);
  const stands = useYourTurnStands(sessionId ?? "", found?.threadKey ?? "main", found?.mark ?? null);
  return found && stands && isYourTurnShown(found.mark, Date.now()) ? found : null;
}

/**
 * Opens the thread at the result the mark is about, else at its latest messages. A mark whose result
 * ID was too long for the projection carries its fingerprint: the thread opens at once, then jumps to
 * the result when the server names it, if the user is still there.
 */
export function openYourTurn(
  item: Pick<YourTurnItem, "sessionId" | "threadKey" | "messageId" | "messageIdHash">,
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
  return resolveYourTurnTarget(sessionId, threadKey, messageIdHash)
    .then((target) => {
      if (target && window.location.hash === opened) {
        navigateToSessionMessageId(sessionId, target, { ...options, replace: true });
      }
    })
    .catch(logFailure("Open result"));
}

/** Dismiss and Remind me later, for a row's menu and the thread strip's chip. */
export function yourTurnMenuItems(sessionId: string, threadKey: string): ContextMenuItem[] {
  return [
    { label: "Dismiss", onClick: () => void dismissYourTurn(sessionId, threadKey).catch(logFailure("Dismiss")) },
    {
      label: "Remind me later",
      onClick: () => {},
      children: itemRemindPresets().map((preset) => ({
        label: preset.label,
        onClick: () =>
          void snoozeYourTurn(sessionId, threadKey, preset.durationMs).catch(logFailure("Remind me later")),
      })),
    },
  ];
}

function logFailure(action: string) {
  return (error: unknown) => console.warn(`[your-turn] ${action} failed:`, error);
}
