/**
 * Runtime state of the sessions a board stall check looks at: a row's worker
 * and reviewer, helper sessions a row in Work waits on, and the holders of lease
 * pools a worker is queued in. Decides
 * which idle sessions are legitimately waiting (timers, background jobs,
 * landing runs, progressing lease queues) and which have stopped.
 */
import type { ResourceLeaseWait } from "../resource-lease-types.js";
import type { BackgroundTaskInfo, BackgroundTaskSnapshot } from "./adapter-interface.js";
import type { BoardRow } from "../session-types.js";
import { findUserCheckpointQuestsForWorker } from "./board-user-checkpoint.js";
import type { SessionWait } from "../../shared/session-waits.js";
import { getWaitForRefKind } from "../../shared/quest-journey.js";
import { formatLeaseWaitDuration } from "../../shared/resource-lease-message.js";

type SessionLike = any;

/** How long an idle participant's background job counts as a legitimate wait. */
const BACKGROUND_JOB_WAIT_LIMIT_MS = 30 * 60_000;

export type BoardStallStatus = "running" | "idle" | "disconnected" | "missing";

export interface BoardParticipantDeps {
  getLauncherSessionInfo: (sessionId: string) => any;
  getSession: (sessionId: string) => SessionLike | undefined;
  timerCount: (sessionId: string) => number;
  /** Lease pools the session is queued for, with their current holders. */
  getLeaseWaits?: (sessionId: string) => readonly ResourceLeaseWait[];
  /** Whether the session runs, or has a change inside, an active landing-queue run. */
  isLandingActive?: (sessionId: string) => boolean;
  /**
   * The session's work in progress while it is idle: Claude background tasks and running `takode exec`
   * commands; `notifyingOnly` keeps those whose end sends the session a message.
   */
  getBackgroundTasks?: (sessionId: string, options?: { notifyingOnly?: boolean }) => BackgroundTaskSnapshot | null;
  backendConnected: (session: SessionLike) => boolean;
}

export interface BoardParticipantRuntime {
  status: BoardStallStatus;
  lastActivityAt: number;
  hasActiveTimer: boolean;
  /** Background jobs of an idle or disconnected participant; they count as a wait until `backgroundWaitEndsAt`. */
  backgroundJobs: readonly BackgroundTaskInfo[];
}

export function getBoardParticipantRuntime(
  sessionId: string | undefined,
  deps: BoardParticipantDeps,
  currentSession: SessionLike,
): BoardParticipantRuntime {
  if (!sessionId) return { status: "missing", lastActivityAt: 0, hasActiveTimer: false, backgroundJobs: [] };
  const launcherInfo = deps.getLauncherSessionInfo(sessionId);
  const lastActivityAt = launcherInfo?.lastActivityAt ?? 0;
  if (launcherInfo?.archived) return { status: "missing", lastActivityAt, hasActiveTimer: false, backgroundJobs: [] };

  const session = sessionId === currentSession.id ? currentSession : deps.getSession(sessionId);
  const hasActiveTimer = deps.timerCount(sessionId) > 0;
  const connected = !!session && deps.backendConnected(session);
  if (!connected && !launcherInfo) return { status: "missing", lastActivityAt, hasActiveTimer, backgroundJobs: [] };
  if (connected && (session.isGenerating || (session.pendingPermissions?.size ?? 0) > 0)) {
    return { status: "running", lastActivityAt, hasActiveTimer, backgroundJobs: [] };
  }
  // A disconnected session keeps only the jobs whose finish message relaunches
  // it (`takode exec` commands from the retired --background flag); its other
  // exec commands lost their caller with its process and are being stopped.
  // A background job ending counts as activity: the agent's resume turn may
  // start a moment after its job leaves the set, so the stall clock restarts.
  const background = deps.getBackgroundTasks?.(sessionId, connected ? {} : { notifyingOnly: true });
  return {
    status: connected ? "idle" : "disconnected",
    lastActivityAt: Math.max(lastActivityAt, background?.changedAt ?? 0),
    hasActiveTimer,
    backgroundJobs: background?.tasks ?? [],
  };
}

/**
 * When a participant's background jobs stop counting as a legitimate wait: the
 * latest end of any job's wait (see {@link backgroundJobWaitEndsAt}), or 0
 * without jobs. Past it, the jobs are treated as hung or forgotten, such as a
 * dev server left running.
 */
export function backgroundWaitEndsAt(runtime: Pick<BoardParticipantRuntime, "backgroundJobs">): number {
  if (runtime.backgroundJobs.length === 0) return 0;
  return Math.max(...runtime.backgroundJobs.map(backgroundJobWaitEndsAt));
}

/**
 * When one background job stops counting as a wait: its start or latest sign of
 * life plus the plausible run time, or the end of the run time its session
 * declared (`--notify-after`) when that is later.
 */
export function backgroundJobWaitEndsAt(job: BackgroundTaskInfo): number {
  const plausible = Math.max(job.startedAt, job.activeAt ?? 0) + BACKGROUND_JOB_WAIT_LIMIT_MS;
  return Math.max(plausible, job.startedAt + (job.expectedMs ?? 0));
}

/** One session's background jobs from several sources (its backend, `takode exec`), or null when none reports any. */
export function mergeBackgroundTasks(
  ...snapshots: Array<BackgroundTaskSnapshot | null | undefined>
): BackgroundTaskSnapshot | null {
  const present = snapshots.filter((snapshot): snapshot is BackgroundTaskSnapshot => !!snapshot);
  if (present.length === 0) return null;
  if (present.length === 1) return present[0]!;
  return {
    tasks: present.flatMap((snapshot) => snapshot.tasks),
    changedAt: Math.max(...present.map((snapshot) => snapshot.changedAt)),
  };
}

export function formatOverdueBackgroundJobs(jobs: readonly BackgroundTaskInfo[]): string {
  const limitMinutes = BACKGROUND_JOB_WAIT_LIMIT_MS / 60_000;
  const descriptions = jobs.map((job) => job.description.trim()).filter(Boolean);
  const label = jobs.length > 1 ? `${jobs.length} background jobs` : "background job";
  const overdue = jobs.some((job) => (job.expectedMs ?? 0) > BACKGROUND_JOB_WAIT_LIMIT_MS)
    ? `running past ${jobs.length > 1 ? "their" : "its"} expected time`
    : `running over ${limitMinutes}m`;
  return `${label} ${overdue}${descriptions.length > 0 ? ` (${descriptions.join("; ")})` : ""}`;
}

interface StuckLeaseWait {
  resourceKey: string;
  /** When the waiting session's earliest entry joined the line, if known. */
  queuedAt?: number;
  holders: Array<{
    sessionId: string;
    status: BoardStallStatus;
    lastActivityAt: number;
    backgroundJobs: readonly BackgroundTaskInfo[];
  }>;
}

/**
 * Classify a session's resource-lease queue wait. Returns null when it is not
 * queued, "progressing" when every queued pool has a holder that is running,
 * has an active timer or a background job still within its plausible run time,
 * or is itself in a progressing lease wait, and otherwise the first pool whose
 * holders have all stopped. `path` holds the sessions already on this wait
 * chain, so a lease deadlock counts as stuck.
 */
export function assessLeaseWait(
  sessionId: string,
  deps: BoardParticipantDeps,
  currentSession: SessionLike,
  path: ReadonlySet<string>,
  now: number,
): "progressing" | StuckLeaseWait | null {
  const waits = deps.getLeaseWaits?.(sessionId) ?? [];
  if (waits.length === 0) return null;
  const chain = new Set([...path, sessionId]);
  for (const wait of waits) {
    // A pool with a free slot is promoted by the next lease sweep.
    if (wait.holderSessionIds.length === 0) continue;
    const holders = wait.holderSessionIds.map((holderId) => ({
      sessionId: holderId,
      ...getBoardParticipantRuntime(holderId, deps, currentSession),
    }));
    const progressing = holders.some((holder) =>
      isParticipantProgressing(holder.sessionId, holder, deps, currentSession, chain, now),
    );
    if (!progressing) {
      return {
        resourceKey: wait.resourceKey,
        ...(wait.queuedAt !== undefined ? { queuedAt: wait.queuedAt } : {}),
        holders: holders.map(({ sessionId, status, lastActivityAt, backgroundJobs }) => ({
          sessionId,
          status,
          lastActivityAt,
          backgroundJobs,
        })),
      };
    }
  }
  return "progressing";
}

/**
 * The stall alert's reason and action for a worker whose lease wait is stuck:
 * how long it has waited and who holds the pool. When the worker holds slots
 * of the pool itself (commands holding slots, `lease run` or `exec --pool`),
 * the likely cause is nested pool slots: one of its commands holding a slot
 * waits for another slot of the same pool, which its outer commands keep full.
 */
export function describeStuckLeaseWait(
  wait: StuckLeaseWait,
  workerSessionId: string,
  deps: BoardParticipantDeps,
  now: number,
): { reason: string; action: string } {
  const holderLabels = wait.holders.map(
    (holder) =>
      `${formatBoardSessionRef(holder.sessionId, deps)} ${holder.status}` +
      (holder.backgroundJobs.length > 0 ? ` with ${formatOverdueBackgroundJobs(holder.backgroundJobs)}` : ""),
  );
  const waited = wait.queuedAt !== undefined ? ` for ${formatLeaseWaitDuration(now - wait.queuedAt)}` : "";
  const reason = `worker queued for ${wait.resourceKey}${waited}; lease ${holderLabels.length > 1 ? "holders" : "holder"} ${holderLabels.join(", ")}`;
  if (!wait.holders.some((holder) => holder.sessionId === workerSessionId)) {
    return { reason, action: "inspect the lease holder; get it to finish and release, or force-release the lease" };
  }
  return {
    reason: `${reason}; the worker holds slots of it itself, so a command holding a slot may be waiting for another (nested pool slots)`,
    action:
      "inspect the worker; stop a command that waits for a slot of a pool it already holds, or force-release its slot",
  };
}

/**
 * Whether a session someone waits on is still making progress: running, waiting
 * on a timer, a background job within its plausible run time or an active
 * landing run, or itself in a progressing lease wait. `path` holds the sessions
 * already on the wait chain, so a cycle never counts as progress.
 */
export function isParticipantProgressing(
  sessionId: string,
  runtime: BoardParticipantRuntime,
  deps: BoardParticipantDeps,
  currentSession: SessionLike,
  path: ReadonlySet<string>,
  now: number,
): boolean {
  return (
    runtime.status === "running" ||
    runtime.hasActiveTimer ||
    backgroundWaitEndsAt(runtime) > now ||
    !!deps.isLandingActive?.(sessionId) ||
    (!path.has(sessionId) && assessLeaseWait(sessionId, deps, currentSession, path, now) === "progressing")
  );
}

/** A helper session a row in Work waits on that has stopped making progress. */
export interface StoppedWorkWaitHelper {
  ref: string;
  status: BoardStallStatus;
  lastActivityAt: number;
}

/**
 * Classify the waits of a row in Work (`--wait-for #N` helper sessions and
 * `q-N` quests). Returns null when it has none, "progressing" while a waited
 * quest is unfinished or a helper is still making progress, and otherwise the
 * helpers, all of which have stopped: the worker then needs their result.
 */
export function assessWorkRowWaits(
  row: Pick<BoardRow, "waitFor">,
  deps: BoardParticipantDeps & {
    resolveSessionId: (ref: string) => string | null | undefined;
    isQuestBlocking: (questId: string) => boolean;
  },
  currentSession: SessionLike,
  now: number,
): "progressing" | StoppedWorkWaitHelper[] | null {
  const stopped: StoppedWorkWaitHelper[] = [];
  for (const ref of row.waitFor ?? []) {
    const kind = getWaitForRefKind(ref);
    if (kind === "quest" && deps.isQuestBlocking(ref)) return "progressing";
    if (kind !== "session") continue;
    const sessionId = deps.resolveSessionId(ref.slice(1)) ?? undefined;
    const runtime = getBoardParticipantRuntime(sessionId, deps, currentSession);
    if (sessionId && isParticipantProgressing(sessionId, runtime, deps, currentSession, new Set(), now)) {
      return "progressing";
    }
    stopped.push({ ref, status: runtime.status, lastActivityAt: runtime.lastActivityAt });
  }
  return stopped.length > 0 ? stopped : null;
}

export function formatBoardSessionRef(sessionId: string, deps: BoardParticipantDeps): string {
  const sessionNum = deps.getLauncherSessionInfo(sessionId)?.sessionNum;
  return typeof sessionNum === "number" ? `#${sessionNum}` : sessionId.slice(0, 8);
}

/**
 * List what an otherwise idle session is waiting on, apart from timers, for
 * status displays: the user's answer on a quest in User Checkpoint, its background
 * jobs, an active landing run, and its place in resource-lease queues. It reads the
 * same signals as the stall check, so a worker the board treats as waiting never
 * looks plainly idle. The order is the display priority: the first entry leads.
 */
export function listSessionWaits(
  sessionId: string,
  deps: Pick<BoardParticipantDeps, "getLeaseWaits" | "getBackgroundTasks" | "isLandingActive"> & {
    /** Leader sessions whose boards may hold this worker's quest in a User Checkpoint. */
    listBoardSessions?: () => Iterable<{ board?: Map<string, BoardRow> }>;
  },
): SessionWait[] {
  const checkpointQuests = deps.listBoardSessions
    ? findUserCheckpointQuestsForWorker(deps.listBoardSessions(), sessionId)
    : [];
  return [
    ...checkpointQuests.map((questId): SessionWait => ({ kind: "answer", questId })),
    ...(deps.getBackgroundTasks?.(sessionId)?.tasks ?? []).map(
      (job): SessionWait => ({
        kind: "job",
        description: job.description.trim(),
        startedAt: job.startedAt,
        ...(job.council ? { councilId: job.council.id, threadKey: job.council.threadKey } : {}),
      }),
    ),
    ...(deps.isLandingActive?.(sessionId) ? [{ kind: "landing" } as const] : []),
    ...(deps.getLeaseWaits?.(sessionId) ?? []).map(
      (wait): SessionWait => ({ kind: "queue", resource: wait.resourceKey, position: wait.position }),
    ),
  ];
}
