import type { BrowserIncomingMessage, SessionNotification, ThreadRef } from "../session-types.js";
import { isRootAgentHistoryMessage } from "../root-agent-feed-message.js";
import { isActualHumanUserMessage } from "../user-message-classification.js";
import {
  buildLeaderThreadResponseState,
  buildLeaderThreadResponseStates,
  leaderResponseThreadKeyForUserMessage,
  pendingLeaderAnswerInputsForThread,
  type LeaderThreadResponseSession,
} from "../leader-thread-response.js";
import {
  routeFromHistoryEntry,
  routeKey,
  threadRouteForTarget,
  type ThreadRouteMetadata,
} from "../thread-routing-metadata.js";
import {
  THREAD_OUTCOME_REMINDER_SOURCE_ID,
  THREAD_OUTCOME_REMINDER_SOURCE_LABEL,
} from "../../shared/thread-outcome-reminder.js";
import {
  buildFoldedResultReminderContent,
  buildThreadRoutingReminderContent,
  isLeaderAnswerRouteDiagnostic,
  THREAD_ROUTING_REMINDER_SOURCE_ID,
  THREAD_ROUTING_REMINDER_SOURCE_LABEL,
  type LeaderAnswerRouteDiagnostic,
} from "../../shared/thread-routing-reminder.js";
import type { LeaderThreadStatus } from "../../shared/thread-status-marker.js";
import { isCanonicalLeaderUserMessageId } from "../leader-user-message-id.js";
import type {
  LeaderThreadOutcomeReminderGuard,
  LeaderThreadOutcomeReminderGuardTarget,
} from "../leader-thread-response-types.js";
import {
  clearLeaderReadyStatusesBlockedByNeedsInput,
  hasUnresolvedLeaderNeedsInputForThread,
  owedSideQuestsForThread,
  restoreLeaderThreadStatus,
} from "./thread-routing-reminder.js";
import { threadAddress } from "../../shared/topic-thread-key.js";
import { findFoldedResults } from "./folded-result-check.js";

export const THREAD_RESPONSE_REMINDER_SOURCE_ID = THREAD_OUTCOME_REMINDER_SOURCE_ID;
export const THREAD_RESPONSE_REMINDER_SOURCE_LABEL = THREAD_OUTCOME_REMINDER_SOURCE_LABEL;

type LeaderThreadOutcomeSession = {
  id: string;
  messageHistory: BrowserIncomingMessage[];
  pendingCodexInputs?: LeaderThreadResponseSession["pendingCodexInputs"];
  notifications?: SessionNotification[];
  /** The leader's active work board, for the side quests a thread waits for. */
  board?: ReadonlyMap<string, { questId: string; createdAt: number }>;
  state?: { leaderThreadStatuses?: Record<string, LeaderThreadStatus> };
  leaderThreadStatusesBeforeActivity?: Record<string, LeaderThreadStatus>;
  completedBoard?: ReadonlyMap<string, { completedAt?: number }>;
  leaderThreadOutcomeValidatedHistoryLength?: number;
  pendingLeaderRejectedReadyThreadKeys?: string[];
  /** User messages a later turn was still to answer when the window holding them was checked. */
  leaderThreadOutcomeDeferredUserMessageIndexes?: number[];
  /** Reminders held until the session is idle, oldest first (see `reminderWouldWait`). */
  heldLeaderThreadOutcomeReminders?: LeaderThreadOutcomeReminderGuard[];
};

export type LeaderThreadOutcomeTurnSource = "user" | "leader" | "system" | "unknown";

export type LeaderThreadOutcomeValidationResult =
  | { checked: false; reason: "not_leader" | "system_turn" | "no_new_history" }
  | { checked: true; missing: string[]; injected: boolean };

export interface LeaderThreadOutcomeValidationDeps {
  isLeaderSession: (sessionId: string) => boolean;
  getTurnSource?: (session: LeaderThreadOutcomeSession) => LeaderThreadOutcomeTurnSource;
  injectUserMessage: (
    sessionId: string,
    content: string,
    agentSource: { sessionId: string; sessionLabel?: string },
    threadRoute?: ThreadRouteMetadata,
    options?: { leaderThreadOutcomeReminderGuard?: LeaderThreadOutcomeReminderGuard },
  ) => "sent" | "queued" | "dropped" | "no_session";
  persistSession?: (session: LeaderThreadOutcomeSession) => void;
  /**
   * Whether a reminder sent now would wait behind prompts in a queue Takode cannot re-check,
   * as Claude's input does while Claude still has prompts to run. Such a reminder could reach
   * the leader after the turns ahead of it answered what it asks for, so it is held instead and
   * re-checked when the session is idle.
   */
  reminderWouldWait?: (session: LeaderThreadOutcomeSession) => boolean;
}

type TouchedThread = {
  route: ThreadRouteMetadata;
  key: string;
  earliestTimestamp: number;
  latestTimestamp: number;
  latestIndex: number;
  textEvents: Array<{ text: string; timestamp: number }>;
  rejectedAnswerObserved: boolean;
  /** When the leader last posted an answer or result in this thread, in the checked history. */
  answeredAt?: number;
  /** When it last started work for this thread (a dispatch, a message to a worker, a board change). */
  startedWorkAt?: number;
};

type FreshOutcomeKind = "waiting" | "ready" | "needs-input" | "review";

const BLOCKING_PROMPT_PATTERNS = [
  /^\s*(?:#{1,6}\s*)?(?:\*\*)?Proposed quest(?:\*\*)?\s*:?\s*$/im,
  /^\s*(?:\*\*)?Please confirm or correct\.?(?:\*\*)?\s*$/im,
  /^\s*(?:#{1,6}\s*)?(?:\*\*)?Decision needed(?:\*\*)?\s*:?/im,
];

type LeaderThreadOutcomeValidationOptions = {
  rejectedReadyThreadKeys?: string[];
  /**
   * History indexes of user messages a turn that has not run yet will answer (Claude queued
   * them behind the turn that just ended). They are checked with that turn instead.
   */
  awaitingUserMessageIndexes?: number[];
};

/**
 * Check the leader output since the last check at a completed turn and remind the leader of
 * what it still owes; once the session is idle, also send a reminder held while it was busy.
 */
export function validateLeaderThreadOutcomes(
  session: LeaderThreadOutcomeSession,
  deps: LeaderThreadOutcomeValidationDeps,
  options: LeaderThreadOutcomeValidationOptions = {},
): LeaderThreadOutcomeValidationResult {
  const result = checkLeaderThreadOutcomes(session, deps, options);
  if (!deps.reminderWouldWait?.(session)) deliverHeldReminder(session, deps);
  return result;
}

function checkLeaderThreadOutcomes(
  session: LeaderThreadOutcomeSession,
  deps: LeaderThreadOutcomeValidationDeps,
  options: LeaderThreadOutcomeValidationOptions,
): LeaderThreadOutcomeValidationResult {
  if (!deps.isLeaderSession(session.id)) return { checked: false, reason: "not_leader" };

  const history = session.messageHistory ?? [];
  const clearedBlockedReady = clearLeaderReadyStatusesBlockedByNeedsInput({
    id: session.id,
    notifications: session.notifications,
    state: session.state ?? {},
  });
  const startIndex = clampHistoryIndex(session.leaderThreadOutcomeValidatedHistoryLength, history.length);
  if (startIndex >= history.length) {
    if (clearedBlockedReady) deps.persistSession?.(session);
    return { checked: false, reason: "no_new_history" };
  }
  // Messages a later turn answers wait for its check; ones that waited before are checked now.
  const awaiting = new Set(options.awaitingUserMessageIndexes ?? []);
  const carried = session.leaderThreadOutcomeDeferredUserMessageIndexes ?? [];
  session.leaderThreadOutcomeDeferredUserMessageIndexes = [...awaiting];
  if (deps.getTurnSource?.(session) === "system") {
    // System-triggered turns must not inject routing reminders, but a semantic
    // rejection recovered from an earlier normal turn still needs the next
    // normal validation boundary. Keep that exact row unconsumed instead of
    // silently losing its actionable diagnostic during recovery/preload work.
    session.leaderThreadOutcomeDeferredUserMessageIndexes = [...new Set([...carried, ...awaiting])];
    const deferredAnswerRouteRejection = findPersistedAnswerRouteRejection(history, startIndex);
    session.leaderThreadOutcomeValidatedHistoryLength = deferredAnswerRouteRejection?.historyIndex ?? history.length;
    deps.persistSession?.(session);
    return { checked: false, reason: "system_turn" };
  }

  const deferredRejectedReadyThreadKeys = normalizedRejectedReadyThreadKeys(
    session.pendingLeaderRejectedReadyThreadKeys,
  );
  const rejectedReadyThreadKeys = normalizedRejectedReadyThreadKeys([
    ...(options.rejectedReadyThreadKeys ?? []),
    ...deferredRejectedReadyThreadKeys,
  ]);
  // A thread with a message a later turn answers is checked with that turn, not before it.
  const awaitingThreads = new Set(
    [...awaiting].flatMap((index) => {
      const entry = history[index];
      const threadKey = entry && isActualHumanUserMessage(entry) ? leaderResponseThreadKeyForUserMessage(entry) : null;
      return threadKey ? [routeKey(threadRouteForTarget(threadKey))] : [];
    }),
  );
  const touchedThreads = collectTouchedLeaderThreads(
    history,
    startIndex,
    carried.filter((index) => index < startIndex && !awaiting.has(index)),
  ).filter((thread) => !awaitingThreads.has(thread.key));
  for (const thread of touchedThreads) restoreStandingStatus(session, thread);
  addRejectedReadyThreads(touchedThreads, [...rejectedReadyThreadKeys], history);
  session.leaderThreadOutcomeValidatedHistoryLength = history.length;

  const answerRouteRejection = findPersistedAnswerRouteRejection(history, startIndex);
  if (answerRouteRejection) {
    const delivery = deps.injectUserMessage(
      session.id,
      buildThreadRoutingReminderContent({
        reason: "invalid_answer_route",
        source: "answer_marker",
        answerRouteDiagnostic: answerRouteRejection.diagnostic,
      }),
      {
        sessionId: THREAD_ROUTING_REMINDER_SOURCE_ID,
        sessionLabel: THREAD_ROUTING_REMINDER_SOURCE_LABEL,
      },
      threadRouteForTarget(answerRouteRejection.diagnostic.selectedThreadKey),
    );
    clearPendingRejectedReadyThreadKeys(session, [
      answerRouteRejection.diagnostic.selectedThreadKey,
      ...answerRouteRejection.diagnostic.ownerGroups.map((group) => group.threadKey),
    ]);
    settleValidatedHistoryLength(session, history);
    deps.persistSession?.(session);
    return {
      checked: true,
      missing: answerRouteMissingThreadKeys(answerRouteRejection.diagnostic),
      injected: delivery !== "dropped" && delivery !== "no_session",
    };
  }

  const missingNeedsInputPrompts = touchedThreads.filter(
    (thread) => hasBlockingApprovalPrompt(thread) && !hasFreshSameThreadNeedsInput(thread, session.notifications ?? []),
  );
  if (missingNeedsInputPrompts.length > 0) {
    const firstMissingPrompt = missingNeedsInputPrompts[0]!;
    const delivery = sendOrHoldReminder(
      session,
      deps,
      buildNeedsInputPromptReminderContent(missingNeedsInputPrompts),
      firstMissingPrompt.route,
      {
        version: 1,
        pendingResponseTargets: [],
        missingOutcomeTargets: [],
        missingNeedsInputTargets: missingNeedsInputPrompts.map((thread) => ({
          threadKey: thread.key,
          earliestTimestamp: thread.earliestTimestamp,
          promptTimestamp: blockingPromptTimestamp(thread)!,
        })),
      },
    );
    if (delivery !== "dropped" && delivery !== "no_session") {
      clearPendingRejectedReadyThreadKeys(
        session,
        missingNeedsInputPrompts.map((thread) => thread.key),
      );
    }
    settleValidatedHistoryLength(session, history);
    deps.persistSession?.(session);
    return {
      checked: true,
      missing: missingNeedsInputPrompts.map((thread) => thread.route.threadKey),
      injected: delivery !== "dropped" && delivery !== "no_session",
    };
  }

  const pendingResponseMissing: TouchedThread[] = [];
  const outcomeMissing: TouchedThread[] = [];
  for (const thread of touchedThreads) {
    const pending = pendingLeaderAnswerSnapshot(session, thread.key);
    const outcome = currentOutcomeKind(session, thread, pending);
    if (pending.count > 0) {
      if (rejectedReadyThreadKeys.has(thread.key) || (outcome !== "waiting" && outcome !== "needs-input")) {
        pendingResponseMissing.push(thread);
      }
    } else if (!outcome) {
      outcomeMissing.push(thread);
    }
  }

  if (pendingResponseMissing.length === 0 && outcomeMissing.length === 0) {
    clearPendingRejectedReadyThreadKeys(session, deferredRejectedReadyThreadKeys);
    // Every thread has its outcome; a result left as commentary would still fold out of sight.
    const folded = findFoldedResults(history, startIndex, session.state?.leaderThreadStatuses);
    const delivery =
      folded.length > 0
        ? deps.injectUserMessage(
            session.id,
            buildFoldedResultReminderContent(folded),
            { sessionId: THREAD_ROUTING_REMINDER_SOURCE_ID, sessionLabel: THREAD_ROUTING_REMINDER_SOURCE_LABEL },
            threadRouteForTarget(folded[0]!.threadKey),
          )
        : null;
    deps.persistSession?.(session);
    return {
      checked: true,
      missing: [],
      injected: delivery !== null && delivery !== "dropped" && delivery !== "no_session",
    };
  }

  const primary = pendingResponseMissing[0] ?? outcomeMissing[0]!;
  const delivery = sendOrHoldReminder(
    session,
    deps,
    pendingResponseMissing.length > 0
      ? buildPendingResponseReminderContent(session, pendingResponseMissing, outcomeMissing)
      : buildOutcomeReminderContent(session, outcomeMissing),
    primary.route,
    {
      version: 1,
      pendingResponseTargets: pendingResponseMissing.map((thread) => {
        const pending = pendingLeaderAnswerSnapshot(session, thread.key);
        return {
          threadKey: thread.key,
          earliestTimestamp: thread.earliestTimestamp,
          pendingAnswerCount: pending.count,
          pendingAnswerUserMessageIds: pending.userMessageIds,
          ...(rejectedReadyThreadKeys.has(thread.key) ? { rejectedReady: true } : {}),
          ...(thread.rejectedAnswerObserved ? { rejectedAnswerObserved: true } : {}),
        };
      }),
      missingOutcomeTargets: outcomeMissing.map((thread) => ({
        threadKey: thread.key,
        earliestTimestamp: thread.earliestTimestamp,
      })),
      missingNeedsInputTargets: [],
    },
  );
  if (delivery !== "dropped" && delivery !== "no_session") {
    clearPendingRejectedReadyThreadKeys(session, deferredRejectedReadyThreadKeys);
  }
  settleValidatedHistoryLength(session, history);
  deps.persistSession?.(session);
  return {
    checked: true,
    missing: [...pendingResponseMissing, ...outcomeMissing].map((thread) => thread.route.threadKey),
    injected: delivery !== "dropped" && delivery !== "no_session",
  };
}

function findPersistedAnswerRouteRejection(
  history: BrowserIncomingMessage[],
  startIndex: number,
): { diagnostic: LeaderAnswerRouteDiagnostic; historyIndex: number } | null {
  for (let index = startIndex; index < history.length; index += 1) {
    const entry = history[index];
    if (
      entry?.type !== "assistant" ||
      !isRootAgentHistoryMessage(entry) ||
      entry.parent_tool_use_id !== null ||
      entry.leaderThreadRole !== "answer" ||
      entry.threadAnswer !== undefined ||
      entry.threadRoutingError?.reason !== "invalid_answer_route" ||
      entry.threadRoutingError.source !== "answer_marker" ||
      !isLeaderAnswerRouteDiagnostic(entry.threadRoutingError.answerRouteDiagnostic)
    ) {
      continue;
    }
    return { diagnostic: entry.threadRoutingError.answerRouteDiagnostic, historyIndex: index };
  }
  return null;
}

function answerRouteMissingThreadKeys(diagnostic: LeaderAnswerRouteDiagnostic): string[] {
  const ownerThreads = diagnostic.ownerGroups.map((group) => group.threadKey);
  return ownerThreads.length > 0 ? [...new Set(ownerThreads)] : [diagnostic.selectedThreadKey];
}

function pendingLeaderAnswerSnapshot(
  session: LeaderThreadOutcomeSession,
  threadKey: string,
): { count: number; userMessageIds: string[] } {
  const state = buildLeaderThreadResponseState(session, threadKey);
  const queued = pendingLeaderAnswerInputsForThread(session, threadKey);
  return {
    count: state.projection.pendingMessageCount + queued.count,
    userMessageIds: [
      ...new Set([
        ...state.projection.pendingMessages.map((message) => message.userMessageId),
        ...queued.userMessageIds,
      ]),
    ],
  };
}

function touchedThreadFromGuardTarget(target: LeaderThreadOutcomeReminderGuardTarget): TouchedThread | null {
  if (!target || typeof target !== "object" || typeof target.threadKey !== "string") return null;
  const threadKey = target.threadKey.trim().toLowerCase();
  if (
    (threadKey !== "main" && !/^q-\d+$/.test(threadKey)) ||
    !Number.isFinite(target.earliestTimestamp) ||
    target.earliestTimestamp < 0
  ) {
    return null;
  }
  const route = threadRouteForTarget(threadKey);
  return {
    route,
    key: routeKey(route),
    earliestTimestamp: target.earliestTimestamp,
    latestTimestamp: target.earliestTimestamp,
    latestIndex: -1,
    textEvents: [],
    rejectedAnswerObserved: false,
  };
}

export interface RefreshedLeaderThreadOutcomeReminder {
  content: string;
  guard: LeaderThreadOutcomeReminderGuard;
  route: ThreadRouteMetadata;
}

function validPendingGuardSnapshot(target: LeaderThreadOutcomeReminderGuardTarget): boolean {
  return (
    Number.isInteger(target.pendingAnswerCount) &&
    target.pendingAnswerCount! > 0 &&
    Array.isArray(target.pendingAnswerUserMessageIds) &&
    target.pendingAnswerUserMessageIds.every(isCanonicalLeaderUserMessageId) &&
    new Set(target.pendingAnswerUserMessageIds).size === target.pendingAnswerUserMessageIds.length &&
    target.pendingAnswerUserMessageIds.length <= target.pendingAnswerCount! &&
    (target.rejectedReady === undefined || typeof target.rejectedReady === "boolean") &&
    (target.rejectedAnswerObserved === undefined || typeof target.rejectedAnswerObserved === "boolean")
  );
}

export function refreshLeaderThreadOutcomeReminder(
  session: LeaderThreadOutcomeSession,
  guard: LeaderThreadOutcomeReminderGuard | null | undefined,
): RefreshedLeaderThreadOutcomeReminder | null {
  if (
    !guard ||
    typeof guard !== "object" ||
    guard.version !== 1 ||
    !Array.isArray(guard.pendingResponseTargets) ||
    !Array.isArray(guard.missingOutcomeTargets) ||
    !Array.isArray(guard.missingNeedsInputTargets)
  ) {
    return null;
  }
  const allTargets = [
    ...guard.pendingResponseTargets,
    ...guard.missingOutcomeTargets,
    ...guard.missingNeedsInputTargets,
  ];
  if (allTargets.length === 0) return null;
  const normalized = new Map<LeaderThreadOutcomeReminderGuardTarget, TouchedThread>();
  const seenThreadKeys = new Set<string>();
  for (const target of allTargets) {
    const thread = touchedThreadFromGuardTarget(target);
    if (!thread || seenThreadKeys.has(thread.key)) return null;
    seenThreadKeys.add(thread.key);
    normalized.set(target, thread);
  }

  const notifications = session.notifications ?? [];
  if (guard.missingNeedsInputTargets.length > 0) {
    if (guard.pendingResponseTargets.length > 0 || guard.missingOutcomeTargets.length > 0) return null;
    const missingNeedsInput: TouchedThread[] = [];
    const refreshedTargets: LeaderThreadOutcomeReminderGuardTarget[] = [];
    for (const target of guard.missingNeedsInputTargets) {
      const thread = normalized.get(target)!;
      if (!Number.isFinite(target.promptTimestamp) || target.promptTimestamp! < 0) return null;
      const notificationExists = notifications.some(
        (notification) =>
          sameThread(thread, notification) &&
          notification.timestamp >= target.promptTimestamp! &&
          notification.category === "needs-input",
      );
      if (notificationExists) continue;
      missingNeedsInput.push(thread);
      refreshedTargets.push({
        threadKey: thread.key,
        earliestTimestamp: thread.earliestTimestamp,
        promptTimestamp: target.promptTimestamp,
      });
    }
    if (missingNeedsInput.length === 0) return null;
    return {
      content: buildNeedsInputPromptReminderContent(missingNeedsInput),
      guard: {
        version: 1,
        pendingResponseTargets: [],
        missingOutcomeTargets: [],
        missingNeedsInputTargets: refreshedTargets,
      },
      route: missingNeedsInput[0]!.route,
    };
  }

  const pendingResponseMissing: TouchedThread[] = [];
  const pendingTargets: LeaderThreadOutcomeReminderGuardTarget[] = [];
  const outcomeMissing: TouchedThread[] = [];
  const outcomeTargets: LeaderThreadOutcomeReminderGuardTarget[] = [];
  const candidates = [
    ...guard.pendingResponseTargets.map((target) => ({ target, wasPending: true })),
    ...guard.missingOutcomeTargets.map((target) => ({ target, wasPending: false })),
  ];
  for (const { target, wasPending } of candidates) {
    if (wasPending && !validPendingGuardSnapshot(target)) return null;
    const thread = normalized.get(target)!;
    const pending = pendingLeaderAnswerSnapshot(session, thread.key);
    const pendingSnapshotUnchanged =
      wasPending &&
      pending.count === target.pendingAnswerCount &&
      pending.userMessageIds.length === target.pendingAnswerUserMessageIds?.length &&
      pending.userMessageIds.every((id, index) => id === target.pendingAnswerUserMessageIds?.[index]);
    thread.rejectedAnswerObserved = target.rejectedAnswerObserved === true && pendingSnapshotUnchanged;
    const rejectedReady = target.rejectedReady === true && pendingSnapshotUnchanged;
    const outcome = currentOutcomeKind(session, thread, pending);
    if (pending.count > 0) {
      if (rejectedReady || (outcome !== "waiting" && outcome !== "needs-input")) {
        pendingResponseMissing.push(thread);
        pendingTargets.push({
          threadKey: thread.key,
          earliestTimestamp: thread.earliestTimestamp,
          pendingAnswerCount: pending.count,
          pendingAnswerUserMessageIds: pending.userMessageIds,
          ...(rejectedReady ? { rejectedReady: true } : {}),
          ...(thread.rejectedAnswerObserved ? { rejectedAnswerObserved: true } : {}),
        });
      }
    } else if (!outcome) {
      outcomeMissing.push(thread);
      outcomeTargets.push({
        threadKey: thread.key,
        earliestTimestamp: thread.earliestTimestamp,
      });
    }
  }
  if (pendingResponseMissing.length === 0 && outcomeMissing.length === 0) return null;
  const primary = pendingResponseMissing[0] ?? outcomeMissing[0]!;
  return {
    content:
      pendingResponseMissing.length > 0
        ? buildPendingResponseReminderContent(session, pendingResponseMissing, outcomeMissing)
        : buildOutcomeReminderContent(session, outcomeMissing),
    guard: {
      version: 1,
      pendingResponseTargets: pendingTargets,
      missingOutcomeTargets: outcomeTargets,
      missingNeedsInputTargets: [],
    },
    route: primary.route,
  };
}

export function shouldDeliverLeaderThreadOutcomeReminder(
  session: LeaderThreadOutcomeSession,
  guard: LeaderThreadOutcomeReminderGuard | null | undefined,
): boolean {
  return refreshLeaderThreadOutcomeReminder(session, guard) !== null;
}

/**
 * Send the oldest held reminder still needed, re-checked against the current state; reminders
 * the turns since answered are dropped. One at a time, so each later one is re-checked again
 * after the turn this one starts.
 */
function deliverHeldReminder(session: LeaderThreadOutcomeSession, deps: LeaderThreadOutcomeValidationDeps): void {
  const held = session.heldLeaderThreadOutcomeReminders;
  if (!held?.length) return;
  while (held.length > 0) {
    const refreshed = refreshLeaderThreadOutcomeReminder(session, held.shift());
    if (!refreshed) continue;
    deps.injectUserMessage(session.id, refreshed.content, reminderAgentSource(), refreshed.route, {
      leaderThreadOutcomeReminderGuard: refreshed.guard,
    });
    break;
  }
  deps.persistSession?.(session);
}

function sendOrHoldReminder(
  session: LeaderThreadOutcomeSession,
  deps: LeaderThreadOutcomeValidationDeps,
  content: string,
  route: ThreadRouteMetadata,
  guard: LeaderThreadOutcomeReminderGuard,
): ReturnType<LeaderThreadOutcomeValidationDeps["injectUserMessage"]> {
  // A newer reminder about the same threads replaces a held one.
  const threadKeys = new Set(guardThreadKeys(guard));
  const held = (session.heldLeaderThreadOutcomeReminders ?? []).filter(
    (heldGuard) => !guardThreadKeys(heldGuard).every((threadKey) => threadKeys.has(threadKey)),
  );
  if (deps.reminderWouldWait?.(session)) {
    session.heldLeaderThreadOutcomeReminders = [...held, guard];
    return "queued";
  }
  session.heldLeaderThreadOutcomeReminders = held;
  return deps.injectUserMessage(session.id, content, reminderAgentSource(), route, {
    leaderThreadOutcomeReminderGuard: guard,
  });
}

function guardThreadKeys(guard: LeaderThreadOutcomeReminderGuard): string[] {
  return [...guard.pendingResponseTargets, ...guard.missingOutcomeTargets, ...guard.missingNeedsInputTargets].map(
    (target) => target.threadKey,
  );
}

function reminderAgentSource(): { sessionId: string; sessionLabel: string } {
  return { sessionId: THREAD_RESPONSE_REMINDER_SOURCE_ID, sessionLabel: THREAD_RESPONSE_REMINDER_SOURCE_LABEL };
}

function clearPendingRejectedReadyThreadKeys(
  session: LeaderThreadOutcomeSession,
  handledThreadKeys: Iterable<string>,
): void {
  if (!session.pendingLeaderRejectedReadyThreadKeys?.length) return;
  const handled = new Set(handledThreadKeys);
  session.pendingLeaderRejectedReadyThreadKeys = session.pendingLeaderRejectedReadyThreadKeys.filter(
    (threadKey) => !handled.has(threadKey),
  );
}

function normalizedRejectedReadyThreadKeys(threadKeys: string[] | undefined): Set<string> {
  return new Set(
    (threadKeys ?? [])
      .map((threadKey) => threadKey.trim().toLowerCase())
      .filter((threadKey) => threadKey === "main" || /^q-\d+$/.test(threadKey)),
  );
}

function addRejectedReadyThreads(
  touchedThreads: TouchedThread[],
  rejectedReadyThreadKeys: string[] | undefined,
  history: BrowserIncomingMessage[],
): void {
  const existing = new Set(touchedThreads.map((thread) => thread.key));
  const latestIndex = Math.max(0, history.length - 1);
  const latestTimestamp = history.length > 0 ? getHistoryTimestamp(history.at(-1)!) : 0;
  for (const rawThreadKey of rejectedReadyThreadKeys ?? []) {
    const threadKey = rawThreadKey.trim().toLowerCase();
    if (threadKey !== "main" && !/^q-\d+$/.test(threadKey)) continue;
    const key = routeKey({ threadKey });
    if (existing.has(key)) continue;
    existing.add(key);
    touchedThreads.push({
      route: threadRouteForTarget(threadKey),
      key,
      earliestTimestamp: latestTimestamp,
      latestTimestamp,
      latestIndex,
      textEvents: [],
      rejectedAnswerObserved: false,
    });
  }
  touchedThreads.sort((left, right) => left.latestIndex - right.latestIndex);
}

function settleValidatedHistoryLength(session: LeaderThreadOutcomeSession, history: BrowserIncomingMessage[]): void {
  session.leaderThreadOutcomeValidatedHistoryLength = Math.max(
    session.leaderThreadOutcomeValidatedHistoryLength ?? 0,
    history.length,
  );
}

function clampHistoryIndex(value: number | undefined, historyLength: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) return 0;
  return Math.min(value, historyLength);
}

/** Threads the history from `startIndex` touched, plus those of earlier user messages left to check. */
function collectTouchedLeaderThreads(
  history: BrowserIncomingMessage[],
  startIndex: number,
  earlierUserMessages: readonly number[] = [],
): TouchedThread[] {
  const byThread = new Map<string, TouchedThread>();
  const startedWork = new Map<string, number>();
  const touch = (
    route: ThreadRouteMetadata,
    timestamp: number,
    index: number,
    text?: string,
    rejectedAnswerObserved = false,
  ) => {
    const key = routeKey(route);
    const existing = byThread.get(key);
    if (!existing) {
      byThread.set(key, {
        route,
        key,
        earliestTimestamp: timestamp,
        latestTimestamp: timestamp,
        latestIndex: index,
        textEvents: text ? [{ text, timestamp }] : [],
        rejectedAnswerObserved,
      });
      return;
    }
    existing.earliestTimestamp = Math.min(existing.earliestTimestamp, timestamp);
    if (
      timestamp > existing.latestTimestamp ||
      (timestamp === existing.latestTimestamp && index > existing.latestIndex)
    ) {
      existing.route = route;
      existing.latestTimestamp = timestamp;
      existing.latestIndex = index;
    }
    if (text) existing.textEvents.push({ text, timestamp });
    existing.rejectedAnswerObserved ||= rejectedAnswerObserved;
  };

  const indexes = earlierUserMessages.filter((index) => index < history.length);
  for (let index = startIndex; index < history.length; index += 1) indexes.push(index);
  for (const index of indexes) {
    const entry = history[index]!;
    const timestamp = getHistoryTimestamp(entry);
    if (
      isRootAgentHistoryMessage(entry) &&
      isActualHumanUserMessage(entry) &&
      entry.id &&
      entry.leaderResponseCoverageVersion === 1
    ) {
      const threadKey = leaderResponseThreadKeyForUserMessage(entry);
      if (threadKey) touch(threadRouteForTarget(threadKey), timestamp, index);
    }
    if (startsWork(entry)) {
      const worked = routeFromHistoryEntry(entry);
      if (worked) startedWork.set(routeKey(worked), timestamp);
    }
    const text = getLeaderVisibleOutputText(entry);
    const route = text ? routeFromHistoryEntry(entry) : null;
    if (text && route) {
      const rejectedAnswerObserved =
        entry.type === "assistant" && entry.leaderThreadRole === "answer" && entry.threadAnswer === undefined;
      for (const touchedRoute of answerTouchedRoutes(entry) ?? [route]) {
        touch(touchedRoute, timestamp, index, text, rejectedAnswerObserved);
      }
      if (entry.type === "assistant" && entry.leaderThreadRole === "answer") {
        const authored = byThread.get(routeKey(route));
        if (authored) authored.answeredAt = Math.max(authored.answeredAt ?? 0, timestamp);
      }
    }
  }
  for (const [key, at] of startedWork) {
    const thread = byThread.get(key);
    if (thread) thread.startedWorkAt = at;
  }
  return [...byThread.values()].sort((left, right) => left.latestIndex - right.latestIndex);
}

const STARTS_WORK_PATTERN = /\btakode\s+(?:send|spawn|answer|board\s+(?:set|advance|promote)|batch\s+create)\b/;

/** Whether a leader command hands work to someone, after which an earlier Ready no longer describes the thread. */
function startsWork(entry: BrowserIncomingMessage): boolean {
  if (entry.type !== "assistant" || entry.parent_tool_use_id !== null) return false;
  return entry.message.content.some(
    (block) => block.type === "tool_use" && STARTS_WORK_PATTERN.test(String(block.input?.command ?? "")),
  );
}

/**
 * An answer touches the thread it was written in and the threads whose requests
 * it answers. Other tabs only display it: they cannot be marked Ready for it,
 * so asking them for an outcome would only make them unread for a message the
 * user reads in its own thread.
 */
function answerTouchedRoutes(entry: BrowserIncomingMessage): ThreadRouteMetadata[] | null {
  const answer = entry.type === "assistant" ? entry.threadAnswer : undefined;
  if (!answer?.authoredThreadKey) return null;
  const threadKeys = new Set([answer.authoredThreadKey, ...(answer.ownerGroups ?? []).map((group) => group.threadKey)]);
  return [...threadKeys].map((threadKey) => threadRouteForTarget(threadKey));
}

function getLeaderVisibleOutputText(entry: BrowserIncomingMessage): string | null {
  if (entry.type === "leader_user_message") return hasText(entry.content) ? entry.content : null;
  if (entry.type !== "assistant" || entry.parent_tool_use_id !== null) return null;
  const text = entry.message.content
    .flatMap((block) => (block.type === "text" && hasText(block.text) ? [block.text] : []))
    .join("\n");
  return hasText(text) ? text : null;
}

function hasText(value: string | undefined): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

function getHistoryTimestamp(entry: BrowserIncomingMessage): number {
  const timestamp = (entry as { timestamp?: unknown }).timestamp;
  return typeof timestamp === "number" && Number.isFinite(timestamp) ? timestamp : 0;
}

function blockingPromptTimestamp(thread: TouchedThread): number | null {
  let latest: number | null = null;
  for (const event of thread.textEvents) {
    if (!BLOCKING_PROMPT_PATTERNS.some((pattern) => pattern.test(event.text))) continue;
    latest = latest === null ? event.timestamp : Math.max(latest, event.timestamp);
  }
  return latest;
}

function hasBlockingApprovalPrompt(thread: TouchedThread): boolean {
  return blockingPromptTimestamp(thread) !== null;
}

/**
 * A status stands until something changes it: the user writes in the thread, a Waiting's quest
 * completes or the leader answers there, or the leader starts more work under a Ready. Other
 * activity, such as a line of commentary or an answer written elsewhere, changes nothing, so the
 * status it cleared comes back instead of the leader repeating it. A Ready comes back only where the
 * leader could mark it now.
 */
function restoreStandingStatus(session: LeaderThreadOutcomeSession, thread: TouchedThread): void {
  if (!session.state) return;
  const { threadKey } = thread.route;
  restoreLeaderThreadStatus({ ...session, state: session.state }, thread.key, (status) => {
    if (thread.rejectedAnswerObserved) return false;
    if (status.kind === "waiting") {
      const completedAt = session.completedBoard?.get(thread.key)?.completedAt ?? 0;
      return status.timestamp >= Math.max(thread.answeredAt ?? 0, completedAt);
    }
    return (
      status.timestamp >= (thread.startedWorkAt ?? 0) &&
      pendingLeaderAnswerSnapshot(session, thread.key).count === 0 &&
      !hasUnresolvedLeaderNeedsInputForThread(session, threadKey) &&
      owedSideQuestsForThread(session, threadKey).length === 0
    );
  });
}

/**
 * What the thread waits for or has reached, or null when the leader still owes a status. An open
 * question covers the requests made before it, however old it is; a request made after it still
 * needs its own answer.
 */
function currentOutcomeKind(
  session: LeaderThreadOutcomeSession,
  thread: TouchedThread,
  pending: { count: number; userMessageIds: string[] },
): FreshOutcomeKind | null {
  const status = session.state?.leaderThreadStatuses?.[thread.key];
  if (status) return status.kind;

  const newestRequestAt = pending.count > 0 ? newestPendingRequestTimestamp(session, pending) : 0;
  for (const notification of session.notifications ?? []) {
    if (!sameThread(thread, notification)) continue;
    const fresh = notification.timestamp >= thread.earliestTimestamp;
    if (notification.category === "needs-input" && !notification.done) {
      if (fresh || (notification.timestamp >= newestRequestAt && !thread.rejectedAnswerObserved)) return "needs-input";
    }
    if (!fresh) continue;
    if (notification.category === "waiting" && !notification.done) return "waiting";
    // Unread Takode adds for an answer or a completed quest is not an outcome the leader marked.
    if (notification.category === "review" && !notification.unreadReason) return "review";
  }
  return null;
}

/** When the newest of the pending requests was made; Infinity when one of them is not in history yet. */
function newestPendingRequestTimestamp(
  session: LeaderThreadOutcomeSession,
  pending: { count: number; userMessageIds: string[] },
): number {
  const ids = new Set(pending.userMessageIds);
  let found = 0;
  let newest = 0;
  for (const entry of session.messageHistory) {
    if (entry.type !== "user_message" || !entry.leaderUserMessageId || !ids.has(entry.leaderUserMessageId)) continue;
    found += 1;
    newest = Math.max(newest, getHistoryTimestamp(entry));
  }
  return found === pending.count ? newest : Number.POSITIVE_INFINITY;
}

function hasFreshSameThreadNeedsInput(thread: TouchedThread, notifications: SessionNotification[]): boolean {
  const promptTimestamp = blockingPromptTimestamp(thread);
  if (promptTimestamp === null) return false;
  return notifications.some(
    (notification) =>
      sameThread(thread, notification) &&
      notification.timestamp >= promptTimestamp &&
      notification.category === "needs-input" &&
      !notification.done,
  );
}

function sameThread(
  thread: TouchedThread,
  notification: { threadKey?: string; questId?: string; threadRefs?: ThreadRef[] },
) {
  const notificationThreadKey =
    notification.threadKey ?? notification.questId ?? notification.threadRefs?.[0]?.threadKey;
  return routeKey({ threadKey: notificationThreadKey }) === thread.key;
}

function buildPendingResponseReminderContent(
  session: LeaderThreadOutcomeSession,
  pendingMissing: TouchedThread[],
  outcomeMissing: TouchedThread[],
): string {
  const responseStates = buildLeaderThreadResponseStates(session);
  const pendingStates = pendingMissing.map((thread) => {
    const state = responseStates(thread.key);
    const queued = pendingLeaderAnswerInputsForThread(session, thread.key);
    const { userMessageIds } = pendingLeaderAnswerSnapshot(session, thread.key);
    return { thread, state, queued, userMessageIds };
  });
  const pendingLabels = pendingStates.map(({ thread, state, queued, userMessageIds }) => {
    const unresolvedCount = state.projection.pendingMessageCount + queued.count;
    const unavailableCount = Math.max(0, unresolvedCount - userMessageIds.length);
    const label = [
      ...userMessageIds,
      ...(unavailableCount > 0 ? [`${unavailableCount} unavailable-ID input${unavailableCount === 1 ? "" : "s"}`] : []),
    ].join(",");
    return `${formatThreadLabel(thread.key)} (${label})`;
  });
  const firstPendingId = pendingStates
    .flatMap(({ state }) => state.projection.pendingMessages.map((message) => message.userMessageId))
    .at(0);
  const rejectedAnswer = pendingStates.find(({ thread }) => thread.rejectedAnswerObserved);
  const correction = rejectedAnswer ? buildRejectedAnswerCorrection(rejectedAnswer) : [];
  return [
    "Answer reminder: these messages from the user have no answer yet.",
    `Pending answer IDs: ${pendingLabels.join("; ")}.`,
    ...correction,
    ...(firstPendingId ? [`Read one with \`takode read ${session.id} ${firstPendingId}\`.`] : []),
    ...(rejectedAnswer
      ? []
      : [
          'If you can answer now, answer in the request\'s own thread with `[thread:q-N:A:u1,u2]` (or its `t-N`), naming the IDs it settles. The answer must be complete in itself: "the full answer is above" leaves nothing to read where it shows. A request still in Main goes to its thread first (`takode thread handoff <thread> --user uN`).',
        ]),
    "If the work is still going on, add `{[(Thread Waiting: q-N | what it waits for)]}`; if it waits for the user, ask with `takode notify needs-input`. Then write nothing else for the user.",
    ...(outcomeMissing.length > 0
      ? [`Also without a current status: ${formatThreadLabels(outcomeMissing)}.`, buildStatusGuidance()]
      : []),
  ].join("\n");
}

function buildRejectedAnswerCorrection(rejected: { thread: TouchedThread; userMessageIds: string[] }): string[] {
  const marker =
    rejected.userMessageIds.length > 0
      ? `[thread:${rejected.thread.route.threadKey}:A:${rejected.userMessageIds.join(",")}]`
      : `[thread:${rejected.thread.route.threadKey}:A:<pending-id>]`;
  return [
    `Takode retained the prior answer prose, but its explicit marker or listed IDs did not establish current coverage for ${formatThreadLabel(rejected.thread.key)}.`,
    `Do not regenerate the full explanation. Send a brief corrected answer using ${marker} and only the exact pending IDs shown above.`,
  ];
}

function buildOutcomeReminderContent(session: LeaderThreadOutcomeSession, missing: TouchedThread[]): string {
  return [
    `Thread outcome reminder: these threads have no current status: ${formatThreadLabels(missing)}.`,
    ...missing.flatMap((thread) => buildOwedSideQuestLines(session, thread)),
    buildStatusGuidance(),
  ].join("\n");
}

/**
 * Why a thread waiting for a side quest's result cannot be Ready, and what to do: Takode refuses
 * the Ready and leaves the status to the leader, so the reminder must say what it waits for.
 */
function buildOwedSideQuestLines(session: LeaderThreadOutcomeSession, thread: TouchedThread): string[] {
  const owed = owedSideQuestsForThread(session, thread.route.threadKey);
  if (owed.length === 0) return [];
  const asked = threadAddress(thread.route.threadKey);
  const quests = owed.map((entry) => entry.questId).join(", ");
  const post =
    owed.length === 1
      ? `When its result exists, post it in ${asked} as an answer to ${owed[0]!.source.userMessageId}`
      : `When a result exists, post it in ${asked} as an answer to its request (${owed.map((entry) => `${entry.questId}: ${entry.source.userMessageId}`).join("; ")})`;
  return [
    `${asked} cannot be Ready yet: its side quest${owed.length === 1 ? "" : "s"} ${quests} ${owed.length === 1 ? "has" : "have"} not had ${owed.length === 1 ? "its result" : "their results"} posted there. Mark it \`{[(Thread Waiting: ${asked} | waiting for ${quests})]}\` until then.`,
    `${post}, even if you already answered part of that request. A side quest you will follow up with the user in its own thread instead: \`quest edit <q-N> --own-thread\`, and ${asked} stops waiting for it.`,
  ];
}

function buildStatusGuidance(): string {
  return "Give each one line: `{[(Thread Waiting: q-N | what it waits for)]}`, or `{[(Thread Ready: q-N | what is done)]}` once everything you said you would do there is done and recorded. The lines are enough: anything you write beside them is commentary (`[thread:q-N:C]`), not another answer.";
}

function buildNeedsInputPromptReminderContent(missing: TouchedThread[]): string {
  return [
    "Needs-input notification reminder: this leader response appears to ask for a blocking user decision, but no fresh same-thread `takode notify needs-input` notification was created.",
    `Blocking prompt detected for: ${formatThreadLabels(missing)}.`,
    "This is about a missing same-thread needs-input notification after routed leader output; it is not diagnosing missing `[thread:...]` visible-text markers or `# thread:...` shell-command markers.",
    "Create the fresh same-thread needs-input notification with the question; its context (`--context-file -`) may briefly point to the visible prompt instead of repeating it. After the user answers, use a later explicit `[thread:q-N:A:u1]` answer (or a thread's `t-N`).",
    "Existing unresolved needs-input prompts do not cover a new approval or decision prompt.",
  ].join("\n");
}

function formatThreadLabels(threads: TouchedThread[]): string {
  return threads.map((thread) => formatThreadLabel(thread.route.threadKey)).join(", ");
}

function formatThreadLabel(threadKey: string): string {
  return threadKey === "main" ? "Main" : threadKey;
}
