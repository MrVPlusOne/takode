import type {
  ChatMessage,
  PendingCodexInput,
  PendingUserUpload,
  SessionNotification,
  ThreadAttachmentMarker,
  ThreadAttachmentMovementSummary,
} from "../types.js";
import {
  inferThreadTargetFromTextContent,
  isQuestThreadKey,
  normalizeThreadTarget,
} from "../../shared/thread-routing.js";
import { threadStatusKey } from "../../shared/thread-status-marker.js";
import { isTopicViewKey, normalizeTopicKey } from "../../shared/topic-thread-key.js";
import { leaderResponseOriginalThreadKey } from "../../shared/leader-thread-response-routing.js";

export const MAIN_THREAD_KEY = "main";
export const ALL_THREADS_KEY = "all";
/**
 * What Main's messages are called where they are listed: a leader has a Home instead of
 * a Main conversation, and reads Main's messages in its leader log.
 */
export const LEADER_LOG_LABEL = "Leader log";

export function normalizeThreadKey(threadKey: string): string {
  const normalized = threadKey.trim().toLowerCase();
  return normalizeTopicKey(normalized) ?? normalized;
}

export function isMainThreadKey(threadKey: string): boolean {
  return normalizeThreadKey(threadKey) === MAIN_THREAD_KEY;
}

/** A topic conversation's quests, as the server sent them with the view's latest window. */
const topicViewMembers = new Map<string, readonly string[]>();

export function rememberTopicViewMembers(viewKey: string, members: readonly string[]): void {
  topicViewMembers.set(normalizeThreadKey(viewKey), members.map(normalizeThreadKey));
}

/**
 * Whether a feed for `viewKey` shows `threadKey`'s work: the thread itself, or a topic
 * conversation holding it (by the server's membership).
 */
export function threadViewShows(viewKey: string, threadKey: string): boolean {
  const view = normalizeThreadKey(viewKey);
  const thread = normalizeThreadKey(threadKey);
  return view === thread || (topicViewMembers.get(view)?.includes(thread) ?? false);
}

export function isAllThreadsKey(threadKey: string): boolean {
  return normalizeThreadKey(threadKey) === ALL_THREADS_KEY;
}

export function isThreadAttachmentMarkerMessage(message: ChatMessage): boolean {
  return !!message.metadata?.threadAttachmentMarker;
}

export function isCrossThreadActivityMarkerMessage(message: ChatMessage): boolean {
  return !!message.metadata?.crossThreadActivityMarker;
}

export function formatThreadAttachmentMarkerSummary(marker: ThreadAttachmentMarker): string {
  const destination = marker.questId ?? marker.threadKey;
  const countLabel = `${marker.count} message${marker.count === 1 ? "" : "s"}`;
  return `${countLabel} moved to ${destination}`;
}

export function formatThreadAttachmentMarkerDetails(marker: ThreadAttachmentMarker): string {
  const parts: string[] = [];
  if (marker.ranges.length > 0) {
    parts.push(`Ranges: ${marker.ranges.join(", ")}`);
  }
  if (marker.messageIds.length > 0) {
    parts.push(`Message ids: ${marker.messageIds.join(", ")}`);
  }
  return parts.join(" · ");
}

export function formatThreadAttachmentMarkerDetail(marker: ThreadAttachmentMarker): string {
  const destination = marker.questId ?? marker.threadKey;
  const countLabel = `${marker.count} ${marker.count === 1 ? "message" : "messages"}`;
  const details = formatThreadAttachmentMarkerDetails(marker);
  return `${countLabel} moved to thread:${destination}${details ? ` · ${details}` : ""}`;
}

export function formatThreadAttachmentMovementSummary(summary: ThreadAttachmentMovementSummary): string {
  const countLabel = `${summary.count} ${summary.count === 1 ? "message" : "messages"}`;
  return `${countLabel} moved to ${formatThreadLabel(summary.questId ?? summary.threadKey)}`;
}

export function threadAttachmentMarkerTargetKey(marker: ThreadAttachmentMarker): string {
  return normalizeThreadKey(marker.threadKey || marker.questId || "");
}

export function summarizeThreadAttachmentMarkersForThread(
  messages: ReadonlyArray<ChatMessage>,
  threadKey: string,
): ThreadAttachmentMovementSummary | null {
  const target = normalizeThreadKey(threadKey);
  if (!target || isMainThreadKey(target)) return null;

  let count = 0;
  let questId: string | undefined;
  const details: string[] = [];
  const markerIds: string[] = [];
  for (const message of messages) {
    const marker = message.metadata?.threadAttachmentMarker;
    if (!marker || threadAttachmentMarkerTargetKey(marker) !== target) continue;
    count += marker.count;
    questId ??= marker.questId;
    markerIds.push(marker.id);
    details.push(formatThreadAttachmentMarkerDetail(marker));
  }

  if (count === 0) return null;
  return { threadKey: target, ...(questId ? { questId } : {}), count, details, markerIds };
}

function normalizedRouteKeys(message: ChatMessage): Set<string> {
  const keys = new Set<string>();
  const add = (value: string | undefined) => {
    if (!value) return;
    const normalized = normalizeThreadKey(value);
    if (!normalized || normalized === MAIN_THREAD_KEY) return;
    keys.add(normalized);
  };

  const metadata = message.metadata;
  add(metadata?.threadKey);
  add(metadata?.questId);
  for (const ref of metadata?.threadRefs ?? []) {
    add(ref.threadKey);
    add(ref.questId);
  }
  const inferred = inferredHerdEventRoute(message);
  add(inferred?.threadKey);
  add(inferred?.questId);
  return keys;
}

/** The first of `questIds` a message is routed to, for a topic conversation's quest boundaries. */
export function topicMemberOfMessage(message: ChatMessage, questIds: readonly string[]): string | null {
  if (isThreadAttachmentMarkerMessage(message)) return null;
  // The message's own thread first: an answer in one quest often mentions another.
  const metadata = message.metadata;
  const inferred = inferredHerdEventRoute(message);
  for (const primary of [metadata?.threadKey, metadata?.questId, inferred?.threadKey, inferred?.questId]) {
    const key = primary ? normalizeThreadKey(primary) : "";
    if (questIds.includes(key)) return key;
  }
  const keys = normalizedRouteKeys(message);
  return questIds.find((questId) => keys.has(questId)) ?? null;
}

function messageHasThreadRef(message: ChatMessage, threadKey: string): boolean {
  if (isThreadAttachmentMarkerMessage(message)) return false;
  return normalizedRouteKeys(message).has(normalizeThreadKey(threadKey));
}

function messageThreadStatusMarkersForThread(message: ChatMessage, threadKey: string) {
  const target = normalizeThreadKey(threadKey);
  return (message.metadata?.threadStatusMarkers ?? []).filter((marker) => threadStatusKey(marker.threadKey) === target);
}

function projectThreadStatusOnlyMessage(message: ChatMessage, threadKey: string): ChatMessage | null {
  const markers = messageThreadStatusMarkersForThread(message, threadKey);
  if (markers.length === 0) return null;
  const { notification: _notification, ...messageWithoutNotification } = message;
  return {
    ...messageWithoutNotification,
    id: `thread-status:${normalizeThreadKey(threadKey)}:${message.id}`,
    content: "",
    contentBlocks: [],
    metadata: {
      threadStatusMarkers: markers,
    },
  };
}

export function recoverRoutedNotificationSourceMessages(
  messages: ChatMessage[],
  notifications: ReadonlyArray<SessionNotification> | undefined,
  threadKey: string,
): ChatMessage[] {
  const normalizedThreadKey = normalizeThreadKey(threadKey);
  if (isMainThreadKey(normalizedThreadKey) || isAllThreadsKey(normalizedThreadKey) || !notifications?.length) {
    return messages;
  }

  const sourceRoutes = notificationSourceRoutesByMessageId(notifications, normalizedThreadKey);
  if (sourceRoutes.size === 0) return messages;

  let changed = false;
  const recovered = messages.map((message) => {
    const route = sourceRoutes.get(message.id);
    if (!route || messageHasThreadRef(message, route.threadKey)) return message;
    changed = true;
    return {
      ...message,
      metadata: {
        ...message.metadata,
        threadRefs: [
          ...(message.metadata?.threadRefs ?? []),
          {
            threadKey: route.threadKey,
            ...(route.questId ? { questId: route.questId } : {}),
            source: "inferred" as const,
          },
        ],
      },
    };
  });

  return changed ? recovered : messages;
}

/**
 * Messages that carry this thread's needs-input prompts, open or answered. Collapsed
 * turns keep them visible: the user's next message usually answers that prompt.
 */
export function collectNeedsInputAnchorMessageIds(
  notifications: ReadonlyArray<SessionNotification> | undefined,
  threadKey: string,
): Set<string> {
  const normalizedThreadKey = normalizeThreadKey(threadKey);
  const ids = new Set<string>();
  if (isAllThreadsKey(normalizedThreadKey) || !notifications?.length) return ids;

  for (const notification of notifications) {
    if (notification.category !== "needs-input" || !notification.messageId) continue;
    const route = routeFromNotification(notification);
    const belongsToSelectedThread = isMainThreadKey(normalizedThreadKey)
      ? route === null
      : route?.threadKey === normalizedThreadKey;
    if (belongsToSelectedThread) ids.add(notification.messageId);
  }
  return ids;
}

export function collectRetainedNotificationSourceMessageIds(
  notifications: ReadonlyArray<SessionNotification> | undefined,
  threadKey: string,
): Set<string> {
  const normalizedThreadKey = normalizeThreadKey(threadKey);
  if (isAllThreadsKey(normalizedThreadKey) || !notifications?.length) {
    return new Set();
  }
  if (isMainThreadKey(normalizedThreadKey)) return mainNotificationSourceMessageIds(notifications);
  return new Set(notificationSourceRoutesByMessageId(notifications, normalizedThreadKey).keys());
}

function mainNotificationSourceMessageIds(notifications: ReadonlyArray<SessionNotification>): Set<string> {
  const ids = new Set<string>();
  for (const notification of notifications) {
    if (notification.done || !notification.messageId) continue;
    if (routeFromNotification(notification)) continue;
    ids.add(notification.messageId);
  }
  return ids;
}

function notificationSourceRoutesByMessageId(
  notifications: ReadonlyArray<SessionNotification>,
  threadKey: string,
): Map<string, { threadKey: string; questId?: string }> {
  const routes = new Map<string, { threadKey: string; questId?: string }>();
  for (const notification of notifications) {
    if (notification.done || notification.category !== "needs-input" || !notification.messageId) continue;
    const route = routeFromNotification(notification);
    if (!route || route.threadKey !== threadKey) continue;
    routes.set(notification.messageId, route);
  }
  return routes;
}

function routeFromNotification(notification: SessionNotification): { threadKey: string; questId?: string } | null {
  const rawTarget =
    notification.threadKey ??
    notification.questId ??
    notification.threadRefs?.find((ref) => ref.threadKey || ref.questId)?.threadKey ??
    notification.threadRefs?.find((ref) => ref.questId)?.questId;
  if (!rawTarget) return null;
  const target = normalizeThreadTarget(rawTarget) ?? { threadKey: normalizeThreadKey(rawTarget) };
  if (!target.threadKey || isMainThreadKey(target.threadKey)) return null;
  return {
    threadKey: target.threadKey,
    ...(target.questId ? { questId: target.questId } : notification.questId ? { questId: notification.questId } : {}),
  };
}

function contentBlockToolUseId(block: NonNullable<ChatMessage["contentBlocks"]>[number]): string | null {
  if (block.type === "tool_use") return block.id;
  if (block.type === "tool_result") return block.tool_use_id;
  return null;
}

export function messageToolUseIds(message: ChatMessage): string[] {
  return (message.contentBlocks ?? []).map(contentBlockToolUseId).filter((id): id is string => Boolean(id));
}

export function collectMessageToolUseIds(messages: ChatMessage[]): Set<string> {
  const ids = new Set<string>();
  for (const message of messages) {
    for (const toolUseId of messageToolUseIds(message)) {
      ids.add(toolUseId);
    }
  }
  return ids;
}

function hasExplicitNonMainRoute(message: ChatMessage): boolean {
  if (isThreadAttachmentMarkerMessage(message)) return false;
  if (message.metadata && leaderResponseOriginalThreadKey(message.metadata) === MAIN_THREAD_KEY) return false;
  const inferred = inferredHerdEventRoute(message);
  if (inferred) return true;
  const metadata = message.metadata;
  if (!metadata) return false;

  if (metadata.threadKey && !isMainThreadKey(metadata.threadKey)) return true;
  if (metadata.questId && !isMainThreadKey(metadata.questId)) return true;
  return (metadata.threadRefs ?? []).some((ref) => ref.source !== "backfill" && !isMainThreadKey(ref.threadKey));
}

function explicitNonMainRoute(message: ChatMessage): { threadKey: string; questId?: string } | null {
  const metadata = message.metadata;
  if (metadata) {
    if (metadata.threadKey && !isMainThreadKey(metadata.threadKey)) {
      return {
        threadKey: normalizeThreadKey(metadata.threadKey),
        ...(metadata.questId ? { questId: metadata.questId } : {}),
      };
    }
    if (metadata.questId && !isMainThreadKey(metadata.questId)) {
      return { threadKey: normalizeThreadKey(metadata.questId), questId: metadata.questId };
    }
    const ref = (metadata.threadRefs ?? []).find((candidate) => {
      return candidate.source !== "backfill" && !isMainThreadKey(candidate.threadKey);
    });
    if (ref) {
      return {
        threadKey: normalizeThreadKey(ref.threadKey),
        ...(ref.questId ? { questId: ref.questId } : {}),
      };
    }
  }
  return inferredHerdEventRoute(message);
}

function isHerdEventMessage(message: ChatMessage): boolean {
  return message.agentSource?.sessionId === "herd-events";
}

function inferredHerdEventRoute(message: ChatMessage): { threadKey: string; questId?: string } | null {
  if (!isHerdEventMessage(message) || typeof message.content !== "string") return null;
  const target = inferThreadTargetFromTextContent(message.content);
  if (!target || isMainThreadKey(target.threadKey)) return null;
  return {
    threadKey: normalizeThreadKey(target.threadKey),
    ...(target.questId ? { questId: target.questId } : {}),
  };
}

function buildCrossThreadActivityMarker(
  hiddenMessages: ChatMessage[],
  route: { threadKey: string; questId?: string },
): ChatMessage {
  const first = hiddenMessages[0];
  const last = hiddenMessages[hiddenMessages.length - 1] ?? first;
  const destination = route.questId ?? route.threadKey;
  const count = hiddenMessages.length;
  const countLabel = `${count} ${count === 1 ? "activity" : "activities"}`;
  return {
    id: `cross-thread-activity:${route.threadKey}:${first.id}`,
    role: "system",
    content: `${countLabel} in thread:${destination}`,
    timestamp: last.timestamp,
    ephemeral: true,
    metadata: {
      threadKey: route.threadKey,
      ...(route.questId ? { questId: route.questId } : {}),
      crossThreadActivityMarker: {
        threadKey: route.threadKey,
        ...(route.questId ? { questId: route.questId } : {}),
        count,
        firstMessageId: first.id,
        lastMessageId: last.id,
        ...(typeof first.historyIndex === "number" ? { firstHistoryIndex: first.historyIndex } : {}),
        ...(typeof last.historyIndex === "number" ? { lastHistoryIndex: last.historyIndex } : {}),
        startedAt: first.timestamp,
        updatedAt: last.timestamp,
      },
    },
  };
}

function filterMainThreadMessages(messages: ChatMessage[]): ChatMessage[] {
  const projected: ChatMessage[] = [];
  let hiddenRun: ChatMessage[] = [];
  let hiddenRunRoute: { threadKey: string; questId?: string } | null = null;

  const flushHiddenRun = () => {
    if (!hiddenRunRoute || hiddenRun.length === 0) return;
    if (!isQuestThreadKey(hiddenRunRoute.threadKey)) {
      projected.push(buildCrossThreadActivityMarker(hiddenRun, hiddenRunRoute));
    }
    hiddenRun = [];
    hiddenRunRoute = null;
  };

  for (const message of messages) {
    if (isCrossThreadActivityMarkerMessage(message)) {
      flushHiddenRun();
      projected.push(message);
      continue;
    }
    if (isThreadAttachmentMarkerMessage(message)) {
      flushHiddenRun();
      continue;
    }
    if (!hasExplicitNonMainRoute(message)) {
      flushHiddenRun();
      projected.push(message);
      continue;
    }

    const mainStatusOnlyMessage = projectThreadStatusOnlyMessage(message, MAIN_THREAD_KEY);
    if (mainStatusOnlyMessage) {
      flushHiddenRun();
      projected.push(mainStatusOnlyMessage);
    }

    const route = explicitNonMainRoute(message);
    if (!route) continue;
    if (isHerdEventMessage(message)) continue;
    if (hiddenRunRoute && hiddenRunRoute.threadKey !== route.threadKey) {
      flushHiddenRun();
    }
    hiddenRunRoute = route;
    hiddenRun.push(message);
  }
  flushHiddenRun();
  return projected;
}

function filterQuestThreadMessages(messages: ChatMessage[], threadKey: string): ChatMessage[] {
  const includedToolUseIds = new Set<string>();
  for (const message of messages) {
    if (!messageHasThreadRef(message, threadKey)) continue;
    for (const toolUseId of messageToolUseIds(message)) {
      includedToolUseIds.add(toolUseId);
    }
  }

  const projected: ChatMessage[] = [];
  for (const message of messages) {
    if (messageHasThreadRef(message, threadKey)) {
      projected.push(message);
      continue;
    }
    if (message.parentToolUseId && includedToolUseIds.has(message.parentToolUseId)) {
      projected.push(message);
      continue;
    }
    if (messageToolUseIds(message).some((toolUseId) => includedToolUseIds.has(toolUseId))) {
      projected.push(message);
      continue;
    }

    const statusOnlyMessage = projectThreadStatusOnlyMessage(message, threadKey);
    if (statusOnlyMessage) projected.push(statusOnlyMessage);
  }
  return projected;
}

export function formatThreadLabel(threadKey: string): string {
  return isMainThreadKey(threadKey) ? "Main" : `thread:${threadKey}`;
}

/**
 * The messages a view shows. A message the server sent with its views (`viewKeys`, every live
 * message) shows by that list alone, or as the status line it carries for a thread the view
 * shows; others (history windows the server already chose, local fixtures) by the thread rules
 * below. A topic conversation has no rules of its own.
 */
export function filterMessagesForThread(messages: ChatMessage[], threadKey: string): ChatMessage[] {
  if (isAllThreadsKey(threadKey)) return messages;
  const view = normalizeThreadKey(threadKey);
  const shown: ChatMessage[] = [];
  let run: ChatMessage[] = [];
  const flushRun = () => {
    if (run.length === 0 || isTopicViewKey(view)) {
      run = [];
      return;
    }
    shown.push(...(isMainThreadKey(view) ? filterMainThreadMessages(run) : filterQuestThreadMessages(run, view)));
    run = [];
  };
  for (const message of messages) {
    const viewKeys = message.metadata?.viewKeys;
    if (!viewKeys) {
      run.push(message);
      continue;
    }
    flushRun();
    const item = viewKeys.includes(view) ? message : statusOnlyForView(message, view);
    if (item) shown.push(item);
  }
  flushRun();
  return shown;
}

/** The status line a message carries for a thread this view shows, if any. */
function statusOnlyForView(message: ChatMessage, view: string): ChatMessage | null {
  const threads = isTopicViewKey(view) ? [view, ...(topicViewMembers.get(view) ?? [])] : [view];
  for (const thread of threads) {
    const statusOnly = projectThreadStatusOnlyMessage(message, thread);
    if (statusOnly) return statusOnly;
  }
  return null;
}

/** The thread a pending message was sent in; null when it names none. */
export function pendingThreadKey(threadKey?: string, questId?: string): string | null {
  // A blank/invalid primary field must not hide an intact quest destination.
  // View keys such as All Threads are never model-input destinations.
  return (normalizeThreadTarget(threadKey ?? "") ?? normalizeThreadTarget(questId ?? ""))?.threadKey ?? null;
}

/**
 * The queued inputs a view shows: by the views the server sent with each (where its message will
 * show); an input with no known destination shows everywhere.
 */
export function filterPendingCodexInputsForThread(inputs: PendingCodexInput[], threadKey: string): PendingCodexInput[] {
  const target = normalizeThreadKey(threadKey);
  if (isAllThreadsKey(target)) return inputs;
  return inputs.filter((input) => !input.viewKeys || input.viewKeys.includes(target));
}

export function filterPendingUserUploadsForThread(
  uploads: PendingUserUpload[],
  threadKey: string,
): PendingUserUpload[] {
  const target = normalizeThreadKey(threadKey);
  // All Threads shows the messages themselves as they arrive, so a delivered copy would be a second one.
  if (isAllThreadsKey(target)) {
    const waiting = uploads.filter((upload) => upload.stage !== "delivered");
    return waiting.length === uploads.length ? uploads : waiting;
  }
  return uploads.filter((upload) => {
    const destination = pendingThreadKey(upload.threadKey, upload.questId);
    return destination === null || destination === target;
  });
}
