import { isInternalSession, type SessionAudienceInfo } from "../../shared/session-audience.js";
import { isTopicViewKey } from "../../shared/topic-thread-key.js";
import { normalizeThreadTarget } from "../../shared/thread-routing.js";
import type {
  AttentionAlertMessage,
  BoardRow,
  BrowserIncomingMessage,
  NeedsInputNotificationQuestion,
  SessionNotification,
} from "../session-types.js";
import {
  applyLeaderServerCandidateThreadTabEvent,
  canServerCandidateOpenThread,
  normalizeLeaderOpenThreadTabsState,
  normalizeLeaderThreadKey,
  shouldPersistLeaderThreadTab,
} from "../../shared/leader-open-thread-tabs.js";
import {
  type ThreadRouteMetadata,
  normalizeThreadRoute,
  resolveConsistentNotificationThreadRoute,
  routeFromHistoryEntry,
  sameThreadRoute,
  withThreadRoute,
} from "../thread-routing-metadata.js";
import {
  isNeverStartedScheduledLeaderThreadTabRow,
  isScheduledLeaderThreadTabStatus,
  type LeaderThreadTabMutationPolicy,
} from "../../shared/leader-thread-tab-priority.js";
import { THREAD_OUTCOME_REMINDER_SOURCE_ID } from "../../shared/thread-outcome-reminder.js";
import {
  leaderMessageThreadKey,
  leaderResponseMessageIsAssociatedWithThread,
} from "../../shared/leader-thread-response-routing.js";
import { randomUUID } from "node:crypto";
import type { PhoneAlertOptions, PhoneAlertSubject } from "../phone-alert-status.js";
import { leaderTurnObservedHistoryLength } from "./thread-routing-reminder.js";
import { releaseQuestionLinkFromBoardRow, removeResolvedQuestionFromBoardRow } from "./board-user-checkpoint.js";
import { DEFAULT_PROCEED_AFTER_MS } from "../../shared/working-ahead.js";
import { markdownToPlainText } from "../../shared/markdown-plain-text.js";
import { needsInputContextMessageId } from "../../shared/notification-link.js";
import type { QuestStartedFrom } from "../quest-types.js";
import { isResultAnswer } from "../leader-history-messages.js";
import { findSideQuestSource, indexLeaderRequests } from "../side-quest.js";
import { isQuietNotification } from "../../shared/quiet-notification.js";
import { keepPutOffThroughTurn, syncPutOffItems } from "./put-off-items.js";
import { topicThreadLabel } from "../topic-views.js";

type SessionLike = any;

export type AttentionReason = "action" | "error" | "review";
export type NotificationUrgency = "needs-input" | "review" | null;

export interface NotificationStatusSnapshot {
  notificationUrgency: NotificationUrgency;
  activeNotificationCount: number;
  activeNeedsInputNotificationCount: number;
  activeReviewNotificationCount: number;
  mutedNeedsInputNotificationCount: number;
  notificationStatusVersion: number;
  notificationStatusUpdatedAt: number;
}

type BrowserNotificationDeps = {
  broadcastToBrowsers?: (session: SessionLike, msg: BrowserIncomingMessage) => void;
};

type PersistNotificationDeps = BrowserNotificationDeps & {
  /** `editedMessages`: where stored messages were changed in place; a save skips finished ones it is not told of. */
  persistSession: (session: SessionLike, editedMessages?: readonly number[]) => void;
  promoteLeaderThreadTabForAttention?: (
    sessionId: string,
    threadKey: string,
    eventAt: number,
    kind: "primary" | "review",
  ) => boolean;
};

type NotifyUserDeps = PersistNotificationDeps & {
  getLeaderThreadTabMutationPolicy?: (sessionId: string, threadKey: string) => LeaderThreadTabMutationPolicy | null;
  isHerdedWorkerSession?: (session: SessionLike) => boolean;
  getLauncherSessionInfo?: (sessionId: string) => any;
  emitTakodeEvent?: (sessionId: string, type: string, data: Record<string, unknown>) => void;
  scheduleNotification?: (
    sessionId: string,
    category: "question" | "completed",
    detail: string,
    options?: PhoneAlertOptions,
  ) => void;
};

type NotifyUserOptions = {
  /** Needs-input decision context, written to the feed as an ordinary assistant message before the card. */
  context?: string;
  /** Leader-only: direct-user IDs the context answers, settled like an explicit answer. */
  answerUserMessageIds?: string[];
  suggestedAnswers?: string[];
  questions?: NeedsInputNotificationQuestion[];
  /** For a single question without `questions`: the suggested answer to go ahead with when nobody answers. */
  defaultAnswer?: string;
  /** How long a question with a default answer waits before the asker goes ahead (`DEFAULT_PROCEED_AFTER_MS`). */
  proceedAfterMs?: number;
  /**
   * The open question this one replaces (`--replaces`): the new question starts with its went-ahead
   * state or hold, so nothing it announces promises a go-ahead the user already stopped.
   */
  replacing?: SessionNotification;
  threadRoute?: ThreadRouteMetadata;
  suppressThreadTabPromotion?: boolean;
};

type NotifyUserResult = {
  ok: true;
  anchoredMessageId: string | null;
  notificationId: string;
  reused?: boolean;
};

type NotificationDoneDeps = PersistNotificationDeps & {
  broadcastBoard?: (session: SessionLike, board: BoardRow[], completedBoard: BoardRow[]) => void;
  invalidateLeaderThreadTabsForQuestIds?: (questIds: readonly string[]) => void;
  cancelScheduledNotification?: (sessionId: string, notificationId: string) => void;
};

type ResolutionNoticeMode = "pending" | "delivered";

type NotificationDoneOptions = {
  resolutionNotice?: ResolutionNoticeMode;
  resolutionNoticeSource?: "manual" | "response";
  suppressScheduledNotificationCancel?: boolean;
  /** The user marked it done in a browser (see `SessionNotification.userDoneAt`). */
  byUser?: boolean;
};

type NotificationMuteDeps = PersistNotificationDeps & {
  isHerdedWorkerSession?: (session: SessionLike) => boolean;
};

type LeaderUnreadDeps = PersistNotificationDeps & {
  isHerdedWorkerSession?: (session: SessionLike) => boolean;
  /** Phone alert for an urgent answer; it fires only while `isStillOpen` holds after the alert delay. */
  scheduleUrgentResultAlert?: (
    sessionId: string,
    detail: string,
    options: { notificationId: string; threadKey: string; messageId: string; isStillOpen: () => boolean },
  ) => void;
  /** The message a quest was filed from, to recognize side quests. */
  resolveQuestStartedFrom?: (questId: string) => Promise<QuestStartedFrom | null>;
  /** When the quest's current round opened. */
  resolveQuestRoundOpenedAt?: (questId: string) => Promise<number | null>;
};

type ClearAttentionAndMarkReadOptions = {
  mode?: "all" | "session-view";
};

const EXACT_NEEDS_INPUT_RETRY_DEDUPE_WINDOW_MS = 5 * 60 * 1000;

export function setAttention(
  session: SessionLike,
  reason: AttentionReason,
  deps: PersistNotificationDeps & {
    isHerdedWorkerSession?: (session: SessionLike) => boolean;
    getLauncherSessionInfo?: (sessionId: string) => SessionAudienceInfo | null | undefined;
  },
  /** The user's own message started the turn this is about, so it is theirs whatever the session is. */
  options?: { userStarted?: boolean },
): void {
  if (!options?.userStarted) {
    if (deps.isHerdedWorkerSession?.(session)) return;
    // The assistant's questions are for the user; its results and errors are not.
    if (reason !== "action" && isInternalSession(deps.getLauncherSessionInfo?.(session.id))) return;
  }
  const current = session.attentionReason as AttentionReason | null;
  const pri = { action: 3, error: 2, review: 1 } as const;
  if (current && pri[current] >= pri[reason]) return;
  session.attentionReason = reason;
  deps.persistSession(session);
}

/**
 * Whether a tab already shows something unread that sounded: for a leader thread tab, an unread
 * result in that thread; for an ordinary session (`threadKey` null), any unread result or the
 * session's own unread attention. Results that never sounded (FYI, `unsounded`) don't count.
 */
export function hasUnreadResult(session: SessionLike, threadKey: string | null): boolean {
  if (threadKey === null) {
    const reason = session.attentionReason as AttentionReason | null;
    if (reason === "review" || reason === "error" || session.manualUnread === true) return true;
  }
  return (session.notifications ?? []).some(
    (notification: SessionNotification) =>
      !notification.unsounded && !notification.later && isOpenResultIn(notification, threadKey),
  );
}

/** An unread result in the thread (`threadKey`), or anywhere in the session when it is null. */
function isOpenResultIn(notification: SessionNotification, threadKey: string | null): boolean {
  return (
    notification.category === "review" &&
    !notification.done &&
    (threadKey === null ||
      normalizeLeaderThreadKey(notification.threadKey ?? "main") === normalizeLeaderThreadKey(threadKey))
  );
}

/**
 * Holds a leader's new result sound until the assistant has labelled the result (`result-alert-hold.ts`),
 * so FYI results stay quiet. Without one, results sound at once.
 */
export interface ResultAlertHold {
  /** Whether it takes the sound of the thread's new result: it calls `ring` later, or never for FYI. */
  hold(session: SessionLike, threadKey: string, ring: () => void): boolean;
}

let resultAlertHold: ResultAlertHold | null = null;

export function setResultAlertHold(hold: ResultAlertHold | null): void {
  resultAlertHold = hold;
}

/**
 * Sounds a leader thread's new result (already in `session.notifications`), unless the thread
 * already sounded for an unread result (`soundedBefore`); an urgent answer always sounds at once.
 * Otherwise the hold may take it: the result stays `unsounded` until it rings.
 */
function soundLeaderResult(
  session: SessionLike,
  notification: SessionNotification,
  threadKey: string,
  soundedBefore: boolean,
  deps: PersistNotificationDeps,
): void {
  if (notification.urgent) return announceAttentionAlert(session, "result", threadKey, deps);
  if (soundedBefore) return;
  const ring = () => {
    for (const result of (session.notifications ?? []) as SessionNotification[]) {
      if (result.unsounded && isOpenResultIn(result, threadKey)) delete result.unsounded;
    }
    announceAttentionAlert(session, "result", threadKey, deps);
    deps.persistSession(session);
  };
  if (resultAlertHold?.hold(session, threadKey, ring)) notification.unsounded = true;
  else announceAttentionAlert(session, "result", threadKey, deps);
}

/**
 * Tell every browser that a tab got a needs-input prompt for the user or a new result
 * to read. Browsers sound it unless they show that tab; see `AttentionAlertMessage`.
 */
export function announceAttentionAlert(
  session: SessionLike,
  kind: AttentionAlertMessage["kind"],
  threadKey: string | undefined,
  deps: Pick<BrowserNotificationDeps, "broadcastToBrowsers">,
): void {
  deps.broadcastToBrowsers?.(session, {
    type: "attention_alert",
    session_id: session.id,
    kind,
    ...(threadKey ? { thread_key: normalizeLeaderThreadKey(threadKey) } : {}),
  });
}

/**
 * The attention mark a saved session comes back with. Sessions working for another agent once got
 * unread marks from their own turns; those go, and only a mark on a turn the user started stays.
 */
export function restoredAttentionReason(
  saved: { attentionReason?: AttentionReason | null; messageHistory?: BrowserIncomingMessage[] },
  info: SessionAudienceInfo | null | undefined,
): AttentionReason | null {
  const reason = saved.attentionReason ?? null;
  if (reason === null || reason === "action" || !isInternalSession(info)) return reason;
  const lastInput = saved.messageHistory?.findLast((message) => message.type === "user_message");
  return lastInput?.type === "user_message" && !lastInput.agentSource ? reason : null;
}

export function clearAttentionAndMarkRead(
  session: SessionLike,
  deps: PersistNotificationDeps,
  options: ClearAttentionAndMarkReadOptions = {},
): void {
  const unreadReviewNotifications = getUserVisibleSessionNotifications(session).filter(
    (notification) => notification.category === "review" && !notification.done,
  );
  const hasThreadScopedReviewNotifications =
    options.mode === "session-view" && unreadReviewNotifications.some(isThreadScopedReviewNotification);
  const shouldAdvanceReadTimestamp = !hasThreadScopedReviewNotifications;
  const hadUnreadReviewNotifications = shouldAdvanceReadTimestamp && unreadReviewNotifications.length > 0;
  const hadManualUnread = session.manualUnread === true;
  if (session.attentionReason === null && !hadUnreadReviewNotifications && !hadManualUnread) return;
  session.manualUnread = false;
  session.attentionReason = null;
  if (shouldAdvanceReadTimestamp) {
    session.lastReadAt = Date.now();
    settleReadResults(session);
  }
  if (hadUnreadReviewNotifications) {
    touchNotificationStatus(session);
    deps.broadcastToBrowsers?.(session, buildNotificationUpdateMessage(session));
  }
  deps.persistSession(session);
}

/**
 * Marks the results a whole-session read covered (`lastReadAt`) as done. They used to stay unread on the
 * server while every list hid them: nothing could clear them, and a later result in the same thread
 * made no sound because of them. What is unread always has a row (Dec 22).
 */
export function settleReadResults(session: SessionLike): void {
  for (const notification of (session.notifications ?? []) as SessionNotification[]) {
    if (notification.done || !isReadReviewNotification(session, notification)) continue;
    notification.done = true;
    notification.doneAt = session.lastReadAt;
  }
}

export function normalizeStatusNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;
}

export function deriveNotificationStatusUpdatedAt(
  notifications: ReadonlyArray<Pick<SessionNotification, "timestamp">>,
): number {
  let latest = 0;
  for (const notification of notifications) {
    if (Number.isFinite(notification.timestamp) && notification.timestamp > latest) latest = notification.timestamp;
  }
  return latest;
}

function touchNotificationStatus(session: SessionLike): void {
  // Something new in an item's thread ends its Later, so every change settles it first.
  syncPutOffItems(session);
  session.notificationStatusVersion = normalizeStatusNumber(session.notificationStatusVersion, 0) + 1;
  session.notificationStatusUpdatedAt = Date.now();
}

function isActionableSessionNotification(notification: Pick<SessionNotification, "category">): boolean {
  return notification.category === "needs-input" || notification.category === "review";
}

function isReadReviewNotification(session: SessionLike, notification: SessionNotification): boolean {
  if (notification.category !== "review") return false;
  const timestamp = Number(notification.timestamp ?? 0);
  const lastReadAt = normalizeStatusNumber(session.lastReadAt, 0);
  return timestamp > 0 && lastReadAt >= timestamp;
}

function isThreadScopedReviewNotification(notification: SessionNotification): boolean {
  if (notification.category !== "review") return false;
  const route = normalizeThreadRoute(notification.threadKey, notification.questId);
  return route !== null && route.threadKey !== "main";
}

function scheduledBoardRowForThread(session: SessionLike, threadKey: string): BoardRow | undefined {
  const normalizedThreadKey = normalizeLeaderThreadKey(threadKey);
  const board = session.board;
  const rows: Iterable<BoardRow> = board instanceof Map ? board.values() : Array.isArray(board) ? board : [];
  for (const row of rows) {
    if (normalizeLeaderThreadKey(row.questId) !== normalizedThreadKey) continue;
    return isScheduledLeaderThreadTabStatus(row.status) ? row : undefined;
  }
  return undefined;
}

function openLeaderReviewThreadKeys(session: SessionLike): Set<string> | null {
  if (session.state?.isOrchestrator !== true) return null;
  const openTabs = normalizeLeaderOpenThreadTabsState(session.state?.leaderOpenThreadTabs);
  if (!openTabs) return null;
  const keys = new Set(["main", ...openTabs.orderedOpenThreadKeys]);

  // Active board rows are server-owned visual tab candidates even for restored
  // sessions whose durable open-tab state predates server-side surfacing. Keep
  // their review notifications discoverable while still honoring a newer close.
  const board = session.board;
  const rows: Iterable<BoardRow> = board instanceof Map ? board.values() : Array.isArray(board) ? board : [];
  for (const row of rows) {
    if (!row || row.completedAt !== undefined || !shouldPersistLeaderThreadTab(row.questId)) continue;
    const eventAt = row.threadTabActivatedAt ?? row.createdAt;
    if (
      !canServerCandidateOpenThread(openTabs, row.questId, eventAt, {
        allowTombstoneReopen: !isScheduledLeaderThreadTabStatus(row.status),
      })
    ) {
      continue;
    }
    keys.add(normalizeLeaderThreadKey(row.questId));
  }
  return keys;
}

function isDiscoverableLeaderReviewNotification(
  notification: SessionNotification,
  openThreadKeys: Set<string> | null,
): boolean {
  if (notification.category !== "review" || notification.done || !openThreadKeys) return true;
  const route = normalizeThreadRoute(notification.threadKey, notification.questId);
  // Topic threads and the user's threads are never tabs: their answers are always discoverable.
  if (route?.threadKey && isTopicViewKey(route.threadKey)) return true;
  return openThreadKeys.has(route?.threadKey ?? "main");
}

export function getUserVisibleSessionNotifications(session: SessionLike): SessionNotification[] {
  const openThreadKeys = openLeaderReviewThreadKeys(session);
  return (session.notifications ?? []).filter(
    (notification: SessionNotification) =>
      isActionableSessionNotification(notification) &&
      !isReadReviewNotification(session, notification) &&
      isDiscoverableLeaderReviewNotification(notification, openThreadKeys),
  );
}

/** Results read this many days ago are left out of browsers' lists. */
const READ_RESULT_DAYS = 3;
const DAY_MS = 24 * 60 * 60_000;

/**
 * The notifications browsers hold: the visible ones without results read days ago, which no list or
 * message shows. On a busy leader those were three quarters of a list sent before the conversation.
 */
export function getBrowserSessionNotifications(session: SessionLike): SessionNotification[] {
  // By whole days, so the lists of one day name the same entries.
  const keepFrom = (Math.floor(Date.now() / DAY_MS) - READ_RESULT_DAYS) * DAY_MS;
  return getUserVisibleSessionNotifications(session).filter(
    (notification) =>
      !notification.done ||
      notification.unreadReason === undefined ||
      Math.max(notification.timestamp, notification.doneAt ?? 0) >= keepFrom,
  );
}

export function getNotificationStatusSnapshot(session: SessionLike): NotificationStatusSnapshot {
  let activeNotificationCount = 0;
  let activeNeedsInputNotificationCount = 0;
  let activeReviewNotificationCount = 0;
  let mutedNeedsInputNotificationCount = 0;
  let hasNeedsInput = false;
  let hasReview = false;
  const notifications = getUserVisibleSessionNotifications(session);
  for (const notification of notifications) {
    if (notification.done || (notification.category === "review" && notification.later)) continue;
    activeNotificationCount += 1;
    if (notification.category === "needs-input") {
      if (isQuietNotification(notification)) {
        mutedNeedsInputNotificationCount += 1;
        activeNotificationCount -= 1;
        continue;
      }
      hasNeedsInput = true;
      activeNeedsInputNotificationCount += 1;
    }
    if (notification.category === "review") {
      hasReview = true;
      activeReviewNotificationCount += 1;
    }
  }
  return {
    notificationUrgency: hasNeedsInput ? "needs-input" : hasReview ? "review" : null,
    activeNotificationCount,
    activeNeedsInputNotificationCount,
    activeReviewNotificationCount,
    mutedNeedsInputNotificationCount,
    notificationStatusVersion: normalizeStatusNumber(session.notificationStatusVersion, 0),
    notificationStatusUpdatedAt: normalizeStatusNumber(
      session.notificationStatusUpdatedAt,
      deriveNotificationStatusUpdatedAt(notifications),
    ),
  };
}

function buildNotificationUpdateMessage(session: SessionLike): BrowserIncomingMessage {
  const status = getNotificationStatusSnapshot(session);
  return {
    type: "notification_update",
    notifications: getBrowserSessionNotifications(session),
    ...status,
  } as BrowserIncomingMessage;
}

/** Publish authoritative notification changes without resolving or recreating a prompt. */
export function broadcastNotificationRefresh(session: SessionLike, deps: PersistNotificationDeps): void {
  touchNotificationStatus(session);
  deps.broadcastToBrowsers?.(session, buildNotificationUpdateMessage(session));
  clearActionAttentionIfNoNotifications(session, deps);
  deps.persistSession(session);
}

/**
 * Where a notification would go: the thread it names, else the thread of the turn that asks, else
 * the thread of the message it anchors to (Main when nothing says).
 */
function notificationPlacement(
  session: SessionLike,
  category: SessionNotification["category"],
  deps: Pick<NotifyUserDeps, "getLauncherSessionInfo" | "isHerdedWorkerSession">,
  threadRoute: ThreadRouteMetadata | undefined,
): {
  preferredThreadRoute: ThreadRouteMetadata | null;
  anchorIndex: number | undefined;
  threadRoute: ThreadRouteMetadata;
} {
  const preferredThreadRoute = threadRoute ?? activeNotificationThreadRoute(session);
  const isLeaderSession = deps.getLauncherSessionInfo?.(session.id)?.isOrchestrator === true;
  const preferVisibleTextAnchor =
    isLeaderSession && category === "needs-input" && !deps.isHerdedWorkerSession?.(session);
  const anchorIndex = findLastNotificationAnchorIndex(session, { preferredThreadRoute, preferVisibleTextAnchor });
  return {
    preferredThreadRoute,
    anchorIndex,
    threadRoute:
      preferredThreadRoute ?? resolveConsistentNotificationThreadRoute(session.messageHistory, anchorIndex, "pending"),
  };
}

/**
 * The thread a notification would be filed in (see `notifyUser`): `main` when it would land in
 * Main. Leaders' questions and results must not, since Main is only their log.
 */
export function notificationThreadKey(
  session: SessionLike,
  category: SessionNotification["category"],
  deps: Pick<NotifyUserDeps, "getLauncherSessionInfo" | "isHerdedWorkerSession">,
  threadRoute: ThreadRouteMetadata | undefined,
): string {
  return plannedNotificationRoute(session, category, deps, threadRoute).threadKey;
}

/** The thread, and the quest it is about if any, a notification would be filed in (see `notifyUser`). */
export function plannedNotificationRoute(
  session: SessionLike,
  category: SessionNotification["category"],
  deps: Pick<NotifyUserDeps, "getLauncherSessionInfo" | "isHerdedWorkerSession">,
  threadRoute: ThreadRouteMetadata | undefined,
): ThreadRouteMetadata {
  return notificationPlacement(session, category, deps, threadRoute).threadRoute;
}

export function notifyUser(
  session: SessionLike,
  category: SessionNotification["category"],
  summary: string,
  deps: NotifyUserDeps,
  options: NotifyUserOptions = {},
): NotifyUserResult {
  const timestamp = Date.now();
  const isLeaderSession = deps.getLauncherSessionInfo?.(session.id)?.isOrchestrator === true;
  const placement = notificationPlacement(session, category, deps, options.threadRoute);
  const preferredThreadRoute = placement.preferredThreadRoute;
  let anchorIndex = placement.anchorIndex;
  let anchor = anchorIndex !== undefined ? getNotificationAnchor(session.messageHistory[anchorIndex]) : undefined;
  const candidateThreadRoute = placement.threadRoute;
  const suggestedAnswers =
    category === "needs-input" && options.suggestedAnswers?.length ? options.suggestedAnswers : undefined;
  const questions = category === "needs-input" && options.questions?.length ? options.questions : undefined;
  const context = category === "needs-input" && options.context ? options.context : undefined;
  const answerUserMessageIds =
    context && isLeaderSession && options.answerUserMessageIds?.length ? options.answerUserMessageIds : undefined;
  const defaultAnswer = category === "needs-input" && !questions ? options.defaultAnswer : undefined;
  const proceedAt =
    defaultAnswer || questions?.some((question) => question.defaultAnswer)
      ? timestamp + (options.proceedAfterMs ?? DEFAULT_PROCEED_AFTER_MS)
      : undefined;

  const existingNeedsInput =
    category === "needs-input"
      ? findExactActiveNeedsInputNotification(
          session,
          summary,
          context,
          suggestedAnswers,
          questions,
          defaultAnswer,
          proceedAt,
          candidateThreadRoute,
          timestamp,
        )
      : null;
  if (existingNeedsInput) {
    const editedMessages: number[] = [];
    // A retried prompt with context keeps its own context message as the anchor.
    if (anchor && anchorIndex !== undefined && !existingNeedsInput.contextMessageId) {
      editedMessages.push(anchorIndex);
      maybeReanchorReusedNotification(existingNeedsInput, anchor, candidateThreadRoute);
      (anchor.message as Record<string, unknown>).notification = withThreadRoute(
        buildAnchoredNotification(existingNeedsInput),
        candidateThreadRoute,
      );
      editedMessages.push(...markSatisfiedThreadOutcomeReminders(session, existingNeedsInput, anchorIndex));
      deps.broadcastToBrowsers?.(session, {
        type: "notification_anchored",
        messageId: anchor.id,
        notification: withThreadRoute(buildAnchoredNotification(existingNeedsInput), candidateThreadRoute),
      } as BrowserIncomingMessage);
    }
    touchNotificationStatus(session);
    deps.broadcastToBrowsers?.(session, buildNotificationUpdateMessage(session));
    deps.persistSession(session, editedMessages);
    return {
      ok: true,
      anchoredMessageId: existingNeedsInput.messageId ?? null,
      notificationId: existingNeedsInput.id,
      reused: true,
    };
  }

  let createdFallbackMessage: BrowserIncomingMessage | null = null;
  let createdContextMessage: Extract<BrowserIncomingMessage, { type: "assistant" }> | null = null;
  let threadRoute: ThreadRouteMetadata | undefined;
  const nextNotificationCounter = Number.isInteger(session.notificationCounter) ? session.notificationCounter + 1 : 1;
  session.notificationCounter = nextNotificationCounter;
  const notificationId = `n-${nextNotificationCounter}`;

  // Outcome reminders answered by this prompt sit after the latest decision source, which precedes
  // a newly written context message.
  const reminderAnchorIndex = anchorIndex;
  if (context) {
    threadRoute =
      preferredThreadRoute ??
      resolveConsistentNotificationThreadRoute(session.messageHistory, anchorIndex, notificationId);
    createdContextMessage = buildNeedsInputContextMessage(session, {
      context,
      notificationId,
      timestamp,
      leaderRoute: isLeaderSession ? threadRoute : null,
      answerUserMessageIds,
    });
    session.messageHistory.push(createdContextMessage);
    anchorIndex = session.messageHistory.length - 1;
    anchor = getNotificationAnchor(createdContextMessage);
  } else if (!anchor && isLeaderSession && category === "needs-input" && !deps.isHerdedWorkerSession?.(session)) {
    createdFallbackMessage = {
      type: "leader_user_message",
      id: `leader-needs-input-${timestamp}-${session.messageHistory.length}`,
      content: `Needs input: ${summary}`,
      timestamp,
    };
    session.messageHistory.push(createdFallbackMessage);
    anchorIndex = session.messageHistory.length - 1;
    anchor = getNotificationAnchor(createdFallbackMessage);
  }

  const anchoredMessageId = anchor?.id ?? null;
  threadRoute ??=
    preferredThreadRoute ??
    resolveConsistentNotificationThreadRoute(session.messageHistory, anchorIndex, notificationId);
  const questionOnly = category === "needs-input";
  if (createdFallbackMessage) {
    createdFallbackMessage.threadKey = threadRoute.threadKey;
    if (threadRoute.questId) createdFallbackMessage.questId = threadRoute.questId;
    if (threadRoute.threadRefs?.length) createdFallbackMessage.threadRefs = threadRoute.threadRefs;
  }
  const anchoredNotification = withThreadRoute(
    {
      id: notificationId,
      category,
      timestamp,
      summary,
      ...(questionOnly ? { questionOnly } : {}),
      ...(suggestedAnswers ? { suggestedAnswers } : {}),
      ...(questions ? { questions } : {}),
    },
    threadRoute,
  );

  const notif: SessionNotification = withThreadRoute(
    {
      id: notificationId,
      category,
      summary,
      ...(questionOnly ? { questionOnly } : {}),
      ...(createdContextMessage ? { contextMessageId: createdContextMessage.message.id } : {}),
      ...(suggestedAnswers ? { suggestedAnswers } : {}),
      ...(questions ? { questions } : {}),
      ...(defaultAnswer ? { defaultAnswer } : {}),
      ...(proceedAt !== undefined ? { proceedAt } : {}),
      timestamp,
      messageId: anchoredMessageId,
      done: false,
    },
    threadRoute,
  );
  if (category === "needs-input" && !deps.isHerdedWorkerSession?.(session)) notif.ringDue = true;
  if (options.replacing) carryQuestionState(options.replacing, notif);
  // When it goes ahead, if it still may: not once the user held it or work already went ahead.
  const pendingProceedAt =
    notif.proceedHeldAt === undefined && notif.proceededAt === undefined ? notif.proceedAt : undefined;
  // An ordinary session is one tab; a leader's tabs are its threads.
  const alertThreadKey = isLeaderSession ? threadRoute.threadKey : undefined;
  const resultWasUnread = category === "review" && hasUnreadResult(session, alertThreadKey ?? null);
  session.notifications.push(notif);
  const editedMessages: number[] = [];
  if (notif.category === "needs-input") {
    surfaceCreatedNeedsInputThreadTab(session, threadRoute, timestamp, deps);
    editedMessages.push(...markSatisfiedThreadOutcomeReminders(session, notif, reminderAnchorIndex));
    if (isLeaderSession && !deps.isHerdedWorkerSession?.(session)) passOnLeaderQuestion(session.id);
  } else if (notif.category === "review" && !options.suppressThreadTabPromotion) {
    deps.promoteLeaderThreadTabForAttention?.(session.id, threadRoute.threadKey, timestamp, "review");
  }
  touchNotificationStatus(session);

  if (createdContextMessage) deps.broadcastToBrowsers?.(session, createdContextMessage);

  if (deps.isHerdedWorkerSession?.(session)) {
    if (category === "needs-input") {
      deps.emitTakodeEvent?.(session.id, "notification_needs_input", {
        summary,
        notificationId: notif.id,
        messageId: anchoredMessageId,
        ...(context ? { context } : {}),
        ...(suggestedAnswers ? { suggestedAnswers } : {}),
        ...(questions ? { questions } : {}),
        ...(defaultAnswer ? { defaultAnswer } : {}),
        ...(pendingProceedAt !== undefined ? { proceedAt: pendingProceedAt } : {}),
        ...(anchorIndex !== undefined ? { msg_index: anchorIndex } : {}),
        threadKey: threadRoute.threadKey,
        ...(threadRoute.questId ? { questId: threadRoute.questId } : {}),
      });
    }
    deps.persistSession(session, editedMessages);
    return { ok: true, anchoredMessageId, notificationId: notif.id };
  }

  if (anchor) {
    (anchor.message as Record<string, unknown>).notification = anchoredNotification;
    if (anchorIndex !== undefined) editedMessages.push(anchorIndex);
  }

  if (createdFallbackMessage) deps.broadcastToBrowsers?.(session, createdFallbackMessage);

  deps.broadcastToBrowsers?.(session, buildNotificationUpdateMessage(session));
  if (category === "needs-input") announceAttentionAlert(session, "needs-input", alertThreadKey, deps);
  if (category === "review" && alertThreadKey !== undefined) {
    soundLeaderResult(session, notif, alertThreadKey, resultWasUnread, deps);
  } else if (category === "review" && !resultWasUnread) {
    announceAttentionAlert(session, "result", alertThreadKey, deps);
  }

  if (category === "needs-input" || category === "review") {
    const reason = category === "needs-input" ? "action" : "review";
    setAttention(session, reason, deps);
  }

  // A question rings the phone through `question-rings.ts`, once the user is not in Takode to see it.
  if (category === "review") {
    deps.scheduleNotification?.(session.id, "completed", summary, {
      skipReadCheck: true,
      threadKey: threadRoute.threadKey,
      ...(anchoredMessageId ? { messageId: anchoredMessageId } : {}),
    });
  }

  if (anchor) {
    deps.broadcastToBrowsers?.(session, {
      type: "notification_anchored",
      messageId: anchoredMessageId,
      notification: anchoredNotification,
    } as BrowserIncomingMessage);
  }

  deps.persistSession(session, editedMessages);
  return { ok: true, anchoredMessageId, notificationId: notif.id };
}

export function notifyUserBySessionId(
  sessions: Map<string, SessionLike>,
  sessionId: string,
  category: SessionNotification["category"],
  summary: string,
  deps: NotifyUserDeps,
  options: NotifyUserOptions = {},
): NotifyUserResult | { ok: false; error: string } {
  const session = sessions.get(sessionId);
  if (!session) return { ok: false, error: "Session not found" };
  return notifyUser(session, category, summary, deps, options);
}

type LeaderAnswerEntry = Extract<BrowserIncomingMessage, { type: "assistant" }>;

/**
 * Make a leader thread unread for each newly settled answer, because an answer
 * is what the user needs to read; a Thread Ready mark alone no longer does.
 * An answer shown in several threads is unread only in the thread it was written
 * in. A needs-input context answer is skipped: its prompt already asks for attention. So is a
 * quiet answer (`A-`): it leaves the thread's unread as it was.
 * An urgent answer (`A!`) always sounds and also sends a phone alert while it stays unread.
 * Questions the leader put in Later in the same turn stay there: these answers say so.
 */
export function recordAnswerUnreadNotifications(
  session: SessionLike,
  answers: ReadonlyArray<LeaderAnswerEntry>,
  deps: LeaderUnreadDeps,
): boolean {
  let changed = false;
  if (typeof session.generationStartedAt === "number") keepPutOffThroughTurn(session, session.generationStartedAt);
  for (const answer of answers) {
    const messageId = answer.message.id;
    if (!messageId || hasUnreadNotificationForMessage(session, messageId)) continue;
    if (!isResultAnswer(answer)) continue;
    if (isNeedsInputContextMessage(session, messageId)) continue;
    const threadKey = leaderMessageThreadKey(answer);
    const preview = answerPreview(answer);
    // A topic conversation or user thread reads by its name, not its `topic:<handle>` key.
    const label =
      threadKey === "main"
        ? "Main"
        : (topicThreadLabel(threadKey) ?? (isTopicViewKey(threadKey) ? "Thread" : threadKey));
    const timestamp = typeof answer.timestamp === "number" ? answer.timestamp : Date.now();
    const answerTo = answer.threadAnswer?.answerUserMessageIds ?? [];
    const urgent = answer.threadAnswer?.urgent === true;
    const summary = `Answer in ${label}${preview ? ` | ${preview}` : ""}`;
    const notification = addLeaderUnreadNotification(session, {
      reason: "answer",
      threadKey,
      summary,
      text: answerText(answer),
      timestamp,
      messageId,
      ...(answerTo.length ? { answerTo } : {}),
      urgent,
      deps,
    });
    if (urgent) {
      deps.scheduleUrgentResultAlert?.(session.id, preview || summary, {
        notificationId: notification.id,
        threadKey,
        messageId,
        isStillOpen: () =>
          (session.notifications ?? []).some(
            (candidate: SessionNotification) => candidate.id === notification.id && !candidate.done,
          ),
      });
    }
    deps.promoteLeaderThreadTabForAttention?.(session.id, threadKey, timestamp, "review");
    changed = true;
  }
  if (changed) publishLeaderUnread(session, deps);
  return changed;
}

/**
 * Make a completed quest's leader thread unread when its round told the user nothing yet: the
 * thread's Quest complete card then shows the result, also for work another leader handed over, which
 * this leader cannot answer for. With an answer or a report posted there in the round, the user has the
 * result, read or not, and completing it is bookkeeping (Dec 22: a quarter of all unread results were
 * completion notices, and 46 of 165 in four days turned a thread already read unread again).
 * A side quest (see findSideQuestSource) adds nothing: its result reaches
 * the user as the leader's answer to the request, which stays pending until answered.
 */
export async function recordQuestCompletionUnreadNotification(
  session: SessionLike,
  completion: { questId: string; summary: string; completedAt: number },
  deps: LeaderUnreadDeps,
): Promise<boolean> {
  // Without a resolver nothing is awaited, so the unread is recorded synchronously.
  const startedFrom = deps.resolveQuestStartedFrom ? await deps.resolveQuestStartedFrom(completion.questId) : null;
  const requests = startedFrom ? indexLeaderRequests(session.messageHistory ?? []) : null;
  if (requests && findSideQuestSource(requests, session.id, completion.questId, startedFrom ?? undefined)) {
    return false;
  }
  const threadKey = normalizeLeaderThreadKey(completion.questId);
  const alreadyRecorded = (session.notifications ?? []).some(
    (notification: SessionNotification) =>
      notification.unreadReason === "quest-complete" &&
      notification.timestamp === completion.completedAt &&
      sameThreadRoute(notification, { threadKey }),
  );
  if (alreadyRecorded) return false;
  const roundOpenedAt = deps.resolveQuestRoundOpenedAt
    ? await deps.resolveQuestRoundOpenedAt(completion.questId)
    : null;
  if (roundOpenedAt !== null && postedResultSince(session.messageHistory ?? [], threadKey, roundOpenedAt)) return false;
  const anchorIndex = findLastNotificationAnchorIndex(session, { preferredThreadRoute: { threadKey } });
  const anchor = anchorIndex !== undefined ? getNotificationAnchor(session.messageHistory[anchorIndex]) : undefined;
  addLeaderUnreadNotification(session, {
    reason: "quest-complete",
    threadKey,
    summary: completion.summary,
    text: completion.summary,
    timestamp: completion.completedAt,
    messageId: anchor?.id ?? null,
    deps,
  });
  publishLeaderUnread(session, deps);
  return true;
}

/** Whether the leader posted an answer or a report in the thread since `since`. */
function postedResultSince(history: readonly BrowserIncomingMessage[], threadKey: string, since: number): boolean {
  return history.some((entry) => {
    if (entry.type === "markdown_report") {
      return entry.timestamp >= since && normalizeLeaderThreadKey(entry.threadKey) === threadKey;
    }
    return (
      entry.type === "assistant" &&
      isResultAnswer(entry) &&
      (entry.timestamp ?? 0) >= since &&
      normalizeLeaderThreadKey(leaderMessageThreadKey(entry)) === threadKey
    );
  });
}

/**
 * Make a leader thread unread for a newly published report: a report is written for
 * the user to read, whether or not anything asked for it. Its row always stays visible
 * in a collapsed turn, so the unread points at something on screen.
 */
export function recordReportUnreadNotification(
  session: SessionLike,
  report: { id: string; threadKey: string; content: string; timestamp: number },
  deps: LeaderUnreadDeps,
): boolean {
  if (hasUnreadNotificationForMessage(session, report.id)) return false;
  const threadKey = normalizeLeaderThreadKey(report.threadKey);
  const preview = firstLinePreview(report.content);
  addLeaderUnreadNotification(session, {
    reason: "report",
    threadKey,
    text: markdownToPlainText(report.content),
    summary: `Report in ${threadKey === "main" ? "Main" : threadKey}${preview ? ` | ${preview}` : ""}`,
    timestamp: report.timestamp,
    messageId: report.id,
    deps,
  });
  deps.promoteLeaderThreadTabForAttention?.(session.id, threadKey, report.timestamp, "review");
  publishLeaderUnread(session, deps);
  return true;
}

/** A new unread result in a leader's thread: what it is, and its text (the start of it). */
export interface LeaderUnreadResult {
  leaderId: string;
  threadKey: string;
  kind: NonNullable<SessionNotification["unreadReason"]>;
  text: string;
  /** The user's requests (their leader message IDs) an answer answers, when known. */
  answerTo?: string[];
}

let unreadResultListener: ((result: LeaderUnreadResult) => void) | null = null;

/**
 * Hears every new unread result (answer, report, finished quest) in a leader's thread: the assistant
 * rewrites the thread's news line from it (Jiayi, Nov 3: the line should say what the newest
 * result is about every time one arrives).
 */
export function setLeaderUnreadResultListener(listener: ((result: LeaderUnreadResult) => void) | null): void {
  unreadResultListener = listener;
}

let questionListener: ((leaderId: string) => void) | null = null;

/**
 * Hears every new question a leader asks the user: the assistant labels what answering takes, for the
 * assistant order of the Needs attention list.
 */
export function setLeaderQuestionListener(listener: ((leaderId: string) => void) | null): void {
  questionListener = listener;
}

function passOnLeaderQuestion(leaderId: string): void {
  try {
    questionListener?.(leaderId);
  } catch (error) {
    console.warn("[notifications] Could not pass on a new question:", (error as Error).message);
  }
}

function addLeaderUnreadNotification(
  session: SessionLike,
  input: {
    reason: NonNullable<SessionNotification["unreadReason"]>;
    threadKey: string;
    summary: string;
    /** The result's own text, for the assistant's news line. */
    text: string;
    timestamp: number;
    messageId: string | null;
    answerTo?: string[];
    urgent?: boolean;
    deps: LeaderUnreadDeps;
  },
): SessionNotification {
  session.notifications ??= [];
  const nextNotificationCounter = Number.isInteger(session.notificationCounter) ? session.notificationCounter + 1 : 1;
  session.notificationCounter = nextNotificationCounter;
  const threadRoute = normalizeThreadRoute(input.threadKey) ?? { threadKey: "main" };
  const soundedBefore = hasUnreadResult(session, threadRoute.threadKey);
  const notification: SessionNotification = withThreadRoute(
    {
      id: `n-${nextNotificationCounter}`,
      category: "review" as const,
      summary: input.summary,
      timestamp: input.timestamp,
      messageId: input.messageId,
      unreadReason: input.reason,
      ...(input.answerTo ? { answerTo: [...input.answerTo] } : {}),
      ...(input.urgent ? { urgent: true as const } : {}),
      done: false,
    },
    threadRoute,
  );
  session.notifications.push(notification);
  soundLeaderResult(session, notification, threadRoute.threadKey, soundedBefore, input.deps);
  try {
    unreadResultListener?.({
      leaderId: session.id,
      threadKey: threadRoute.threadKey,
      kind: input.reason,
      text: input.text,
      ...(input.answerTo?.length ? { answerTo: [...input.answerTo] } : {}),
    });
  } catch (error) {
    console.warn("[notifications] Could not pass on a new unread result:", (error as Error).message);
  }
  return notification;
}

function publishLeaderUnread(session: SessionLike, deps: LeaderUnreadDeps): void {
  touchNotificationStatus(session);
  deps.broadcastToBrowsers?.(session, buildNotificationUpdateMessage(session));
  setAttention(session, "review", deps);
  deps.persistSession(session);
}

function hasUnreadNotificationForMessage(session: SessionLike, messageId: string): boolean {
  return (session.notifications ?? []).some(
    (notification: SessionNotification) => notification.category === "review" && notification.messageId === messageId,
  );
}

function isNeedsInputContextMessage(session: SessionLike, messageId: string): boolean {
  return (session.notifications ?? []).some(
    (notification: SessionNotification) =>
      notification.category === "needs-input" && notification.contextMessageId === messageId,
  );
}

const ANSWER_PREVIEW_MAX_CHARS = 80;

function answerPreview(answer: LeaderAnswerEntry): string {
  return firstLinePreview(answerMarkdown(answer));
}

function answerMarkdown(answer: LeaderAnswerEntry): string {
  const content = answer.message.content;
  return Array.isArray(content)
    ? content.map((block) => (block.type === "text" ? block.text : "")).join("\n")
    : String(content ?? "");
}

function answerText(answer: LeaderAnswerEntry): string {
  return markdownToPlainText(answerMarkdown(answer));
}

/** The first line of an answer or report as plain text: alerts and unread rows show it unrendered. */
function firstLinePreview(text: string): string {
  const firstLine = markdownToPlainText(text)
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .find((line) => line && !line.startsWith("{[("));
  if (!firstLine) return "";
  return firstLine.length > ANSWER_PREVIEW_MAX_CHARS
    ? `${firstLine.slice(0, ANSWER_PREVIEW_MAX_CHARS - 1).trimEnd()}…`
    : firstLine;
}

function surfaceCreatedNeedsInputThreadTab(
  session: SessionLike,
  route: ThreadRouteMetadata,
  eventAt: number,
  deps: Pick<NotifyUserDeps, "getLauncherSessionInfo" | "getLeaderThreadTabMutationPolicy">,
): void {
  const isLeader =
    session.state?.isOrchestrator === true || deps.getLauncherSessionInfo?.(session.id)?.isOrchestrator === true;
  // A topic conversation or user thread is found in the Topics or Threads menu, never as a tab.
  if (!isLeader || !shouldPersistLeaderThreadTab(route.threadKey) || isTopicViewKey(route.threadKey)) return;
  const scheduledRow = scheduledBoardRowForThread(session, route.threadKey);
  const mutationPolicy =
    deps.getLeaderThreadTabMutationPolicy?.(session.id, route.threadKey) ??
    (scheduledRow
      ? {
          inMotion: false,
          scheduled: true,
          neverStartedScheduled: isNeverStartedScheduledLeaderThreadTabRow(scheduledRow),
          completed: false,
          canClose: true,
        }
      : null);
  if (mutationPolicy?.neverStartedScheduled) return;
  const existingState = normalizeLeaderOpenThreadTabsState(session.state?.leaderOpenThreadTabs);
  const nextState = applyLeaderServerCandidateThreadTabEvent(existingState, route.threadKey, eventAt, {
    repositionExisting: true,
    allowTombstoneReopen: mutationPolicy?.scheduled !== true,
  });
  if (!nextState || nextState === existingState) return;
  session.state = { ...(session.state ?? {}), leaderOpenThreadTabs: nextState };
}

function activeNotificationThreadRoute(session: SessionLike): ThreadRouteMetadata | null {
  return normalizeThreadRoute(session.activeTurnRoute?.threadKey, session.activeTurnRoute?.questId);
}

function notificationThreadRoute(notification: SessionNotification): ThreadRouteMetadata {
  return normalizeThreadRoute(notification.threadKey, notification.questId) ?? { threadKey: "main" };
}

/** Returns where the reminders it marked are. */
function markSatisfiedThreadOutcomeReminders(
  session: SessionLike,
  notification: SessionNotification,
  anchorIndex: number | undefined,
): number[] {
  if (anchorIndex === undefined) return [];
  const marked: number[] = [];
  const notificationRoute = normalizeThreadRoute(notification.threadKey, notification.questId) ?? { threadKey: "main" };
  const anchorTimestamp = Number(session.messageHistory[anchorIndex]?.timestamp ?? 0);
  const notificationTimestamp = Number(notification.timestamp);

  for (let index = anchorIndex + 1; index < session.messageHistory.length; index += 1) {
    const entry = session.messageHistory[index] as BrowserIncomingMessage & {
      threadOutcomeReminder?: Record<string, unknown>;
    };
    if (entry.type !== "user_message") continue;
    if (entry.agentSource?.sessionId !== THREAD_OUTCOME_REMINDER_SOURCE_ID) continue;
    if (entry.threadOutcomeReminder?.status === "satisfied") continue;
    if (!sameThreadRoute(routeFromHistoryEntry(entry) ?? { threadKey: "main" }, notificationRoute)) continue;

    const reminderTimestamp = Number(entry.timestamp ?? 0);
    if (reminderTimestamp < anchorTimestamp || reminderTimestamp > notificationTimestamp) continue;
    entry.threadOutcomeReminder = {
      status: "satisfied",
      notificationId: notification.id,
      ...(notification.summary ? { notificationSummary: notification.summary } : {}),
      satisfiedAt: notificationTimestamp,
    };
    marked.push(index);
  }
  return marked;
}

function anchorMatchesThreadRoute(session: SessionLike, anchorIndex: number, route: ThreadRouteMetadata): boolean {
  const anchorRoute = routeFromHistoryEntry(session.messageHistory[anchorIndex]) ?? { threadKey: "main" };
  return sameThreadRoute(anchorRoute, route);
}

function getSortedBoardRows(session: SessionLike): BoardRow[] {
  if (!session.board?.values) return [];
  return Array.from(session.board.values() as Iterable<BoardRow>).sort((a, b) => a.createdAt - b.createdAt);
}

function getSortedCompletedBoardRows(session: SessionLike): BoardRow[] {
  if (!session.completedBoard?.values) return [];
  return Array.from(session.completedBoard.values() as Iterable<BoardRow>).sort(
    (a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0),
  );
}

/** Removes a resolved question from board rows; returns the quest IDs whose rows changed. */
function removeNotificationLinksFromBoardRows(session: SessionLike, notifId: string): string[] {
  const normalizedNotificationId = notifId.trim().toLowerCase();
  if (!/^n-\d+$/.test(normalizedNotificationId)) return [];

  const changed: string[] = [];
  const now = Date.now();
  // Active rows may leave a User Checkpoint Takode added once its last question is resolved.
  for (const row of (session.board as Map<string, BoardRow> | undefined)?.values() ?? []) {
    if (removeResolvedQuestionFromBoardRow(row, normalizedNotificationId, now)) changed.push(row.questId);
  }
  for (const row of (session.completedBoard as Map<string, BoardRow> | undefined)?.values() ?? []) {
    const links = row.waitForInput ?? [];
    const open = row.openQuestions ?? [];
    if (!links.includes(normalizedNotificationId) && !open.includes(normalizedNotificationId)) continue;
    const nextLinks = links.filter((id) => id !== normalizedNotificationId);
    const nextOpen = open.filter((id) => id !== normalizedNotificationId);
    row.waitForInput = nextLinks.length > 0 ? nextLinks : undefined;
    row.openQuestions = nextOpen.length > 0 ? nextOpen : undefined;
    changed.push(row.questId);
  }

  return changed;
}

export function markNotificationDone(
  session: SessionLike,
  notifId: string,
  done: boolean,
  deps: NotificationDoneDeps,
  options: NotificationDoneOptions = {},
): boolean {
  const notif = session.notifications.find((entry: SessionNotification) => entry.id === notifId);
  if (!notif) return false;
  if (notif.done === done) {
    if (done && notif.category === "needs-input" && !options.suppressScheduledNotificationCancel) {
      deps.cancelScheduledNotification?.(session.id, notifId);
    }
    if (done) broadcastNotificationRefresh(session, deps);
    return true;
  }
  notif.done = done;
  updateResolutionNoticeForDoneChange(notif, done, options);
  touchNotificationStatus(session);
  const changedQuestIds =
    done && notif.category === "needs-input" ? removeNotificationLinksFromBoardRows(session, notifId) : [];
  const clearedBoardWaits = changedQuestIds.length > 0;
  if (done && notif.category === "needs-input" && !options.suppressScheduledNotificationCancel) {
    deps.cancelScheduledNotification?.(session.id, notifId);
  }
  deps.broadcastToBrowsers?.(session, buildNotificationUpdateMessage(session));
  if (clearedBoardWaits) {
    deps.broadcastBoard?.(session, getSortedBoardRows(session), getSortedCompletedBoardRows(session));
    deps.invalidateLeaderThreadTabsForQuestIds?.(changedQuestIds);
  }
  if (done) clearActionAttentionIfNoNotifications(session, deps);
  deps.persistSession(session);
  return true;
}

export function markNotificationDoneBySessionId(
  sessions: Map<string, SessionLike>,
  sessionId: string,
  notifId: string,
  done: boolean,
  deps: NotificationDoneDeps,
  options: NotificationDoneOptions = {},
): boolean {
  const session = sessions.get(sessionId);
  if (!session) return false;
  return markNotificationDone(session, notifId, done, deps, options);
}

export function setNotificationMuted(
  session: SessionLike,
  notifId: string,
  muted: boolean,
  deps: NotificationMuteDeps,
): boolean {
  const notif = session.notifications.find((entry: SessionNotification) => entry.id === notifId);
  if (!notif || notif.category !== "needs-input" || notif.done) return false;
  const currentlyMuted = notif.muted === true;
  // Muting a snoozed prompt still changes it: the timed snooze becomes an indefinite mute.
  if (currentlyMuted === muted && !(muted && notif.snoozedUntil !== undefined)) {
    broadcastNotificationRefresh(session, deps);
    return true;
  }

  if (muted) {
    notif.muted = true;
    notif.mutedAt = Date.now();
    delete notif.snoozedUntil;
    delete notif.ringDue;
  } else {
    delete notif.muted;
    delete notif.mutedAt;
    delete notif.snoozedUntil;
  }

  touchNotificationStatus(session);
  deps.broadcastToBrowsers?.(session, buildNotificationUpdateMessage(session));
  if (muted) {
    clearActionAttentionIfNoNotifications(session, deps);
  } else {
    setAttention(session, "action", deps);
  }
  deps.persistSession(session);
  return true;
}

/**
 * A replacement (`--replaces`) starts where the question it replaces stands: that work went ahead on
 * its default (and so the landing block on the quests it guards, `worked-ahead.ts`), or that the user
 * asked to wait. Its own default never goes ahead in either case.
 */
export function carryQuestionState(old: SessionNotification, replacement: SessionNotification): void {
  replacement.replaces = old.id;
  // The same decision asked more simply: it doesn't ring again when the user already saw or heard of it.
  if (!old.ringDue) delete replacement.ringDue;
  if (old.proceededAt !== undefined) {
    replacement.proceededAt = old.proceededAt;
    replacement.proceedAt ??= old.proceedAt;
    if (old.guardedQuestIds?.length) replacement.guardedQuestIds = [...old.guardedQuestIds];
  }
  if (old.proceedHeldAt !== undefined) {
    replacement.proceedHeldAt = old.proceedHeldAt;
    if (old.proceedHeldBy) replacement.proceedHeldBy = old.proceedHeldBy;
    replacement.proceedAt ??= old.proceedAt;
  }
}

/**
 * Wait for me: the user wants to answer a question with a default answer themselves, so its asker does
 * not go ahead at `proceedAt`, or, once it went ahead, stops (the caller tells the asker and the worker).
 * Returns false when there is no such open question.
 */
export function holdNotificationProceed(
  session: SessionLike,
  notifId: string,
  deps: NotificationMuteDeps,
  by: "user" | "reply" = "user",
): boolean {
  const notif = session.notifications.find((entry: SessionNotification) => entry.id === notifId);
  if (!notif || notif.category !== "needs-input" || notif.done || notif.proceedAt === undefined) return false;
  if (notif.proceedHeldAt !== undefined) return true;
  notif.proceedHeldAt = Date.now();
  notif.proceedHeldBy = by;
  touchNotificationStatus(session);
  deps.broadcastToBrowsers?.(session, buildNotificationUpdateMessage(session));
  deps.persistSession(session);
  return true;
}

/**
 * Records that the asker was told to go ahead with a question's default answers. The question stays
 * open; with `releaseCheckpoint` (every question on the card has a default) it no longer holds a User
 * Checkpoint Takode added. Returns the quest IDs whose rows changed.
 */
export function markNotificationProceeded(
  session: SessionLike,
  notif: SessionNotification,
  now: number,
  deps: NotificationDoneDeps,
  options: { releaseCheckpoint: boolean; guardedQuestIds: string[] },
): string[] {
  notif.proceededAt = now;
  if (options.guardedQuestIds.length > 0) notif.guardedQuestIds = options.guardedQuestIds;
  touchNotificationStatus(session);
  const changed: string[] = [];
  for (const row of options.releaseCheckpoint
    ? ((session.board as Map<string, BoardRow> | undefined)?.values() ?? [])
    : []) {
    if (releaseQuestionLinkFromBoardRow(row, notif.id, now)) changed.push(row.questId);
  }
  deps.broadcastToBrowsers?.(session, buildNotificationUpdateMessage(session));
  if (changed.length > 0) {
    deps.broadcastBoard?.(session, getSortedBoardRows(session), getSortedCompletedBoardRows(session));
    deps.invalidateLeaderThreadTabsForQuestIds?.(changed);
  }
  deps.persistSession(session);
  return changed;
}

export function setNotificationMutedBySessionId(
  sessions: Map<string, SessionLike>,
  sessionId: string,
  notifId: string,
  muted: boolean,
  deps: NotificationMuteDeps,
): boolean {
  const session = sessions.get(sessionId);
  if (!session) return false;
  return setNotificationMuted(session, notifId, muted, deps);
}

/**
 * "Remind me later": mute an unresolved needs-input prompt until `until`. Snoozing is not an answer, so the
 * prompt stays unresolved and the asking agent keeps waiting. A still-pending phone alert is cancelled so
 * nothing reaches the phone while snoozed; `wakeDueSnoozedNotifications` alerts again when the time comes.
 */
export function snoozeNotification(
  session: SessionLike,
  notifId: string,
  until: number,
  deps: NotificationMuteDeps & Pick<NotificationDoneDeps, "cancelScheduledNotification">,
): boolean {
  const notif = session.notifications.find((entry: SessionNotification) => entry.id === notifId);
  if (!notif || notif.category !== "needs-input" || notif.done) return false;
  notif.muted = true;
  notif.mutedAt = Date.now();
  notif.snoozedUntil = until;
  delete notif.ringDue;
  deps.cancelScheduledNotification?.(session.id, notifId);
  touchNotificationStatus(session);
  deps.broadcastToBrowsers?.(session, buildNotificationUpdateMessage(session));
  clearActionAttentionIfNoNotifications(session, deps);
  deps.persistSession(session);
  return true;
}

/**
 * Return every snoozed prompt whose time has come to the active queue and alert for it as if it were newly
 * created: attention, thread-tab surfacing and a phone alert. Snooze times are persisted, so prompts that
 * came due while the server was down wake on the first sweep after restart. Archived sessions stay snoozed.
 */
export function wakeDueSnoozedNotifications(
  sessions: Iterable<SessionLike>,
  now: number,
  deps: NotifyUserDeps,
): number {
  let woken = 0;
  for (const session of sessions) {
    if (deps.getLauncherSessionInfo?.(session.id)?.archived) continue;
    const due = (session.notifications ?? []).filter(
      (notif: SessionNotification) =>
        notif.category === "needs-input" &&
        !notif.done &&
        notif.snoozedUntil !== undefined &&
        notif.snoozedUntil <= now,
    );
    if (due.length === 0) continue;
    for (const notif of due) {
      delete notif.muted;
      delete notif.mutedAt;
      delete notif.snoozedUntil;
      surfaceCreatedNeedsInputThreadTab(session, notificationThreadRoute(notif), now, deps);
    }
    touchNotificationStatus(session);
    deps.broadcastToBrowsers?.(session, buildNotificationUpdateMessage(session));
    if (!deps.isHerdedWorkerSession?.(session)) {
      setAttention(session, "action", deps);
      for (const notif of due) {
        deps.scheduleNotification?.(session.id, "question", notif.summary ?? "Needs input", {
          alarm: true,
          skipReadCheck: true,
          notificationId: notif.id,
          threadKey: notificationThreadRoute(notif).threadKey,
          ...(notif.messageId ? { messageId: notif.messageId } : {}),
        });
      }
    }
    deps.persistSession(session);
    woken += due.length;
  }
  return woken;
}

/**
 * The user's browser showed them a question: its phone ring is no longer due. Returns false when there
 * is no such open question.
 */
export function markQuestionSeen(
  session: SessionLike,
  notifId: string,
  deps: Pick<PersistNotificationDeps, "persistSession">,
): boolean {
  const notif = session.notifications.find((entry: SessionNotification) => entry.id === notifId);
  if (!notif || notif.category !== "needs-input" || notif.done) return false;
  if (!notif.ringDue) return true;
  delete notif.ringDue;
  deps.persistSession(session);
  return true;
}

/**
 * After the user put something in Later or brought it back: updates the `later` flag of what waits there and
 * what browsers show of it.
 */
export function refreshPutOffItems(session: SessionLike, deps: BrowserNotificationDeps): void {
  const waiting = (category: SessionNotification["category"]) =>
    session.notifications.filter(
      (n: SessionNotification) => n.category === category && !n.done && !isQuietNotification(n),
    ).length;
  const questions = waiting("needs-input");
  const results = waiting("review");
  if (!syncPutOffItems(session)) return;
  touchNotificationStatus(session);
  deps.broadcastToBrowsers?.(session, buildNotificationUpdateMessage(session));
  const attentionDeps = { persistSession: () => {}, ...deps };
  if (waiting("needs-input") > questions) setAttention(session, "action", attentionDeps);
  else if (waiting("review") > results) setAttention(session, "review", attentionDeps);
  else clearActionAttentionIfNoNotifications(session, deps);
}

/**
 * Every open needs-input question waiting for the user, not muted, snoozed or in Later: the app-icon
 * badge, phone rings and follow-up reminders. `isAddressedToUser` leaves out sessions the global attention list leaves out: archived
 * ones, and herded workers, whose questions are for their leader.
 */
export function listWaitingUserQuestions(
  sessions: Iterable<SessionLike>,
  isAddressedToUser: (sessionId: string) => boolean,
): Array<{
  key: string;
  sessionId: string;
  questId?: string;
  askedAt: number;
  subject: PhoneAlertSubject;
  notification: SessionNotification;
}> {
  const waiting = [];
  for (const session of sessions) {
    if (!isAddressedToUser(session.id)) continue;
    for (const notif of (session.notifications ?? []) as SessionNotification[]) {
      if (notif.category !== "needs-input" || notif.done || isQuietNotification(notif)) continue;
      waiting.push({
        key: `${session.id}:${notif.id}`,
        sessionId: session.id as string,
        questId: notif.questId,
        askedAt: notif.timestamp,
        subject: { kind: "question" as const, sessionId: session.id as string, notificationId: notif.id },
        notification: notif,
      });
    }
  }
  return waiting;
}

export function markAllNotificationsDone(
  session: SessionLike,
  done: boolean,
  deps: NotificationDoneDeps,
  options: NotificationDoneOptions = {},
): number {
  let count = 0;
  const changedQuestIds: string[] = [];
  for (const notif of session.notifications) {
    if (notif.done === done) continue;
    notif.done = done;
    updateResolutionNoticeForDoneChange(notif, done, options);
    if (done && notif.category === "needs-input") {
      changedQuestIds.push(...removeNotificationLinksFromBoardRows(session, notif.id));
      if (!options.suppressScheduledNotificationCancel) {
        deps.cancelScheduledNotification?.(session.id, notif.id);
      }
    }
    count += 1;
  }
  if (count > 0) {
    touchNotificationStatus(session);
    deps.broadcastToBrowsers?.(session, buildNotificationUpdateMessage(session));
    if (changedQuestIds.length > 0) {
      deps.broadcastBoard?.(session, getSortedBoardRows(session), getSortedCompletedBoardRows(session));
      deps.invalidateLeaderThreadTabsForQuestIds?.([...new Set(changedQuestIds)]);
    }
    if (done) clearActionAttentionIfNoNotifications(session, deps);
    deps.persistSession(session);
  } else if (done) {
    broadcastNotificationRefresh(session, deps);
  }
  return count;
}

/**
 * Replying in a thread reads it, as in Slack: sending a message or answering a question there marks
 * the leader's unread results in that thread (answers, reports, finished quests) read, when they
 * came before the reply. Results the leader writes after it stay unread. Returns how many it read.
 */
export function readThreadOnReply(
  session: SessionLike,
  threadKey: string,
  repliedAt: number,
  deps: PersistNotificationDeps,
): number {
  const thread = normalizeThreadTarget(threadKey)?.threadKey;
  if (!thread) return 0;
  let count = 0;
  for (const notif of session.notifications as SessionNotification[]) {
    if (notif.done || notif.category !== "review" || notif.timestamp > repliedAt) continue;
    if (notificationOwnerThreadKey(notif) !== thread) continue;
    notif.done = true;
    updateResolutionNoticeForDoneChange(notif, true, {});
    count += 1;
  }
  if (count === 0) return 0;
  touchNotificationStatus(session);
  deps.broadcastToBrowsers?.(session, buildNotificationUpdateMessage(session));
  clearActionAttentionIfNoNotifications(session, deps);
  deps.persistSession(session);
  return count;
}

/** The thread a notification belongs to: its thread, else its quest's, else Main. */
function notificationOwnerThreadKey(notif: Pick<SessionNotification, "threadKey" | "questId">): string {
  const target = normalizeThreadTarget(notif.threadKey?.trim() || notif.questId || "");
  return target?.threadKey ?? "main";
}

export function markAllNotificationsDoneBySessionId(
  sessions: Map<string, SessionLike>,
  sessionId: string,
  done: boolean,
  deps: NotificationDoneDeps,
  options: NotificationDoneOptions = {},
): number {
  const session = sessions.get(sessionId);
  if (!session) return -1;
  return markAllNotificationsDone(session, done, deps, options);
}

export function clearActionAttentionIfNoNotifications(session: SessionLike, deps: BrowserNotificationDeps): void {
  if (session.pendingPermissions.size > 0) return;
  const hasOpenNeedsInput = session.notifications.some(
    (notif: SessionNotification) => !notif.done && !isQuietNotification(notif) && notif.category === "needs-input",
  );
  if (!hasOpenNeedsInput && session.attentionReason === "action") {
    session.attentionReason = null;
  }
}

function findLastNotificationAnchorIndex(
  session: SessionLike,
  options: {
    preferredThreadRoute?: ThreadRouteMetadata | null;
    preferVisibleTextAnchor?: boolean;
  } = {},
): number | undefined {
  if (options.preferVisibleTextAnchor) {
    let latestToolAnchor: number | undefined;
    for (let i = session.messageHistory.length - 1; i >= 0; i--) {
      const entry = session.messageHistory[i] as BrowserIncomingMessage;
      if (entry.codexSubagent != null) continue;
      // Attached requests keep their original owner, but still start a new
      // decision context in this view. Never borrow prose from an older ask.
      if (
        entry.type === "user_message" &&
        entry.agentSource == null &&
        (!options.preferredThreadRoute ||
          leaderResponseMessageIsAssociatedWithThread(entry, options.preferredThreadRoute.threadKey))
      )
        break;
      if (!getNotificationAnchor(entry)) continue;
      if (options.preferredThreadRoute && !anchorMatchesThreadRoute(session, i, options.preferredThreadRoute)) {
        continue;
      }
      latestToolAnchor ??= i;
      if (isVisibleNotificationAnchor(entry)) return i;
    }
    return latestToolAnchor;
  }
  for (let i = session.messageHistory.length - 1; i >= 0; i--) {
    if (!getNotificationAnchor(session.messageHistory[i])) continue;
    if (options.preferredThreadRoute && !anchorMatchesThreadRoute(session, i, options.preferredThreadRoute)) {
      continue;
    }
    return i;
  }
  return undefined;
}

function isVisibleNotificationAnchor(entry: BrowserIncomingMessage | undefined): boolean {
  const anchor = getNotificationAnchor(entry);
  if (!anchor) return false;
  if (anchor.message.type === "leader_user_message") return hasNonEmptyText(anchor.message.content);
  return anchor.message.message.content.some((block) => block.type === "text" && hasNonEmptyText(block.text));
}

function hasNonEmptyText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function findExactActiveNeedsInputNotification(
  session: SessionLike,
  summary: string,
  context: string | undefined,
  suggestedAnswers: string[] | undefined,
  questions: NeedsInputNotificationQuestion[] | undefined,
  defaultAnswer: string | undefined,
  proceedAt: number | undefined,
  threadRoute: ThreadRouteMetadata,
  timestamp: number,
): SessionNotification | null {
  // A retry asking for another wait (`--proceed-after`) is a new question, not a retry.
  const wait = (at: number | undefined, askedAt: number) => (at === undefined ? undefined : at - askedAt);
  return (
    (session.notifications ?? []).find((notification: SessionNotification) => {
      if (notification.category !== "needs-input" || notification.done || notification.muted) return false;
      if (timestamp - notification.timestamp > EXACT_NEEDS_INPUT_RETRY_DEDUPE_WINDOW_MS) return false;
      if (notification.summary !== summary || !notification.questionOnly) return false;
      if (wait(notification.proceedAt, notification.timestamp) !== wait(proceedAt, timestamp)) return false;
      const notificationRoute = normalizeThreadRoute(notification.threadKey, notification.questId) ?? {
        threadKey: "main",
      };
      if (!sameThreadRoute(notificationRoute, threadRoute)) return false;
      return (
        stringArraysEqual(notification.suggestedAnswers, suggestedAnswers) &&
        notification.defaultAnswer === defaultAnswer &&
        questionsEqual(notification.questions, questions) &&
        notificationContextText(session, notification) === context
      );
    }) ?? null
  );
}

function notificationContextText(session: SessionLike, notification: SessionNotification): string | undefined {
  if (!notification.contextMessageId) return undefined;
  const entry = (session.messageHistory as BrowserIncomingMessage[]).findLast(
    (message) => message.type === "assistant" && message.message.id === notification.contextMessageId,
  );
  if (entry?.type !== "assistant") return undefined;
  return entry.message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");
}

/**
 * The context is a real root assistant message so the feed renders it as ordinary full-size text, with the
 * usual selection, Comment and copy behavior, and the card anchors to it. For leaders it carries the
 * notification's thread route, and naming answered messages makes it an explicit answer that the normal
 * turn-end settlement validates exactly like a `[thread:...:A:uN]` message.
 */
function buildNeedsInputContextMessage(
  session: SessionLike,
  options: {
    context: string;
    notificationId: string;
    timestamp: number;
    leaderRoute: ThreadRouteMetadata | null;
    answerUserMessageIds?: string[];
  },
): Extract<BrowserIncomingMessage, { type: "assistant" }> {
  const message: Extract<BrowserIncomingMessage, { type: "assistant" }> = {
    type: "assistant",
    message: {
      id: needsInputContextMessageId(options.notificationId),
      type: "message",
      role: "assistant",
      model: session.state?.model || "",
      content: [{ type: "text", text: options.context }],
      stop_reason: null,
      usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    },
    parent_tool_use_id: null,
    timestamp: options.timestamp,
    uuid: randomUUID(),
  };
  if (!options.leaderRoute) return message;
  const observedHistoryLength = options.answerUserMessageIds ? leaderTurnObservedHistoryLength(session) : undefined;
  return {
    ...withThreadRoute(message, options.leaderRoute),
    ...(options.answerUserMessageIds
      ? {
          leaderThreadRole: "answer" as const,
          leaderAnswerUserMessageIds: [...options.answerUserMessageIds],
          ...(observedHistoryLength !== undefined ? { leaderAnswerObservedHistoryLength: observedHistoryLength } : {}),
        }
      : { leaderThreadRole: "commentary" as const }),
  };
}

function stringArraysEqual(left: string[] | undefined, right: string[] | undefined): boolean {
  const normalizedLeft = left ?? [];
  const normalizedRight = right ?? [];
  if (normalizedLeft.length !== normalizedRight.length) return false;
  return normalizedLeft.every((value, index) => value === normalizedRight[index]);
}

function questionsEqual(
  left: NeedsInputNotificationQuestion[] | undefined,
  right: NeedsInputNotificationQuestion[] | undefined,
): boolean {
  const normalizedLeft = left ?? [];
  const normalizedRight = right ?? [];
  if (normalizedLeft.length !== normalizedRight.length) return false;
  return normalizedLeft.every((leftQuestion, index) => {
    const rightQuestion = normalizedRight[index];
    if (!rightQuestion || leftQuestion.prompt !== rightQuestion.prompt) return false;
    return (
      stringArraysEqual(leftQuestion.suggestedAnswers, rightQuestion.suggestedAnswers) &&
      leftQuestion.defaultAnswer === rightQuestion.defaultAnswer
    );
  });
}

function buildAnchoredNotification(notification: SessionNotification): Omit<SessionNotification, "messageId" | "done"> {
  return {
    id: notification.id,
    category: notification.category,
    timestamp: notification.timestamp,
    ...(notification.summary ? { summary: notification.summary } : {}),
    ...(notification.body ? { body: notification.body } : {}),
    ...(notification.questionOnly ? { questionOnly: true } : {}),
    ...(notification.suggestedAnswers ? { suggestedAnswers: notification.suggestedAnswers } : {}),
    ...(notification.questions ? { questions: notification.questions } : {}),
  };
}

function maybeReanchorReusedNotification(
  notification: SessionNotification,
  anchor: { id: string; message: Extract<BrowserIncomingMessage, { type: "assistant" | "leader_user_message" }> },
  threadRoute: ThreadRouteMetadata,
): void {
  if (notification.messageId === anchor.id) return;
  notification.messageId = anchor.id;
  notification.threadKey = threadRoute.threadKey;
  if (threadRoute.questId) notification.questId = threadRoute.questId;
  else delete notification.questId;
  if (threadRoute.threadRefs?.length) notification.threadRefs = threadRoute.threadRefs;
  else delete notification.threadRefs;
}

function getNotificationAnchor(entry: BrowserIncomingMessage | undefined):
  | {
      id: string;
      message: Extract<BrowserIncomingMessage, { type: "assistant" | "leader_user_message" }>;
    }
  | undefined {
  if (!entry) return undefined;
  if (entry.type === "assistant" && entry.parent_tool_use_id == null && entry.message?.id) {
    return { id: entry.message.id, message: entry };
  }
  if (entry.type === "leader_user_message" && entry.id) {
    return { id: entry.id, message: entry };
  }
  return undefined;
}

function updateResolutionNoticeForDoneChange(
  notification: SessionNotification,
  done: boolean,
  options: NotificationDoneOptions,
): void {
  if (done) notification.doneAt = Date.now();
  else delete notification.doneAt;
  if (done && options.byUser) notification.userDoneAt = notification.doneAt;
  if (notification.category !== "needs-input") return;
  if (!done) {
    delete notification.resolutionNotice;
    return;
  }
  if (!options.resolutionNotice) return;
  const resolvedAt = Date.now();
  notification.resolutionNotice = {
    status: options.resolutionNotice,
    source: options.resolutionNoticeSource ?? "manual",
    resolvedAt,
    ...(options.resolutionNotice === "delivered" ? { deliveredAt: resolvedAt } : {}),
  };
}
