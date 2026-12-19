import { Fragment, useEffect, useMemo, useState, type MouseEvent, type ReactNode } from "react";
import { UpdateMarker, type ThreadNews } from "../ThreadUpdate.js";
import { useShallow } from "zustand/react/shallow";
import type { ThreadSummary } from "../../../shared/library-topics.js";
import type { LeaderThreadTabsProjectionTab } from "../../../shared/leader-thread-tabs-projection.js";
import { isTopicViewKey } from "../../../shared/topic-thread-key.js";
import { useNextAttention } from "../../hooks/useNextAttention.js";
import { useDesktopShellLayout } from "../../hooks/useDesktopShellLayout.js";
import { ATTENTION_LANE_TITLE, type AttentionLane } from "../../../shared/attention-order.js";
import type { AssistantPlace } from "../../utils/assistant-attention.js";
import { useStore } from "../../store.js";
import { homeComposerDraftKey } from "../../draft-sync-bridge.js";
import { useLeadersThreads } from "../../utils/leader-topics.js";
import { useCancelledQuestIds } from "../../utils/cancelled-quests.js";
import { timeAgo } from "../../utils/quest-helpers.js";
import { useLeadersHomeLines } from "../home/HomeExtras.js";
import {
  currentLeaderThreadStatus,
  isWaitingThreadStatus,
  resolveLeaderThreadTabsProjection,
} from "../../utils/leader-thread-tabs-resolver.js";
import { threadStatusKey, type LeaderThreadStatus } from "../../../shared/thread-status-marker.js";
import type { NextAttentionItem } from "../../utils/next-attention.js";
import type { RecentSessionNode } from "../../utils/recent-sessions.js";
import { sessionInteractionAt } from "../../utils/recent-sessions.js";
import { navigateToSessionThread, threadRouteFromHash } from "../../utils/routing.js";
import { handleOpenInSideClick, openInSideOnScreen } from "../../utils/side-column.js";
import { ALL_THREADS_KEY, MAIN_THREAD_KEY, normalizeThreadKey } from "../../utils/thread-projection.js";
import type { TreeViewGroupData } from "../../utils/tree-grouping.js";
import { useLongPress } from "../../hooks/useLongPress.js";
import { threadListRowMenuItems } from "../../utils/attention-item-menu.js";
import type { CommonSessionItemProps } from "../ArchivedSessionSection.js";
import { ContextMenu, TOUCH_MENU_ITEM_CLASS, type ContextMenuItem } from "../ContextMenu.js";
import { SessionArchiveConfirmation } from "../SessionArchiveConfirmation.js";
import { LeaderProfilePortraitImage } from "../LeaderProfilePortraitButton.js";
import { NewThreadIcon } from "../library/library-icons.js";
import { listedSpaces, useAnchoredPopover } from "../RecentSessionList.js";
import { StatusCountDots } from "../SessionItem.js";
import { StackedPanes } from "../StackedPanes.js";
import type { ThreadGroupId } from "../ThreadTabGroups.js";
import { ThreadHoverCard, useThreadHoverCard } from "./ThreadHoverCard.js";
import { isThreadKeptOnTop, orderThreads } from "../../utils/thread-list-order.js";
import {
  assistantThreadEntries,
  threadOfAttention,
  threadRowKey,
  useHeldThreadEntries,
  useOpenRowHeld,
  type ThreadListEntry,
} from "./assistant-thread-order.js";

/**
 * The sessions panel's Threads view: every leader's threads (quest threads and its other threads, as
 * its status row holds them) in one list, the one the user last dealt with first, like a chat app
 * (Jiayi, Nov 1: finding the thread just used matters most here; the bell and each leader's Home
 * are for going over what needs attention). Threads with a question for the user stay on top. With
 * the Assistant Order setting on, every thread that waits on the user comes first instead, in the
 * attention list's lanes and order, each lane named and each row with the Scribe's next step (Jiayi
 * picked this of three real builds, Dec 19: labels and step, step only, order only). Then
 * the leaders themselves and every other session, as groups that fold and share the panel's height
 * (VS Code's side bar).
 */

/** What waits in a thread or a leader, as the panel's amber/blue/green counts. */
export interface ThreadCounts {
  permission: number;
  unread: number;
  running: number;
  /** When the newest question and unread result came, for the cue a new one plays. */
  permissionAt?: number;
  unreadAt?: number;
}

/** One of a leader's threads, as a row of the list. */
export interface ThreadRow {
  key: string;
  leader: RecentSessionNode;
  threadKey: string;
  questId: string | null;
  title: string;
  /**
   * What the second line says when there is no news line yet: a short label for a thread or the
   * leader log; none for a quest, whose status dot already says what it is.
   */
  label?: string;
  counts: ThreadCounts;
  /** Its status: the dot's color, and questions (`needs-input`) stay on top. */
  group: ThreadGroupId;
  /**
   * When the user last dealt with it (the projection's `userInteractionAt`; a thread the user
   * started, from its start): the list's order. 0 when they never did.
   */
  at: number;
  /** Its own latest activity, for its "Updated" label and between rows the user never dealt with. */
  activityAt: number;
  /** The newest question waiting for the user there, for its hover card. */
  question?: string;
  /** A quest thread's tab in its leader's status row: its phase and worker, for its hover card. */
  tab?: LeaderThreadTabsProjectionTab;
}

/** The Idle rows shown before "N older". */
const IDLE_SHOWN = 30;

/** A leader's threads and attention, as `threadRows` reads them. */
export interface LeaderThreadsInput {
  node: RecentSessionNode;
  tabs: readonly LeaderThreadTabsProjectionTab[];
  runningQuestIds: readonly string[];
  threads: readonly ThreadSummary[];
  /** The thread the leader is writing in now, if any: it counts as running there. */
  writingThreadKey?: string | null;
  /** The leader's statuses for its quest threads (the tab projection's): a Waiting one counts as running. */
  threadStatuses?: Readonly<Record<string, LeaderThreadStatus>>;
  /** Statuses sent live since the lists loaded (null: cleared), which take their place. */
  liveThreadStatuses?: ReadonlyMap<string, LeaderThreadStatus | null>;
  /** When the user last dealt with each of its threads, by thread key (the tab projection's). */
  userInteractionAt?: Readonly<Record<string, number>>;
}

/**
 * Every leader's threads as rows in the order each leader's Home uses (`orderThreads`): questions,
 * then unread results, each newest first, then the one the user last dealt with first. Running work
 * shows only in its dot and counts. A thread's counts come from the attention
 * list (questions amber, unread results blue), and work going on (a running quest, a thread the
 * leader marked Waiting, or the thread it is answering in) is green; a question a leader's worker asks about one of its quests counts in that quest. Main's
 * questions and results are read in the leader log, which is a row while they wait, as in the
 * status row.
 */
export function threadRows(
  leaders: readonly LeaderThreadsInput[],
  queue: readonly NextAttentionItem[],
  /** The assistant order: the leader log is a row while anything of the list waits in Main, as in that list. */
  assistant = false,
): ThreadRow[] {
  const rows = leaders.flatMap((input) => leaderThreadRows(input, queue, assistant));
  return orderThreads(withoutRepeatedQuests(rows, leaders), (row) => ({
    group: row.group,
    at: row.at,
    noticeAt: (row.group === "needs-input" ? row.counts.permissionAt : row.counts.unreadAt) ?? 0,
    activityAt: row.activityAt,
  }));
}

/** One leader's threads as rows, each in one status group, as its status row has them. */
function leaderThreadRows(
  {
    node,
    tabs,
    runningQuestIds,
    threads,
    writingThreadKey,
    userInteractionAt = {},
    threadStatuses,
    liveThreadStatuses,
  }: LeaderThreadsInput,
  queue: readonly NextAttentionItem[],
  assistant = false,
): ThreadRow[] {
  const rows: ThreadRow[] = [];
  const leaderId = node.leader.id;
  const attention = attentionByThread(leaderId, queue, new Set(tabs.map((tab) => normalizeThreadKey(tab.threadKey))));
  const writing = writingThreadKey ? normalizeThreadKey(writingThreadKey) : null;
  const counts = (threadKey: string, running = false): ThreadCounts => ({
    permission: attention.get(threadKey)?.permission ?? 0,
    unread: attention.get(threadKey)?.unread ?? 0,
    running: running || threadKey === writing ? 1 : 0,
    permissionAt: attention.get(threadKey)?.permissionAt ?? 0,
    unreadAt: attention.get(threadKey)?.unreadAt ?? 0,
  });
  const row = (input: Omit<ThreadRow, "key" | "leader" | "group">): ThreadRow => {
    const question = attention.get(input.threadKey === ALL_THREADS_KEY ? MAIN_THREAD_KEY : input.threadKey)?.question;
    return {
      ...input,
      key: threadRowKey(leaderId, input.threadKey),
      leader: node,
      group: groupOf(input.counts),
      ...(question ? { question } : {}),
    };
  };
  for (const tab of tabs) {
    const threadKey = normalizeThreadKey(tab.threadKey);
    const running =
      (!!tab.questId && runningQuestIds.includes(normalizeThreadKey(tab.questId))) ||
      isWaitingThreadStatus(
        currentLeaderThreadStatus(liveThreadStatuses, threadStatuses?.[threadStatusKey(threadKey)], threadKey),
      );
    rows.push(
      row({
        threadKey,
        questId: tab.questId,
        title: tab.title ?? tab.questId ?? threadKey,
        counts: counts(threadKey, running),
        at: userInteractionAt[threadKey] ?? 0,
        activityAt: tab.groupChangedAt || tab.updatedAt,
        tab,
      }),
    );
  }
  for (const thread of threads) {
    if (thread.empty) continue;
    const threadKey = normalizeThreadKey(thread.key);
    rows.push(
      row({
        threadKey,
        questId: null,
        title: thread.name,
        label: "Thread",
        counts: counts(
          threadKey,
          isWaitingThreadStatus(currentLeaderThreadStatus(liveThreadStatuses, thread.status, threadKey)),
        ),
        // Starting a thread is dealing with it: it is on top from the start.
        at: Math.max(userInteractionAt[threadKey] ?? 0, thread.startedBy ? 0 : thread.createdAt),
        activityAt: thread.interactionAt ?? thread.activityAt,
      }),
    );
  }
  const main = counts(MAIN_THREAD_KEY);
  if (main.permission || main.unread || (assistant && attention.get(MAIN_THREAD_KEY)?.waiting)) {
    rows.push(
      row({
        threadKey: ALL_THREADS_KEY,
        questId: null,
        title: "Leader log",
        label: "Main's messages",
        counts: main,
        at: userInteractionAt[MAIN_THREAD_KEY] ?? 0,
        activityAt: sessionInteractionAt(node.leader),
      }),
    );
  }
  return rows;
}

/**
 * A quest in the tabs of two leaders (handed from one to the other) is one row: the leader whose
 * board holds it, else the first listed.
 */
function withoutRepeatedQuests(rows: ThreadRow[], leaders: readonly LeaderThreadsInput[]): ThreadRow[] {
  const owner = new Map<string, string>();
  for (const { node, tabs } of leaders) {
    for (const tab of tabs) {
      if (tab.questId && tab.ownership === "own") owner.set(normalizeThreadKey(tab.questId), node.leader.id);
    }
  }
  const seen = new Set<string>();
  return rows.filter((row) => {
    if (!row.questId) return true;
    const questId = normalizeThreadKey(row.questId);
    const keeper = owner.get(questId);
    if (keeper ? keeper !== row.leader.leader.id : seen.has(questId)) return false;
    seen.add(questId);
    return true;
  });
}

/**
 * A leader's counts as a whole, in threads as its status row counts its groups (`groupThreads`;
 * Jiayi, Nov 3: the row said 9 unread while the status row's Unread said 3): threads with a
 * question (Needs you), else with something unread (Unread), and every thread with work going on
 * (In progress, which a thread needing the user is in as well; not the leader log).
 */
export function leaderCounts(input: LeaderThreadsInput, queue: readonly NextAttentionItem[]): ThreadCounts {
  const rows = leaderThreadRows(input, queue);
  const count = (test: (row: ThreadRow) => boolean) => rows.filter(test).length;
  return {
    permission: count((row) => row.counts.permission > 0),
    unread: count((row) => row.counts.permission === 0 && row.counts.unread > 0),
    running: count((row) => row.counts.running > 0 && row.threadKey !== ALL_THREADS_KEY),
  };
}

function groupOf(counts: ThreadCounts): ThreadGroupId {
  if (counts.permission > 0) return "needs-input";
  if (counts.unread > 0) return "new-results";
  return counts.running > 0 ? "in-progress" : "idle";
}

/**
 * Questions and unread results of one leader, by thread. A question asked by another session (its
 * worker) about one of the leader's quests counts in that quest; everything else is the leader's own.
 */
function attentionByThread(
  leaderId: string,
  queue: readonly NextAttentionItem[],
  ownThreads: ReadonlySet<string>,
): Map<string, ThreadAttention> {
  const byThread = new Map<string, ThreadAttention>();
  for (const item of queue) {
    const threadKey = threadOfAttention(item, leaderId, ownThreads);
    if (!threadKey) continue;
    const entry = byThread.get(threadKey) ?? { permission: 0, unread: 0, permissionAt: 0, unreadAt: 0, waiting: false };
    byThread.set(threadKey, entry);
    entry.waiting = true;
    if (item.kind === "needs-input") {
      const { notification } = item.entry;
      if (item.timestamp >= entry.permissionAt)
        entry.question = notification.questions?.[0]?.prompt ?? notification.summary;
      entry.permission++;
      entry.permissionAt = Math.max(entry.permissionAt, item.timestamp);
    } else if (item.kind === "unread") {
      // A Notify Me result is not unread: the status row doesn't count it under Unread (it has its own
      // mark), so neither do these counts (Jiayi, Nov 3: two tracked results showed as 2 blue).
      entry.unread++;
      entry.unreadAt = Math.max(entry.unreadAt, item.timestamp);
    }
  }
  return byThread;
}

interface ThreadAttention {
  permission: number;
  unread: number;
  permissionAt: number;
  unreadAt: number;
  /** The newest question's prompt. */
  question?: string;
  /** Anything of the list waits there (a Your move or a tracked result too). */
  waiting: boolean;
}

export interface ThreadsModeData {
  /** The leaders, in the panel's Recent order, with their threads. */
  leaders: LeaderThreadsInput[];
  /** Every other card. */
  others: RecentSessionNode[];
}

/**
 * The leaders among the panel's cards with their threads: quest threads from each leader's tab
 * projection (synced for every leader), other threads loaded per leader and again when the user and
 * the leader deal with each other. Nothing loads while `active` is false (another view is shown).
 */
export function useThreadsModeData(nodes: readonly RecentSessionNode[], active: boolean): ThreadsModeData {
  const leaderNodes = useMemo(() => nodes.filter((node) => node.leader.isOrchestrator), [nodes]);
  const interactions = leaderNodes.map((node) => sessionInteractionAt(node.leader)).join(",");
  const threads = useLeadersThreads(
    leaderNodes.map((node) => node.leader.id),
    active,
    interactions,
  );
  const writing = useStore(
    useShallow((state) =>
      leaderNodes.map((node) =>
        state.sessionStatus.get(node.leader.id) === "running"
          ? (state.activeTurnRoutes.get(node.leader.id)?.threadKey ?? null)
          : null,
      ),
    ),
  );
  const liveStatuses = useStore(
    useShallow((state) => leaderNodes.map((node) => state.threadStatuses?.get(node.leader.id))),
  );
  const projections = useStore((state) => state.syncedProjectionValues);
  const projectionKeys = useStore((state) => state.syncedProjectionKeys);
  const values = useMemo(
    () =>
      leaderNodes.map(
        (node) =>
          resolveLeaderThreadTabsProjection(
            { syncedProjectionValues: projections, syncedProjectionKeys: projectionKeys },
            node.leader.id,
          ).value,
      ),
    [leaderNodes, projections, projectionKeys],
  );
  // Cancelled quests are left out, as in each leader's status row and Home.
  const tabQuestIds = values.flatMap((value) => (value?.tabs ?? []).map((tab) => tab.questId));
  const cancelled = useCancelledQuestIds(tabQuestIds);
  // Their title previews (cancelled marks, a reopened quest's round title) load here for every
  // leader; a leader's own view loads only its own.
  const unloaded = useStore(
    useShallow((state) =>
      tabQuestIds.flatMap((questId) => {
        const key = questId ? normalizeThreadKey(questId) : null;
        return key && !state.questTitlePreviews.has(key) ? [key] : [];
      }),
    ),
  ).join(",");
  useEffect(() => {
    if (active && unloaded) void useStore.getState().hydrateQuestTitles(unloaded.split(","));
  }, [active, unloaded]);
  return useMemo(() => {
    const leaders = leaderNodes.map((node, index) => {
      const value = values[index];
      return {
        node,
        tabs: (value?.tabs ?? []).filter((tab) => !(tab.questId && cancelled.has(normalizeThreadKey(tab.questId)))),
        runningQuestIds: (value?.runningQuestIds ?? []).map(normalizeThreadKey),
        threads: threads[node.leader.id] ?? [],
        writingThreadKey: writing[index] ?? null,
        ...(value?.threadStatuses ? { threadStatuses: value.threadStatuses } : {}),
        ...(liveStatuses[index] ? { liveThreadStatuses: liveStatuses[index] } : {}),
        ...(value?.userInteractionAt ? { userInteractionAt: value.userInteractionAt } : {}),
      };
    });
    const listed = new Set(leaderNodes.map((node) => node.leader.id));
    return { leaders, others: nodes.filter((node) => !listed.has(node.leader.id)) };
  }, [nodes, leaderNodes, threads, values, cancelled, writing, liveStatuses]);
}

/** The thread on screen, as the route says. */
function useRouteThread(): string {
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const onChange = () => setHash(window.location.hash);
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return normalizeThreadKey(threadRouteFromHash(hash).threadKey ?? MAIN_THREAD_KEY);
}

export function SidebarThreadsMode({
  data: { leaders, others },
  currentSessionId,
  onOpened,
  otherSessions,
  sessionRowProps,
}: {
  data: ThreadsModeData;
  currentSessionId: string | null;
  /** Called after a row opened something (closes the panel on phones, as opening a session does). */
  onOpened: () => void;
  /** Today's cards for the sessions that are not leaders (and the archive). */
  otherSessions: (nodes: RecentSessionNode[]) => ReactNode;
  /**
   * The session cards' menu, rename and archive confirmation, for the leader rows: right-click or
   * long-press on a leader opens the same session menu as its card in the other views.
   */
  sessionRowProps?: CommonSessionItemProps;
}) {
  const { queue, byType, mode, assistant, open: openAttentionItem } = useNextAttention();
  const assistantOrder = mode === "assistant";
  const questKeys = useMemo(
    () =>
      leaders.flatMap(({ node, tabs }) =>
        tabs.flatMap((tab) =>
          tab.questId ? [{ leaderId: node.leader.id, questId: normalizeThreadKey(tab.questId) }] : [],
        ),
      ),
    [leaders],
  );
  const linesFor = useMemo(
    () =>
      leaders.map(({ node }) => ({
        leaderId: node.leader.id,
        questIds: questKeys.filter((quest) => quest.leaderId === node.leader.id).map((quest) => quest.questId),
      })),
    [leaders, questKeys],
  );
  const lineOf = useLeadersHomeLines(linesFor);
  const rows = useMemo(() => threadRows(leaders, byType, assistantOrder), [leaders, byType, assistantOrder]);
  const entries = useMemo(
    () =>
      assistantOrder
        ? assistantThreadEntries(rows, assistant, attentionRowOf(leaders, rows))
        : rows.map((row): ThreadListEntry<ThreadRow> => ({ row })),
    [assistantOrder, rows, assistant, leaders],
  );
  // A thread row's menu (right-click, or long-press on touch).
  const [menu, setMenu] = useState<{ row: ThreadRow; place?: AssistantPlace; x: number; y: number } | null>(null);
  // In the assistant order a Scribe's label can move a row at any time, so rows hold still while the
  // list is in use: the mouse over it or its menu open, or on a phone while the panel is open.
  const [pointerInside, setPointerInside] = useState(false);
  const desktop = useDesktopShellLayout();
  const panelOpen = useStore((state) => state.sidebarOpen);
  const routeThread = useRouteThread();
  const used = useHeldThreadEntries(entries, assistantOrder && (pointerInside || !!menu || (!desktop && panelOpen)));
  // The open thread's row stays put until the user leaves it.
  const held = useOpenRowHeld(
    used,
    assistantOrder && currentSessionId && routeThread ? threadRowKey(currentSessionId, routeThread) : null,
  );
  const [allIdle, setAllIdle] = useState(false);
  const idle = held.filter((entry) => !entry.lane && entry.row.group === "idle");
  const shown = allIdle
    ? held
    : held.filter((entry) => entry.lane || entry.row.group !== "idle" || idle.indexOf(entry) < IDLE_SHOWN);
  const open = (leaderId: string, threadKey: string, event: MouseEvent, item?: NextAttentionItem) => {
    // A row something waits in opens at it (the question, the first unread result), as the attention
    // list does. Main named outright: a bare leader address restores the thread viewed last, not Home.
    const plain = () =>
      item
        ? openAttentionItem(item)
        : navigateToSessionThread(leaderId, threadKey, false, leaderId, { preserveMainThreadRoute: true });
    handleOpenInSideClick(event, () => openInSideOnScreen({ kind: "conversation", threadKey, leaderId }), plain) ||
      plain();
    onOpened();
  };
  const hoverCard = useThreadHoverCard();
  // Found among the rows again on every render, so an open card follows the row's news.
  const hoveredEntry =
    hoverCard.hovered && !menu ? shown.find((entry) => entry.row.key === hoverCard.hovered!.key) : undefined;
  const hoveredRow = hoveredEntry?.row;
  return (
    <>
      {hoveredRow && (
        <ThreadHoverCard
          row={hoveredRow}
          line={lineOf(hoveredRow.leader.leader.id, hoveredRow.threadKey)}
          step={hoveredEntry?.place?.label?.step}
          anchorRect={hoverCard.hovered!.rect}
          onMouseEnter={hoverCard.keep}
          onMouseLeave={hoverCard.close}
        />
      )}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={threadListRowMenuItems({
            ...(menu.place ? { place: menu.place } : {}),
            leaderId: menu.row.leader.leader.id,
            threadKey: menu.row.threadKey,
            ...(menu.row.questId ? { questId: menu.row.questId } : {}),
            unread: menu.row.counts.unread > 0,
            open: () => {
              navigateToSessionThread(menu.row.leader.leader.id, menu.row.threadKey);
              onOpened();
            },
          })}
          onClose={() => setMenu(null)}
        />
      )}
      <StackedPanes
        stackId="sidebar-threads"
        panes={[
          {
            id: "threads",
            title: "Threads",
            defaultWeight: 3,
            children: (
              <div
                className="space-y-0.5"
                data-testid="threads-mode-threads"
                data-ui-list="sidebar-threads"
                onPointerEnter={(event) => event.pointerType === "mouse" && setPointerInside(true)}
                onPointerLeave={(event) => event.pointerType === "mouse" && setPointerInside(false)}
              >
                {shown.map((entry, index) => {
                  const { row, lane } = entry;
                  const next = shown[index + 1];
                  const previous = shown[index - 1];
                  return (
                    <Fragment key={row.key}>
                      {lane && lane !== previous?.lane && <LaneLabel lane={lane} />}
                      <ThreadRowButton
                        // A line under the threads kept on top, where the order by recency starts.
                        lastPinned={
                          !!next &&
                          (assistantOrder
                            ? !!lane && !next.lane
                            : isThreadKeptOnTop(row.group) && !isThreadKeptOnTop(next.row.group))
                        }
                        row={row}
                        {...(lane ? { lane } : {})}
                        line={lineOf(row.leader.leader.id, row.threadKey)}
                        step={entry.place?.label?.step}
                        current={row.leader.leader.id === currentSessionId && routeThread === row.threadKey}
                        onOpen={(event) => {
                          hoverCard.close();
                          open(row.leader.leader.id, row.threadKey, event, entry.item);
                        }}
                        onOpenMenu={(x, y) => setMenu({ row, ...(entry.place ? { place: entry.place } : {}), x, y })}
                        onHoverStart={(rect) => hoverCard.start(row.key, rect)}
                        onHoverEnd={hoverCard.end}
                      />
                    </Fragment>
                  );
                })}
                {shown.length < held.length && (
                  <button
                    type="button"
                    onClick={() => setAllIdle(true)}
                    className="w-full rounded-lg px-2 py-1.5 text-left text-[11px] text-cc-muted hover:bg-cc-hover"
                    data-testid="threads-mode-more"
                  >
                    {held.length - shown.length} older idle
                  </button>
                )}
              </div>
            ),
          },
          {
            id: "leaders",
            title: "Leaders",
            defaultWeight: 1,
            children: (
              <div className="space-y-0.5" data-testid="threads-mode-leaders">
                {leaders.map((input) => (
                  <LeaderRow
                    key={input.node.leader.id}
                    node={input.node}
                    current={input.node.leader.id === currentSessionId && routeThread === MAIN_THREAD_KEY}
                    counts={leaderCounts(input, byType)}
                    onOpen={(event) => open(input.node.leader.id, MAIN_THREAD_KEY, event)}
                    sessionRowProps={sessionRowProps}
                  />
                ))}
              </div>
            ),
          },
          {
            id: "sessions",
            title: "Other sessions",
            defaultWeight: 2,
            children: otherSessions(others),
          },
        ]}
      />
    </>
  );
}

/**
 * Which row an attention item counts in: the first leader's row for its thread (a quest in two
 * leaders' tabs is one row, under one of them).
 */
function attentionRowOf(
  leaders: readonly LeaderThreadsInput[],
  rows: readonly ThreadRow[],
): (item: NextAttentionItem) => string | null {
  const rowKeys = new Set(rows.map((row) => row.key));
  const owners = leaders.map(({ node, tabs }) => ({
    leaderId: node.leader.id,
    ownThreads: new Set(tabs.map((tab) => normalizeThreadKey(tab.threadKey))),
  }));
  return (item) => {
    for (const { leaderId, ownThreads } of owners) {
      const threadKey = threadOfAttention(item, leaderId, ownThreads);
      const key = threadKey && threadRowKey(leaderId, threadKey);
      if (key && rowKeys.has(key)) return key;
    }
    return null;
  };
}

/** Not now on a thread's first place in the attention list: it goes behind the rest of its lane. */
/** A lane's name over its first thread, small and quiet, with a hairline to the row's end. */
function LaneLabel({ lane }: { lane: AttentionLane }) {
  return (
    <div
      className="flex items-center gap-2 px-2 pt-1.5 text-[10px] font-medium text-cc-muted/80"
      data-testid="threads-mode-lane"
      data-lane={lane}
    >
      <span className="shrink-0">{ATTENTION_LANE_TITLE[lane]}</span>
      <span className="h-px flex-1 bg-cc-border/50" aria-hidden="true" />
    </div>
  );
}

/**
 * One thread: its leader's portrait, ringed in the thread's status colour as Sessions mode rings a
 * leader's (Jiayi, Nov 3: it took the status dot's place), its name and counts; then its update,
 * the most informative recent news (Jiayi, Oct 31), from the row's left edge so the words get the
 * row's width (Jiayi, Nov 3). A quest's number is left out so its title gets the room (Jiayi,
 * Nov 1); its hover card shows it with the whole title and update, and the row's menu and the
 * thread itself open the quest.
 */
function ThreadRowButton({
  row,
  lane,
  lastPinned,
  line,
  step,
  current,
  onOpen,
  onOpenMenu,
  onHoverStart,
  onHoverEnd,
}: {
  row: ThreadRow;
  /** In the assistant order, the lane of a thread that waits on the user. */
  lane?: AttentionLane;
  lastPinned?: boolean;
  /** The thread's news line, as on its leader's Home, when there is one. */
  line?: ThreadNews;
  /** In the assistant order, the Scribe's next step for the user: the second line, in the news line's place. */
  step?: string;
  current: boolean;
  onOpen: (event: MouseEvent) => void;
  onOpenMenu: (x: number, y: number) => void;
  /** The mouse entered the row (not a touch): its hover card opens beside it. */
  onHoverStart: (rect: DOMRect) => void;
  onHoverEnd: () => void;
}) {
  // A thread waiting on the user (a Your move too) reads as such though nothing is unread there.
  const quiet = row.group === "idle" && !lane;
  const longPress = useLongPress(onOpenMenu);
  const button = (
    <button
      type="button"
      onClick={onOpen}
      {...longPress.handlers}
      onMouseEnter={(event) => {
        if (!longPress.isSuppressingMouse()) onHoverStart(event.currentTarget.getBoundingClientRect());
      }}
      onMouseLeave={onHoverEnd}
      style={longPress.pressStyle}
      className={`w-full rounded-lg px-2 py-1.5 text-left transition-colors cursor-pointer ${
        current ? "bg-cc-active" : "hover:bg-cc-hover"
      }`}
      aria-current={current ? "page" : undefined}
      data-testid="threads-mode-row"
      data-thread-key={row.threadKey}
      data-group={row.group}
      data-ui-item={row.threadKey}
      data-ui-kind={lane ? `${lane}:${row.group}` : row.group}
    >
      <div className="flex min-w-0 items-center gap-2">
        <ThreadStatusPortrait row={row} />
        <span className={`min-w-0 flex-1 truncate text-[13px] ${quiet ? "text-cc-muted" : "text-cc-fg"}`}>
          {row.title}
        </span>
        {/* Only what waits for the user is counted; work going on shows in the ring (Jiayi, Nov 23). */}
        <StatusCountDots counts={{ ...row.counts, running: 0 }} />
      </div>
      {/* The update starts at the row's left edge, its mark centred under the portrait, so the
          words get the row's width (Jiayi, Nov 3). */}
      <div className="mt-0.5 flex min-w-0 items-center gap-2 text-[11px] text-cc-muted">
        <span className="flex w-5 shrink-0 justify-center">
          {step ? <StepMarker /> : line && <UpdateMarker waiting={line.waiting} />}
        </span>
        <span className={`min-w-0 truncate ${step ? "text-cc-fg/80" : ""}`} data-testid="threads-mode-line">
          {step ?? line?.text ?? row.label ?? (row.activityAt ? `Updated ${timeAgo(row.activityAt)}` : "")}
        </span>
      </div>
    </button>
  );
  if (!lastPinned) return button;
  return (
    <>
      {button}
      <div className="mx-2 my-1 border-t border-cc-border/60" data-testid="threads-mode-pinned-end" />
    </>
  );
}

/** The mark before the Scribe's next step: a small arrow, where the news line has its lines. */
function StepMarker() {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      className="h-3 w-3 shrink-0 self-center text-cc-muted"
      role="img"
      aria-label="Next step"
      data-testid="threads-mode-step-mark"
    >
      <path
        d="M3 8h9M8.5 4.5 12 8l-3.5 3.5"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** A thread's ring colours by status group: Sessions mode's for running, needs you, unread and idle. */
const GROUP_RING: Record<ThreadRow["group"], string> = {
  "needs-input": "ring-2 ring-amber-400/80",
  "new-results": "ring-2 ring-blue-500/70",
  "in-progress": "ring-2 ring-emerald-500/80",
  idle: "ring-2 ring-cc-muted/35",
};

/**
 * The ring's colour: the thread's status, except that a thread still working shows green over blue
 * (Jiayi, Nov 23: its unread results keep their blue count, and green is shown only as the ring). A
 * question for the user stays amber.
 */
export function ringGroupOf(row: Pick<ThreadRow, "group" | "counts">): ThreadGroupId {
  return row.group === "new-results" && row.counts.running > 0 ? "in-progress" : row.group;
}

/**
 * The thread's leader, ringed in the thread's status colour; a plain thread (no quest) carries the
 * new-thread mark on the portrait's corner. The leader is named on hover through the row.
 */
function ThreadStatusPortrait({ row }: { row: ThreadRow }) {
  const portrait = row.leader.leader.leaderProfilePortrait;
  const ring = ringGroupOf(row);
  const badge = !row.questId && (
    <span className="flex translate-x-1 translate-y-1 rounded-full bg-cc-bg p-px">
      <NewThreadIcon className="h-2.5 w-2.5 text-cc-primary" />
    </span>
  );
  if (!portrait) {
    return (
      <span
        className={`relative h-5 w-5 shrink-0 rounded-full bg-cc-hover ${GROUP_RING[ring]}`}
        data-testid="threads-mode-row-status"
        data-status={ring}
      >
        {badge && <span className="absolute -bottom-px -right-px flex">{badge}</span>}
      </span>
    );
  }
  return (
    <LeaderProfilePortraitImage
      portrait={portrait}
      size="sm"
      statusRing={{ className: GROUP_RING[ring], status: ring }}
      cornerBadge={badge || undefined}
      testId="threads-mode-row-status"
    />
  );
}

function LeaderRow({
  node,
  current,
  counts,
  onOpen,
  sessionRowProps: props,
}: {
  node: RecentSessionNode;
  current: boolean;
  counts: ThreadCounts;
  onOpen: (event: MouseEvent) => void;
  sessionRowProps?: CommonSessionItemProps;
}) {
  const leader = node.leader;
  const editing = props?.editingSessionId === leader.id;
  const onContextMenu = props?.onContextMenu;
  const longPress = useLongPress(
    onContextMenu && !editing
      ? (x, y) =>
          onContextMenu(
            { preventDefault: () => {}, stopPropagation: () => {}, clientX: x, clientY: y } as MouseEvent,
            leader.id,
          )
      : undefined,
  );
  const archiving = props?.archiveConfirmation?.sessionId === leader.id;
  const confirmation = archiving && props?.onConfirmArchive && props.onCancelArchive && (
    <SessionArchiveConfirmation
      archiveConfirmation={props.archiveConfirmation!}
      onConfirmArchive={props.onConfirmArchive}
      onConfirmArchiveHerdMembers={props.onConfirmArchiveHerdMembers}
      onCancelArchive={props.onCancelArchive}
    />
  );
  if (editing && props) {
    // Renaming from the session menu, as a session card does.
    return (
      <div className="flex w-full min-w-0 items-center gap-2 rounded-lg bg-cc-active px-2 py-1.5">
        {leader.leaderProfilePortrait && (
          <LeaderProfilePortraitImage portrait={leader.leaderProfilePortrait} size="lg" />
        )}
        <input
          ref={props.editInputRef}
          value={props.editingName}
          onChange={(event) => props.setEditingName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              props.onConfirmRename();
            } else if (event.key === "Escape") {
              event.preventDefault();
              props.onCancelRename();
            }
            event.stopPropagation();
          }}
          onBlur={props.onConfirmRename}
          className="min-w-0 flex-1 rounded border border-cc-border bg-transparent px-1 py-0 text-[13px] text-cc-fg outline-none focus:border-cc-primary/50"
          data-testid="threads-mode-leader-rename"
        />
      </div>
    );
  }
  const row = (
    <button
      type="button"
      onClick={onOpen}
      {...longPress.handlers}
      // The session card the leader shows in the other views (Jiayi, Dec 4: its threads are on its
      // Home, one click away, so the card tells about the session instead).
      onMouseEnter={(event) => {
        if (!longPress.isSuppressingMouse())
          props?.onHoverStart?.(leader.id, event.currentTarget.getBoundingClientRect());
      }}
      onMouseLeave={() => props?.onHoverEnd?.()}
      style={longPress.pressStyle}
      className={`flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors cursor-pointer ${
        current ? "bg-cc-active" : "hover:bg-cc-hover"
      }`}
      aria-current={current ? "page" : undefined}
      data-testid="threads-mode-leader"
    >
      {leader.leaderProfilePortrait && <LeaderProfilePortraitImage portrait={leader.leaderProfilePortrait} size="lg" />}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] text-cc-fg">{leader.name ?? "Leader"}</span>
        <span className="block truncate text-[11px] text-cc-muted">
          Home · {node.spaceName}
          {leader.sessionNum != null ? ` · #${leader.sessionNum}` : ""}
        </span>
      </span>
      <StatusCountDots counts={counts} />
    </button>
  );
  return confirmation ? (
    <div>
      {row}
      {confirmation}
    </div>
  ) : (
    row
  );
}

/**
 * In the Threads view, New starts a thread with a leader, or a session as before. A new thread is
 * written at the leader's Home, whose message box starts one: New opens it in the main view, ready
 * to type (Jiayi, Nov 1: it used to restore the leader's last thread instead).
 */
export function ThreadsModeNewButton({
  leaders,
  spaces,
  onCreateSession,
  onOpened,
}: {
  leaders: RecentSessionNode[];
  spaces: TreeViewGroupData[];
  onCreateSession: (spaceId: string) => void;
  /** Called after it opened a leader's Home (closes the panel on phones, as opening a thread does). */
  onOpened: () => void;
}) {
  const popover = useAnchoredPopover();
  const item = `w-full px-2.5 py-1.5 flex items-center gap-2 truncate text-left text-[11px] text-cc-fg hover:bg-cc-hover transition-colors cursor-pointer ${TOUCH_MENU_ITEM_CLASS}`;
  return (
    <>
      <button
        ref={popover.anchorRef}
        type="button"
        onClick={popover.toggle}
        className="shrink-0 h-6 px-2 inline-flex items-center justify-center gap-1 rounded-md bg-cc-primary hover:bg-cc-primary-hover text-white text-[10px] font-semibold leading-none whitespace-nowrap transition-colors cursor-pointer"
        aria-label="New thread or session"
        aria-expanded={popover.isOpen}
      >
        <span aria-hidden="true" className="text-xs leading-none">
          +
        </span>
        <span>New</span>
      </button>
      {popover.render(
        <div role="menu" className="min-w-[200px] py-1">
          {leaders.length > 0 && (
            <div className="px-2.5 pt-0.5 pb-1 text-[10px] font-medium text-cc-muted">New thread with</div>
          )}
          {leaders.map((node) => (
            <button
              key={node.leader.id}
              role="menuitem"
              type="button"
              className={item}
              onClick={() => {
                popover.close();
                // Main named outright: a bare leader address restores the thread viewed last.
                navigateToSessionThread(node.leader.id, MAIN_THREAD_KEY, false, node.leader.id, {
                  preserveMainThreadRoute: true,
                });
                useStore.getState().focusComposer(homeComposerDraftKey(node.leader.id), { whenShown: true });
                onOpened();
              }}
            >
              {node.leader.leaderProfilePortrait && (
                <LeaderProfilePortraitImage portrait={node.leader.leaderProfilePortrait} size="sm" />
              )}
              {node.leader.name ?? "Leader"}
            </button>
          ))}
          <div
            className={`px-2.5 pt-1.5 pb-1 text-[10px] font-medium text-cc-muted ${
              leaders.length > 0 ? "mt-1 border-t border-cc-border/60" : ""
            }`}
          >
            New session in
          </div>
          {listedSpaces(spaces).map((space) => (
            <button
              key={space.id}
              role="menuitem"
              type="button"
              className={item}
              onClick={() => {
                popover.close();
                onCreateSession(space.id);
              }}
            >
              {space.name}
            </button>
          ))}
        </div>,
      )}
    </>
  );
}
