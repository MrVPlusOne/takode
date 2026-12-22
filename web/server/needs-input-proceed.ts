/**
 * Going ahead when nobody answers: a question asked with a default answer (`takode notify needs-input
 * --default`) that is still open when its `proceedAt` comes is handed back to the session that asked
 * it, which then does the reversible part the default allows (`shared/working-ahead.ts`). The question
 * stays open for the user and no longer holds a board row in User Checkpoint; Wait for me on the card
 * (`proceedHeldAt`) keeps the asker waiting instead. Checked every 30 seconds; a server that was down
 * at the time goes ahead on its first check.
 */

import { formatNotificationMarkdownLink } from "../shared/notification-link.js";
import { formatQuestJourneyDuration } from "../shared/quest-journey.js";
import { proceedAheadMessage, type ProceedAheadItem } from "../shared/working-ahead.js";
import { markNotificationProceeded } from "./bridge/session-notification-controller.js";
import type { SessionNotification } from "./session-types.js";

type SessionLike = { id: string; notifications?: SessionNotification[] };

export interface ProceedAheadDeps {
  sessions: () => Iterable<SessionLike>;
  /** Whether the session can still act: known to the launcher and not archived. */
  isLive: (sessionId: string) => boolean;
  sessionNum: (sessionId: string) => number | null;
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
    // Recorded first, so a failed delivery never repeats the message on the next check.
    markNotificationProceeded(session, notification, now, this.deps.notificationDeps);
    const summary = notification.summary?.trim() || "your question";
    const sessionNum = this.deps.sessionNum(session.id);
    const text = proceedAheadMessage({
      question:
        sessionNum === null ? `"${summary}"` : formatNotificationMarkdownLink(sessionNum, notification.id, summary),
      items: defaultItems(notification),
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
