import type {
  ActiveCodexReasoningPreview,
  ActiveTurnRoute,
  BoardParticipantStatus,
  BoardRow,
  BoardRowSessionStatus,
} from "./session-types.js";
import { getWaitForRefKind, isBoardWorkerOnQuest } from "../shared/quest-journey.js";

type BoardSessionLike = {
  sessionId: string;
  sessionNum?: number | null;
  reviewerOf?: number;
  archived?: boolean;
  state?: string | null;
  cliConnected?: boolean;
  name?: string;
  activeTurnRoute?: ActiveTurnRoute | null;
  codexReasoningPreviews?: ActiveCodexReasoningPreview[];
  generationStartedAt?: number | null;
};

export function deriveBoardParticipantRuntimeStatus(
  session: Pick<BoardSessionLike, "archived" | "cliConnected" | "state">,
) {
  if (session.archived) return "archived" as const;
  if (session.cliConnected) return session.state === "running" ? ("running" as const) : ("idle" as const);
  return "disconnected" as const;
}

function toBoardParticipantStatus(session: BoardSessionLike): BoardParticipantStatus {
  const status = deriveBoardParticipantRuntimeStatus(session);
  return {
    sessionId: session.sessionId,
    sessionNum: session.sessionNum,
    name: session.name,
    status,
    ...(status === "running" && session.activeTurnRoute ? { activeTurnRoute: session.activeTurnRoute } : {}),
    ...(session.codexReasoningPreviews?.length ? { codexReasoningPreviews: session.codexReasoningPreviews } : {}),
    ...(status === "running" && typeof session.generationStartedAt === "number"
      ? { generationStartedAt: session.generationStartedAt }
      : {}),
  };
}

/**
 * The sessions each board row shows: its worker, the worker's active reviewer, and the
 * sessions its wait-for list names (see `BoardRowSessionStatus.helpers`). `boardRowsForQuest`
 * finds a waited-on quest's active rows on every leader's board; without it, only the
 * active rows given here are searched.
 */
export function buildBoardRowSessionStatuses(
  rows: BoardRow[],
  sessions: BoardSessionLike[],
  boardRowsForQuest?: (questId: string) => readonly BoardRow[],
): Record<string, BoardRowSessionStatus> {
  if (rows.length === 0) return {};

  const sessionsById = new Map(sessions.map((session) => [session.sessionId, session]));
  const sessionsByNum = new Map<number, BoardSessionLike>();
  const activeReviewersByParent = new Map<number, BoardSessionLike>();

  for (const session of sessions) {
    if (session.sessionNum != null) sessionsByNum.set(session.sessionNum, session);
    if (!session.archived && session.reviewerOf != null && !activeReviewersByParent.has(session.reviewerOf)) {
      activeReviewersByParent.set(session.reviewerOf, session);
    }
  }

  const rowWorker = (row: BoardRow) =>
    (row.worker ? sessionsById.get(row.worker) : undefined) ??
    (row.workerNum != null ? sessionsByNum.get(row.workerNum) : undefined);
  const rowsForQuest =
    boardRowsForQuest ??
    ((questId: string) =>
      rows.filter((row) => row.completedAt === undefined && row.questId.toLowerCase() === questId.toLowerCase()));
  // A quest the row waits on is being done by that quest's worker while it is on it.
  const waitedOnSessions = (ref: string): (BoardSessionLike | undefined)[] => {
    const kind = getWaitForRefKind(ref);
    if (kind === "session") return [sessionsByNum.get(Number(ref.slice(1)))];
    if (kind !== "quest") return [];
    return rowsForQuest(ref)
      .filter((waited) => isBoardWorkerOnQuest(waited.status))
      .map(rowWorker);
  };

  const statuses: Record<string, BoardRowSessionStatus> = {};
  for (const row of rows) {
    // Callers pass active rows before completed history. Keep the active
    // projection when both arrays contain the same quest.
    if (statuses[row.questId]) continue;
    const workerSession = rowWorker(row);
    const reviewerSession =
      row.workerNum != null
        ? activeReviewersByParent.get(row.workerNum)
        : workerSession?.sessionNum != null
          ? activeReviewersByParent.get(workerSession.sessionNum)
          : undefined;

    const helperSessions = new Set((row.waitFor ?? []).flatMap(waitedOnSessions));
    const helpers = [...helperSessions].flatMap((helper) =>
      helper && helper !== workerSession && !helper.archived ? [toBoardParticipantStatus(helper)] : [],
    );

    statuses[row.questId] = {
      ...(workerSession ? { worker: toBoardParticipantStatus(workerSession) } : {}),
      reviewer: reviewerSession ? toBoardParticipantStatus(reviewerSession) : null,
      ...(helpers.length > 0 ? { helpers } : {}),
    };
  }

  return statuses;
}
