import { Hono } from "hono";
import * as sessionNames from "../session-names.js";
import type { RouteContext } from "./context.js";
import { normalizeThreadRoute } from "../thread-routing-metadata.js";
import { threadAddress } from "../../shared/topic-thread-key.js";
import { compareTimersForDisplay } from "../../shared/timer-events.js";
import type { TimerCreateInput } from "../timer-types.js";

export function createTimerRoutes(ctx: RouteContext) {
  const api = new Hono();
  const { launcher, wsBridge, authenticateTakodeCaller, resolveId } = ctx;

  // GET /api/timers/active — list all active timers for the browser UI
  api.get("/timers/active", async (c) => {
    if (!ctx.timerManager) return c.json({ error: "Timer manager not available" }, 503);

    const names = sessionNames.getAllNames();
    const sessions = launcher.listSessions();

    const activeTimers = sessions
      .filter((session) => !session.archived)
      .map((session) => {
        const timers = [...ctx.timerManager!.listTimers(session.sessionId)].sort(compareTimersForDisplay);
        if (timers.length === 0) return null;

        const bridgeSession = wsBridge.getSession(session.sessionId);
        const bridge = bridgeSession?.state;
        const cliConnected = wsBridge.isBackendConnected(session.sessionId);
        const effectiveState = cliConnected && bridgeSession?.isGenerating ? "running" : session.state;

        return {
          sessionId: session.sessionId,
          sessionNum: launcher.getSessionNum(session.sessionId) ?? null,
          name: names[session.sessionId] ?? session.name,
          backendType: bridge?.backend_type || session.backendType || "claude-sdk",
          state: effectiveState,
          cliConnected,
          cwd: session.cwd,
          gitBranch: bridge?.git_branch || "",
          timers,
        };
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
      .sort((a, b) => compareTimersForDisplay(a.timers[0]!, b.timers[0]!));

    return c.json(activeTimers);
  });

  // POST /api/sessions/:id/timers — create a timer
  api.post("/sessions/:id/timers", async (c) => {
    const auth = authenticateTakodeCaller(c);
    if ("response" in auth) return auth.response;

    const raw = c.req.param("id");
    const sessionId = resolveId(raw);
    if (!sessionId) return c.json({ error: `Session not found: ${raw}` }, 404);

    if (!ctx.timerManager) return c.json({ error: "Timer manager not available" }, 503);

    try {
      let body = await c.req.json<TimerCreateInput>();
      const session = wsBridge.getSession(sessionId);
      const isLeader =
        session?.state.isOrchestrator === true || launcher.getSession(sessionId)?.isOrchestrator === true;
      if (isLeader && body.threadKey === undefined) {
        // Only a running turn supplies current context. History and an idle
        // session's last route can belong to unrelated work.
        const route = session?.isGenerating
          ? normalizeThreadRoute(session.activeTurnRoute?.threadKey, session.activeTurnRoute?.questId)
          : null;
        if (!route) {
          return c.json(
            { error: "Leader timer requires --thread main or --thread q-N when no active thread is known" },
            400,
          );
        }
        body = { ...body, threadKey: route.threadKey };
      }
      const timer = await ctx.timerManager.createTimer(sessionId, body);
      return c.json({ timer: withThreadAddress(timer) }, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return c.json({ error: msg }, 400);
    }
  });

  // GET /api/sessions/:id/timers — list timers for a session
  api.get("/sessions/:id/timers", async (c) => {
    const auth = authenticateTakodeCaller(c);
    if ("response" in auth) return auth.response;

    const raw = c.req.param("id");
    const sessionId = resolveId(raw);
    if (!sessionId) return c.json({ error: `Session not found: ${raw}` }, 404);

    if (!ctx.timerManager) return c.json({ error: "Timer manager not available" }, 503);

    const timers = ctx.timerManager.listTimers(sessionId);
    return c.json({ timers: timers.map(withThreadAddress) });
  });

  // DELETE /api/sessions/:id/timers/:timerId — cancel a timer
  api.delete("/sessions/:id/timers/:timerId", async (c) => {
    const auth = authenticateTakodeCaller(c);
    if ("response" in auth) return auth.response;

    const raw = c.req.param("id");
    const sessionId = resolveId(raw);
    if (!sessionId) return c.json({ error: `Session not found: ${raw}` }, 404);

    if (!ctx.timerManager) return c.json({ error: "Timer manager not available" }, 503);

    const timerId = c.req.param("timerId");
    // The session is told when someone else cancels its timer, not when it does so itself.
    const cancelled = await ctx.timerManager.cancelTimer(sessionId, timerId, { notify: auth.callerId !== sessionId });
    if (!cancelled) return c.json({ error: `Timer not found: ${timerId}` }, 404);

    return c.json({ ok: true });
  });

  return api;
}

/** A timer as the takode CLI prints it: its thread by address (`t-17`), as agents write it. */
function withThreadAddress<T extends { threadKey?: string }>(timer: T): T {
  return timer.threadKey ? { ...timer, threadKey: threadAddress(timer.threadKey) } : timer;
}
