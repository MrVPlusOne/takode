import type {
  BoardRow,
  BrowserIncomingMessage,
  BrowserOutgoingMessage,
  SessionAttentionRecord,
} from "../session-types.js";
import { snapshotPartHash, type KnownSnapshotParts } from "../../shared/snapshot-part-hash.js";
import { viewportHandoffStateIdentity, type ViewportHandoffSessionState } from "../../shared/viewport-handoff.js";
import { boardListFields, browserBoardRows } from "./browser-board-rows.js";
import { buildBackendStateSnapshot } from "./backend-state-snapshot.js";
import { codexReasoningSnapshotFields } from "./codex-reasoning-preview-state.js";
import { getSessionDraftsSnapshot, type DraftSession } from "./session-drafts-controller.js";
import { getBrowserSessionNotifications, getNotificationStatusSnapshot } from "./session-notification-controller.js";
import { getCodexAutoPauseRecoveryProgress } from "../codex-result-error-auto-pause.js";
import { attentionRecordFields, notificationListFields } from "./feed-attention-lists.js";
import { treeGroupUpdates } from "./tree-group-updates.js";
import {
  deriveActiveTurnRoute,
  deriveSessionStatus,
  sendLeaderProjectionSnapshot,
  sendToBrowser,
  type BrowserTransportDeps,
  type BrowserTransportSessionLike,
  type BrowserTransportSocketLike,
  type BrowserTransportTreeGroupState,
} from "./browser-transport-controller.js";

/** What a subscribing socket already received or holds, for leaving it out of later subscribe snapshots. */
export interface SubscribeSnapshotSocketData {
  /** Hashes of the large snapshot parts the browser named in its subscribe as already held. */
  knownSnapshotParts?: KnownSnapshotParts;
  /**
   * The lists the feed attention snapshot of this subscribe left the browser with, by hash: the state
   * snapshot sends only what they still lack.
   */
  feedAttentionHeld?: { notifications?: string; attention_records?: string };
  initialTreeGroupState?: Promise<BrowserTransportTreeGroupState | null>;
}

function socketData(ws: BrowserTransportSocketLike): SubscribeSnapshotSocketData {
  return (ws.data ??= {}) as SubscribeSnapshotSocketData;
}

/** What the first snapshot of a long list holds: everything open, and what changed this recently. */
const RECENT_ENTRY_MS = 3 * 24 * 60 * 60_000;

/** Notifications and attention records go ahead of the conversation window: the
 *  feed places chips and rows from them, so arriving after it (the state snapshot
 *  comes last) they would push the first rendered messages around. A browser holding no recent copy
 *  gets the recent entries first and the older ones with the state snapshot: a busy leader has
 *  thousands, and on a slow connection they held the conversation back for half a minute. */
export function sendFeedAttentionSnapshot(session: BrowserTransportSessionLike, ws: BrowserTransportSocketLike): void {
  const lists = feedAttentionLists(session, socketData(ws).knownSnapshotParts, { recentFirst: true });
  sendToBrowser(ws, {
    type: "feed_attention_snapshot",
    ...lists,
    ...getNotificationStatusSnapshot(session),
  } as BrowserIncomingMessage);
  socketData(ws).feedAttentionHeld = {
    notifications: lists.notificationsHash,
    attention_records: lists.attentionRecordsHash,
  };
}

/** The notification list and attention records, each left out or sent as changes when the browser holds a recent copy. */
function feedAttentionLists(
  session: BrowserTransportSessionLike,
  known: KnownSnapshotParts | undefined,
  { recentFirst = false } = {},
) {
  const since = Date.now() - RECENT_ENTRY_MS;
  const notifications = getBrowserSessionNotifications(session);
  const records = (session.attentionRecords ?? []) as SessionAttentionRecord[];
  const notificationFields = notificationListFields(session, notifications, known?.notifications);
  const recordFields = attentionRecordFields(session, records, known?.attention_records);
  if (!recentFirst) return { ...notificationFields, ...recordFields };
  return {
    ...(notificationFields.notifications
      ? notificationListFields(
          session,
          notifications.filter((entry) => !entry.done || Math.max(entry.timestamp, entry.doneAt ?? 0) >= since),
          undefined,
        )
      : notificationFields),
    ...(recordFields.attentionRecords
      ? attentionRecordFields(
          session,
          records.filter((entry) => !isSettled(entry) || entry.updatedAt >= since),
          undefined,
        )
      : recordFields),
  };
}

function isSettled(record: SessionAttentionRecord): boolean {
  return record.resolvedAt !== undefined || record.dismissedAt !== undefined;
}

/**
 * The session's authoritative state, last in the subscribe. Parts the browser
 * already holds are left out: the active board when the browser's copy
 * hashes the same, the completed board and row statuses when it holds the current
 * ones (or sent as changes from a recent copy), and the notifications and
 * attention records this subscribe already sent in the feed
 * attention snapshot (later changes reach the subscribed socket live).
 */
export function sendStateSnapshot(
  session: BrowserTransportSessionLike,
  ws: BrowserTransportSocketLike,
  deps: BrowserTransportDeps,
): void {
  const data = socketData(ws);
  const known = data.knownSnapshotParts;
  const feedAttentionHeld = data.feedAttentionHeld;
  delete data.knownSnapshotParts;
  delete data.feedAttentionHeld;
  const board = deps.getBoard(session.id) as BoardRow[];
  const completedBoard = deps.getCompletedBoard(session.id) as BoardRow[];
  const browserBoard = browserBoardRows(board);
  const boardHeld = !!known?.board && known.board === snapshotPartHash(browserBoard);
  const notificationStatus = getNotificationStatusSnapshot(session);
  sendToBrowser(ws, {
    type: "state_snapshot",
    sessionStatus: deriveSessionStatus(session, deps),
    permissionMode: session.state.permissionMode,
    ...buildBackendStateSnapshot(session, deps),
    uiMode: session.state.uiMode ?? null,
    askPermission: session.state.askPermission ?? true,
    generationStartedAt: session.generationStartedAt ?? null,
    activeTurnRoute: deriveActiveTurnRoute(session),
    ...codexReasoningSnapshotFields(session),
    codexAutoPauseRecoveryProgress: getCodexAutoPauseRecoveryProgress(session),
    ...(boardHeld ? {} : { board: browserBoard }),
    ...boardListFields(
      session,
      completedBoard,
      deps.getBoardRowSessionStatuses(session.id, board, completedBoard),
      known,
    ),
    ...feedAttentionLists(session, feedAttentionHeld ?? known),
    drafts: getSessionDraftsSnapshot(session as DraftSession),
    notificationUrgency: notificationStatus.notificationUrgency,
    activeNotificationCount: notificationStatus.activeNotificationCount,
    activeNeedsInputNotificationCount: notificationStatus.activeNeedsInputNotificationCount,
    activeReviewNotificationCount: notificationStatus.activeReviewNotificationCount,
    mutedNeedsInputNotificationCount: notificationStatus.mutedNeedsInputNotificationCount,
    notificationStatusVersion: notificationStatus.notificationStatusVersion,
    notificationStatusUpdatedAt: notificationStatus.notificationStatusUpdatedAt,
  } as BrowserIncomingMessage);
}

/**
 * The session tree groups, prepared when the socket opened; left out when the
 * browser's copy hashes the same, and sent as changed assignments when it holds a recent copy.
 */
export async function sendInitialTreeGroupState(ws: BrowserTransportSocketLike): Promise<void> {
  const data = socketData(ws);
  const pending = data.initialTreeGroupState;
  // Read before waiting: the state snapshot clears the subscribe's held parts.
  const held = data.knownSnapshotParts?.tree_groups;
  delete data.initialTreeGroupState;
  if (!pending) return;
  try {
    const treeGroups = await pending;
    if (!treeGroups) return;
    const update = treeGroupUpdates.forBrowser(treeGroups, held);
    if (update) sendToBrowser(ws, update);
  } catch {
    // Preparation already records the failure; socket cleanup is handled elsewhere.
  }
}

/**
 * Sends a list again to a browser whose copy did not match an update it
 * received (`list_resync`): as changes from the copy it holds when that copy
 * is recent, otherwise whole.
 */
export async function answerListResync(
  session: BrowserTransportSessionLike,
  ws: BrowserTransportSocketLike,
  list: Extract<BrowserOutgoingMessage, { type: "list_resync" }>["list"],
  held: string,
  deps: Pick<
    BrowserTransportDeps,
    "getTreeGroupState" | "getBoard" | "getCompletedBoard" | "getBoardRowSessionStatuses" | "getLauncherSessionInfo"
  >,
): Promise<void> {
  if (list === "leader_projection") {
    sendLeaderProjectionSnapshot(session, ws, deps);
    return;
  }
  if (list === "completed_board" || list === "row_session_statuses") {
    const board = deps.getBoard(session.id) as BoardRow[];
    const completedBoard = deps.getCompletedBoard(session.id) as BoardRow[];
    const fields = boardListFields(
      session,
      completedBoard,
      deps.getBoardRowSessionStatuses(session.id, board, completedBoard),
      { [list]: held },
    );
    // Only the list asked for: the browser's copy of the other one is not in question.
    const prefix = list === "completed_board" ? "completedBoard" : "rowSessionStatuses";
    sendToBrowser(ws, {
      type: "board_updated",
      board: browserBoardRows(board),
      ...Object.fromEntries(Object.entries(fields).filter(([key]) => key.startsWith(prefix))),
    } as BrowserIncomingMessage);
    return;
  }
  if (list === "notifications") {
    sendToBrowser(ws, {
      type: "notification_update",
      ...notificationListFields(session, getBrowserSessionNotifications(session), held),
      ...getNotificationStatusSnapshot(session),
    } as BrowserIncomingMessage);
    return;
  }
  if (list === "attention_records") {
    sendToBrowser(ws, {
      type: "attention_records_update",
      ...attentionRecordFields(session, (session.attentionRecords ?? []) as SessionAttentionRecord[], held),
    } as BrowserIncomingMessage);
    return;
  }
  const update = treeGroupUpdates.forBrowser(await deps.getTreeGroupState(), held);
  if (update) sendToBrowser(ws, update);
}

/** The scroll-position state, or only its identity when the browser named it as held: a busy leader's is about 17 KB. */
export function viewportHandoffStateMessage(state: ViewportHandoffSessionState, held?: string): BrowserIncomingMessage {
  const identity = viewportHandoffStateIdentity(state);
  return {
    type: "viewport_handoff_state",
    ...(held === identity ? { held: identity } : { state }),
    serverNow: Math.max(Date.now(), state.updatedAt),
  };
}
