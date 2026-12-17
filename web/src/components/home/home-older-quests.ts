import { useEffect, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { useStore } from "../../store.js";
import type { BoardRowData } from "../BoardTable.js";
import { normalizeThreadKey } from "../../utils/thread-projection.js";
import { DONE_THREAD_TITLE_COLOR, type PrimaryThreadChip } from "../WorkBoardThreadTabs.js";

/**
 * A leader's threads as Home lists them: the status row's members, then every other finished quest
 * of the leader (its completed board) as a quiet done row.
 *
 * The status row's quest threads come from the server's list of the leader's latest quest threads,
 * which holds at most 50 (`MAX_LEADER_OPEN_THREAD_TABS`): each quest opened or answered past that
 * pushed the one touched longest ago out of the list, and so out of Home, although threads no longer
 * close. Home lists every thread, so it takes the rest from the completed board, which the browser
 * holds whole. Their quest previews are loaded so cancelled quests stay out, as everywhere else.
 */
export function useHomeThreadsWithOlderQuests(
  leaderId: string,
  members: readonly PrimaryThreadChip[],
): readonly PrimaryThreadChip[] {
  const completed = useStore((state) => state.sessionCompletedBoards.get(leaderId));
  const older = useMemo(() => olderQuestRows(members, completed ?? []), [members, completed]);
  const olderKey = older.map((row) => normalizeThreadKey(row.questId)).join(",");
  useEffect(() => {
    if (olderKey) void useStore.getState().hydrateQuestTitles(olderKey.split(","));
  }, [olderKey]);
  // Only these quests' previews, so another quest's preview loading does not rebuild Home's list.
  const previews = useStore(
    useShallow((state) => older.map((row) => state.questTitlePreviews.get(normalizeThreadKey(row.questId)))),
  );
  return useMemo(() => {
    if (!older.length) return members;
    const rows = older.flatMap((row, index) => {
      const preview = previews[index];
      return preview?.cancelled ? [] : [olderQuestChip(row, preview?.title)];
    });
    return [...members, ...rows];
  }, [members, older, previews]);
}

/** The completed board's quests that are not among the members, each once. */
function olderQuestRows(members: readonly PrimaryThreadChip[], completed: readonly BoardRowData[]): BoardRowData[] {
  const listed = new Set(members.map((member) => normalizeThreadKey(member.questId ?? member.threadKey)));
  return completed.filter((row) => {
    const key = normalizeThreadKey(row.questId);
    if (listed.has(key)) return false;
    listed.add(key);
    return true;
  });
}

/** A finished quest's thread with nothing going on, dated when it finished. */
function olderQuestChip(row: BoardRowData, previewTitle: string | undefined): PrimaryThreadChip {
  const questId = normalizeThreadKey(row.questId);
  return {
    threadKey: questId,
    questId,
    title: previewTitle ?? row.title ?? questId,
    detail: "Done",
    stateLabel: "Done",
    needsInput: false,
    mutedNeedsInput: false,
    blueNudge: false,
    titleColor: DONE_THREAD_TITLE_COLOR,
    accentColor: DONE_THREAD_TITLE_COLOR,
    completed: true,
    running: false,
    canClose: false,
    updatedAt: row.completedAt ?? row.updatedAt,
  };
}
