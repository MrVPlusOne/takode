import type { Hono } from "hono";
import { MAX_RECENT_VIEWS, type RecentView } from "../../shared/recent-views.js";
import { MAIN_THREAD_KEY } from "../../shared/thread-window.js";
import { normalizeThreadTarget } from "../../shared/thread-routing.js";
import type { CliLauncher } from "../cli-launcher.js";
import { threadConversationKey } from "../topic-views.js";
import type { WsBridge } from "../ws-bridge.js";

/** Thread views kept per session; the oldest are forgotten beyond this. */
export const MAX_THREAD_VIEWS = 200;

export interface SessionThreadViewedRouteDeps {
  launcher: CliLauncher;
  wsBridge: WsBridge;
  resolveId: (idOrNum: string) => string | null;
}

/**
 * What the user viewed last, on any device (Jiayi, Nov 10 and Dec 22: a thread just looked at must be
 * easy to find again). A browser says so once a chat stayed focused for a moment. A leader's thread
 * viewed counts as dealing with it, so it moves up in the Threads view and on Home; Recently viewed
 * (`GET /recently-viewed`) lists the views of every session, newest first. A session without threads
 * has one view, kept as Main's.
 */
export function registerSessionThreadViewedRoute(api: Hono, deps: SessionThreadViewedRouteDeps): void {
  const { launcher, wsBridge, resolveId } = deps;

  api.post("/sessions/:id/thread-viewed", async (c) => {
    const sessionId = resolveId(c.req.param("id"));
    if (!sessionId || !launcher.getSession(sessionId)) return c.json({ error: "Session not found" }, 404);
    const bridgeSession = wsBridge.getSession(sessionId);
    if (!bridgeSession) return c.json({ error: "Session not found in bridge" }, 404);
    const isLeader = launcher.getSession(sessionId)?.isOrchestrator === true;

    const body = await c.req.json().catch(() => ({}));
    const named = typeof body.threadKey === "string" ? normalizeThreadTarget(body.threadKey)?.threadKey : null;
    if (isLeader && !named) return c.json({ error: "threadKey must name a thread" }, 400);
    if (!isLeader && body.threadKey != null) return c.json({ error: "Not a leader session" }, 400);
    const threadKey = named ?? MAIN_THREAD_KEY;

    const viewed = {
      ...bridgeSession.state.threadViewedAt,
      [threadKey]: Date.now(),
    };
    bridgeSession.state.threadViewedAt = keepNewestViews(viewed);
    wsBridge.persistSessionById(sessionId);
    if (isLeader) wsBridge.getSyncedProjectionController().invalidateLeaderThreadTabsForSession(sessionId);
    return c.json({ ok: true });
  });

  api.get("/recently-viewed", (c) => {
    const views = launcher.listSessions().flatMap((session) => {
      const state = wsBridge.getSession(session.sessionId)?.state;
      if (!state?.threadViewedAt || session.hidden === true || state.hidden === true) return [];
      return sessionViews(session.sessionId, session.isOrchestrator === true, state.threadViewedAt);
    });
    return c.json({ views: views.sort((a, b) => b.viewedAt - a.viewedAt).slice(0, MAX_RECENT_VIEWS) });
  });
}

/** A session's views, one per conversation: a thread joined onto another was viewed as that one. */
function sessionViews(
  sessionId: string,
  isLeader: boolean,
  threadViewedAt: Readonly<Record<string, number>>,
): RecentView[] {
  const byConversation = new Map<string, number>();
  for (const [threadKey, viewedAt] of Object.entries(threadViewedAt)) {
    const key = threadConversationKey(threadKey);
    byConversation.set(key, Math.max(viewedAt, byConversation.get(key) ?? 0));
  }
  return [...byConversation].map(([threadKey, viewedAt]) => ({
    sessionId,
    threadKey: isLeader ? threadKey : null,
    viewedAt,
  }));
}

function keepNewestViews(viewed: Record<string, number>): Record<string, number> {
  const entries = Object.entries(viewed);
  if (entries.length <= MAX_THREAD_VIEWS) return viewed;
  return Object.fromEntries(entries.sort((a, b) => b[1] - a[1]).slice(0, MAX_THREAD_VIEWS));
}
