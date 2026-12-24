import { markerLineText, parseQuestQuizDirectiveLine, trimLeadingInvisible } from "../../shared/marker-lines.js";
import { usesSdkAdapter } from "../backend-type.js";
import { recordMonitoredThreadResult } from "../thread-monitoring.js";
import { owedSideQuests, type OwedSideQuest } from "../side-quest.js";
import { describeClosestThreads, isUnknownThreadKey } from "../topic-views.js";
import type {
  BrowserIncomingMessage,
  ContentBlock,
  SessionNotification,
  ThreadRef,
  ThreadRoutingError,
} from "../session-types.js";
import {
  buildThreadRoutingReminderContent,
  THREAD_ROUTING_REMINDER_HEADER,
  THREAD_ROUTING_REMINDER_SOURCE_ID,
  THREAD_ROUTING_REMINDER_SOURCE_LABEL,
} from "../../shared/thread-routing-reminder.js";
import {
  advanceThreadRoutingMarkdownFence,
  formatThreadMarker,
  isThreadTextMarkerLikeAtLineStart,
  parseCommandThreadComment,
  parseThreadTextPrefix,
  parseThreadTextLineStartMarker,
  stripCommandThreadComment,
  type LeaderThreadTextRole,
  type ThreadRoutingMarkdownFenceState,
} from "../../shared/thread-routing.js";
import {
  canonicalThreadStatusKey,
  extractThreadStatusMarkersFromText,
  threadStatusKey,
  type LeaderThreadStatus,
  type ParsedThreadStatusMarker,
} from "../../shared/thread-status-marker.js";
import {
  buildLeaderThreadResponseState,
  leaderResponseThreadKeyForUserMessage,
  pendingLeaderAnswerInputsForThread,
  type LeaderThreadResponseSession,
} from "../leader-thread-response.js";
import {
  inferRecentKnownQuestThreadRoute,
  routeFromHistoryEntry,
  routeKey,
  threadRouteForTarget,
  type ThreadRouteMetadata,
} from "../thread-routing-metadata.js";
import { extractQuestThreadRemindersFromContent } from "./quest-thread-reminder.js";
import { findLeaderUserMessageById } from "../leader-user-message-id.js";

const THREAD_ROUTING_EXPECTED =
  "Start visible leader text with [thread:main:C], [thread:q-N:C], or an answer marker such as [thread:q-N:A:u1,u2] (or a thread's t-N, never Main; [thread:q-N:A] for a result nobody asked for). Bash commands must start with # thread:main or # thread:q-N.";

export interface LeaderAssistantRouteResult {
  content: ContentBlock[];
  threadKey?: string;
  questId?: string;
  threadRefs?: ThreadRef[];
  threadRoutingError?: ThreadRoutingError;
  leaderThreadRole?: LeaderThreadTextRole;
  leaderAnswerUserMessageIds?: string[];
  leaderAnswerUrgent?: true;
  leaderAnswerQuiet?: true;
  questThreadReminders?: string[];
  threadStatusMarkers?: ParsedThreadStatusMarker[];
}

export interface ThreadRoutingReminderInjection {
  content: string;
  route: ThreadRouteMetadata;
  agentSource: {
    sessionId: typeof THREAD_ROUTING_REMINDER_SOURCE_ID;
    sessionLabel: typeof THREAD_ROUTING_REMINDER_SOURCE_LABEL;
  };
}

export interface ThreadRoutingReminderSessionLike {
  messageHistory: BrowserIncomingMessage[];
  userMessageIdsThisTurn?: number[];
  messageCountAtTurnStart?: number;
  backendType?: string;
  queuedTurnUserMessageIds?: number[][];
}

export function leaderTurnObservedHistoryLength(
  session: ThreadRoutingReminderSessionLike,
  historyLimit = session.messageHistory.length,
): number | undefined {
  // The Claude SDK adapter sends input that arrives mid-turn to the CLI at once,
  // and the CLI folds it into the running turn; its "queued" turns are drained
  // unstarted at the result. That input is therefore visible to later answers
  // in the same turn, unlike Codex input that waits for a later turn.
  const inlineQueuedIndexes = usesSdkAdapter(session.backendType)
    ? (session.queuedTurnUserMessageIds ?? []).flat()
    : [];
  const indexes = [...(session.userMessageIdsThisTurn ?? []), ...inlineQueuedIndexes].filter(
    (value) => Number.isInteger(value) && value >= 0 && value < historyLimit,
  );
  if (indexes.length > 0) return Math.max(...indexes) + 1;
  const turnStart = session.messageCountAtTurnStart;
  return Number.isInteger(turnStart) && turnStart! >= 0 && turnStart! <= historyLimit ? turnStart : undefined;
}

/**
 * The routing metadata of a leader's assistant row. `rowIndex` is the history place of a row that
 * takes the place of the message's earlier row (Claude streams a thinking block as its own first
 * chunk, and the text arriving later rewrites that row in place): one model response sees only the
 * input that came before it began, so input committed after its row was not observed by it.
 * Counting it rejected a valid answer whose request had a newer message after it.
 */
export function leaderAssistantControlMetadata(
  session: ThreadRoutingReminderSessionLike,
  routed: Pick<
    LeaderAssistantRouteResult,
    | "leaderThreadRole"
    | "leaderAnswerUserMessageIds"
    | "leaderAnswerUrgent"
    | "leaderAnswerQuiet"
    | "threadStatusMarkers"
  >,
  hasStableMessageId: boolean,
  rowIndex?: number,
): Pick<
  BrowserIncomingMessage,
  | "leaderThreadRole"
  | "leaderAnswerUserMessageIds"
  | "leaderAnswerUrgent"
  | "leaderAnswerQuiet"
  | "leaderAnswerObservedHistoryLength"
  | "deferredThreadStatusMarkers"
> {
  const observedHistoryLength =
    routed.leaderThreadRole === "answer" && hasStableMessageId
      ? leaderTurnObservedHistoryLength(session, rowIndex)
      : undefined;
  return {
    ...(routed.leaderThreadRole ? { leaderThreadRole: routed.leaderThreadRole } : {}),
    ...(routed.leaderThreadRole === "answer" && routed.leaderAnswerUserMessageIds
      ? { leaderAnswerUserMessageIds: routed.leaderAnswerUserMessageIds }
      : {}),
    ...(routed.leaderThreadRole === "answer" && routed.leaderAnswerUrgent ? { leaderAnswerUrgent: true as const } : {}),
    ...(routed.leaderThreadRole === "answer" && routed.leaderAnswerQuiet ? { leaderAnswerQuiet: true as const } : {}),
    ...(observedHistoryLength !== undefined ? { leaderAnswerObservedHistoryLength: observedHistoryLength } : {}),
    ...(routed.threadStatusMarkers?.length ? { deferredThreadStatusMarkers: routed.threadStatusMarkers } : {}),
  };
}

export interface LeaderThreadStatusSessionLike {
  id?: string;
  messageHistory?: BrowserIncomingMessage[];
  pendingCodexInputs?: LeaderThreadResponseSession["pendingCodexInputs"];
  notifications?: SessionNotification[];
  /** The leader's active work board: a thread waits for the side quests asked from it. */
  board?: ReadonlyMap<string, { questId: string; createdAt: number }>;
  /** Statuses the running turn's activity cleared, to put back when nothing about them changed. */
  leaderThreadStatusesBeforeActivity?: Record<string, LeaderThreadStatus>;
  state: {
    leaderThreadStatuses?: Record<string, LeaderThreadStatus>;
    threadMonitoring?: import("../../shared/thread-monitoring.js").ThreadMonitoringState;
  };
}

type LeaderReadyBlockerSessionLike = Pick<
  LeaderThreadStatusSessionLike,
  "id" | "notifications" | "pendingCodexInputs" | "state"
>;

/** One thread's status was set or cleared. */
export interface LeaderThreadStatusChange {
  threadKey: string;
  /** Cleared by the running turn's own activity, so the turn's end may put it back. */
  mayReturn?: true;
}

let statusChangeListener: ((sessionId: string, changes: LeaderThreadStatusChange[]) => void) | null = null;

/**
 * Hears every change of a leader's thread statuses, so the server can send it to the leader's
 * browsers (a feed shows its thread's status; the thread's window brings the status
 * it has when the feed opens).
 */
export function setLeaderThreadStatusChangeListener(
  listener: ((sessionId: string, changes: LeaderThreadStatusChange[]) => void) | null,
): void {
  statusChangeListener = listener;
}

/** The only writer of a session's thread statuses, so every change reaches the listener. */
function writeLeaderThreadStatuses(
  session: Pick<LeaderThreadStatusSessionLike, "id" | "state" | "leaderThreadStatusesBeforeActivity">,
  next: Record<string, LeaderThreadStatus>,
): void {
  const previous = session.state.leaderThreadStatuses ?? {};
  session.state.leaderThreadStatuses = next;
  if (!statusChangeListener || !session.id) return;
  const changes: LeaderThreadStatusChange[] = [];
  for (const key of new Set([...Object.keys(previous), ...Object.keys(next)])) {
    if (previous[key] === next[key]) continue;
    const mayReturn = !next[key] && session.leaderThreadStatusesBeforeActivity?.[key] === previous[key];
    changes.push({ threadKey: canonicalThreadStatusKey(key), ...(mayReturn ? { mayReturn } : {}) });
  }
  if (changes.length > 0) statusChangeListener(session.id, changes);
}

export interface LeaderThreadStatusUpdateResult {
  records: LeaderThreadStatus[];
  changed: boolean;
  monitoredThreadKeys?: string[];
  rejectedReadyRoutes?: ThreadRouteMetadata[];
}

function threadRefForTarget(target: { threadKey: string; questId?: string }): ThreadRef | undefined {
  if (target.threadKey === "main") return undefined;
  return {
    threadKey: target.threadKey,
    ...(target.questId ? { questId: target.questId } : {}),
    source: "explicit",
    attachedAt: Date.now(),
  };
}

function mergeThreadRefs(existing: ThreadRef[] | undefined): ThreadRef[] | undefined {
  const refs = new Map<string, ThreadRef>();
  for (const ref of existing ?? []) {
    refs.set(threadStatusKey(ref.threadKey), ref);
  }
  return refs.size > 0 ? [...refs.values()] : undefined;
}

export function hasLeaderRoutedActivityContent(content: ContentBlock[]): boolean {
  return content.some((block) => {
    if (block.type === "text") return block.text.trim().length > 0;
    return block.type === "tool_use" || block.type === "tool_result";
  });
}

export function extractLeaderThreadStatusMarkersFromContent(content: ContentBlock[]): {
  content: ContentBlock[];
  markers: ParsedThreadStatusMarker[];
} {
  const markers: ParsedThreadStatusMarker[] = [];
  const nextContent: ContentBlock[] = [];

  for (const block of content) {
    if (block.type !== "text") {
      nextContent.push(block);
      continue;
    }
    const extracted = extractThreadStatusMarkersFromText(block.text);
    markers.push(...extracted.markers);
    if (extracted.text.trim()) {
      nextContent.push({ ...block, text: extracted.text });
    }
  }

  return { content: nextContent, markers };
}

function isMidMessageRouteDividerLine(line: string): boolean {
  return markerLineText(line) === "---";
}

function normalizedMidMessageRouteMarkerLine(rawLine: string): string | null {
  const line = trimLeadingInvisible(rawLine);
  if (!isThreadTextMarkerLikeAtLineStart(line)) return null;
  const parsed = parseThreadTextLineStartMarker(line);
  if (!parsed.ok) return line;
  return (
    formatThreadMarker(parsed.target.threadKey, parsed.role, parsed.answerUserMessageIds, {
      urgent: parsed.urgent,
      quiet: parsed.quiet,
    }) + (parsed.body ? " " + parsed.body : "")
  );
}

export function splitLeaderAssistantContentAtThreadRouteBoundaries(
  isLeaderSession: boolean,
  content: ContentBlock[],
  parentToolUseId: string | null | undefined,
): ContentBlock[][] {
  if (!isLeaderSession || parentToolUseId) return [content];

  const segments: ContentBlock[][] = [];
  let currentBlocks: ContentBlock[] = [];
  let currentTextLines: string[] = [];
  let canSplitAfterQuiz = false;
  let pendingMidMessageDividerLine: string | null = null;
  let pendingMidMessageDividerBlankLines: string[] = [];
  let markdownFence: ThreadRoutingMarkdownFenceState | null = null;

  const flushText = () => {
    if (pendingMidMessageDividerLine !== null) {
      currentTextLines.push(pendingMidMessageDividerLine);
      currentTextLines.push(...pendingMidMessageDividerBlankLines);
      pendingMidMessageDividerLine = null;
      pendingMidMessageDividerBlankLines = [];
    }
    if (currentTextLines.length === 0) return;
    currentBlocks.push({ type: "text", text: currentTextLines.join("\n") });
    currentTextLines = [];
  };

  const flushSegment = () => {
    flushText();
    if (currentBlocks.length === 0) return;
    segments.push(currentBlocks);
    currentBlocks = [];
  };

  for (const block of content) {
    if (block.type !== "text") {
      flushText();
      currentBlocks.push(block);
      canSplitAfterQuiz = false;
      pendingMidMessageDividerLine = null;
      continue;
    }

    for (const line of block.text.split(/\r?\n/)) {
      const wasInsideFence = markdownFence !== null;
      const fenceTransition = advanceThreadRoutingMarkdownFence(markdownFence, line);
      markdownFence = fenceTransition.fence;
      const isFenceProtectedLine = wasInsideFence || fenceTransition.isFenceLine;

      if (pendingMidMessageDividerLine !== null) {
        const normalizedRouteLine = isFenceProtectedLine ? null : normalizedMidMessageRouteMarkerLine(line);
        if (normalizedRouteLine !== null) {
          pendingMidMessageDividerLine = null;
          pendingMidMessageDividerBlankLines = [];
          flushSegment();
          currentTextLines.push(normalizedRouteLine);
          canSplitAfterQuiz = false;
          continue;
        }
        if (!isFenceProtectedLine && line.trim() === "") {
          pendingMidMessageDividerBlankLines.push(line);
          canSplitAfterQuiz = false;
          continue;
        }
        currentTextLines.push(pendingMidMessageDividerLine);
        currentTextLines.push(...pendingMidMessageDividerBlankLines);
        pendingMidMessageDividerLine = null;
        pendingMidMessageDividerBlankLines = [];
      }

      if (isFenceProtectedLine) {
        currentTextLines.push(line);
        canSplitAfterQuiz = false;
        continue;
      }

      if (isMidMessageRouteDividerLine(line)) {
        pendingMidMessageDividerLine = line;
        pendingMidMessageDividerBlankLines = [];
        canSplitAfterQuiz = false;
        continue;
      }

      const postQuizRouteLine = canSplitAfterQuiz ? normalizedMidMessageRouteMarkerLine(line) : null;
      if (postQuizRouteLine !== null) {
        flushSegment();
        currentTextLines.push(postQuizRouteLine);
        canSplitAfterQuiz = false;
        continue;
      }

      currentTextLines.push(line);
      if (parseQuestQuizDirectiveLine(line)) {
        canSplitAfterQuiz = true;
      } else if (canSplitAfterQuiz && line.trim() !== "") {
        canSplitAfterQuiz = false;
      }
    }
  }

  flushSegment();
  return segments.length > 0 ? segments : [content];
}

export const splitLeaderAssistantContentAtPostQuizThreadRoutes = splitLeaderAssistantContentAtThreadRouteBoundaries;

function threadRoutingErrorForText(
  parsed: Extract<ReturnType<typeof parseThreadTextPrefix>, { ok: false }>,
  content: ContentBlock[],
): ThreadRoutingError {
  return {
    reason: parsed.reason,
    expected: THREAD_ROUTING_EXPECTED,
    source: "visible_text",
    rawContent: content.map((block) => (block.type === "text" ? block.text : "")).join("\n"),
    ...(parsed.marker ? { marker: parsed.marker } : {}),
  };
}

function threadRoutingErrorForCommand(command: string): ThreadRoutingError {
  return {
    reason: "missing",
    expected: THREAD_ROUTING_EXPECTED,
    source: "shell_command",
    rawContent: command,
  };
}

function threadRoutingErrorForMissingRole(marker: string, content: ContentBlock[]): ThreadRoutingError {
  return {
    reason: "missing_role",
    expected: THREAD_ROUTING_EXPECTED,
    source: "visible_text",
    marker,
    rawContent: content.map((block) => (block.type === "text" ? block.text : "")).join("\n"),
  };
}

export function normalizeLeaderAssistantRouting(
  isLeaderSession: boolean,
  content: ContentBlock[],
  parentToolUseId: string | null | undefined,
): LeaderAssistantRouteResult {
  if (!isLeaderSession || parentToolUseId) return { content };

  const extracted = extractQuestThreadRemindersFromContent(content);
  const statusExtracted = extractLeaderThreadStatusMarkersFromContent(extracted.content);
  const questThreadReminders = extracted.reminders.length > 0 ? { questThreadReminders: extracted.reminders } : {};
  const threadStatusMarkers =
    statusExtracted.markers.length > 0 ? { threadStatusMarkers: statusExtracted.markers } : {};
  const nextContent = statusExtracted.content.map((block) =>
    block.type === "tool_use" && block.name === "Bash" && typeof block.input?.command === "string"
      ? {
          ...block,
          input: {
            ...block.input,
            command: stripCommandThreadComment(String(block.input.command)),
          },
        }
      : block,
  );

  const firstTextIndex = nextContent.findIndex((block) => block.type === "text" && block.text.trim());
  if (firstTextIndex >= 0) {
    const firstText = nextContent[firstTextIndex] as Extract<ContentBlock, { type: "text" }>;
    const parsed = parseThreadTextPrefix(firstText.text);
    if (!parsed.ok) {
      return {
        content: nextContent,
        threadRoutingError: threadRoutingErrorForText(parsed, content),
        ...questThreadReminders,
        ...threadStatusMarkers,
      };
    }
    const routed = nextContent.slice();
    routed[firstTextIndex] = { ...firstText, text: parsed.body };
    const ref = threadRefForTarget(parsed.target);
    const refs = mergeThreadRefs(ref ? [ref] : undefined);
    return {
      content: routed,
      threadKey: parsed.target.threadKey,
      ...(parsed.target.questId ? { questId: parsed.target.questId } : {}),
      ...(refs ? { threadRefs: refs } : {}),
      ...(parsed.role ? { leaderThreadRole: parsed.role } : {}),
      ...(parsed.answerUserMessageIds ? { leaderAnswerUserMessageIds: parsed.answerUserMessageIds } : {}),
      ...(parsed.urgent ? { leaderAnswerUrgent: true as const } : {}),
      ...(parsed.quiet ? { leaderAnswerQuiet: true as const } : {}),
      ...(!parsed.role
        ? { threadRoutingError: threadRoutingErrorForMissingRole(formatThreadMarker(parsed.target.threadKey), content) }
        : {}),
      ...questThreadReminders,
      ...threadStatusMarkers,
    };
  }

  const bashBlocks = statusExtracted.content.filter(
    (block): block is Extract<ContentBlock, { type: "tool_use" }> =>
      block.type === "tool_use" && block.name === "Bash" && typeof block.input?.command === "string",
  );
  if (bashBlocks.length > 0) {
    const target = parseCommandThreadComment(String(bashBlocks[0].input.command));
    if (!target) {
      return {
        content: nextContent,
        threadRoutingError: threadRoutingErrorForCommand(String(bashBlocks[0].input.command)),
        ...questThreadReminders,
        ...threadStatusMarkers,
      };
    }
    const ref = threadRefForTarget(target);
    const refs = mergeThreadRefs(ref ? [ref] : undefined);
    return {
      content: nextContent,
      threadKey: target.threadKey,
      ...(target.questId ? { questId: target.questId } : {}),
      ...(refs ? { threadRefs: refs } : {}),
      ...questThreadReminders,
      ...threadStatusMarkers,
    };
  }

  return {
    content: nextContent,
    ...questThreadReminders,
    ...threadStatusMarkers,
  };
}

export function hasRouteableNonBashToolActivity(content: ContentBlock[]): boolean {
  return content.some((block) => {
    if (block.type === "tool_result") return true;
    return block.type === "tool_use" && block.name !== "Bash";
  });
}

function shouldPreserveRoutingErrorForRecentThreadFallback(
  error: LeaderAssistantRouteResult["threadRoutingError"],
): boolean {
  if (!error) return false;
  return error.source !== "visible_text" || error.reason !== "missing";
}

export function applyRecentThreadFallbackToLeaderAssistantRouting(
  isLeaderSession: boolean,
  routed: LeaderAssistantRouteResult,
  history: BrowserIncomingMessage[],
  parentToolUseId: string | null | undefined,
): LeaderAssistantRouteResult {
  if (!isLeaderSession || parentToolUseId) return routed;
  if (routed.threadKey) return routed;
  if (!hasRouteableNonBashToolActivity(routed.content)) return routed;
  if (shouldPreserveRoutingErrorForRecentThreadFallback(routed.threadRoutingError)) return routed;

  const fallbackRoute = inferRecentKnownQuestThreadRoute(history);
  if (!fallbackRoute) return routed;
  const { threadRoutingError: _threadRoutingError, ...routeable } = routed;
  return {
    ...routeable,
    threadKey: fallbackRoute.threadKey,
    ...(fallbackRoute.questId ? { questId: fallbackRoute.questId } : {}),
    ...(fallbackRoute.threadRefs?.length ? { threadRefs: fallbackRoute.threadRefs } : {}),
  };
}

export function clearLeaderThreadStatusForActivity(
  session: LeaderThreadStatusSessionLike,
  route: ThreadRouteMetadata | null | undefined,
  anchor: { messageId: string; timestamp: number },
): boolean {
  if (!route) return false;
  const key = routeKey(route);
  const current = session.state.leaderThreadStatuses?.[key];
  if (!current || current.messageId === anchor.messageId) return false;

  const statuses = { ...(session.state.leaderThreadStatuses ?? {}) };
  delete statuses[key];
  writeLeaderThreadStatuses(session, statuses);
  return true;
}

/**
 * Put back the status a turn's own activity cleared in a thread, when the turn ended without a new
 * one and the old one is still right: `stands` judges it. A thread shows no status while its leader
 * works in it, and one line of commentary there does not end a wait or undo a result.
 */
export function restoreLeaderThreadStatus(
  session: LeaderThreadStatusSessionLike,
  key: string,
  stands: (status: LeaderThreadStatus) => boolean,
): void {
  const earlier = session.leaderThreadStatusesBeforeActivity?.[key];
  if (!earlier) return;
  delete session.leaderThreadStatusesBeforeActivity![key];
  if (session.state.leaderThreadStatuses?.[key] || !stands(earlier)) return;
  writeLeaderThreadStatuses(session, { ...(session.state.leaderThreadStatuses ?? {}), [key]: earlier });
}

export function clearLeaderThreadStatusForCoveredUserMessage(
  session: LeaderThreadStatusSessionLike,
  message: Extract<BrowserIncomingMessage, { type: "user_message" }>,
): boolean {
  if (message.leaderResponseCoverageVersion !== 1 || !message.id) return false;
  const threadKey = leaderResponseThreadKeyForUserMessage(message);
  // A new request ends the status for good.
  if (threadKey) delete session.leaderThreadStatusesBeforeActivity?.[routeKey(threadRouteForTarget(threadKey))];
  return threadKey
    ? clearLeaderThreadStatusForActivity(session, threadRouteForTarget(threadKey), {
        messageId: message.id,
        timestamp: message.timestamp,
      })
    : false;
}

export function hasUnresolvedLeaderNeedsInputForThread(
  session: Pick<LeaderReadyBlockerSessionLike, "notifications">,
  requestedThreadKey: string,
): boolean {
  const threadKey = threadStatusKey(requestedThreadKey);
  return (session.notifications ?? []).some(
    (notification) =>
      notification.category === "needs-input" &&
      !notification.done &&
      leaderResponseThreadKeyForUserMessage({
        type: "user_message",
        content: "",
        timestamp: notification.timestamp,
        id: notification.id,
        threadKey: notification.threadKey,
        questId: notification.questId,
        threadRefs: notification.threadRefs,
      }) === threadKey,
  );
}

export function clearLeaderReadyStatusesBlockedByNeedsInput(session: LeaderReadyBlockerSessionLike): boolean {
  const statuses = session.state.leaderThreadStatuses;
  if (!statuses) return false;
  let next: Record<string, LeaderThreadStatus> | null = null;
  for (const [key, status] of Object.entries(statuses)) {
    if (status.kind !== "ready" || !hasUnresolvedLeaderNeedsInputForThread(session, status.threadKey || key)) continue;
    next ??= { ...statuses };
    delete next[key];
  }
  if (!next) return false;
  writeLeaderThreadStatuses(session, next);
  return true;
}

export function recordLeaderThreadStatusMarkers(
  session: LeaderThreadStatusSessionLike,
  markers: ParsedThreadStatusMarker[] | undefined,
  anchor: { messageId: string; timestamp: number },
): LeaderThreadStatus[] {
  return updateLeaderThreadStatusesForAssistantOutput(session, markers, anchor).records;
}

export function updateLeaderThreadStatusesForAssistantOutput(
  session: LeaderThreadStatusSessionLike,
  markers: ParsedThreadStatusMarker[] | undefined,
  anchor: { messageId: string; timestamp: number },
  activityRoute?: ThreadRouteMetadata,
): LeaderThreadStatusUpdateResult {
  if (!markers?.length && !activityRoute) return { records: [], changed: false };

  const statuses = { ...(session.state.leaderThreadStatuses ?? {}) };
  const records: LeaderThreadStatus[] = [];
  const monitoredThreadKeys: string[] = [];
  const rejectedReadyRoutes: ThreadRouteMetadata[] = [];
  const markerThreadKeys = new Set<string>();
  let changed = false;
  for (const marker of markers ?? []) {
    const key = threadStatusKey(marker.target.threadKey);
    const blockedReady =
      marker.kind === "ready" &&
      session.id &&
      session.messageHistory &&
      (buildLeaderThreadResponseState(
        { id: session.id, messageHistory: session.messageHistory },
        marker.target.threadKey,
      ).projection.pendingMessageCount > 0 ||
        pendingLeaderAnswerInputsForThread(session, marker.target.threadKey).count > 0 ||
        hasUnresolvedLeaderNeedsInputForThread(session, marker.target.threadKey) ||
        // A side quest asked from this thread still owes its result here: the leader keeps the
        // status its own, and the outcome reminder says why its Ready did not stand.
        owedSideQuestsForThread(session, marker.target.threadKey).length > 0);
    if (blockedReady) {
      rejectedReadyRoutes.push(threadRouteForTarget(marker.target.threadKey));
      if (statuses[key]) {
        delete statuses[key];
        changed = true;
      }
      continue;
    }
    markerThreadKeys.add(key);
    const record: LeaderThreadStatus = {
      kind: marker.kind,
      label: marker.label,
      threadKey: marker.target.threadKey,
      ...(marker.target.questId ? { questId: marker.target.questId } : {}),
      summary: marker.summary,
      messageId: anchor.messageId,
      timestamp: anchor.timestamp,
      updatedAt: Date.now(),
    };
    statuses[key] = record;
    if (
      session.messageHistory &&
      recordMonitoredThreadResult(
        { state: session.state, messageHistory: session.messageHistory, notifications: session.notifications },
        record,
      )
    )
      monitoredThreadKeys.push(record.threadKey);
    records.push(record);
    changed = true;
  }

  if (activityRoute) {
    const touchedKey = routeKey(activityRoute);
    const current = statuses[touchedKey];
    if (current && current.messageId !== anchor.messageId && !markerThreadKeys.has(touchedKey)) {
      session.leaderThreadStatusesBeforeActivity = {
        ...session.leaderThreadStatusesBeforeActivity,
        [touchedKey]: current,
      };
      delete statuses[touchedKey];
      changed = true;
    }
  }

  if (changed) {
    writeLeaderThreadStatuses(session, statuses);
  }
  return {
    records,
    changed,
    ...(monitoredThreadKeys.length > 0 ? { monitoredThreadKeys } : {}),
    ...(rejectedReadyRoutes.length > 0 ? { rejectedReadyRoutes } : {}),
  };
}

/** The side quests on the leader's board that still owe their result to this thread (owedSideQuests). */
export function owedSideQuestsForThread(
  session: Pick<LeaderThreadStatusSessionLike, "id" | "messageHistory" | "board">,
  threadKey: string,
): OwedSideQuest[] {
  if (!session.id || !session.messageHistory || !session.board?.size) return [];
  return owedSideQuests(session.messageHistory, session.id, threadKey, session.board.values());
}

function findTriggeringTurnRoute(session: ThreadRoutingReminderSessionLike): ThreadRouteMetadata {
  const ids = session.userMessageIdsThisTurn ?? [];
  for (let index = ids.length - 1; index >= 0; index--) {
    const entry = session.messageHistory[ids[index]!] as BrowserIncomingMessage | undefined;
    const route = routeFromHistoryEntry(entry);
    if (route) return route;
  }
  return threadRouteForTarget("main");
}

function wasTriggeredByThreadRoutingReminder(session: ThreadRoutingReminderSessionLike): boolean {
  for (const historyIndex of session.userMessageIdsThisTurn ?? []) {
    const entry = session.messageHistory[historyIndex] as BrowserIncomingMessage | undefined;
    if (entry?.type !== "user_message") continue;
    if (entry.agentSource?.sessionId === THREAD_ROUTING_REMINDER_SOURCE_ID) return true;
  }
  return false;
}

function firstCurrentTurnHistoryIndex(session: ThreadRoutingReminderSessionLike): number {
  const ids = session.userMessageIdsThisTurn ?? [];
  if (ids.length === 0) return Math.max(0, session.messageHistory.length - 1);
  return Math.max(0, Math.min(...ids));
}

function findThreadRoutingErrorForCurrentTurn(session: ThreadRoutingReminderSessionLike): ThreadRoutingError | null {
  const startIndex = firstCurrentTurnHistoryIndex(session);
  for (let index = session.messageHistory.length - 1; index >= startIndex; index--) {
    const entry = session.messageHistory[index];
    if (!entry) continue;
    if (entry.type === "result") continue;
    if (
      entry.type === "assistant" &&
      entry.threadRoutingError &&
      entry.threadRoutingError.reason !== "invalid_answer_route" &&
      // An unmarked command loses nothing the user reads, and being told about it only made leaders
      // write to the user about markers.
      !(entry.threadRoutingError.source === "shell_command" && entry.threadRoutingError.reason === "missing")
    ) {
      return entry.threadRoutingError;
    }
  }
  return null;
}

/**
 * A `topic:<handle>` key this turn's leader output was routed to (by a marker, a shell comment or a
 * Thread status marker) that names no thread: a mistyped handle, or a topic's. The output is kept where it was
 * routed and shows in All; the leader is told, rather than the output refused.
 */
function findUnknownThreadKeyForCurrentTurn(session: ThreadRoutingReminderSessionLike): string | null {
  const startIndex = firstCurrentTurnHistoryIndex(session);
  for (let index = startIndex; index < session.messageHistory.length; index++) {
    const entry = session.messageHistory[index];
    if (entry?.type !== "assistant") continue;
    const keys = [entry.threadKey, ...(entry.threadStatusMarkers ?? []).map((marker) => marker.threadKey)];
    const unknown = keys.find((key): key is string => !!key && isUnknownThreadKey(key));
    if (unknown) return unknown;
  }
  return null;
}

/**
 * An answer this turn's leader wrote in Main that stays there: a new result (`[thread:main:A]`), or an
 * answer to a request Main owns. Main is only the leader's log; the user's Home lists threads, so they
 * would see it only by opening the log. Answers to requests other threads own are routed to those
 * threads by themselves, so they are fine. The answer is kept; the leader is told where it belongs.
 */
function findMainAnswerForCurrentTurn(session: ThreadRoutingReminderSessionLike): "result" | "request" | null {
  const startIndex = firstCurrentTurnHistoryIndex(session);
  for (let index = startIndex; index < session.messageHistory.length; index++) {
    const entry = session.messageHistory[index];
    if (entry?.type !== "assistant" || entry.leaderThreadRole !== "answer") continue;
    if ((entry.threadKey ?? "main") !== "main") continue;
    const ids = entry.threadAnswer?.answerUserMessageIds ?? entry.leaderAnswerUserMessageIds ?? [];
    if (ids.length === 0) return "result";
    const ownedByMain = ids.some((id) => {
      const request = findLeaderUserMessageById(session.messageHistory, id);
      return !!request && (leaderResponseThreadKeyForUserMessage(request.message) ?? "main") === "main";
    });
    if (ownedByMain) return "request";
  }
  return null;
}

/** The reminder for a leader's answer left in Main. */
export function buildMainAnswerReminderContent(kind: "result" | "request"): string {
  return [
    THREAD_ROUTING_REMINDER_HEADER,
    kind === "result"
      ? "You posted a new result in Main (`[thread:main:A]`). Main is only your log: the user's Home lists threads, so they won't see it there."
      : "You answered a request in Main. Main is only your log: the user's Home lists threads, so they see the answer only by opening the log.",
    'Post what the user should read in the thread it is about (`[thread:q-N:A]`, `[thread:t-N:A]`), or open one first: `takode thread new "<subject>"`. For a request still waiting in Main, hand it to that thread (`takode thread handoff <thread> --user uN`) and answer there. Commentary and shell commands in Main are fine: they are your log.',
  ].join("\n");
}

/** The warning for leader output routed to a key that names no thread. */
export function buildUnknownThreadReminderContent(threadKey: string): string {
  return [
    THREAD_ROUTING_REMINDER_HEADER,
    `Unknown thread \`${threadKey}\`: no thread has that address (a topic's handle names no thread: topics are tags), so your output there shows in no thread view (only in All).`,
    describeClosestThreads(threadKey),
    "Thread addresses (`t-N`) come from the `[thread:t-N]` tag on the user's messages in that thread and from `takode thread new`. Post again in the thread you meant (`[thread:t-N:C]`, `:A:uN`, or a quest); answers to requests still follow the requests they name.",
  ].join("\n");
}

export function buildThreadRoutingReminderForCompletedTurn(
  session: ThreadRoutingReminderSessionLike,
): ThreadRoutingReminderInjection | null {
  if (wasTriggeredByThreadRoutingReminder(session)) return null;
  const error = findThreadRoutingErrorForCurrentTurn(session);
  if (!error) {
    const unknownThread = findUnknownThreadKeyForCurrentTurn(session);
    const mainAnswer = unknownThread ? null : findMainAnswerForCurrentTurn(session);
    const content = unknownThread
      ? buildUnknownThreadReminderContent(unknownThread)
      : mainAnswer
        ? buildMainAnswerReminderContent(mainAnswer)
        : null;
    return content
      ? {
          content,
          route: findTriggeringTurnRoute(session),
          agentSource: {
            sessionId: THREAD_ROUTING_REMINDER_SOURCE_ID,
            sessionLabel: THREAD_ROUTING_REMINDER_SOURCE_LABEL,
          },
        }
      : null;
  }
  return {
    content: buildThreadRoutingReminderContent({
      reason: error.reason,
      ...(error.source ? { source: error.source } : {}),
      ...(error.marker ? { marker: error.marker } : {}),
    }),
    route: findTriggeringTurnRoute(session),
    agentSource: {
      sessionId: THREAD_ROUTING_REMINDER_SOURCE_ID,
      sessionLabel: THREAD_ROUTING_REMINDER_SOURCE_LABEL,
    },
  };
}
