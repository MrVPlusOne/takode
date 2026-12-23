import { proceedPlanMenuItems, proceedPlanNote } from "../../utils/proceed-plan.js";
import type { SessionNotification } from "../../types.js";
import { Fragment, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { UpdateMarker, type ThreadNews } from "../ThreadUpdate.js";
import type { RecentView } from "../../../shared/recent-views.js";
import { isQuestThreadKey } from "../../../shared/thread-routing.js";
import {
  FLOW_MEANING,
  FLOW_TITLE,
  ORDER_SECTION_MEANING,
  ORDER_SECTION_TITLE,
  type OrderSection,
} from "../../../shared/attention-order.js";
import { useNextAttention } from "../../hooks/useNextAttention.js";
import { useDesktopShellLayout } from "../../hooks/useDesktopShellLayout.js";
import { useAttentionThreadTitles, type AttentionThreadTitles } from "../../hooks/useAttentionThreadTitles.js";
import { useLongPress } from "../../hooks/useLongPress.js";
import { useStore } from "../../store.js";
import { attentionItemMenuItems, threadListRowMenuItems } from "../../utils/attention-item-menu.js";
import { plainSectionOf, threadRowKey, waitingThreads, type WaitingThread } from "../../utils/attention-threads.js";
import {
  attentionPlaceKey,
  isUrgentAttentionItem,
  LEADER_MARK_TEXT,
  type NextAttentionItem,
} from "../../utils/next-attention.js";
import { resolveLeaderThreadTabsProjection } from "../../utils/leader-thread-tabs-resolver.js";
import { timeAgo } from "../../utils/quest-helpers.js";
import type { RecentSessionNode } from "../../utils/recent-sessions.js";
import { navigateToSession, navigateToSessionThread, threadRouteFromHash } from "../../utils/routing.js";
import { resolveSessionNavigation } from "../../utils/session-navigation-resolver.js";
import { handleOpenInSideClick, openInSideOnScreen } from "../../utils/side-column.js";
import { ALL_THREADS_KEY, MAIN_THREAD_KEY, normalizeThreadKey } from "../../utils/thread-projection.js";
import { yourTurnMenuItems } from "../../utils/your-turn.js";
import { useOpenRowKeptInView } from "./keep-open-row.js";
import { countMeanings, RING_MEANING, rowMeaningItems } from "./RowMeanings.js";
import { StepKindIcon, stepKindOf, type StepKind } from "./StepKind.js";
import { laterChoices } from "../AttentionAssistantParts.js";
import { askText, attentionReason, attentionStateName, type AttentionReason } from "../../utils/attention-state.js";
import { ClockIcon } from "../RemindLaterChoices.js";
import { ContextMenu, type ContextMenuItem } from "../ContextMenu.js";
import { SessionPortrait, sessionPortraitMeaning } from "../SessionPortrait.js";
import { NewThreadIcon } from "../library/library-icons.js";
import { useLeadersHomeLines } from "../home/HomeExtras.js";
import { StatusCountDots } from "../SessionItem.js";
import { SideQuestIcon } from "../SideQuestCue.js";
import { questStage, ThreadHoverCard, useThreadHoverCard } from "./ThreadHoverCard.js";
import { ThreadsBacklog } from "./ThreadsBacklog.js";
import {
  ROW_LEAVE_MS,
  listSectionOf,
  useHeldThreadEntries,
  useLeavingRows,
  useOpenRowHeld,
  waitingThreadEntries,
  type ListLane,
  type ListSection,
  type ThreadListEntry,
} from "./assistant-thread-order.js";
import { recentlyViewedEntries } from "./recently-viewed-entries.js";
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
/** On a leader's Home, which lists every thread of the leader, the quiet rows shown before "N older". */
const HOME_QUIET_SHOWN = 40;

/**
 * The list as a leader's Home shows it (Jiayi, Dec 20: Home had drifted into a second list with its
 * own order, rows and filters): only that leader's threads, every one of them, in rows sized for the
 * page; the rest is the same list.
 */
export interface HomeListOptions {
  leaderId: string;
  /**
   * Rows only Home lists, after the leader's other threads: its finished quests older than the
   * status row's latest 50, and threads that became a conversation Home doesn't list.
   */
  extraRows: readonly ThreadRow[];
  /** At the right end of the list's first line: what Home offers there. */
  headerEnd: ReactNode;
  /** Shown instead of the list while the leader has no threads. */
  empty: ReactNode;
}

/** The list for one leader outside its Home, or one section of it (`LeaderThreadsList`). */
export interface LeaderListScope {
  leaderId: string;
  section?: OrderSection;
}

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
 * a quiet line for what is muted or snoozed, then a line and every other thread, the one
 * the user last dealt with first. The sessions panel's Threads view shows it docked (`panel`); the
 * attention count drops it down as a card on its own (`card`, Jiayi, Dec 19: like a dropdown menu,
 * without the panel's search and other buttons), where its rows hold still while it is open and it
 * says when nothing is left to do. A leader's Home shows it for that leader alone (`home`), as do its
 * Next chip and its Your turn and To read tabs, which list one section (`only`), and
 * Recently viewed only the places the user viewed, newest first (`recent`).
 */
export function ThreadsList({
  leaders,
  currentSessionId,
  onOpened,
  onPick,
  variant = "panel",
  home,
  only,
  recent,
}: {
  /**
   * Every leader, also on a Home: which leader a waiting item belongs to is decided among all of
   * them before a Home keeps its own (a worker's question about a quest, a quest handed between leaders).
   */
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
  /** A leader's Home: that leader's threads only (`HomeListOptions`). */
  home?: HomeListOptions;
  /** One leader's threads as a card, or one of its sections alone. */
  only?: LeaderListScope;
  /** What the user viewed, newest first: only those, in that order, without the place on screen. */
  recent?: readonly RecentView[];
}) {
  const card = variant === "card";
  const section = only?.section;
  const homeLeader = home?.leaderId ?? only?.leaderId ?? null;
  const extraRows = home?.extraRows;
  const { byType, mode, assistant, open: openAttentionItem } = useNextAttention();
  const assistantOrder = mode === "assistant";
  // News lines for the leaders listed: on a Home, its own only.
  const lineOf = useLeadersHomeLines(
    useMemo(
      () =>
        leaders.flatMap(({ node, tabs }) =>
          homeLeader && node.leader.id !== homeLeader
            ? []
            : [
                {
                  leaderId: node.leader.id,
                  questIds: tabs.flatMap((tab) => (tab.questId ? [normalizeThreadKey(tab.questId)] : [])),
                },
              ],
        ),
      [leaders, homeLeader],
    ),
  );
  const owners = useMemo(() => threadOwnersOf(leaders), [leaders]);
  const rows = useMemo(() => {
    const all = threadRows(leaders, byType);
    if (!homeLeader) return all;
    const own = all.filter((row) => !row.session && row.leader.leader.id === homeLeader);
    const listed = new Set(own.map((row) => row.key));
    return [...own, ...(extraRows ?? []).filter((row) => !listed.has(row.key))];
  }, [leaders, byType, homeLeader, extraRows]);
  const waiting = useMemo(() => {
    const all = waitingThreads(assistantOrder ? assistant.queue : byType, owners);
    return homeLeader ? all.filter((thread) => thread.leader && thread.sessionId === homeLeader) : all;
  }, [assistantOrder, assistant, byType, owners, homeLeader]);
  const titles = useAttentionThreadTitles(useMemo(() => [...byType, ...(recent ?? [])], [byType, recent]));
  const sdkSessions = useStore((state) => state.sdkSessions);
  const entries = useMemo(() => {
    const nodes = new Map(leaders.map(({ node }) => [node.leader.id, node]));
    const nodeOf = (sessionId: string) => nodes.get(sessionId) ?? sessionNode(sessionId, sdkSessions);
    const listed = waitingThreadEntries(
      rows,
      waiting,
      (item) => {
        const place = assistantOrder ? assistant.places.get(attentionPlaceKey(item)) : undefined;
        // One section alone has no Keep going: such a row leads its section there.
        return place && section ? { ...place, flow: false } : place;
      },
      (thread) => waitingThreadRow(thread, nodeOf, titles),
    );
    return recent ? recentlyViewedEntries(recent, listed, nodeOf, titles) : listed;
  }, [rows, waiting, assistantOrder, assistant, leaders, sdkSessions, titles, recent, section]);
  // A thread row's menu (right-click, or long-press on touch).
  // `later`: the row's Later button opened it, with only the ways to put the row off.
  const [menu, setMenu] = useState<{
    entry: ThreadListEntry<ThreadRow>;
    x: number;
    y: number;
    later?: boolean;
  } | null>(null);
  // Rows hold still while the list is in use, so a new arrival or the assistant's label never moves a row
  // under the pointer: the card the whole time it is open, the docked list and a Home in the assistant
  // order while the mouse is over it or its menu is open, or on a phone while the panel is open.
  const [pointerInside, setPointerInside] = useState(false);
  const desktop = useDesktopShellLayout();
  const panelOpen = useStore((state) => state.sidebarOpen);
  const routeThread = useRouteThread();
  const lastShown = useRef<ThreadListEntry<ThreadRow>[] | null>(null);
  // What was viewed keeps its order by itself, whatever changes in the threads.
  const holds = assistantOrder && !recent;
  const loaded = useLeadersLoaded(leaders, homeLeader);
  // With the assistant order on, every row is in one of its sections: a row nothing waits in is in
  // Other. Off, the list has no sections, and one line ends what waits.
  const sectionOf = ({ item, lane }: ThreadListEntry<ThreadRow>): ListSection | null => {
    if (holds) return lane ? listSectionOf(lane) : "else";
    return item && section ? plainSectionOf([item]) : null;
  };
  // A phone keeps the closed panel's list: opened again, it starts from what waits now.
  const inSight = !!home || card || desktop || panelOpen;
  const wasInSight = useRef(inSight);
  const reopened = inSight && !wasInSight.current;
  wasInSight.current = inSight;
  const previous = reopened ? null : lastShown.current;
  const inUse = card || (holds && (pointerInside || !!menu || (!home && !desktop && panelOpen)));
  const used = useHeldThreadEntries(entries, inUse, assistantOrder ? previous : null);
  // The open thread's row stays put until the user leaves it.
  const openKey = holds && currentSessionId && routeThread ? threadRowKey(currentSessionId, routeThread) : null;
  const held = useLeavingRows(
    useOpenRowHeld(used, openKey, inUse, previous),
    !holds || !inSight || reopened ? 0 : prefersReducedMotion() ? 1 : ROW_LEAVE_MS,
  );
  lastShown.current = held;
  const listRef = useRef<HTMLDivElement | null>(null);
  useOpenRowKeptInView(
    listRef,
    held.some((entry) => entry.moved === "leaving"),
  );
  const [allIdle, setAllIdle] = useState(false);
  const idle = held.filter((entry) => !isActiveEntry(entry));
  const quietShown = home ? HOME_QUIET_SHOWN : IDLE_SHOWN;
  // A quest is one place, whichever of the leaders it was handed between shows it.
  const onScreen = ({ row }: ThreadListEntry<ThreadRow>) =>
    (row.leader.leader.id === currentSessionId || !!row.questId) && (row.session || row.threadKey === routeThread);
  const shown = recent
    ? held.filter((entry) => !onScreen(entry))
    : section
      ? held.filter((entry) => sectionOf(entry) === section)
      : allIdle
        ? held
        : held.filter((entry) => isActiveEntry(entry) || idle.indexOf(entry) < quietShown);
  // Done: nothing left in the sections the user goes through, and everything that could be is loaded.
  const caughtUp =
    !recent && loaded && !shown.some((entry) => !isDealtWith(entry) && entry.item && sectionOf(entry) !== "else");
  const laterCount = shown.filter((entry) => entry.lane === "later").length;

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
    const go = () => {
      if (item && opensAtItem(row, item)) return openAttentionItem(item);
      if (row.session) return navigateToSession(leaderId);
      navigateToSessionThread(leaderId, row.threadKey, false, leaderId, { preserveMainThreadRoute: true });
    };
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
  // What is muted or snoozed, folded into one quiet line where the threads nothing waits in start.
  const backlog =
    recent || section ? null : (
      <ThreadsBacklog
        owners={owners}
        leaders={leaders}
        {...(homeLeader ? { leaderId: homeLeader } : {})}
        onOpen={leave}
      />
    );
  /** What every label and symbol on a row means, for its menu: on a phone they have no hover. */
  const meaningItems = (entry: ThreadListEntry<ThreadRow>): ContextMenuItem[] => {
    const { row } = entry;
    const section = sectionOf(entry);
    const reason = reasonOf(entry);
    const { kind } = askOf(entry);
    return rowMeaningItems({
      ...(section ? { section } : {}),
      ...(reason ? { reason } : {}),
      ...(kind ? { kind } : {}),
      ...(isDealtWith(entry) ? { dealtWith: true } : {}),
      ...(home ? {} : { ring: ringGroupOf(row), picture: sessionPortraitMeaning(row.leader.leader) }),
      counts: row.counts,
    });
  };
  const renderRow = (entry: ThreadListEntry<ThreadRow>) => {
    const { row, lane, thread, moved } = entry;
    const line = row.session ? undefined : lineOf(row.leader.leader.id, row.threadKey);
    const ask = askOf(entry);
    // Agents are at work there: the row says what they are doing, as every row in progress does; the
    // step the user comes back for is on its hover card.
    const working = entry.place?.lane === "waiting" && !!line?.waiting;
    // Two questions (or an urgent answer) in one thread: the row opens the first, its count the second.
    const targets = (thread?.items ?? []).filter((item) => item.kind === "needs-input" || isUrgentAttentionItem(item));
    return (
      <ThreadRowButton
        row={row}
        waiting={!!entry.item}
        {...(entry.viewedAt ? { viewedAt: entry.viewedAt } : {})}
        {...(lane ? { lane } : {})}
        {...(home ? { look: "home" as const } : {})}
        line={line}
        {...(working ? {} : ask)}
        {...(entry.place ? { reason: reasonOf(entry) } : {})}
        {...(moved ? { moved } : {})}
        {...(entry.place?.ref && lane && listSectionOf(lane) !== "else" && !isDealtWith(entry)
          ? {
              onLater: (x: number, y: number) => setMenu({ entry, x, y, later: true }),
              laterShown: !!entry.place.lookedAt,
            }
          : {})}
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
    );
  };
  // Where the threads nothing waits in start; the muted and snoozed line leads them, so it is in Other too.
  const firstRest = shown.findIndex((entry) => !inWaitingRun(entry));
  const restStart = firstRest < 0 ? shown.length : firstRest;
  // A Home's first line holds its switch and actions: beside the first section's name when there is one.
  const headerOnLane = !!home && assistantOrder && shown.length > 0;
  const header = home && !headerOnLane && <ListHeader end={home.headerEnd} />;
  const homeEmpty = !!home && held.length === 0;
  return (
    <>
      {hoveredRow && (
        <ThreadHoverCard
          row={hoveredRow}
          line={lineOf(hoveredRow.leader.leader.id, hoveredRow.threadKey)}
          {...(hoveredEntry ? { ...askOf(hoveredEntry), ...stateOf(hoveredEntry) } : {})}
          anchorRect={hoverCard.hovered!.rect}
          onMouseEnter={hoverCard.keep}
          onMouseLeave={hoverCard.close}
        />
      )}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={
            menu.later
              ? [...laterGoAheadItems(menu.entry), ...laterChoices(menu.entry.place)]
              : [
                  ...meaningItems(menu.entry),
                  ...rowMenuItems(menu.entry, () => leave(() => openListed(menu.entry, openAttentionItem))),
                ]
          }
          onClose={() => setMenu(null)}
        />
      )}
      <div
        ref={listRef}
        className={home ? HOME_LIST_CLASS : "space-y-0.5"}
        data-testid="threads-mode-threads"
        data-ui-list={
          home
            ? "home-threads"
            : recent
              ? "recently-viewed"
              : only
                ? `leader-threads${only.section ? `-${only.section}` : ""}`
                : card
                  ? "threads-dropdown"
                  : "sidebar-threads"
        }
        onPointerEnter={(event) => event.pointerType === "mouse" && setPointerInside(true)}
        onPointerLeave={(event) => event.pointerType === "mouse" && setPointerInside(false)}
      >
        {homeEmpty ? (
          home.empty
        ) : (
          <>
            {header}
            {recent && shown.length === 0 && (
              <p className="px-2 py-2 text-[12px] text-cc-muted">What you open will show here.</p>
            )}
            {caughtUp && <CaughtUpLine later={laterCount} {...(home ? { look: "home" as const } : {})} />}
            {shown.map((entry, index) => {
              const section = sectionOf(entry);
              return (
                <Fragment key={entry.row.key}>
                  {!only?.section && section && section !== (index > 0 ? sectionOf(shown[index - 1]!) : null) && (
                    <LaneLabel
                      section={section}
                      // Its last rows fold away: its name goes with them.
                      leaving={shown.every((other) => sectionOf(other) !== section || other.moved === "leaving")}
                      {...(home ? { look: "home" as const } : {})}
                      {...(headerOnLane && index === 0 ? { end: home!.headerEnd } : {})}
                    />
                  )}
                  {index === restStart && (
                    <>
                      {backlog}
                      {!assistantOrder && !recent && restStart > 0 && <WaitingEndLine />}
                    </>
                  )}
                  {renderRow(entry)}
                </Fragment>
              );
            })}
            {restStart === shown.length && backlog}
            {!recent && !section && shown.length < held.length && (
              <button
                type="button"
                onClick={() => setAllIdle(true)}
                className={`w-full rounded-lg px-2 py-1.5 text-left text-cc-muted hover:bg-cc-hover ${
                  home ? "text-[12.5px]" : "text-[11px]"
                }`}
                data-testid="threads-mode-more"
              >
                {held.length - shown.length} {home ? "older" : "older idle"}
              </button>
            )}
          </>
        )}
      </div>
    </>
  );
}

/**
 * Whether every leader the list shows has told this browser what waits in it: until then an empty list
 * says nothing about being done (a page just opened, or one that reconnects).
 */
function useLeadersLoaded(leaders: readonly LeaderThreadsInput[], only: string | null): boolean {
  return useStore((state) =>
    leaders.every(
      ({ node }) =>
        (only && node.leader.id !== only) ||
        resolveLeaderThreadTabsProjection(state, node.leader.id).projectionState === "accepted",
    ),
  );
}

/** On top of the list once everything above Other is empty, with what was only put off. */
function CaughtUpLine({ later, look = "panel" }: { later: number; look?: RowLook }) {
  return (
    <p
      className={`flex items-center gap-1.5 px-2 pb-1 pt-1.5 text-cc-muted ${look === "home" ? "text-[13px]" : "text-[12px]"}`}
      title={`Nothing waits for you and nothing is unread${later > 0 ? "; what you put in Later comes back by itself" : ""}`}
      data-testid="threads-caught-up"
    >
      <CheckIcon />
      You're caught up{later > 0 ? ` · ${later} in Later` : ""}
    </p>
  );
}

/**
 * Whether a row comes before the threads nothing waits in: something waits there, or it still holds a
 * lane. The open thread's row keeps its lane after the user reads it (`useOpenRowHeld`); with nothing
 * left waiting in it, the rest was drawn as starting above it, splitting its lane in two (Jiayi, Dec 21).
 */
function inWaitingRun(entry: ThreadListEntry<ThreadRow>): boolean {
  return !!entry.item || !!entry.lane;
}

/**
 * Whether a row always shows, before "N older": something waits on
 * the user there, or work goes on (a question, an unread result or a running quest is never hidden).
 */
function isActiveEntry(entry: ThreadListEntry<ThreadRow>): boolean {
  return !!entry.item || !!entry.moved || entry.row.group !== "idle";
}

/**
 * Whether a row held where it was (`moved`) is there with nothing left for the user: read, answered or put
 * off. One that only belongs further down, or got something new meanwhile, is not (Jiayi, Dec 23: such a
 * row stood dimmed under Your turn with an unread result in it).
 */
function isDealtWith({ row, moved }: Pick<ThreadListEntry<ThreadRow>, "row" | "moved">): boolean {
  return !!moved && row.counts.unread + row.counts.permission === 0;
}

/**
 * A Home's list: edge to edge on a phone, so titles get the width; a card in the page's column on
 * wider screens, as Home had before.
 */
export const HOME_LIST_CLASS =
  "space-y-0.5 @xl:rounded-xl @xl:border @xl:border-cc-border @xl:bg-cc-card @xl:px-1.5 @xl:py-1.5";

/** A Home's first line when no lane's name leads the list: its switch and actions at the right. */
function ListHeader({ end }: { end: ReactNode }) {
  return (
    // With nothing in it (a phone, a clean checkout), no blank strip.
    <div
      className="flex min-h-7 items-center justify-end gap-1.5 px-2 pb-1 empty:hidden"
      data-testid="home-list-header"
    >
      {end}
    </div>
  );
}

/** Opens a row from its menu: at what waits there, else the thread. */
function openListed(entry: ThreadListEntry<ThreadRow>, openAttentionItem: (item: NextAttentionItem) => void): void {
  if (entry.item && opensAtItem(entry.row, entry.item)) return openAttentionItem(entry.item);
  if (entry.row.session) return navigateToSession(entry.row.leader.leader.id);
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
 * tracking, Dismiss a Your turn; each item's own in a submenu when there are several), then Later
 * or Bring back, then the thread's own actions.
 */
/** A Later row whose question may still go ahead on its default says so (Wait for me is in its menu). */
function laterPlanReason(entry: ThreadListEntry<ThreadRow>): AttentionReason | undefined {
  if (entry.lane !== "later") return undefined;
  const question = threadQuestion(entry);
  const plan = question ? proceedPlanNote(question) : undefined;
  if (!question || !plan) return undefined;
  const meaning =
    question.proceededAt !== undefined
      ? "You put this off, and work went ahead with its suggested answer. Answer it to change that."
      : "You put this off, but work goes ahead with its suggested answer then. Answer, or Wait for me in the row's menu, stops that.";
  return { text: plan, meaning, tone: "blocked" };
}

/** What is asked of the user on a row, and its kind; nothing for FYI, which asks nothing. */
function askOf(entry: ThreadListEntry<ThreadRow>): { step?: string; kind?: StepKind } {
  const { place, item, thread } = entry;
  if (!place || place.lane === "fyi") return {};
  const mark = item?.kind === "your-turn" ? item.mark : thread?.items.find((waiting) => waiting.yourTurn)?.yourTurn;
  const step = askText(place.label, mark);
  if (!step) return {};
  // A mark on its own: the result it is about was read.
  const kind = stepKindOf(place.label, {
    read: item?.kind === "your-turn",
    ...(place.beforeRead ? { beforeRead: true } : {}),
  });
  return { step, ...(kind ? { kind } : {}) };
}

/** What a waiting row's state is called, and what that means, for its hover card. */
function stateOf(entry: ThreadListEntry<ThreadRow>): { state?: { name: string; meaning?: string } } {
  if (!entry.place) return {};
  const reason = reasonOf(entry);
  const name = attentionStateName(entry.place);
  // A reason the row shows as words (Paused, a time) is said beside the state's name.
  return {
    state: {
      name: reason && !reason.symbol && reason.text !== name ? `${name} · ${reason.text}` : name,
      ...(reason ? { meaning: reason.meaning } : {}),
    },
  };
}

/** Why a row sits where it is, for its pill or symbol. */
function reasonOf(entry: ThreadListEntry<ThreadRow>): AttentionReason | undefined {
  return laterPlanReason(entry) ?? (entry.place ? attentionReason(entry.place) : undefined);
}

/** Putting a question off doesn't stop its default: the Later button's menu says so, with Wait for me. */
function laterGoAheadItems(entry: ThreadListEntry<ThreadRow>): ContextMenuItem[] {
  const question = threadQuestion(entry);
  return question ? proceedPlanMenuItems(entry.row.leader.leader.id, question) : [];
}

function threadQuestion(entry: ThreadListEntry<ThreadRow>): SessionNotification | undefined {
  const question = entry.thread?.items.find((item) => item.kind === "needs-input");
  return question?.kind === "needs-input" ? question.entry.notification : undefined;
}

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
  // What waits is put off one way: Later, until news or a time.
  if (threadItems.some((action) => action.label === "Later")) {
    const other = (action: ContextMenuItem) => action.label !== "Remind me later";
    const own = actions.map((action) =>
      action.children ? { ...action, children: action.children.filter(other) } : action,
    );
    return [...own.filter(other), ...threadItems.filter(other)];
  }
  // An item's own Remind me later takes the thread's place.
  const itemRemind = actions.some((action) => action.label === "Remind me later");
  return [...actions, ...threadItems.filter((action) => !(itemRemind && action.label === "Remind me later"))];
}

/** The actions of the items waiting in a thread that only the old attention list offered. */
function waitingItemActions(items: readonly NextAttentionItem[]): ContextMenuItem[] {
  const groups = items.flatMap((item) => {
    const actions =
      item.kind === "needs-input" || item.kind === "notify-me" || item.kind === "your-turn"
        ? attentionItemMenuItems(item)
        : item.yourTurn
          ? yourTurnMenuItems(item.sessionId, item.yourTurn.threadKey)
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
  return "Your turn";
}

/**
 * A row for a thread something waits in that the list has no row for: a leader's thread whose list
 * hasn't loaded yet (named as the attention list names it), or a session as a whole (named as the
 * session; a leader's says why it is listed). Its counts are its items', as every row's are.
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
      label:
        first.kind === "unread" && first.leaderMark
          ? LEADER_MARK_TEXT[first.leaderMark]
          : session.sessionNum != null
            ? `Session #${session.sessionNum}`
            : "Session",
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

/**
 * A section's name over its first thread, small and quiet, with a hairline to the row's end, or to
 * what the line holds at its end (a Home's switch and actions on its first line).
 */
export function LaneLabel({
  section,
  look = "panel",
  end,
  leaving = false,
}: {
  section: ListSection;
  look?: RowLook;
  end?: ReactNode;
  leaving?: boolean;
}) {
  return (
    <div
      className={`flex items-center gap-2 px-2 font-medium text-cc-muted/80 ${
        look === "home" ? "pt-2 text-[11px]" : "pt-1.5 text-[10px]"
      } ${leaving && !end ? "thread-row-leaving" : ""}`}
      data-testid="threads-mode-lane"
      data-section={section}
    >
      <span className="shrink-0" title={section === "flow" ? FLOW_MEANING : ORDER_SECTION_MEANING[section]}>
        {section === "flow" ? FLOW_TITLE : ORDER_SECTION_TITLE[section]}
      </span>
      <span className="h-px flex-1 bg-cc-border/50" aria-hidden="true" />
      {end && <span className="flex shrink-0 items-center gap-1.5 font-normal">{end}</span>}
    </div>
  );
}

/** How a row is drawn: in the sessions panel and the count's card, or on a leader's Home. */
export type RowLook = "panel" | "home";

/** With the assistant order off, the line under the waiting threads, where the order by recency starts. */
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
  look = "panel",
  line,
  step,
  kind,
  reason,
  onLater,
  laterShown = false,
  moved,
  viewedAt,
  current,
  onOpen,
  onOpenSecond,
  onOpenMenu,
  onHoverStart,
  onHoverEnd,
}: {
  row: ThreadRow;
  /** Something waits on the user there (a Your turn too), though nothing may be unread. */
  waiting?: boolean;
  /** In the assistant order, the lane of a thread that waits on the user. */
  lane?: ListLane;
  /**
   * On a leader's Home: no portrait (every row is that leader's), the quest's number before its title
   * (a chat bubble for a plain thread), larger words, a side quest's mark, a running thread's phase in
   * words, and on wide screens its worker and the time.
   */
  look?: RowLook;
  /** The thread's news line, as on its leader's Home, when there is one. */
  line?: ThreadNews;
  /** In the assistant order, the assistant's next step for the user: the second line, in the news line's place. */
  step?: string;
  /** What kind of step it is (a result to glance at, a reply, an errand, a read): its icon replaces the arrow. */
  kind?: StepKind;
  /** In the assistant order, why the row sits where it is ("Paused", "Omar is waiting", "FYI"), before the step. */
  reason?: AttentionReason;
  /**
   * In the assistant order, the row's Later button, which opens the ways to put it off at (x, y).
   * Shown on hover, and in plain sight once the user has looked at the ask and left it (`laterShown`):
   * put-off was there all along but unused (Not now, as it was called, 0 times in 927 showings, Dec 18-21), and an ask
   * kept on top by the order must be easy to set aside (Jiayi, Dec 21).
   */
  onLater?: (x: number, y: number) => void;
  laterShown?: boolean;
  /**
   * The row belongs further down now and stays where it was while it is open or the list is in use. With
   * what waited here dealt with, it has a check in the icon's place, dimmed, no Later (Jiayi, Dec 22: a row
   * still looking unread after it was read confused). `leaving`: it is folding away.
   */
  moved?: "held" | "leaving";
  /** In Recently viewed, when the user was last there. */
  viewedAt?: number;
  current: boolean;
  onOpen: (event: MouseEvent) => void;
  /** Set when two questions (or an urgent answer) wait there: the count opens the second. */
  onOpenSecond?: () => void;
  onOpenMenu: (x: number, y: number) => void;
  /** The mouse entered the row (not a touch): its hover card opens beside it. */
  onHoverStart: (rect: DOMRect) => void;
  onHoverEnd: () => void;
}) {
  const fyi = lane === "fyi" && row.group === "new-results";
  const quiet = (row.group === "idle" && !waiting) || fyi;
  // Something unread is left there, or came since: it only belongs further down, and looks as unread as it is.
  const dealtWith = isDealtWith({ row, moved });
  // Put off: dealt with, but not done, so no check.
  const done = dealtWith && reason?.symbol !== "clock";
  // With nothing to do now, its words are as quiet as the other rows' news.
  const asks = !!step && !!lane && listSectionOf(lane) !== "else" && !dealtWith;
  const home = look === "home";
  // Folded away above, it opens where it belongs now, so the rows under it don't jump.
  const landing = useRef(false);
  if (moved || onLater) landing.current = moved === "leaving";
  const motion = moved === "leaving" ? "thread-row-leaving" : landing.current ? "thread-row-landing" : "";
  const longPress = useLongPress(onOpenMenu);
  // Only what waits for the user is counted; work going on shows in the ring (Jiayi, Nov 23).
  // Its number explains itself on hover, except where it is a button: then the button says both.
  const meanings = countMeanings(row.counts);
  const dots = (
    <StatusCountDots counts={{ ...row.counts, running: 0, unreadIsFyi: fyi }} {...(onOpenSecond ? {} : { meanings })} />
  );
  const counts: ReactNode = onOpenSecond ? (
    <span
      role="button"
      tabIndex={0}
      title={`${meanings.permission}. Go to the next one`}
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
      className={`group/row w-full rounded-lg px-2 text-left transition-[background-color,opacity] duration-200 cursor-pointer ${home ? "py-2" : "py-1.5"} ${
        current ? "bg-cc-active" : "hover:bg-cc-hover"
      } ${dealtWith ? "opacity-55" : ""} ${motion}`}
      aria-current={current ? "page" : undefined}
      data-moved={moved}
      data-testid="threads-mode-row"
      data-thread-key={row.threadKey}
      data-group={row.group}
      data-waiting={waiting ? "true" : undefined}
      data-ui-item={row.session ? `session:${row.leader.leader.id}` : row.threadKey}
      data-ui-kind={lane ? `${lane}:${row.group}` : row.group}
    >
      <div className="flex min-w-0 items-center gap-2">
        {/* Home leaves the status mark out: a bare ring where the portrait was read as a picture
            that failed to load (Jiayi, Dec 21). What waits has its lane and counts, what runs says
            its phase at the right. */}
        {!home ? <ThreadStatusPortrait row={row} fyi={fyi} /> : !row.questId && !row.session && <PlainThreadMark />}
        {home && row.tab?.sideQuestOf && (
          <span className="-mr-1 inline-flex shrink-0 text-cc-muted">
            <SideQuestIcon sideQuestOf={{ leaderId: row.leader.leader.id, threadKey: row.tab.sideQuestOf }} />
          </span>
        )}
        {/* On Home a quest's number leads, so a quest can be found by it (Jiayi, Dec 20). */}
        {home && row.questId && (
          <span className="-mr-0.5 shrink-0 font-mono-code text-[12px] text-cc-muted" data-testid="home-row-quest">
            {row.questId}
          </span>
        )}
        <span
          className={`min-w-0 flex-1 truncate transition-colors duration-200 ${home ? "text-[14px]" : "text-[13px]"} ${quiet ? "text-cc-muted" : "text-cc-fg"}`}
        >
          {row.title}
        </span>
        {home && <HomeRowDetails row={row} />}
        {viewedAt !== undefined && (
          <span className="shrink-0 text-[10.5px] tabular-nums text-cc-muted" title="When you last viewed it">
            {timeAgo(viewedAt).replace(/ ago$/, "")}
          </span>
        )}
        {counts}
      </div>
      {/* The update starts at the row's left edge, its mark centred under the portrait, so the
          words get the row's width (Jiayi, Nov 3). */}
      <div className={`mt-0.5 flex min-w-0 items-center gap-2 text-cc-muted ${home ? "text-[12.5px]" : "text-[11px]"}`}>
        <span className={`flex shrink-0 ${home ? "w-4" : "w-5 justify-center"}`}>
          {done ? (
            <DoneMark />
          ) : reason?.symbol && reason.symbol !== "none" ? (
            <StateMark reason={reason} />
          ) : step ? (
            kind ? (
              <StepKindIcon kind={kind} />
            ) : (
              <StepMarker />
            )
          ) : (
            line && <UpdateMarker waiting={line.waiting} />
          )}
        </span>
        {reason && !reason.symbol && !done && <ReasonPill reason={reason} />}
        <span className={`min-w-0 flex-1 truncate ${asks ? "text-cc-fg/80" : ""}`} data-testid="threads-mode-line">
          {step ?? line?.text ?? row.label ?? (row.activityAt ? `Updated ${timeAgo(row.activityAt)}` : "")}
        </span>
        {onLater && <LaterButton onLater={onLater} shown={laterShown} />}
      </div>
    </button>
  );
}

/**
 * What a Home row shows at the right of its first line (two lines, Jiayi's pick of two real builds
 * on Dec 20 over a third line): a running thread's phase in words on every width ("Working" when it
 * has none, Jiayi's pick on Dec 21), and on wide screens its worker and when the user last dealt
 * with the thread. Its hover card has the rest.
 */
function HomeRowDetails({ row }: { row: ThreadRow }) {
  const running = ringGroupOf(row) === "in-progress";
  const working = row.tab && !row.tab.completed && row.counts.running > 0 ? row.tab : null;
  const stage = working ? questStage(row) : null;
  const worker = working ? working.workerSessionNum : null;
  const time = row.at || row.activityAt;
  return (
    <span
      className={`${running ? "flex" : "hidden"} shrink-0 items-center gap-2 pl-2 text-[11.5px] tabular-nums text-cc-muted @xl:flex`}
      data-testid="home-row-details"
    >
      {stage ? (
        <span
          style={stage.color ? { color: stage.color } : undefined}
          title="The step this quest is on: agents are working on it"
          data-testid="home-row-phase"
        >
          {stage.label}
        </span>
      ) : (
        running && (
          <span className="text-cc-success" title="Agents are working here" data-testid="home-row-phase">
            Working
          </span>
        )
      )}
      {worker != null && <span className="hidden font-mono-code @xl:inline">#{worker}</span>}
      {time > 0 && <span className="hidden @xl:inline">{timeAgo(time)}</span>}
    </span>
  );
}

const PLAIN_THREAD_MEANING = "A plain thread: a conversation without a quest";

/** A plain thread's mark, where a quest's number would be. */
function PlainThreadMark() {
  return (
    <span
      className="flex shrink-0 text-cc-muted"
      role="img"
      aria-label="Thread"
      title={PLAIN_THREAD_MEANING}
      data-testid="home-row-thread-mark"
    >
      <NewThreadIcon className="h-3.5 w-3.5" />
    </span>
  );
}

/** The system asks for less motion: rows move at once. */
function prefersReducedMotion(): boolean {
  return !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

/** What the user dealt with here is done; the row stays while it is open or the list is in use (`useOpenRowHeld`). */
export const DONE_MEANING = "Dealt with. It moves to Other when you open something else.";

function DoneMark() {
  return (
    <span className="flex shrink-0 self-center" title={DONE_MEANING} data-testid="threads-mode-done">
      <CheckIcon label="Dealt with" />
    </span>
  );
}

function CheckIcon({ label }: { label?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      className="h-3.5 w-3.5 shrink-0 text-cc-muted"
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
    >
      <path
        d="M3.5 8.5 6.5 11.5 12.5 4.5"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** A quiet row's state as a symbol, where its step's kind would be: the words are in its tooltip and menu. */
function StateMark({ reason }: { reason: AttentionReason }) {
  if (reason.symbol === "news") {
    return (
      <span
        className="flex"
        title={`${reason.text}: ${reason.meaning}`}
        data-testid="threads-mode-state"
        data-symbol="news"
      >
        <UpdateMarker />
      </span>
    );
  }
  return (
    <span
      className="flex h-3.5 w-3.5 shrink-0 items-center justify-center self-center text-cc-muted"
      role="img"
      aria-label={reason.text}
      title={`${reason.text}: ${reason.meaning}`}
      data-testid="threads-mode-state"
      data-symbol={reason.symbol}
    >
      {reason.symbol === "working" ? (
        <span className="h-1.5 w-1.5 rounded-full bg-cc-success" />
      ) : reason.symbol === "clock" ? (
        <ClockIcon />
      ) : (
        <svg viewBox="0 0 16 16" fill="currentColor" className="h-3.5 w-3.5" aria-hidden="true">
          <circle cx="3.5" cy="8" r="1.2" />
          <circle cx="8" cy="8" r="1.2" />
          <circle cx="12.5" cy="8" r="1.2" />
        </svg>
      )}
    </span>
  );
}

/** Why a row sits where it is: amber when something is held up, quiet for the groups of Other. */
function ReasonPill({ reason }: { reason: AttentionReason }) {
  const tone =
    reason.tone === "quiet"
      ? "border border-cc-border text-cc-muted"
      : reason.tone === "urgent"
        ? "bg-cc-error/15 text-cc-error"
        : "bg-cc-warning/15 text-cc-warning";
  return (
    <span
      className={`max-w-[60%] shrink-0 truncate rounded px-1 text-[10px] font-medium leading-[15px] ${tone}`}
      title={reason.meaning}
      data-testid="threads-mode-reason"
      data-tone={reason.tone}
    >
      {reason.text}
    </span>
  );
}

/**
 * Later, at the end of a waiting row's second line: on hover, or always once the user has looked at
 * the ask and left it. A span acting as a button, since the row itself is one.
 */
function LaterButton({ onLater, shown }: { onLater: (x: number, y: number) => void; shown: boolean }) {
  const open = (target: HTMLElement) => {
    const rect = target.getBoundingClientRect();
    onLater(rect.left, rect.bottom);
  };
  return (
    <span
      role="button"
      tabIndex={0}
      title="Put this off: until something new arrives, or until a time"
      // On touch it is larger, and its tap area reaches past its border sideways and down to the
      // row's bottom edge, at the row's right end where the right thumb is, without moving the row.
      // Never up into the first line (its "next question here" count) or down into the next row.
      className={`relative -my-0.5 shrink-0 rounded-md border border-cc-border px-1.5 text-[10.5px] leading-[16px] text-cc-muted hover:bg-cc-active hover:text-cc-fg pointer-coarse:px-2.5 pointer-coarse:text-[12px] pointer-coarse:leading-[18px] pointer-coarse:after:absolute pointer-coarse:after:-inset-x-2 pointer-coarse:after:top-0 pointer-coarse:after:-bottom-1 pointer-coarse:after:content-[''] ${
        shown ? "" : "hidden group-hover/row:inline-block group-focus-within/row:inline-block"
      }`}
      data-testid="threads-mode-later"
      onClick={(event) => {
        event.stopPropagation();
        open(event.currentTarget);
      }}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        event.stopPropagation();
        open(event.currentTarget);
      }}
    >
      Later
    </span>
  );
}

/** The mark before the assistant's next step: a small arrow, where the news line has its lines. */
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

/** The ring of a thread with only FYI to read: still blue, paler than one worth reading. */
const FYI_RING = "ring-2 ring-blue-500/30";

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
 * that is no leader's gets the picture `SessionPortrait` finds for it.
 */
function ThreadStatusPortrait({ row, fyi }: { row: ThreadRow; fyi: boolean }) {
  const ring = ringGroupOf(row);
  const ringClass = fyi && ring === "new-results" ? FYI_RING : GROUP_RING[ring];
  const badge = !row.questId && !row.session && (
    <span className="flex translate-x-1 translate-y-1 rounded-full bg-cc-bg p-px" title={PLAIN_THREAD_MEANING}>
      <NewThreadIcon className="h-2.5 w-2.5 text-cc-primary" />
    </span>
  );
  return (
    <span className="flex shrink-0" title={RING_MEANING[ring]}>
      <SessionPortrait
        session={row.leader.leader}
        size="sm"
        statusRing={{ className: ringClass, status: ring }}
        cornerBadge={badge || undefined}
        testId="threads-mode-row-status"
      />
    </span>
  );
}
