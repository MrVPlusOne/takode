/**
 * Work done ahead of an open question must not land or move the quest on until the user answers.
 *
 * A question asked with a default answer goes ahead after its wait (`needs-input-proceed.ts`) and
 * stays open. While it is open, Work -> Memory, landing (at submission and again when a landing run
 * takes the waiting change) and completing the quest (Memory, a leader's forced completion, and a
 * landed quest's parked completion, which waits) refuse for the quest it guards: a leader's question about that quest (tagged with it, or linked to its board row
 * as a User Checkpoint question or an open question), and any of the quest worker's own questions. Its
 * asker cannot resolve it before the user replied (`takode notify resolve` refuses), so replacing it
 * with a shorter question keeps the block. A question guarding no quest (asked in a thread no row
 * links) cannot be guarded; the messages and the card then say so instead of promising it.
 */

import type { BoardRow, SessionNotification } from "../session-types.js";

type SessionLike = { id: string; notifications?: SessionNotification[]; board?: Map<string, BoardRow> };

/** A needs-input question that went ahead on its default and is still open. */
export function isOpenWorkedAhead(notification: SessionNotification): boolean {
  return notification.category === "needs-input" && !notification.done && notification.proceededAt !== undefined;
}

/**
 * Whether a leader's question concerns a row's quest: tagged with it, linked to the row, or guarding it
 * (a replacement keeps the quests the question it replaced guarded).
 */
function concernsRow(notification: SessionNotification, row: BoardRow): boolean {
  const id = notification.id.toLowerCase();
  return (
    notification.questId?.toLowerCase() === row.questId.toLowerCase() ||
    (notification.guardedQuestIds ?? []).some((questId) => questId.toLowerCase() === row.questId.toLowerCase()) ||
    (row.openQuestions ?? []).includes(id) ||
    (row.waitForInput ?? []).includes(id)
  );
}

/** Open questions work went ahead of on a quest: the leader's about it, and any of the worker's own. */
export function openWorkedAheadQuestions(input: {
  leader?: SessionLike;
  worker?: SessionLike;
  questId?: string;
}): SessionNotification[] {
  const row = input.questId ? input.leader?.board?.get(input.questId.toLowerCase()) : undefined;
  const questId = input.questId?.toLowerCase();
  const leaderQuestions = (input.leader?.notifications ?? []).filter(
    (n) =>
      isOpenWorkedAhead(n) &&
      (row ? concernsRow(n, row) : questId !== undefined && n.questId?.toLowerCase() === questId),
  );
  return [...leaderQuestions, ...(input.worker?.notifications ?? []).filter(isOpenWorkedAhead)];
}

/** The refusal for an action on a quest whose work went ahead of an open question, or null when none is open. */
export function workedAheadBlockError(input: Parameters<typeof openWorkedAheadQuestions>[0]): string | null {
  const open = openWorkedAheadQuestions(input);
  if (open.length === 0) return null;
  const names = open.map((n) => `"${n.summary ?? n.id}"`).join(", ");
  return `Work went ahead of ${open.length === 1 ? "a question" : "questions"} the user has not answered yet (${names}). Until the user answers, Takode refuses Work -> Memory, landing and completing the quest.`;
}

/**
 * The refusal for a landing that names no quest: any row the caller works on whose work went ahead of
 * an open question, or the caller's own open questions that went ahead.
 */
export function workedAheadBlockForWorker(sessions: Iterable<SessionLike>, workerSessionId: string): string | null {
  const all = [...sessions];
  const worker = all.find((session) => session.id === workerSessionId);
  for (const leader of all) {
    for (const row of leader.board?.values() ?? []) {
      if (row.worker !== workerSessionId) continue;
      const error = workedAheadBlockError({ leader, worker, questId: row.questId });
      if (error) return error;
    }
  }
  return workedAheadBlockError({ worker });
}

/**
 * The refusal for landing a session's change: for its quest when it names one, otherwise as
 * `workedAheadBlockForWorker`.
 */
export function workedAheadLandingBlock(
  sessions: Iterable<SessionLike>,
  workerSessionId: string,
  questId: string | undefined,
): string | null {
  return questId
    ? workedAheadQuestBlock(sessions, { questId, workerSessionId })
    : workedAheadBlockForWorker(sessions, workerSessionId);
}

/**
 * The refusal for landing or completing a quest, found from the sessions: the leader whose board holds
 * its row (else `leaderSessionId`), and its worker (`workerSessionId`, else the row's).
 */
export function workedAheadQuestBlock(
  sessions: Iterable<SessionLike>,
  input: { questId: string; workerSessionId?: string; leaderSessionId?: string },
): string | null {
  const all = [...sessions];
  const questId = input.questId.toLowerCase();
  const leader =
    all.find((session) => {
      const row = session.board?.get(questId);
      return row && (!input.workerSessionId || row.worker === input.workerSessionId);
    }) ??
    all.find((session) => session.board?.has(questId)) ??
    all.find((session) => session.id === input.leaderSessionId);
  const workerId = input.workerSessionId ?? leader?.board?.get(questId)?.worker;
  return workedAheadBlockError({ leader, worker: all.find((session) => session.id === workerId), questId });
}

/**
 * The quests a question guards once it goes ahead: for a leader's question, the rows on its board it
 * concerns; for a worker's own question, the rows it works on. Empty when nothing can be guarded.
 */
export function questsGuardedBy(
  asker: SessionLike,
  notification: SessionNotification,
  sessions: Iterable<SessionLike>,
): string[] {
  const own = [...(asker.board?.values() ?? [])].filter((row) => concernsRow(notification, row));
  if (own.length > 0) return own.map((row) => row.questId);
  return [...sessions].flatMap((leader) =>
    [...(leader.board?.values() ?? [])].filter((row) => row.worker === asker.id).map((row) => row.questId),
  );
}

/** The worker of the quest a leader's question concerns, when another session does that work. */
export function questWorkerOf(leader: SessionLike, notification: SessionNotification): string | undefined {
  const row = [...(leader.board?.values() ?? [])].find((candidate) => concernsRow(notification, candidate));
  const worker = row?.worker;
  return worker && worker !== leader.id ? worker : undefined;
}

/**
 * Why a quest's row may not move on now: an unresolved User Checkpoint (`checkpointError`), or work that
 * went ahead of a question the user has not answered. Null when nothing holds it.
 */
export function userWaitBlockError(input: {
  row: Pick<BoardRow, "waitForInput">;
  getSession: (sessionId: string) => SessionLike | undefined;
  leaderSessionId: string;
  workerSessionId: string;
  questId: string;
  checkpointError: string;
}): string | null {
  if ((input.row.waitForInput ?? []).length > 0) return input.checkpointError;
  return workedAheadBlockError({
    leader: input.getSession(input.leaderSessionId),
    worker: input.getSession(input.workerSessionId),
    questId: input.questId,
  });
}
