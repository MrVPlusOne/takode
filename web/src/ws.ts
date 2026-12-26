import { clearPushedViewportHandoffState } from "./utils/viewport-handoff-client.js";
import { heldSnapshotParts } from "./utils/held-snapshot-parts.js";
import { noteSessionConversationViewed } from "./session-conversation-retention.js";
import { useStore } from "./store.js";
import { observedThreadMonitorResultId } from "./utils/thread-monitoring.js";
import type { BrowserIncomingMessage, BrowserOutgoingMessage, McpServerConfig, SdkSessionInfo } from "./types.js";
import { pendingUserUploadMessage } from "./utils/pending-user-upload-message.js";
import { setConnectionDoubt } from "./list-freshness.js";
import { dropLiveRequests } from "./utils/live-request.js";
import { createWsTransport } from "./ws-transport.js";
import { createWsMessageHandler, resolveSessionFilePath } from "./ws-handlers.js";
import { HISTORY_WINDOW_SECTION_TURN_COUNT, HISTORY_WINDOW_VISIBLE_SECTION_COUNT } from "../shared/history-window.js";
import { getThreadWindowItemCount } from "../shared/thread-window.js";
import type { WsIncomingMessageContext } from "./ws-message-context.js";
import { resolveInitialLeaderThreadKey } from "./utils/initial-leader-thread.js";
import { getCachedThreadWindowHash } from "./utils/history-window-cache.js";
import { messageIdFromHash, parseHash, resolveSessionIdFromRoute, threadRouteFromHash } from "./utils/routing.js";
import { ALL_THREADS_KEY } from "./utils/thread-projection.js";
import { isRecentFeedPlace } from "./utils/recent-feed-places.js";
import {
  getFeedViewportKey,
  readDisplayedLeaderThreadKey,
  readLeaderViewportPosition,
  restorableViewportPosition,
  requestThreadViewportSnapshot,
} from "./utils/thread-viewport.js";
import {
  SYNCED_PROJECTION_DESCRIPTOR_LIST,
  isSyncedProjectionEligibleForSession,
} from "../shared/synced-projection-registry.js";
import { syncedProjectionEntryId, type SyncedProjectionSubscription } from "../shared/synced-projection.js";
import { announceBackendConnectionOpen } from "./build-compatibility.js";
import { getSideViews } from "./utils/side-views.js";
import { noteStartedQuestsChanged } from "./api/started-quests.js";
import {
  projectedLeaderOpenThreadTabs,
  resolveLeaderThreadTabsProjection,
} from "./utils/leader-thread-tabs-resolver.js";

let handleIncomingMessage:
  | ((sessionId: string, data: BrowserIncomingMessage, context: WsIncomingMessageContext) => void)
  | null = null;
let pendingVsCodeSelectionUpdate: Extract<BrowserOutgoingMessage, { type: "vscode_selection_update" }> | null = null;

/** The leader thread view a subscribe opens ("all" for All Threads); null for sessions without thread tabs. */
function resolveSubscribedLeaderThreadKey(sessionId: string): string | null {
  const store = useStore.getState();
  const sdkSession = store.sdkSessions.find((session) => session.sessionId === sessionId);
  const bridgeSession = store.sessions.get(sessionId);
  const leaderTabsProjection = resolveLeaderThreadTabsProjection(store, sessionId);
  const isLeaderSession =
    leaderTabsProjection.projectionState === "accepted" ||
    bridgeSession?.isOrchestrator === true ||
    sdkSession?.isOrchestrator === true;

  const route = typeof window === "undefined" ? null : parseHash(window.location.hash);
  const routeSessionId =
    route?.page === "session" ? resolveSessionIdFromRoute(route.sessionId, store.sdkSessions) : null;
  const routeMatchesSession = routeSessionId === sessionId;
  const threadRoute = routeMatchesSession
    ? threadRouteFromHash(window.location.hash)
    : { hasThreadParam: false, threadKey: null };
  // Before the session is known (a cold load from a phone alert), a route naming a thread opens
  // that thread with the subscribe itself; the server honours the request only for a leader.
  const routeOpensUnknownSession = !sdkSession && !bridgeSession && threadRoute.hasThreadParam;
  if (!isLeaderSession && !routeOpensUnknownSession) return null;
  // A reconnect must resubscribe to the thread on screen: live events and the
  // fresh window follow the subscribed view, so a stale guess leaves it frozen.
  return (
    readDisplayedLeaderThreadKey(sessionId) ??
    resolveInitialLeaderThreadKey({
      sessionId,
      isLeaderSession: true,
      hasThreadRoute: threadRoute.hasThreadParam,
      routeThreadKey: threadRoute.threadKey,
      leaderOpenThreadTabs: projectedLeaderOpenThreadTabs(leaderTabsProjection),
    })
  );
}

function getInitialLeaderThreadWindow(
  sessionId: string,
): Extract<BrowserOutgoingMessage, { type: "session_subscribe" }>["initial_thread_window"] {
  const threadKey = resolveSubscribedLeaderThreadKey(sessionId);
  // All Threads has no thread window: the subscribe's history window is its view.
  if (threadKey == null || threadKey === ALL_THREADS_KEY) return undefined;

  const store = useStore.getState();
  const route = typeof window === "undefined" ? null : parseHash(window.location.hash);
  const routeMatchesSession =
    route?.page === "session" && resolveSessionIdFromRoute(route.sessionId, store.sdkSessions) === sessionId;
  const heldWindow = store.threadWindows.get(sessionId)?.get(threadKey);
  // One loaded ahead holds only the messages around a result: ask for the whole window.
  const existingWindow = heldWindow?.partial ? undefined : heldWindow;
  const sectionItemCount = existingWindow?.section_item_count ?? HISTORY_WINDOW_SECTION_TURN_COUNT;
  const visibleItemCount = existingWindow?.visible_item_count ?? HISTORY_WINDOW_VISIBLE_SECTION_COUNT;
  const itemCount = existingWindow?.item_count ?? getThreadWindowItemCount(visibleItemCount, sectionItemCount);
  const savedViewport = restorableViewportPosition(readLeaderViewportPosition(sessionId, threadKey), {
    at: Date.now(),
    recent: isRecentFeedPlace(getFeedViewportKey(sessionId, threadKey)),
  });
  const targetMessageId =
    (store.scrollToMessageFeed.has(sessionId) ? null : store.scrollToMessageId.get(sessionId)) ??
    store.pendingScrollToMessageId.get(sessionId) ??
    (routeMatchesSession ? messageIdFromHash(window.location.hash) : null) ??
    (savedViewport?.isAtBottom ? null : (savedViewport?.anchorMessageId ?? savedViewport?.anchorTurnId ?? null));
  const targetHistoryIndex = store.pendingScrollToMessageIndex.get(sessionId);
  const hasTarget = Boolean(targetMessageId) || typeof targetHistoryIndex === "number";
  // Named even for a target-centered window: when the window around the target is
  // the one already held, the server answers with a small cache hit, not the window.
  const cachedWindowHash = existingWindow
    ? getCachedThreadWindowHash(sessionId, {
        threadKey,
        fromItem: existingWindow.from_item,
        itemCount,
        sectionItemCount,
        visibleItemCount,
      })
    : undefined;

  return {
    thread_key: threadKey,
    from_item: hasTarget ? -1 : (existingWindow?.from_item ?? -1),
    item_count: itemCount,
    section_item_count: sectionItemCount,
    visible_item_count: visibleItemCount,
    ...(cachedWindowHash ? { cached_window_hash: cachedWindowHash } : {}),
    ...(targetMessageId ? { target_message_id: targetMessageId } : {}),
    ...(typeof targetHistoryIndex === "number" ? { target_history_index: targetHistoryIndex } : {}),
  };
}

function getSyncedProjectionSubscriptions(sessionId: string): SyncedProjectionSubscription[] | undefined {
  const store = useStore.getState();
  if (store.currentSessionId !== sessionId) return undefined;

  const subscriptions: SyncedProjectionSubscription[] = [];
  const seen = new Set<string>();
  for (const sdkSession of store.sdkSessions) {
    if (sdkSession.archived || seen.has(sdkSession.sessionId)) continue;
    seen.add(sdkSession.sessionId);
    const isOrchestrator =
      sdkSession.isOrchestrator === true || store.sessions.get(sdkSession.sessionId)?.isOrchestrator === true;
    for (const descriptor of SYNCED_PROJECTION_DESCRIPTOR_LIST) {
      const entryId = syncedProjectionEntryId(descriptor.projection, sdkSession.sessionId);
      const hasObservedProjection =
        store.syncedProjectionKeys.has(entryId) || Object.hasOwn(sdkSession, descriptor.restField);
      if (!isSyncedProjectionEligibleForSession(descriptor, { isOrchestrator }) && !hasObservedProjection) continue;
      // Naming the held version lets the server skip resending unchanged values on every session switch.
      const known = store.syncedProjectionKeys.has(entryId) ? store.syncedProjectionVersions.get(entryId) : undefined;
      subscriptions.push({ projection: descriptor.projection, key: sdkSession.sessionId, ...(known ? { known } : {}) });
    }
  }
  subscriptions.sort(
    (left, right) => left.projection.localeCompare(right.projection) || left.key.localeCompare(right.key),
  );
  return subscriptions;
}

function getInitialHistoryWindowTarget(sessionId: string): {
  targetMessageId?: string;
  targetHistoryIndex?: number;
} {
  const store = useStore.getState();
  const threadWindow = getInitialLeaderThreadWindow(sessionId);
  if (threadWindow?.target_message_id || typeof threadWindow?.target_history_index === "number") return {};
  const route = typeof window === "undefined" ? null : parseHash(window.location.hash);
  const routeSessionId =
    route?.page === "session" ? resolveSessionIdFromRoute(route.sessionId, store.sdkSessions) : null;
  const routeTarget = routeSessionId === sessionId ? messageIdFromHash(window.location.hash) : null;
  const targetMessageId =
    store.pendingScrollToMessageId.get(sessionId) ?? store.scrollToTurnId.get(sessionId) ?? routeTarget ?? undefined;
  const targetHistoryIndex = store.pendingScrollToMessageIndex.get(sessionId);
  return {
    ...(targetMessageId ? { targetMessageId } : {}),
    ...(typeof targetHistoryIndex === "number" ? { targetHistoryIndex } : {}),
  };
}

const transport = createWsTransport({
  hasLocalMessages: (sessionId) => {
    const store = useStore.getState();
    const messages = store.messages.get(sessionId);
    const historyWindow = store.historyWindows.get(sessionId);
    return Boolean(messages && messages.length > 0 && !historyWindow);
  },
  getKnownFrozenCount: (sessionId) => {
    return useStore.getState().messageFrozenCounts.get(sessionId) ?? 0;
  },
  getKnownFrozenHash: (sessionId) => {
    return useStore.getState().messageFrozenHashes.get(sessionId);
  },
  getFreshHistoryWindow: (sessionId) => {
    const target = getInitialHistoryWindowTarget(sessionId);
    return {
      sectionTurnCount: HISTORY_WINDOW_SECTION_TURN_COUNT,
      visibleSectionCount: HISTORY_WINDOW_VISIBLE_SECTION_COUNT,
      ...target,
    };
  },
  getInitialThreadWindow: getInitialLeaderThreadWindow,
  getSideViews,
  getSyncedProjectionSubscriptions,
  getKnownSnapshotParts: heldSnapshotParts,
  onConnectionDead: dropLiveRequests,
  onConnecting: (sessionId, retry) => {
    const store = useStore.getState();
    // The subscribe carries this view's window request (All Threads' is its history
    // window), revalidating any cached copy.
    store.setPendingThreadWindowRequest(sessionId, resolveSubscribedLeaderThreadKey(sessionId));
    // A dropped connection stays disconnected until a try succeeds, so its notice doesn't blink on each.
    if (!retry) store.setConnectionStatus(sessionId, "connecting");
  },
  onConnected: (sessionId) => {
    const store = useStore.getState();
    // Messages sent while disconnected are not replayed to windowed feeds: the subscribe brings
    // the main view's window only. Every other open feed (a side chat, a side quest) asks again,
    // and so do lists of where requests continue, since a handoff may have moved one meanwhile.
    store.markThreadWindowsStale(sessionId);
    noteStartedQuestsChanged(sessionId);
    store.setConnectionStatus(sessionId, "connected");
    announceBackendConnectionOpen();
    if (pendingVsCodeSelectionUpdate) {
      const delivered = transport.sendGlobalMessage(pendingVsCodeSelectionUpdate, sessionId);
      if (delivered) {
        pendingVsCodeSelectionUpdate = null;
      }
    }
  },
  onSubscribed: (sessionId) => {
    // A message sent just before the connection dropped may never have reached the server, and
    // nothing else sends it again. Its client id lets the server drop the copy if the first one arrived.
    for (const upload of useStore.getState().pendingUserUploads.get(sessionId) ?? []) {
      const message = upload.stage === "delivering" ? pendingUserUploadMessage(sessionId, upload) : null;
      if (message) sendMessage(sessionId, message, { resent: true });
    }
  },
  onDisconnected: (sessionId) => {
    clearPushedViewportHandoffState(sessionId);
    void requestThreadViewportSnapshot(sessionId);
    const store = useStore.getState();
    store.setPendingThreadWindowRequest(sessionId, null);
    store.setConnectionStatus(sessionId, "disconnected");
  },
  shouldReconnect: (sessionId) => {
    const store = useStore.getState();
    const sdkSession = store.sdkSessions.find((s) => s.sessionId === sessionId);
    return Boolean(sdkSession && !sdkSession.archived);
  },
  onMessage: (sessionId, data, context) => {
    handleIncomingMessage?.(sessionId, data, context);
  },
});

handleIncomingMessage = createWsMessageHandler({
  disconnectSession: (sessionId) => {
    transport.disconnectSession(sessionId);
  },
  sendToSession: (sessionId, msg) => transport.sendToSession(sessionId, msg),
  requestSyncedProjectionResync: (carrierSessionId, projection, key) =>
    transport.requestSyncedProjectionResync(carrierSessionId, projection, key),
  hasPendingSyncedProjectionResync: (carrierSessionId, projection, key) =>
    transport.hasPendingSyncedProjectionResync(carrierSessionId, projection, key),
  resolveSyncedProjectionResync: (carrierSessionId, projection, key) =>
    transport.resolveSyncedProjectionResync(carrierSessionId, projection, key),
  noteAcceptedSyncedProjectionSnapshot: (carrierSessionId, projection, key) =>
    transport.noteAcceptedSyncedProjectionSnapshot(carrierSessionId, projection, key),
  pendingSyncedProjectionSubscriptions: (carrierSessionId) =>
    transport.pendingSyncedProjectionSubscriptions(carrierSessionId),
  consumeSyncedProjectionSubscriptionsAck: (carrierSessionId, subscriptions) =>
    transport.consumeSyncedProjectionSubscriptionsAck(carrierSessionId, subscriptions),
});

export { resolveSessionFilePath };

export function connectSession(sessionId: string) {
  const store = useStore.getState();
  const existingMessages = store.messages.get(sessionId);
  if ((!existingMessages || existingMessages.length === 0) && !store.historyDelivered.has(sessionId)) {
    store.setHistoryLoading(sessionId, true);
  }
  noteSessionConversationViewed(sessionId, transport.hasSocket);
  transport.connectSession(sessionId);
}

export function disconnectSession(sessionId: string) {
  // A side column still shows it: its socket stays until the last one lets go.
  if (sessionHolds.has(sessionId)) return;
  clearPushedViewportHandoffState(sessionId);
  transport.disconnectSession(sessionId);
}

/** Holds on a session's connection, by the side columns that show its conversation. */
const sessionHolds = new Map<string, number>();

/**
 * Keeps a session connected while something other than the main view shows it (a session's
 * conversation in the side column), whatever the main view does meanwhile. Returns the release,
 * which disconnects the session when nothing else holds it and it isn't the session on screen.
 */
export function holdSessionConnection(sessionId: string): () => void {
  sessionHolds.set(sessionId, (sessionHolds.get(sessionId) ?? 0) + 1);
  connectSession(sessionId);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const count = (sessionHolds.get(sessionId) ?? 1) - 1;
    if (count > 0) {
      sessionHolds.set(sessionId, count);
      return;
    }
    sessionHolds.delete(sessionId);
    if (useStore.getState().currentSessionId !== sessionId) disconnectSession(sessionId);
  };
}

/** Holds a thread window that came ahead of opening its thread, as if its session's socket had brought it. */
export function applyPreloadedThreadWindow(
  sessionId: string,
  message: Extract<BrowserIncomingMessage, { type: "thread_window_sync" }>,
): void {
  handleIncomingMessage?.(sessionId, message, { source: "live" });
}

export function disconnectAll() {
  transport.disconnectAll();
}

export function connectAllSessions(sessions: SdkSessionInfo[]) {
  transport.connectAllSessions(sessions);
}

export function waitForConnection(sessionId: string): Promise<void> {
  return transport.waitForConnection(sessionId);
}

export function sendToSession(sessionId: string, msg: BrowserOutgoingMessage): boolean {
  return sendMessage(sessionId, msg, { resent: false });
}

function sendMessage(sessionId: string, msg: BrowserOutgoingMessage, options: { resent: boolean }): boolean {
  if (msg.type === "user_message" && !msg.agentSource) {
    msg = { ...msg, threadMonitorResultId: observedThreadMonitorResultId(sessionId, msg.threadKey ?? msg.questId) };
  }
  const sent = transport.sendToSession(sessionId, msg);
  if (sent && msg.type === "user_message" && msg.client_msg_id) {
    watchUnconfirmedSend(sessionId, msg.client_msg_id, options.resent);
  }
  return sent;
}

/**
 * How long the server may take to answer a message (echo, acknowledgement or rejection) before the
 * connection it went out on is taken for dead. A connection can die without the browser noticing for
 * minutes (after a Wi-Fi switch its socket still says open and takes what is sent), so the missing
 * answer is what reveals it. A slow server costs a needless reconnect at worst.
 */
export const UNCONFIRMED_SEND_TIMEOUT_MS = 15_000;
const unconfirmedSendTimers = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * Unanswered in time, a message's open connection is reconnected, which sends it again; a resent copy
 * still unanswered shows as not delivered, with Retry and Edit, so no message waits unseen.
 */
function watchUnconfirmedSend(sessionId: string, clientMsgId: string, resent: boolean): void {
  clearTimeout(unconfirmedSendTimers.get(clientMsgId));
  const timer = setTimeout(() => {
    unconfirmedSendTimers.delete(clientMsgId);
    const store = useStore.getState();
    const upload = store.pendingUserUploads.get(sessionId)?.find((pending) => pending.id === clientMsgId);
    if (upload?.stage !== "delivering") return;
    // A closed or reconnecting socket sends it again on its own subscribe; none means the session
    // was left, and it goes out when it is opened again.
    if (transport.getSocketState(sessionId) !== WebSocket.OPEN) return;
    // The answer waits behind what the server is still sending.
    if (transport.isDelivering(sessionId)) {
      watchUnconfirmedSend(sessionId, clientMsgId, resent);
      return;
    }
    if (!resent) {
      transport.reconnectSession(sessionId);
      return;
    }
    store.updatePendingUserUpload(sessionId, clientMsgId, (current) => ({
      ...current,
      stage: "failed",
      error: "The server didn't confirm this message",
    }));
  }, UNCONFIRMED_SEND_TIMEOUT_MS);
  unconfirmedSendTimers.set(clientMsgId, timer);
}

export function requestFullHistorySync(sessionId: string): boolean {
  return transport.requestFullHistorySync(sessionId);
}

export function refreshSyncedProjectionSubscriptions(sessionId?: string | null): boolean {
  const carrierSessionId = sessionId ?? useStore.getState().currentSessionId;
  if (!carrierSessionId) return false;
  return transport.refreshSyncedProjectionSubscriptions(carrierSessionId);
}

/** Whether the selected session's socket delivers, live, every synced projection the session list needs. */
export function syncedProjectionsLive(): boolean {
  const carrierSessionId = useStore.getState().currentSessionId;
  return carrierSessionId !== null && transport.syncedProjectionsLive(carrierSessionId);
}

/** Whether the selected session's socket is still bringing the server's current state. */
export function connectionDelivering(): boolean {
  const carrierSessionId = useStore.getState().currentSessionId;
  return carrierSessionId !== null && transport.isDelivering(carrierSessionId);
}

setConnectionDoubt(() => {
  const carrierSessionId = useStore.getState().currentSessionId;
  return carrierSessionId === null ? null : transport.projectionsInDoubtSince(carrierSessionId);
});

export function sendVsCodeSelectionUpdate(
  update: Extract<BrowserOutgoingMessage, { type: "vscode_selection_update" }>,
): boolean {
  const preferredSessionId = useStore.getState().currentSessionId;
  const delivered = transport.sendGlobalMessage(update, preferredSessionId);
  if (!delivered) {
    pendingVsCodeSelectionUpdate = update;
  }
  return delivered;
}

export function sendMcpGetStatus(sessionId: string) {
  sendToSession(sessionId, { type: "mcp_get_status" });
}

export function sendMcpToggle(sessionId: string, serverName: string, enabled: boolean) {
  sendToSession(sessionId, { type: "mcp_toggle", serverName, enabled });
}

export function sendMcpSignIn(sessionId: string, serverName: string) {
  sendToSession(sessionId, { type: "mcp_sign_in", serverName });
}

export function sendMcpSignInCallback(sessionId: string, serverName: string, callbackUrl: string) {
  sendToSession(sessionId, { type: "mcp_sign_in_callback", serverName, callbackUrl });
}

export function sendMcpReconnect(sessionId: string, serverName: string) {
  sendToSession(sessionId, { type: "mcp_reconnect", serverName });
}

export function sendMcpSetServers(sessionId: string, servers: Record<string, McpServerConfig>) {
  sendToSession(sessionId, { type: "mcp_set_servers", servers });
}

const FORCE_RECONNECT_AFTER_HIDDEN_MS = 60_000;

function ensureActiveSessionConnection(options?: { forceReconnect?: boolean }) {
  const store = useStore.getState();
  const currentSessionId = store.currentSessionId;
  if (!currentSessionId) return;

  const sdkSession = store.sdkSessions.find((s) => s.sessionId === currentSessionId);
  if (!sdkSession || sdkSession.archived) return;

  const socketState = transport.getSocketState(currentSessionId);
  if (options?.forceReconnect) {
    void requestThreadViewportSnapshot(currentSessionId);
    transport.reconnectSession(currentSessionId);
    return;
  }

  if (socketState === null) connectSession(currentSessionId);
  // An open one may have died while the page was away.
  else transport.checkConnection(currentSessionId);
}

// ── Page visibility/mobile resume: recover from background-stale sockets ──
if (typeof document !== "undefined" && typeof window !== "undefined") {
  let hiddenAt: number | null = document.visibilityState === "hidden" ? Date.now() : null;

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      hiddenAt = Date.now();
      void requestThreadViewportSnapshot(useStore.getState().currentSessionId, {
        publishHandoff: true,
        keepalive: true,
        reason: "background",
      });
      return;
    }

    const hiddenDuration = hiddenAt == null ? 0 : Date.now() - hiddenAt;
    hiddenAt = null;
    ensureActiveSessionConnection({
      forceReconnect: hiddenDuration >= FORCE_RECONNECT_AFTER_HIDDEN_MS,
    });
  });

  window.addEventListener("pageshow", (event) => {
    const persisted = "persisted" in event && event.persisted === true;
    ensureActiveSessionConnection({ forceReconnect: persisted });
  });

  window.addEventListener("pagehide", () => {
    void requestThreadViewportSnapshot(useStore.getState().currentSessionId, {
      publishHandoff: true,
      keepalive: true,
      reason: "pagehide",
    });
  });

  window.addEventListener("online", () => {
    ensureActiveSessionConnection({ forceReconnect: true });
  });
}

// ── Page unload: close all WebSockets so the browser tears down TCP connections ──
// Without this, Safari reuses stale keep-alive connections after a dev server
// restart, causing the reloaded page to hang indefinitely. Closing WebSockets
// on beforeunload forces Safari to open fresh TCP connections on the next load.
if (typeof window !== "undefined") {
  window.addEventListener("beforeunload", () => {
    void requestThreadViewportSnapshot(useStore.getState().currentSessionId, {
      publishHandoff: true,
      keepalive: true,
      reason: "unload",
    });
    transport.closeAllForUnload();
  });
}
