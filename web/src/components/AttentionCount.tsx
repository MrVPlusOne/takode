import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type RefObject,
} from "react";
import { useShallow } from "zustand/react/shallow";
import { useDesktopShellLayout } from "../hooks/useDesktopShellLayout.js";
import { useGlobalNeedsInputEntries } from "../hooks/useGlobalNeedsInputEntries.js";
import { useNextAttention } from "../hooks/useNextAttention.js";
import { useOutsidePress } from "../hooks/useOutsidePress.js";
import { getShortcutTitle } from "../shortcuts.js";
import { useStore } from "../store.js";
import { useAttentionCue } from "../utils/attention-cue.js";
import { attentionThreadCount, attentionThreadOwners, type AttentionThreadCount } from "../utils/attention-threads.js";
import { resolveLeaderThreadTabsProjection } from "../utils/leader-thread-tabs-resolver.js";
import { collectThreadReminders } from "../utils/next-attention.js";
import { setRememberedFolded } from "../utils/remembered-folds.js";
import { ATTENTION_LIST_HASH, ATTENTION_OPEN_EVENT } from "../utils/routing.js";
import { buildSidebarVisibleSessions } from "../utils/sidebar-visible-sessions.js";
import { useYourMoves } from "../utils/your-move.js";
import { BellIcon, attentionTone } from "./AttentionKind.js";
import { createPortal } from "./conversation-portal.js";
import { useNotifyMeSummary } from "./NotifyMe.js";
import { useSplitWidth } from "./SplitHandle.js";
import { useThreadsModeData } from "./sidebar-threads/SidebarThreadsMode.js";
import { ThreadsList } from "./sidebar-threads/ThreadsList.js";

/*
 * The attention count: the bell and one number in one colour, joined to ≡ on desktop (Jiayi,
 * Dec 19), that drops the
 * Threads list down as a card right under it, alone (no search, lock, view switch or other panel
 * parts). The sessions panel itself never changes, so closing the card has nothing to put back. It
 * sits where the list drops: beside ≡ while the desktop panel is closed or folded to its top row, in
 * the panel's view row while the panel shows Spaces or Recent, and at the top bar's right on phones.
 * While the docked panel already shows Threads there is no count: the list is on screen.
 */

/** Dispatched by the "Next Item Across Sessions" keyboard shortcut. */
export const ATTENTION_NEXT_EVENT = "takode:attention-next";

/** The Threads view's folded-group ID (`StackedPanes`), which a reminder link unfolds. */
const THREADS_GROUP_FOLD = "stack:sidebar-threads:threads";

/** Where the count is: none while the docked panel shows the Threads list. */
export type ThreadsCountPlace = "top-bar" | "view-row" | "none";

/** Where the count is for this layout and panel state. */
export function threadsCountPlace(state: {
  desktop: boolean;
  sidebarOpen: boolean;
  sidebarLocked: boolean;
  sidebarViewMode: string;
}): ThreadsCountPlace {
  if (!state.desktop || !state.sidebarOpen || !state.sidebarLocked) return "top-bar";
  return state.sidebarViewMode === "threads" ? "none" : "view-row";
}

export function useThreadsCountPlace(): ThreadsCountPlace {
  const desktop = useDesktopShellLayout();
  return useStore((s) =>
    threadsCountPlace({
      desktop,
      sidebarOpen: s.sidebarOpen,
      sidebarLocked: s.sidebarLocked,
      sidebarViewMode: s.sidebarViewMode,
    }),
  );
}

// Whether the card is open: one card, whichever count shows it; local to this window.
let dropdownOpen = false;
const dropdownListeners = new Set<() => void>();
export function setThreadsDropdownOpen(open: boolean): void {
  if (dropdownOpen === open) return;
  dropdownOpen = open;
  for (const listener of dropdownListeners) listener();
}
function subscribeDropdown(listener: () => void): () => void {
  dropdownListeners.add(listener);
  return () => dropdownListeners.delete(listener);
}
export function useThreadsDropdownOpen(): boolean {
  return useSyncExternalStore(subscribeDropdown, () => dropdownOpen);
}

/** The leaders' quest threads, as the count and the list both map items to threads. */
function useStoreThreadOwners() {
  const source = useStore(
    useShallow((s) => ({
      sdkSessions: s.sdkSessions,
      syncedProjectionValues: s.syncedProjectionValues,
      syncedProjectionKeys: s.syncedProjectionKeys,
    })),
  );
  return useMemo(
    () =>
      attentionThreadOwners(
        source.sdkSessions
          .filter((session) => session.isOrchestrator && !session.archived)
          .map((session) => ({
            leaderId: session.sessionId,
            tabs: resolveLeaderThreadTabsProjection(source, session.sessionId).value?.tabs ?? [],
          })),
      ),
    [source],
  );
}

/** What the count shows, and the cues a new question or result plays. */
export interface ThreadsCountState {
  count: AttentionThreadCount | null;
  /** Something is muted, snoozed or tracked: with nothing else, a quiet bell without a number. */
  backlog: boolean;
  questionCue: number;
  countCue: number;
}

export function useThreadsCount(): ThreadsCountState {
  const { byType } = useNextAttention();
  const owners = useStoreThreadOwners();
  const count = useMemo(() => attentionThreadCount(byType, owners), [byType, owners]);
  const { mutedEntries } = useGlobalNeedsInputEntries();
  const notifyMe = useNotifyMeSummary();
  const reminders = useStore((s) => collectThreadReminders(s).length);
  const { snoozed } = useYourMoves();
  const backlog = mutedEntries.length > 0 || notifyMe.tracked > notifyMe.pending || reminders > 0 || snoozed.length > 0;
  // Something new plays a brief cue (Jiayi, Nov 3): a new question rings the bell; more results pop
  // the number. A thread becoming the user's move counts but stays quiet.
  const newestAt = (items: readonly { timestamp: number }[]) => Math.max(0, ...items.map((item) => item.timestamp));
  const questions = byType.filter((item) => item.kind === "needs-input");
  const questionCue = useAttentionCue(count?.questionThreads ?? 0, newestAt(questions));
  const countCue = useAttentionCue(count?.count ?? 0, newestAt(byType.filter((item) => item.kind !== "your-move")));
  return { count, backlog, questionCue, countCue: count?.kind === "needs-input" ? 0 : countCue };
}

/** The count's accessible name: what the number counts. */
function countLabel(count: AttentionThreadCount | null): string {
  if (!count) return "Threads: nothing waits on you";
  const threads = (n: number) => `${n} ${n === 1 ? "thread" : "threads"}`;
  if (count.kind === "needs-input") {
    const rest = count.threads - count.questionThreads;
    return `Threads: ${threads(count.questionThreads)} with a question${rest > 0 ? `, ${rest} more waiting` : ""}`;
  }
  return `Threads: ${threads(count.count)} waiting on you`;
}

/**
 * The ≡ button that shows and hides the sessions panel, with the count joined to it while the count's
 * place is the top bar on desktop (the panel closed or folded to its top row). ≡ keeps its one job.
 */
export function SidebarMenuGroup({ compact = false }: { compact?: boolean }) {
  const desktop = useDesktopShellLayout();
  const place = useThreadsCountPlace();
  return desktop && place === "top-bar" ? <MenuWithCount /> : <SidebarMenuButton compact={compact} />;
}

function MenuWithCount() {
  const state = useThreadsCount();
  const groupRef = useRef<HTMLDivElement>(null);
  // An open card stays when its last waiting thread clears, and says so.
  const open = useThreadsDropdownOpen();
  if (!state.count && !state.backlog && !open) return <SidebarMenuButton />;
  return (
    <div
      ref={groupRef}
      role="group"
      aria-label="Sessions panel and threads"
      className="flex shrink-0 items-center divide-x divide-cc-border/60 rounded-lg border border-cc-border/70 bg-cc-card/60"
      data-testid="threads-count-group"
    >
      <SidebarMenuButton cell />
      <ThreadsCountControl state={state} anchorRef={groupRef} place="top-bar" cell />
    </div>
  );
}

function SidebarMenuButton({ compact = false, cell = false }: { compact?: boolean; cell?: boolean }) {
  const sidebarOpen = useStore((s) => s.sidebarOpen);
  const shortcutSettings = useStore((s) => s.shortcutSettings);
  const shortcutPlatform = typeof navigator === "undefined" ? undefined : navigator.platform;
  return (
    <button
      data-testid="topbar-sidebar-toggle"
      onClick={() => useStore.getState().setSidebarOpen(!sidebarOpen)}
      className={
        cell
          ? `${CELL_CLASS} w-8 text-cc-muted`
          : `flex items-center justify-center rounded-lg text-cc-muted hover:text-cc-fg hover:bg-cc-hover transition-colors cursor-pointer ${
              compact ? "w-9 h-9 shrink-0" : "w-7 h-7"
            }`
      }
      title={getShortcutTitle("Toggle sidebar", shortcutSettings, "toggle_sidebar", shortcutPlatform)}
    >
      <svg viewBox="0 0 20 20" fill="currentColor" className="w-4 h-4">
        <path
          fillRule="evenodd"
          d="M3 5a1 1 0 011-1h12a1 1 0 110 2H4a1 1 0 01-1-1zM3 10a1 1 0 011-1h12a1 1 0 110 2H4a1 1 0 01-1-1zM3 15a1 1 0 011-1h12a1 1 0 110 2H4a1 1 0 01-1-1z"
          clipRule="evenodd"
        />
      </svg>
    </button>
  );
}

const CELL_CLASS =
  "flex h-7 items-center justify-center transition-colors first:rounded-l-[7px] last:rounded-r-[7px] cursor-pointer hover:bg-cc-hover hover:text-cc-fg";

/**
 * The count on its own: at the phone top bar's right, and in the desktop panel's view row while it
 * shows Spaces or Recent. Nothing while its place is elsewhere (on desktop the top bar's count is
 * joined to ≡, `SidebarMenuGroup`).
 */
export function ThreadsCountButton({ place, compact = false }: { place: "top-bar" | "view-row"; compact?: boolean }) {
  const current = useThreadsCountPlace();
  const desktop = useDesktopShellLayout();
  if (current !== place || (place === "top-bar" && desktop)) return null;
  return <StandaloneCount place={place} compact={compact} />;
}

function StandaloneCount({ place, compact }: { place: "top-bar" | "view-row"; compact: boolean }) {
  const state = useThreadsCount();
  const anchorRef = useRef<HTMLDivElement>(null);
  const open = useThreadsDropdownOpen();
  if (!state.count && !state.backlog && !open) return null;
  return (
    <div ref={anchorRef} className="flex shrink-0 items-center">
      <ThreadsCountControl state={state} anchorRef={anchorRef} place={place} compact={compact} />
    </div>
  );
}

/** The count button and, while open, its card. */
function ThreadsCountControl({
  state,
  anchorRef,
  place,
  compact = false,
  cell = false,
}: {
  state: ThreadsCountState;
  anchorRef: RefObject<HTMLElement | null>;
  place: "top-bar" | "view-row";
  compact?: boolean;
  /** A cell of the group joined to ≡. */
  cell?: boolean;
}) {
  const open = useThreadsDropdownOpen();
  const buttonRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <AttentionCountButton
        buttonRef={buttonRef}
        state={state}
        open={open}
        compact={compact}
        cell={cell}
        onClick={() => setThreadsDropdownOpen(!open)}
      />
      {open && <ThreadsDropdown anchorRef={anchorRef} trigger={buttonRef} place={place} />}
    </>
  );
}

/**
 * The count's look, separate so the Playground can show its states: the attention bell and one
 * number, both in one colour (amber while a question waits, red for an urgent answer, blue for
 * results, the plain text colour for a Your move), or the bell alone, quiet, when only muted, snoozed
 * or tracked things remain. The bell keeps it recognisable as the attention bell it replaced (Jiayi,
 * Dec 19: a bare number says nothing, least of all to someone who knew the old bell). `cell`: the
 * half of the control joined to ≡; otherwise a square of its own, as the phone's top bar buttons.
 */
export function AttentionCountButton({
  buttonRef,
  state: { count, questionCue, countCue },
  open,
  compact = false,
  cell = false,
  onClick,
}: {
  buttonRef?: RefObject<HTMLButtonElement | null>;
  state: Pick<ThreadsCountState, "count" | "questionCue" | "countCue">;
  open: boolean;
  compact?: boolean;
  cell?: boolean;
  onClick?: () => void;
}) {
  const tone = count ? attentionTone(count.kind).text : "text-cc-muted";
  const content = (
    <>
      <span
        key={`bell:${questionCue}`}
        className="cc-cue-bell inline-flex"
        data-cue={count?.kind === "needs-input" && questionCue > 0 ? "" : undefined}
      >
        <BellIcon className={compact ? "h-4 w-4" : "h-3.5 w-3.5"} />
      </span>
      {count && (
        <span key={`count:${countCue}`} className="cc-cue-pill tabular-nums" data-cue={countCue > 0 ? "" : undefined}>
          {count.count}
        </span>
      )}
    </>
  );
  const common = {
    ref: buttonRef,
    type: "button" as const,
    onClick,
    "data-testid": "attention-list-button",
    "aria-label": countLabel(count),
    "aria-expanded": open,
    "aria-haspopup": "dialog" as const,
    title: open ? "Close the list of threads" : "Threads that need you",
  };
  const size = compact ? "h-9 min-w-9 px-2 text-[13px]" : "h-7 min-w-8 px-2 text-[12px]";
  if (cell) {
    return (
      <button
        {...common}
        className={`${CELL_CLASS} gap-1 px-2 text-[12px] font-medium ${tone} ${open ? "bg-cc-active" : ""}`}
      >
        {content}
      </button>
    );
  }
  return (
    <button
      {...common}
      className={`inline-flex shrink-0 items-center justify-center gap-1 rounded-lg border font-medium transition-colors cursor-pointer ${tone} ${
        open ? "border-cc-primary/50 bg-cc-primary/12" : "border-cc-border bg-cc-hover/40 hover:bg-cc-hover"
      } ${size}`}
    >
      {content}
    </button>
  );
}

/**
 * The Threads list as a card under the count. Desktop: as wide as the sessions panel (at least
 * 300 px) and down to the window's foot, from the count beside ≡, or over the panel's own list from
 * its view row. Phone: the full width under the top bar, up to three quarters of the screen. Rows
 * hold still while it is open. A pick opens the thread and closes it; a press outside, Escape, the
 * phone's back gesture or the count again close it; Mute or Not now keep it open.
 */
function ThreadsDropdown({
  anchorRef,
  trigger,
  place,
}: {
  anchorRef: RefObject<HTMLElement | null>;
  trigger: RefObject<HTMLElement | null>;
  place: "top-bar" | "view-row";
}) {
  const desktop = useDesktopShellLayout();
  const cardRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setThreadsDropdownOpen(false), []);
  const panelWidth = useSplitWidth("sidebar", { defaultWidth: 260, min: 200, max: 480 }).width;
  const [style, setStyle] = useState<CSSProperties>({ visibility: "hidden" });
  useLayoutEffect(() => {
    const place_ = () => setStyle(dropdownPosition(anchorRef.current, place, desktop, panelWidth));
    place_();
    window.addEventListener("resize", place_);
    return () => window.removeEventListener("resize", place_);
  }, [anchorRef, place, desktop, panelWidth]);
  const leave = useBackStep(!desktop, close);
  // Its row menus and hover cards open in their own layers; using them keeps the card open.
  useOutsidePress([cardRef, trigger, "[data-context-menu]", "[data-testid='thread-hover-card']"], close);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [close]);
  const currentSessionId = useStore((s) => s.currentSessionId);
  const nodes = useRecentSessionNodes();
  const data = useThreadsModeData(nodes, true);
  return createPortal(
    <div
      ref={cardRef}
      role="dialog"
      aria-label="Threads"
      data-testid="threads-dropdown"
      data-place={desktop ? place : "phone"}
      style={style}
      className="fixed z-50 flex flex-col overflow-hidden rounded-xl border border-cc-border bg-cc-sidebar shadow-[0_18px_45px_rgba(0,0,0,0.28)] font-sans-ui"
    >
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5">
        <ThreadsList
          variant="card"
          leaders={data.leaders}
          currentSessionId={currentSessionId}
          onOpened={close}
          onPick={(go) => leave(go)}
        />
      </div>
    </div>,
    document.body,
  );
}

/** Where the card goes (see `ThreadsDropdown`). */
function dropdownPosition(
  anchor: HTMLElement | null,
  place: "top-bar" | "view-row",
  desktop: boolean,
  panelWidth: number,
): CSSProperties {
  if (!anchor) return { visibility: "hidden" };
  const box = anchor.getBoundingClientRect();
  const gap = 6;
  if (!desktop) {
    const bar = anchor.closest("header")?.getBoundingClientRect() ?? box;
    const top = bar.bottom + 4;
    return { top, left: 8, right: 8, maxHeight: Math.min(window.innerHeight * 0.75, window.innerHeight - top - 8) };
  }
  if (place === "view-row") {
    const panel = anchor.closest("aside")?.getBoundingClientRect();
    const row = anchor.parentElement?.getBoundingClientRect() ?? box;
    const top = row.bottom + 2;
    const left = (panel?.left ?? box.left) + 8;
    const width = (panel?.width ?? panelWidth) - 16;
    return { top, left, width, maxHeight: window.innerHeight - top - 8 };
  }
  const top = box.bottom + gap;
  const width = Math.min(Math.max(300, panelWidth), window.innerWidth - 16);
  const left = Math.max(8, Math.min(box.left, window.innerWidth - width - 8));
  return { top, left, width, maxHeight: window.innerHeight - top - 8 };
}

/** Every session card, newest interaction first, as the sessions panel's Recent and Threads views list them. */
function useRecentSessionNodes() {
  const source = useStore(
    useShallow((s) => ({
      sdkSessions: s.sdkSessions,
      treeGroups: s.treeGroups,
      treeAssignments: s.treeAssignments,
      treeNodeOrder: s.treeNodeOrder,
      collapsedTreeGroups: s.collapsedTreeGroups,
      expandedHerdNodes: s.expandedHerdNodes,
      sessionAttention: s.sessionAttention,
      sessionSortMode: s.sessionSortMode,
    })),
  );
  return useMemo(() => buildSidebarVisibleSessions({ ...source, sidebarViewMode: "threads" }).recentNodes, [source]);
}

const BACK_STEP_KEY = "takodeThreadsDropdown";

/**
 * On phones, the open card's own back step, so the back gesture closes it instead of leaving the
 * page. Returns how to leave for a pick: the step is removed first and the pick's navigation runs
 * once it is gone, so no dead back step is left behind. Without a step (desktop) a pick just runs.
 */
function useBackStep(active: boolean, onBack: () => void): (then: () => void) => void {
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;
  const step = useRef<{ token: string; then: (() => void) | null } | null>(null);
  // Added only once mounted: development's StrictMode runs mount effects twice.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const live = active && mounted;
  useEffect(() => {
    if (!live) return;
    const token = `${Date.now()}-${Math.random()}`;
    const record = () =>
      (history.state && typeof history.state === "object" ? history.state : {}) as Record<string, unknown>;
    history.pushState({ ...record(), [BACK_STEP_KEY]: token }, "", location.href);
    step.current = { token, then: null };
    const onPop = () => {
      const current = step.current;
      if (!current || record()[BACK_STEP_KEY] === token) return;
      step.current = null;
      current.then?.();
      onBackRef.current();
    };
    window.addEventListener("popstate", onPop);
    return () => {
      window.removeEventListener("popstate", onPop);
      if (step.current && record()[BACK_STEP_KEY] === token) {
        step.current = null;
        history.back();
      }
    };
  }, [live]);
  return useCallback((then: () => void) => {
    const current = step.current;
    if (!current) {
      then();
      onBackRef.current();
      return;
    }
    current.then = then;
    history.back();
  }, []);
}

/**
 * The folded Threads group's header number: what the count would show, so folding the docked list
 * never hides that something waits.
 */
export function AttentionCountMeta() {
  const { count } = useThreadsCount();
  if (!count) return null;
  return (
    <span
      className={`ml-1 tabular-nums font-medium ${attentionTone(count.kind).text}`}
      aria-label={countLabel(count)}
      data-testid="threads-group-count"
    >
      {count.count}
    </span>
  );
}

/**
 * Always mounted (the count can be hidden): the "Next Item Across Sessions" shortcut, which walks the
 * attention order without opening the list, and a phone reminder's "open the list" link, which opens
 * the card, or with the Threads list docked unfolds it and scrolls to its first waiting row.
 */
export function AttentionShortcuts() {
  const { goNext } = useNextAttention();
  const place = useThreadsCountPlace();
  const placeRef = useRef(place);
  placeRef.current = place;
  useEffect(() => {
    window.addEventListener(ATTENTION_NEXT_EVENT, goNext);
    return () => window.removeEventListener(ATTENTION_NEXT_EVENT, goNext);
  }, [goNext]);
  // A card left open when its count moves (the panel opened or switched view) closes.
  useEffect(() => setThreadsDropdownOpen(false), [place]);
  useEffect(() => {
    const show = () => {
      if (placeRef.current !== "none") return setThreadsDropdownOpen(true);
      setRememberedFolded(THREADS_GROUP_FOLD, false);
      requestAnimationFrame(() =>
        document
          .querySelector("[data-testid='threads-mode-threads'] [data-testid='threads-mode-row'][data-waiting='true']")
          ?.scrollIntoView({ block: "nearest" }),
      );
    };
    // A cold start lands on the hash, a running app gets the event.
    if (window.location.hash === ATTENTION_LIST_HASH) {
      window.history.replaceState(window.history.state, "", "#/");
      show();
    }
    window.addEventListener(ATTENTION_OPEN_EVENT, show);
    return () => window.removeEventListener(ATTENTION_OPEN_EVENT, show);
  }, []);
  return null;
}
