/**
 * Waiting threads that went stale. A leader marks a thread Waiting when work starts, and only the
 * leader may change it (Jiayi, q-3286 feedback #4). The outcome check at the end of a turn sees
 * only threads the leader wrote in, but the work a Waiting depends on usually ends elsewhere: a
 * side quest's result goes to the thread that asked, the landing queue completes a quest, a
 * request is handed to a follow-up quest, or another leader runs the quest. So Takode watches
 * every Waiting thread and, when its wait has ended or nothing will end it, asks the leader to
 * post what the user still needs there and settle it. It never clears a status itself.
 *
 * A wait is backed while something Takode knows of will bring news about it: a quest it relates
 * to is not done, a side quest still owes it a result, its question to the user is open, or a
 * timer of the leader is set for it. A wait that is not backed has ended when one of its quests
 * finished, or its question was closed, after the leader marked it; any other unbacked wait older
 * than a day is one nothing will end. Each is raised at most once a day.
 *
 * The ask rides along with whatever the leader gets next (a worker event, a landing notice, a
 * timer), so the news that ended a wait and the ask to settle it arrive together. Only when
 * nothing is coming does Takode wake the leader with a Waiting check of its own.
 */
import type { BrowserIncomingMessage, SessionNotification } from "../session-types.js";
import type { SessionTimer } from "../timer-types.js";
import type { LeaderThreadStatus } from "../../shared/thread-status-marker.js";
import { canonicalThreadStatusKey } from "../../shared/thread-status-marker.js";
import { threadAddress } from "../../shared/topic-thread-key.js";
import { isTerminalResultInterrupted } from "../../shared/result-interruption.js";
import { formatWaitingCheck, THREAD_WAIT_CHECK_SOURCE } from "../../shared/thread-wait-check.js";
import { buildLeaderThreadResponseState, type LeaderThreadResponseSession } from "../leader-thread-response.js";
import { questSources } from "../quest-source-index.js";
import { threadRouteForTarget, type ThreadRouteMetadata } from "../thread-routing-metadata.js";
import { hasUnresolvedLeaderNeedsInputForThread, owedSideQuestsForThread } from "./thread-routing-reminder.js";

const DAY_MS = 24 * 60 * 60 * 1000;
/** An unbacked wait younger than this is left alone: the leader may be about to set what backs it. */
export const UNBACKED_WAIT_MIN_AGE_MS = DAY_MS;
/** How often a wait is raised again while the leader leaves it. */
export const WAIT_REMIND_EVERY_MS = DAY_MS;
/**
 * A leader is woken for an ended wait only after it has been quiet this long since the wait ended,
 * so the herd event or notice about the same quest reaches it first and carries the ask.
 */
export const WAIT_CHECK_IDLE_GRACE_MS = 2 * 60 * 1000;
/** A leader is woken for unbacked waits only after this long without any delivery to carry them. */
export const UNBACKED_WAKE_QUIET_MS = 60 * 60 * 1000;

/** What Takode knows of a quest a wait relates to. */
export interface WaitQuestInfo {
  status: string;
  completedAt?: number;
  cancelled?: boolean;
}

export type LeaderWaitState =
  /** Something will bring news: `by` says what, such as "q-12 in progress". */
  | { kind: "backed"; by: string }
  /** What the thread waited on ended after it was marked (`since`): `why` says what, such as "q-12 is done". */
  | { kind: "ended"; why: string; since: number; finishedQuestIds: string[] }
  /** Nothing Takode knows of will end the wait. */
  | { kind: "unbacked" };

export interface LeaderWait {
  /** The status key, as `leaderThreadStatuses` holds it. */
  threadKey: string;
  status: LeaderThreadStatus;
  /** Quests the wait relates to: the thread's own, those its summary names, those filed from it. */
  questIds: string[];
  state: LeaderWaitState;
}

/** When Takode last raised one of a leader's Waiting threads, keyed like `leaderThreadStatuses`. */
export interface LeaderWaitReminder {
  /** The status it was raised for; a new mark by the leader starts over. */
  messageId: string;
  remindedAt: number;
}

export interface LeaderWaitSession extends Pick<LeaderThreadResponseSession, "pendingCodexInputs"> {
  id: string;
  messageHistory: BrowserIncomingMessage[];
  notifications?: SessionNotification[];
  board?: ReadonlyMap<string, { questId: string; createdAt: number; worker?: string }>;
  state: {
    leaderThreadStatuses?: Record<string, LeaderThreadStatus>;
    leaderWaitReminders?: Record<string, LeaderWaitReminder>;
  };
}

export interface LeaderWaitLookups {
  quest: (questId: string) => WaitQuestInfo | null;
  /** The leader's active timers. */
  timers: SessionTimer[];
  /** The quest or thread a thread became part of (it became a quest's thread or joined another). */
  threadPartOf?: (threadKey: string) => string | null;
}

/** Every thread the leader marks Waiting, with what (if anything) will end its wait. */
export function describeLeaderWaits(session: LeaderWaitSession, lookups: LeaderWaitLookups): LeaderWait[] {
  const waits: LeaderWait[] = [];
  for (const [threadKey, status] of Object.entries(session.state.leaderThreadStatuses ?? {})) {
    // A thread folded into a quest or another thread is gone from the leader's lists.
    if (status.kind !== "waiting" || lookups.threadPartOf?.(threadKey)) continue;
    const questIds = relatedQuestIds(session.id, threadKey, status);
    const quests = questIds.map((questId) => [questId, lookups.quest(questId)] as const);
    waits.push({ threadKey, status, questIds, state: waitState(session, threadKey, status, quests, lookups.timers) });
  }
  return waits;
}

/** The waits to raise now: those not raised for this mark, or not raised today; unbacked ones a day old. */
export function dueLeaderWaits(
  waits: LeaderWait[],
  reminders: Record<string, LeaderWaitReminder> | undefined,
  now: number,
): LeaderWait[] {
  return waits.filter((wait) => {
    if (wait.state.kind === "backed") return false;
    if (wait.state.kind === "unbacked" && now - wait.status.timestamp < UNBACKED_WAIT_MIN_AGE_MS) return false;
    const last = reminders?.[wait.threadKey];
    return last?.messageId !== wait.status.messageId || now - last.remindedAt >= WAIT_REMIND_EVERY_MS;
  });
}

/** The text that asks the leader to settle `due`, sent alone or added to another delivery. */
export function leaderWaitCheckText(session: Pick<LeaderWaitSession, "id" | "messageHistory">, due: LeaderWait[]) {
  return formatWaitingCheck(
    due.map((wait) => ({
      thread: threadAddress(wait.threadKey),
      since: wait.status.timestamp,
      summary: wait.status.summary,
      why:
        wait.state.kind === "ended"
          ? wait.state.why
          : "no open quest, question, side quest or timer of yours is tied to it",
      pendingRequestIds: pendingRequestIds(session, wait.threadKey),
    })),
  );
}

/** Remember that `due` was raised now, and forget reminders for threads no longer Waiting. */
export function recordLeaderWaitReminders(session: LeaderWaitSession, due: LeaderWait[], now: number): void {
  const statuses = session.state.leaderThreadStatuses ?? {};
  const kept = Object.entries(session.state.leaderWaitReminders ?? {}).filter(
    ([threadKey]) => statuses[threadKey]?.kind === "waiting",
  );
  session.state.leaderWaitReminders = {
    ...Object.fromEntries(kept),
    ...Object.fromEntries(due.map((wait) => [wait.threadKey, { messageId: wait.status.messageId, remindedAt: now }])),
  };
}

export interface LeaderWaitSweepSession extends LeaderWaitSession {
  completedBoard?: ReadonlyMap<string, { worker?: string }>;
  isGenerating: boolean;
  pendingMessages: unknown[];
  queuedTurnStarts: number;
}

type Delivery = "sent" | "queued" | "paused_queued" | "dropped" | "no_session";

export interface LeaderWaitChecksDeps {
  sessions: () => Iterable<LeaderWaitSweepSession>;
  listQuests: () => Promise<ReadonlyArray<{ questId: string } & WaitQuestInfo>>;
  timersFor: (sessionId: string) => SessionTimer[];
  isActiveLeader: (sessionId: string) => boolean;
  isPaused: (sessionId: string) => boolean;
  isStopping: () => boolean;
  /** Whether a herd delivery to the leader is about to go out (debouncing or in flight). */
  herdDeliveryPending: (sessionId: string) => boolean;
  inject: (session: LeaderWaitSweepSession, content: string, route: ThreadRouteMetadata) => Delivery;
  persistSession: (session: LeaderWaitSweepSession) => void;
}

/**
 * The wait checks of every leader: quest states read from the quest store (refreshed when quests
 * change), the ask added to a leader's deliveries, and the sweep that wakes a leader when nothing
 * else will carry it.
 */
export class LeaderWaitChecks {
  private quests = new Map<string, WaitQuestInfo>();
  private refreshing: Promise<void> | null = null;
  private refreshAgain = false;
  private refreshedAt = 0;
  /** Set once the Library starts: the quest or thread a thread became part of. */
  threadPartOf: ((threadKey: string) => string | null) | null = null;

  constructor(private readonly deps: LeaderWaitChecksDeps) {}

  /** Quests changed: re-read their states (a read already running is followed by one more). */
  refresh(): Promise<void> {
    if (this.refreshing) {
      this.refreshAgain = true;
      return this.refreshing;
    }
    this.refreshing = (async () => {
      do {
        this.refreshAgain = false;
        const quests = await this.deps.listQuests();
        this.quests = new Map(quests.map((quest) => [quest.questId.toLowerCase(), quest]));
        this.refreshedAt = Date.now();
      } while (this.refreshAgain);
    })()
      .catch((error) => console.warn("[leader-wait-check] Reading quest states failed:", error))
      .finally(() => (this.refreshing = null));
    return this.refreshing;
  }

  /** A leader's Waiting threads and what will end each wait (quest states as last read). */
  describe(session: LeaderWaitSession): LeaderWait[] {
    return describeLeaderWaits(session, {
      quest: (questId) => this.quests.get(questId) ?? null,
      timers: this.deps.timersFor(session.id),
      ...(this.threadPartOf ? { threadPartOf: this.threadPartOf } : {}),
    });
  }

  /**
   * For a delivery to a leader: the ask about its due waits, to add to that delivery, and `record`
   * to call once the delivery was accepted. Null when nothing is due.
   */
  rideAlong(session: LeaderWaitSession, now: number): { text: string; record: () => void } | null {
    // Before the first read every quest looks unknown, so nothing can be judged yet.
    if (this.refreshedAt === 0) {
      void this.refresh();
      return null;
    }
    const due = dueLeaderWaits(this.describe(session), session.state.leaderWaitReminders, now);
    if (due.length === 0) return null;
    return {
      text: leaderWaitCheckText(session, due),
      record: () => recordLeaderWaitReminders(session, due, now),
    };
  }

  /**
   * Wake each idle leader with a Waiting check when a due wait has nothing else to carry it: an
   * ended wait once the leader has been quiet a little while after it ended (and the finished
   * quest's worker is done), unbacked waits once the leader has been quiet an hour. Every due wait
   * goes in that one message. Returns the leaders woken.
   */
  async sweep(now: number): Promise<string[]> {
    if (this.deps.isStopping()) return [];
    if (now - this.refreshedAt >= 10 * 60_000) await this.refresh();
    const woken: string[] = [];
    for (const session of [...this.deps.sessions()]) {
      if (!this.mayWake(session, now)) continue;
      const due = dueLeaderWaits(this.describe(session), session.state.leaderWaitReminders, now);
      if (!due.some((wait) => this.cannotWait(wait, session, now))) continue;
      const route = due.length === 1 ? threadRouteForTarget(due[0]!.status.threadKey || due[0]!.threadKey) : MAIN;
      const delivery = this.deps.inject(session, leaderWaitCheckText(session, due), route);
      if (delivery !== "sent" && delivery !== "queued") continue;
      recordLeaderWaitReminders(session, due, now);
      this.deps.persistSession(session);
      woken.push(session.id);
    }
    return woken;
  }

  private mayWake(session: LeaderWaitSweepSession, now: number): boolean {
    const statuses = Object.values(session.state.leaderThreadStatuses ?? {});
    if (!statuses.some((status) => status.kind === "waiting")) return false;
    if (!this.deps.isActiveLeader(session.id) || this.deps.isPaused(session.id)) return false;
    if (this.deps.herdDeliveryPending(session.id)) return false;
    return leaderReadyForWaitCheck(session, now);
  }

  /** Whether a due wait must wake the leader now rather than wait for a delivery to carry it. */
  private cannotWait(wait: LeaderWait, session: LeaderWaitSweepSession, now: number): boolean {
    if (wait.state.kind === "unbacked") return quietFor(session, now) >= UNBACKED_WAKE_QUIET_MS;
    if (wait.state.kind !== "ended" || now - wait.state.since < WAIT_CHECK_IDLE_GRACE_MS) return false;
    // A worker still finishing the quest sends its own event, which will carry the ask.
    return !wait.state.finishedQuestIds.some((questId) => this.questWorkerRunning(questId));
  }

  private questWorkerRunning(questId: string): boolean {
    const sessions = [...this.deps.sessions()];
    const workers = sessions.map(
      (session) => (session.board?.get(questId) ?? session.completedBoard?.get(questId))?.worker,
    );
    return workers.some((id) => id && sessions.find((session) => session.id === id)?.isGenerating);
  }
}

const MAIN: ThreadRouteMetadata = { threadKey: "main" };

/**
 * Whether a leader may be woken now: idle, nothing queued for it, quiet for a little while, and
 * its last turn was not interrupted (an interrupt means the user is steering it).
 */
export function leaderReadyForWaitCheck(session: LeaderWaitSweepSession, now: number): boolean {
  if (session.isGenerating || session.pendingMessages.length > 0 || session.queuedTurnStarts > 0) return false;
  if ((session.pendingCodexInputs ?? []).length > 0) return false;
  const last = session.messageHistory.at(-1) as { timestamp?: number } | undefined;
  if (typeof last?.timestamp === "number" && now - last.timestamp < WAIT_CHECK_IDLE_GRACE_MS) return false;
  for (let index = session.messageHistory.length - 1; index >= 0; index -= 1) {
    const entry = session.messageHistory[index]!;
    if (entry.type !== "result") continue;
    return !isTerminalResultInterrupted(entry.data, { explicitInterrupted: entry.interrupted === true });
  }
  return true;
}

function quietFor(session: Pick<LeaderWaitSession, "messageHistory">, now: number): number {
  const last = session.messageHistory.at(-1) as { timestamp?: number } | undefined;
  return typeof last?.timestamp === "number" ? now - last.timestamp : Number.POSITIVE_INFINITY;
}

function relatedQuestIds(leaderId: string, threadKey: string, status: LeaderThreadStatus): string[] {
  const ids = new Set<string>();
  const key = canonicalThreadStatusKey(threadKey);
  if (/^q-\d+$/.test(key)) ids.add(key);
  for (const match of status.summary.matchAll(/\bq-\d+\b/gi)) ids.add(match[0].toLowerCase());
  // Main's requests went to most of the leader's quests; Main waits on its board instead.
  if (key !== "main") for (const questId of questSources.startedIn(threadKey, leaderId)) ids.add(questId);
  return [...ids];
}

function waitState(
  session: LeaderWaitSession,
  threadKey: string,
  status: LeaderThreadStatus,
  quests: ReadonlyArray<readonly [string, WaitQuestInfo | null]>,
  timers: SessionTimer[],
): LeaderWaitState {
  const open = quests.find(([, quest]) => quest && quest.status !== "done");
  if (open) return { kind: "backed", by: `${open[0]} ${open[1]!.status.replace("_", " ")}` };
  const isMain = canonicalThreadStatusKey(threadKey) === "main";
  // Main waits for herd events in general, which come while the leader's board has work on it.
  if (isMain && (session.board?.size ?? 0) > 0) return { kind: "backed", by: "work on your board" };
  const owed = owedSideQuestsForThread(session, status.threadKey || threadKey);
  if (owed.length > 0) return { kind: "backed", by: `side quest ${owed[0]!.questId}` };
  if (hasUnresolvedLeaderNeedsInputForThread(session, status.threadKey || threadKey)) {
    return { kind: "backed", by: "your open question" };
  }
  const timer = timers.find((candidate) => timerConcerns(candidate, threadKey, quests));
  if (timer) return { kind: "backed", by: `timer ${timer.id}` };

  const finished = quests.filter(([, quest]) => (quest?.completedAt ?? 0) > status.timestamp);
  if (finished.length > 0) {
    return {
      kind: "ended",
      why: finished.map(([questId, quest]) => `${questId} is ${quest!.cancelled ? "cancelled" : "done"}`).join(", "),
      since: Math.max(...finished.map(([, quest]) => quest!.completedAt!)),
      finishedQuestIds: finished.map(([questId]) => questId),
    };
  }
  const closedAt = questionClosedSince(session.notifications ?? [], status);
  if (closedAt !== null) {
    return { kind: "ended", why: "your question there was answered or closed", since: closedAt, finishedQuestIds: [] };
  }
  return { kind: "unbacked" };
}

function timerConcerns(
  timer: SessionTimer,
  threadKey: string,
  quests: ReadonlyArray<readonly [string, WaitQuestInfo | null]>,
): boolean {
  const key = canonicalThreadStatusKey(threadKey);
  if (timer.threadKey && canonicalThreadStatusKey(timer.threadKey) === key) return true;
  const text = `${timer.title}\n${timer.description}`.toLowerCase();
  // "main" is an ordinary word in timer text; Main counts only by the timer's destination.
  const names = [...(key === "main" ? [] : [threadAddress(threadKey)]), ...quests.map(([questId]) => questId)];
  return names.some((name) => new RegExp(`\\b${name.replace(/[^a-z0-9-]/g, "")}\\b`).test(text));
}

/** When the latest question in the thread was closed after the mark, or null. */
function questionClosedSince(notifications: SessionNotification[], status: LeaderThreadStatus): number | null {
  const key = canonicalThreadStatusKey(status.threadKey);
  const closed = notifications.filter(
    (notification) =>
      notification.category === "needs-input" &&
      notification.done &&
      (notification.doneAt ?? 0) > status.timestamp &&
      canonicalThreadStatusKey(notification.threadKey ?? notification.questId) === key,
  );
  return closed.length > 0 ? Math.max(...closed.map((notification) => notification.doneAt!)) : null;
}

function pendingRequestIds(session: Pick<LeaderWaitSession, "id" | "messageHistory">, threadKey: string): string[] {
  return buildLeaderThreadResponseState(session, threadKey).projection.pendingMessages.map(
    (message) => message.userMessageId,
  );
}
