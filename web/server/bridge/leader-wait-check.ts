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
 * finished, or its question was answered, after the leader marked it; any other unbacked wait
 * older than a day is one nothing will end. Ended waits are raised once, unbacked ones once a day.
 */
import type { BrowserIncomingMessage, SessionNotification } from "../session-types.js";
import type { SessionTimer } from "../timer-types.js";
import type { LeaderThreadStatus } from "../../shared/thread-status-marker.js";
import { canonicalThreadStatusKey } from "../../shared/thread-status-marker.js";
import { threadAddress } from "../../shared/topic-thread-key.js";
import { normalizeThreadKey } from "../../shared/leader-projection.js";
import { isResultStopReasonInterrupted } from "../../shared/result-interruption.js";
import { formatWaitingCheck, THREAD_WAIT_CHECK_SOURCE } from "../../shared/thread-wait-check.js";
import { buildLeaderThreadResponseState, type LeaderThreadResponseSession } from "../leader-thread-response.js";
import { questsOfThreads } from "../thread-requests.js";
import { threadRouteForTarget, type ThreadRouteMetadata } from "../thread-routing-metadata.js";
import { hasUnresolvedLeaderNeedsInputForThread, owedSideQuestsForThread } from "./thread-routing-reminder.js";

/** An unbacked wait younger than this is left alone: the leader may be about to set what backs it. */
export const UNBACKED_WAIT_MIN_AGE_MS = 24 * 60 * 60 * 1000;
/** How often an unbacked wait is raised again while the leader leaves it. */
export const UNBACKED_WAIT_REMIND_EVERY_MS = 24 * 60 * 60 * 1000;
/** A leader is reminded only after this long without new activity, so herd events reach it first. */
export const WAIT_CHECK_IDLE_GRACE_MS = 2 * 60 * 1000;

/** What Takode knows of a quest a wait relates to. */
export interface WaitQuestInfo {
  status: string;
  completedAt?: number;
  cancelled?: boolean;
}

export type LeaderWaitState =
  /** Something will bring news: `by` says what, such as "q-12 in progress". */
  | { kind: "backed"; by: string }
  /** What the thread waited on ended after it was marked: `why` says what, such as "q-12 is done". */
  | { kind: "ended"; why: string }
  /** Nothing Takode knows of will end the wait. */
  | { kind: "unbacked" };

export interface LeaderWait {
  /** The status key, as `leaderThreadStatuses` holds it. */
  threadKey: string;
  status: LeaderThreadStatus;
  /** Quests the wait relates to: the thread's own, those its summary names, those its requests went to. */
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
  board?: ReadonlyMap<string, { questId: string; createdAt: number }>;
  state: {
    leaderThreadStatuses?: Record<string, LeaderThreadStatus>;
    leaderWaitReminders?: Record<string, LeaderWaitReminder>;
  };
}

export interface LeaderWaitDeps {
  loadQuest: (questId: string) => Promise<WaitQuestInfo | null>;
  /** The leader's active timers. */
  timers: SessionTimer[];
}

/** Every thread the leader marks Waiting, with what (if anything) will end its wait. */
export async function describeLeaderWaits(session: LeaderWaitSession, deps: LeaderWaitDeps): Promise<LeaderWait[]> {
  const waiting = Object.entries(session.state.leaderThreadStatuses ?? {}).filter(
    ([, status]) => status.kind === "waiting",
  );
  if (waiting.length === 0) return [];
  const requestQuests = questsOfThreads(
    session.messageHistory,
    waiting.map(([key]) => key),
  );
  // Threads often name the same quests; read each once.
  const quests = new Map<string, Promise<WaitQuestInfo | null>>();
  const loadQuest = (questId: string) => {
    if (!quests.has(questId))
      quests.set(
        questId,
        deps.loadQuest(questId).catch(() => null),
      );
    return quests.get(questId)!;
  };
  const waits: LeaderWait[] = [];
  for (const [threadKey, status] of waiting) {
    const questIds = relatedQuestIds(threadKey, status, requestQuests.get(normalizeThreadKey(threadKey)) ?? []);
    const infos = await Promise.all(questIds.map(async (questId) => [questId, await loadQuest(questId)] as const));
    waits.push({ threadKey, status, questIds, state: waitState(session, threadKey, status, infos, deps.timers) });
  }
  return waits;
}

export type LeaderWaitSweepSession = LeaderWaitSession & Parameters<typeof leaderReadyForWaitCheck>[0];

/**
 * Raise each idle leader's due waits in one Waiting Check message, which wakes it. A leader that is
 * busy is left for a later sweep: its turn may settle the threads anyway. Returns the leaders
 * reminded.
 */
export async function sweepLeaderWaitChecks(
  sessions: Iterable<LeaderWaitSweepSession>,
  now: number,
  deps: {
    isActiveLeader: (sessionId: string) => boolean;
    loadQuest: LeaderWaitDeps["loadQuest"];
    timersFor: (sessionId: string) => SessionTimer[];
    inject: (session: LeaderWaitSweepSession, message: ReturnType<typeof buildLeaderWaitReminder>) => void;
    persistSession: (session: LeaderWaitSweepSession) => void;
  },
): Promise<string[]> {
  const reminded: string[] = [];
  for (const session of [...sessions]) {
    const statuses = Object.values(session.state.leaderThreadStatuses ?? {});
    if (!statuses.some((status) => status.kind === "waiting") || !deps.isActiveLeader(session.id)) continue;
    if (!leaderReadyForWaitCheck(session, now)) continue;
    const waits = await describeLeaderWaits(session, { loadQuest: deps.loadQuest, timers: deps.timersFor(session.id) });
    const due = dueLeaderWaits(waits, session.state.leaderWaitReminders, now);
    // The leader may have started a turn while the quests were read.
    if (due.length === 0 || !leaderReadyForWaitCheck(session, Date.now())) continue;
    recordLeaderWaitReminders(session, due, now);
    deps.persistSession(session);
    deps.inject(session, buildLeaderWaitReminder(session, due));
    reminded.push(session.id);
  }
  return reminded;
}

/** The waits to raise now: ended ones not yet raised for this mark, unbacked ones not raised today. */
export function dueLeaderWaits(
  waits: LeaderWait[],
  reminders: Record<string, LeaderWaitReminder> | undefined,
  now: number,
): LeaderWait[] {
  return waits.filter((wait) => {
    const last = reminders?.[wait.threadKey];
    const raisedForThisMark = last?.messageId === wait.status.messageId;
    if (wait.state.kind === "ended") return !raisedForThisMark;
    if (wait.state.kind !== "unbacked" || now - wait.status.timestamp < UNBACKED_WAIT_MIN_AGE_MS) return false;
    return !raisedForThisMark || now - last.remindedAt >= UNBACKED_WAIT_REMIND_EVERY_MS;
  });
}

/**
 * Whether a leader may be woken now: idle, nothing queued for it, quiet for a little while (so a
 * herd event about the same quest reaches it first), and its last turn was not interrupted (an
 * interrupt means the user is steering it).
 */
export function leaderReadyForWaitCheck(
  session: Pick<LeaderWaitSession, "messageHistory" | "pendingCodexInputs"> & {
    isGenerating: boolean;
    pendingMessages: unknown[];
    queuedTurnStarts: number;
  },
  now: number,
): boolean {
  if (session.isGenerating || session.pendingMessages.length > 0 || session.queuedTurnStarts > 0) return false;
  if ((session.pendingCodexInputs ?? []).length > 0) return false;
  const last = session.messageHistory.at(-1) as { timestamp?: number } | undefined;
  if (typeof last?.timestamp === "number" && now - last.timestamp < WAIT_CHECK_IDLE_GRACE_MS) return false;
  for (let index = session.messageHistory.length - 1; index >= 0; index -= 1) {
    const entry = session.messageHistory[index]!;
    if (entry.type !== "result") continue;
    return !isResultStopReasonInterrupted(entry.data as { stop_reason?: string | null });
  }
  return true;
}

/** The Waiting Check message for `due`, routed to the first of its threads. */
export function buildLeaderWaitReminder(
  session: Pick<LeaderWaitSession, "id" | "messageHistory">,
  due: LeaderWait[],
): { content: string; route: ThreadRouteMetadata; agentSource: typeof THREAD_WAIT_CHECK_SOURCE } {
  const content = formatWaitingCheck(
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
  return {
    content,
    route: threadRouteForTarget(due[0]!.status.threadKey || due[0]!.threadKey),
    agentSource: THREAD_WAIT_CHECK_SOURCE,
  };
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

/**
 * The line added to a Takode message about a finished quest in a thread the leader still marks
 * Waiting, so it settles the thread in the turn that handles the news; null otherwise.
 */
export function finishedQuestWaitNote(
  statuses: Record<string, LeaderThreadStatus> | undefined,
  questId: string,
): string | null {
  const key = canonicalThreadStatusKey(questId);
  const status = Object.entries(statuses ?? {}).find(([threadKey]) => canonicalThreadStatusKey(threadKey) === key)?.[1];
  if (status?.kind !== "waiting") return null;
  return `Your thread ${key} is still marked Waiting ("${status.summary}") and its quest is done: post anything the user still needs there, then mark it Ready, or Waiting with what it waits on now.`;
}

function relatedQuestIds(threadKey: string, status: LeaderThreadStatus, requestQuests: string[]): string[] {
  const ids = new Set<string>();
  const own = canonicalThreadStatusKey(threadKey);
  if (/^q-\d+$/.test(own)) ids.add(own);
  for (const match of status.summary.matchAll(/\bq-\d+\b/gi)) ids.add(match[0].toLowerCase());
  for (const questId of requestQuests) ids.add(questId.toLowerCase());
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
  // Main waits for herd events in general, which come while the leader's board has work on it.
  if (canonicalThreadStatusKey(threadKey) === "main" && (session.board?.size ?? 0) > 0) {
    return { kind: "backed", by: "work on your board" };
  }
  const owed = owedSideQuestsForThread(session, status.threadKey || threadKey);
  if (owed.length > 0) return { kind: "backed", by: `side quest ${owed[0]!.questId}` };
  if (hasUnresolvedLeaderNeedsInputForThread(session, status.threadKey || threadKey)) {
    return { kind: "backed", by: "your open question" };
  }
  const timer = timers.find((candidate) => timerConcerns(candidate, threadKey, quests));
  if (timer) return { kind: "backed", by: `timer ${timer.id}` };

  const finished = quests.filter(([, quest]) => (quest?.completedAt ?? 0) > status.timestamp);
  if (finished.length > 0) {
    const names = finished.map(([questId, quest]) => `${questId} is ${quest!.cancelled ? "cancelled" : "done"}`);
    return { kind: "ended", why: names.join(", ") };
  }
  if (questionAnsweredSince(session.notifications ?? [], status)) {
    return { kind: "ended", why: "your question there was answered" };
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
  const names = [threadAddress(threadKey), ...quests.map(([questId]) => questId)];
  return names.some((name) => new RegExp(`\\b${name.replace(/[^a-z0-9-]/g, "")}\\b`).test(text));
}

function questionAnsweredSince(notifications: SessionNotification[], status: LeaderThreadStatus): boolean {
  const key = canonicalThreadStatusKey(status.threadKey);
  return notifications.some(
    (notification) =>
      notification.category === "needs-input" &&
      notification.done &&
      (notification.doneAt ?? 0) > status.timestamp &&
      canonicalThreadStatusKey(notification.threadKey ?? notification.questId) === key,
  );
}

function pendingRequestIds(session: Pick<LeaderWaitSession, "id" | "messageHistory">, threadKey: string): string[] {
  return buildLeaderThreadResponseState(session, threadKey).projection.pendingMessages.map(
    (message) => message.userMessageId,
  );
}
