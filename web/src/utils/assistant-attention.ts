import {
  attentionPlaceFacts,
  orderAttentionPlaces,
  type AttentionLane,
  type AttentionPlaceKind,
} from "../../shared/attention-order.js";
import type { AttentionLabel, AttentionTriage } from "../../shared/attention-triage.js";
import { normalizeThreadKey } from "../../shared/leader-projection.js";
import type { SdkSessionInfo } from "../types.js";
import {
  attentionPlaceKey,
  isUrgentAttentionItem,
  placedAttentionItem,
  type NextAttentionItem,
} from "./next-attention.js";
import {
  resolveLeaderThreadTabsProjection,
  type LeaderThreadTabsProjectionSource,
} from "./leader-thread-tabs-resolver.js";

/**
 * The attention queue in the assistant order (`shared/attention-order.ts`): the same items as
 * today's order (`buildNextAttentionQueue`), each place moved to its lane by the leaders' Scribe
 * labels, a thread's items kept together in reading order. Counts, colours and alerts don't change:
 * they come from today's queue.
 */
export interface AssistantAttention {
  /** The items in the assistant order, placed so the navigators walk it. */
  queue: NextAttentionItem[];
  /** Per place (`attentionPlaceKey`): its lane, current label and Not now state. */
  places: ReadonlyMap<string, AssistantPlace>;
}

export interface AssistantPlace {
  lane: AttentionLane;
  label?: AttentionLabel;
  /** When it began waiting on the user. */
  since: number;
  notNowCount?: number;
  /** A quest or session waits on it. */
  paused?: boolean;
  /** The leader and ref a Not now goes to; absent where Not now can't apply (outside leaders). */
  ref?: { sessionId: string; ref: string };
}

/** The leaders whose items take labels and Not now, and their triage entries by ref (`n-N` or a thread key). */
export interface AttentionLeaders {
  has: (sessionId: string) => boolean;
  triage: (sessionId: string, ref: string) => AttentionTriage | undefined;
}

/** The leaders this browser knows, with the triage entries their tab projections carry. */
export function attentionLeaders(
  state: LeaderThreadTabsProjectionSource & { sdkSessions: readonly SdkSessionInfo[] },
): AttentionLeaders {
  const leaders = new Set(state.sdkSessions.filter((session) => session.isOrchestrator).map((s) => s.sessionId));
  return {
    has: (sessionId) => leaders.has(sessionId),
    triage: (sessionId, ref) => resolveLeaderThreadTabsProjection(state, sessionId).value?.triage?.[ref],
  };
}

/** Today's queue in the assistant order. */
export function assistantAttentionOrder(
  queue: readonly NextAttentionItem[],
  leaders: AttentionLeaders,
  now: number,
): AssistantAttention {
  const groups = new Map<string, NextAttentionItem[]>();
  for (const item of queue) {
    const key = attentionPlaceKey(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  const placeInfo = new Map<
    string,
    {
      since: number;
      arrivedAt: number;
      resultAt?: number;
      kind: AttentionPlaceKind;
      ref?: AssistantPlace["ref"];
      triage?: AttentionTriage;
    }
  >();
  for (const [key, items] of groups) {
    const first = items[0]!;
    const times = items.map(itemTime);
    // A finished quest's notice doesn't make the answer before it new again (`attentionPlaceFacts`).
    const results = items
      .filter((item) => !("notification" in item) || item.notification?.unreadReason !== "quest-complete")
      .map(itemTime);
    const ref = leaders.has(first.sessionId) ? triageRef(first) : undefined;
    const triage = ref ? leaders.triage(first.sessionId, ref) : undefined;
    placeInfo.set(key, {
      since: Math.min(...times, ...(first.yourMove ? [first.yourMove.setAt] : [])),
      arrivedAt: Math.max(...times),
      ...(results.length && results.length < times.length ? { resultAt: Math.max(...results) } : {}),
      kind: placeKind(first),
      ...(ref ? { ref: { sessionId: first.sessionId, ref } } : {}),
      ...(triage ? { triage } : {}),
    });
  }
  const facts = new Map(
    [...placeInfo].map(([key, info]) => [key, attentionPlaceFacts({ key, ...info, noScribe: !info.ref })]),
  );
  const ordered = orderAttentionPlaces([...facts.values()], now);
  const places = new Map<string, AssistantPlace>();
  const items: NextAttentionItem[] = [];
  for (const entry of ordered) {
    const info = placeInfo.get(entry.key)!;
    places.set(entry.key, {
      lane: entry.lane,
      since: info.since,
      ...(entry.label ? { label: entry.label } : {}),
      ...(info.triage?.notNowCount ? { notNowCount: info.triage.notNowCount } : {}),
      ...(facts.get(entry.key)?.paused ? { paused: true } : {}),
      ...(info.ref ? { ref: info.ref } : {}),
    });
    groups.get(entry.key)!.forEach((item, index) => items.push(placedAttentionItem(item, [...entry.place, index])));
  }
  return { queue: items, places };
}

/** A leader item's ref for labels and Not now: a question's notification ID, else its thread. */
export function triageRef(item: NextAttentionItem): string | undefined {
  if (item.kind === "needs-input") return item.entry.notification.id;
  return item.threadKey ? normalizeThreadKey(item.threadKey) : undefined;
}

function placeKind(item: NextAttentionItem): AttentionPlaceKind {
  if (item.kind === "needs-input") return "question";
  if (item.kind === "your-move") return "your-move";
  if (item.kind === "notify-me") return item.entry.pending?.reminder ? "reminder" : "watched";
  return isUrgentAttentionItem(item) ? "urgent" : "unread";
}

function itemTime(item: NextAttentionItem): number {
  if (item.kind === "your-move") return item.mark.setAt;
  return item.timestamp;
}
