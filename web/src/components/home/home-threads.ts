import { useEffect, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { useStore } from "../../store.js";
import type { BoardRowData } from "../BoardTable.js";
import { threadRowKey } from "../../utils/attention-threads.js";
import { useMovedThreads, type MovedThread } from "../../utils/leader-threads.js";
import { normalizeThreadKey } from "../../utils/thread-projection.js";
import type { LeaderThreadsInput, ThreadRow } from "../sidebar-threads/SidebarThreadsMode.js";

/**
 * The rows a leader's Home lists beyond the Threads list's (`input`, the leader's quest threads and
 * other threads): every other finished quest of the leader, then the threads whose conversation went
 * to a quest or thread Home doesn't list. Quiet rows, after the others.
 *
 * The quest threads come from the server's list of the leader's latest quest threads, which holds at
 * most 50 (`MAX_LEADER_OPEN_THREAD_TABS`): each quest opened or answered past that pushes the one
 * touched longest ago out of the list, although threads no longer close. Home lists every thread, so
 * it takes the rest from the completed board, which the browser holds whole. Their quest previews are
 * loaded so cancelled quests stay out, as everywhere else.
 */
export function useHomeExtraRows(input: LeaderThreadsInput | undefined): readonly ThreadRow[] {
  const leaderId = input?.node.leader.id ?? "";
  const completed = useStore((state) => state.sessionCompletedBoards.get(leaderId));
  const older = useMemo(() => (input ? olderQuests(input, completed ?? []) : []), [input, completed]);
  const olderKey = older.map((row) => normalizeThreadKey(row.questId)).join(",");
  useEffect(() => {
    if (olderKey) void useStore.getState().hydrateQuestTitles(olderKey.split(","));
  }, [olderKey]);
  // Only these quests' previews, so another quest's preview loading does not rebuild Home's list.
  const previews = useStore(
    useShallow((state) => older.map((row) => state.questTitlePreviews.get(normalizeThreadKey(row.questId)))),
  );
  const moved = useMovedThreads(leaderId);
  return useMemo(() => {
    if (!input) return EMPTY_ROWS;
    const olderRows = older.flatMap((row, index) => {
      const preview = previews[index];
      return preview?.cancelled ? [] : [olderQuestRow(input, row, preview?.title)];
    });
    // Quiet rows, by when the user last dealt with them, then by when they finished or last moved.
    return [...olderRows, ...unlistedMovedRows(input, olderRows, moved)].sort(
      (a, b) => b.at - a.at || b.activityAt - a.activityAt,
    );
  }, [input, older, previews, moved]);
}

/** The completed board's quests that are not among the leader's quest threads, each once. */
function olderQuests({ tabs }: LeaderThreadsInput, completed: readonly BoardRowData[]): BoardRowData[] {
  const listed = new Set(tabs.map((tab) => normalizeThreadKey(tab.questId ?? tab.threadKey)));
  return completed.filter((row) => {
    const key = normalizeThreadKey(row.questId);
    if (listed.has(key)) return false;
    listed.add(key);
    return true;
  });
}

/** A finished quest's thread with nothing going on, dated when it finished. */
function olderQuestRow(input: LeaderThreadsInput, row: BoardRowData, previewTitle: string | undefined): ThreadRow {
  const questId = normalizeThreadKey(row.questId);
  return {
    ...quietRow(input, questId),
    questId,
    title: previewTitle ?? row.title ?? questId,
    at: input.userInteractionAt?.[questId] ?? 0,
    activityAt: row.completedAt ?? row.updatedAt,
  };
}

/**
 * Each thread that became another conversation Home doesn't list, under its own name. A thread handed
 * off to a quest is shown as that quest, so a quest Home leaves out (cancelled, or another leader's)
 * took the conversation the user started with it. Opening the row still goes to the conversation it
 * became. A thread joined onto another moved thread is shown through that one.
 */
function unlistedMovedRows(
  input: LeaderThreadsInput,
  olderRows: readonly ThreadRow[],
  moved: readonly MovedThread[],
): ThreadRow[] {
  const listed = new Set(
    [
      ...input.tabs.flatMap((tab) => [tab.threadKey, tab.questId ?? ""]),
      ...input.threads.map((thread) => thread.key),
      ...olderRows.map((row) => row.threadKey),
    ].map(normalizeThreadKey),
  );
  const movedKeys = new Set(moved.map(({ thread }) => normalizeThreadKey(thread.key)));
  return moved
    .filter(({ thread, destination }) => {
      const key = normalizeThreadKey(destination);
      return !listed.has(normalizeThreadKey(thread.key)) && !listed.has(key) && !movedKeys.has(key);
    })
    .map(({ thread }) => {
      const threadKey = normalizeThreadKey(thread.key);
      return {
        ...quietRow(input, threadKey),
        title: thread.name,
        label: "Thread",
        at: Math.max(input.userInteractionAt?.[threadKey] ?? 0, thread.startedBy ? 0 : thread.createdAt),
        activityAt: thread.interactionAt ?? thread.activityAt,
      };
    });
}

/** A row of the leader's with nothing waiting or going on. */
function quietRow(input: LeaderThreadsInput, threadKey: string): Omit<ThreadRow, "title" | "at" | "activityAt"> {
  return {
    key: threadRowKey(input.node.leader.id, threadKey),
    leader: input.node,
    threadKey,
    questId: null,
    counts: { permission: 0, unread: 0, running: 0 },
    group: "idle",
  };
}

const EMPTY_ROWS: readonly ThreadRow[] = [];
