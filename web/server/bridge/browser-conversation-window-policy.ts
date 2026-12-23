import { viewKeysOfRoutes } from "../topic-views.js";
import { getHistoryWindowTurnCount } from "../../shared/history-window.js";
import { messageThreadKeys } from "../../shared/message-threads.js";
import { MAIN_THREAD_KEY, normalizeSelectedFeedThreadKey } from "../../shared/thread-window.js";
import { isQuestThreadKey, isTopicThreadKey } from "../../shared/thread-routing.js";
import type {
  ActiveTurnRoute,
  BrowserIncomingMessage,
  BrowserOutgoingMessage,
  BufferedBrowserEvent,
  InitialThreadWindowRequest,
  ReplayableBrowserIncomingMessage,
} from "../session-types.js";
import { findTurnBoundaries } from "../takode-messages.js";
import { isRootAgentHistoryMessage } from "../root-agent-feed-message.js";
import { routeFromHistoryEntry } from "../thread-routing-metadata.js";

export interface BoundedHistoryViewRequest {
  fromTurn: number;
  turnCount: number;
  sectionTurnCount: number;
  visibleSectionCount: number;
  cachedWindowHash?: string;
  targetMessageId?: string;
  targetHistoryIndex?: number;
  /** Through the newest turns, however many arrived since (`through_latest`). */
  throughLatest?: boolean;
}

export interface BoundedThreadViewRequest {
  threadKey: string;
  fromItem: number;
  itemCount: number;
  sectionItemCount: number;
  visibleItemCount: number;
  cachedWindowHash?: string;
  targetMessageId?: string;
  targetHistoryIndex?: number;
  /** Through the newest items, however many arrived since (`through_latest`). */
  throughLatest?: boolean;
}

export type BoundedConversationView =
  | { kind: "history"; request: BoundedHistoryViewRequest }
  | { kind: "thread"; request: BoundedThreadViewRequest };

export interface BrowserConversationWindowSocketData {
  conversationView?: BoundedConversationView;
  /**
   * Threads the browser shows beside its main view (a leader's side column), as it last said
   * (`side_views_update`, or with its subscribe): their live messages reach it too.
   */
  sideViews?: Set<string>;
  /**
   * The window each side view last asked for. A refresh re-sends it along with the main view's
   * (`sideViewRequestsToRefresh`): answers are accepted by rewriting history in place, so their
   * answer state reaches a view only in a refreshed window, not with the live messages.
   */
  sideViewRequests?: Map<string, BoundedThreadViewRequest>;
}

export function hasConnectedCurrentBuildBrowserViewingThread(
  sockets: Iterable<{ data?: unknown; readyState?: number }>,
  sourceThreadKey: string,
): boolean {
  const normalizedSource = normalizeSelectedFeedThreadKey(sourceThreadKey);
  if (!isConversationThreadKey(normalizedSource)) return false;
  for (const socket of sockets) {
    if (socket.readyState !== undefined && socket.readyState !== 1) continue;
    const data = socket.data as BrowserConversationWindowSocketData | undefined;
    const view = data?.conversationView;
    if (view?.kind !== "thread") continue;
    if (normalizeSelectedFeedThreadKey(view.request.threadKey) === normalizedSource) return true;
  }
  return false;
}

interface ConversationWindowSessionLike {
  messageHistory: BrowserIncomingMessage[];
  activeTurnRoute?: ActiveTurnRoute | null;
}

type SubscribedView = {
  initialThreadWindow: InitialThreadWindowRequest | null;
  historyWindowSectionTurnCount: number | undefined;
  historyWindowVisibleSectionCount: number | undefined;
};

/** Whether a subscribe asks for one thread or a part of the history, as every current browser does. */
export function isBoundedConversationSubscribe(input: SubscribedView): boolean {
  return !!input.initialThreadWindow || hasHistoryWindow(input);
}

function hasHistoryWindow(input: SubscribedView): boolean {
  return (input.historyWindowSectionTurnCount ?? 0) > 0 && (input.historyWindowVisibleSectionCount ?? 0) > 0;
}

export function prepareBoundedConversationSubscribe(input: {
  session: ConversationWindowSessionLike & { eventBuffer: BufferedBrowserEvent[]; nextEventSeq: number };
  socketData: BrowserConversationWindowSocketData;
  initialThreadWindow: InitialThreadWindowRequest | null;
  historyWindowSectionTurnCount: number | undefined;
  historyWindowVisibleSectionCount: number | undefined;
  historyWindowTargetMessageId: string | undefined;
  historyWindowTargetIndex: number | undefined;
  lastAckSeq: number;
  running: boolean;
  isHistoryBackedEvent: (message: ReplayableBrowserIncomingMessage) => boolean;
}): {
  boundedView: BoundedConversationView | null;
  syncThroughSeq: number;
  replayEvents: BufferedBrowserEvent[];
} {
  const withHistory = hasHistoryWindow(input);
  const turnCount = withHistory
    ? getHistoryWindowTurnCount(input.historyWindowVisibleSectionCount!, input.historyWindowSectionTurnCount!)
    : 0;
  const historyView = withHistory
    ? {
        fromTurn: Math.max(
          0,
          findTurnBoundaries(input.session.messageHistory, isRootAgentHistoryMessage).length - turnCount,
        ),
        turnCount,
        sectionTurnCount: input.historyWindowSectionTurnCount!,
        visibleSectionCount: input.historyWindowVisibleSectionCount!,
        targetMessageId: input.historyWindowTargetMessageId,
        targetHistoryIndex: input.historyWindowTargetIndex,
      }
    : null;
  const boundedView = configureBoundedConversationSubscribe({
    socketData: input.socketData,
    initialThreadWindow: input.initialThreadWindow,
    historyWindow: historyView,
  });
  const syncThroughSeq = Math.max(0, input.session.nextEventSeq - 1);
  const shouldReplay =
    (input.lastAckSeq === 0 && input.running) || (input.lastAckSeq > 0 && input.lastAckSeq < syncThroughSeq);
  const replayEvents =
    boundedView && shouldReplay
      ? filterCompletedStreamReplay(input.session.eventBuffer, syncThroughSeq).filter((event) => {
          if (input.lastAckSeq > 0 && event.seq <= input.lastAckSeq) return false;
          if (input.isHistoryBackedEvent(event.message as ReplayableBrowserIncomingMessage)) return false;
          return shouldDeliverBrowserEventToSocket(input.session, event.message, input.socketData);
        })
      : [];
  return { boundedView, syncThroughSeq, replayEvents };
}

function filterCompletedStreamReplay(events: BufferedBrowserEvent[], throughSeq: number): BufferedBrowserEvent[] {
  const completedTextScopes = new Set<string>();
  const completedThinkingScopes = new Set<string>();
  const completedOwners = new Set<string>();
  const completedToolIds = new Set<string>();
  let rootResultSeen = false;
  const retained: BufferedBrowserEvent[] = [];

  // Snapshot hydration replaces completed history without running the live
  // assistant/result handlers that clear its stream. Mirror those clears in
  // replay selection. Streams match by event order and ownership, never IDs or prose.
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index];
    if (event.seq > throughSeq) continue;
    const message = event.message;
    if (message.type === "tool_result_preview" && !message.codexSubagent) {
      for (const preview of message.previews) completedToolIds.add(preview.tool_use_id);
    }
    // Live tool progress is cleared by the tool's result preview and, for all
    // tools, by the turn result. Both are history-backed and never replayed,
    // so progress they cleared would otherwise stick in the running footer.
    // Codex command output is kept: the browser retains it as the transcript.
    if (
      message.type === "tool_progress" &&
      !message.codexSubagent &&
      (rootResultSeen || (completedToolIds.has(message.tool_use_id) && !message.output_delta))
    ) {
      continue;
    }
    if (message.type !== "assistant" && message.type !== "stream_event" && message.type !== "result") {
      retained.push(event);
      continue;
    }
    const owner = JSON.stringify([
      message.codexSubagent?.childId ?? null,
      message.codexSubagent?.parentChildId ?? null,
      message.codexSubagent?.rootTurnId ?? null,
    ]);
    if (message.type === "result") {
      // A root result also clears legacy parent-keyed streams; native
      // children keep their separate completion authority.
      completedOwners.add(owner);
      if (!message.codexSubagent) rootResultSeen = true;
      retained.push(event);
      continue;
    }
    const scope = JSON.stringify([owner, message.parent_tool_use_id ?? null]);
    if (message.type === "assistant") {
      const content = message.message?.content;
      if (
        Array.isArray(content) &&
        content.every((block) => block && typeof block === "object" && typeof block.type === "string")
      ) {
        completedTextScopes.add(scope);
        if (content.some((block) => block.type === "thinking")) completedThinkingScopes.add(scope);
      }
      retained.push(event);
      continue;
    }
    const payload = message.event as {
      type?: string;
      delta?: { type?: string };
      content_block?: { type?: string };
    };
    if (payload?.type === "message_stop") {
      completedTextScopes.add(scope);
      completedThinkingScopes.add(scope);
      retained.push(event);
      continue;
    }
    const kind =
      payload?.type === "content_block_delta"
        ? payload.delta?.type
        : payload?.type === "content_block_start"
          ? payload.content_block?.type
          : undefined;
    const text = kind === "text" || kind === "text_delta";
    const thinking = kind === "thinking" || kind === "thinking_delta";
    if (
      ((text || thinking) && completedOwners.has(owner)) ||
      (text && completedTextScopes.has(scope)) ||
      (thinking && completedThinkingScopes.has(scope))
    ) {
      continue;
    }
    retained.push(event);
  }
  return retained.reverse();
}

export function normalizeInitialThreadWindowRequest(
  request: InitialThreadWindowRequest | undefined,
  leaderSession: boolean,
): InitialThreadWindowRequest | null {
  if (!request || !leaderSession) return null;
  const threadKey = normalizeSelectedFeedThreadKey(request.thread_key);
  if (!isConversationThreadKey(threadKey)) return null;
  if (
    !Number.isFinite(request.from_item) ||
    !Number.isFinite(request.item_count) ||
    request.item_count <= 0 ||
    !Number.isFinite(request.section_item_count) ||
    request.section_item_count <= 0 ||
    !Number.isFinite(request.visible_item_count) ||
    request.visible_item_count <= 0
  ) {
    return null;
  }
  const targetMessageId = request.target_message_id?.trim();
  const targetHistoryIndex =
    typeof request.target_history_index === "number" && Number.isFinite(request.target_history_index)
      ? Math.max(0, Math.floor(request.target_history_index))
      : undefined;
  const cachedWindowHash = request.cached_window_hash?.trim();
  return {
    thread_key: threadKey,
    from_item: request.from_item < 0 ? -1 : Math.floor(request.from_item),
    item_count: Math.max(1, Math.floor(request.item_count)),
    section_item_count: Math.max(1, Math.floor(request.section_item_count)),
    visible_item_count: Math.max(1, Math.floor(request.visible_item_count)),
    // Kept for a target-centered window too: equal content still validates as a cache hit.
    ...(cachedWindowHash ? { cached_window_hash: cachedWindowHash } : {}),
    ...(targetMessageId ? { target_message_id: targetMessageId } : {}),
    ...(targetHistoryIndex === undefined ? {} : { target_history_index: targetHistoryIndex }),
  };
}

export function configureBoundedConversationSubscribe(input: {
  socketData: BrowserConversationWindowSocketData;
  initialThreadWindow: InitialThreadWindowRequest | null;
  historyWindow: BoundedHistoryViewRequest | null;
}): BoundedConversationView | null {
  const view = input.initialThreadWindow
    ? threadViewFromInitialRequest(input.initialThreadWindow)
    : input.historyWindow
      ? ({ kind: "history", request: input.historyWindow } as const)
      : null;
  if (!view) {
    delete input.socketData.conversationView;
    return null;
  }
  input.socketData.conversationView = view;
  return view;
}

export function setBoundedHistoryView(
  socketData: BrowserConversationWindowSocketData,
  request: BoundedHistoryViewRequest,
): void {
  if (!socketData.conversationView) return;
  socketData.conversationView = { kind: "history", request };
}

export function setBoundedThreadView(
  socketData: BrowserConversationWindowSocketData,
  request: BoundedThreadViewRequest,
): void {
  if (!socketData.conversationView) return;
  socketData.conversationView = {
    kind: "thread",
    request: { ...request, threadKey: normalizeSelectedFeedThreadKey(request.threadKey) },
  };
}

/** Records the threads a browser shows beside its main view; an empty list clears them. */
export function setSideViews(socketData: BrowserConversationWindowSocketData, threadKeys: readonly string[]): void {
  const keys = threadKeys.filter((key) => typeof key === "string" && key).map(normalizeSelectedFeedThreadKey);
  if (keys.length === 0) delete socketData.sideViews;
  else socketData.sideViews = new Set(keys);
  for (const key of socketData.sideViewRequests?.keys() ?? []) {
    if (!socketData.sideViews?.has(key)) socketData.sideViewRequests!.delete(key);
  }
}

/** The side views' windows a refresh re-sends: each shown side view's last request, unless the main view shows it. */
export function sideViewRequestsToRefresh(socketData: BrowserConversationWindowSocketData): BoundedThreadViewRequest[] {
  const view = socketData.conversationView;
  const mainKey = view?.kind === "thread" ? normalizeSelectedFeedThreadKey(view.request.threadKey) : null;
  return [...(socketData.sideViewRequests?.entries() ?? [])]
    .filter(([key]) => key !== mainKey && socketData.sideViews?.has(key))
    .map(([, request]) => request);
}

export function recordBoundedConversationRequest(
  socketData: BrowserConversationWindowSocketData,
  request: Extract<BrowserOutgoingMessage, { type: "history_window_request" | "thread_window_request" }>,
): void {
  if (!request.activate_view) {
    if (request.type === "thread_window_request") recordSideViewRequest(socketData, request);
    return;
  }
  if (request.type === "history_window_request") {
    setBoundedHistoryView(socketData, {
      fromTurn: request.from_turn,
      turnCount: request.turn_count,
      sectionTurnCount: request.section_turn_count,
      visibleSectionCount: request.visible_section_count,
      cachedWindowHash: request.cached_window_hash,
      targetMessageId: request.target_message_id,
      targetHistoryIndex: request.target_history_index,
    });
    return;
  }
  setBoundedThreadView(socketData, {
    threadKey: request.thread_key,
    fromItem: request.from_item,
    itemCount: request.item_count,
    sectionItemCount: request.section_item_count,
    visibleItemCount: request.visible_item_count,
    cachedWindowHash: request.cached_window_hash,
    targetMessageId: request.target_message_id,
  });
}

/** A window asked for without making it the main view: a side view's, kept for refreshes. */
function recordSideViewRequest(
  socketData: BrowserConversationWindowSocketData,
  request: Extract<BrowserOutgoingMessage, { type: "thread_window_request" }>,
): void {
  const threadKey = normalizeSelectedFeedThreadKey(request.thread_key);
  if (!isConversationThreadKey(threadKey)) return;
  (socketData.sideViewRequests ??= new Map()).set(threadKey, {
    threadKey,
    fromItem: request.from_item,
    itemCount: request.item_count,
    sectionItemCount: request.section_item_count,
    visibleItemCount: request.visible_item_count,
    cachedWindowHash: request.cached_window_hash,
    targetMessageId: request.target_message_id,
  });
}

export function recordBoundedConversationViewUpdate(
  socketData: BrowserConversationWindowSocketData,
  update: Extract<BrowserOutgoingMessage, { type: "conversation_view_update" }>,
): void {
  if (!validPositiveWindow(update.from, update.count, update.section_count, update.visible_count)) return;
  const threadKey = normalizeSelectedFeedThreadKey(update.thread_key ?? MAIN_THREAD_KEY);
  if (update.view === "thread" && !isConversationThreadKey(threadKey)) return;
  const throughLatest = update.through_latest ? { throughLatest: true } : {};
  // A side pane says what it shows the same way the main view does; its refreshes follow it.
  if (update.side) {
    if (update.view !== "thread") return;
    (socketData.sideViewRequests ??= new Map()).set(threadKey, {
      threadKey,
      fromItem: update.from,
      itemCount: update.count,
      sectionItemCount: update.section_count,
      visibleItemCount: update.visible_count,
      cachedWindowHash: update.cached_window_hash,
      ...throughLatest,
    });
    return;
  }
  if (!socketData.conversationView) return;
  if (update.view === "history") {
    setBoundedHistoryView(socketData, {
      fromTurn: update.from,
      turnCount: update.count,
      sectionTurnCount: update.section_count,
      visibleSectionCount: update.visible_count,
      cachedWindowHash: update.cached_window_hash,
      ...throughLatest,
    });
    return;
  }
  setBoundedThreadView(socketData, {
    threadKey,
    fromItem: update.from,
    itemCount: update.count,
    sectionItemCount: update.section_count,
    visibleItemCount: update.visible_count,
    cachedWindowHash: update.cached_window_hash,
    ...throughLatest,
  });
}

function validPositiveWindow(from: number, count: number, sectionCount: number, visibleCount: number): boolean {
  return (
    Number.isFinite(from) &&
    Number.isFinite(count) &&
    count > 0 &&
    Number.isFinite(sectionCount) &&
    sectionCount > 0 &&
    Number.isFinite(visibleCount) &&
    visibleCount > 0
  );
}

export function boundedConversationSyncComplete(
  socketData: BrowserConversationWindowSocketData,
  throughSeq: number,
): Extract<BrowserIncomingMessage, { type: "conversation_sync_complete" }> | null {
  return socketData.conversationView
    ? { type: "conversation_sync_complete", through_seq: Math.max(0, Math.floor(throughSeq)) }
    : null;
}

export function shouldDeliverBrowserEventToSocket(
  session: ConversationWindowSessionLike,
  message: BrowserIncomingMessage,
  socketData: BrowserConversationWindowSocketData,
): boolean {
  if (message.type === "history_sync") return false;
  if (!isConversationScopedMessage(message)) return true;

  const view = socketData.conversationView;
  if (!view) return false;
  if (view.kind === "history") return true;
  const selectedThreadKey = normalizeSelectedFeedThreadKey(view.request.threadKey);
  const views = messageViewKeys(session, message);
  if (views.includes(selectedThreadKey)) return true;
  const side = socketData.sideViews;
  return !!side && views.some((key) => side.has(key));
}

type ViewStampedMessage = BrowserIncomingMessage & { viewKeys?: string[] };

/**
 * The views a conversation message belongs to: Main or the quest and topic threads it is routed
 * to, and the topic conversations showing those quests. The
 * server's one answer to "does this message belong in this view": live delivery uses it, and the
 * browser gets it with each live message (`viewKeys`), so neither side has rules of its own for
 * topic conversations.
 */
export function messageViewKeys(session: ConversationWindowSessionLike, message: BrowserIncomingMessage): string[] {
  const stamped = (message as ViewStampedMessage).viewKeys;
  if (stamped) return stamped;
  return viewKeysOfRoutes(conversationRouteKeys(session, message));
}

/** A conversation message as sent to browsers: with the views it belongs to. */
export function withMessageViewKeys(
  session: ConversationWindowSessionLike,
  message: BrowserIncomingMessage,
): BrowserIncomingMessage {
  if (!isConversationScopedMessage(message) || (message as ViewStampedMessage).viewKeys) return message;
  return { ...message, viewKeys: messageViewKeys(session, message) } as unknown as BrowserIncomingMessage;
}

function threadViewFromInitialRequest(request: InitialThreadWindowRequest): BoundedConversationView {
  return {
    kind: "thread",
    request: {
      threadKey: normalizeSelectedFeedThreadKey(request.thread_key),
      fromItem: request.from_item,
      itemCount: request.item_count,
      sectionItemCount: request.section_item_count,
      visibleItemCount: request.visible_item_count,
      cachedWindowHash: request.cached_window_hash,
      targetMessageId: request.target_message_id,
      targetHistoryIndex: request.target_history_index,
    },
  };
}

function isConversationScopedMessage(message: BrowserIncomingMessage): boolean {
  return (
    message.type === "assistant" ||
    message.type === "markdown_report" ||
    message.type === "council_card" ||
    message.type === "user_message" ||
    message.type === "leader_user_message" ||
    message.type === "stream_event" ||
    message.type === "tool_progress" ||
    message.type === "tool_use_summary" ||
    message.type === "tool_result_preview" ||
    message.type === "result" ||
    message.type === "task_notification" ||
    message.type === "codex_auto_pause_recovery_summary" ||
    message.type === "quest_lifecycle_event" ||
    message.type === "thread_attachment_marker" ||
    message.type === "cross_thread_activity_marker"
  );
}

/**
 * The threads a live message belongs to: by its own routing, the same rule thread windows use;
 * else, for turn activity that carries none, the turn it belongs to; else Main.
 */
function conversationRouteKeys(session: ConversationWindowSessionLike, message: BrowserIncomingMessage): Set<string> {
  const own = messageThreadKeys(message);
  if (own) return new Set(own);
  const keys = new Set<string>();
  const add = (value: string | undefined) => {
    if (value) keys.add(normalizeSelectedFeedThreadKey(value));
  };
  if (usesActiveTurnRoute(message)) {
    add(session.activeTurnRoute?.threadKey);
    add(session.activeTurnRoute?.questId);
  }
  if (keys.size === 0 && message.type === "tool_result_preview") {
    for (const routeKey of recentToolPreviewRouteKeys(session.messageHistory, message)) keys.add(routeKey);
  }
  if (keys.size === 0 && message.type === "result") {
    for (const routeKey of recentTurnRouteKeys(session.messageHistory)) keys.add(routeKey);
  }
  if (keys.size === 0) keys.add(MAIN_THREAD_KEY);
  return keys;
}

function recentTurnRouteKeys(history: BrowserIncomingMessage[]): Set<string> {
  const routes = new Set<string>();
  for (let index = history.length - 1; index >= 0; index--) {
    const candidate = history[index];
    if (!candidate || candidate.type === "result") continue;
    const route = routeFromHistoryEntry(candidate);
    if (route) routes.add(normalizeSelectedFeedThreadKey(route.threadKey));
    if (candidate.type === "user_message") break;
  }
  return routes;
}

function usesActiveTurnRoute(message: BrowserIncomingMessage): boolean {
  return (
    message.type === "stream_event" ||
    message.type === "tool_progress" ||
    message.type === "tool_use_summary" ||
    message.type === "tool_result_preview" ||
    message.type === "result" ||
    message.type === "assistant"
  );
}

function recentToolPreviewRouteKeys(
  history: BrowserIncomingMessage[],
  previewMessage: Extract<BrowserIncomingMessage, { type: "tool_result_preview" }>,
): Set<string> {
  const pendingIds = new Set(previewMessage.previews.map((preview) => preview.tool_use_id));
  const routes = new Set<string>();
  const start = Math.max(0, history.length - 512);
  for (let index = history.length - 1; index >= start && pendingIds.size > 0; index--) {
    const candidate = history[index];
    if (candidate?.type !== "assistant") continue;
    const matchingIds = candidate.message.content.flatMap((block) =>
      block.type === "tool_use" && pendingIds.has(block.id) ? [block.id] : [],
    );
    if (matchingIds.length === 0) continue;
    matchingIds.forEach((toolUseId) => pendingIds.delete(toolUseId));
    const route = routeFromHistoryEntry(candidate);
    routes.add(normalizeSelectedFeedThreadKey(route?.threadKey ?? MAIN_THREAD_KEY));
  }
  return routes;
}

/** Main, a quest's thread or a topic's: the threads a browser views as a bounded conversation. */
function isConversationThreadKey(threadKey: string): boolean {
  return threadKey === MAIN_THREAD_KEY || isQuestThreadKey(threadKey) || isTopicThreadKey(threadKey);
}
