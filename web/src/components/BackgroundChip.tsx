import { useState, useEffect, useCallback, useRef, type ReactNode } from "react";
import { createPortal } from "./conversation-portal.js";
import { useOutsidePress } from "../hooks/useOutsidePress.js";
import { usePendingAction } from "../hooks/usePendingAction.js";
import { useStore } from "../store.js";
import { api } from "../api.js";
import type { SessionTimer } from "../types.js";
import type { SessionWait } from "../../shared/session-waits.js";
import { WaitKindIcon, waitKindLabel } from "./WaitKindIcon.js";
import { LiveDurationBadge, type CodexTerminalEntry, type LiveSubagentEntry } from "./MessageFeedLiveActivity.js";
import { useIsLeaderSession } from "./PeerLeaderMessage.js";
import { useSecondaryFeed } from "./secondary-feed.js";
import { ToolIcon } from "./ToolBlock.js";
import { compareTimersForDisplay } from "../../shared/timer-events.js";
import { isAllThreadsKey, MAIN_THREAD_KEY, threadViewShows } from "../utils/thread-projection.js";
import { formatWaitingSince, nextCheckLabel, TimerWaitDetails } from "./TimerWaitDetails.js";

const EMPTY_TIMERS: SessionTimer[] = [];
const EMPTY_WAITS: SessionWait[] = [];

/** Format an epoch timestamp as a consistent countdown from now.
 *  < 1 hour: M:SS (e.g., "1:30", "0:45", "12:05")
 *  >= 1 hour: Xh Ym (e.g., "2h 15m", "1h 0m") */
function formatRelativeTime(epochMs: number): string {
  const diffMs = epochMs - Date.now();
  if (diffMs <= 0) return "firing...";
  const totalSeconds = Math.ceil(diffMs / 1_000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) return `${minutes}:${String(seconds).padStart(2, "0")}`;
  const hours = Math.floor(minutes / 60);
  const remainMins = minutes % 60;
  return `${hours}h ${remainMins}m`;
}

/** How long a background job has run: "45s", "12m", "1h 5m", "2d". */
function formatElapsed(startedAt: number): string {
  const totalSeconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1_000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  if (hours < 24) return `${hours}h ${totalMinutes % 60}m`;
  return `${Math.floor(hours / 24)}d`;
}

// ─── Shared hooks ────────────────────────────────────────────────────────────

/**
 * What the chip and its list show: the session's timers (event waits, then soonest first), and the
 * waits the server reports (the user's answer, background jobs, a landing run, lease queues), in
 * their display order. AI councils are left out: each has a card in its own thread. In a leader's
 * thread only that thread's timers show; Main holds the waits and timers that belong to no thread.
 * Re-renders every second while anything is listed, so countdowns and job run times stay current.
 */
function useSessionWaiting(sessionId: string, threadKey: string) {
  // A conversation in the side column leaves the session's waits to the main view.
  const secondary = useSecondaryFeed();
  const leaderThreadKey = useIsLeaderSession(sessionId) ? threadKey : undefined;
  const allTimers = useStore((s) => s.sessionTimers?.get(sessionId) ?? EMPTY_TIMERS);
  const allWaits = useStore(
    (s) => s.sdkSessions.find((session) => session.sessionId === sessionId)?.waits ?? EMPTY_WAITS,
  );
  const inView = (key: string) =>
    !secondary &&
    (leaderThreadKey === undefined || isAllThreadsKey(leaderThreadKey) || threadViewShows(leaderThreadKey, key));
  const timers = allTimers.filter((timer) => inView(timer.threadKey ?? MAIN_THREAD_KEY));
  const waits = inView(MAIN_THREAD_KEY)
    ? allWaits.filter((wait) => wait.kind !== "job" || !wait.councilId)
    : EMPTY_WAITS;

  const [, setTick] = useState(0);
  const listed = timers.length + waits.length;
  useEffect(() => {
    if (listed === 0) return;
    const interval = setInterval(() => setTick((t) => t + 1), 1_000);
    return () => clearInterval(interval);
  }, [listed]);

  return { timers: timers.sort(compareTimersForDisplay), waits };
}

// ─── Waiting list popover ────────────────────────────────────────────────────

function KindIcon({ kind }: { kind: SessionWait["kind"] | "timer" }) {
  return (
    <span className="shrink-0 pt-0.5 text-emerald-500" title={waitKindLabel(kind)}>
      <WaitKindIcon kind={kind} className="h-3.5 w-3.5" />
    </span>
  );
}

/** Title and detail line of one server-reported wait in the list. */
function waitRowText(wait: SessionWait): { title: string; detail: string } {
  if (wait.kind === "answer") return { title: `Your answer on ${wait.questId}`, detail: "User Checkpoint" };
  if (wait.kind === "job") {
    return {
      title: wait.description || "Background job",
      detail: `Background job · running ${formatElapsed(wait.startedAt)}`,
    };
  }
  if (wait.kind === "landing") return { title: "Landing run", detail: "The change is being landed" };
  return { title: wait.resource, detail: `#${wait.position} in line` };
}

function WaitRow({ wait }: { wait: SessionWait }) {
  const { title, detail } = waitRowText(wait);
  return (
    <div className="flex items-start gap-3 px-4 py-3" data-testid="waiting-row" data-wait-kind={wait.kind}>
      <KindIcon kind={wait.kind} />
      <div className="flex-1 min-w-0 space-y-0.5">
        <p className="text-[13px] font-medium text-cc-fg leading-snug break-words">{title}</p>
        <p className="text-[11px] text-cc-muted">{detail}</p>
      </div>
    </div>
  );
}

function TimerRow({ timer, sessionId }: { timer: SessionTimer; sessionId: string }) {
  const [expanded, setExpanded] = useState(false);
  const cancel = usePendingAction("Cancel failed.");
  const typeLabel =
    timer.type === "recurring"
      ? `every ${timer.originalSpec}`
      : timer.type === "at"
        ? `at ${timer.originalSpec}`
        : null;
  const descriptionLines = timer.description.split(/\r?\n/);
  const collapsedDescription = descriptionLines[0] ?? "";
  const canExpandDescription = descriptionLines.length > 1;
  const visibleDescription = expanded ? timer.description : collapsedDescription;

  return (
    <div
      className="flex items-start gap-3 px-4 py-3 group hover:bg-white/[0.03] transition-colors"
      data-testid="waiting-row"
      data-wait-kind="timer"
    >
      <KindIcon kind="timer" />
      <div className="flex-1 min-w-0 space-y-0.5">
        <p className="text-[13px] font-medium text-cc-fg leading-snug break-words">{timer.title}</p>
        {timer.description && (
          <div className="space-y-1">
            <p className="text-[12px] text-cc-fg/65 leading-snug break-words whitespace-pre-wrap">
              {visibleDescription}
            </p>
            {canExpandDescription && (
              <button
                onClick={() => setExpanded((value) => !value)}
                data-testid="background-timer-expand"
                className="text-[11px] text-cc-muted hover:text-cc-fg transition-colors cursor-pointer"
                aria-label={
                  expanded ? `Collapse timer ${timer.id} description` : `Expand timer ${timer.id} description`
                }
              >
                {expanded ? "Show less" : "Show more"}
              </button>
            )}
          </div>
        )}
        <TimerWaitDetails timer={timer} />
        <div className="flex items-center gap-2 text-[11px] text-cc-muted">
          <span className="font-mono">{timer.id}</span>
          {typeLabel && !timer.check && <span>{typeLabel}</span>}
          <span>
            {timer.nextFireAt === null
              ? formatWaitingSince(timer.createdAt)
              : timer.check
                ? nextCheckLabel(timer.nextFireAt, formatRelativeTime(timer.nextFireAt))
                : formatRelativeTime(timer.nextFireAt)}
          </span>
        </div>
      </div>
      <button
        onClick={() => void cancel.run(() => api.cancelTimer(sessionId, timer.id))}
        data-testid="background-timer-cancel"
        aria-busy={cancel.pending || undefined}
        className="text-cc-muted hover:text-red-400 opacity-0 pointer-coarse:opacity-100 group-hover:opacity-100 focus:opacity-100 aria-busy:opacity-100 transition-opacity shrink-0 text-xs pt-0.5 cursor-pointer"
        title={cancel.error ?? "Cancel timer"}
      >
        ✕
      </button>
    </div>
  );
}

/** What goes on in the turn itself: live terminals and sub-agents, each opening on a press. */
export interface LiveBackgroundWork {
  terminals: readonly CodexTerminalEntry[];
  subagents: readonly LiveSubagentEntry[];
  onSelectTerminal: (toolUseId: string) => void;
  onSelectSubagent: (taskToolUseId: string, turnId: string) => void;
  onDismissSubagent: (taskToolUseId: string, freshnessToken: string) => void;
}

const NO_LIVE_WORK: LiveBackgroundWork = {
  terminals: [],
  subagents: [],
  onSelectTerminal: () => {},
  onSelectSubagent: () => {},
  onDismissSubagent: () => {},
};

/** The list's `w-80`. */
const POPOVER_WIDTH_PX = 320;

/** A row of the list that opens what it names. */
function OpenRow({
  icon,
  title,
  detail,
  onOpen,
  end,
  testId,
}: {
  icon: ReactNode;
  title: string;
  detail: ReactNode;
  onOpen?: () => void;
  end?: ReactNode;
  testId: string;
}) {
  const words = (
    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
      <span className="break-words text-[13px] font-medium leading-snug text-cc-fg">{title}</span>
      <span className="text-[11px] text-cc-muted">{detail}</span>
    </span>
  );
  const rowClass = "flex min-w-0 flex-1 items-start gap-3 px-4 py-3 text-left";
  return (
    <div className="flex items-start" data-testid="background-row">
      {onOpen ? (
        <button
          type="button"
          onClick={onOpen}
          className={`${rowClass} cursor-pointer hover:bg-cc-hover/40`}
          data-testid={testId}
        >
          <span className="shrink-0 pt-0.5">{icon}</span>
          {words}
          <span aria-hidden="true" className="self-center text-cc-muted">
            ›
          </span>
        </button>
      ) : (
        <div className={rowClass}>
          <span className="shrink-0 pt-0.5">{icon}</span>
          {words}
        </div>
      )}
      {end}
    </div>
  );
}

/**
 * Lists everything going on without the user: the turn's live terminals and sub-agents, then what the
 * session waits on (the server-reported waits, in their order, then its timers with their cancel controls).
 */
export function BackgroundPopover({
  sessionId,
  threadKey = MAIN_THREAD_KEY,
  live = NO_LIVE_WORK,
  onClose,
  anchor,
}: {
  sessionId: string;
  /** The thread shown. */
  threadKey?: string;
  live?: LiveBackgroundWork;
  onClose: () => void;
  /** The chip that opens and closes this popover. Presses on it are left to its own toggle. */
  anchor?: HTMLElement | null;
}) {
  const { timers, waits } = useSessionWaiting(sessionId, threadKey);
  const popoverRef = useRef<HTMLDivElement>(null);
  const count = timers.length + waits.length + live.terminals.length + live.subagents.length;
  const heading = "In the background";
  const box = anchor?.getBoundingClientRect();
  const place = box
    ? {
        top: box.bottom + 8,
        // Under the chip's right edge, moved right where the list would leave a phone's screen.
        right: Math.max(8, Math.min(window.innerWidth - box.right, window.innerWidth - POPOVER_WIDTH_PX - 12)),
      }
    : { top: 56, right: 12 };
  const open = (go: () => void) => () => {
    onClose();
    go();
  };

  // Close on Escape — stop propagation so stacked handlers (search overlay, etc.) don't also fire.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("keydown", handler, { capture: true });
    return () => document.removeEventListener("keydown", handler, { capture: true });
  }, [onClose]);

  useOutsidePress([popoverRef, anchor], onClose);

  return createPortal(
    <div
      ref={popoverRef}
      style={place}
      className="fixed z-50 w-80 max-w-[calc(100vw-1.5rem)] max-h-[50vh] flex flex-col rounded-2xl border border-cc-border bg-cc-card/95 shadow-2xl backdrop-blur-xl overflow-hidden"
      role="dialog"
      aria-label={heading}
    >
      {/* Header */}
      <div className="flex items-center justify-between px-3 py-2.5 border-b border-cc-border/50 shrink-0">
        <h2 className="text-[13px] font-medium text-cc-fg">
          {heading}
          {count > 0 && <span className="ml-1.5 text-[11px] text-cc-muted font-normal">({count})</span>}
        </h2>
        <button
          onClick={onClose}
          data-testid="background-close"
          className="text-cc-muted hover:text-cc-fg transition-colors p-1 -mr-1 cursor-pointer"
          aria-label="Close"
        >
          <svg
            className="w-3.5 h-3.5"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          >
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>
      </div>

      <div className="overflow-y-auto flex-1 divide-y divide-cc-border/30">
        {count === 0 ? (
          <p className="px-4 py-8 text-center text-sm text-cc-muted">Nothing is going on</p>
        ) : (
          <>
            {live.terminals.map((terminal) => (
              <OpenRow
                key={terminal.toolUseId}
                icon={<ToolIcon type="terminal" />}
                title={terminal.preview || "Command"}
                detail={
                  <>
                    Command{" "}
                    <LiveDurationBadge
                      progressElapsedSeconds={terminal.progress?.elapsedSeconds}
                      startTimestamp={terminal.startTimestamp}
                      isComplete={false}
                    />
                  </>
                }
                onOpen={open(() => live.onSelectTerminal(terminal.toolUseId))}
                testId="codex-live-terminal-chip"
              />
            ))}
            {live.subagents.map((subagent) => (
              <OpenRow
                key={subagent.taskToolUseId}
                icon={<ToolIcon type="agent" />}
                title={subagent.label}
                detail={
                  <>
                    Sub-agent{" "}
                    <LiveDurationBadge
                      progressElapsedSeconds={subagent.progressElapsedSeconds}
                      startTimestamp={subagent.startTimestamp}
                      isComplete={false}
                    />
                  </>
                }
                onOpen={open(() => live.onSelectSubagent(subagent.taskToolUseId, subagent.turnId))}
                end={
                  <button
                    type="button"
                    onClick={() => live.onDismissSubagent(subagent.taskToolUseId, subagent.freshnessToken)}
                    data-testid="live-subagent-chip-dismiss"
                    className="shrink-0 cursor-pointer px-4 py-3 text-xs text-cc-muted hover:text-cc-fg"
                    aria-label={`Dismiss live subagent ${subagent.label}`}
                    title="Dismiss"
                  >
                    ✕
                  </button>
                }
                testId="live-subagent-chip"
              />
            ))}
            {waits.map((wait, index) => (
              <WaitRow key={`${wait.kind}-${index}`} wait={wait} />
            ))}
            {timers.map((timer) => (
              <TimerRow key={timer.id} timer={timer} sessionId={sessionId} />
            ))}
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}

// ─── The chip ────────────────────────────────────────────────────────────────

/**
 * What agents do without the user, as one small chip at the feed's top: an icon with how many timers, jobs,
 * commands and sub-agents go on. A press lists them under it. Chips at the feed's bottom are for the user to
 * act on or navigate with; the timer chip there covered the conversation and was pressed 3 times in two weeks
 * (Jiayi, Dec 24). What the running turn is doing shows under the newest message (`TurnLine`). Renders nothing
 * when nothing goes on.
 */
export function BackgroundChip({
  sessionId,
  threadKey = MAIN_THREAD_KEY,
  live = NO_LIVE_WORK,
}: {
  sessionId: string;
  threadKey?: string;
  live?: LiveBackgroundWork;
}) {
  const { timers, waits } = useSessionWaiting(sessionId, threadKey);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const chipRef = useRef<HTMLButtonElement>(null);
  const togglePopover = useCallback(() => setPopoverOpen((open) => !open), []);
  const closePopover = useCallback(() => setPopoverOpen(false), []);

  const liveCount = live.terminals.length + live.subagents.length;
  const count = timers.length + waits.length + liveCount;
  if (count === 0) return null;
  const kind = liveCount > 0 ? "job" : (waits[0]?.kind ?? "timer");
  const kinds = [
    [live.terminals.length, "command"],
    [live.subagents.length, "sub-agent"],
    [waits.length, "wait"],
    [timers.length, "timer"],
  ] as const;
  const listed = kinds.filter(([n]) => n > 0).map(([n, name]) => `${n} ${name}${n === 1 ? "" : "s"}`);
  const meaning = listed.join(", ");

  return (
    <>
      <button
        type="button"
        ref={chipRef}
        onClick={togglePopover}
        data-testid="background-chip"
        data-wait-kind={kind}
        aria-label={`In the background: ${meaning}`}
        aria-expanded={popoverOpen}
        title={`In the background: ${meaning}`}
        className="inline-flex h-5 shrink-0 cursor-pointer items-center gap-0.5 whitespace-nowrap rounded-full border border-cc-border/55 bg-cc-hover/20 px-1.5 text-[10px] tabular-nums text-cc-fg hover:bg-cc-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-cc-primary/70"
      >
        <WaitKindIcon kind={kind} className="h-3 w-3 shrink-0 text-cc-success" />
        {count}
      </button>

      {popoverOpen && (
        <BackgroundPopover
          sessionId={sessionId}
          threadKey={threadKey}
          live={live}
          onClose={closePopover}
          anchor={chipRef.current}
        />
      )}
    </>
  );
}
