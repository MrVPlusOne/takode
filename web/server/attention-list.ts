/**
 * The Needs attention list in the assistant order, built on the server for `takode attention list`
 * (the assistant, the daily briefing and any agent asked "what is waiting on me?"). It mirrors what
 * the browsers' list holds (`web/src/utils/next-attention.ts`): open questions of sessions no leader
 * herds, and each leader's urgent answers, unread threads, watched results and Your turn threads,
 * one place per thread, ordered by `orderAttentionPlaces`. A browser's own step through the list and
 * its order mode are not known here.
 */
import {
  attentionPlaceFacts,
  isInOther,
  orderAttentionPlaces,
  type AttentionListEntry,
  type AttentionPlaceKind,
} from "../shared/attention-order.js";
import type { AttentionTriage } from "../shared/attention-triage.js";
import { threadAddress } from "../shared/topic-thread-key.js";
import { isYourTurnShown } from "../shared/your-turn.js";
import { projectedAttentionTriage } from "./bridge/attention-triage.js";
import { getUserVisibleSessionNotifications } from "./bridge/session-notification-controller.js";
import { openYourTurnMarks, yourTurnKey } from "./bridge/your-turn.js";
import type { SessionNotification } from "./session-types.js";

export interface AttentionListSession {
  sessionId: string;
  sessionNum: number | null;
  name: string;
  isLeader: boolean;
  herded: boolean;
  session: any;
  /** The thread's title (quest title or thread name), when known. */
  titleOf: (threadKey: string) => string;
}

interface Place {
  entry: Omit<AttentionListEntry, "lane" | "label">;
  key: string;
  arrivedAt: number;
  /** Its newest result other than a finished quest's notice (`attentionPlaceFacts`). */
  resultAt?: number;
  triage?: AttentionTriage;
}

/** Every place across `sessions`, in the assistant order. */
export function buildAttentionList(sessions: readonly AttentionListSession[], now = Date.now()): AttentionListEntry[] {
  const places = sessions.flatMap((source) => sessionPlaces(source, now));
  const byKey = new Map(places.map((place) => [place.key, place]));
  const ordered = orderAttentionPlaces(
    places.map((place) =>
      attentionPlaceFacts({
        key: place.key,
        kind: place.entry.kind,
        since: place.entry.since,
        arrivedAt: place.arrivedAt,
        ...(place.resultAt !== undefined ? { resultAt: place.resultAt } : {}),
        ...(place.triage ? { triage: place.triage } : {}),
        noAssistant: place.entry.ref === null,
      }),
    ),
    now,
  );
  return ordered.map(({ key, lane, label, stale, stepWaits, flow }) => {
    const place = byKey.get(key)!;
    const paused = place.triage?.paused || (place.entry.kind === "question" && place.entry.ref === null);
    const laterUntil = lane === "later" ? place.triage?.laterUntil : undefined;
    return {
      ...place.entry,
      lane,
      ...(place.arrivedAt !== place.entry.since ? { arrivedAt: place.arrivedAt } : {}),
      ...(label ? { label } : {}),
      ...(stale ? { labelStale: true } : {}),
      ...(stepWaits ? { stepWaits } : {}),
      ...(flow ? { flow } : {}),
      ...(paused ? { paused: true } : {}),
      ...(place.triage?.working ? { working: true } : {}),
      ...(laterUntil ? { laterUntil } : {}),
    };
  });
}

function sessionPlaces(source: AttentionListSession, now: number): Place[] {
  const { session, isLeader } = source;
  // As browsers see it: with what the board and thread statuses say of each item's work.
  const triage: Record<string, AttentionTriage> = isLeader ? projectedAttentionTriage(session) : {};
  const visible = getUserVisibleSessionNotifications(session).filter((notification) => !notification.done);
  const base = { sessionId: source.sessionId, sessionNum: source.sessionNum, sessionName: source.name };
  const places: Place[] = [];
  const threadPlaces = new Map<string, Place>();
  /** Threads a question waits in, whose row and answer cover the rest there. */
  const questionThreads = new Set<string>();
  /** Those, and the threads whose question is in Other. */
  const questionsIn = new Set<string>();
  const notNow = (item?: AttentionTriage) => (item?.notNowCount ? { notNowCount: item.notNowCount } : {});

  if (!source.herded) {
    for (const notification of visible) {
      if (notification.category !== "needs-input" || notification.muted) continue;
      const thread = isLeader ? notificationThread(notification) : null;
      // In Other (put off, dated, waiting on work), it doesn't stand for a result its thread holds.
      if (thread && !notification.later && !questionInOther(notification, triage[notification.id], now)) {
        questionThreads.add(thread);
      }
      if (thread) questionsIn.add(thread);
      places.push({
        key: `question:${source.sessionId}:${notification.id}`,
        entry: {
          ...base,
          kind: "question",
          thread: thread ? threadAddress(thread) : null,
          title: notification.summary ?? "",
          ref: isLeader ? notification.id : null,
          since: notification.timestamp,
          ...notNow(triage[notification.id]),
        },
        arrivedAt: notification.timestamp,
        ...(triage[notification.id] ? { triage: triage[notification.id] } : {}),
      });
    }
  }
  if (!isLeader) return places;

  const threadPlace = (thread: string, kind: AttentionPlaceKind, at: number, completion = false) => {
    const existing = threadPlaces.get(thread);
    if (existing) {
      existing.entry.since = Math.min(existing.entry.since, at);
      existing.arrivedAt = Math.max(existing.arrivedAt, at);
      if (!completion) existing.resultAt = Math.max(existing.resultAt ?? 0, at);
      return;
    }
    const place: Place = {
      key: `thread:${source.sessionId}:${thread}`,
      entry: {
        ...base,
        kind,
        thread: threadAddress(thread),
        title: source.titleOf(thread),
        ref: thread,
        since: at,
        ...notNow(triage[thread]),
      },
      arrivedAt: at,
      ...(completion ? {} : { resultAt: at }),
      ...(triage[thread] ? { triage: triage[thread] } : {}),
    };
    threadPlaces.set(thread, place);
    places.push(place);
  };

  for (const notification of visible) {
    if (notification.category !== "review") continue;
    const thread = notificationThread(notification);
    if (notification.urgent) {
      places.push({
        key: `urgent:${source.sessionId}:${notification.id}`,
        entry: {
          ...base,
          kind: "urgent",
          thread: threadAddress(thread),
          title: notification.summary ?? source.titleOf(thread),
          ref: thread,
          since: notification.timestamp,
          ...notNow(triage[thread]),
        },
        arrivedAt: notification.timestamp,
        // Its thread's triage, as browsers read it: Later applies to an urgent answer too.
        ...(triage[thread] ? { triage: triage[thread] } : {}),
      });
      continue;
    }
    if (!questionThreads.has(thread) && !(notification.later && questionsIn.has(thread))) {
      threadPlace(thread, "unread", notification.timestamp, notification.unreadReason === "quest-complete");
    }
  }
  for (const [rawKey, monitor] of Object.entries(session.state?.threadMonitoring?.threads ?? {}) as Array<
    [string, { pending?: { timestamp: number; reminder?: boolean } | null }]
  >) {
    const thread = yourTurnKey(rawKey);
    if (!monitor.pending || !thread || questionThreads.has(thread) || threadPlaces.has(thread)) continue;
    threadPlace(thread, monitor.pending.reminder ? "reminder" : "watched", monitor.pending.timestamp);
  }
  const reminders: Record<string, unknown> = session.state?.leaderThreadReminders ?? {};
  for (const [thread, mark] of Object.entries(openYourTurnMarks(session))) {
    if (!isYourTurnShown(mark, now) || reminders[thread] || questionsIn.has(thread)) continue;
    const existing = threadPlaces.get(thread);
    if (existing) {
      existing.entry.yourTurn = mark.note;
      continue;
    }
    threadPlace(thread, "your-turn", mark.setAt);
    threadPlaces.get(thread)!.entry.yourTurn = mark.note;
  }
  return places;
}

function questionInOther(question: SessionNotification, triage: AttentionTriage | undefined, now: number): boolean {
  const { id: key, timestamp: at } = question;
  return isInOther(
    attentionPlaceFacts({ key, kind: "question", since: at, arrivedAt: at, ...(triage ? { triage } : {}) }),
    now,
  );
}

/** The thread a leader's notification belongs to in the attention list. */
export function notificationThread(notification: SessionNotification): string {
  return yourTurnKey(notification.threadKey?.trim() || notification.questId || "main") ?? "main";
}
