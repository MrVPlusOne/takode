import type { Hono } from "hono";
import { firstUnreadResult } from "../../shared/first-unread-result.js";
import { isTopicThreadKey, isQuestThreadKey, normalizeThreadTarget } from "../../shared/thread-routing.js";
import { preloadThreadWindow } from "../bridge/thread-window-sender.js";
import type { CliLauncher } from "../cli-launcher.js";
import type { SessionNotification } from "../session-types.js";
import type { WsBridge } from "../ws-bridge.js";

export interface ThreadWindowRouteDeps {
  launcher: CliLauncher;
  wsBridge: WsBridge;
  resolveId: (idOrNum: string) => string | null;
}

/**
 * `GET /sessions/:id/thread-window`: a leader's thread window ahead of opening the thread, as the
 * `thread_window_sync` message the browser would get then. `message` is where opening lands; without
 * it, the thread's first unread result. `held` (with its item counts) names the window the browser
 * has, to get only what changed.
 */
export function registerThreadWindowRoute(api: Hono, deps: ThreadWindowRouteDeps): void {
  api.get("/sessions/:id/thread-window", (c) => {
    const sessionId = deps.resolveId(c.req.param("id"));
    const session = sessionId ? deps.wsBridge.getSession(sessionId) : null;
    if (!sessionId || !session) return c.json({ error: "Session not found" }, 404);
    if (deps.launcher.getSession(sessionId)?.isOrchestrator !== true) return c.json({ error: "Not a leader" }, 409);
    const threadKey = normalizeThreadTarget(c.req.query("thread") ?? "")?.threadKey;
    if (!threadKey || !(isQuestThreadKey(threadKey) || isTopicThreadKey(threadKey)))
      return c.json({ error: "thread must name a quest or a topic thread" }, 400);

    const count = (name: string, fallback: number) => Math.max(1, Math.min(200, Number(c.req.query(name)) || fallback));
    const targetMessageId = c.req.query("message") || firstUnreadMessageId(session.notifications, threadKey);
    const held = c.req.query("held");
    if (!targetMessageId && !held) return c.json({ message: null });
    return c.json({
      message: preloadThreadWindow(session, {
        threadKey,
        fromItem: -1,
        itemCount: count("items", 30),
        sectionItemCount: count("section", 10),
        visibleItemCount: count("visible", 3),
        ...(targetMessageId ? { targetMessageId } : {}),
        ...(held ? { cachedWindowHash: held } : {}),
      }),
    });
  });
}

function firstUnreadMessageId(notifications: readonly SessionNotification[], threadKey: string): string | undefined {
  const inThread = (notification: SessionNotification) =>
    normalizeThreadTarget(notification.threadKey?.trim() || notification.questId || "")?.threadKey === threadKey;
  return firstUnreadResult(notifications, inThread)?.messageId ?? undefined;
}
