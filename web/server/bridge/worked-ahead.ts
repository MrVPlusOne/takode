/**
 * Work done ahead of an open question must not land or move the quest on until the user answers.
 *
 * A question asked with a default answer goes ahead after its wait (`needs-input-proceed.ts`) and
 * stays open. While it is open, Work -> Memory, landing submissions and completing Memory refuse for
 * the quest it concerns: the leader's questions about that quest, and the worker's own questions.
 * Questions asked with `--no-checkpoint` and no default never went ahead, so they keep passing.
 */

import type { BoardRow, SessionNotification } from "../session-types.js";

type SessionLike = { id: string; notifications?: SessionNotification[]; board?: Map<string, BoardRow> };

/** Open questions work went ahead of: the leader's about `questId`, and any of the worker's own. */
export function openWorkedAheadQuestions(input: {
  leader?: SessionLike;
  worker?: SessionLike;
  questId?: string;
}): SessionNotification[] {
  const open = (notification: SessionNotification) =>
    notification.category === "needs-input" && !notification.done && notification.proceededAt !== undefined;
  const questId = input.questId?.toLowerCase();
  const leaderQuestions = questId
    ? (input.leader?.notifications ?? []).filter((n) => open(n) && n.questId?.toLowerCase() === questId)
    : [];
  return [...leaderQuestions, ...(input.worker?.notifications ?? []).filter(open)];
}

/** The refusal for an action on a quest whose work went ahead of an open question, or null when none is open. */
export function workedAheadBlockError(input: Parameters<typeof openWorkedAheadQuestions>[0]): string | null {
  const open = openWorkedAheadQuestions(input);
  if (open.length === 0) return null;
  const names = open.map((n) => `"${n.summary ?? n.id}"`).join(", ");
  return `Work went ahead of ${open.length === 1 ? "a question" : "questions"} the user has not answered yet (${names}). Until the answer arrives or the question is resolved, Takode refuses Work -> Memory, landing and completing the quest.`;
}

/** The worker of the quest a leader's question is about, when another session does that work. */
export function questWorkerOf(leader: SessionLike, notification: SessionNotification): string | undefined {
  const worker = notification.questId ? leader.board?.get(notification.questId)?.worker : undefined;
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
