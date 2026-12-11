import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Hono } from "hono";
import type { RouteContext } from "./context.js";
import { TopicStore } from "../topic-store.js";
import { TopicService } from "../topic-service.js";
import { createTopicRoutes } from "./topics.js";
import { registerYourMoveRoutes } from "./your-move.js";

/**
 * "Your move" over HTTP: a Scribe marks and clears its leader's threads (`/scribe/your-move`), the
 * user's browser ends one with Done or puts it off with Remind me later, and `GET /your-move` lists
 * the open marks across leaders for the daily briefing. One leader session, kept between requests.
 */

vi.mock("../quest-store.js", () => ({ getQuest: async () => null, listQuests: async () => [] }));

let root: string;
let stores: TopicStore[] = [];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "your-move-routes-"));
  stores = [];
});

afterEach(async () => {
  await Promise.all(stores.map((store) => store.flush()));
  await rm(root, { recursive: true, force: true });
});

async function setup() {
  const store = new TopicStore(root);
  stores.push(store);
  await store.load();
  store.setScribeSession("leader", "scribe");
  const service = new TopicService(store, {
    getSession: () => undefined,
    getLeaderInfo: () => undefined,
    listLeaders: () => [],
    sessionNum: () => 7,
    leaderOf: () => undefined,
    listQuests: async () => [],
    inject: () => true,
    createScribe: async () => "scribe",
    hostOf: () => undefined,
    isScribeAlive: () => true,
    isScribeBusy: () => false,
    isScribeRunning: () => false,
    relaunchScribe: async () => {},
    retireScribe: async () => {},
    notifyLeader: () => {},
    messageText: () => null,
    broadcastChanged: () => {},
  });
  // The leader delivered the game-dev roadmap report in q-12.
  const leader = {
    id: "leader",
    state: { isOrchestrator: true } as Record<string, any>,
    messageHistory: [
      { type: "user_message", id: "u-1", content: "Research first, then we brainstorm milestones", timestamp: 1 },
      { type: "assistant", message: { id: "m-report", content: [] }, timestamp: 2, threadKey: "q-12" },
    ],
    notifications: [
      { id: "n-1", category: "review", summary: "Report", timestamp: 2, messageId: "m-report", questId: "q-12" },
    ],
    board: new Map([["q-12", { questId: "q-12", title: "Game dev roadmap" }]]),
  };
  let caller: string | null = "scribe";
  const persisted = vi.fn();
  const ctx = {
    resolveId: (raw: string) => raw,
    authenticateCompanionCallerOptional: () => (caller ? { callerId: caller, caller: {} } : null),
    launcher: {
      getSession: (id: string) => ({ memorySessionSpaceSlug: "Acme", isOrchestrator: id === "leader" }),
      getSessionNum: () => 7,
      listSessions: () => [{ sessionId: "leader", sessionNum: 7, name: "Daily Leader", isOrchestrator: true }],
    },
    wsBridge: {
      getSession: (id: string) => (id === "leader" ? leader : undefined),
      persistSessionById: persisted,
    },
  } as unknown as RouteContext;
  const app = new Hono();
  app.route(
    "/",
    createTopicRoutes(ctx, () => service),
  );
  registerYourMoveRoutes(app, ctx);
  const send = (path: string, body: object) =>
    app.request(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const list = async () => (await (await app.request("/your-move")).json()).entries;
  return { send, list, leader, persisted, setCaller: (id: string | null) => (caller = id) };
}

describe("Your move routes", () => {
  it("lets the Scribe mark a thread, lists it with its link, and clears it", async () => {
    const { send, list, persisted } = await setup();
    const marked = await send("/scribe/your-move", { thread: "q-12", note: "Choose a first game milestone" });
    expect(await marked.json()).toEqual({ thread: "q-12", note: "Choose a first game milestone" });
    expect(persisted).toHaveBeenCalledWith("leader");
    // The briefing's list names the leader, the quest's title, the note and the report's place.
    expect(await list()).toEqual([
      expect.objectContaining({
        leaderNum: 7,
        leaderName: "Daily Leader",
        thread: "q-12",
        title: "Game dev roadmap",
        note: "Choose a first game milestone",
        messageIndex: 1,
      }),
    ]);
    // The Scribe saw it handled elsewhere.
    expect(await (await send("/scribe/your-move", { thread: "q-12", clear: true })).json()).toMatchObject({
      cleared: true,
    });
    expect(await list()).toEqual([]);
  });

  it("refuses a mark the user already answered, with the reason for the Scribe", async () => {
    const { send, leader } = await setup();
    leader.messageHistory.push({
      type: "user_message",
      id: "u-2",
      content: "Go with two",
      timestamp: 3,
      threadKey: "q-12",
    } as any);
    const refused = await send("/scribe/your-move", { thread: "q-12", note: "Choose a milestone" });
    expect(refused.status).toBe(400);
    expect((await refused.json()).error).toMatch(/already replied/);
  });

  it("ends a mark on the user's Done and hides it until the time they pick with Remind me later", async () => {
    const { send, list, setCaller } = await setup();
    await send("/scribe/your-move", { thread: "q-12", note: "Choose a first game milestone" });
    setCaller(null);
    expect((await send("/sessions/leader/your-move/snooze", { threadKey: "q-12", durationMs: 1_000 })).status).toBe(
      400,
    );
    expect((await send("/sessions/leader/your-move/snooze", { threadKey: "q-12", durationMs: 3_600_000 })).status).toBe(
      200,
    );
    expect((await list())[0].snoozedUntil).toBeGreaterThan(Date.now());
    expect(await (await send("/sessions/leader/your-move/done", { threadKey: "q-12" })).json()).toEqual({
      ok: true,
      ended: true,
    });
    expect(await list()).toEqual([]);
    expect((await send("/sessions/leader/your-move/snooze", { threadKey: "q-12", durationMs: 3_600_000 })).status).toBe(
      404,
    );
  });
});
