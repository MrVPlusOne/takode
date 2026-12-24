import type { ThreadMonitoringEntry } from "../../shared/thread-monitoring.js";
import type { SdkSessionInfo, SessionNotification } from "../types.js";
import type { GlobalNeedsInputEntry } from "./global-needs-input.js";
import { SESSION_ATTENTION_PROJECTION } from "../../shared/session-attention-projection.js";
import { getSyncedProjectionValue } from "../store-synced-projections.js";
import { hasUnreadSessionAttention } from "./session-attention-status.js";
import {
  projectionCacheState,
  resolveLeaderThreadTabsProjection,
  type LeaderThreadTabsProjectionSource,
} from "./leader-thread-tabs-resolver.js";
import { resolveNotificationOwnerThreadKey } from "./notification-thread.js";
import { LEADER_LOG_LABEL, MAIN_THREAD_KEY } from "./thread-projection.js";
import type { YourTurnItem } from "./your-turn.js";

/**
 * The attention queue: everything that needs the user, in the order the
 * attention navigators visit it (the global list and its Next, and each
 * session's feed chip).
 *
 * Sections come in a fixed priority: questions, answers a leader marked urgent,
 * reminders that came due, unread answers (grouped by thread), watched quests
 * with a result, then threads that are the user's turn. Newest first within a section (Your turn
 * oldest first); a thread's unread answers in reading order. A thread that already appears in an
 * earlier section is not repeated as unread; one that is also the user's turn carries it on that
 * row (`yourTurn`) until the row goes.
 */
export type NextAttentionItem =
  | (NextAttentionBase & { kind: "needs-input"; entry: GlobalNeedsInputEntry })
  | (NextAttentionBase & { kind: "notify-me"; entry: ThreadMonitoringEntry })
  | (NextAttentionBase & {
      kind: "unread";
      summary?: string;
      /** Set for a thread snoozed with "Remind me later": when it comes back. */
      remindAt?: number;
      /** For one unread answer, report or finished quest: its notification and message. */
      notification?: SessionNotification;
      leaderMark?: LeaderMark;
    })
  | (NextAttentionBase & { kind: "your-turn"; mark: YourTurnItem });

interface NextAttentionBase {
  /** Stable identity across queue rebuilds, used to remember where Next last went. */
  key: string;
  sessionId: string;
  /** Thread the item lives in; null when only the session is known. */
  threadKey: string | null;
  label: string;
  timestamp: number;
  /**
   * The thread is also the user's turn: set on the row that already stands for the thread (an
   * unread result, an urgent answer, a reminder or a watched result), which then carries a quiet
   * "Your turn" line instead of the thread showing and counting twice (Dec 11 deep brainstorm).
   */
  yourTurn?: YourTurnItem;
  /** The assistant order has it in Other: it keeps its row but asks for nothing now. */
  inOther?: true;
}

export interface UnreadAttentionCandidate {
  sessionId: string;
  threadKey: string | null;
  label: string;
  timestamp: number;
  /** What the thread's newest unread result is, when the leader's tab projection says. */
  summary?: string;
  /** Set for one unread message (answer, report or finished quest) rather than a whole thread. */
  notification?: SessionNotification;
  /** Set for a leader as a whole: why it is listed, since none of its threads stands for it. */
  leaderMark?: LeaderMark;
}

/** What can list a leader itself rather than one of its threads: its session failed, or the user marked it unread. */
export type LeaderMark = "error" | "marked-unread";

/** What a leader's own row says. */
export const LEADER_MARK_TEXT: Record<LeaderMark, string> = {
  error: "Stopped with an error",
  "marked-unread": "You marked it unread",
};

/**
 * The sections of the attention list, in the order Next visits them: questions, urgent answers,
 * reminders that came due, unread answers, and results of watched quests. Urgent answers come
 * right after questions: a question holds up an agent and is quick to answer, while an urgent
 * answer is time-sensitive reading that should come before everything else.
 */
export type AttentionSection = "needs-input" | "urgent" | "reminder" | "unread" | "notify-me" | "your-turn";

export const ATTENTION_SECTIONS: readonly AttentionSection[] = [
  "needs-input",
  "urgent",
  "reminder",
  "unread",
  "notify-me",
  // Last: the user's turn waits on no one, so fresh results and questions come first (Jiayi, Dec 10).
  "your-turn",
];

/**
 * An item's section: a Notify Me result that a "Remind me later" brought back is a reminder, and
 * an unread answer the leader marked urgent is urgent.
 */
export function attentionSection(item: NextAttentionItem): AttentionSection {
  if (item.kind === "notify-me" && item.entry.pending?.reminder) return "reminder";
  if (isUrgentAttentionItem(item)) return "urgent";
  return item.kind;
}

/** An unread answer its leader marked urgent (`A!`). */
export function isUrgentAttentionItem(item: NextAttentionItem): boolean {
  return item.kind === "unread" && item.notification?.urgent === true && item.remindAt === undefined;
}

/**
 * Where a navigator is in its queue: the place of the item it last opened.
 * It is kept as that item's sort position rather than an index, so items that
 * leave or join the queue do not move the cursor back to the start.
 */
export interface AttentionCursor {
  key: string;
  /** When the navigator went there: news in Keep going since then comes next. */
  at?: number;
  /** The item's place in queue order, compared element by element. */
  place: readonly (number | string)[];
  /** The item's session and thread: a thread just read and now the user's turn isn't the next step. */
  thread?: string;
}

export function buildNextAttentionQueue(input: {
  needsInput: readonly GlobalNeedsInputEntry[];
  notifyMe: readonly ThreadMonitoringEntry[];
  unread: readonly UnreadAttentionCandidate[];
  /** Threads whose next step is the user's (`useYourTurns().shown`). */
  yourTurn?: readonly YourTurnItem[];
  /** Whether the assistant order has a question or watched result in Other (`waitsInOther`); none without it. */
  inOther?: (item: NextAttentionItem) => boolean;
}): NextAttentionItem[] {
  const items: NextAttentionItem[] = [];
  for (const entry of input.needsInput) {
    items.push({
      kind: "needs-input",
      entry,
      key: `needs-input:${entry.sessionId}:${entry.notification.id}`,
      sessionId: entry.sessionId,
      threadKey: resolveNotificationOwnerThreadKey(entry.notification),
      label: entry.notification.summary || entry.sessionName,
      timestamp: entry.notification.timestamp,
    });
  }
  for (const entry of input.notifyMe) {
    if (!entry.pending) continue;
    items.push({
      kind: "notify-me",
      entry,
      key: `notify-me:${entry.sessionId}:${entry.threadKey}:${entry.pending.id}`,
      sessionId: entry.sessionId,
      threadKey: entry.threadKey,
      label: entry.title,
      timestamp: entry.pending.timestamp,
    });
  }
  for (const item of items) if (input.inOther?.(item)) item.inOther = true;
  // What is in Other (a question put in Later or dated for Saturday) stands only for what was put off
  // with it, not for an unread result: nothing unread is there.
  const keyOf = (item: NextAttentionItem) => coverageKey(item.sessionId, item.threadKey);
  const covered = new Set(items.filter((item) => !isQuietAttentionItem(item)).map(keyOf));
  const putOff = new Set(items.filter(isQuietAttentionItem).map(keyOf));
  for (const candidate of input.unread) {
    // A session-level candidate is covered by any earlier item in that session. An urgent
    // answer is never covered: it must show even when its thread also has a question.
    const alreadyQueued =
      candidate.notification?.urgent !== true &&
      (covered.has(coverageKey(candidate.sessionId, candidate.threadKey)) ||
        (candidate.notification?.later && putOff.has(coverageKey(candidate.sessionId, candidate.threadKey))) ||
        (candidate.threadKey === null && items.some((item) => item.sessionId === candidate.sessionId)));
    if (alreadyQueued) continue;
    const key = candidate.notification
      ? `unread:${candidate.sessionId}:${candidate.notification.id}`
      : `unread:${candidate.sessionId}:${candidate.threadKey ?? ""}`;
    items.push({ kind: "unread", key, ...candidate });
  }
  // Unread answers are grouped by thread (Jiayi, Nov 2: threads are the unit, as in the status row
  // and the Threads view; it grouped by Library topic before): the thread with the newest answer
  // first, and inside it in reading order (see queuePlace).
  const newestByThread = new Map<string, number>();
  for (const item of items) {
    if (item.kind !== "unread") continue;
    const group = threadGroupKey(item);
    newestByThread.set(group, Math.max(newestByThread.get(group) ?? 0, item.timestamp));
  }
  for (const item of items) placeOf.set(item, queuePlace(item, newestByThread));
  items.sort((a, b) => comparePlaces(placeOf.get(a)!, placeOf.get(b)!, a.key, b.key));
  return [...items, ...placeYourTurns(items, input.yourTurn ?? [])];
}

/**
 * Each thread appears and counts once. A Your turn thread already in the list rides on its first
 * row there as a quiet line (while its result is unread, say); once that row goes it shows in its
 * own section, last. A waiting question takes the thread: answering it ends the mark anyway.
 * Returns the marks' own rows, oldest first.
 */
function placeYourTurns(items: readonly NextAttentionItem[], marks: readonly YourTurnItem[]): NextAttentionItem[] {
  const own: NextAttentionItem[] = [];
  for (const mark of marks) {
    const thread = coverageKey(mark.sessionId, mark.threadKey);
    const rows = items.filter((item) => coverageKey(item.sessionId, item.threadKey) === thread);
    if (rows.some((item) => item.kind === "needs-input")) continue;
    if (rows[0]) {
      rows[0].yourTurn = mark;
      continue;
    }
    const item: NextAttentionItem = {
      kind: "your-turn",
      mark,
      key: mark.key,
      sessionId: mark.sessionId,
      threadKey: mark.threadKey,
      label: mark.note,
      timestamp: mark.setAt,
    };
    placeOf.set(item, queuePlace(item));
    own.push(item);
  }
  return own.sort((a, b) => a.timestamp - b.timestamp || (a.key < b.key ? -1 : 1));
}

/** Each item's place, as computed when its queue was built (thread groups depend on the whole queue). */
const placeOf = new WeakMap<NextAttentionItem, readonly (number | string)[]>();

function queuePlace(item: NextAttentionItem, newestByThread?: ReadonlyMap<string, number>): (number | string)[] {
  const rank = ATTENTION_SECTIONS.indexOf(attentionSection(item));
  // The thread that has waited longest on the user comes first.
  if (item.kind === "your-turn") return [rank, item.timestamp];
  if (item.kind !== "unread" || isUrgentAttentionItem(item) || !newestByThread) return [rank, -item.timestamp];
  const group = threadGroupKey(item);
  // Inside a thread Next goes in reading order, as opening a place does (firstUnreadResult): answers
  // and reports oldest first, then finished quests. Newest first would open a later result, or a
  // finished quest whose anchor is the leader's commentary, above an answer still waiting.
  const finished = item.notification?.unreadReason === "quest-complete" ? 1 : 0;
  return [rank, -(newestByThread.get(group) ?? item.timestamp), group, finished, item.timestamp];
}

/** Unread items group by session and thread. */
function threadGroupKey(item: NextAttentionItem): string {
  return `thread:${item.sessionId}:${item.threadKey ?? ""}`;
}

/**
 * What the attention list keeps below the queue, collapsed, and Next never
 * visits: muted prompts, and tracked Notify Me threads still waiting for a
 * result. Threads that have a result are already in the queue's Notify Me
 * group, so they are left out here. Newest first.
 */
export function buildAttentionBacklog(input: {
  muted: readonly GlobalNeedsInputEntry[];
  tracked: readonly ThreadMonitoringEntry[];
  reminders?: readonly NextAttentionItem[];
  /** Your turn marks put off with Remind me later. */
  yourTurnSnoozed?: readonly YourTurnItem[];
}): AttentionBacklog {
  const muted = buildNextAttentionQueue({ needsInput: input.muted, notifyMe: [], unread: [] });
  const tracked: NextAttentionItem[] = input.tracked
    .filter((entry) => !entry.pending)
    .map((entry) => ({
      kind: "notify-me",
      entry,
      key: `tracked:${entry.sessionId}:${entry.threadKey}`,
      sessionId: entry.sessionId,
      threadKey: entry.threadKey,
      label: entry.title,
      timestamp: entry.trackedAt,
    }));
  tracked.sort((a, b) => b.timestamp - a.timestamp);
  return {
    muted,
    tracked,
    reminders: [...(input.reminders ?? [])],
    yourTurnSnoozed: [...(input.yourTurnSnoozed ?? [])],
  };
}

export interface AttentionBacklog {
  muted: NextAttentionItem[];
  tracked: NextAttentionItem[];
  /** Threads snoozed with "Remind me later", soonest first. */
  reminders: NextAttentionItem[];
  /** Your turn marks put off with Remind me later, soonest back first; listed with Snoozed. */
  yourTurnSnoozed: YourTurnItem[];
}

/**
 * Every leader thread waiting on a "Remind me later", soonest first, from the leaders'
 * tab projections. Archived leaders keep theirs on the server but are not listed.
 */
export function collectThreadReminders(
  state: LeaderThreadTabsProjectionSource & { sdkSessions: readonly SdkSessionInfo[] },
): NextAttentionItem[] {
  const items: NextAttentionItem[] = [];
  for (const session of state.sdkSessions) {
    if (session.archived || !session.isOrchestrator) continue;
    const projection = resolveLeaderThreadTabsProjection(state, session.sessionId).value;
    for (const [threadKey, reminder] of Object.entries(projection?.threadReminders ?? {})) {
      const tab = projection?.tabs.find((candidate) => candidate.threadKey === threadKey);
      // A Your turn put off with the thread's reminder comes back with it: one entry, one time.
      const mark = projection?.yourTurn?.[threadKey];
      items.push({
        kind: "unread",
        key: `reminder:${session.sessionId}:${threadKey}`,
        sessionId: session.sessionId,
        threadKey,
        label: threadKey === MAIN_THREAD_KEY ? LEADER_LOG_LABEL : (tab?.title ?? threadKey),
        // No age: the row shows when the thread comes back instead.
        timestamp: 0,
        remindAt: reminder.remindAt,
        ...(mark
          ? {
              yourTurn: {
                ...mark,
                key: `your-turn:${session.sessionId}:${threadKey}`,
                sessionId: session.sessionId,
                threadKey,
              },
            }
          : {}),
      });
    }
  }
  return items.sort((a, b) => (a.kind === "unread" && b.kind === "unread" ? (a.remindAt ?? 0) - (b.remindAt ?? 0) : 0));
}

/**
 * The place an item points to, for counting: every question, urgent answer, reminder and watched
 * result is its own place; other unread answers count once per thread. Counts show places, so a busy
 * thread is one thing to look at, not ten.
 */
export function attentionPlaceKey(item: NextAttentionItem): string {
  return item.kind === "unread" && !isUrgentAttentionItem(item) ? threadGroupKey(item) : item.key;
}

export function attentionCursorFor(item: NextAttentionItem): AttentionCursor {
  return {
    key: item.key,
    at: Date.now(),
    place: attentionItemPlace(item),
    thread: coverageKey(item.sessionId, item.threadKey),
  };
}

/** Where `item` is in its queue (`AttentionCursor.place`). */
export function attentionItemPlace(item: NextAttentionItem): readonly (number | string)[] {
  return placeOf.get(item) ?? queuePlace(item);
}

/**
 * A copy of `item` at another place, for a queue in another order (the assistant order): the
 * navigators' cursor then walks that order. The copy keeps the item's key.
 */
export function placedAttentionItem(item: NextAttentionItem, place: readonly (number | string)[]): NextAttentionItem {
  const copy = { ...item };
  placeOf.set(copy, place);
  return copy;
}

function compareQueuePlace(a: AttentionCursor, b: AttentionCursor): number {
  return comparePlaces(a.place, b.place, a.key, b.key);
}

function comparePlaces(
  a: readonly (number | string)[],
  b: readonly (number | string)[],
  aKey: string,
  bKey: string,
): number {
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const left = a[index];
    const right = b[index];
    if (left === right) continue;
    if (left === undefined) return -1;
    if (right === undefined) return 1;
    if (typeof left === "number" && typeof right === "number") return left - right;
    return String(left) < String(right) ? -1 : 1;
  }
  return aKey < bKey ? -1 : aKey > bKey ? 1 : 0;
}

/**
 * Whether an item keeps its row but asks for nothing now: a question or an unread result put in Later, or
 * one the assistant order has in Other. It is in no count, and Next doesn't stop at it.
 */
export function isQuietAttentionItem(item: NextAttentionItem): boolean {
  if (item.inOther) return true;
  if (item.kind === "needs-input") return item.entry.notification.later === true;
  return item.kind === "unread" && item.notification?.later === true;
}

/**
 * Pick the item a navigator opens next: the first item placed after the cursor,
 * wrapping to the top at the end, so repeated steps walk the whole queue into
 * the lower-priority groups. Without a cursor it starts at the top. An item
 * that was answered or read simply drops out, and a new one is visited when the
 * walk reaches its place, except one in Keep going (`flow`, item keys): what came
 * back since the last step where the user just wrote comes next.
 */
export function pickAttentionAfter(
  queue: readonly NextAttentionItem[],
  cursor: AttentionCursor | null,
  flow: ReadonlySet<string> = new Set(),
): { item: NextAttentionItem; position: number } | null {
  if (queue.length === 0) return null;
  // The thread just opened, read and now the user's turn (the assistant order keeps it in place):
  // stepping on must not open it again.
  const justOpened = (item: NextAttentionItem) =>
    item.kind === "your-turn" && !!cursor?.thread && coverageKey(item.sessionId, item.threadKey) === cursor.thread;
  const back = cursor
    ? queue.findIndex((item) => flow.has(item.key) && item.timestamp > (cursor.at ?? Infinity) && !justOpened(item))
    : -1;
  if (back >= 0) return { item: queue[back]!, position: back };
  const index = cursor
    ? queue.findIndex((item) => compareQueuePlace(attentionCursorFor(item), cursor) > 0 && !justOpened(item))
    : 0;
  const position =
    index >= 0
      ? index
      : Math.max(
          0,
          queue.findIndex((item) => !justOpened(item)),
        );
  return { item: queue[position]!, position };
}

/**
 * One session's queue for the feed's attention chip: the same groups, order and
 * coverage as Next, limited to that session. Unlike the global queue it keeps
 * prompts from herded sessions, because the chip belongs to the session itself.
 */
export function buildSessionAttentionQueue(input: {
  sessionId: string;
  sessionName: string;
  sessionNum: number | null;
  /** The session's unresolved, unmuted needs-input notifications. */
  needsInput: readonly SessionNotification[];
  notifyMe: readonly ThreadMonitoringEntry[];
  unread: readonly UnreadAttentionCandidate[];
  yourTurn?: readonly YourTurnItem[];
}): NextAttentionItem[] {
  const { sessionId, sessionName, sessionNum } = input;
  return buildNextAttentionQueue({
    needsInput: input.needsInput.map((notification) => ({ sessionId, sessionName, sessionNum, notification })),
    notifyMe: input.notifyMe.filter((entry) => entry.sessionId === sessionId),
    unread: input.unread.filter((candidate) => candidate.sessionId === sessionId),
    yourTurn: (input.yourTurn ?? []).filter((mark) => mark.sessionId === sessionId),
  });
}

/**
 * Unread results from synchronized state. A leader contributes one candidate per unread thread (or
 * message, once its notifications are loaded), and one for itself only when its session failed or the
 * user marked it unread: a leader that merely ran a turn has nothing to read. Any other session whose
 * unread mark is a review or error contributes one for the session.
 */
export function collectUnreadAttention(
  state: LeaderThreadTabsProjectionSource & {
    sdkSessions: readonly SdkSessionInfo[];
    sessionAttention?: ReadonlyMap<string, "action" | "error" | "review" | null>;
    sessionNotifications?: ReadonlyMap<string, readonly SessionNotification[]>;
  },
): UnreadAttentionCandidate[] {
  const candidates: UnreadAttentionCandidate[] = [];
  for (const session of state.sdkSessions) {
    if (session.archived) continue;
    const sessionLabel = session.name || `Session ${session.sessionId.slice(0, 8)}`;
    const tabs = session.isOrchestrator ? resolveLeaderThreadTabsProjection(state, session.sessionId) : null;
    if (tabs?.projectionState === "accepted") {
      const { mainAttention, tabs: threadTabs } = tabs.value;
      // Once this browser has the leader's notifications, each unread message is its own item.
      const notifications = state.sessionNotifications?.get(session.sessionId);
      if (notifications) {
        const titleOf = (threadKey: string) =>
          threadKey === MAIN_THREAD_KEY
            ? LEADER_LOG_LABEL
            : (threadTabs.find((tab) => tab.threadKey === threadKey)?.title ?? threadKey);
        for (const notification of notifications) {
          if (notification.category !== "review" || notification.done) continue;
          const threadKey = resolveNotificationOwnerThreadKey(notification);
          candidates.push({
            sessionId: session.sessionId,
            threadKey,
            label: titleOf(threadKey),
            timestamp: notification.timestamp,
            ...(notification.summary ? { summary: notification.summary } : {}),
            notification,
          });
        }
      }
      // Name the unread result itself, not the thread's latest Ready status, which may be
      // a later quiet check that made nothing unread.
      const resultSummary = ({ reviewSummary }: typeof mainAttention) =>
        reviewSummary ? { summary: reviewSummary } : {};
      if (!notifications && mainAttention.reviewUnread) {
        candidates.push({
          sessionId: session.sessionId,
          threadKey: MAIN_THREAD_KEY,
          label: LEADER_LOG_LABEL,
          timestamp: mainAttention.updatedAt,
          ...resultSummary(mainAttention),
        });
      }
      for (const tab of threadTabs) {
        if (notifications || !tab.attention.reviewUnread) continue;
        candidates.push({
          sessionId: session.sessionId,
          threadKey: tab.threadKey,
          label: tab.title ?? tab.questId ?? sessionLabel,
          timestamp: tab.attention.updatedAt,
          ...resultSummary(tab.attention),
        });
      }
    }
    const attention = state.sessionAttention?.get(session.sessionId) ?? null;
    const mark = session.isOrchestrator ? leaderMark(state, session.sessionId, attention) : undefined;
    if (session.isOrchestrator ? !mark : !hasUnreadSessionAttention(attention)) continue;
    candidates.push({
      sessionId: session.sessionId,
      threadKey: null,
      label: sessionLabel,
      timestamp: session.lastActivityAt ?? session.createdAt ?? 0,
      ...(mark ? { leaderMark: mark, summary: LEADER_MARK_TEXT[mark] } : {}),
    });
  }
  return candidates;
}

/** What lists a leader itself, if anything; its unread results are its threads' own candidates. */
function leaderMark(
  state: LeaderThreadTabsProjectionSource,
  leaderId: string,
  attention: "action" | "error" | "review" | null,
): LeaderMark | undefined {
  if (attention === "error") return "error";
  const value = getSyncedProjectionValue(projectionCacheState(state), SESSION_ATTENTION_PROJECTION, leaderId);
  return value?.markedUnread ? "marked-unread" : undefined;
}

function coverageKey(sessionId: string, threadKey: string | null): string {
  return `${sessionId}\u0000${threadKey ?? ""}`;
}
