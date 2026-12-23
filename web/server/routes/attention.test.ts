import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Hono, type Context } from "hono";
import type { RouteContext } from "./context.js";
import { TopicStore } from "../topic-store.js";
import { AssistantStore } from "../assistant-store.js";
import { AssistantService } from "../assistant-service.js";
import { createAssistantRoutes, setAssistantService } from "./assistant.js";
import { registerAttentionRoutes } from "./attention.js";
import { _flushForTest, _resetForTest, updateSettings } from "../settings-manager.js";
import { ASSISTANT_LABEL_LOG_PATH, recordLabelLatency } from "../assistant-label-latency.js";

/**
 * The assistant order over HTTP: the assistant labels a leader's question and threads
 * (`/assistant/triage`), the user's browser puts one off (Not now), `GET /attention` lists everything
 * in the assistant order for agents.
 * One leader session with an open question in q-7 and an unread answer in q-8, kept between requests.
 */

vi.mock("../quest-store.js", () => ({ getQuest: async () => null, listQuests: async () => [] }));

let root: string;
let stores: Array<TopicStore | AssistantStore> = [];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "attention-routes-"));
  stores = [];
  // Settings in the temporary folder, with the assistant order on unless a test turns it off.
  _resetForTest(join(root, "settings.json"));
  updateSettings({ assistantOrderEnabled: true });
});

afterEach(async () => {
  setAssistantService(null);
  await _flushForTest();
  _resetForTest();
  await Promise.all(stores.map((store) => store.flush()));
  await rm(root, { recursive: true, force: true });
});

async function setup() {
  const store = new TopicStore(root);
  stores.push(store);
  await store.load();
  const assistantStore = new AssistantStore(root);
  await assistantStore.load();
  stores.push(assistantStore);
  const service = new AssistantService(assistantStore, store, {
    getSession: () => undefined,
    getLeaderInfo: () => undefined,
    listLeaders: () => [],
    sessionNum: () => 7,
    listQuests: async () => [],
    inject: () => true,
    createAssistant: async () => "assistant",
    assistantBackend: () => ({ backend: "claude", chosen: false }),
    backendOf: () => "claude",
    archive: async () => {},
    isAlive: () => true,
    isBusy: () => false,
    isRunning: () => false,
    relaunch: async () => {},
    notifyLeader: () => {},
    isHeld: () => false,
    release: async () => {},
    broadcastChanged: () => {},
    assistantOrder: () => true,
  });
  const now = Date.now();
  // Who calls the agent routes (`takode attention later`): the leader unless a test changes it.
  const caller = { id: "leader", isLeader: true };
  const leader = {
    id: "leader",
    state: { isOrchestrator: true } as Record<string, any>,
    messageHistory: [],
    pendingPermissions: new Map(),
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
    authenticateCompanionCallerOptional: () => ({ callerId: "assistant", caller: {} }),
    authenticateTakodeCaller: (c: Context, opts?: { requireOrchestrator?: boolean }) =>
      opts?.requireOrchestrator && !caller.isLeader
        ? { response: c.json({ error: "Only leaders" }, 403) }
        : { callerId: caller.id },
    launcher: {
      getSessionNum: (id: string) => ({ leader: 7, other: 9 })[id] ?? null,
      getSession: () => ({ memorySessionSpaceSlug: "Acme", isOrchestrator: true }),
      listSessions: () => [{ sessionId: "leader", sessionNum: 7, name: "Daily Leader", isOrchestrator: true }],
    },
    wsBridge: {
      getSession: (id: string) => (id === "leader" ? leader : undefined),
      persistSessionById: vi.fn(),
      broadcastToSession: vi.fn(),
    },
  } as unknown as RouteContext;
  const app = new Hono();
  app.route(
    "/",
    createAssistantRoutes(ctx, () => service),
  );
  registerAttentionRoutes(app, ctx);
  setAssistantService(service);
  const send = (path: string, body: object) =>
    app.request(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const lanes = async () =>
    ((await (await app.request("/attention")).json()).entries as Array<{ lane: string; ref: string }>).map(
      (entry) => `${entry.lane}:${entry.ref}`,
    );
  return { app, send, leader, service, caller, lanes };
}

describe("attention routes", () => {
  it("lets the assistant label a leader's items, which reorders the list agents read", async () => {
    const { app, send } = await setup();
    // Before any label: the new question is a next step (Sorting, while its label is due), and the
    // answer, two minutes old, has waited out its label and is something to read.
    const before = (await (await app.request("/attention")).json()).entries;
    expect(before.map((entry: { lane: string; ref: string }) => `${entry.lane}:${entry.ref}`)).toEqual([
      "step:n-1",
      "read:q-8",
    ]);

    const labelled = await send("/assistant/triage", {
      leader: "7",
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
    // The question a worker is paused on stays first; the answer is now the user's next step.
    const after = (await (await app.request("/attention?leader=7")).json()).entries;
    expect(after.map((entry: { lane: string; ref: string }) => `${entry.lane}:${entry.ref}`)).toEqual([
      "blocked:n-1",
      "step:q-8",
    ]);
    expect(after[1]).toMatchObject({ kind: "unread", thread: "q-8", title: "Eval sweep", sessionNum: 7 });
    // Each saved label is logged with when its item arrived, for measuring label delays later; no
    // assistant message was out, so there is no send time.
    await recordLabelLatency([]);
    const logged = (await readFile(ASSISTANT_LABEL_LOG_PATH, "utf-8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(logged.slice(-2)).toEqual([
      expect.objectContaining({ ref: "n-1", arrivedAt: expect.any(Number), sentAt: null }),
      expect.objectContaining({ ref: "q-8", arrivedAt: expect.any(Number), sentAt: null }),
    ]);
  });

  // A step only possible from a later time (`from`): the label keeps it. The thread's unread result is
  // to be read all the same, so the list says its step waits instead of putting it out of sight.
  it("keeps a label's from and lists the item as not yet possible", async () => {
    const { app, send, leader } = await setup();
    const from = Date.now() + 20 * 3_600_000;
    const saved = await send("/assistant/triage", {
      leader: "7",
      lines: [
        { ref: "q-8", effort: "errand", waits: "next", from, by: from + 45 * 60_000, step: "Keep the laptop on" },
      ],
    });
    expect(await saved.json()).toMatchObject({ saved: ["q-8"] });
    expect(leader.state.leaderTriage["q-8"].label).toMatchObject({ from, by: from + 45 * 60_000 });
    const entries = (await (await app.request("/attention")).json()).entries;
    expect(entries.find((entry: { ref: string }) => entry.ref === "q-8")).toMatchObject({
      lane: "read",
      stepWaits: "time",
    });
    // fyi never takes a time.
    const fyi = await send("/assistant/triage", {
      leader: "7",
      lines: [{ ref: "q-8", effort: "fyi", waits: "none", from, step: "Note" }],
    });
    expect((await fyi.json()).skipped).toHaveLength(1);
  });

  it("refuses malformed labels", async () => {
    const { send } = await setup();
    const response = await send("/assistant/triage", {
      leader: "7",
      lines: [{ ref: "q-8", effort: "huge", waits: "none", step: "x" }],
    });
    expect(response.status).toBe(400);
  });

  it("puts an item off from the browser and tells the assistant at once after the second time", async () => {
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

  // What the user does in a thread: a look never moves the ask (it only lets the row offer Later);
  // Not now moves it to Later and Undo takes that back; Bring to top takes it out of Later again.
  it("moves an ask by Not now, Undo and Bring to top, never by a look", async () => {
    const { app, send, leader } = await setup();
    await send("/assistant/triage", {
      leader: "7",
      lines: [{ ref: "n-1", effort: "think", waits: "agent", step: "Read the report, then decide" }],
    });
    const laneOf = async (ref: string) =>
      ((await (await app.request("/attention")).json()).entries as Array<{ lane: string; ref: string }>).find(
        (entry) => entry.ref === ref,
      )?.lane;
    expect(await laneOf("n-1")).toBe("blocked");
    expect(await (await send("/sessions/leader/attention/seen", { refs: ["n-1"], since: Date.now() })).json()).toEqual({
      seen: ["n-1"],
    });
    expect(await laneOf("n-1")).toBe("blocked");
    await send("/sessions/leader/attention/not-now", { ref: "n-1" });
    expect(await laneOf("n-1")).toBe("later");
    await send("/sessions/leader/attention/not-now", { ref: "n-1", undo: true });
    expect(await laneOf("n-1")).toBe("blocked");
    expect(leader.state.leaderTriage["n-1"].notNowCount).toBeUndefined();
    await send("/sessions/leader/attention/not-now", { ref: "n-1" });
    await send("/sessions/leader/attention/bring-to-top", { ref: "n-1" });
    expect(await laneOf("n-1")).toBe("blocked");
    expect((await send("/sessions/leader/attention/seen", { refs: [] })).status).toBe(400);
  });

  // Later means quiet: the question keeps its place under Later, but its flag takes it out of the amber
  // counts, badge, rings and reminders, until it is brought back.
  it("quiets a question while it is in Later", async () => {
    const { app, send, leader } = await setup();
    const question = leader.notifications.find((n) => n.id === "n-1")! as { later?: true; ringDue?: true };
    question.ringDue = true;
    await send("/sessions/leader/attention/not-now", { ref: "n-1" });
    expect(question.later).toBe(true);
    expect(question.ringDue).toBeUndefined();
    const entries = (await (await app.request("/attention")).json()).entries as Array<{ lane: string; ref: string }>;
    expect(entries.find((entry) => entry.ref === "n-1")?.lane).toBe("later");
    await send("/sessions/leader/attention/bring-to-top", { ref: "n-1" });
    expect(question.later).toBeUndefined();
  });

  // A leader puts something off for the user who asked it to (`takode attention later`), quoting
  // their words: without a time to Later, as the user's own Not now; with one until then, when it goes
  // back to its place. Nothing is read; the triage keeps who did it and why.
  it("lets a leader put an item off for the user, to Later or until a time", async () => {
    const { app, send, leader, lanes } = await setup();
    const later = (body: object) => send("/attention/later", { why: "not now, remind me tonight", ...body });
    expect(await (await later({ ref: "q-8" })).json()).toEqual({ ok: true, notNowCount: 1 });
    expect(await lanes()).toEqual(["step:n-1", "later:q-8"]);
    expect(leader.state.leaderTriage["q-8"].putOffBy).toEqual({
      sessionId: "leader",
      why: "not now, remind me tonight",
    });

    const timed = await (await later({ ref: "q-8", in: "2h" })).json();
    expect(timed).toMatchObject({ ok: true, until: expect.any(Number), untilText: expect.any(String) });
    expect(timed.until - Date.now()).toBeGreaterThan(2 * 3_600_000 - 60_000);
    expect(leader.state.leaderTriage["q-8"].laterUntil).toBe(timed.until);
    // The answer stays unread; the list shows the time it comes back.
    expect(leader.notifications.find((n) => n.id === "n-2")?.done).toBe(false);
    const entries = (await (await app.request("/attention")).json()).entries;
    expect(entries.find((entry: { ref: string }) => entry.ref === "q-8")).toMatchObject({
      lane: "later",
      laterUntil: timed.until,
    });
    // --at is read on the server.
    expect((await later({ ref: "n-1", at: "9am" })).status).toBe(200);
    expect(leader.state.leaderTriage["n-1"].laterUntil - Date.now()).toBeLessThanOrEqual(24 * 3_600_000);

    // A day too, and a question by the number alone, as Takode's reminders list it.
    const dated = await (await later({ ref: "1", at: "sat 10am" })).json();
    expect([new Date(dated.until).getDay(), new Date(dated.until).getHours()]).toEqual([6, 10]);
    expect(leader.state.leaderTriage["n-1"].laterUntil).toBe(dated.until);

    // Another leader's question isn't found here: the refusal says whose list it looked in.
    const refused = await later({ ref: "n-727" });
    expect(refused.status).toBe(404);
    expect((await refused.json()).error).toMatch(/^Nothing of #7 waits at n-727\..*--leader/);
    expect((await later({ ref: "q-404" })).status).toBe(404);
    expect((await later({ ref: "n-1", in: "10s" })).status).toBe(400);
    expect((await later({ ref: "n-1", in: "2h", at: "9am" })).status).toBe(400);
    expect((await send("/attention/later", { ref: "q-8" })).status).toBe(400);
  });

  // A chosen time past the item's deadline keeps it out of Urgent until then, so the leader hears so
  // and can tell the user.
  it("names the deadline when a Later goes past it", async () => {
    const { send, leader } = await setup();
    const by = Date.now() + 3_600_000;
    leader.state.leaderTriage = { "q-8": { label: { effort: "think", waits: "next", step: "Decide", at: 1, by } } };
    const late = await (await send("/attention/later", { ref: "q-8", why: "tomorrow", in: "3h" })).json();
    expect(late).toMatchObject({ deadline: by, deadlineText: expect.any(String) });
    const early = await (await send("/attention/later", { ref: "q-8", why: "soon", in: "30m" })).json();
    expect(early).not.toHaveProperty("deadline");
  });

  // A thread goes whole: the question that holds its place and the answer behind it, so the thread
  // doesn't stay in the list once the question is put off (the leader posted an answer, then asked).
  it("puts a whole thread off: its question and its unread answer", async () => {
    const { send, leader, lanes } = await setup();
    leader.notifications.push({
      id: "n-3",
      category: "review",
      summary: "Answer in q-7 | The overview",
      timestamp: Date.now() - 30_000,
      messageId: "m-3",
      threadKey: "q-7",
      questId: "q-7",
      unreadReason: "answer",
      done: false,
    });
    expect(await (await send("/attention/later", { ref: "q-7", why: "tomorrow", in: "1h" })).json()).toMatchObject({
      ok: true,
    });
    expect(Object.keys(leader.state.leaderTriage).sort()).toEqual(["n-1", "q-7"]);
    expect(await lanes()).toEqual(["read:q-8", "later:n-1"]);
  });

  // Only leaders, and another leader's item tells that leader who put it off and why.
  it("refuses agents that are no leader and tells the item's leader when another leader acts", async () => {
    const { send, caller, service } = await setup();
    const noted = vi.spyOn(service, "notePutOffForUser");
    caller.isLeader = false;
    caller.id = "worker";
    expect((await send("/attention/later", { ref: "q-8", why: "later", leader: "leader" })).status).toBe(403);
    caller.isLeader = true;
    caller.id = "other";
    expect((await send("/attention/later", { ref: "q-8", why: "after lunch", leader: "leader" })).status).toBe(200);
    expect(noted).toHaveBeenCalledWith("leader", { thread: "q-8", by: "#9", why: "after lunch" });
    caller.id = "leader";
    noted.mockClear();
    await send("/attention/later", { ref: "q-8", why: "later" });
    expect(noted).not.toHaveBeenCalled();
  });

  // Undo restores the Later the last Not now replaced, including its time.
  it("restores an earlier timed Later on Undo", async () => {
    const { send, leader } = await setup();
    const until = Date.now() + 3_600_000;
    expect((await send("/sessions/leader/attention/not-now", { ref: "q-8", until })).status).toBe(200);
    expect(leader.state.leaderTriage["q-8"].laterUntil).toBe(until);
    await send("/sessions/leader/attention/not-now", { ref: "q-8" });
    expect(leader.state.leaderTriage["q-8"].laterUntil).toBeUndefined();
    await send("/sessions/leader/attention/not-now", { ref: "q-8", undo: true });
    expect(leader.state.leaderTriage["q-8"]).toMatchObject({ laterUntil: until, notNowCount: 1 });
  });

  // An urgent answer is put off by its thread, as browsers read it, so agents see it in Later too.
  it("lists an urgent answer put off in Later", async () => {
    const { send, leader, lanes } = await setup();
    leader.notifications.push({
      id: "n-5",
      category: "review",
      summary: "Answer in q-9 | Server down",
      timestamp: Date.now() - 60_000,
      messageId: "m-5",
      threadKey: "q-9",
      questId: "q-9",
      urgent: true,
      done: false,
    } as never);
    expect((await lanes())[0]).toBe("urgent:q-9");
    await send("/sessions/leader/attention/not-now", { ref: "q-9" });
    expect(await lanes()).toContain("later:q-9");
  });

  // Off (the default), Scribes get no labelling work: labels, Not now and the ordered list are refused.
  it("refuses labels, Not now and the list while the assistant order is off", async () => {
    updateSettings({ assistantOrderEnabled: false });
    const { app, send } = await setup();
    expect((await app.request("/attention")).status).toBe(409);
    const label = { ref: "q-8", effort: "quick", waits: "next", step: "Say go" };
    expect(
      (
        await send("/assistant/triage", {
          leader: "7",
          lines: [label],
        })
      ).status,
    ).toBe(409);
    expect((await send("/sessions/leader/attention/not-now", { ref: "q-8" })).status).toBe(409);
    expect((await send("/attention/later", { ref: "q-8", why: "later" })).status).toBe(409);
  });
});
