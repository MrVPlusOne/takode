import { PACKED_MESSAGES_PARAM } from "../shared/packed-messages.js";
import { CAN_UNPACK_MESSAGES, MessageUnpacker } from "./utils/message-unpacker.js";
import { browserLoadDiagnostics, normalizeView, safeWindowHash } from "./utils/browser-load-diagnostics.js";
import { BROWSER_LOAD_MESSAGE_TYPES, type BrowserLoadStage } from "../shared/browser-load-diagnostics.js";
import type {
  BrowserIncomingMessage,
  BrowserOutgoingMessage,
  InitialThreadWindowRequest,
  SdkSessionInfo,
} from "./types.js";
import { scopedGetItem, scopedSetItem } from "./utils/scoped-storage.js";
import { checkLogin } from "./browser-login.js";
import {
  beginColdReplayFlushTiming,
  beginHistoryReceiveRenderTiming,
  clearFrontendPerfSessionCorrelations,
  completeColdReplayFlushTiming,
  completeHistoryReceiveRenderTiming,
  discardHistoryReceiveRenderTiming,
  recordFrontendPerfEntry,
} from "./utils/frontend-perf-recorder.js";
import type { WsIncomingMessageContext } from "./ws-message-context.js";
import type { KnownSnapshotParts } from "../shared/snapshot-part-hash.js";
import {
  isValidSyncedProjectionIdentity,
  syncedProjectionEntryId,
  type SyncedProjectionSubscription,
  type SyncedProjectionSubscriptionIdentity,
} from "../shared/synced-projection.js";

/** How often the page asks the server for a sign of life (`checkConnection`). */
const HEARTBEAT_INTERVAL_MS = 10_000;
/** Silent for this long and the connection may be dead, though the browser may call it open for minutes. */
const REPLY_TIMEOUT_MS = 5_000;
/** The same on coming back to the page, where a phone's connection is often gone. */
const RETURN_REPLY_TIMEOUT_MS = 2_500;
/** A timer that fires this late means the page was asleep or busy, so an answer had no chance to be read. */
const LATE_TIMER_MS = 1_000;
/** Silent for this long in use, what the connection delivers is in doubt: slow links pause for a second or two. */
const REPLY_IN_DOUBT_MS = 3_000;
/** The same on coming back to the page. */
const RETURN_REPLY_IN_DOUBT_MS = 1_000;
/** A connection attempt that takes longer gets a second one beside it: on a waking phone one hung for 46 s. */
const CONNECT_TIMEOUT_MS = 10_000;
/** The server's messages still arrive while the last one is this recent. */
const DELIVERING_MS = 5_000;
/** A connection that lasted this long and dropped is worth trying again at once. */
const SETTLED_CONNECTION_MS = 5_000;
const QUICK_RECONNECT_DELAY_MS = 250;
/** Max reconnect delay — exponential backoff caps at 30s */
const MAX_RECONNECT_DELAY_MS = 30_000;
/** Base reconnect delay */
const BASE_RECONNECT_DELAY_MS = 2_000;
/**
 * Reconnect delay while the page is hidden. iOS wakes a Home Screen app in the
 * background for a few seconds when a push alert arrives; reconnecting then
 * downloaded the whole session state only for the app to be suspended again.
 * Coming back on screen reconnects at once (`ensureActiveSessionConnection`),
 * and a hidden desktop tab still reconnects after this delay for its alerts.
 */
const HIDDEN_RECONNECT_DELAY_MS = 60_000;
const SEQ_STATE_FLUSH_DELAY_MS = 50;
/** How long a socket left by a session switch waits to be reused before it closes. */
const SPARE_SOCKET_TTL_MS = 5_000;

const IDEMPOTENT_OUTGOING_TYPES = new Set<BrowserOutgoingMessage["type"]>([
  "user_message",
  "vscode_selection_update",
  "permission_response",
  "interrupt",
  "cancel_pending_codex_input",
  "retry_pending_codex_input",
  "resolve_codex_turn_recovery",
  "release_codex_auto_paused_inputs",
  "set_model",
  "set_codex_reasoning_effort",
  "set_claude_reasoning_effort",
  "set_codex_service_tier",
  "set_codex_ui_mode",
  "set_permission_mode",
  "leader_thread_tabs_update",
  "mcp_get_status",
  "mcp_toggle",
  "mcp_reconnect",
  "mcp_set_servers",
  "mcp_sign_in",
  "mcp_sign_in_callback",
  "set_ask_permission",
]);

interface ReplayEventEnvelope {
  seq: number;
  message: BrowserIncomingMessage;
}

type SequencedIncomingMessage = BrowserIncomingMessage & {
  seq?: number;
  nextEventSeq?: number;
  events?: ReplayEventEnvelope[];
};

export interface WsTransportCallbacks {
  /** A connection turned out to carry nothing; requests sent meanwhile are likely lost too. */
  onConnectionDead?: () => void;
  hasLocalMessages: (sessionId: string) => boolean;
  getKnownFrozenCount: (sessionId: string) => number;
  getKnownFrozenHash: (sessionId: string) => string | undefined;
  getFreshHistoryWindow: (sessionId: string) => {
    sectionTurnCount: number;
    visibleSectionCount: number;
    targetMessageId?: string;
    targetHistoryIndex?: number;
  };
  getInitialThreadWindow?: (sessionId: string) => InitialThreadWindowRequest | null | undefined;
  /** Threads shown beside the main view (a leader's side column), whose live messages it needs too. */
  getSideViews?: (sessionId: string) => string[];
  /** Undefined means this socket is not the selected projection carrier. */
  getSyncedProjectionSubscriptions?: (sessionId: string) => SyncedProjectionSubscription[] | undefined;
  /** Hashes of large snapshot parts the browser holds, for the server to leave out when unchanged. */
  getKnownSnapshotParts?: (sessionId: string) => KnownSnapshotParts;
  onMessage: (sessionId: string, data: BrowserIncomingMessage, context: WsIncomingMessageContext) => void;
  /** `retry`: the connection had dropped and is being tried again. */
  onConnecting?: (sessionId: string, retry: boolean) => void;
  onConnected?: (sessionId: string) => void;
  /** The socket's subscribe is sent: what is sent now reaches the server after it. */
  onSubscribed?: (sessionId: string) => void;
  onDisconnected?: (sessionId: string) => void;
  shouldReconnect?: (sessionId: string) => boolean;
}

export interface WsTransport {
  connectSession: (sessionId: string) => void;
  reconnectSession: (sessionId: string) => void;
  /** On coming back to the page: finds out whether the connection survived, and replaces it if not. */
  checkConnection: (sessionId: string) => void;
  disconnectSession: (sessionId: string) => void;
  disconnectAll: () => void;
  connectAllSessions: (sessions: SdkSessionInfo[]) => void;
  waitForConnection: (sessionId: string) => Promise<void>;
  sendToSession: (sessionId: string, msg: BrowserOutgoingMessage) => boolean;
  sendGlobalMessage: (msg: BrowserOutgoingMessage, preferredSessionId?: string | null) => boolean;
  requestFullHistorySync: (sessionId: string) => boolean;
  refreshSyncedProjectionSubscriptions: (sessionId: string) => boolean;
  /** Whether this session's open socket has every projection the current session list needs, acknowledged and live. */
  syncedProjectionsLive: (sessionId: string) => boolean;
  /** Whether the open socket is still bringing what its subscribe asked for: the server's current state is on its way. */
  isDelivering: (sessionId: string) => boolean;
  /** Since when updates of the synced projections may be missing, or null while they arrive live. */
  projectionsInDoubtSince: (sessionId: string) => number | null;
  requestSyncedProjectionResync: (carrierSessionId: string, projection: string, key: string) => boolean;
  hasPendingSyncedProjectionResync: (carrierSessionId: string, projection: string, key: string) => boolean;
  resolveSyncedProjectionResync: (carrierSessionId: string, projection: string, key: string) => void;
  noteAcceptedSyncedProjectionSnapshot: (carrierSessionId: string, projection: string, key: string) => void;
  /** The subscription request the next acknowledgement answers. */
  pendingSyncedProjectionSubscriptions: (carrierSessionId: string) => readonly SyncedProjectionSubscription[] | null;
  consumeSyncedProjectionSubscriptionsAck: (
    carrierSessionId: string,
    subscriptions: readonly SyncedProjectionSubscriptionIdentity[],
  ) => SyncedProjectionSubscriptionIdentity[] | null;
  hasSocket: (sessionId: string) => boolean;
  getSocketState: (sessionId: string) => number | null;
  closeAllForUnload: () => void;
}

function getWsUrl(sessionId: string): string {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const url = `${proto}//${location.host}/ws/browser/${sessionId}`;
  return CAN_UNPACK_MESSAGES ? `${url}?${PACKED_MESSAGES_PARAM}=1` : url;
}

function getLastSeqStorageKey(sessionId: string): string {
  return `companion:last-seq:${sessionId}`;
}

interface AwaitedReply {
  askedAt: number;
  /** Silence this long puts what the socket delivers in doubt. */
  doubtAfterMs: number;
  /** Starts the wait again: something arrived. */
  extend: () => void;
  timer: ReturnType<typeof setTimeout>;
}

function pageHidden(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "hidden";
}

function syncedProjectionSubscriptionInventorySignature(
  subscriptions: readonly SyncedProjectionSubscription[],
): string {
  return JSON.stringify(subscriptions.map(({ projection, key }) => [projection, key]));
}

interface PendingSyncedProjectionSubscriptionAck {
  signature: string;
  /** The subscription request as sent; its acknowledgement names subscriptions by position in it. */
  requested: readonly SyncedProjectionSubscription[];
  expected: Map<string, SyncedProjectionSubscriptionIdentity>;
  acceptedSnapshots: Set<string>;
}

export function createWsTransport(callbacks: WsTransportCallbacks): WsTransport {
  const sockets = new Map<string, WebSocket>();
  const reconnectTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const reconnectAttempts = new Map<string, number>();
  /** Since when a session's connection is unanswered, lost or still catching up (`projectionsInDoubtSince`). */
  const inDoubtSince = new Map<string, number>();
  const connectStartedAt = new WeakMap<WebSocket, number>();
  /** When anything last arrived on a session's socket. */
  const heardAt = new Map<string, number>();
  /** Pings the server has not answered yet, by session. */
  const awaitedReplies = new Map<string, AwaitedReply>();
  /** Second connections being opened beside one that says nothing (`openReplacement`). */
  const replacements = new Map<string, { ws: WebSocket; timer: ReturnType<typeof setTimeout> }>();
  const heartbeatIntervals = new Map<string, ReturnType<typeof setInterval>>();
  const heartbeatOwners = new Map<string, WebSocket>();
  const lastSeqBySession = new Map<string, number>();
  const pendingSeqStorage = new Map<string, number>();
  const pendingAcks = new Map<string, number>();
  const coldSubscribeAwaitingSnapshot = new Set<string>();
  const coldSubscribeReceivedHistory = new Set<string>();
  const coldSubscribeBufferedReplay = new Map<string, BrowserIncomingMessage[]>();
  const intentionalCloseSockets = new WeakSet<WebSocket>();
  const syncedProjectionSubscriptionSignatures = new Map<string, string>();
  const pendingSyncedProjectionResyncs = new Map<string, Set<string>>();
  const pendingSyncedProjectionSubscriptionAcks = new Map<string, PendingSyncedProjectionSubscriptionAck[]>();
  // Sessions whose last acknowledged inventory left some projection without a value from the socket.
  const partialSyncedProjectionAcks = new Set<string>();

  // A socket left by a session switch, kept briefly so the next session reuses
  // it: a new connection costs several round trips on a slow link.
  let spareSocket: { ws: WebSocket; timer: ReturnType<typeof setTimeout> } | null = null;

  let clientMsgCounter = 0;
  let receiveCounter = 0;
  let suppressCloseHandling = false;
  let seqStorageFlushTimer: ReturnType<typeof setTimeout> | null = null;
  let ackFlushTimer: ReturnType<typeof setTimeout> | null = null;

  function isSocketSendable(ws: WebSocket | undefined): ws is WebSocket {
    if (!ws || typeof ws.send !== "function" || typeof WebSocket === "undefined") return false;
    const openReadyState = WebSocket.OPEN;
    return openReadyState === 1 && ws.readyState === openReadyState;
  }

  function getLastSeq(sessionId: string): number {
    const cached = lastSeqBySession.get(sessionId);
    if (typeof cached === "number") return cached;
    try {
      const raw = scopedGetItem(getLastSeqStorageKey(sessionId));
      const parsed = raw ? Number(raw) : 0;
      const normalized = Number.isFinite(parsed) ? Math.max(0, Math.floor(parsed)) : 0;
      lastSeqBySession.set(sessionId, normalized);
      return normalized;
    } catch {
      return 0;
    }
  }

  function setLastSeq(sessionId: string, seq: number): void {
    const normalized = Math.max(0, Math.floor(seq));
    lastSeqBySession.set(sessionId, normalized);
    pendingSeqStorage.set(sessionId, normalized);
    scheduleSeqStorageFlush();
  }

  function perfNow(): number {
    return typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now();
  }

  function scheduleSeqStorageFlush(): void {
    if (seqStorageFlushTimer) return;
    seqStorageFlushTimer = setTimeout(() => {
      seqStorageFlushTimer = null;
      flushPendingSeqStorage();
    }, SEQ_STATE_FLUSH_DELAY_MS);
  }

  function flushPendingSeqStorage(sessionId?: string): void {
    const entries =
      typeof sessionId === "string"
        ? pendingSeqStorage.has(sessionId)
          ? ([[sessionId, pendingSeqStorage.get(sessionId)!]] as Array<[string, number]>)
          : []
        : [...pendingSeqStorage.entries()];
    if (entries.length === 0) return;

    const startedAt = perfNow();
    let writeCount = 0;
    for (const [targetSessionId, seq] of entries) {
      pendingSeqStorage.delete(targetSessionId);
      try {
        scopedSetItem(getLastSeqStorageKey(targetSessionId), String(seq));
        writeCount++;
      } catch {
        // ignore storage errors
      }
    }
    recordFrontendPerfEntry({
      kind: "seq_storage_flush",
      timestamp: Date.now(),
      ...(sessionId ? { sessionId } : {}),
      writeCount,
      durationMs: perfNow() - startedAt,
    });
    if (typeof sessionId === "string" && pendingSeqStorage.size === 0 && seqStorageFlushTimer) {
      clearTimeout(seqStorageFlushTimer);
      seqStorageFlushTimer = null;
    }
  }

  function queueAckSeq(sessionId: string, seq: number): void {
    const normalized = Math.max(0, Math.floor(seq));
    pendingAcks.set(sessionId, Math.max(pendingAcks.get(sessionId) ?? 0, normalized));
    scheduleAckFlush();
  }

  function scheduleAckFlush(): void {
    if (ackFlushTimer) return;
    ackFlushTimer = setTimeout(() => {
      ackFlushTimer = null;
      flushPendingAcks();
    }, SEQ_STATE_FLUSH_DELAY_MS);
  }

  function flushPendingAcks(sessionId?: string): void {
    const entries =
      typeof sessionId === "string"
        ? pendingAcks.has(sessionId)
          ? ([[sessionId, pendingAcks.get(sessionId)!]] as Array<[string, number]>)
          : []
        : [...pendingAcks.entries()];
    if (entries.length === 0) return;

    let ackCount = 0;
    let maxSeq = 0;
    for (const [targetSessionId, seq] of entries) {
      pendingAcks.delete(targetSessionId);
      maxSeq = Math.max(maxSeq, seq);
      const ws = sockets.get(targetSessionId);
      if (isSocketSendable(ws)) {
        ws.send(JSON.stringify({ type: "session_ack", last_seq: seq }));
        ackCount++;
      }
    }
    recordFrontendPerfEntry({
      kind: "session_ack_flush",
      timestamp: Date.now(),
      ...(sessionId ? { sessionId } : {}),
      ackCount,
      maxSeq,
    });
    if (typeof sessionId === "string" && pendingAcks.size === 0 && ackFlushTimer) {
      clearTimeout(ackFlushTimer);
      ackFlushTimer = null;
    }
  }

  function flushPendingSeqState(sessionId?: string): void {
    flushPendingSeqStorage(sessionId);
    flushPendingAcks(sessionId);
  }

  function recordConnectionCycle(
    sessionId: string,
    phase: "connect" | "open" | "close" | "reconnect" | "subscribe",
    extra?: {
      lastSeq?: number;
      forceFullHistory?: boolean;
      selectedThreadKey?: string;
      historyTurnCount?: number;
      threadItemCount?: number;
    },
  ): void {
    recordFrontendPerfEntry({ kind: "connection_cycle", timestamp: Date.now(), sessionId, phase, ...extra });
  }

  function clearColdSubscribeState(sessionId: string): void {
    coldSubscribeAwaitingSnapshot.delete(sessionId);
    coldSubscribeReceivedHistory.delete(sessionId);
    coldSubscribeBufferedReplay.delete(sessionId);
  }

  function enqueueSyncedProjectionSubscriptionAck(
    sessionId: string,
    subscriptions: readonly SyncedProjectionSubscription[],
  ): void {
    const expected = new Map<string, SyncedProjectionSubscriptionIdentity>();
    for (const subscription of subscriptions) {
      if (
        !isValidSyncedProjectionIdentity(subscription.projection) ||
        !isValidSyncedProjectionIdentity(subscription.key)
      ) {
        continue;
      }
      const identity = { projection: subscription.projection, key: subscription.key };
      expected.set(syncedProjectionEntryId(identity.projection, identity.key), identity);
    }
    const pending = pendingSyncedProjectionSubscriptionAcks.get(sessionId);
    const entry: PendingSyncedProjectionSubscriptionAck = {
      signature: syncedProjectionSubscriptionInventorySignature(subscriptions),
      requested: subscriptions,
      expected,
      acceptedSnapshots: new Set(),
    };
    if (pending) pending.push(entry);
    else pendingSyncedProjectionSubscriptionAcks.set(sessionId, [entry]);
  }

  function pendingSyncedProjectionSubscriptions(
    carrierSessionId: string,
  ): readonly SyncedProjectionSubscription[] | null {
    return pendingSyncedProjectionSubscriptionAcks.get(carrierSessionId)?.[0]?.requested ?? null;
  }

  function noteAcceptedSyncedProjectionSnapshot(carrierSessionId: string, projection: string, key: string): void {
    const pending = pendingSyncedProjectionSubscriptionAcks.get(carrierSessionId)?.[0];
    if (!pending) return;
    const entryId = syncedProjectionEntryId(projection, key);
    if (pending.expected.has(entryId)) pending.acceptedSnapshots.add(entryId);
  }

  function consumeSyncedProjectionSubscriptionsAck(
    carrierSessionId: string,
    subscriptions: readonly SyncedProjectionSubscriptionIdentity[],
  ): SyncedProjectionSubscriptionIdentity[] | null {
    const queue = pendingSyncedProjectionSubscriptionAcks.get(carrierSessionId);
    const pending = queue?.shift();
    if (!queue || !pending) return null;

    const acknowledged = new Set<string>();
    for (const subscription of subscriptions) {
      if (
        !isValidSyncedProjectionIdentity(subscription?.projection) ||
        !isValidSyncedProjectionIdentity(subscription?.key)
      ) {
        continue;
      }
      const entryId = syncedProjectionEntryId(subscription.projection, subscription.key);
      if (pending.expected.has(entryId)) acknowledged.add(entryId);
    }

    if (queue.length > 0) return null;
    pendingSyncedProjectionSubscriptionAcks.delete(carrierSessionId);
    const desired = callbacks.getSyncedProjectionSubscriptions?.(carrierSessionId);
    if (desired === undefined || syncedProjectionSubscriptionInventorySignature(desired) !== pending.signature) {
      return null;
    }
    const accepted = [...acknowledged].filter((entryId) => pending.acceptedSnapshots.has(entryId));
    if (accepted.length < pending.expected.size) partialSyncedProjectionAcks.add(carrierSessionId);
    else partialSyncedProjectionAcks.delete(carrierSessionId);
    return accepted.map((entryId) => pending.expected.get(entryId)!);
  }

  function syncedProjectionsLive(sessionId: string): boolean {
    if (!isSocketSendable(sockets.get(sessionId))) return false;
    if (silentSince(sessionId) !== null) return false;
    if (pendingSyncedProjectionSubscriptionAcks.has(sessionId) || partialSyncedProjectionAcks.has(sessionId))
      return false;
    const desired = callbacks.getSyncedProjectionSubscriptions?.(sessionId);
    return (
      desired !== undefined &&
      syncedProjectionSubscriptionSignatures.get(sessionId) === syncedProjectionSubscriptionInventorySignature(desired)
    );
  }

  /** Since when a socket that owes an answer has said nothing, once that is too long for a slow link. */
  function silentSince(sessionId: string): number | null {
    const awaited = awaitedReplies.get(sessionId);
    if (!awaited) return null;
    const since = Math.max(awaited.askedAt, heardAt.get(sessionId) ?? 0);
    return Date.now() - since > awaited.doubtAfterMs ? since : null;
  }

  function projectionsInDoubtSince(sessionId: string): number | null {
    const silent = silentSince(sessionId);
    if (syncedProjectionsLive(sessionId)) inDoubtSince.delete(sessionId);
    else if (silent !== null && !inDoubtSince.has(sessionId)) inDoubtSince.set(sessionId, silent);
    return inDoubtSince.get(sessionId) ?? null;
  }

  function isDelivering(sessionId: string): boolean {
    return (
      isSocketSendable(sockets.get(sessionId)) &&
      pendingSyncedProjectionSubscriptionAcks.has(sessionId) &&
      Date.now() - (heardAt.get(sessionId) ?? 0) < DELIVERING_MS
    );
  }

  function sendSessionSubscribe(sessionId: string, forceFullHistory = false): boolean {
    const ws = sockets.get(sessionId);
    if (!isSocketSendable(ws)) return false;
    const hasLocalMessages = !forceFullHistory && callbacks.hasLocalMessages(sessionId);
    const lastSeq = hasLocalMessages ? getLastSeq(sessionId) : 0;
    const knownFrozenCount = hasLocalMessages ? callbacks.getKnownFrozenCount(sessionId) : 0;
    const knownFrozenHash = hasLocalMessages ? callbacks.getKnownFrozenHash(sessionId) : undefined;
    const freshWindow = callbacks.getFreshHistoryWindow(sessionId);
    const initialThreadWindow = callbacks.getInitialThreadWindow?.(sessionId) ?? null;
    const sideViews = callbacks.getSideViews?.(sessionId) ?? [];
    const syncedProjectionSubscriptions = callbacks.getSyncedProjectionSubscriptions?.(sessionId);
    // A full-history resync asks for everything again.
    const knownSnapshotParts = forceFullHistory ? undefined : callbacks.getKnownSnapshotParts?.(sessionId);
    ws.send(
      JSON.stringify({
        type: "session_subscribe",
        last_seq: lastSeq,
        known_frozen_count: Math.max(0, Math.floor(knownFrozenCount)),
        ...(knownFrozenHash ? { known_frozen_hash: knownFrozenHash } : {}),
        ...(knownSnapshotParts && Object.keys(knownSnapshotParts).length > 0
          ? { known_snapshot_parts: knownSnapshotParts }
          : {}),
        ...(forceFullHistory ? { full_history_sync: true } : {}),
        ...(syncedProjectionSubscriptions !== undefined
          ? { synced_projection_subscriptions: syncedProjectionSubscriptions }
          : {}),
        history_window_section_turn_count: Math.max(1, Math.floor(freshWindow.sectionTurnCount)),
        history_window_visible_section_count: Math.max(1, Math.floor(freshWindow.visibleSectionCount)),
        ...(freshWindow.targetMessageId ? { history_window_target_message_id: freshWindow.targetMessageId } : {}),
        ...(typeof freshWindow.targetHistoryIndex === "number"
          ? { history_window_target_index: freshWindow.targetHistoryIndex }
          : {}),
        ...(initialThreadWindow ? { initial_thread_window: initialThreadWindow } : {}),
        ...(sideViews.length ? { side_views: sideViews } : {}),
      }),
    );
    if (syncedProjectionSubscriptions !== undefined) {
      syncedProjectionSubscriptionSignatures.set(
        sessionId,
        syncedProjectionSubscriptionInventorySignature(syncedProjectionSubscriptions),
      );
      enqueueSyncedProjectionSubscriptionAck(sessionId, syncedProjectionSubscriptions);
    } else {
      syncedProjectionSubscriptionSignatures.delete(sessionId);
      pendingSyncedProjectionSubscriptionAcks.delete(sessionId);
    }
    browserLoadDiagnostics.capture(sessionId)("subscribe", {
      view: normalizeView(initialThreadWindow?.thread_key ?? "history"),
    });
    recordConnectionCycle(sessionId, "subscribe", {
      lastSeq,
      forceFullHistory,
      ...(initialThreadWindow
        ? {
            selectedThreadKey: initialThreadWindow.thread_key,
            threadItemCount: initialThreadWindow.item_count,
          }
        : {
            selectedThreadKey: "all",
            historyTurnCount: freshWindow.sectionTurnCount * freshWindow.visibleSectionCount,
          }),
    });
    coldSubscribeAwaitingSnapshot.add(sessionId);
    coldSubscribeReceivedHistory.delete(sessionId);
    coldSubscribeBufferedReplay.delete(sessionId);
    return true;
  }

  function nextClientMsgId(): string {
    return `cmsg-${Date.now()}-${++clientMsgCounter}`;
  }

  function handleParsedMessage(sessionId: string, message: SequencedIncomingMessage): void {
    if (
      coldSubscribeAwaitingSnapshot.has(sessionId) &&
      (message.type === "history_sync" ||
        message.type === "history_window_sync" ||
        message.type === "thread_window_sync")
    ) {
      coldSubscribeReceivedHistory.add(sessionId);
    }

    if (message.type === "event_replay" && Array.isArray(message.events)) {
      const replayStartedAt = perfNow();
      let latestProcessed: number | undefined;
      let processedCount = 0;
      const bufferColdReplay =
        coldSubscribeAwaitingSnapshot.has(sessionId) && coldSubscribeReceivedHistory.has(sessionId);
      const bufferedMessages: BrowserIncomingMessage[] = [];
      for (const evt of message.events) {
        if (typeof evt.seq !== "number") continue;
        const previous = getLastSeq(sessionId);
        if (evt.seq <= previous) continue;
        setLastSeq(sessionId, evt.seq);
        latestProcessed = evt.seq;
        processedCount++;
        if (bufferColdReplay) {
          bufferedMessages.push(evt.message);
          continue;
        }
        callbacks.onMessage(sessionId, evt.message, { source: "event_replay", coldBufferedReplay: false });
      }
      if (bufferedMessages.length > 0) {
        const previous = coldSubscribeBufferedReplay.get(sessionId) ?? [];
        coldSubscribeBufferedReplay.set(sessionId, [...previous, ...bufferedMessages]);
      }
      if (typeof latestProcessed === "number") {
        queueAckSeq(sessionId, latestProcessed);
      }
      recordFrontendPerfEntry({
        kind: "event_replay",
        timestamp: Date.now(),
        sessionId,
        eventCount: message.events.length,
        processedCount,
        bufferedCount: bufferedMessages.length,
        durationMs: perfNow() - replayStartedAt,
      });
      return;
    }

    if (typeof message.seq === "number") {
      const previous = getLastSeq(sessionId);
      if (message.seq <= previous) return;
      setLastSeq(sessionId, message.seq);
      queueAckSeq(sessionId, message.seq);
    }

    if (message.type === "session_init" && typeof message.nextEventSeq === "number") {
      const browserSeq = getLastSeq(sessionId);
      if (browserSeq >= message.nextEventSeq) {
        setLastSeq(sessionId, 0);
      }
    }

    if (message.type === "state_snapshot") {
      const bufferedReplay = coldSubscribeBufferedReplay.get(sessionId) ?? [];
      if (message.sessionStatus === "running") {
        const replayStartedAt = perfNow();
        const eventTypeCounts: Record<string, number> = {};
        for (const replayedMessage of bufferedReplay) {
          eventTypeCounts[replayedMessage.type] = (eventTypeCounts[replayedMessage.type] ?? 0) + 1;
        }
        if (bufferedReplay.length > 0) {
          beginColdReplayFlushTiming({
            sessionId,
            eventCount: bufferedReplay.length,
            eventTypeCounts,
            startedAt: replayStartedAt,
          });
        }
        for (const replayedMessage of bufferedReplay) {
          callbacks.onMessage(sessionId, replayedMessage, { source: "event_replay", coldBufferedReplay: true });
        }
        if (bufferedReplay.length > 0) {
          const replayAppliedAt = perfNow();
          completeColdReplayFlushTiming({
            sessionId,
            appliedAt: replayAppliedAt,
            applyDurationMs: replayAppliedAt - replayStartedAt,
          });
        }
      }
      clearColdSubscribeState(sessionId);
    }
    if (message.type === "conversation_sync_complete") {
      const throughSeq = Math.max(0, Math.floor(message.through_seq));
      if (throughSeq > getLastSeq(sessionId)) setLastSeq(sessionId, throughSeq);
      queueAckSeq(sessionId, throughSeq);
      return;
    }
    callbacks.onMessage(sessionId, message, { source: "live" });
  }

  function scheduleReconnect(sessionId: string, wasSettled: boolean): void {
    if (reconnectTimers.has(sessionId)) return;
    const attempts = reconnectAttempts.get(sessionId) || 0;
    const backoff = wasSettled
      ? QUICK_RECONNECT_DELAY_MS
      : Math.min(BASE_RECONNECT_DELAY_MS * Math.pow(2, attempts), MAX_RECONNECT_DELAY_MS);
    const delay = pageHidden() ? HIDDEN_RECONNECT_DELAY_MS : backoff;
    reconnectAttempts.set(sessionId, wasSettled ? 0 : attempts + 1);
    const timer = setTimeout(() => {
      reconnectTimers.delete(sessionId);
      if (callbacks.shouldReconnect && !callbacks.shouldReconnect(sessionId)) {
        return;
      }
      connectSession(sessionId);
    }, delay);
    reconnectTimers.set(sessionId, timer);
  }

  function clearSocketState(sessionId: string, targetWs?: WebSocket): WebSocket | undefined {
    const currentWs = sockets.get(sessionId);
    const ws = targetWs ?? currentWs;

    if (!targetWs) {
      const timer = reconnectTimers.get(sessionId);
      if (timer) {
        clearTimeout(timer);
        reconnectTimers.delete(sessionId);
      }
    }

    const hb = heartbeatIntervals.get(sessionId);
    const hbOwner = heartbeatOwners.get(sessionId);
    if (hb && (!targetWs || hbOwner === ws)) {
      clearInterval(hb);
      heartbeatIntervals.delete(sessionId);
      heartbeatOwners.delete(sessionId);
    }

    if (ws && currentWs === ws) {
      sockets.delete(sessionId);
      stopAwaitingReply(sessionId);
      heardAt.delete(sessionId);
    }
    if (!targetWs || currentWs === ws) {
      browserLoadDiagnostics.close(sessionId);
      clearColdSubscribeState(sessionId);
      syncedProjectionSubscriptionSignatures.delete(sessionId);
      pendingSyncedProjectionResyncs.delete(sessionId);
      pendingSyncedProjectionSubscriptionAcks.delete(sessionId);
    }
    return ws;
  }

  function stopAwaitingReply(sessionId: string): void {
    clearTimeout(awaitedReplies.get(sessionId)?.timer);
    awaitedReplies.delete(sessionId);
    dropReplacement(sessionId);
  }

  /** Something arrived on a session's socket: it works. */
  function noteHeard(sessionId: string): void {
    heardAt.set(sessionId, Date.now());
    dropReplacement(sessionId);
    awaitedReplies.get(sessionId)?.extend();
  }

  /**
   * Asks the server to answer. Only the answer ends the wait: what else arrives may have been on its
   * way before the connection died, or be a long message the answer queues behind, so it extends it.
   * Silence is no proof on a slow connection, so what follows is a second connection, not the end of this one.
   */
  function awaitReply(sessionId: string, ws: WebSocket, timeoutMs: number, doubtAfterMs: number): void {
    clearTimeout(awaitedReplies.get(sessionId)?.timer);
    let dueAt = 0;
    const onDue = () => {
      if (sockets.get(sessionId) !== ws) return;
      if (Date.now() - dueAt > LATE_TIMER_MS) awaitReply(sessionId, ws, timeoutMs, doubtAfterMs);
      else if (pageHidden()) stopAwaitingReply(sessionId);
      else openReplacement(sessionId);
    };
    const wait = () => {
      dueAt = Date.now() + timeoutMs;
      return setTimeout(onDue, timeoutMs);
    };
    const awaited: AwaitedReply = {
      askedAt: Date.now(),
      doubtAfterMs,
      timer: wait(),
      extend: () => {
        clearTimeout(awaited.timer);
        awaited.timer = wait();
      },
    };
    awaitedReplies.set(sessionId, awaited);
    ws.send(JSON.stringify({ type: "ping" }));
  }

  /**
   * Opens a second connection beside a session's own, which is silent or can't connect. Whichever
   * speaks first is kept: a dead one is replaced as fast as a new one opens, while one that is only
   * slow keeps what it has received. Cutting it instead made a slow link start over again and again.
   */
  function openReplacement(sessionId: string): void {
    if (replacements.has(sessionId)) return;
    const ws = new WebSocket(getWsUrl(sessionId));
    const again = () => {
      if (replacements.get(sessionId)?.ws !== ws) return;
      dropReplacement(sessionId);
      if (sockets.has(sessionId) && !pageHidden()) openReplacement(sessionId);
    };
    replacements.set(sessionId, { ws, timer: setTimeout(again, CONNECT_TIMEOUT_MS) });
    ws.onopen = () => {
      if (replacements.get(sessionId)?.ws !== ws) return;
      clearTimeout(replacements.get(sessionId)!.timer);
      replacements.delete(sessionId);
      callbacks.onConnectionDead?.();
      reconnectSession(sessionId, ws);
    };
    ws.onclose = () => {
      if (replacements.get(sessionId)?.ws === ws) setTimeout(again, BASE_RECONNECT_DELAY_MS);
    };
  }

  function dropReplacement(sessionId: string): void {
    const replacement = replacements.get(sessionId);
    if (!replacement) return;
    clearTimeout(replacement.timer);
    replacements.delete(sessionId);
    replacement.ws.close();
  }

  function checkConnection(sessionId: string): void {
    const ws = sockets.get(sessionId);
    if (ws?.readyState === WebSocket.CONNECTING) {
      if (Date.now() - (connectStartedAt.get(ws) ?? 0) > RETURN_REPLY_TIMEOUT_MS) openReplacement(sessionId);
    } else if (ws && isSocketSendable(ws)) awaitReply(sessionId, ws, RETURN_REPLY_TIMEOUT_MS, RETURN_REPLY_IN_DOUBT_MS);
    else connectSession(sessionId);
  }

  /** `opened` is a connection to this session that is already open, for one that replaces another. */
  function connectSession(sessionId: string, opened?: WebSocket): void {
    const existing = sockets.get(sessionId);
    if (existing) {
      if (existing.readyState === WebSocket.OPEN || existing.readyState === WebSocket.CONNECTING) {
        return;
      }
      clearSocketState(sessionId);
    }

    // Clear in-memory seq cache so we use localStorage as source of truth on reconnect
    flushPendingSeqStorage(sessionId);
    lastSeqBySession.delete(sessionId);

    callbacks.onConnecting?.(sessionId, reconnectAttempts.has(sessionId));
    recordConnectionCycle(sessionId, "connect");

    const reused = opened ? null : takeSpareSocket();
    const ws = opened ?? reused ?? new WebSocket(getWsUrl(sessionId));
    ws.binaryType = "arraybuffer";
    // A reused socket may still deliver the previous session's messages; this
    // session's stream starts with its session_init.
    let awaitingSwitchedSessionInit = reused !== null;
    let openedAt: number | null = null;
    sockets.set(sessionId, ws);
    const connectTimer = setTimeout(() => {
      if (sockets.get(sessionId) !== ws || ws.readyState !== WebSocket.CONNECTING || pageHidden()) return;
      openReplacement(sessionId);
    }, CONNECT_TIMEOUT_MS);
    connectStartedAt.set(ws, Date.now());
    browserLoadDiagnostics.connect(sessionId, (message) => {
      if (sockets.get(sessionId) !== ws || !isSocketSendable(ws)) return false;
      ws.send(JSON.stringify(message));
      return true;
    });

    const handleOpen = () => {
      clearTimeout(connectTimer);
      openedAt = Date.now();
      if (sockets.get(sessionId) !== ws) {
        intentionalCloseSockets.add(ws);
        ws.close();
        return;
      }
      noteHeard(sessionId);
      callbacks.onConnected?.(sessionId);
      reconnectAttempts.delete(sessionId);
      recordConnectionCycle(sessionId, "open");
      browserLoadDiagnostics.capture(sessionId)("open");

      sendSessionSubscribe(sessionId);
      callbacks.onSubscribed?.(sessionId);

      const timer = reconnectTimers.get(sessionId);
      if (timer) {
        clearTimeout(timer);
        reconnectTimers.delete(sessionId);
      }

      const hb = setInterval(() => {
        if (sockets.get(sessionId) !== ws || !isSocketSendable(ws)) return;
        if (pageHidden()) ws.send(JSON.stringify({ type: "ping" }));
        else if (!awaitedReplies.has(sessionId)) awaitReply(sessionId, ws, REPLY_TIMEOUT_MS, REPLY_IN_DOUBT_MS);
      }, HEARTBEAT_INTERVAL_MS);
      heartbeatIntervals.set(sessionId, hb);
      heartbeatOwners.set(sessionId, ws);
    };
    ws.onopen = handleOpen;

    const unpacker = new MessageUnpacker(
      (text) => handleText(text),
      (error) => {
        // A reused socket's first frames can be the rest of a message to the previous session.
        if (awaitingSwitchedSessionInit) return;
        console.warn("[ws] a message could not be unpacked, connecting anew:", error);
        if (sockets.get(sessionId) === ws) reconnectSession(sessionId);
      },
    );
    ws.onmessage = (event) => {
      if (sockets.get(sessionId) !== ws) return;
      noteHeard(sessionId);
      unpacker.receive(event.data);
    };

    const handleText = (rawData: string) => {
      if (sockets.get(sessionId) !== ws) return;
      const receivedAt = perfNow();
      const reportLoadStage = browserLoadDiagnostics.capture(sessionId);
      const receiveId = `ws-receive-${++receiveCounter}`;
      try {
        const parseStartedAt = perfNow();
        const data = JSON.parse(rawData) as SequencedIncomingMessage;
        const parsedAt = perfNow();
        if (data.type === "pong") {
          stopAwaitingReply(sessionId);
          return;
        }
        if (awaitingSwitchedSessionInit) {
          if (data.type !== "session_init" || data.session?.session_id !== sessionId) return;
          awaitingSwitchedSessionInit = false;
        }
        if (data.type === "session_init" && data.diagnosticConnectionId) {
          browserLoadDiagnostics.identify(sessionId, data.diagnosticConnectionId);
        }
        if (data.type === "browser_connection_probe") {
          reportLoadStage("sync_marker", {}, receivedAt);
          // This acknowledges transport receipt after preceding sync messages.
          // It deliberately makes no claim about React commit, paint, or usability.
          ws.send(JSON.stringify({ type: "browser_connection_probe_ack", connection_id: data.connection_id }));
          return;
        }
        const parseDurationMs = parsedAt - parseStartedAt;
        const loadMessageType = BROWSER_LOAD_MESSAGE_TYPES.find((type) => type === data.type);
        const loadDetails: Omit<BrowserLoadStage, "stage" | "atMs"> = {
          messageType: loadMessageType,
          receiveId: receiveCounter,
          ...(data.type === "thread_window_sync" ? { view: normalizeView(data.thread_key) } : {}),
          ...(data.type === "thread_window_sync" || data.type === "history_window_sync"
            ? safeWindowHash(data.window.window_hash)
            : {}),
        };
        if (loadMessageType) reportLoadStage("message_received", loadDetails, receivedAt);
        beginHistoryReceiveRenderTiming({
          receiveId,
          sessionId,
          messageType: data.type,
          payloadUtf16CodeUnits: rawData.length,
          receivedAt,
          parseDurationMs,
        });
        const applyStartedAt = perfNow();
        handleParsedMessage(sessionId, data);
        const appliedAt = perfNow();
        const applyDurationMs = appliedAt - applyStartedAt;
        if (loadMessageType)
          reportLoadStage(
            "message_applied",
            {
              ...loadDetails,
              parseMs: parseDurationMs,
              applyMs: applyDurationMs,
            },
            appliedAt,
          );
        recordFrontendPerfEntry({
          kind: "ws_message",
          timestamp: Date.now(),
          sessionId,
          messageType: data.type,
          receiveId,
          durationMs: appliedAt - receivedAt,
          parseDurationMs,
          applyDurationMs,
          ...(typeof data.seq === "number" ? { seq: data.seq } : {}),
          ...(rawData ? { payloadUtf16CodeUnits: rawData.length } : {}),
        });
        completeHistoryReceiveRenderTiming({ receiveId, appliedAt, applyDurationMs });
      } catch {
        discardHistoryReceiveRenderTiming(receiveId);
        // ignore non-JSON messages
      }
    };

    ws.onclose = () => {
      clearTimeout(connectTimer);
      const ownsSessionSocket = sockets.get(sessionId) === ws;
      flushPendingSeqStorage(sessionId);
      clearSocketState(sessionId, ws);
      if (!ownsSessionSocket) return;
      clearFrontendPerfSessionCorrelations(sessionId);
      recordConnectionCycle(sessionId, "close");
      if (suppressCloseHandling) return;
      if (intentionalCloseSockets.has(ws)) return;
      if (!inDoubtSince.has(sessionId)) inDoubtSince.set(sessionId, Date.now());
      callbacks.onDisconnected?.(sessionId);
      // The server closes app connections when it revokes logins; ask whether this browser was signed out.
      void checkLogin();
      scheduleReconnect(sessionId, openedAt !== null && Date.now() - openedAt >= SETTLED_CONNECTION_MS);
    };

    ws.onerror = () => {
      ws.close();
    };

    if (reused) ws.send(JSON.stringify({ type: "session_switch", session_id: sessionId }));
    if (reused || opened) handleOpen();
  }

  function takeSpareSocket(): WebSocket | null {
    const spare = spareSocket;
    spareSocket = null;
    if (!spare) return null;
    clearTimeout(spare.timer);
    return isSocketSendable(spare.ws) ? spare.ws : null;
  }

  /** Keep a still-open socket for the next session instead of closing it; the server unbinds it meanwhile. */
  function parkSocket(ws: WebSocket): void {
    closeSpareSocket();
    ws.onopen = null;
    ws.onmessage = null;
    ws.onerror = () => ws.close();
    ws.onclose = () => {
      if (spareSocket?.ws === ws) {
        clearTimeout(spareSocket.timer);
        spareSocket = null;
      }
    };
    ws.send(JSON.stringify({ type: "session_switch", session_id: null }));
    spareSocket = { ws, timer: setTimeout(closeSpareSocket, SPARE_SOCKET_TTL_MS) };
  }

  function closeSpareSocket(): void {
    const spare = spareSocket;
    spareSocket = null;
    if (!spare) return;
    clearTimeout(spare.timer);
    intentionalCloseSockets.add(spare.ws);
    spare.ws.close();
  }

  function reconnectSession(sessionId: string, opened?: WebSocket): void {
    flushPendingSeqState(sessionId);
    recordConnectionCycle(sessionId, "reconnect");
    const ws = clearSocketState(sessionId);
    if (ws) {
      intentionalCloseSockets.add(ws);
      ws.close();
    }
    connectSession(sessionId, opened);
  }

  function disconnectSession(sessionId: string): void {
    flushPendingSeqState(sessionId);
    clearFrontendPerfSessionCorrelations(sessionId);
    reconnectAttempts.delete(sessionId);
    inDoubtSince.delete(sessionId);
    const ws = clearSocketState(sessionId);
    if (!ws) return;
    if (ws.readyState === WebSocket.OPEN) {
      parkSocket(ws);
      return;
    }
    intentionalCloseSockets.add(ws);
    ws.close();
  }

  function disconnectAll(): void {
    closeSpareSocket();
    for (const [sessionId] of sockets) {
      disconnectSession(sessionId);
    }
  }

  function connectAllSessions(sessions: SdkSessionInfo[]): void {
    for (const session of sessions) {
      if (!session.archived) {
        connectSession(session.sessionId);
      }
    }
  }

  function requestFullHistorySync(sessionId: string): boolean {
    return sendSessionSubscribe(sessionId, true);
  }

  function refreshSyncedProjectionSubscriptions(sessionId: string): boolean {
    const subscriptions = callbacks.getSyncedProjectionSubscriptions?.(sessionId);
    if (subscriptions === undefined) return false;
    const signature = syncedProjectionSubscriptionInventorySignature(subscriptions);
    if (syncedProjectionSubscriptionSignatures.get(sessionId) === signature) return true;
    const ws = sockets.get(sessionId);
    if (!isSocketSendable(ws)) return false;
    ws.send(JSON.stringify({ type: "synced_projection_subscribe", subscriptions }));
    syncedProjectionSubscriptionSignatures.set(sessionId, signature);
    enqueueSyncedProjectionSubscriptionAck(sessionId, subscriptions);

    const activeEntries = new Set(
      subscriptions.map((subscription) => syncedProjectionEntryId(subscription.projection, subscription.key)),
    );
    const pending = pendingSyncedProjectionResyncs.get(sessionId);
    if (pending) {
      for (const entryId of pending) {
        if (!activeEntries.has(entryId)) pending.delete(entryId);
      }
      if (pending.size === 0) pendingSyncedProjectionResyncs.delete(sessionId);
    }
    return true;
  }

  function requestSyncedProjectionResync(carrierSessionId: string, projection: string, key: string): boolean {
    if (!isValidSyncedProjectionIdentity(projection) || !isValidSyncedProjectionIdentity(key)) return false;
    // Fail closed if an unexpected preview/non-selected socket receives a
    // projection message. Only the selected carrier owns projection traffic.
    const desired = callbacks.getSyncedProjectionSubscriptions?.(carrierSessionId);
    if (!desired?.some((subscription) => subscription.projection === projection && subscription.key === key)) {
      return false;
    }
    const entryId = syncedProjectionEntryId(projection, key);
    const pending = pendingSyncedProjectionResyncs.get(carrierSessionId);
    if (pending?.has(entryId)) return true;
    const ws = sockets.get(carrierSessionId);
    if (!isSocketSendable(ws)) return false;
    ws.send(JSON.stringify({ type: "synced_projection_resync", projection, key }));
    if (pending) pending.add(entryId);
    else pendingSyncedProjectionResyncs.set(carrierSessionId, new Set([entryId]));
    return true;
  }

  function hasPendingSyncedProjectionResync(carrierSessionId: string, projection: string, key: string): boolean {
    return pendingSyncedProjectionResyncs.get(carrierSessionId)?.has(syncedProjectionEntryId(projection, key)) ?? false;
  }

  function resolveSyncedProjectionResync(carrierSessionId: string, projection: string, key: string): void {
    const pending = pendingSyncedProjectionResyncs.get(carrierSessionId);
    if (!pending) return;
    pending.delete(syncedProjectionEntryId(projection, key));
    if (pending.size === 0) pendingSyncedProjectionResyncs.delete(carrierSessionId);
  }

  function waitForConnection(sessionId: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const check = setInterval(() => {
        const ws = sockets.get(sessionId);
        if (isSocketSendable(ws)) {
          clearInterval(check);
          clearTimeout(timeout);
          resolve();
        }
      }, 50);
      const timeout = setTimeout(() => {
        clearInterval(check);
        reject(new Error("Connection timeout"));
      }, 10000);
    });
  }

  function sendToSession(sessionId: string, msg: BrowserOutgoingMessage): boolean {
    const ws = sockets.get(sessionId);
    let outgoing: BrowserOutgoingMessage = msg;

    if (IDEMPOTENT_OUTGOING_TYPES.has(msg.type)) {
      switch (msg.type) {
        case "user_message":
        case "vscode_selection_update":
        case "permission_response":
        case "interrupt":
        case "cancel_pending_codex_input":
        case "retry_pending_codex_input":
        case "resolve_codex_turn_recovery":
        case "release_codex_auto_paused_inputs":
        case "set_model":
        case "set_codex_reasoning_effort":
        case "set_claude_reasoning_effort":
        case "set_codex_service_tier":
        case "set_codex_ui_mode":
        case "set_permission_mode":
        case "leader_thread_tabs_update":
        case "mcp_get_status":
        case "mcp_toggle":
        case "mcp_reconnect":
        case "mcp_set_servers":
        case "mcp_sign_in":
        case "mcp_sign_in_callback":
        case "set_ask_permission":
          if (!msg.client_msg_id) {
            outgoing = { ...msg, client_msg_id: nextClientMsgId() };
          }
          break;
      }
    }

    if (isSocketSendable(ws)) {
      ws.send(JSON.stringify(outgoing));
      if (msg.type === "thread_window_request" || msg.type === "history_window_request") {
        browserLoadDiagnostics.capture(sessionId)("view_request", {
          view: normalizeView(msg.type === "thread_window_request" ? msg.thread_key : "history"),
        });
      }
      return true;
    }

    return false;
  }

  function sendGlobalMessage(msg: BrowserOutgoingMessage, preferredSessionId?: string | null): boolean {
    if (preferredSessionId && sendToSession(preferredSessionId, msg)) {
      return true;
    }

    for (const [sessionId] of sockets) {
      if (preferredSessionId && sessionId === preferredSessionId) continue;
      if (sendToSession(sessionId, msg)) {
        return true;
      }
    }

    return false;
  }

  function hasSocket(sessionId: string): boolean {
    return sockets.has(sessionId);
  }

  function getSocketState(sessionId: string): number | null {
    return sockets.get(sessionId)?.readyState ?? null;
  }

  function closeAllForUnload(): void {
    suppressCloseHandling = true;
    closeSpareSocket();
    flushPendingSeqState();
    for (const [sessionId, ws] of sockets) {
      clearSocketState(sessionId);
      ws.close();
    }
    sockets.clear();
  }

  if (typeof window !== "undefined") {
    window.addEventListener("pagehide", () => flushPendingSeqState());
    window.addEventListener("beforeunload", () => flushPendingSeqState());
  }
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") {
        flushPendingSeqState();
      }
    });
  }

  return {
    connectSession,
    reconnectSession,
    checkConnection,
    disconnectSession,
    disconnectAll,
    connectAllSessions,
    waitForConnection,
    sendToSession,
    sendGlobalMessage,
    requestFullHistorySync,
    refreshSyncedProjectionSubscriptions,
    syncedProjectionsLive,
    isDelivering,
    projectionsInDoubtSince,
    requestSyncedProjectionResync,
    hasPendingSyncedProjectionResync,
    resolveSyncedProjectionResync,
    noteAcceptedSyncedProjectionSnapshot,
    pendingSyncedProjectionSubscriptions,
    consumeSyncedProjectionSubscriptionsAck,
    hasSocket,
    getSocketState,
    closeAllForUnload,
  };
}
