import { useEffect, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { useStore } from "../../store.js";
import type { BoardRowData } from "../BoardTable.js";
import type { SessionNotification } from "../../types.js";
import { useMovedThreads, type MovedThread } from "../../utils/leader-topics.js";
import { normalizeThreadKey } from "../../utils/thread-projection.js";
import { plainThreadChip } from "../ThreadTabGroups.js";
import { DONE_THREAD_TITLE_COLOR, type PrimaryThreadChip } from "../WorkBoardThreadTabs.js";

/**
 * A leader's threads as Home lists them: the status row's members, then every other finished quest
 * of the leader (`useHomeThreadsWithOlderQuests`), then the threads whose conversation went to a
 * quest or thread Home doesn't list (`withUnlistedMovedThreads`).
 */
export function useHomeThreads(leaderId: string, members: readonly PrimaryThreadChip[]): readonly PrimaryThreadChip[] {
  const listed = useHomeThreadsWithOlderQuests(leaderId, members);
  const moved = useMovedThreads(leaderId);
  const notifications = useStore((state) => state.sessionNotifications.get(leaderId));
  return useMemo(() => withUnlistedMovedThreads(listed, moved, notifications), [listed, moved, notifications]);
}

/**
 * The status row's members, then every other finished quest of the leader (its completed board) as
 * a quiet done row.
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

/**
 * The rows, then each thread that became another conversation Home doesn't list, under its own name.
 * A thread handed off to a quest is shown as that quest, so a quest Home leaves out (cancelled, or
 * another leader's) took the conversation the user started with it. Opening the row still goes to
 * the conversation it became. A thread joined onto another moved thread is shown through that one.
 */
export function withUnlistedMovedThreads(
  rows: readonly PrimaryThreadChip[],
  moved: readonly MovedThread[],
  notifications: readonly SessionNotification[] | undefined,
): readonly PrimaryThreadChip[] {
  const listed = new Set(rows.flatMap((row) => [row.threadKey, row.questId ?? ""]).map(normalizeThreadKey));
  const movedKeys = new Set(moved.map(({ thread }) => normalizeThreadKey(thread.key)));
  const unlisted = moved.filter(({ thread, destination }) => {
    const key = normalizeThreadKey(destination);
    return !listed.has(normalizeThreadKey(thread.key)) && !listed.has(key) && !movedKeys.has(key);
  });
  return unlisted.length ? [...rows, ...unlisted.map(({ thread }) => plainThreadChip(thread, notifications))] : rows;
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
