import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import type { SessionHelpers } from "../../shared/session-helpers.js";
import { registerSessionHelpersRoute, type SessionHelpersRouteDeps } from "./session-helpers-route.js";

/** The route over a single session `s1`, with the given backend adapter and launcher record. */
function appFor(adapter: unknown, info: Record<string, unknown>) {
  const api = new Hono();
  const session = { claudeSdkAdapter: adapter, state: {}, messageHistory: [] };
  const deps = {
    launcher: { getSession: (id: string) => (id === "s1" ? info : undefined) },
    wsBridge: { getSession: (id: string) => (id === "s1" ? session : undefined) },
    resolveId: (id: string) => (id === "1" || id === "s1" ? "s1" : null),
  } as unknown as SessionHelpersRouteDeps;
  registerSessionHelpersRoute(api, deps);
  return api;
}

describe("GET /sessions/:id/helpers", () => {
  it("answers with the session's running helpers, scanning its own machine's processes", async () => {
    // The session's backend is this test process (a process the server started itself), which
    // runs no agent CLIs, so the real process scan adds nothing to the adapter's sub-agent.
    const adapter = {
      getBackgroundTasks: () => ({ tasks: [], changedAt: 0 }),
      getForegroundAgents: () => [{ taskId: "a1", description: "Check links", startedAt: 5, kind: "agent" }],
    };
    const app = appFor(adapter, { sessionId: "s1", state: "running", pid: process.pid });

    const response = await app.request("/sessions/1/helpers");

    expect(response.status).toBe(200);
    expect((await response.json()) as SessionHelpers).toEqual({
      sessionId: "s1",
      helpers: [{ id: "a1", kind: "subagent", program: "Claude sub-agent", task: "Check links", startedAt: 5 }],
    });
  });

  it("is a 404 for an unknown session", async () => {
    const response = await appFor(null, { state: "exited" }).request("/sessions/nope/helpers");
    expect(response.status).toBe(404);
  });
});
