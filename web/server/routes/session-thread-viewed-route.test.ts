import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_RECENT_VIEWS } from "../../shared/recent-views.js";
import { setTopicViewSource } from "../topic-views.js";
import { MAX_THREAD_VIEWS, registerSessionThreadViewedRoute } from "./session-thread-viewed-route.js";

// A browser reports that the user viewed a conversation, most often a leader's thread (a chat showing it stayed focused for a
// moment). The server keeps the time with the session and refreshes the leader's tab projection,
// whose `userInteractionAt` orders the Threads view on every device.

function makeRoute({
  isOrchestrator = true,
  threadViewedAt,
}: {
  isOrchestrator?: boolean;
  threadViewedAt?: Record<string, number>;
} = {}) {
  const sessionId = "leader-abc";
  const bridgeSession = {
    id: sessionId,
    state: { session_id: sessionId, threadViewedAt },
  };
  const persistSessionById = vi.fn();
  const invalidateLeaderThreadTabsForSession = vi.fn();
  const api = new Hono();
  registerSessionThreadViewedRoute(api, {
    launcher: {
      getSession: vi.fn(() => ({ sessionId, isOrchestrator })),
    } as any,
    wsBridge: {
      getSession: vi.fn((id: string) => (id === sessionId ? bridgeSession : null)),
      persistSessionById,
      getSyncedProjectionController: () => ({
        invalidateLeaderThreadTabsForSession,
      }),
    } as any,
    resolveId: vi.fn((raw: string) => (raw === sessionId || raw === "7" ? sessionId : null)),
  });
  const post = (body: unknown, id = "7") =>
    api.request(`/sessions/${id}/thread-viewed`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  return {
    post,
    bridgeSession,
    persistSessionById,
    invalidateLeaderThreadTabsForSession,
  };
}

describe("session thread viewed route", () => {
  it("records the view by normalized thread key, saves it and refreshes the leader's tabs", async () => {
    const { post, bridgeSession, persistSessionById, invalidateLeaderThreadTabsForSession } = makeRoute();
    const before = Date.now();

    expect((await post({ threadKey: "Q-3149" })).status).toBe(200);
    expect((await post({ threadKey: "topic:2b5fc3db" })).status).toBe(200);

    const viewed = bridgeSession.state.threadViewedAt!;
    expect(Object.keys(viewed).sort()).toEqual(["q-3149", "topic:2b5fc3db"]);
    expect(viewed["q-3149"]).toBeGreaterThanOrEqual(before);
    expect(persistSessionById).toHaveBeenCalledWith("leader-abc");
    expect(invalidateLeaderThreadTabsForSession).toHaveBeenCalledWith("leader-abc");
  });

  it("records a session without threads as one view, with no leader tabs to refresh", async () => {
    const { post, bridgeSession, persistSessionById, invalidateLeaderThreadTabsForSession } = makeRoute({
      isOrchestrator: false,
    });
    expect((await post({})).status).toBe(200);
    expect(Object.keys(bridgeSession.state.threadViewedAt!)).toEqual(["main"]);
    expect(persistSessionById).toHaveBeenCalledWith("leader-abc");
    expect(invalidateLeaderThreadTabsForSession).not.toHaveBeenCalled();
  });

  it("refuses what is not a leader's thread", async () => {
    // A worker has no threads to name, and an address that names no thread records nothing.
    const worker = makeRoute({ isOrchestrator: false });
    expect((await worker.post({ threadKey: "q-1" })).status).toBe(400);
    const leader = makeRoute();
    expect((await leader.post({ threadKey: "not a thread" })).status).toBe(400);
    expect((await leader.post({})).status).toBe(400);
    expect((await leader.post({ threadKey: "q-1" }, "unknown")).status).toBe(404);
    expect(leader.persistSessionById).not.toHaveBeenCalled();
  });

  it("keeps only the newest views", async () => {
    // Views of long-gone threads are dropped first, so the saved session stays small.
    const old = Object.fromEntries(Array.from({ length: MAX_THREAD_VIEWS }, (_, i) => [`q-${i + 1}`, i + 1]));
    const { post, bridgeSession } = makeRoute({ threadViewedAt: old });
    await post({ threadKey: "q-9999" });
    const viewed = bridgeSession.state.threadViewedAt!;
    expect(Object.keys(viewed)).toHaveLength(MAX_THREAD_VIEWS);
    expect(viewed["q-9999"]).toBeDefined();
    expect(viewed["q-1"]).toBeUndefined();
  });
});

describe("GET /recently-viewed", () => {
  // One list for every device (Jiayi, Dec 22: the desktop's clock listed only what that browser had
  // shown, and the phone had none), read from the views each session keeps.
  afterEach(() => setTopicViewSource(null));

  async function list(
    sessions: Record<string, { leader?: boolean; hidden?: boolean; views?: Record<string, number> }>,
  ) {
    const api = new Hono();
    registerSessionThreadViewedRoute(api, {
      launcher: {
        listSessions: () =>
          Object.entries(sessions).map(([sessionId, session]) => ({
            sessionId,
            isOrchestrator: session.leader === true,
            hidden: session.hidden,
          })),
      } as any,
      wsBridge: { getSession: (id: string) => ({ state: { threadViewedAt: sessions[id]?.views } }) } as any,
      resolveId: () => null,
    });
    return (await (await api.request("/recently-viewed")).json()).views;
  }

  it("lists every session's views newest first, a leader's by thread", async () => {
    expect(
      await list({
        leader: { leader: true, views: { "q-1": 10, main: 40 } },
        other: { leader: true, views: { "q-2": 30 } },
        worker: { views: { main: 20 } },
        never: {},
        internal: { hidden: true, views: { main: 50 } },
      }),
    ).toEqual([
      { sessionId: "leader", threadKey: "main", viewedAt: 40 },
      { sessionId: "other", threadKey: "q-2", viewedAt: 30 },
      { sessionId: "worker", threadKey: null, viewedAt: 20 },
      { sessionId: "leader", threadKey: "q-1", viewedAt: 10 },
    ]);
  });

  it("counts a thread that became a quest's as that quest, once", async () => {
    setTopicViewSource({
      topicOf: (handle) => ({ id: handle, name: "Moved", thread: { quest: "q-7" } }),
      handlesOf: () => [],
    });
    expect(await list({ leader: { leader: true, views: { "topic:2b5fc3db": 30, "q-7": 20 } } })).toEqual([
      { sessionId: "leader", threadKey: "q-7", viewedAt: 30 },
    ]);
  });

  it("stops at the newest ones", async () => {
    const views = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`q-${i + 1}`, i + 1]));
    const listed = await list({ leader: { leader: true, views } });
    expect(listed).toHaveLength(MAX_RECENT_VIEWS);
    expect(listed[0].threadKey).toBe("q-60");
  });
});
