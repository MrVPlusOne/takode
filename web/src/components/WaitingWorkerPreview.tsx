import { useEffect, useMemo, useState } from "react";
import { api } from "../api.js";
import { useStore } from "../store.js";
import type { SessionActivityPreview } from "../../server/session-activity-preview.js";
import type { BoardParticipantStatus, BoardRowSessionStatus } from "../types.js";
import type { LeaderThreadStatus } from "../../shared/thread-status-marker.js";
import { isQuestThreadKey } from "../../shared/thread-routing.js";
import { formatQuestJourneyDuration, getWaitForRefKind, isBoardWorkerOnQuest } from "../../shared/quest-journey.js";
import { describeSessionWaits } from "../../shared/session-waits.js";
import { normalizeThreadKey } from "../utils/thread-projection.js";
import { navigateToSession, navigateToSessionMessage } from "../utils/routing.js";
import { formatElapsed } from "./message-feed-utils.js";
import type { BoardRowData } from "./BoardTable.js";
import { SessionHostBadge } from "./HostBadge.js";
import { QuestBannerParticipantChip } from "./QuestThreadBanner.js";
import { useSessionHoverCard } from "./SessionInlineLink.js";
import { WaitingOnQuests } from "./WaitingOnQuests.js";
import { type HelperGroup, useWorkerHelpers, WorkerHelperLines } from "./WorkerHelpers.js";

const POLL_INTERVAL_MS = 3_000;
/** The tab listing the helpers the sessions run inside themselves, beside the session tabs. */
export const HELPERS_TAB = "helpers";
const CLOCK_TICK_MS = 5_000;
/** The working worker's turn timer counts seconds, so it ticks every second. */
const TURN_CLOCK_TICK_MS = 1_000;

export type WaitingWorkerStatus = "running" | "idle" | "disconnected";

/** One session the preview can show: the quest's owner or a helper its row waits on. */
export interface WaitingSession {
  sessionId: string;
  sessionNum: number | null;
  status: WaitingWorkerStatus;
  /** Server time the session's current turn started; null unless it is running. */
  turnStartedAt: number | null;
  /** A helper session the row waits on (`--wait-for #N`), not the quest's owner. */
  helper: boolean;
}

export interface WaitingWorkerTarget {
  questId: string;
  /** The quest's owner first, then the helpers its row waits on. */
  sessions: WaitingSession[];
  /**
   * What the row says the owner waits for, besides its own session waits: "your answer"
   * for linked questions, then the helpers (#N) and quests (q-N) named with `--wait-for`.
   */
  ownerWaits: string[];
  /** Quests the row waits on (`--wait-for q-N`), listed in their own card instead of their workers' activity. */
  waitingOnQuests: string[];
  /**
   * Whether the activity card shows. A row waiting on quests replaces the owner's activity with that
   * card while the owner only waits; it stays while the owner works or helpers are listed.
   */
  showActivity: boolean;
}

/**
 * The quest whose tab this is, while its worker is on it: the row is on the board in an
 * active phase (Work, User Checkpoint, Memory and legacy working phases) with a live
 * worker. The leader's Waiting status is not needed, so side quests, whose updates go to
 * the tab the request came from, show it too, and clearing and re-writing a status never
 * makes it flash. Only a Ready the leader posted in this tab during the current phase
 * hides it: the tab then leads with that result.
 */
export function resolveWaitingWorkerTarget(input: {
  threadKey: string;
  /** The thread's current status, newest last, as shown in its feed footer. */
  statuses: readonly LeaderThreadStatus[];
  boardRows: readonly BoardRowData[] | undefined;
  rowStatuses: Readonly<Record<string, BoardRowSessionStatus>> | undefined;
}): WaitingWorkerTarget | null {
  const threadKey = normalizeThreadKey(input.threadKey);
  if (!isQuestThreadKey(threadKey)) return null;
  const row = input.boardRows?.find((candidate) => candidate.questId.toLowerCase() === threadKey);
  if (!row || row.completedAt !== undefined) return null;
  if (!isBoardWorkerOnQuest(row.status)) return null;
  const participant = input.rowStatuses?.[row.questId]?.worker;
  const workerSessionId = participant?.sessionId ?? row.worker;
  if (!workerSessionId || participant?.status === "archived") return null;
  const status = input.statuses.at(-1);
  if (status?.kind === "ready" && status.updatedAt >= currentPhaseStartedAt(row)) return null;

  const helpers = input.rowStatuses?.[row.questId]?.helpers ?? [];
  const owner = waitingSession(participant, workerSessionId, row.workerNum ?? null, false);
  const ownerWaits = rowWaits(row, participant?.sessionNum ?? row.workerNum ?? null);
  const waitingOnQuests = ownerWaits.filter((ref) => getWaitForRefKind(ref) === "quest");
  return {
    questId: threadKey,
    sessions: [owner, ...helpers.map((helper) => waitingSession(helper, helper.sessionId, null, true))],
    ownerWaits,
    waitingOnQuests,
    showActivity: waitingOnQuests.length === 0 || helpers.length > 0 || owner.status === "running",
  };
}

/** When the row entered its current phase; a reopened quest or a later phase starts after an older Ready. */
function currentPhaseStartedAt(row: BoardRowData): number {
  const index = row.journey?.activePhaseIndex;
  return (index !== undefined ? row.journey?.phaseTimings?.[String(index)]?.startedAt : undefined) ?? 0;
}

function waitingSession(
  participant: BoardParticipantStatus | undefined,
  sessionId: string,
  fallbackNum: number | null,
  helper: boolean,
): WaitingSession {
  const status =
    participant?.status === "running" || participant?.status === "idle" ? participant.status : "disconnected";
  return {
    sessionId,
    sessionNum: participant?.sessionNum ?? fallbackNum,
    status,
    turnStartedAt: status === "running" ? (participant?.generationStartedAt ?? null) : null,
    helper,
  };
}

/** A queued row's wait-for list is about starting, not about the working owner, so only rows past it count. */
function rowWaits(row: BoardRowData, ownerNum: number | null): string[] {
  if ((row.status ?? "").trim().toUpperCase() === "QUEUED") return [];
  const refs = (row.waitFor ?? []).filter((ref) => {
    const kind = getWaitForRefKind(ref);
    return kind === "quest" || (kind === "session" && ref !== `#${ownerNum}`);
  });
  return [
    ...((row.waitForInput ?? []).length > 0 ? ["your answer"] : []),
    ...new Set(refs.map((ref) => ref.toLowerCase())),
  ];
}

/**
 * Resolve which worker, if any, the selected leader quest thread shows a preview of.
 * The feed renders the preview in the thread's status footer whenever this is non-null.
 */
export function useWaitingWorkerPreviewTarget(
  leaderSessionId: string,
  threadKey: string,
  statuses: readonly LeaderThreadStatus[],
): WaitingWorkerTarget | null {
  const boardRows = useStore((state) => state.sessionBoards?.get(leaderSessionId));
  const rowStatuses = useStore((state) => state.sessionBoardRowStatuses?.get(leaderSessionId));
  return useMemo(
    () => resolveWaitingWorkerTarget({ threadKey, statuses, boardRows, rowStatuses }),
    [boardRows, rowStatuses, statuses, threadKey],
  );
}

/**
 * Live in-feed peek at the waiting thread's worker, and at the helpers its row waits on, under
 * the quests it waits on; transient UI, never thread history.
 */
export function WaitingWorkerPreview({ target }: { target: WaitingWorkerTarget }) {
  return (
    <>
      {target.waitingOnQuests.length > 0 && <WaitingOnQuests questIds={target.waitingOnQuests} />}
      {target.showActivity && <WaitingWorkerActivity target={target} />}
    </>
  );
}

function WaitingWorkerActivity({ target }: { target: WaitingWorkerTarget }) {
  const helperGroups = useWorkerHelpers(target.sessions);
  const helperCount = countHelpers(helperGroups);
  const [selectedTab, selectTab] = useAutoSelectedSession(target.sessions, helperCount > 0);
  const showingHelpers = selectedTab === HELPERS_TAB;
  // The helpers live inside the sessions, so their tab opens the first session that runs any.
  const helperHome = helperGroups?.find((group) => group.helpers.length > 0)?.sessionId;
  const selected =
    target.sessions.find((session) => session.sessionId === (showingHelpers ? helperHome : selectedTab)) ??
    target.sessions[0]!;
  const preview = useSessionActivityPreview(selected.sessionId, selected.status === "running");
  const now = useNow(selected.turnStartedAt === null ? CLOCK_TICK_MS : TURN_CLOCK_TICK_MS);
  const ownerSessionId = target.sessions[0]?.sessionId;
  const waitingFor = useStore((state) => {
    const sdk = state.sdkSessions.find((session) => session.sessionId === selected.sessionId);
    const own = describeSessionWaits(
      // In the quest's own tab, the owner's "user's answer on q-N" reads as "your answer" below.
      (sdk?.waits ?? []).filter((wait) => wait.kind !== "answer" || wait.questId !== target.questId),
    );
    const parts = [
      ...(selected.sessionId === ownerSessionId ? target.ownerWaits : []),
      ...(own ? [own] : []),
      ...((sdk?.pendingTimerCount ?? 0) > 0 ? ["a timer"] : []),
    ];
    return parts.length > 0 ? parts.join("; ") : null;
  });
  return (
    <WaitingWorkerPreviewPanel
      target={target}
      selectedSessionId={showingHelpers ? HELPERS_TAB : selected.sessionId}
      onSelectSession={selectTab}
      waitingFor={waitingFor}
      preview={preview}
      helperGroups={helperCount > 0 ? helperGroups : null}
      now={now}
      onOpenSession={(historyIndex) =>
        historyIndex === undefined
          ? navigateToSession(selected.sessionId)
          : navigateToSessionMessage(selected.sessionId, historyIndex)
      }
    />
  );
}

function countHelpers(groups: readonly HelperGroup[] | null): number {
  return (groups ?? []).reduce((sum, group) => sum + group.helpers.length, 0);
}

/**
 * The tab the preview shows: the session that most recently started working (a helper wins a
 * tie), else the helpers running inside the sessions, else the owner. A tab the user picks stays
 * until that changes, so the preview follows whoever is working without overriding a deliberate
 * look elsewhere.
 */
function useAutoSelectedSession(
  sessions: readonly WaitingSession[],
  hasHelpers: boolean,
): [string, (tab: string) => void] {
  const auto = autoSelectedSessionId(sessions, hasHelpers);
  const [state, setState] = useState<{ auto: string; picked: string | null }>({ auto, picked: null });
  // A change of the working session drops the user's pick, so a later return to the same one can't revive it.
  if (state.auto !== auto) setState({ auto, picked: null });
  const picked = state.auto === auto ? state.picked : null;
  const valid =
    picked !== null && (picked === HELPERS_TAB ? hasHelpers : sessions.some((session) => session.sessionId === picked));
  return [valid ? picked : auto, (tab) => setState({ auto, picked: tab })];
}

export function autoSelectedSessionId(sessions: readonly WaitingSession[], hasHelpers = false): string {
  const running = sessions.filter((session) => session.status === "running");
  const latest = running.reduce<WaitingSession | null>((best, session) => {
    if (!best) return session;
    const start = session.turnStartedAt ?? 0;
    const bestStart = best.turnStartedAt ?? 0;
    return start > bestStart || (start === bestStart && session.helper && !best.helper) ? session : best;
  }, null);
  if (latest) return latest.sessionId;
  return hasHelpers ? HELPERS_TAB : sessions[0]!.sessionId;
}
/** Fetch the server-bounded activity slice; poll only while the worker is generating and the page is visible. */
function useSessionActivityPreview(sessionId: string, live: boolean): SessionActivityPreview | null {
  const [loaded, setLoaded] = useState<{ sessionId: string; preview: SessionActivityPreview; key: string } | null>(
    null,
  );
  useEffect(() => {
    let cancelled = false;
    let latestRequest = 0;
    const load = () => {
      const request = ++latestRequest;
      api
        .getSessionActivityPreview(sessionId)
        .then((preview) => {
          if (cancelled || request !== latestRequest) return;
          const key = JSON.stringify(preview);
          setLoaded((previous) =>
            previous?.sessionId === sessionId && previous.key === key ? previous : { sessionId, preview, key },
          );
        })
        .catch((error) => console.warn("[waiting-worker-preview] failed to load activity preview", error));
    };
    load();
    if (!live) return () => void (cancelled = true);
    const timer = setInterval(() => {
      if (document.visibilityState !== "hidden") load();
    }, POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [live, sessionId]);
  return loaded?.sessionId === sessionId ? loaded.preview : null;
}

function useNow(intervalMs: number): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

export function WaitingWorkerPreviewPanel({
  target,
  selectedSessionId,
  onSelectSession,
  waitingFor,
  preview,
  helperGroups = null,
  now,
  onOpenSession,
}: {
  target: WaitingWorkerTarget;
  /** A session's id, or {@link HELPERS_TAB}. */
  selectedSessionId: string;
  onSelectSession: (tab: string) => void;
  /** What the selected session waits for, shown in place of a bare "idle". */
  waitingFor: string | null;
  preview: SessionActivityPreview | null;
  /** The helpers running inside the sessions; null or empty when none run. */
  helperGroups?: readonly HelperGroup[] | null;
  now: number;
  /** Opens the selected session, at a history index when one is given. */
  onOpenSession: (historyIndex?: number) => void;
}) {
  const helperCount = countHelpers(helperGroups);
  const showingHelpers = selectedSessionId === HELPERS_TAB && helperCount > 0;
  const helperHome = helperGroups?.find((group) => group.helpers.length > 0)?.sessionId;
  const selected =
    target.sessions.find((session) => session.sessionId === (showingHelpers ? helperHome : selectedSessionId)) ??
    target.sessions[0]!;
  const label = sessionLabel(selected);
  const lines = preview?.lines ?? [];
  // Running helpers are work going on, whatever the session they live in is doing.
  const running = showingHelpers || selected.status === "running";

  return (
    // The status-keyed left edge and tint set this live view of another session
    // apart from the leader's own activity groups, which use the same faint card.
    <section
      className={`w-full max-w-2xl rounded-lg border border-l-2 border-cc-border/70 px-2.5 py-1.5 font-sans-ui ${
        running ? "border-l-cc-success/70 bg-cc-success/[0.05]" : "border-l-cc-muted/50 bg-cc-card/60"
      }`}
      data-worker-status={selected.status}
      data-thread-status-card
      aria-label={`${label} live preview for ${target.questId}`}
      data-testid="waiting-worker-preview"
    >
      {/* The quest header already names the owner's machine and phase, so the bar keeps only
          who it is, whether (and for how long) it is working, and the way into its session.
          The worker is the same chip as on the board, so hovering it shows the session's card.
          Helpers the row waits on, and those the sessions run inside themselves, share the bar
          as tabs instead of stacking more cards. */}
      <div className="flex min-w-0 items-center gap-2 text-[11px]">
        {target.sessions.length === 1 && helperCount === 0 ? (
          <span className="-ml-1 flex min-w-0 shrink-0">
            <QuestBannerParticipantChip
              role="Worker"
              variant="thread"
              participant={{ sessionId: selected.sessionId, sessionNum: selected.sessionNum, status: selected.status }}
              showDisplayName={false}
              showHost={false}
            />
          </span>
        ) : (
          <div className="-ml-1 flex shrink-0 items-center gap-0.5" role="tablist" aria-label="Sessions">
            {target.sessions.map((session) => (
              <SessionTab
                key={session.sessionId}
                session={session}
                selected={!showingHelpers && session.sessionId === selected.sessionId}
                onSelect={() => onSelectSession(session.sessionId)}
              />
            ))}
            {helperCount > 0 && (
              <button
                type="button"
                role="tab"
                aria-selected={showingHelpers}
                onClick={() => onSelectSession(HELPERS_TAB)}
                className={`inline-flex h-5 items-center gap-1 rounded px-1 cursor-pointer ${
                  showingHelpers ? "bg-cc-hover font-medium text-cc-fg/90" : "text-cc-muted hover:text-cc-fg"
                }`}
                title="Sub-agents, background commands and agent CLIs running inside these sessions"
                data-testid="waiting-worker-preview-helpers-tab"
              >
                <StatusDot status="running" />
                {helperCount === 1 ? "1 helper" : `${helperCount} helpers`}
              </button>
            )}
          </div>
        )}
        {!showingHelpers && running && selected.turnStartedAt !== null && (
          // Server turn start, so every device and reload shows the same elapsed time.
          <span
            className="shrink-0 font-mono-code tabular-nums text-cc-muted"
            title="Time in the current turn"
            data-testid="waiting-worker-preview-turn-time"
          >
            · {formatElapsed(Math.max(0, now - selected.turnStartedAt))}
          </span>
        )}
        {!showingHelpers && selected.status !== "running" && (
          <WorkerStatusLabel
            status={selected.status}
            waitingFor={waitingFor}
            lastActivityAt={preview?.lastActivityAt ?? null}
            now={now}
          />
        )}
        <span className="flex-1" />
        <button
          type="button"
          onClick={() => onOpenSession()}
          className="shrink-0 rounded-md border border-cc-border px-2 py-0.5 text-[11px] font-medium text-cc-fg/85 hover:bg-cc-hover hover:text-cc-fg cursor-pointer"
          title={`Open ${label}'s full session`}
        >
          Open session
        </button>
      </div>
      {/* Fixed four-line body: lines never scroll, newer lines push older ones out, and the
          feed below never shifts as lines change. The helpers' list keeps the same height. */}
      {showingHelpers && helperGroups ? (
        <WorkerHelperLines groups={helperGroups} now={now} />
      ) : (
        <ol className="mt-1 flex h-20 flex-col justify-end overflow-hidden" data-testid="waiting-worker-preview-lines">
          {lines.length === 0 && <li className="h-5 px-1 text-[11px] leading-5 text-cc-muted/60">No activity yet</li>}
          {lines.map((line) => (
            <li key={`${line.historyIndex}:${line.kind}:${line.toolName ?? ""}:${line.text}`} className="h-5 min-w-0">
              <button
                type="button"
                onClick={() => onOpenSession(line.historyIndex)}
                className="block h-5 w-full truncate rounded px-1 text-left text-[11px] leading-5 text-cc-muted hover:bg-cc-hover/70 hover:text-cc-fg cursor-pointer"
                title={`Open ${label} at this point`}
              >
                <PreviewLineText line={line} />
              </button>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/** Picks the session the preview shows; hovering it shows the session's card, as the worker chip does. */
function SessionTab({
  session,
  selected,
  onSelect,
}: {
  session: WaitingSession;
  selected: boolean;
  onSelect: () => void;
}) {
  const { anchorProps, card } = useSessionHoverCard({ sessionId: session.sessionId, sessionNum: session.sessionNum });
  return (
    <>
      <button
        type="button"
        role="tab"
        aria-selected={selected}
        onClick={onSelect}
        className={`inline-flex h-5 items-center gap-1 rounded px-1 font-mono-code cursor-pointer ${
          selected ? "bg-cc-hover font-medium text-cc-fg/90" : "text-cc-muted hover:text-cc-fg"
        }`}
        title={`${session.helper ? "Helper" : "Owner"} ${sessionLabel(session)}`}
        data-testid="waiting-worker-preview-tab"
        {...anchorProps}
      >
        <StatusDot status={session.status} />
        {sessionLabel(session)}
        {/* Helpers often run on another machine, which the quest header does not name. */}
        {session.helper && <SessionHostBadge sessionId={session.sessionId} iconOnPhone />}
      </button>
      {card}
    </>
  );
}

function sessionLabel(session: WaitingSession): string {
  return session.sessionNum === null ? (session.helper ? "Helper" : "Worker") : `#${session.sessionNum}`;
}

/** A working session pulses green a few times, then holds; the dot's name says what no pill repeats. */
function StatusDot({ status }: { status: WaitingWorkerStatus }) {
  const running = status === "running";
  return (
    <span
      className={`h-1.5 w-1.5 shrink-0 rounded-full ${
        running ? "bg-cc-success animate-[pulse-dot_1.5s_ease-in-out_3] motion-reduce:animate-none" : "bg-cc-muted/50"
      }`}
      role="img"
      aria-label={running ? "working" : status}
      title={running ? "Working" : undefined}
      data-testid="waiting-worker-preview-dot"
    />
  );
}

function PreviewLineText({ line }: { line: SessionActivityPreview["lines"][number] }) {
  if (line.kind === "message") return <span className="text-cc-fg/80">{line.text}</span>;
  if (line.kind === "quiet") {
    return (
      <span title="The worker marked this turn quiet, so it did not wake the leader">
        <span className="font-mono-code text-cc-muted/80">quiet</span>
        <span className="ml-1.5 text-cc-fg/80">{line.text}</span>
      </span>
    );
  }
  return (
    <>
      <span className="font-mono-code text-cc-primary/80">{line.toolName}</span>
      {line.text && <span className="ml-1.5">{line.text}</span>}
    </>
  );
}

/**
 * Only for states the dot cannot tell apart: disconnected, and idle, which names what the
 * session waits for when it waits on something (a helper, a quest, the user's answer, a
 * job or a timer), with the time since its last activity.
 */
function WorkerStatusLabel({
  status,
  waitingFor,
  lastActivityAt,
  now,
}: {
  status: Exclude<WaitingWorkerStatus, "running">;
  waitingFor: string | null;
  lastActivityAt: number | null;
  now: number;
}) {
  const idleFor =
    status === "idle" && lastActivityAt !== null ? formatQuestJourneyDuration(now - lastActivityAt) : null;
  const waiting = status === "idle" && waitingFor ? waitingFor : null;
  return (
    <span
      className="min-w-0 truncate rounded-full border border-cc-border px-1.5 text-[10px] leading-4 text-cc-muted"
      title={waiting ? `Waiting for ${waiting}` : undefined}
      data-testid="waiting-worker-preview-status"
    >
      {waiting ? (
        <>
          waiting for {waiting}
          {/* Phones keep the reason; the idle time is the first thing to go. */}
          {idleFor && <span className="hidden sm:inline"> · last activity {idleFor} ago</span>}
        </>
      ) : (
        <>
          {status}
          {idleFor && (
            <>
              {" · "}
              <span className="hidden sm:inline">last activity </span>
              {idleFor} ago
            </>
          )}
        </>
      )}
    </span>
  );
}
