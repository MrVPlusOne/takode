import { Fragment, useEffect, useMemo, useState, type MouseEvent, type ReactNode } from "react";
import { UpdateMarker, type ThreadNews } from "../ThreadUpdate.js";
import { isQuestThreadKey } from "../../../shared/thread-routing.js";
import { ATTENTION_LANE_TITLE, type AttentionLane } from "../../../shared/attention-order.js";
import { useNextAttention } from "../../hooks/useNextAttention.js";
import { useDesktopShellLayout } from "../../hooks/useDesktopShellLayout.js";
import { useAttentionThreadTitles, type AttentionThreadTitles } from "../../hooks/useAttentionThreadTitles.js";
import { useLongPress } from "../../hooks/useLongPress.js";
import { useStore } from "../../store.js";
import { attentionItemMenuItems, threadListRowMenuItems } from "../../utils/attention-item-menu.js";
import { threadRowKey, waitingThreads, type WaitingThread } from "../../utils/attention-threads.js";
import { attentionPlaceKey, isUrgentAttentionItem, type NextAttentionItem } from "../../utils/next-attention.js";
import { timeAgo } from "../../utils/quest-helpers.js";
import type { RecentSessionNode } from "../../utils/recent-sessions.js";
import { navigateToSessionThread, threadRouteFromHash } from "../../utils/routing.js";
import { resolveSessionNavigation } from "../../utils/session-navigation-resolver.js";
import { handleOpenInSideClick, openInSideOnScreen } from "../../utils/side-column.js";
import { ALL_THREADS_KEY, MAIN_THREAD_KEY, normalizeThreadKey } from "../../utils/thread-projection.js";
import { yourMoveMenuItems } from "../../utils/your-move.js";
import { ContextMenu, type ContextMenuItem } from "../ContextMenu.js";
import { LeaderProfilePortraitImage } from "../LeaderProfilePortraitButton.js";
import { NewThreadIcon } from "../library/library-icons.js";
import { useLeadersHomeLines } from "../home/HomeExtras.js";
import { StatusCountDots } from "../SessionItem.js";
import { ThreadHoverCard, useThreadHoverCard } from "./ThreadHoverCard.js";
import { ThreadsBacklog } from "./ThreadsBacklog.js";
import {
  useHeldThreadEntries,
  useOpenRowHeld,
  waitingThreadEntries,
  type ThreadListEntry,
} from "./assistant-thread-order.js";
import {
  LEADER_LOG_TITLE,
  groupOf,
  threadAttention,
  threadOwnersOf,
  threadRows,
  type LeaderThreadsInput,
  type ThreadRow,
} from "./SidebarThreadsMode.js";

/** The Idle rows shown before "N older". */
const IDLE_SHOWN = 30;

/** The thread on screen, as the route says. */
export function useRouteThread(): string {
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const onChange = () => setHash(window.location.hash);
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return normalizeThreadKey(threadRouteFromHash(hash).threadKey ?? MAIN_THREAD_KEY);
}

/**
 * The one attention list: every leader's threads, those something waits on the user in first (one
 * row per thread, in the attention queue's order and, with the Assistant Order setting, its lanes),
 * a quiet line for what is muted, snoozed or tracked, then a line and every other thread, the one
 * the user last dealt with first. The sessions panel's Threads view shows it docked (`panel`); the
 * attention count drops it down as a card on its own (`card`, Jiayi, Dec 19: like a dropdown menu,
 * without the panel's search and other buttons), where its rows hold still while it is open and it
 * says when nothing is left to do.
 */
export function ThreadsList({
  leaders,
  currentSessionId,
  onOpened,
  onPick,
  variant = "panel",
}: {
  leaders: LeaderThreadsInput[];
  currentSessionId: string | null;
  /** Called after a row opened something (closes the panel on phones, as opening a session does). */
  onOpened: () => void;
  /**
   * Opening something from the list goes through here instead (`go` opens it): the card closes first,
   * so the phone's back step it added is gone before the thread opens.
   */
  onPick?: (go: () => void) => void;
  variant?: "panel" | "card";
}) {
  const card = variant === "card";
  const { byType, mode, assistant, open: openAttentionItem } = useNextAttention();
  const assistantOrder = mode === "assistant";
  const lineOf = useLeadersHomeLines(
    useMemo(
      () =>
        leaders.map(({ node, tabs }) => ({
          leaderId: node.leader.id,
          questIds: tabs.flatMap((tab) => (tab.questId ? [normalizeThreadKey(tab.questId)] : [])),
        })),
      [leaders],
    ),
  );
  const owners = useMemo(() => threadOwnersOf(leaders), [leaders]);
  const rows = useMemo(() => threadRows(leaders, byType), [leaders, byType]);
  const waiting = useMemo(
    () => waitingThreads(assistantOrder ? assistant.queue : byType, owners),
    [assistantOrder, assistant, byType, owners],
  );
  const titles = useAttentionThreadTitles(byType);
  const sdkSessions = useStore((state) => state.sdkSessions);
  const entries = useMemo(() => {
    const nodes = new Map(leaders.map(({ node }) => [node.leader.id, node]));
    const nodeOf = (sessionId: string) => nodes.get(sessionId) ?? sessionNode(sessionId, sdkSessions);
    return waitingThreadEntries(
      rows,
      waiting,
      (item) => (assistantOrder ? assistant.places.get(attentionPlaceKey(item)) : undefined),
      (thread) => waitingThreadRow(thread, nodeOf, titles),
    );
  }, [rows, waiting, assistantOrder, assistant, leaders, sdkSessions, titles]);
  // A thread row's menu (right-click, or long-press on touch).
  const [menu, setMenu] = useState<{ entry: ThreadListEntry<ThreadRow>; x: number; y: number } | null>(null);
  // Rows hold still while the list is in use, so a new arrival or a Scribe's label never moves a row
  // under the pointer: the card the whole time it is open, the docked list in the assistant order
  // while the mouse is over it or its menu is open, or on a phone while the panel is open.
  const [pointerInside, setPointerInside] = useState(false);
  const desktop = useDesktopShellLayout();
  const panelOpen = useStore((state) => state.sidebarOpen);
  const routeThread = useRouteThread();
  const used = useHeldThreadEntries(
    entries,
    card || (assistantOrder && (pointerInside || !!menu || (!desktop && panelOpen))),
  );
  // The open thread's row stays put until the user leaves it.
  const held = useOpenRowHeld(
    used,
    assistantOrder && currentSessionId && routeThread ? threadRowKey(currentSessionId, routeThread) : null,
  );
  const [allIdle, setAllIdle] = useState(false);
  const idle = held.filter((entry) => !entry.item && entry.row.group === "idle");
  const shown = allIdle
    ? held
    : held.filter((entry) => entry.item || entry.row.group !== "idle" || idle.indexOf(entry) < IDLE_SHOWN);
  const waitingCount = shown.filter((entry) => entry.item).length;

  const leave = (go: () => void) => {
    if (onPick) onPick(go);
    else {
      go();
      onOpened();
    }
  };
  const openEntry = ({ row, item }: ThreadListEntry<ThreadRow>, event: MouseEvent) => {
    const leaderId = row.leader.leader.id;
    // A row something waits in opens at it (the question, the first unread result). Main named
    // outright: a bare leader address restores the thread viewed last, not Home.
    const go = () =>
      item && opensAtItem(row, item)
        ? openAttentionItem(item)
        : navigateToSessionThread(leaderId, row.threadKey, false, leaderId, { preserveMainThreadRoute: true });
    const plain = () => leave(go);
    if (row.session) return plain();
    const inSide = () => {
      const opened = openInSideOnScreen({ kind: "conversation", threadKey: row.threadKey, leaderId });
      if (opened) leave(() => {});
      return opened;
    };
    handleOpenInSideClick(event, inSide, plain) || plain();
  };
  const hoverCard = useThreadHoverCard();
  // Found among the rows again on every render, so an open card follows the row's news.
  const hoveredEntry =
    hoverCard.hovered && !menu ? shown.find((entry) => entry.row.key === hoverCard.hovered!.key) : undefined;
  const hoveredRow = hoveredEntry?.row;
  // What is muted, snoozed or tracked, folded into one quiet line under what waits.
  const backlog = (endLine: boolean) => (
    <ThreadsBacklog owners={owners} leaders={leaders} onOpen={leave} endLine={endLine} />
  );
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
          items={rowMenuItems(menu.entry, () => leave(() => openListed(menu.entry, openAttentionItem)))}
          onClose={() => setMenu(null)}
        />
      )}
      <div
        className="space-y-0.5"
        data-testid="threads-mode-threads"
        data-ui-list={card ? "threads-dropdown" : "sidebar-threads"}
        onPointerEnter={(event) => event.pointerType === "mouse" && setPointerInside(true)}
        onPointerLeave={(event) => event.pointerType === "mouse" && setPointerInside(false)}
      >
        {card && waitingCount === 0 && (
          <p className="px-2 pb-1 pt-1.5 text-[12px] text-cc-muted" data-testid="threads-caught-up">
            You're caught up.
          </p>
        )}
        {waitingCount === 0 && backlog(shown.length > 0)}
        {shown.map((entry, index) => {
          const { row, lane, thread } = entry;
          const previous = shown[index - 1];
          const lastWaiting = !!entry.item && !shown[index + 1]?.item;
          // Two questions (or an urgent answer) in one thread: the row opens the first, its count the second.
          const targets = (thread?.items ?? []).filter(
            (item) => item.kind === "needs-input" || isUrgentAttentionItem(item),
          );
          return (
            <Fragment key={row.key}>
              {lane && lane !== previous?.lane && <LaneLabel lane={lane} />}
              <ThreadRowButton
                row={row}
                waiting={!!entry.item}
                {...(lane ? { lane } : {})}
                line={row.session ? undefined : lineOf(row.leader.leader.id, row.threadKey)}
                step={entry.place?.label?.step}
                current={!row.session && row.leader.leader.id === currentSessionId && routeThread === row.threadKey}
                onOpen={(event) => {
                  hoverCard.close();
                  openEntry(entry, event);
                }}
                {...(targets.length > 1
                  ? {
                      onOpenSecond: () => {
                        hoverCard.close();
                        leave(() => openAttentionItem(targets[1]!));
                      },
                    }
                  : {})}
                onOpenMenu={(x, y) => setMenu({ entry, x, y })}
                onHoverStart={(rect) => hoverCard.start(row.key, rect)}
                onHoverEnd={hoverCard.end}
              />
              {lastWaiting && (
                <>
                  {backlog(false)}
                  {index < shown.length - 1 && <WaitingEndLine />}
                </>
              )}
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
    </>
  );
}

/** Opens a row from its menu: at what waits there, else the thread. */
function openListed(entry: ThreadListEntry<ThreadRow>, openAttentionItem: (item: NextAttentionItem) => void): void {
  if (entry.item && opensAtItem(entry.row, entry.item)) return openAttentionItem(entry.item);
  navigateToSessionThread(entry.row.leader.leader.id, entry.row.threadKey);
}

/**
 * Whether opening a waiting row goes to what waits there (the question, the first unread result):
 * only while the user hasn't been in the thread since it arrived. Once they have (viewing a thread
 * for 2 s counts, `userInteractionAt`), the row opens where they left the thread, as any thread
 * switch does. Jiayi (Dec 19): a thread with an open question jumped back to it on every visit and
 * undid their scrolling to the bottom. A session that is no leader's has no such record and always
 * opens at its item.
 */
export function opensAtItem(
  row: Pick<ThreadRow, "at" | "session">,
  item: Pick<NextAttentionItem, "timestamp">,
): boolean {
  return row.session || row.at < item.timestamp;
}

/**
 * A row's menu: first the actions of what waits there (Mute, Cancel snooze, Acknowledge, Stop
 * tracking, Dismiss a Your move; each item's own in a submenu when there are several), then Not now
 * and Bring to top, then the thread's own actions.
 */
export function rowMenuItems(entry: ThreadListEntry<ThreadRow>, open: () => void): ContextMenuItem[] {
  const { row, place, thread } = entry;
  const actions = waitingItemActions(thread?.items ?? []);
  if (row.session) return [...actions, { label: "Open", onClick: open }];
  const threadItems = threadListRowMenuItems({
    ...(place ? { place } : {}),
    leaderId: row.leader.leader.id,
    threadKey: row.threadKey,
    ...(row.questId ? { questId: row.questId } : {}),
    unread: row.counts.unread > 0,
    open,
  });
  // An item's own Remind me later (a question's snooze) takes the thread's place.
  const itemRemind = actions.some((action) => action.label === "Remind me later");
  return [...actions, ...threadItems.filter((action) => !(itemRemind && action.label === "Remind me later"))];
}

/** The actions of the items waiting in a thread that only the old attention list offered. */
function waitingItemActions(items: readonly NextAttentionItem[]): ContextMenuItem[] {
  const groups = items.flatMap((item) => {
    const actions =
      item.kind === "needs-input" || item.kind === "notify-me" || item.kind === "your-move"
        ? attentionItemMenuItems(item)
        : item.yourMove
          ? yourMoveMenuItems(item.sessionId, item.yourMove.threadKey)
          : [];
    return actions.length > 0 ? [{ item, actions }] : [];
  });
  if (groups.length === 1) return groups[0]!.actions;
  return groups.map(({ item, actions }) => ({ label: itemMenuLabel(item), onClick: () => {}, children: actions }));
}

function itemMenuLabel(item: NextAttentionItem): string {
  const text = (value: string) => (value.length > 40 ? `${value.slice(0, 39)}…` : value);
  if (item.kind === "needs-input") return `Question: ${text(item.entry.notification.summary || item.label)}`;
  if (item.kind === "notify-me") return `Notify Me: ${text(item.label)}`;
  return "Your move";
}

/**
 * A row for a thread something waits in that the list has no row for: a leader's thread whose list
 * hasn't loaded yet (named as the attention list names it), or a session that is no leader's (named
 * as the session). Its counts are its items', as every row's are.
 */
export function waitingThreadRow(
  thread: WaitingThread,
  nodeOf: (sessionId: string) => RecentSessionNode | undefined,
  titles: AttentionThreadTitles,
): ThreadRow {
  const attention = threadAttention(thread.items);
  const counts = {
    permission: attention.permission,
    unread: attention.unread,
    running: 0,
    permissionAt: attention.permissionAt,
    unreadAt: attention.unreadAt,
  };
  const first = thread.items[0]!;
  const node = nodeOf(thread.sessionId) ?? sessionNodeOf({ sessionId: thread.sessionId, name: first.label });
  const base = {
    key: thread.key,
    leader: node,
    counts,
    group: groupOf(counts),
    at: 0,
    activityAt: Math.max(0, ...thread.items.map((item) => item.timestamp)),
    ...(attention.question ? { question: attention.question } : {}),
  };
  if (!thread.leader) {
    const session = node.leader;
    return {
      ...base,
      threadKey: MAIN_THREAD_KEY,
      questId: null,
      title: session.name || first.label,
      label: session.sessionNum != null ? `Session #${session.sessionNum}` : "Session",
      session: true,
    };
  }
  const { threadKey } = thread;
  if (threadKey === ALL_THREADS_KEY) {
    return { ...base, threadKey, questId: null, title: LEADER_LOG_TITLE, label: "Main's messages" };
  }
  const quest = isQuestThreadKey(threadKey);
  return {
    ...base,
    threadKey,
    questId: quest ? threadKey : null,
    title: titles.titleFor(thread.sessionId, threadKey) || (first.kind === "needs-input" ? threadKey : first.label),
    ...(quest ? {} : { label: "Thread" }),
  };
}

/** A session's card node, for a row of a session that is no leader's. */
function sessionNode(
  sessionId: string,
  sdkSessions: Parameters<typeof resolveSessionNavigation>[0]["sdkSessions"],
): RecentSessionNode | undefined {
  const item = resolveSessionNavigation({ sdkSessions }, sessionId)?.sidebarItem;
  return item ? { leader: item, workers: [], reviewers: [], spaceId: "", spaceName: "", recentAt: 0 } : undefined;
}

/** A stand-in node for a session this browser doesn't list (yet). */
function sessionNodeOf({ sessionId, name }: { sessionId: string; name: string }): RecentSessionNode {
  return {
    leader: { id: sessionId, name } as RecentSessionNode["leader"],
    workers: [],
    reviewers: [],
    spaceId: "",
    spaceName: "",
    recentAt: 0,
  };
}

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

/** The line under the waiting threads, where the order by recency starts. */
export function WaitingEndLine() {
  return <div className="mx-2 my-1 border-t border-cc-border/60" data-testid="threads-mode-pinned-end" />;
}

/**
 * One thread: its leader's portrait, ringed in the thread's status colour as Sessions mode rings a
 * leader's (Jiayi, Nov 3: it took the status dot's place), its name and counts; then its update,
 * the most informative recent news (Jiayi, Oct 31), from the row's left edge so the words get the
 * row's width (Jiayi, Nov 3). A quest's number is left out so its title gets the room (Jiayi,
 * Nov 1); its hover card shows it with the whole title and update, and the row's menu and the
 * thread itself open the quest.
 */
export function ThreadRowButton({
  row,
  waiting = false,
  lane,
  line,
  step,
  current,
  onOpen,
  onOpenSecond,
  onOpenMenu,
  onHoverStart,
  onHoverEnd,
}: {
  row: ThreadRow;
  /** Something waits on the user there (a Your move too), though nothing may be unread. */
  waiting?: boolean;
  /** In the assistant order, the lane of a thread that waits on the user. */
  lane?: AttentionLane;
  /** The thread's news line, as on its leader's Home, when there is one. */
  line?: ThreadNews;
  /** In the assistant order, the Scribe's next step for the user: the second line, in the news line's place. */
  step?: string;
  current: boolean;
  onOpen: (event: MouseEvent) => void;
  /** Set when two questions (or an urgent answer) wait there: the count opens the second. */
  onOpenSecond?: () => void;
  onOpenMenu: (x: number, y: number) => void;
  /** The mouse entered the row (not a touch): its hover card opens beside it. */
  onHoverStart: (rect: DOMRect) => void;
  onHoverEnd: () => void;
}) {
  const quiet = row.group === "idle" && !waiting;
  const longPress = useLongPress(onOpenMenu);
  // Only what waits for the user is counted; work going on shows in the ring (Jiayi, Nov 23).
  const dots = <StatusCountDots counts={{ ...row.counts, running: 0 }} />;
  const counts: ReactNode = onOpenSecond ? (
    <span
      role="button"
      tabIndex={0}
      title="Go to the next question here"
      aria-label="Go to the next question here"
      className="-my-0.5 shrink-0 rounded-md px-0.5 py-0.5 hover:bg-cc-active"
      data-testid="threads-mode-row-next"
      onClick={(event) => {
        event.stopPropagation();
        onOpenSecond();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        event.stopPropagation();
        onOpenSecond();
      }}
    >
      {dots}
    </span>
  ) : (
    dots
  );
  return (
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
      data-waiting={waiting ? "true" : undefined}
      data-ui-item={row.session ? `session:${row.leader.leader.id}` : row.threadKey}
      data-ui-kind={lane ? `${lane}:${row.group}` : row.group}
    >
      <div className="flex min-w-0 items-center gap-2">
        <ThreadStatusPortrait row={row} />
        <span className={`min-w-0 flex-1 truncate text-[13px] ${quiet ? "text-cc-muted" : "text-cc-fg"}`}>
          {row.title}
        </span>
        {counts}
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
export function ringGroupOf(row: Pick<ThreadRow, "group" | "counts">): ThreadRow["group"] {
  return row.group === "new-results" && row.counts.running > 0 ? "in-progress" : row.group;
}

/**
 * The thread's leader, ringed in the thread's status colour; a plain thread (no quest) carries the
 * new-thread mark on the portrait's corner. The leader is named on hover through the row. A session
 * that is no leader's shows its own portrait, if any.
 */
function ThreadStatusPortrait({ row }: { row: ThreadRow }) {
  const portrait = row.leader.leader.leaderProfilePortrait;
  const ring = ringGroupOf(row);
  const badge = !row.questId && !row.session && (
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
