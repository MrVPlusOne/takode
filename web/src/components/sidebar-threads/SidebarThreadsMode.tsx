import { useEffect, useMemo, useState, type MouseEvent, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import type { ThreadSummary } from "../../../shared/leader-threads.js";
import type { LeaderThreadTabsProjectionTab } from "../../../shared/leader-thread-tabs-projection.js";
import { useNextAttention } from "../../hooks/useNextAttention.js";
import { useDesktopShellLayout } from "../../hooks/useDesktopShellLayout.js";
import { useStore } from "../../store.js";
import { homeComposerDraftKey } from "../../draft-sync-bridge.js";
import { useListCatchingUp } from "../../list-freshness.js";
import { useLeadersThreads } from "../../utils/leader-threads.js";
import { useCancelledQuestIds } from "../../utils/cancelled-quests.js";
import {
  currentLeaderThreadStatus,
  isWaitingThreadStatus,
  resolveLeaderThreadTabsProjection,
} from "../../utils/leader-thread-tabs-resolver.js";
import { threadStatusKey, type LeaderThreadStatus } from "../../../shared/thread-status-marker.js";
import { isQuietAttentionItem, type NextAttentionItem } from "../../utils/next-attention.js";
import type { RecentSessionNode } from "../../utils/recent-sessions.js";
import { sessionInteractionAt } from "../../utils/recent-sessions.js";
import { navigateToSessionThread } from "../../utils/routing.js";
import { handleOpenInSideClick, openInSideOnScreen } from "../../utils/side-column.js";
import { ALL_THREADS_KEY, MAIN_THREAD_KEY, normalizeThreadKey } from "../../utils/thread-projection.js";
import type { TreeViewGroupData } from "../../utils/tree-grouping.js";
import { useRememberedFolds } from "../../utils/remembered-folds.js";
import {
  attentionRowKind,
  attentionThreadOwners,
  leaderAttentionRows,
  openAttentionRows,
  threadRowKey,
  waitingThreads,
  type AttentionRow,
  type AttentionThreadOwners,
} from "../../utils/attention-threads.js";
import { useLongPress } from "../../hooks/useLongPress.js";
import type { CommonSessionItemProps } from "../ArchivedSessionSection.js";
import { TOUCH_MENU_ITEM_CLASS } from "../ContextMenu.js";
import { SessionArchiveConfirmation } from "../SessionArchiveConfirmation.js";
import { LeaderProfilePortraitImage } from "../LeaderProfilePortraitButton.js";
import { listedSpaces, useAnchoredPopover } from "../RecentSessionList.js";
import { StatusCountDots } from "../SessionItem.js";
import { AssistantPlace, AssistantTroubleMeta } from "../AssistantPlace.js";
import { StackedPanes } from "../StackedPanes.js";
import type { ThreadGroupId } from "../ThreadTabGroups.js";
import { orderThreads } from "../../utils/thread-list-order.js";
import { AttentionCountMeta } from "../AttentionCount.js";
import { countMeanings } from "./RowMeanings.js";
import { ThreadsList, useRouteThread } from "./ThreadsList.js";

/**
 * The sessions panel's Threads view: every leader's threads (quest threads and its other threads, as
 * its status row holds them) in one list, the one the user last dealt with first, like a chat app
 * (Jiayi, Nov 1: finding the thread just used matters most here). Every thread something waits on
 * the user in comes first, in the attention queue's order (with the Assistant Order setting, its
 * lanes, each named, and each row with the assistant's next step; Jiayi picked this of three real
 * builds, Dec 19). It is the one attention list (Jiayi, Dec 19: the top bar's list became a count
 * that drops this same list down, `ThreadsList`). Then the leaders themselves and every other
 * session, as groups that fold and share the panel's height (VS Code's side bar).
 */

/** What waits in a thread or a leader, as the panel's amber/blue/green counts. */
export interface ThreadCounts {
  permission: number;
  unread: number;
  running: number;
  /** When the newest question and unread result came, for the cue a new one plays. */
  permissionAt?: number;
  unreadAt?: number;
  /** All that is unread there is just so you know (FYI). */
  unreadIsFyi?: boolean;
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
  /** The row of a session as a whole, not a leader's thread: one that is no leader's, or a leader with a `leaderMark`. */
  session?: boolean;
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
 * leader marked Waiting, or the thread it is answering in) is green; which thread an item counts in
 * is `attentionThreadOf`'s (a question a leader's worker asks about one of its quests counts in that
 * quest). Main's questions and results are read in the leader log, which is a row while anything
 * waits there, as in the status row.
 */
export function threadRows(leaders: readonly LeaderThreadsInput[], queue: readonly NextAttentionItem[]): ThreadRow[] {
  const owners = threadOwnersOf(leaders);
  const attention = attentionByRow(queue, owners);
  const rows = leaders.flatMap((input) => leaderThreadRows(input, attention));
  return orderThreads(withoutRepeatedQuests(rows, owners), (row) => ({
    group: row.group,
    at: row.at,
    noticeAt: (row.group === "needs-input" ? row.counts.permissionAt : row.counts.unreadAt) ?? 0,
    activityAt: row.activityAt,
  }));
}

/** Who owns the threads of `leaders` (`attentionThreadOwners`). */
export function threadOwnersOf(leaders: readonly LeaderThreadsInput[]): AttentionThreadOwners {
  return attentionThreadOwners(leaders.map(({ node, tabs }) => ({ leaderId: node.leader.id, tabs })));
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
  attention: ReadonlyMap<string, ThreadAttention>,
): ThreadRow[] {
  const rows: ThreadRow[] = [];
  const leaderId = node.leader.id;
  const writing = writingThreadKey ? normalizeThreadKey(writingThreadKey) : null;
  const attentionOf = (threadKey: string) => attention.get(threadRowKey(leaderId, threadKey));
  const counts = (threadKey: string, running = false): ThreadCounts => ({
    permission: attentionOf(threadKey)?.permission ?? 0,
    unread: attentionOf(threadKey)?.unread ?? 0,
    running: running || threadKey === writing ? 1 : 0,
    permissionAt: attentionOf(threadKey)?.permissionAt ?? 0,
    unreadAt: attentionOf(threadKey)?.unreadAt ?? 0,
  });
  const row = (input: Omit<ThreadRow, "key" | "leader" | "group">): ThreadRow => {
    const question = attentionOf(input.threadKey)?.question;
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
  if (attentionOf(ALL_THREADS_KEY)?.waiting) {
    rows.push(
      row({
        threadKey: ALL_THREADS_KEY,
        questId: null,
        title: LEADER_LOG_TITLE,
        label: "Main's messages",
        counts: counts(ALL_THREADS_KEY),
        at: userInteractionAt[MAIN_THREAD_KEY] ?? 0,
        activityAt: sessionInteractionAt(node.leader),
      }),
    );
  }
  return rows;
}

/** The leader log's row: Main's questions and results. */
export const LEADER_LOG_TITLE = "Leader log";

/** A quest in the tabs of two leaders (handed from one to the other) is one row, the keeper's. */
function withoutRepeatedQuests(rows: ThreadRow[], owners: AttentionThreadOwners): ThreadRow[] {
  return rows.filter(
    (row) => !row.questId || owners.questLeader.get(normalizeThreadKey(row.questId)) === row.leader.leader.id,
  );
}

/**
 * A leader's counts as a whole, in rows as its tabs count them (Jiayi, Nov 3: the row said 9 unread while
 * the status row said 3): threads with a question (yellow), others with a result to go through (blue,
 * lighter when all of it is FYI), and every thread with work going on (In progress, which a thread
 * needing the user is in as well; not the leader log). `rows` are the list's (`threadRows`), `attention`
 * what waits (`attentionRows`).
 */
export function leaderCounts(
  leaderId: string,
  rows: readonly ThreadRow[],
  attention: readonly AttentionRow[],
): ThreadCounts {
  const kinds = openAttentionRows(leaderAttentionRows(attention, leaderId)).map(attentionRowKind);
  const results = kinds.filter((kind) => kind !== "needs-input" && kind !== "your-turn");
  return {
    permission: kinds.filter((kind) => kind === "needs-input").length,
    unread: results.length,
    ...(results.length > 0 && results.every((kind) => kind === "fyi") ? { unreadIsFyi: true } : {}),
    running: rows.filter(
      (row) => row.leader.leader.id === leaderId && row.counts.running > 0 && row.threadKey !== ALL_THREADS_KEY,
    ).length,
  };
}

/** A row's status group from its counts: questions, else unread results, else work going on. */
export function groupOf(counts: ThreadCounts): ThreadGroupId {
  if (counts.permission > 0) return "needs-input";
  if (counts.unread > 0) return "new-results";
  return counts.running > 0 ? "in-progress" : "idle";
}

/** Questions and unread results by row (`attentionThreadOf`). */
function attentionByRow(
  queue: readonly NextAttentionItem[],
  owners: AttentionThreadOwners,
): Map<string, ThreadAttention> {
  return new Map(waitingThreads(queue, owners).map((thread) => [thread.key, threadAttention(thread.items)]));
}

/** What waits in one thread, as its row counts it. */
export function threadAttention(items: readonly NextAttentionItem[]): ThreadAttention {
  const entry: ThreadAttention = { permission: 0, unread: 0, permissionAt: 0, unreadAt: 0, waiting: items.length > 0 };
  const asksNow = items.some((item) => !isQuietAttentionItem(item));
  for (const item of items) {
    // It asks for nothing now: no ring or number. A question alone in Other for a later day keeps its bell.
    if (isQuietAttentionItem(item) && (asksNow || !item.inOther)) continue;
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
  return entry;
}

export interface ThreadAttention {
  permission: number;
  unread: number;
  permissionAt: number;
  unreadAt: number;
  /** The newest question's prompt. */
  question?: string;
  /** Anything of the list waits there (a Your turn or a tracked result too). */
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
 * With `only` (a leader's Home), only that leader's other threads and quest titles load: the other
 * leaders' quest threads are still there, to say which leader each waiting item belongs to.
 */
export function useThreadsModeData(
  nodes: readonly RecentSessionNode[],
  active: boolean,
  only?: string,
): ThreadsModeData {
  const leaderNodes = useMemo(() => nodes.filter((node) => node.leader.isOrchestrator), [nodes]);
  const loaded = only ? leaderNodes.filter((node) => node.leader.id === only) : leaderNodes;
  const interactions = loaded.map((node) => sessionInteractionAt(node.leader)).join(",");
  const threads = useLeadersThreads(
    loaded.map((node) => node.leader.id),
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
  // leader listed; a leader's own view loads only its own.
  const listedQuestIds = only
    ? values.flatMap((value, index) =>
        leaderNodes[index]?.leader.id === only ? (value?.tabs ?? []).map((tab) => tab.questId) : [],
      )
    : tabQuestIds;
  const unloaded = useStore(
    useShallow((state) =>
      listedQuestIds.flatMap((questId) => {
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

export function SidebarThreadsMode({
  data: { leaders, others },
  currentSessionId,
  onOpened,
  pendingSessions,
  otherSessions,
  sessionRowProps,
}: {
  data: ThreadsModeData;
  currentSessionId: string | null;
  /** Called after a row opened something (closes the panel on phones, as opening a session does). */
  onOpened: () => void;
  /** Sessions being created, if any. */
  pendingSessions?: ReactNode;
  /** Today's cards for the sessions that are not leaders (and the archive). */
  otherSessions: (nodes: RecentSessionNode[]) => ReactNode;
  /**
   * The session cards' menu, rename and archive confirmation, for the leader rows: right-click or
   * long-press on a leader opens the same session menu as its card in the other views.
   */
  sessionRowProps?: CommonSessionItemProps;
}) {
  const { byType, rows: attention } = useNextAttention();
  const rows = useMemo(() => threadRows(leaders, byType), [leaders, byType]);
  const routeThread = useRouteThread();
  const desktop = useDesktopShellLayout();
  // Folded, the group's header still says what waits there, as the attention count would.
  const folds = useRememberedFolds();
  const threadsFolded = folds.isFolded("stack:sidebar-threads:threads");
  const leadersFolded = folds.isFolded("stack:sidebar-threads:leaders", !desktop);
  const [assistantInView, setAssistantInView] = useState(true);
  const open = (leaderId: string, event: MouseEvent) => {
    // Main named outright: a bare leader address restores the thread viewed last, not Home.
    const plain = () =>
      navigateToSessionThread(leaderId, MAIN_THREAD_KEY, false, leaderId, { preserveMainThreadRoute: true });
    handleOpenInSideClick(
      event,
      () => openInSideOnScreen({ kind: "conversation", threadKey: MAIN_THREAD_KEY, leaderId }),
      plain,
    ) || plain();
    onOpened();
  };
  const threads = <ThreadsList leaders={leaders} currentSessionId={currentSessionId} onOpened={onOpened} />;
  const leaderRows = (
    <div className="space-y-0.5" data-testid="threads-mode-leaders">
      {leaders.map((input) => (
        <LeaderRow
          key={input.node.leader.id}
          node={input.node}
          current={input.node.leader.id === currentSessionId && routeThread === MAIN_THREAD_KEY}
          counts={leaderCounts(input.node.leader.id, rows, attention)}
          onOpen={(event) => open(input.node.leader.id, event)}
          sessionRowProps={sessionRowProps}
        />
      ))}
      {/* Always last, whatever the leaders' order (Jiayi, Dec 22). */}
      {sessionRowProps && (
        <AssistantPlace
          amongLeaders
          current={currentSessionId}
          onOpen={sessionRowProps.onSelect}
          onInView={setAssistantInView}
        />
      )}
    </div>
  );
  return (
    <StackedPanes
      stackId="sidebar-threads"
      panes={[
        {
          id: "threads",
          title: "Threads",
          defaultWeight: 3,
          meta: (
            <>
              {threadsFolded && <AttentionCountMeta />}
              <CatchingUpNote />
            </>
          ),
          // On the phone the other sessions start folded, so sessions being created show here.
          children: desktop ? (
            threads
          ) : (
            <>
              {pendingSessions}
              {threads}
            </>
          ),
        },
        // On the phone the leaders and other sessions start folded, so the threads get the height;
        // the user opens Leaders here to see every leader (Jiayi, Dec 20).
        {
          id: "leaders",
          title: "Leaders",
          defaultWeight: 1,
          ...(leadersFolded || !assistantInView ? { meta: <AssistantTroubleMeta /> } : {}),
          foldedByDefault: !desktop,
          children: leaderRows,
        },
        {
          id: "sessions",
          title: "Other sessions",
          defaultWeight: 2,
          foldedByDefault: !desktop,
          children: (
            <>
              {desktop && pendingSessions}
              {otherSessions(others)}
            </>
          ),
        },
      ]}
    />
  );
}

/** Says that the list is from before the page was away or lost its connection, while the current one is on its way. */
function CatchingUpNote() {
  if (!useListCatchingUp()) return null;
  return (
    <span
      role="status"
      className="ml-1 truncate font-normal normal-case tracking-normal text-cc-muted"
      title="This list may be out of date: Takode is reading the current one from the server."
      data-testid="list-catching-up"
    >
      Catching up…
    </span>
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
      <StatusCountDots counts={counts} meanings={countMeanings(counts, "leader")} />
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
