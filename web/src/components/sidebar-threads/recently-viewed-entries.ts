import type { RecentView } from "../../../shared/recent-views.js";
import { isQuestThreadKey } from "../../../shared/thread-routing.js";
import type { AttentionThreadTitles } from "../../hooks/useAttentionThreadTitles.js";
import { sessionRowKey, threadRowKey } from "../../utils/attention-threads.js";
import type { RecentSessionNode } from "../../utils/recent-sessions.js";
import { ALL_THREADS_KEY, MAIN_THREAD_KEY } from "../../utils/thread-projection.js";
import type { ThreadListEntry } from "./assistant-thread-order.js";
import { groupOf, LEADER_LOG_TITLE, type ThreadRow } from "./SidebarThreadsMode.js";

/**
 * The Threads list as Recently viewed shows it (Jiayi, Dec 22: a thread just read jumped from the top of
 * the list to the middle of Other, and took minutes to find again): the places the user viewed, newest
 * first, whatever waits in them. A place the list has keeps its row there; one it doesn't (an old
 * finished quest, an ordinary session) gets a plain row. A quest handed from one leader to another is one
 * row, its keeper's, as in the list. Sessions this browser doesn't know are left out.
 */
export function recentlyViewedEntries(
  views: readonly RecentView[],
  entries: readonly ThreadListEntry<ThreadRow>[],
  nodeOf: (sessionId: string) => RecentSessionNode | undefined,
  titles: AttentionThreadTitles,
): ThreadListEntry<ThreadRow>[] {
  const byKey = new Map(entries.map((entry) => [entry.row.key, entry]));
  const byQuest = new Map(entries.flatMap((entry) => (entry.row.questId ? [[entry.row.questId, entry] as const] : [])));
  const shown = new Set<string>();
  return views.flatMap((view) => {
    const listed = byKey.get(viewRowKey(view)) ?? (view.threadKey ? byQuest.get(view.threadKey) : undefined);
    const node = listed ? undefined : nodeOf(view.sessionId);
    const entry = listed ?? (node && { row: viewedRow(view, node, titles) });
    if (!entry || shown.has(entry.row.key)) return [];
    shown.add(entry.row.key);
    return [{ ...entry, viewedAt: view.viewedAt }];
  });
}

function viewRowKey({ sessionId, threadKey }: RecentView): string {
  return threadKey === null ? sessionRowKey(sessionId) : threadRowKey(sessionId, threadKey);
}

function viewedRow(view: RecentView, node: RecentSessionNode, titles: AttentionThreadTitles): ThreadRow {
  const session = node.leader;
  const { threadKey } = view;
  const counts = { permission: 0, unread: 0, running: threadKey === null && session.status === "running" ? 1 : 0 };
  const base = {
    key: viewRowKey(view),
    leader: node,
    questId: null,
    counts,
    group: groupOf(counts),
    at: view.viewedAt,
    activityAt: 0,
  };
  const sessionLabel = session.sessionNum != null ? `Session #${session.sessionNum}` : "Session";
  if (threadKey === null) {
    return {
      ...base,
      threadKey: MAIN_THREAD_KEY,
      title: session.name || sessionLabel,
      label: sessionLabel,
      session: true,
    };
  }
  if (threadKey === MAIN_THREAD_KEY) {
    return { ...base, threadKey: ALL_THREADS_KEY, title: LEADER_LOG_TITLE, label: "Main's messages" };
  }
  const quest = isQuestThreadKey(threadKey);
  return {
    ...base,
    threadKey,
    questId: quest ? threadKey : null,
    title: titles.titleFor(view.sessionId, threadKey) || (quest ? threadKey : "Thread"),
    ...(quest ? {} : { label: "Thread" }),
  };
}
