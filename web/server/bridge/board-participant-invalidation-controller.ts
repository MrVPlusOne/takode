import type { BoardRow, BrowserIncomingMessage } from "../session-types.js";
import { getBoardForSession, getCompletedBoardForSession } from "./board-watchdog-controller.js";
import type { Session } from "./ws-bridge-session.js";

const INVALIDATION_DELAY_MS = 50;
const REVIEWER_LIFECYCLE_TYPES = new Set(["session_created", "session_archived", "session_deleted"]);

type ReviewerLifecycleMessage = Extract<
  BrowserIncomingMessage,
  { type: "session_created" | "session_archived" | "session_deleted" }
>;

type PendingInvalidationState = {
  byLeader: Map<string, Map<string, number | string>>;
  timer: ReturnType<typeof setTimeout> | null;
};

const pendingInvalidations = new WeakMap<object, PendingInvalidationState>();

function lifecycleRelation(host: any, msg: ReviewerLifecycleMessage) {
  const launcherSession = host.launcher?.getSession?.(msg.session_id);
  const relation = msg as ReviewerLifecycleMessage & { reviewerOf?: number; herdedBy?: string };
  const reviewerOf = launcherSession?.reviewerOf ?? relation.reviewerOf;
  const leaderSessionId = launcherSession?.herdedBy ?? relation.herdedBy;
  if (typeof reviewerOf !== "number" || typeof leaderSessionId !== "string" || !leaderSessionId) return null;
  return { reviewerOf, leaderSessionId };
}

function effectiveBoardWorkerNum(host: any, row: BoardRow): number | undefined {
  const resolvedWorkerNum = row.worker ? host.launcher?.getSession?.(row.worker)?.sessionNum : undefined;
  return typeof resolvedWorkerNum === "number" ? resolvedWorkerNum : row.workerNum;
}

function matchingActiveRows(host: any, leaderSessionId: string, reviewerOf: number): BoardRow[] {
  return getBoardForSession(host.sessions, leaderSessionId).filter(
    (row) => effectiveBoardWorkerNum(host, row) === reviewerOf,
  );
}

function isRowWorker(host: any, row: BoardRow, workerSessionId: string, workerNum?: number): boolean {
  return (
    row.worker === workerSessionId ||
    (typeof workerNum === "number" && effectiveBoardWorkerNum(host, row) === workerNum)
  );
}

function matchingWorkerRows(
  host: any,
  leaderSessionId: string,
  workerSessionId: string,
  workerNum?: number,
): BoardRow[] {
  return getBoardForSession(host.sessions, leaderSessionId).filter(
    (row) =>
      isRowWorker(host, row, workerSessionId, workerNum) ||
      // A helper the row waits on is shown with the row too, so its changes refresh it as well.
      (typeof workerNum === "number" && !!row.waitFor?.includes(`#${workerNum}`)),
  );
}

function flushPendingInvalidations(host: any, state: PendingInvalidationState): void {
  state.timer = null;
  const pending = [...state.byLeader.entries()];
  state.byLeader.clear();

  for (const [leaderSessionId, questWorkers] of pending) {
    const session = host.sessions.get(leaderSessionId) as Session | undefined;
    if (!session) continue;
    const board = getBoardForSession(host.sessions, leaderSessionId);
    const stillRelevant = board.some(
      (row) =>
        questWorkers.get(row.questId.toLowerCase()) === effectiveBoardWorkerNum(host, row) ||
        questWorkers.get(row.questId.toLowerCase()) === row.worker,
    );
    if (!stillRelevant) continue;
    const completedBoard = getCompletedBoardForSession(host.sessions, leaderSessionId);
    host.broadcastToBrowsers(
      session,
      {
        type: "board_updated",
        board,
        completedBoard,
        rowSessionStatuses: host.getBoardRowSessionStatuses(leaderSessionId, board, completedBoard),
      },
      { skipBuffer: true, skipGlobalActivity: true },
    );
  }
}

function scheduleRelationInvalidation(host: any, leaderSessionId: string, reviewerOf: number): void {
  const rows = matchingActiveRows(host, leaderSessionId, reviewerOf);
  queueInvalidation(
    host,
    leaderSessionId,
    rows.map((row) => [row.questId, reviewerOf]),
  );
}

/** Queue a leader's board rows for one coalesced refresh, each keyed to the worker it showed when queued. */
function queueInvalidation(host: any, leaderSessionId: string, entries: Array<[string, number | string]>): void {
  if (entries.length === 0) return;
  let state = pendingInvalidations.get(host);
  if (!state) {
    state = { byLeader: new Map(), timer: null };
    pendingInvalidations.set(host, state);
  }
  const questWorkers = state.byLeader.get(leaderSessionId) ?? new Map<string, number | string>();
  for (const [questId, worker] of entries) questWorkers.set(questId.toLowerCase(), worker);
  state.byLeader.set(leaderSessionId, questWorkers);
  if (state.timer) return;
  state.timer = setTimeout(() => flushPendingInvalidations(host, state!), INVALIDATION_DELAY_MS);
  const timerWithUnref = state.timer as ReturnType<typeof setTimeout> & { unref?: () => void };
  timerWithUnref.unref?.();
}

function rowWorkerEntries(host: any, rows: BoardRow[], fallback: string): Array<[string, number | string]> {
  return rows.map((row) => {
    const rowWorkerNum = effectiveBoardWorkerNum(host, row);
    return [row.questId, typeof rowWorkerNum === "number" ? rowWorkerNum : (row.worker ?? fallback)];
  });
}

export function scheduleBoardParticipantRefreshForSession(host: any, participantSessionId: string): void {
  const launcherSession = host.launcher?.getSession?.(participantSessionId);
  const leaderSessionId = launcherSession?.herdedBy;
  if (typeof leaderSessionId !== "string" || !leaderSessionId) return;
  const workerNum = typeof launcherSession?.sessionNum === "number" ? launcherSession.sessionNum : undefined;
  const rows = matchingWorkerRows(host, leaderSessionId, participantSessionId, workerNum);
  queueInvalidation(host, leaderSessionId, rowWorkerEntries(host, rows, participantSessionId));

  // Rows on any leader's board that wait for one of this session's quests show it as well.
  const ownQuests = new Set(
    rows
      .filter((row) => isRowWorker(host, row, participantSessionId, workerNum))
      .map((row) => row.questId.toLowerCase()),
  );
  if (ownQuests.size === 0) return;
  for (const leader of host.sessions.values() as Iterable<Session>) {
    const waiting = getBoardForSession(host.sessions, leader.id).filter((row) =>
      row.waitFor?.some((ref) => ownQuests.has(ref.toLowerCase())),
    );
    queueInvalidation(host, leader.id, rowWorkerEntries(host, waiting, participantSessionId));
  }
}

export function broadcastGlobalAndScheduleBoardParticipantRefresh(host: any, msg: BrowserIncomingMessage): void {
  for (const session of host.sessions.values() as Iterable<Session>) {
    host.broadcastToBrowsers(session, msg, { skipBuffer: true });
  }
  if (!REVIEWER_LIFECYCLE_TYPES.has(msg.type)) return;
  const relation = lifecycleRelation(host, msg as ReviewerLifecycleMessage);
  if (!relation) return;
  scheduleRelationInvalidation(host, relation.leaderSessionId, relation.reviewerOf);
}
