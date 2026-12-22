/**
 * Going ahead when nobody answers: a question asked with a default answer (`takode notify needs-input
 * --default`) that is still open when its `proceedAt` comes is handed back to the session that asked
 * it, which then does the reversible part the default allows (`shared/working-ahead.ts`). The question
 * stays open for the user; it stops holding a User Checkpoint Takode added only when every question on
 * its card has a default. Wait for me on the card (`proceedHeldAt`) keeps the asker waiting instead, and
 * so does the user writing in the question's thread after it was asked: then the asker decides what that
 * reply means. Checked every 30 seconds; a server that was down at the time goes ahead on its first check.
 */

import { formatNotificationMarkdownLink } from "../shared/notification-link.js";
import { formatQuestJourneyDuration } from "../shared/quest-journey.js";
import { leaderResponseMessageIsAssociatedWithThread } from "../shared/leader-thread-response-routing.js";
import { proceedAheadMessage, type ProceedAheadItem } from "../shared/working-ahead.js";
import { holdNotificationProceed, markNotificationProceeded } from "./bridge/session-notification-controller.js";
import type { BrowserIncomingMessage, SessionNotification } from "./session-types.js";
import { isActualHumanUserMessage } from "./user-message-classification.js";

type SessionLike = {
  id: string;
  notifications?: SessionNotification[];
  messageHistory?: BrowserIncomingMessage[];
  /** A Codex session's inputs not delivered yet: a reply waiting here counts too. */
  pendingCodexInputs?: Array<{ content: string; timestamp: number; agentSource?: { sessionId: string } }>;
};

export interface ProceedAheadDeps {
  sessions: () => Iterable<SessionLike>;
  /** Whether the session can still act: known to the launcher and not archived. */
  isLive: (sessionId: string) => boolean;
  sessionNum: (sessionId: string) => number | null;
  isLeader: (sessionId: string) => boolean;
  /** The leader herding a worker session, whose messages count as replies to the worker's questions. */
  herdedBy: (sessionId: string) => string | undefined;
  /** The quests whose work may not land while the question stays open (`questsGuardedBy`). */
  guardedQuests: (session: SessionLike, notification: SessionNotification) => string[];
  /** `describeUserStatus` now. */
  userStatusLine: () => string;
  /** Deps for updating the notification and the board (`NotificationDoneDeps`). */
  notificationDeps: Parameters<typeof markNotificationProceeded>[3];
  /** Delivers the No answer yet message (`PROCEED_AHEAD_SOURCE`), in the question's thread when it has one. */
  inject: (sessionId: string, text: string, threadRoute?: { threadKey: string; questId?: string }) => void;
  now?: () => number;
}

const CHECK_INTERVAL_MS = 30_000;

export class ProceedAhead {
  private readonly now: () => number;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly deps: ProceedAheadDeps) {
    this.now = deps.now ?? Date.now;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      try {
        this.check();
      } catch (error) {
        console.error("[needs-input-proceed] Check failed:", error);
      }
    }, CHECK_INTERVAL_MS);
    this.timer.unref?.();
  }

  destroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Hands every due question back to its asker. Returns how many went ahead. */
  check(): number {
    const now = this.now();
    let count = 0;
    for (const session of this.deps.sessions()) {
      if (!this.deps.isLive(session.id)) continue;
      for (const notification of session.notifications ?? []) {
        if (!isDue(notification, now)) continue;
        this.proceed(session, notification, now);
        count++;
      }
    }
    return count;
  }

  private proceed(session: SessionLike, notification: SessionNotification, now: number): void {
    const replyOptions = { leader: this.deps.isLeader(session.id), herdLeaderId: this.deps.herdedBy(session.id) };
    const pending = (session.pendingCodexInputs ?? []).map((input) => ({ ...input, type: "user_message" as const }));
    const replied =
      repliedSince(pending as never, notification, replyOptions) ||
      repliedSince(session.messageHistory ?? [], notification, replyOptions);
    if (replied) {
      holdNotificationProceed(session, notification.id, this.deps.notificationDeps, "reply");
      return;
    }
    const guardedQuestIds = this.deps.guardedQuests(session, notification);
    const items = defaultItems(notification);
    const stillWaiting = (notification.questions ?? []).filter((q) => !q.defaultAnswer).map((q) => q.prompt);
    // Recorded first, so a failed delivery never repeats the message on the next check.
    markNotificationProceeded(session, notification, now, this.deps.notificationDeps, {
      releaseCheckpoint: stillWaiting.length === 0,
      guardedQuestIds,
    });
    const summary = notification.summary?.trim() || "your question";
    const sessionNum = this.deps.sessionNum(session.id);
    const text = proceedAheadMessage({
      question:
        sessionNum === null ? `"${summary}"` : formatNotificationMarkdownLink(sessionNum, notification.id, summary),
      questionId: notification.id.replace(/^n-/, ""),
      items,
      stillWaiting,
      guardedQuestIds,
      waited: formatQuestJourneyDuration(now - notification.timestamp),
      userStatus: this.deps.userStatusLine(),
    });
    const threadKey = notification.threadKey?.trim();
    this.deps.inject(
      session.id,
      text,
      threadKey ? { threadKey, ...(notification.questId ? { questId: notification.questId } : {}) } : undefined,
    );
  }
}

function isDue(notification: SessionNotification, now: number): boolean {
  return (
    notification.category === "needs-input" &&
    !notification.done &&
    notification.proceedAt !== undefined &&
    notification.proceedAt <= now &&
    notification.proceededAt === undefined &&
    notification.proceedHeldAt === undefined
  );
}

/** The questions with a default answer, each with the answer to go ahead with. */
export function defaultItems(notification: SessionNotification): ProceedAheadItem[] {
  if (notification.questions?.length) {
    return notification.questions.flatMap((question) =>
      question.defaultAnswer ? [{ prompt: question.prompt, defaultAnswer: question.defaultAnswer }] : [],
    );
  }
  return notification.defaultAnswer
    ? [{ prompt: notification.summary?.trim() || "(question)", defaultAnswer: notification.defaultAnswer }]
    : [];
}

/**
 * Whether the user wrote in the question's thread after it was asked (for a worker, its leader counts as
 * the user). Then the asker, not the timer, decides what that reply means.
 */
export function repliedSince(
  history: readonly BrowserIncomingMessage[],
  notification: SessionNotification,
  options: { leader: boolean; herdLeaderId?: string },
): boolean {
  for (let index = history.length - 1; index >= 0; index--) {
    const message = history[index]!;
    const fields = message as { timestamp?: number; agentSource?: { sessionId: string } };
    if (typeof fields.timestamp === "number" && fields.timestamp <= notification.timestamp) break;
    if (message.type !== "user_message") continue;
    const fromUser =
      isActualHumanUserMessage(message) ||
      (options.herdLeaderId !== undefined && fields.agentSource?.sessionId === options.herdLeaderId);
    if (!fromUser) continue;
    if (!options.leader) return true;
    const threadKey = notification.threadKey?.trim();
    if (!threadKey || leaderResponseMessageIsAssociatedWithThread(message as never, threadKey)) return true;
  }
  return false;
}
