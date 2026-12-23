/**
 * Server services about the user's attention, started together at server start: when the phone may
 * ring (`phone-ring-rule.ts`) and its rings for new questions (`question-rings.ts`), phone alerts for
 * overdue to-dos, follow-up reminders for questions left waiting, whether the user is around
 * (`user-presence.ts`), going ahead on questions with a default answer when nobody answers
 * (`needs-input-proceed.ts`), nudges for things stalled on the user (`attention-nudges.ts`), and
 * quiet mode, which silences every notification (`quiet-mode.ts`).
 */

import { setUserAvailability } from "./bridge/attention-triage.js";
import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import { normalizeNeedsInputReminderSettings } from "../shared/needs-input-reminder-settings.js";
import {
  STALLED_ATTENTION_SOURCE,
  stalledAttentionMessage,
  WORKING_AHEAD_SOURCE,
  type StalledAttentionItem,
} from "../shared/working-ahead.js";
import { collectActivityDocuments } from "./activity-documents.js";
import { AttentionNudges } from "./attention-nudges.js";
import { buildAttentionList } from "./attention-list.js";
import { getSessionNotificationDeps } from "./ws-bridge-deps.js";
import { isQuietHour, NeedsInputReminders, type WaitingQuestion } from "./needs-input-reminders.js";
import { ProceedAhead, repliedSince } from "./needs-input-proceed.js";
import { questsGuardedBy } from "./bridge/worked-ahead.js";
import { phoneMayRingAt, type RingFacts } from "./phone-ring-rule.js";
import type { PushoverNotifier } from "./pushover.js";
import { QuestionRings } from "./question-rings.js";
import { getQuest } from "./quest-store.js";
import { attentionListSessions } from "./routes/attention.js";
import * as sessionNames from "./session-names.js";
import type { SessionStore } from "./session-store.js";
import { getSettings } from "./settings-manager.js";
import { overdueTodosIn, TodoOverdueAlerts } from "./todo-overdue-alerts.js";
import { todoStore } from "./todo-store.js";
import { maySound, QuietMode, setQuietMode } from "./quiet-mode.js";
import { describeUserStatus, UserPresence } from "./user-presence.js";
import { isActualHumanUserMessage } from "./user-message-classification.js";
import type { CliLauncher } from "./cli-launcher.js";
import type { WsBridge } from "./ws-bridge.js";
import type { BoardRow, SessionNotification } from "./session-types.js";

/** Past messages are read into a new presence record this long after start, off the busy startup. */
const BACKFILL_DELAY_MS = 60_000;

export interface UserAttentionServices {
  needsInputReminders: Pick<NeedsInputReminders, "recordUserActivity">;
  userPresence: UserPresence;
  attentionNudges: AttentionNudges;
  quietMode: QuietMode;
  /** `describeUserStatus` now. */
  userStatusLine: () => string;
  destroy: () => void;
}

export async function startUserAttentionServices(deps: {
  launcher: CliLauncher;
  wsBridge: WsBridge;
  sessionStore: SessionStore;
  pushoverNotifier: PushoverNotifier;
  /** Open questions waiting for the user, not muted or in Later. */
  waitingUserQuestions: () => Array<
    WaitingQuestion & { sessionId: string; questId?: string; notification: SessionNotification }
  >;
}): Promise<UserAttentionServices> {
  const { launcher, wsBridge, pushoverNotifier } = deps;
  const sessions = () => (wsBridge as unknown as { sessions: Map<string, any> }).sessions.values();
  const lastUserMessageAt = () =>
    launcher.listSessions().reduce((latest, info) => Math.max(latest, info.lastUserMessageAt ?? 0), 0);

  const quietMode = new QuietMode();
  await quietMode.load();
  setQuietMode(quietMode);
  const reminderSettings = () => normalizeNeedsInputReminderSettings(getSettings().needsInputReminders);
  const todoOverdueAlerts = new TodoOverdueAlerts({
    listOverdueTodos: async () => overdueTodosIn((await todoStore.snapshot()).items, Date.now()),
    isQuietHour: (at) => isQuietHour(at, reminderSettings()) || !maySound(),
    isEnabled: () => getSettings().pushoverEventFilters?.overdueTodos !== false,
    send: (alert) => void pushoverNotifier.sendReminder(alert),
  });
  todoOverdueAlerts.start();
  const needsInputReminders = new NeedsInputReminders({
    getSettings: reminderSettings,
    // One whose own ring is still to come is not followed up yet.
    getWaitingQuestions: () => {
      const waiting = deps.waitingUserQuestions();
      return pushoverNotifier.questionsRing() ? waiting.filter(({ notification }) => !notification.ringDue) : waiting;
    },
    // The end of quiet mode sends what it held back (`releaseHeld`), so the follow-ups count from there.
    getLastUserMessageAt: () => Math.max(lastUserMessageAt(), quietMode.lastEndedAt()),
    isQuiet: () => !maySound(),
    describe: async (question) =>
      (question.questId && (await getQuest(question.questId))?.title) ||
      sessionNames.getName(question.sessionId) ||
      question.sessionId.slice(0, 8),
    getOverdueTodos: () => todoOverdueAlerts.listAlerted(),
    send: (alert) => void pushoverNotifier.sendReminder(alert),
  });
  needsInputReminders.start();

  const userPresence = new UserPresence({ getLastUserMessageAt: lastUserMessageAt });
  await userPresence.load();
  quietMode.onChange((quiet) => {
    wsBridge.broadcastGlobal({ type: "quiet_mode_updated", quiet });
    if (quiet) return;
    // Everything that waited for it rings as one alert.
    todoOverdueAlerts
      .takeDue()
      .catch((error) => {
        console.error("[todo-overdue-alerts] Check failed:", error);
        return [];
      })
      .then((overdue) => pushoverNotifier.releaseHeld(overdue));
  });
  const userStatusLine = () => describeUserStatus(userPresence.status(), Date.now());

  const ringFacts = (): RingFacts => ({
    lastActiveAt: userPresence.status().lastActiveAt,
    viewing: pushoverNotifier.isPhoneViewing(),
  });
  pushoverNotifier.mayRingAt = (now) => phoneMayRingAt(ringFacts(), now);
  const questionRings = new QuestionRings({
    dueQuestions: () =>
      deps
        .waitingUserQuestions()
        .filter(({ notification }) => notification.ringDue)
        .map(({ sessionId, askedAt, notification }) => ({
          sessionId,
          notificationId: notification.id,
          summary: notification.summary ?? "",
          askedAt,
          ...(notification.threadKey ? { threadKey: notification.threadKey } : {}),
          ...(notification.messageId ? { messageId: notification.messageId } : {}),
        })),
    facts: ringFacts,
    delayMs: () => getSettings().pushoverDelaySeconds * 1_000,
    isEnabled: () => pushoverNotifier.questionsRing(),
    send: (questions) => pushoverNotifier.sendQuestions(questions),
    markRung: (questions) => {
      for (const { sessionId, notificationId } of questions) {
        const session = wsBridge.getSession(sessionId);
        const question = session?.notifications.find((n) => n.id === notificationId);
        if (!session || !question) continue;
        delete question.ringDue;
        wsBridge.persistSessionById(sessionId);
      }
    },
  });
  pushoverNotifier.takeDueQuestions = () => questionRings.takeDue();
  questionRings.start();

  // The attention order counts a stated time's lead in hours the user is usually around.
  setUserAvailability(() => {
    const { usualAway, away } = userPresence.status();
    return usualAway || away ? { usualAway, away: away ? { since: away.since, until: away.until } : null } : null;
  });
  const backfillTimer = userPresence.needsBackfill()
    ? setTimeout(() => {
        backfillPresence(userPresence, deps).catch((error) => console.error("[user-presence] Backfill failed:", error));
      }, BACKFILL_DELAY_MS)
    : null;
  backfillTimer?.unref?.();

  const stalledToSession = (sessionId: string, items: StalledAttentionItem[]) =>
    void wsBridge.injectUserMessage(
      sessionId,
      stalledAttentionMessage(items, userStatusLine()),
      STALLED_ATTENTION_SOURCE,
    );

  const isLive = (sessionId: string) => {
    const info = launcher.getSession(sessionId);
    return !!info && !info.archived;
  };
  const proceedAhead = new ProceedAhead({
    sessions,
    isLive,
    sessionNum: (sessionId) => launcher.getSessionNum(sessionId) ?? null,
    isLeader: (sessionId) => launcher.getSession(sessionId)?.isOrchestrator === true,
    herdedBy: (sessionId) => launcher.getSession(sessionId)?.herdedBy ?? undefined,
    guardedQuests: (session, notification) => questsGuardedBy(session, notification, sessions()),
    userStatusLine,
    notificationDeps: {
      ...getSessionNotificationDeps(wsBridge),
      broadcastBoard: (session, board: BoardRow[], completedBoard: BoardRow[]) =>
        wsBridge.broadcastToSession(session.id, {
          type: "board_updated",
          board,
          completedBoard,
          rowSessionStatuses: wsBridge.getBoardRowSessionStatuses(session.id, board, completedBoard),
        } as any),
      invalidateLeaderThreadTabsForQuestIds: (questIds) =>
        void wsBridge.invalidateLeaderThreadTabsForQuestIds(questIds),
    },
    inject: (sessionId, text, threadRoute) =>
      void wsBridge.injectUserMessage(sessionId, text, WORKING_AHEAD_SOURCE, undefined, threadRoute),
  });
  proceedAhead.start();

  const attentionNudges = new AttentionNudges({
    listEntries: () => buildAttentionList(attentionListSessions({ launcher, wsBridge })),
    isHeld: (entry) =>
      entry.kind === "question" &&
      wsBridge.getSession(entry.sessionId)?.notifications.find((n) => n.id === entry.ref)?.proceedHeldAt !== undefined,
    userActedSince: (entry, since) => userActedInThread(wsBridge.getSession(entry.sessionId), entry, since, launcher),
    presence: userPresence,
    // Straight to the session, the leader included: a nudge handed to the assistant was counted before
    // any leader had it, and lost on a restart.
    deliver: stalledToSession,
  });
  attentionNudges.start();

  return {
    needsInputReminders,
    userPresence,
    attentionNudges,
    quietMode,
    userStatusLine,
    destroy: () => {
      if (backfillTimer) clearTimeout(backfillTimer);
      needsInputReminders.destroy();
      questionRings.destroy();
      todoOverdueAlerts.destroy();
      proceedAhead.destroy();
      attentionNudges.destroy();
      quietMode.destroy();
      void quietMode.flush();
      void userPresence.flush();
    },
  };
}

/**
 * Reads the times of the user's messages from the last 30 days into a new presence record, so the
 * usual away hours and the online time of waiting items are known from the start. Live sessions are
 * read from memory, archived ones from their saved activity records; one session at a time, yielding
 * between them.
 */
async function backfillPresence(
  presence: UserPresence,
  sources: { launcher: CliLauncher; wsBridge: WsBridge; sessionStore: SessionStore },
): Promise<void> {
  const since = Date.now() - 30 * 24 * 3_600_000;
  const { documents } = await collectActivityDocuments(sources, {
    spaceOf: () => "",
    spaces: null,
    since,
    loadArchived: false,
  });
  const times: number[] = [];
  for (const document of documents) {
    if (document.activity) times.push(...document.activity.asks.map((ask) => ask.at));
    for (const message of document.messageHistory ?? []) {
      const at = (message as { timestamp?: unknown }).timestamp;
      if (typeof at === "number" && at >= since && isActualHumanUserMessage(message as any)) times.push(at);
    }
    await yieldToEventLoop();
  }
  presence.backfill(times);
}

/** Whether the user answered or dismissed something in the entry's thread, or wrote there, since `since`. */
function userActedInThread(
  session: ReturnType<WsBridge["getSession"]>,
  entry: { sessionId: string; thread: string | null; ref: string | null },
  since: number,
  launcher: CliLauncher,
): boolean {
  if (!session) return false;
  const thread = entry.thread ?? undefined;
  const inThread = (n: { id: string; threadKey?: string; questId?: string }) =>
    thread ? n.threadKey === thread || n.questId === thread : n.id === entry.ref;
  if (session.notifications.some((n) => inThread(n) && (n.userDoneAt ?? 0) > since)) return true;
  const info = launcher.getSession(entry.sessionId);
  return repliedSince(
    session.messageHistory,
    {
      id: "",
      category: "needs-input",
      timestamp: since,
      messageId: null,
      done: false,
      ...(thread ? { threadKey: thread } : {}),
    },
    { leader: info?.isOrchestrator === true },
  );
}
