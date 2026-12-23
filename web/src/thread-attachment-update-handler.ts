import {
  getHistoryWindowTurnCount,
  HISTORY_WINDOW_SECTION_TURN_COUNT,
  HISTORY_WINDOW_VISIBLE_SECTION_COUNT,
} from "../shared/history-window.js";
import { MAIN_THREAD_KEY } from "../shared/thread-window.js";
import { useStore } from "./store.js";
import type { ChatMessage, ThreadAttachmentUpdate } from "./types.js";
import { normalizeHistoryMessageToChatMessages } from "./utils/history-message-normalization.js";
import { invalidateHistoryWindowCache, invalidateThreadWindowCache } from "./utils/history-window-cache.js";
import { recordFrontendPerfEntry } from "./utils/frontend-perf-recorder.js";
import { noteThreadBecameQuest, threadDestinationOf } from "./utils/leader-threads.js";
import { isAllThreadsKey, isMainThreadKey, normalizeThreadKey } from "./utils/thread-projection.js";
import { readDisplayedLeaderThreadKey, readLeaderSelectedThreadKey } from "./utils/thread-viewport.js";
import { latestThreadWindowRequest } from "./utils/latest-thread-window-request.js";
import { getSideViews } from "./utils/side-views.js";
import type { WsMessageHandlerDeps } from "./ws-handlers.js";
import type { WsIncomingMessageContext } from "./ws-message-context.js";

const APPLIED_UPDATE_ID_LIMIT = 200;

const appliedUpdateIdsBySession = new Map<string, Set<string>>();

type SafeThreadAttachmentUpdateEntry = ThreadAttachmentUpdate["updates"][number];

interface SafeThreadAttachmentUpdate {
  updateId: string;
  historyLength: number;
  affectedThreadKeys: string[];
  updates: SafeThreadAttachmentUpdateEntry[];
}

interface ApplyThreadAttachmentUpdateOptions {
  messageContext?: WsIncomingMessageContext;
}

export function applyThreadAttachmentUpdate(
  sessionId: string,
  update: ThreadAttachmentUpdate,
  deps: WsMessageHandlerDeps,
  options: ApplyThreadAttachmentUpdateOptions = {},
): void {
  const startedAt = perfNow();
  const context = options.messageContext;
  const replayed = context?.source === "event_replay";
  const coldBufferedReplay = context?.coldBufferedReplay === true;
  const normalized = normalizeThreadAttachmentUpdate(update);
  if (!normalized.ok) {
    const affectedThreadKeys = normalized.affectedThreadKeys;
    invalidateThreadAttachmentWindows(sessionId, affectedThreadKeys);
    const requested = requestVisibleConversationWindow(sessionId, deps, affectedThreadKeys);
    recordFrontendPerfEntry({
      kind: "thread_attachment_update_apply",
      timestamp: Date.now(),
      sessionId,
      ...normalized.stats,
      requestedHistoryWindowCount: requested.history,
      requestedThreadWindowCount: requested.thread,
      durationMs: perfNow() - startedAt,
      ok: false,
      recoveryReason: normalized.recoveryReason,
      applicationMode: "refetch_only",
      skippedLocalPatch: true,
      replayed,
      coldBufferedReplay,
    });
    return;
  }

  const safeUpdate = normalized.update;
  noteThreadsThatMovedOn(sessionId, safeUpdate);
  const stats = threadAttachmentUpdateStats(safeUpdate);
  const baseCheck = classifyThreadAttachmentUpdateApplication(sessionId, safeUpdate, { coldBufferedReplay });

  if (hasAppliedThreadAttachmentUpdate(sessionId, safeUpdate.updateId)) {
    recordFrontendPerfEntry({
      kind: "thread_attachment_update_apply",
      timestamp: Date.now(),
      sessionId,
      ...stats,
      requestedHistoryWindowCount: 0,
      requestedThreadWindowCount: 0,
      durationMs: perfNow() - startedAt,
      ok: true,
      deduped: true,
      applicationMode: "deduped",
      replayed,
      coldBufferedReplay,
      updateHistoryLength: safeUpdate.historyLength,
      knownAuthoritativeHistoryLength: baseCheck.knownAuthoritativeHistoryLength,
    });
    return;
  }

  if (baseCheck.mode === "refetch_only") {
    if (baseCheck.reason === "cold_buffered_replay_after_authoritative_sync") {
      recordFrontendPerfEntry({
        kind: "thread_attachment_update_apply",
        timestamp: Date.now(),
        sessionId,
        ...stats,
        requestedHistoryWindowCount: 0,
        requestedThreadWindowCount: 0,
        durationMs: perfNow() - startedAt,
        ok: true,
        applicationMode: "authoritative_noop",
        advisoryReason: baseCheck.reason,
        skippedLocalPatch: true,
        replayed,
        coldBufferedReplay,
        updateHistoryLength: safeUpdate.historyLength,
        knownAuthoritativeHistoryLength: baseCheck.knownAuthoritativeHistoryLength,
      });
      return;
    }
    invalidateThreadAttachmentWindows(sessionId, safeUpdate.affectedThreadKeys);
    const requested = requestVisibleConversationWindow(sessionId, deps, safeUpdate.affectedThreadKeys);
    recordFrontendPerfEntry({
      kind: "thread_attachment_update_apply",
      timestamp: Date.now(),
      sessionId,
      ...stats,
      requestedHistoryWindowCount: requested.history,
      requestedThreadWindowCount: requested.thread,
      durationMs: perfNow() - startedAt,
      ok: true,
      applicationMode: "refetch_only",
      advisoryReason: baseCheck.reason,
      skippedLocalPatch: true,
      replayed,
      coldBufferedReplay,
      updateHistoryLength: safeUpdate.historyLength,
      knownAuthoritativeHistoryLength: baseCheck.knownAuthoritativeHistoryLength,
    });
    return;
  }

  rememberAppliedThreadAttachmentUpdate(sessionId, safeUpdate.updateId);
  invalidateThreadAttachmentWindows(sessionId, safeUpdate.affectedThreadKeys);
  patchLoadedThreadRefs(sessionId, safeUpdate);
  appendThreadAttachmentMarkers(sessionId, safeUpdate);
  const requested = requestVisibleConversationWindow(sessionId, deps, safeUpdate.affectedThreadKeys);

  recordFrontendPerfEntry({
    kind: "thread_attachment_update_apply",
    timestamp: Date.now(),
    sessionId,
    ...stats,
    requestedHistoryWindowCount: requested.history,
    requestedThreadWindowCount: requested.thread,
    durationMs: perfNow() - startedAt,
    ok: true,
    applicationMode: "patched",
    replayed,
    coldBufferedReplay,
    updateHistoryLength: safeUpdate.historyLength,
    knownAuthoritativeHistoryLength: baseCheck.knownAuthoritativeHistoryLength,
  });
}

function normalizeThreadAttachmentUpdate(update: ThreadAttachmentUpdate):
  | { ok: true; update: SafeThreadAttachmentUpdate }
  | {
      ok: false;
      recoveryReason: string;
      affectedThreadKeys: string[];
      stats: ReturnType<typeof malformedThreadAttachmentUpdateStats>;
    } {
  const raw = update as unknown as Record<string, unknown>;
  const affectedThreadKeys = safeAffectedThreadKeys(raw);
  const recovery = (recoveryReason: string) => ({
    ok: false as const,
    recoveryReason,
    affectedThreadKeys,
    stats: malformedThreadAttachmentUpdateStats(raw, affectedThreadKeys),
  });

  if (raw.version !== 1) return recovery("unsupported_version");
  if (typeof raw.updateId !== "string" || !raw.updateId.trim()) return recovery("missing_update_id");
  if (!isSafeHistoryLength(raw.historyLength)) return recovery("invalid_history_length");
  if (!Array.isArray(raw.affectedThreadKeys)) return recovery("invalid_affected_thread_keys");
  if (affectedThreadKeys.length !== raw.affectedThreadKeys.length) return recovery("invalid_affected_thread_keys");
  if (!Array.isArray(raw.updates)) return recovery("missing_updates");

  for (const item of raw.updates) {
    if (!isRecord(item)) return recovery("invalid_update_entry");
    if (!Array.isArray(item.markers)) return recovery("invalid_markers");
    if (!item.markers.every(isValidThreadAttachmentMarkerRecord)) return recovery("invalid_markers");
    if (
      !Array.isArray(item.markerHistoryIndices) ||
      item.markerHistoryIndices.length !== item.markers.length ||
      !item.markerHistoryIndices.every(isSafeHistoryIndex)
    ) {
      return recovery("invalid_marker_history_indices");
    }
    if (!Array.isArray(item.changedMessages)) return recovery("invalid_changed_messages");
    if (!item.changedMessages.every(isValidChangedMessageRecord)) return recovery("invalid_changed_message_record");
  }

  return {
    ok: true,
    update: {
      updateId: raw.updateId,
      historyLength: raw.historyLength,
      affectedThreadKeys,
      updates: raw.updates as SafeThreadAttachmentUpdateEntry[],
    },
  };
}

function classifyThreadAttachmentUpdateApplication(
  sessionId: string,
  update: SafeThreadAttachmentUpdate,
  input: { coldBufferedReplay: boolean },
):
  | { mode: "patched"; knownAuthoritativeHistoryLength?: number }
  | { mode: "refetch_only"; reason: string; knownAuthoritativeHistoryLength?: number } {
  const knownAuthoritativeHistoryLength = getKnownAuthoritativeHistoryLength(sessionId);
  if (input.coldBufferedReplay) {
    return {
      mode: "refetch_only",
      reason: "cold_buffered_replay_after_authoritative_sync",
      knownAuthoritativeHistoryLength,
    };
  }
  if (hasAuthoritativeAttachmentMarker(sessionId, update)) {
    return { mode: "refetch_only", reason: "authoritative_marker_present", knownAuthoritativeHistoryLength };
  }
  if (typeof knownAuthoritativeHistoryLength === "number" && knownAuthoritativeHistoryLength >= update.historyLength) {
    return { mode: "refetch_only", reason: "stale_or_already_advanced_history", knownAuthoritativeHistoryLength };
  }
  return { mode: "patched", knownAuthoritativeHistoryLength };
}

function getKnownAuthoritativeHistoryLength(sessionId: string): number | undefined {
  const store = useStore.getState();
  const candidates: number[] = [];
  const projectionLength = store.leaderProjections.get(sessionId)?.sourceHistoryLength;
  if (isSafeHistoryLength(projectionLength)) candidates.push(projectionLength);
  for (const window of store.threadWindows.get(sessionId)?.values() ?? []) {
    if (isSafeHistoryLength(window.source_history_length)) candidates.push(window.source_history_length);
  }
  const loadedHistoryLength = loadedMessagesHistoryLength(store.messages.get(sessionId) ?? []);
  if (typeof loadedHistoryLength === "number") candidates.push(loadedHistoryLength);
  return candidates.length > 0 ? Math.max(...candidates) : undefined;
}

function loadedMessagesHistoryLength(messages: ReadonlyArray<ChatMessage>): number | undefined {
  let maxIndex = -1;
  for (const message of messages) {
    if (isSafeHistoryIndex(message.historyIndex)) maxIndex = Math.max(maxIndex, message.historyIndex);
  }
  return maxIndex >= 0 ? maxIndex + 1 : undefined;
}

function hasAuthoritativeAttachmentMarker(sessionId: string, update: SafeThreadAttachmentUpdate): boolean {
  const markerKeys = threadAttachmentUpdateMarkerKeys(update);
  if (markerKeys.size === 0) return false;
  const store = useStore.getState();
  if (messagesContainAttachmentMarker(store.messages.get(sessionId) ?? [], markerKeys)) return true;
  for (const messages of store.threadWindowMessages.get(sessionId)?.values() ?? []) {
    if (messagesContainAttachmentMarker(messages, markerKeys)) return true;
  }
  return false;
}

function messagesContainAttachmentMarker(
  messages: ReadonlyArray<ChatMessage>,
  markerKeys: ReadonlySet<string>,
): boolean {
  for (const message of messages) {
    const marker = message.metadata?.threadAttachmentMarker;
    if (!marker) continue;
    if (markerKeys.has(marker.id) || markerKeys.has(marker.markerKey)) return true;
  }
  return false;
}

function threadAttachmentUpdateMarkerKeys(update: SafeThreadAttachmentUpdate): Set<string> {
  const keys = new Set<string>();
  for (const item of update.updates) {
    for (const marker of item.markers) {
      keys.add(marker.id);
      keys.add(marker.markerKey);
    }
  }
  return keys;
}

function hasAppliedThreadAttachmentUpdate(sessionId: string, updateId: string): boolean {
  return appliedUpdateIdsBySession.get(sessionId)?.has(updateId) ?? false;
}

function rememberAppliedThreadAttachmentUpdate(sessionId: string, updateId: string): void {
  const existing = appliedUpdateIdsBySession.get(sessionId) ?? new Set<string>();
  existing.add(updateId);
  while (existing.size > APPLIED_UPDATE_ID_LIMIT) {
    const oldest = existing.values().next().value;
    if (!oldest) break;
    existing.delete(oldest);
  }
  appliedUpdateIdsBySession.set(sessionId, existing);
}

/**
 * Drops the windows the moved messages make stale. A window on screen (the main view's thread or
 * one in a side column) stays shown instead, and its refresh comes back as changes to it: throwing
 * it away blanked the conversation into a loading page while messages were still arriving.
 */
function invalidateThreadAttachmentWindows(sessionId: string, affectedThreadKeys: string[]): void {
  const store = useStore.getState();
  invalidateHistoryWindowCache(sessionId);
  store.setHistoryWindow(sessionId, null);
  const shown = new Set([...getSideViews(sessionId), mainViewThreadKey(sessionId)]);
  for (const threadKey of uniqueThreadKeys(affectedThreadKeys)) {
    if (isMainThreadKey(threadKey) || isAllThreadsKey(threadKey) || shown.has(threadKey)) continue;
    invalidateThreadWindowCache(sessionId, threadKey);
    store.setThreadWindow(sessionId, threadKey, null);
  }
}

/**
 * Threads that became a quest's thread. A view showing one moves on to the quest once the browser
 * holds the quest's messages (`useReadyThreadDestination`), and keeps showing the thread until then.
 */
function noteThreadsThatMovedOn(sessionId: string, update: SafeThreadAttachmentUpdate): void {
  for (const item of update.updates) {
    if (!item.sourceBecameTarget || !item.source) continue;
    noteThreadBecameQuest(sessionId, normalizeThreadKey(item.source.threadKey), item.target.threadKey);
  }
}

function patchLoadedThreadRefs(sessionId: string, update: SafeThreadAttachmentUpdate): void {
  for (const item of update.updates) {
    const leftThread = item.sourceBecameTarget && item.source ? normalizeThreadKey(item.source.threadKey) : null;
    patchMovedMessages(sessionId, item.changedMessages, leftThread);
  }
}

/** `leftThread`: the thread the messages left for good, whose view keeps them until it moves on too. */
function patchMovedMessages(
  sessionId: string,
  changedMessages: SafeThreadAttachmentUpdateEntry["changedMessages"],
  leftThread: string | null,
): void {
  const store = useStore.getState();
  const messages = store.messages.get(sessionId) ?? [];
  for (const changed of changedMessages) {
    const message = findLoadedMessage(messages, changed.historyIndex, changed.messageId);
    if (!message) continue;
    // The views the message was first sent with no longer hold: take the server's new list, or
    // fall back to the thread rules when an older server sent none.
    const { viewKeys: _staleViewKeys, ...metadata } = message.metadata ?? {};
    store.updateMessage(sessionId, message.id, {
      metadata: {
        ...metadata,
        threadRefs: changed.threadRefs,
        ...(changed.viewKeys ? { viewKeys: [...changed.viewKeys, ...(leftThread ? [leftThread] : [])] } : {}),
      },
    });
  }
}

function findLoadedMessage(
  messages: ReadonlyArray<ChatMessage>,
  historyIndex: number,
  messageId: string,
): ChatMessage | undefined {
  return (
    messages.find((message) => message.historyIndex === historyIndex) ??
    messages.find((message) => message.id === messageId)
  );
}

function appendThreadAttachmentMarkers(sessionId: string, update: SafeThreadAttachmentUpdate): void {
  const store = useStore.getState();
  for (const item of update.updates) {
    item.markers.forEach((marker, index) => {
      const historyIndex = item.markerHistoryIndices[index] ?? -1;
      const [message] = normalizeHistoryMessageToChatMessages(marker, historyIndex);
      if (message) store.appendMessage(sessionId, message);
    });
  }
}

/**
 * Refreshes the conversations on screen that the moved messages changed: the main view's (it stays
 * the view the server keeps live) and those in side columns.
 */
function requestVisibleConversationWindow(
  sessionId: string,
  deps: WsMessageHandlerDeps,
  affectedThreadKeys: string[],
): { history: number; thread: number } {
  const mainKey = mainViewThreadKey(sessionId);
  const sideViews = getSideViews(sessionId);
  let thread = 0;
  for (const threadKey of uniqueThreadKeys(affectedThreadKeys)) {
    if (threadKey === mainKey || !sideViews.includes(threadKey) || threadDestinationOf(sessionId, threadKey)) continue;
    deps.sendToSession(sessionId, latestThreadWindowRequest(sessionId, threadKey, false));
    thread += 1;
  }
  // A thread that moved on is empty on the server; its view asks for the quest it became instead.
  if (mainKey === null || threadDestinationOf(sessionId, mainKey)) return { history: 0, thread };
  if (isLeaderSession(sessionId) && !isAllThreadsKey(mainKey)) {
    deps.sendToSession(sessionId, latestThreadWindowRequest(sessionId, mainKey, true));
    return { history: 0, thread: thread + 1 };
  }

  deps.sendToSession(sessionId, {
    type: "history_window_request",
    from_turn: -1,
    turn_count: getHistoryWindowTurnCount(HISTORY_WINDOW_VISIBLE_SECTION_COUNT, HISTORY_WINDOW_SECTION_TURN_COUNT),
    section_turn_count: HISTORY_WINDOW_SECTION_TURN_COUNT,
    visible_section_count: HISTORY_WINDOW_VISIBLE_SECTION_COUNT,
    activate_view: true,
  });
  return { history: 1, thread };
}

/** The thread the main view shows for the session, or null when another session is on screen. */
export function mainViewThreadKey(sessionId: string): string | null {
  if (useStore.getState().currentSessionId !== sessionId) return null;
  if (!isLeaderSession(sessionId)) return MAIN_THREAD_KEY;
  return normalizeThreadKey(
    readDisplayedLeaderThreadKey(sessionId) ?? readLeaderSelectedThreadKey(sessionId) ?? MAIN_THREAD_KEY,
  );
}

function isLeaderSession(sessionId: string): boolean {
  const store = useStore.getState();
  const sdkSession = store.sdkSessions.find((session) => session.sessionId === sessionId);
  return store.sessions.get(sessionId)?.isOrchestrator === true || sdkSession?.isOrchestrator === true;
}

function uniqueThreadKeys(threadKeys: string[]): string[] {
  const keys = new Set<string>();
  for (const threadKey of threadKeys) {
    const normalized = normalizeThreadKey(threadKey || MAIN_THREAD_KEY) || MAIN_THREAD_KEY;
    keys.add(normalized);
  }
  return [...keys];
}

function threadAttachmentUpdateStats(update: SafeThreadAttachmentUpdate): {
  updateCount: number;
  markerCount: number;
  changedMessageCount: number;
  affectedThreadCount: number;
} {
  return {
    updateCount: update.updates.length,
    markerCount: update.updates.reduce((count, item) => count + item.markers.length, 0),
    changedMessageCount: update.updates.reduce((count, item) => count + item.changedMessages.length, 0),
    affectedThreadCount: update.affectedThreadKeys.length,
  };
}

function malformedThreadAttachmentUpdateStats(
  raw: Record<string, unknown>,
  affectedThreadKeys: string[],
): {
  updateCount: number;
  markerCount: number;
  changedMessageCount: number;
  affectedThreadCount: number;
} {
  const updates = Array.isArray(raw.updates) ? raw.updates.filter(isRecord) : [];
  return {
    updateCount: updates.length,
    markerCount: updates.reduce((count, item) => count + (Array.isArray(item.markers) ? item.markers.length : 0), 0),
    changedMessageCount: updates.reduce(
      (count, item) => count + (Array.isArray(item.changedMessages) ? item.changedMessages.length : 0),
      0,
    ),
    affectedThreadCount: affectedThreadKeys.length,
  };
}

function safeAffectedThreadKeys(raw: Record<string, unknown>): string[] {
  const keys = new Set<string>();
  addThreadKeyValues(keys, raw.affectedThreadKeys);
  if (Array.isArray(raw.updates)) {
    for (const item of raw.updates) {
      if (!isRecord(item)) continue;
      addRouteKeys(keys, item.target);
      addRouteKeys(keys, item.source);
      if (!Array.isArray(item.markers)) continue;
      for (const marker of item.markers) addRouteKeys(keys, marker);
    }
  }
  return [...keys];
}

function addRouteKeys(keys: Set<string>, value: unknown): void {
  if (!isRecord(value)) return;
  addThreadKeyValues(keys, [value.threadKey, value.questId]);
}

function addThreadKeyValues(keys: Set<string>, values: unknown): void {
  if (!Array.isArray(values)) return;
  for (const value of values) {
    if (typeof value !== "string") continue;
    const normalized = normalizeThreadKey(value);
    if (normalized) keys.add(normalized);
  }
}

function isValidChangedMessageRecord(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (!isSafeHistoryIndex(value.historyIndex)) return false;
  if (typeof value.messageId !== "string" || !value.messageId.trim()) return false;
  if (!Array.isArray(value.threadRefs)) return false;
  return value.threadRefs.every(isValidThreadRefRecord);
}

function isValidThreadAttachmentMarkerRecord(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (value.type !== "thread_attachment_marker") return false;
  if (typeof value.id !== "string" || !value.id.trim()) return false;
  if (typeof value.markerKey !== "string" || !value.markerKey.trim()) return false;
  if (typeof value.threadKey !== "string" || !value.threadKey.trim()) return false;
  if (typeof value.timestamp !== "number" || !Number.isFinite(value.timestamp)) return false;
  if (typeof value.attachedAt !== "number" || !Number.isFinite(value.attachedAt)) return false;
  if (typeof value.attachedBy !== "string" || !value.attachedBy.trim()) return false;
  if (!isSafeHistoryIndex(value.count)) return false;
  if (!Array.isArray(value.messageIds) || !value.messageIds.every((item) => typeof item === "string")) return false;
  if (!Array.isArray(value.messageIndices) || !value.messageIndices.every(isSafeHistoryIndex)) return false;
  return Array.isArray(value.ranges) && value.ranges.every((item) => typeof item === "string");
}

function isValidThreadRefRecord(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (typeof value.threadKey !== "string" || !value.threadKey.trim()) return false;
  return typeof value.source === "string" && value.source.trim().length > 0;
}

function isSafeHistoryIndex(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isSafeHistoryLength(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function perfNow(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now();
}
