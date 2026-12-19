import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Hono } from "hono";
import type { RouteContext } from "./context.js";
import { TopicStore } from "../topic-store.js";
import { TopicService } from "../topic-service.js";
import { createTopicRoutes, setTopicService } from "./topics.js";
import { registerAttentionRoutes } from "./attention.js";
import { _flushForTest, _resetForTest, updateSettings } from "../settings-manager.js";
import { SCRIBE_LABEL_LOG_PATH, recordLabelLatency } from "../scribe-label-latency.js";

/**
 * The assistant order over HTTP: a Scribe labels its leader's question and threads
 * (`/scribe/triage`), the user's browser puts one off (Not now), `GET /attention` lists everything
 * in the assistant order for agents.
 * One leader session with an open question in q-7 and an unread answer in q-8, kept between requests.
 */

vi.mock("../quest-store.js", () => ({ getQuest: async () => null, listQuests: async () => [] }));

let root: string;
let stores: TopicStore[] = [];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "attention-routes-"));
  stores = [];
  // Settings in the temporary folder, with the assistant order on unless a test turns it off.
  _resetForTest(join(root, "settings.json"));
  updateSettings({ assistantOrderEnabled: true });
});

afterEach(async () => {
  setTopicService(null);
  await _flushForTest();
  _resetForTest();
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
  const now = Date.now();
  const leader = {
    id: "leader",
    state: { isOrchestrator: true } as Record<string, any>,
    messageHistory: [],
    notifications: [
      {
        id: "n-1",
        category: "needs-input",
        summary: "Ship it?",
        timestamp: now - 60_000,
        messageId: null,
        threadKey: "q-7",
        done: false,
      },
      {
        id: "n-2",
        category: "review",
        summary: "Answer in q-8 | Results are in",
        timestamp: now - 120_000,
        messageId: "m-2",
        threadKey: "q-8",
        questId: "q-8",
        unreadReason: "answer",
        done: false,
      },
    ],
    board: new Map([["q-8", { questId: "q-8", title: "Eval sweep" }]]),
  };
  const ctx = {
    resolveId: (raw: string) => (raw === "leader" || raw === "7" ? "leader" : null),
    authenticateCompanionCallerOptional: () => ({ callerId: "scribe", caller: {} }),
    launcher: {
      getSession: () => ({ memorySessionSpaceSlug: "Acme", isOrchestrator: true }),
      listSessions: () => [{ sessionId: "leader", sessionNum: 7, name: "Daily Leader", isOrchestrator: true }],
    },
    wsBridge: { getSession: (id: string) => (id === "leader" ? leader : undefined), persistSessionById: vi.fn() },
  } as unknown as RouteContext;
  const app = new Hono();
  app.route(
    "/",
    createTopicRoutes(ctx, () => service),
  );
  registerAttentionRoutes(app, ctx);
  setTopicService(service);
  const send = (path: string, body: object) =>
    app.request(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { app, send, leader, service };
}

describe("attention routes", () => {
  it("lets the Scribe label its leader's items, which reorders the list agents read", async () => {
    const { app, send } = await setup();
    // Before any label, both just arrived: New, newest first.
    const before = (await (await app.request("/attention")).json()).entries;
    expect(before.map((entry: { lane: string; ref: string }) => `${entry.lane}:${entry.ref}`)).toEqual([
      "new:n-1",
      "new:q-8",
    ]);

    const labelled = await send("/scribe/triage", {
      lines: [
        { ref: "n-1", effort: "think", waits: "agent", step: "Read the report, then decide" },
        { ref: "q-8", effort: "quick", waits: "next", step: "Say go on the sweep" },
        { ref: "n-9", effort: "quick", waits: "none", step: "Gone" },
      ],
    });
    expect(await labelled.json()).toEqual({
      saved: ["n-1", "q-8"],
      skipped: [{ ref: "n-9", why: "that question was answered or is gone" }],
    });
    // Inside New the one-line decision now comes before the question that needs reading.
    const after = (await (await app.request("/attention?leader=7")).json()).entries;
    expect(after.map((entry: { lane: string; ref: string }) => `${entry.lane}:${entry.ref}`)).toEqual([
      "new:q-8",
      "new:n-1",
    ]);
    expect(after[0]).toMatchObject({ kind: "unread", thread: "q-8", title: "Eval sweep", sessionNum: 7 });
    // Each saved label is logged with when its item arrived, for measuring label delays later; no
    // Scribe message was out, so there is no send time.
    await recordLabelLatency([]);
    const logged = (await readFile(SCRIBE_LABEL_LOG_PATH, "utf-8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(logged.slice(-2)).toEqual([
      expect.objectContaining({ ref: "n-1", arrivedAt: expect.any(Number), sentAt: null }),
      expect.objectContaining({ ref: "q-8", arrivedAt: expect.any(Number), sentAt: null }),
    ]);
  });

  it("refuses malformed labels", async () => {
    const { send } = await setup();
    const response = await send("/scribe/triage", {
      lines: [{ ref: "q-8", effort: "huge", waits: "none", step: "x" }],
    });
    expect(response.status).toBe(400);
  });

  it("puts an item off from the browser and tells the Scribe at once after the second time", async () => {
    const { send, leader, service } = await setup();
    const activity = vi.spyOn(service, "labelNow");
    const first = await send("/sessions/leader/attention/not-now", { ref: "q-8" });
    expect(await first.json()).toEqual({ ok: true, notNowCount: 1 });
    expect(activity).not.toHaveBeenCalled();
    await send("/sessions/leader/attention/not-now", { ref: "q-8" });
    expect(activity).toHaveBeenCalledWith("leader");
    expect(leader.state.leaderTriage["q-8"]).toMatchObject({ notNowCount: 2 });
    expect((await send("/sessions/leader/attention/not-now", { ref: "n-404" })).status).toBe(404);
  });

  // What the user does in a thread: a look drops the question from New into its effort group (sent
  // when they leave, with when the look began); Not now moves it to Later and Undo takes that back;
  // Bring to top puts it back in New, and a look that began before it doesn't undo that.
  it("moves an ask by the user's look, Not now, Undo and Bring to top", async () => {
    const { app, send, leader } = await setup();
    await send("/scribe/triage", {
      lines: [{ ref: "n-1", effort: "think", waits: "agent", step: "Read the report, then decide" }],
    });
    const laneOf = async (ref: string) =>
      ((await (await app.request("/attention")).json()).entries as Array<{ lane: string; ref: string }>).find(
        (entry) => entry.ref === ref,
      )?.lane;
    expect(await laneOf("n-1")).toBe("new");
    const lookBegan = Date.now();
    expect(await (await send("/sessions/leader/attention/seen", { refs: ["n-1"], since: lookBegan })).json()).toEqual({
      seen: ["n-1"],
    });
    expect(await laneOf("n-1")).toBe("think");
    await send("/sessions/leader/attention/not-now", { ref: "n-1" });
    expect(await laneOf("n-1")).toBe("later");
    await send("/sessions/leader/attention/not-now", { ref: "n-1", undo: true });
    expect(await laneOf("n-1")).toBe("think");
    expect(leader.state.leaderTriage["n-1"].notNowCount).toBeUndefined();
    await send("/sessions/leader/attention/bring-to-top", { ref: "n-1" });
    expect(await laneOf("n-1")).toBe("new");
    // A look that was already under way when Bring to top was pressed doesn't count.
    await send("/sessions/leader/attention/seen", { refs: ["n-1"], since: lookBegan });
    expect(await laneOf("n-1")).toBe("new");
    expect((await send("/sessions/leader/attention/seen", { refs: [] })).status).toBe(400);
  });

  // Off (the default), Scribes get no labelling work: labels, Not now and the ordered list are refused.
  it("refuses labels, Not now and the list while the assistant order is off", async () => {
    updateSettings({ assistantOrderEnabled: false });
    const { app, send } = await setup();
    expect((await app.request("/attention")).status).toBe(409);
    const label = { ref: "q-8", effort: "quick", waits: "next", step: "Say go" };
    expect((await send("/scribe/triage", { lines: [label] })).status).toBe(409);
    expect((await send("/sessions/leader/attention/not-now", { ref: "q-8" })).status).toBe(409);
  });
});
