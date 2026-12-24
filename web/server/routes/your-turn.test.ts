import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Hono } from "hono";
import type { RouteContext } from "./context.js";
import { TopicStore } from "../topic-store.js";
import { AssistantStore } from "../assistant-store.js";
import { AssistantService } from "../assistant-service.js";
import { createAssistantRoutes, setAssistantService } from "./assistant.js";
import { registerYourTurnRoutes } from "./your-turn.js";
import { threadStatusMessageIdHash } from "../../shared/thread-status-marker.js";

/**
 * "Your turn" over HTTP: the assistant marks a leader's threads (`/assistant/your-turn`) and clears them, the
 * user's browser ends one with Done or puts it off with Remind me later, and `GET /your-turn` lists
 * the open marks across leaders for the daily briefing. One leader session, kept between requests.
 */

vi.mock("../quest-store.js", () => ({ getQuest: async () => null, listQuests: async () => [] }));

let root: string;
let stores: Array<TopicStore | AssistantStore> = [];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "your-turn-routes-"));
  stores = [];
});

afterEach(async () => {
  setAssistantService(null);
  await Promise.all(stores.map((store) => store.flush()));
  await rm(root, { recursive: true, force: true });
});

/** `other`: a second leader whose main thread is marked too, for an ambiguous `main`. */
async function setup(options: { other?: boolean } = {}) {
  const store = new TopicStore(root);
  stores.push(store);
  await store.load();
  const assistantStore = new AssistantStore(root);
  await assistantStore.load();
  assistantStore.setSessionId("assistant");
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
    board: new Map([["q-12", { questId: "q-12", title: "Garden app roadmap" }]]),
  };
  const other = {
    id: "other",
    state: {
      isOrchestrator: true,
      leaderYourTurn: { main: { note: "Pick a flight", setAt: 1 } },
    } as Record<string, any>,
    messageHistory: [],
    notifications: [],
  };
  const sessions: Record<string, any> = { leader, ...(options.other ? { other } : {}) };
  const nums: Record<string, number> = { leader: 7, other: 9, briefer: 12, assistant: 13 };
  const names: Record<string, string> = {
    leader: "Daily Leader",
    other: "Fun Leader",
    briefer: "Briefing",
    assistant: "Assistant",
  };
  let caller: string | null = "assistant";
  const persisted = vi.fn();
  const ctx = {
    resolveId: (raw: string) => raw,
    authenticateCompanionCallerOptional: () => (caller ? { callerId: caller, caller: {} } : null),
    authenticateTakodeCaller: () =>
      caller ? { callerId: caller, caller: {} } : { response: Response.json({ error: "No session" }, { status: 401 }) },
    launcher: {
      getSession: (id: string) => ({ memorySessionSpaceSlug: "Acme", isOrchestrator: id in sessions, name: names[id] }),
      getSessionNum: (id: string) => nums[id],
      listSessions: () =>
        Object.keys(sessions).map((id) => ({
          sessionId: id,
          sessionNum: nums[id],
          name: names[id],
          isOrchestrator: true,
        })),
    },
    wsBridge: {
      getSession: (id: string) => sessions[id],
      persistSessionById: persisted,
    },
  } as unknown as RouteContext;
  const app = new Hono();
  app.route(
    "/",
    createAssistantRoutes(ctx, () => service),
  );
  registerYourTurnRoutes(app, ctx);
  const send = (path: string, body: object) =>
    app.request(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const list = async () => (await (await app.request("/your-turn")).json()).entries;
  const cleared = async (since = 0) => (await (await app.request(`/your-turn/cleared?since=${since}`)).json()).entries;
  setAssistantService(service);
  return { send, list, cleared, leader, other, service, persisted, setCaller: (id: string | null) => (caller = id) };
}

describe("Your turn routes", () => {
  it("lets the assistant mark a thread, lists it with its link, and clears it", async () => {
    const { send, list, persisted } = await setup();
    const marked = await send("/assistant/your-turn", {
      leader: "leader",
      thread: "q-12",
      note: "Choose a first game milestone",
    });
    expect(await marked.json()).toEqual({ thread: "q-12", note: "Choose a first game milestone" });
    expect(persisted).toHaveBeenCalledWith("leader");
    // The briefing's list names the leader, the quest's title, the note and the report's place.
    expect(await list()).toEqual([
      expect.objectContaining({
        leaderNum: 7,
        leaderName: "Daily Leader",
        thread: "q-12",
        title: "Garden app roadmap",
        note: "Choose a first game milestone",
        messageIndex: 1,
      }),
    ]);
    // The assistant saw it handled elsewhere.
    expect(await (await send("/your-turn/clear", { thread: "q-12", why: "q-14: chose two" })).json()).toMatchObject({
      cleared: true,
    });
    expect(await list()).toEqual([]);
  });

  it("refuses a mark the user already answered, with the reason for the assistant", async () => {
    const { send, leader } = await setup();
    leader.messageHistory.push({
      type: "user_message",
      id: "u-2",
      content: "Go with two",
      timestamp: 3,
      threadKey: "q-12",
    } as any);
    const refused = await send("/assistant/your-turn", {
      leader: "leader",
      thread: "q-12",
      note: "Choose a milestone",
    });
    expect(refused.status).toBe(400);
    expect((await refused.json()).error).toMatch(/already replied/);
  });

  it("ends a mark on the user's Done and hides it until the time they pick with Remind me later", async () => {
    const { send, list, setCaller } = await setup();
    await send("/assistant/your-turn", { leader: "leader", thread: "q-12", note: "Choose a first game milestone" });
    setCaller(null);
    expect((await send("/sessions/leader/your-turn/snooze", { threadKey: "q-12", durationMs: 1_000 })).status).toBe(
      400,
    );
    expect((await send("/sessions/leader/your-turn/snooze", { threadKey: "q-12", durationMs: 3_600_000 })).status).toBe(
      200,
    );
    expect((await list())[0].snoozedUntil).toBeGreaterThan(Date.now());
    expect(await (await send("/sessions/leader/your-turn/done", { threadKey: "q-12" })).json()).toEqual({
      ok: true,
      ended: true,
    });
    expect(await list()).toEqual([]);
    expect((await send("/sessions/leader/your-turn/snooze", { threadKey: "q-12", durationMs: 3_600_000 })).status).toBe(
      404,
    );
  });

  it("names the marked result behind the fingerprint the tab projection carries for a long ID", async () => {
    // Codex result IDs can run to 460 characters, past what the tab projection carries, so the
    // projection sends a fingerprint and opening the mark asks for the ID here. A fingerprint of
    // another result, or a mark that ended, gets 404: the browser then stays at the thread's latest.
    const { leader } = await setup();
    const app = new Hono();
    registerYourTurnRoutes(app, {
      resolveId: (raw: string) => raw,
      wsBridge: { getSession: (id: string) => (id === "leader" ? leader : undefined) },
    } as unknown as RouteContext);
    const longId = `codex-agent-${"x".repeat(420)}`;
    leader.state.leaderYourTurn = { "q-12": { note: "Choose a first game milestone", setAt: 1, messageId: longId } };
    const target = (hash: string) =>
      app.request(`/sessions/leader/your-turn/target?threadKey=q-12&messageIdHash=${hash}`);

    const found = await target(threadStatusMessageIdHash(longId));
    expect(found.status).toBe(200);
    expect(await found.json()).toEqual({ messageId: longId });
    expect((await target(threadStatusMessageIdHash("another result"))).status).toBe(404);
    leader.state.leaderYourTurn["q-12"].endedAt = 2;
    expect((await target(threadStatusMessageIdHash(longId))).status).toBe(404);
  });
  it("lets any agent clear a mark on the user's word, keeps who and why, and tells the thread's leader", async () => {
    // The Daily Leader's briefing (#12) heard the user say the roadmap is done. It clears the mark
    // on another leader's thread without naming that leader, the mark keeps the user's words, and
    // the owning leader hears of it with its next delivery.
    const { send, list, leader, service, setCaller } = await setup();
    await send("/assistant/your-turn", { leader: "leader", thread: "q-12", note: "Choose a first game milestone" });
    setCaller("briefer");
    const cleared = await send("/your-turn/clear", {
      thread: "q-12",
      why: "  the roadmap is done,\n no need to read it",
    });
    expect(await cleared.json()).toEqual({ ok: true, cleared: true, thread: "q-12", leader: "#7 Daily Leader" });
    expect(await list()).toEqual([]);
    expect(leader.state.leaderYourTurn["q-12"]).toMatchObject({
      endedBy: "agent",
      clearedBy: { sessionId: "briefer", why: "the roadmap is done, no need to read it" },
    });
    expect(service.rideAlongNotes().take("leader")).toBe(
      '#12 Briefing cleared the Your turn mark on q-12 "Garden app roadmap" ("Choose a first game milestone"): "the roadmap is done, no need to read it". Nothing to do unless the user still needs to come back to it.',
    );

    // The assistant can't bring the same result back, and learns why.
    setCaller("assistant");
    const remark = await send("/assistant/your-turn", {
      leader: "leader",
      thread: "q-12",
      note: "Choose a first game milestone",
    });
    expect(remark.status).toBe(400);
    expect((await remark.json()).error).toMatch(/an agent cleared it: "the roadmap is done/);

    // Clearing again is a no-op that says so.
    setCaller("briefer");
    expect(await (await send("/your-turn/clear", { thread: "q-12", why: "done" })).json()).toEqual({
      ok: true,
      cleared: false,
      thread: "q-12",
    });
  });

  it("notes evidence that a mark looks done for the user to settle, and restores a cleared mark", async () => {
    // The briefing saw a colleague's Slack update implying the user decided: it notes it on the mark,
    // and the list (and the user's Needs attention row) shows it beside Done. Later a clear on clear
    // evidence turns out wrong, and the user asks for it back: restore reopens it.
    const { send, list, setCaller } = await setup();
    await send("/assistant/your-turn", { leader: "leader", thread: "q-12", note: "Choose a first game milestone" });
    setCaller("briefer");
    expect((await send("/your-turn/looks-done", { thread: "q-12" })).status).toBe(400);
    expect(
      await (await send("/your-turn/looks-done", { thread: "q-12", why: "Sam in #games: milestone two it is" })).json(),
    ).toEqual({ ok: true, noted: true, thread: "q-12", leader: "#7 Daily Leader" });
    expect((await list())[0]).toMatchObject({ thread: "q-12", looksDone: "Sam in #games: milestone two it is" });

    expect(await (await send("/your-turn/restore", { thread: "q-12" })).json()).toEqual({
      ok: true,
      restored: false,
      thread: "q-12",
    });
    await send("/your-turn/clear", { thread: "q-12", why: "Sam in #games: decided with the user, milestone two" });
    expect(await list()).toEqual([]);
    expect(await (await send("/your-turn/restore", { thread: "q-12" })).json()).toEqual({
      ok: true,
      restored: true,
      thread: "q-12",
      note: "Choose a first game milestone",
    });
    expect(await list()).toEqual([expect.objectContaining({ thread: "q-12", note: "Choose a first game milestone" })]);
    expect((await list())[0].looksDone).toBeUndefined();

    // No mark at all: nothing noted.
    expect(await (await send("/your-turn/looks-done", { thread: "q-99", why: "done" })).json()).toEqual({
      ok: true,
      noted: false,
      thread: "q-99",
    });
  });

  it("lets the assistant clear a settled mark quietly, and lists cleared marks for the briefing", async () => {
    // The assistant owns clearing marks that other work settles, so the leader hears nothing of it (no
    // extra workload). The briefing lists what agents cleared, with who and why, to offer restore;
    // marks the user dismissed themselves are not listed.
    const { send, list, cleared, leader, service } = await setup();
    await send("/assistant/your-turn", { leader: "leader", thread: "q-12", note: "Choose a first game milestone" });
    const before = Date.now();
    const done = await send("/your-turn/clear", {
      thread: "q-12",
      why: "q-14: user chose milestone two, now under way",
    });
    expect(await done.json()).toMatchObject({ cleared: true });
    expect(await list()).toEqual([]);
    expect(service.rideAlongNotes().take("leader")).toBeNull();
    leader.state.leaderYourTurn.main = { note: "Read the plan", setAt: 1, endedAt: before, endedBy: "done" };

    expect(await cleared()).toEqual([
      {
        leaderNum: 7,
        leaderName: "Daily Leader",
        thread: "q-12",
        title: "Garden app roadmap",
        note: "Choose a first game milestone",
        clearedAt: expect.any(Number),
        clearedBy: "#13 Assistant",
        why: "q-14: user chose milestone two, now under way",
      },
    ]);
    expect(await cleared(Date.now() + 60_000)).toEqual([]);
  });

  it("needs a session, the user's words and, for a main thread two leaders marked, the leader", async () => {
    const { send, leader, other, service, setCaller } = await setup({ other: true });
    leader.state.leaderYourTurn = { main: { note: "Read the plan", setAt: 1 } };
    setCaller(null);
    expect((await send("/your-turn/clear", { thread: "main", why: "done" })).status).toBe(401);
    setCaller("briefer");
    expect((await send("/your-turn/clear", { thread: "main" })).status).toBe(400);
    expect((await send("/your-turn/clear", { thread: "main", why: "   " })).status).toBe(400);
    const ambiguous = await send("/your-turn/clear", { thread: "main", why: "done" });
    expect(ambiguous.status).toBe(409);
    expect((await ambiguous.json()).error).toMatch(/\(#7 Daily Leader, #9 Fun Leader\): name one with --leader/);

    // A leader clearing its own mark needs no note about it.
    setCaller("other");
    const own = await send("/your-turn/clear", { thread: "main", why: "I booked it", leader: "other" });
    expect(await own.json()).toMatchObject({ cleared: true, leader: "#9 Fun Leader" });
    expect(other.state.leaderYourTurn.main.endedBy).toBe("agent");
    expect(leader.state.leaderYourTurn.main.endedAt).toBeUndefined();
    expect(service.rideAlongNotes().take("other")).toBeNull();
  });
});
