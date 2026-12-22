/**
 * Server services about the user's attention, started together at server start: phone alerts for
 * overdue to-dos, follow-up reminders for questions left waiting, whether the user is around
 * (`user-presence.ts`), going ahead on questions with a default answer when nobody answers
 * (`needs-input-proceed.ts`), and nudges for things stalled on the user (`attention-nudges.ts`), which
 * the assistant passes on to their leaders as reminders.
 */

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
import type { PushoverNotifier } from "./pushover.js";
import { getQuest } from "./quest-store.js";
import { getAssistantService } from "./routes/assistant.js";
import { attentionListSessions } from "./routes/attention.js";
import * as sessionNames from "./session-names.js";
import type { SessionStore } from "./session-store.js";
import { getSettings } from "./settings-manager.js";
import { overdueTodosIn, TodoOverdueAlerts } from "./todo-overdue-alerts.js";
import { todoStore } from "./todo-store.js";
import { describeUserStatus, UserPresence } from "./user-presence.js";
import { isActualHumanUserMessage } from "./user-message-classification.js";
import type { CliLauncher } from "./cli-launcher.js";
import type { WsBridge } from "./ws-bridge.js";
import type { BoardRow } from "./session-types.js";

/** Past messages are read into a new presence record this long after start, off the busy startup. */
const BACKFILL_DELAY_MS = 60_000;

export interface UserAttentionServices {
  needsInputReminders: Pick<NeedsInputReminders, "recordUserActivity">;
  userPresence: UserPresence;
  attentionNudges: AttentionNudges;
  /** `describeUserStatus` now. */
  userStatusLine: () => string;
  /** Asks the session stalled items wait in to make them easier to move on (`stalledAttentionMessage`). */
  stalledToSession: (sessionId: string, items: StalledAttentionItem[]) => void;
  destroy: () => void;
}

export async function startUserAttentionServices(deps: {
  launcher: CliLauncher;
  wsBridge: WsBridge;
  sessionStore: SessionStore;
  pushoverNotifier: PushoverNotifier;
  /** Open, unmuted questions waiting for the user. */
  waitingUserQuestions: () => Array<WaitingQuestion & { sessionId: string; questId?: string }>;
}): Promise<UserAttentionServices> {
  const { launcher, wsBridge, pushoverNotifier } = deps;
  const sessions = () => (wsBridge as unknown as { sessions: Map<string, any> }).sessions.values();
  const lastUserMessageAt = () =>
    launcher.listSessions().reduce((latest, info) => Math.max(latest, info.lastUserMessageAt ?? 0), 0);

  const reminderSettings = () => normalizeNeedsInputReminderSettings(getSettings().needsInputReminders);
  const todoOverdueAlerts = new TodoOverdueAlerts({
    listOverdueTodos: async () => overdueTodosIn((await todoStore.snapshot()).items, Date.now()),
    isQuietHour: (at) => isQuietHour(at, reminderSettings()),
    isEnabled: () => getSettings().pushoverEventFilters?.overdueTodos !== false,
    send: (alert) => void pushoverNotifier.sendReminder(alert),
  });
  todoOverdueAlerts.start();
  const needsInputReminders = new NeedsInputReminders({
    getSettings: reminderSettings,
    getWaitingQuestions: deps.waitingUserQuestions,
    getLastUserMessageAt: lastUserMessageAt,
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
  const userStatusLine = () => describeUserStatus(userPresence.status(), Date.now());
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
    // A leader's items go to the assistant, which reminds the leader; a session asking on its own
    // (or a leader while the assistant is paused or not running) is asked itself.
    deliver: (sessionId, items) => {
      const leader = launcher.getSession(sessionId)?.isOrchestrator === true;
      if (leader && getAssistantService()?.stalledOnUser(sessionId, items)) return;
      stalledToSession(sessionId, items);
    },
  });
  attentionNudges.start();

  return {
    needsInputReminders,
    userPresence,
    attentionNudges,
    userStatusLine,
    stalledToSession,
    destroy: () => {
      if (backfillTimer) clearTimeout(backfillTimer);
      needsInputReminders.destroy();
      todoOverdueAlerts.destroy();
      proceedAhead.destroy();
      attentionNudges.destroy();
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
