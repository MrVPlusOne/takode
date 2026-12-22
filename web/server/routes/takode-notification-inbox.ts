import { getAssistantService } from "./assistant.js";
import { normalizeThreadTarget } from "../../shared/thread-routing.js";
import type { Context, Hono } from "hono";
import {
  holdNotificationProceed as holdNotificationProceedController,
  markQuestionSeen,
} from "../bridge/session-notification-controller.js";
import { questWorkerOf } from "../bridge/worked-ahead.js";
import { repliedSince } from "../needs-input-proceed.js";
import { WORKING_AHEAD_SOURCE, waitForUserMessage } from "../../shared/working-ahead.js";
import { questionLink } from "./notification-question-link.js";
import {
  getUserVisibleSessionNotifications,
  markAllNotificationsDone as markAllNotificationsDoneController,
  markNotificationDone as markNotificationDoneController,
  setNotificationMuted as setNotificationMutedController,
  snoozeNotification as snoozeNotificationController,
} from "../bridge/session-registry-controller.js";
import { cancelThreadReminder, setThreadReminder } from "../bridge/thread-reminders.js";
import { bringAttentionItemToTop } from "../bridge/attention-triage.js";
import { acknowledgeMonitoredResultsRead } from "../thread-monitoring.js";
import type { RouteContext } from "./context.js";
import { reportNeedsInputDismissals, snapshotNeedsInputForDismissal } from "./notification-dismissal-events.js";

type NotificationPersistDeps = Parameters<typeof markNotificationDoneController>[3];

const MAX_SNOOZE_MS = 30 * 24 * 60 * 60 * 1000;

export function registerTakodeNotificationInboxRoutes(
  api: Hono,
  ctx: RouteContext,
  notificationPersistDeps: NotificationPersistDeps,
) {
  const { wsBridge, authenticateTakodeCaller, resolveId } = ctx;

  api.post("/sessions/:id/notifications/needs-input/:notificationId/resolve", async (c) => {
    const auth = authenticateTakodeCaller(c);
    if ("response" in auth) return auth.response;

    const id = resolveId(c.req.param("id") ?? "");
    if (!id) return c.json({ error: "Session not found" }, 404);
    if (id !== auth.callerId) {
      return c.json({ error: "Can only resolve notifications for your own session" }, 403);
    }

    const numericId = Number.parseInt(c.req.param("notificationId") ?? "", 10);
    if (!Number.isInteger(numericId) || numericId <= 0) {
      return c.json({ error: "notificationId must be a positive integer" }, 400);
    }

    const session = wsBridge.getSession(id);
    if (!session) return c.json({ error: "Session not found" }, 404);

    const rawNotificationId = `n-${numericId}`;
    const notification = session.notifications.find(
      (entry) => entry.id === rawNotificationId && entry.category === "needs-input",
    );
    if (!notification) return c.json({ error: "Notification not found" }, 404);
    // Work went ahead on its default: only the user's reply settles it, so an asker cannot lift the
    // landing guard by resolving or replacing the question.
    const info = ctx.launcher.getSession(id);
    const replyOptions = { leader: info?.isOrchestrator === true, herdLeaderId: info?.herdedBy ?? undefined };
    if (
      notification.proceededAt !== undefined &&
      !notification.done &&
      !repliedSince(session.messageHistory, notification, replyOptions)
    ) {
      return c.json(
        {
          error: `Work went ahead on this question's default, so it stays open until the user answers or replies in its thread. To make it easier, replace it with a shorter one: takode notify needs-input ... --replaces ${numericId}`,
        },
        409,
      );
    }
    const wasDone = notification.done;
    markNotificationDoneController(session, rawNotificationId, true, notificationPersistDeps);
    return c.json({ ok: true, notificationId: numericId, rawNotificationId, changed: !wasDone });
  });

  const setNeedsInputMuted = async (c: Context, muted: boolean) => {
    const auth = authenticateTakodeCaller(c);
    if ("response" in auth) return auth.response;

    const id = resolveId(c.req.param("id") ?? "");
    if (!id) return c.json({ error: "Session not found" }, 404);
    if (id !== auth.callerId) {
      return c.json({ error: "Can only mute notifications for your own session" }, 403);
    }

    const numericId = Number.parseInt(c.req.param("notificationId") ?? "", 10);
    if (!Number.isInteger(numericId) || numericId <= 0) {
      return c.json({ error: "notificationId must be a positive integer" }, 400);
    }

    const session = wsBridge.getSession(id);
    if (!session) return c.json({ error: "Session not found" }, 404);

    const rawNotificationId = `n-${numericId}`;
    const notification = session.notifications.find(
      (entry) => entry.id === rawNotificationId && entry.category === "needs-input",
    );
    if (!notification) return c.json({ error: "Notification not found" }, 404);
    if (notification.done) return c.json({ error: "Cannot mute a resolved notification" }, 409);

    const wasMuted = notification.muted === true;
    setNotificationMutedController(session, rawNotificationId, muted, notificationPersistDeps);
    return c.json({ ok: true, notificationId: numericId, rawNotificationId, muted, changed: wasMuted !== muted });
  };

  api.post("/sessions/:id/notifications/needs-input/:notificationId/mute", (c) => setNeedsInputMuted(c, true));

  api.post("/sessions/:id/notifications/needs-input/:notificationId/unmute", (c) => setNeedsInputMuted(c, false));

  api.post("/sessions/:id/notifications/:notifId/muted", async (c) => {
    const id = resolveId(c.req.param("id"));
    if (!id) return c.json({ error: "Session not found" }, 404);
    const notifId = c.req.param("notifId");
    const body = await c.req.json().catch(() => ({}));
    const muted = body.muted === true;
    const session = wsBridge.getSession(id);
    if (!session) return c.json({ error: "Session not found" }, 404);
    const notification = session.notifications.find(
      (entry) => entry.id === notifId && entry.category === "needs-input",
    );
    if (!notification) return c.json({ error: "Notification not found" }, 404);
    if (notification.done) return c.json({ error: "Cannot mute a resolved notification" }, 409);

    const wasMuted = notification.muted === true;
    const ok = setNotificationMutedController(session, notifId, muted, notificationPersistDeps);
    if (!ok) return c.json({ error: "Notification not found" }, 404);
    return c.json({
      ok: true,
      notificationId: notifId,
      rawNotificationId: notifId,
      muted,
      changed: wasMuted !== muted,
      notification,
    });
  });

  /** The user's browser showed them a question for a moment, so the phone need not ring for it. */
  api.post("/sessions/:id/notifications/:notifId/seen", (c) => {
    const id = resolveId(c.req.param("id"));
    const session = id ? wsBridge.getSession(id) : undefined;
    if (!session) return c.json({ error: "Session not found" }, 404);
    return markQuestionSeen(session, c.req.param("notifId"), notificationPersistDeps)
      ? c.json({ ok: true })
      : c.json({ error: "No such open question" }, 404);
  });

  /** Wait for me: the asker of a question with a default answer waits for the user instead of going ahead. */
  api.post("/sessions/:id/notifications/:notifId/hold-proceed", (c) => {
    const id = resolveId(c.req.param("id"));
    const session = id ? wsBridge.getSession(id) : undefined;
    if (!session) return c.json({ error: "Session not found" }, 404);
    const notifId = c.req.param("notifId");
    const notification = session.notifications.find((entry) => entry.id === notifId);
    const wentAhead = notification?.proceededAt !== undefined && notification.proceedHeldAt === undefined;
    if (!notification || !holdNotificationProceedController(session, notifId, notificationPersistDeps)) {
      return c.json({ error: "No open question that would go ahead" }, 404);
    }
    // Work already went ahead: the asker and the worker doing the quest's work both stop.
    if (wentAhead) {
      const text = waitForUserMessage(questionLink(ctx, session.id, notification));
      for (const target of [session.id, questWorkerOf(session, notification)]) {
        if (target) wsBridge.injectUserMessage(target, text, WORKING_AHEAD_SOURCE);
      }
    }
    return c.json({ ok: true, notification });
  });

  api.post("/sessions/:id/notifications/:notifId/snooze", async (c) => {
    const id = resolveId(c.req.param("id"));
    if (!id) return c.json({ error: "Session not found" }, 404);
    const notifId = c.req.param("notifId");
    const body = await c.req.json().catch(() => ({}));
    const durationMs = body.durationMs;
    if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs < 60_000) {
      return c.json({ error: "durationMs must be at least one minute" }, 400);
    }
    if (durationMs > MAX_SNOOZE_MS) return c.json({ error: "Snooze can last at most 30 days" }, 400);
    const session = wsBridge.getSession(id);
    if (!session) return c.json({ error: "Session not found" }, 404);
    const notification = session.notifications.find(
      (entry) => entry.id === notifId && entry.category === "needs-input",
    );
    if (!notification) return c.json({ error: "Notification not found" }, 404);
    if (notification.done) return c.json({ error: "Cannot snooze a resolved notification" }, 409);

    snoozeNotificationController(session, notifId, Date.now() + durationMs, notificationPersistDeps);
    // A question in the user's Later: when the snooze ends it comes back to its place, not to Later.
    if (session.state.leaderTriage?.[notifId]?.notNowAt !== undefined) {
      bringAttentionItemToTop(session, notifId, { persistSession: () => wsBridge.persistSessionById(session.id) });
    }
    return c.json({ ok: true, notification });
  });

  // "Remind me later" for a leader thread the user has read but cannot act on yet.
  const reminderDeps = { persistSession: (session: { id: string }) => wsBridge.persistSessionById(session.id) };
  const leaderSessionFor = (c: Context) => {
    const id = resolveId(c.req.param("id") ?? "");
    const session = id ? wsBridge.getSession(id) : undefined;
    return session?.state.isOrchestrator ? session : null;
  };
  api.post("/sessions/:id/thread-reminders", async (c) => {
    const session = leaderSessionFor(c);
    if (!session) return c.json({ error: "Leader session not found" }, 404);
    const body = await c.req.json().catch(() => ({}));
    const { threadKey, durationMs, messageId } = body as Record<string, unknown>;
    if (typeof threadKey !== "string" || !normalizeThreadTarget(threadKey)) {
      return c.json({ error: "threadKey must be main, a quest ID or a topic thread" }, 400);
    }
    if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs < 60_000) {
      return c.json({ error: "durationMs must be at least one minute" }, 400);
    }
    if (durationMs > MAX_SNOOZE_MS) return c.json({ error: "A reminder can be at most 30 days away" }, 400);
    const reminder = setThreadReminder(
      session,
      {
        threadKey: normalizeThreadTarget(threadKey)!.threadKey,
        remindAt: Date.now() + durationMs,
        ...(typeof messageId === "string" && messageId ? { messageId } : {}),
      },
      reminderDeps,
    );
    return c.json({ ok: true, reminder });
  });
  api.delete("/sessions/:id/thread-reminders/:threadKey", (c) => {
    const session = leaderSessionFor(c);
    if (!session) return c.json({ error: "Leader session not found" }, 404);
    return c.json({ ok: true, cancelled: cancelThreadReminder(session, c.req.param("threadKey"), reminderDeps) });
  });

  api.post("/sessions/:id/notifications/:notifId/done", async (c) => {
    const id = resolveId(c.req.param("id"));
    if (!id) return c.json({ error: "Session not found" }, 404);
    const notifId = c.req.param("notifId");
    const body = await c.req.json().catch(() => ({}));
    const done = body.done !== false;
    const session = wsBridge.getSession(id);
    if (!session) return c.json({ error: "Session not found" }, 404);
    const before = snapshotNeedsInputForDismissal(session);
    const ok = markNotificationDoneController(session, notifId, done, notificationPersistDeps, {
      ...(done
        ? { resolutionNotice: "pending" as const, resolutionNoticeSource: "manual" as const, byUser: true }
        : {}),
    });
    if (!ok) return c.json({ error: "Notification not found" }, 404);
    if (done) reportNeedsInputDismissals(ctx, session, before);
    if (done) settleReadThreads(session, notifId);
    const read = done && session.notifications.find((notification) => notification.id === notifId);
    if (
      read &&
      read.category === "review" &&
      read.messageId &&
      acknowledgeMonitoredResultsRead(session, read.messageId)
    )
      wsBridge.persistSessionById(session.id);
    return c.json({ ok: true });
  });

  api.post("/sessions/:id/notifications/done-all", async (c) => {
    const id = resolveId(c.req.param("id"));
    if (!id) return c.json({ error: "Session not found" }, 404);
    const body = await c.req.json().catch(() => ({}));
    const done = body.done !== false;
    const session = wsBridge.getSession(id);
    if (!session) return c.json({ error: "Session not found" }, 404);
    const before = snapshotNeedsInputForDismissal(session);
    const count = markAllNotificationsDoneController(session, done, notificationPersistDeps, {
      ...(done ? { resolutionNotice: "pending" as const, resolutionNoticeSource: "manual" as const } : {}),
    });
    if (done) reportNeedsInputDismissals(ctx, session, before);
    if (done) settleReadThreads(session);
    return c.json({ ok: true, count });
  });

  api.get("/sessions/:id/notifications", (c) => {
    const id = resolveId(c.req.param("id"));
    if (!id) return c.json({ error: "Session not found" }, 404);
    const session = wsBridge.getSession(id);
    // `visible=1` returns the list browsers hold for the session: results already read or in
    // closed tabs left out, as when deciding which result an unread thread opens at.
    const all =
      c.req.query("visible") === "1" && session ? getUserVisibleSessionNotifications(session) : session?.notifications;
    // `ids=n-3,n-7` returns only those, for links to them: a leader's whole list can be megabytes.
    const ids = c.req.query("ids")?.split(",");
    const notifications = (all ?? []).filter(
      (notification: { id?: string; category?: unknown }) =>
        (notification.category === "needs-input" || notification.category === "review") &&
        (!ids || (notification.id !== undefined && ids.includes(notification.id))),
    );
    return c.json(notifications);
  });
}

/**
 * Reading the last unread answer of a thread the user started settles it (it leaves the Threads
 * menu's Active section; the assistant then checks whether it continues an earlier one). Checks the threads
 * of the given notifications, or of all of them.
 */
function settleReadThreads(
  session: { id: string; notifications?: Array<{ id: string; threadKey?: string; category?: string; done?: boolean }> },
  notifId?: string,
): void {
  const notifications = session.notifications ?? [];
  const keys = new Set(
    notifications
      .filter((notification) => !notifId || notification.id === notifId)
      .map((notification) => notification.threadKey ?? "")
      .filter((key) => key.startsWith("topic:")),
  );
  for (const threadKey of keys) {
    const unreadLeft = notifications.some(
      (notification) =>
        notification.threadKey === threadKey && notification.category === "review" && !notification.done,
    );
    if (!unreadLeft) getAssistantService()?.threadRead(session.id, threadKey);
  }
}
