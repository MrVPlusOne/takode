import type { BoardRow } from "../session-types.js";
import { commitBoard } from "./board-watchdog-controller.js";

type BoardSession = Parameters<typeof commitBoard>[0];

/**
 * Board rows keep a copy of their quest's title, which the leader's tabs, the Threads list, the board
 * and notes about the quest show. This brings the copies in line with `quests`, on every leader's
 * board: after a rename, and at startup for quests renamed before.
 */
export function syncBoardQuestTitles(
  sessions: Iterable<BoardSession>,
  quests: readonly { questId: string; title: string }[],
  deps: Parameters<typeof commitBoard>[1],
): void {
  const titles = new Map(quests.map((quest) => [quest.questId, quest.title]));
  for (const session of sessions) {
    const renamed = [session.board, session.completedBoard].flatMap((rows) => renameRows(rows, titles));
    if (renamed.length > 0) commitBoard(session, deps, renamed);
  }
}

/** The quests whose rows got another title. */
function renameRows(rows: Map<string, BoardRow>, titles: ReadonlyMap<string, string>): string[] {
  const renamed: string[] = [];
  for (const [questId, row] of rows) {
    const title = titles.get(row.questId);
    if (!title || title === row.title) continue;
    rows.set(questId, { ...row, title });
    renamed.push(questId);
  }
  return renamed;
}
