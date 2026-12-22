import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { RouteContext } from "./context.js";
import { TopicStore } from "../topic-store.js";
import { TopicService } from "../topic-service.js";
import { createTopicRoutes } from "./topics.js";
import { setAssistantService } from "./assistant.js";
import { AssistantStore } from "../assistant-store.js";
import type { AssistantService } from "../assistant-service.js";
import { joinThread } from "../thread-join.js";
import type { LeaderThreadStatus } from "../../shared/thread-status-marker.js";

/**
 * The topics API on a disposable store with mocked quests: a leader files a quest under a topic,
 * the leaders' threads, and each thread's line of news (the assistant's when written).
 */

vi.mock("../quest-store.js", () => {
  const quests = [
    {
      questId: "q-1",
      title: "Launch T7",
      status: "done",
      sessionSpaceSlug: "Acme",
      createdAt: 1,
      leaderSessionId: "leader",
      // Finished just now: its wrap-up and unticked checks are what the Scribe builds Now from.
      completedAt: Date.now(),
      // Its status changed after the topic's own events (newer than any test's filing).
      statusChangedAt: Date.now() + 60_000,
      debriefTldr: "Launched; not tried on an iPhone.",
      verificationItems: [
        { text: "Check the T7 dashboard on the phone", checked: false },
        { text: "Restart the server", checked: true },
      ],
    },
    { questId: "q-2", title: "256K twin", status: "in_progress", sessionSpaceSlug: "Acme", createdAt: 2 },
  ];
  return {
    getQuest: async (id: string) => quests.find((quest) => quest.questId === id) ?? null,
    listQuests: async () => quests,
  };
});

let root: string;
/** Stores made by the current test, settled before their folder is removed. */
let stores: TopicStore[] = [];
let assistantStores: AssistantStore[] = [];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "topic-routes-"));
  stores = [];
  assistantStores = [];
});

afterEach(async () => {
  setAssistantService(null);
  await Promise.all([...stores, ...assistantStores].map((store) => store.flush()));
  await rm(root, { recursive: true, force: true });
});

async function setup(leaderThreadStatuses?: Record<string, LeaderThreadStatus>) {
  const store = new TopicStore(root);
  stores.push(store);
  await store.load();
  const service = new TopicService(store, {
    getSession: (id) =>
      leaderThreadStatuses && id === "leader" ? { id, messageHistory: [], state: { leaderThreadStatuses } } : undefined,
    getLeaderInfo: () => undefined,
    listLeaders: () => [],
    leaderOf: () => undefined,
    listQuests: async () => [],
    broadcastChanged: () => {},
  });
  // The assistant's lines and its notes for leaders.
  const lines = new AssistantStore(root);
  await lines.load();
  assistantStores.push(lines);
  const unjoined: unknown[] = [];
  setAssistantService({
    store: lines,
    noteThreadUnjoined: (...args: unknown[]) => unjoined.push(args),
  } as unknown as AssistantService);
  let caller: string | null = null;
  const ctx = {
    resolveId: (raw: string) => raw,
    authenticateCompanionCallerOptional: () => (caller ? { callerId: caller, caller: {} } : null),
    launcher: {
      getSession: (id: string) => ({ memorySessionSpaceSlug: "Acme", isOrchestrator: id === "leader" }),
      getSessionNum: () => 7,
    },
    wsBridge: {
      // The leader discussed q-1 in one turn, opened by the user's message in its tab.
      getSession: (id: string) =>
        id === "leader"
          ? {
              messageHistory: [
                { type: "user_message", id: "u-main", content: "status?", timestamp: 1 },
                { type: "user_message", id: "u-q1", content: "launch", timestamp: 2, threadKey: "q-1", questId: "q-1" },
              ],
              notifications: [
                { id: "n1", category: "needs-input", summary: "Which context lengths?", threadKey: "q-2", done: false },
                { id: "n2", category: "review", summary: "Answer in main | Done", threadKey: "main", done: false },
                { id: "n3", category: "needs-input", summary: "Answered already", threadKey: "q-1", done: true },
              ],
              board: new Map([
                ["q-2", { questId: "q-2", title: "256K twin", status: "IMPLEMENTING", createdAt: 1, updatedAt: 1 }],
                ["q-3", { questId: "q-3", title: "Later", status: "QUEUED", createdAt: 2, updatedAt: 2 }],
              ]),
              pendingPermissions: new Map(),
            }
          : undefined,
      persistSessionById: () => {},
      broadcastToSession: () => {},
    },
  } as unknown as RouteContext;
  const app = createTopicRoutes(ctx, () => service);
  const send = (path: string, method: string, body: object) =>
    app.request(path, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { app, store, service, lines, unjoined, ctx, send, setCaller: (id: string | null) => (caller = id) };
}

describe("topic routes", () => {
  it("files a leader's quest under a topic and tells quest create the leader's topics", async () => {
    const { app, store, send, setCaller } = await setup();
    setCaller("leader");
    store.enableLeader("leader");
    const filed = await (await send("/topics/assign", "POST", { questId: "q-1", topic: "T7 run" })).json();
    expect(filed).toMatchObject({ created: true, topic: { name: "T7 run", space: "Acme", nameSource: "agent" } });

    const status = await (await app.request("/topics/caller-status")).json();
    expect(status).toEqual({ enabled: true, space: "Acme", topics: ["T7 run"] });

    // A quest the leader just created has no leader recorded until it is dispatched: its filing is
    // still the leader's event.
    await send("/topics/assign", "POST", { questId: "q-2", topic: "T7 run" });
    const filed2 = store.pendingEvents(filed.topic.id).find((event) => event.questId === "q-2");
    expect(filed2).toMatchObject({ kind: "quest_filed", leaderId: "leader" });
  });

  it("moves several quests in one request as one change", async () => {
    const { app, store, send, setCaller } = await setup();
    store.assign({ questId: "q-1", space: "Acme", name: "T7 run", by: "agent", byAgent: false });
    store.assign({ questId: "q-2", space: "Acme", name: "Twin", by: "agent", byAgent: false });
    setCaller("leader");
    const moved = await (
      await send("/topics/move", "POST", { questIds: ["q-1", "q-2"], topic: "Long context" })
    ).json();
    expect(moved).toMatchObject({ name: "Long context", questIds: ["q-1", "q-2"] });
    setCaller(null);
    const { changes } = await (await app.request("/topics?space=Acme")).json();
    expect(changes).toEqual([
      expect.objectContaining({
        text: 'Moved q-1 and q-2 to "Long context" from "T7 run" (1) and "Twin" (1)',
        byAgent: false,
      }),
    ]);
    // A quest that doesn't exist fails the whole request, naming it.
    const missing = await send("/topics/move", "POST", { questIds: ["q-1", "q-9"], topic: "T7 run" });
    expect(missing.status).toBe(404);
    expect((await missing.json()).error).toContain("q-9");
    expect(store.topicOfQuest("q-1")?.name).toBe("Long context");
  });

  it("lets the user dismiss changes from the panel without undoing them", async () => {
    const { app, store, send, setCaller } = await setup();
    const { topic } = store.assign({ questId: "q-1", space: "Acme", name: "T7 run", by: "user", byAgent: false });
    const { topic: twin } = store.assign({ questId: "q-2", space: "Acme", name: "Twin", by: "agent", byAgent: false });
    store.merge(twin.id, topic.id, true, "Folded");
    setCaller(null);
    const before = await (await app.request("/topics?space=Acme")).json();
    expect(before.changes).toHaveLength(1);
    expect((await send("/topics/changes/dismiss", "POST", { ids: [before.changes[0].id] })).status).toBe(200);
    expect((await (await app.request("/topics?space=Acme")).json()).changes).toEqual([]);
    expect(store.topicOfQuest("q-2")?.name).toBe("T7 run");
    expect((await send("/topics/changes/dismiss", "POST", {})).status).toBe(400);
  });

  it("counts a topic's quests' own changes as activity, for topics older than their events", async () => {
    // Events exist only since topics were turned on; a quest that finished before that still says
    // when its topic was last active.
    const { app, store, setCaller } = await setup();
    store.assign({ questId: "q-1", space: "Acme", name: "T7 run", by: "agent", byAgent: false, leaderId: "leader" });
    setCaller("leader");
    const listed = (await (await app.request("/topics?leader=leader")).json()).topics[0];
    expect(listed).toMatchObject({ name: "T7 run", latestActivity: { text: "q-1 finished", questId: "q-1" } });
    expect(listed.activityAt).toBeGreaterThan(Date.now());
  });

  it("gives the page each finished quest's one-line wrap-up for its quest log", async () => {
    const { app, store, setCaller } = await setup();
    const { topic } = store.assign({ questId: "q-1", space: "Acme", name: "T7 run", by: "agent", byAgent: false });
    setCaller("leader");
    const detail = await (await app.request(`/topics/${topic.id}`)).json();
    expect(detail.quests).toEqual([
      expect.objectContaining({
        questId: "q-1",
        status: "done",
        completedAt: expect.any(Number),
        wrapUp: "Launched; not tried on an iPhone.",
      }),
    ]);
  });
  // Jiayi (Nov 2): the page listed open quests as "in progress" only; each carries its news line,
  // as Home shows it: the assistant's line for it, else a stand-in. A finished quest has none
  // (its wrap-up is in the quest log).
  it("gives each open quest its line of news, the assistant's when written", async () => {
    const { app, store, lines, setCaller } = await setup();
    const { topic } = store.assign({ questId: "q-2", space: "Acme", name: "T7 run", by: "agent", byAgent: false });
    store.assign({ questId: "q-1", space: "Acme", name: "T7 run", by: "agent", byAgent: false });
    setCaller("leader");
    const quests = async () =>
      Object.fromEntries(
        (
          (await (await app.request(`/topics/${topic.id}`)).json()).quests as Array<{ questId: string; news?: string }>
        ).map((quest) => [quest.questId, quest.news]),
      );
    // q-2 has no agent note yet, so no stand-in either.
    expect(await quests()).toEqual({ "q-1": undefined, "q-2": undefined });
    lines.setHomeLines("other", [{ key: "q-2", text: "Older line." }]);
    vi.useFakeTimers({ now: Date.now() + 1000, toFake: ["Date"] });
    lines.setHomeLines("leader", [{ key: "q-2", text: "The twin reached 0.32." }]);
    lines.setHomeLines("leader", [{ key: "q-1", text: "Not shown: q-1 is done." }]);
    vi.useRealTimers();
    expect(await quests()).toEqual({ "q-1": undefined, "q-2": "The twin reached 0.32." });
  });

  it("keeps the user's requests for one page", async () => {
    const { app, store, send, setCaller } = await setup();
    const { topic } = store.assign({
      questId: "q-1",
      space: "Acme",
      name: "Daily briefing",
      by: "agent",
      byAgent: false,
      leaderId: "leader",
    });
    setCaller("leader");
    const saved = await send(`/topics/${topic.id}/instructions`, "POST", {
      text: "Keep links to the two newest reports.",
    });
    expect(saved.status).toBe(200);
    expect((await (await app.request(`/topics/${topic.id}`)).json()).instructions).toBe(
      "Keep links to the two newest reports.",
    );
  });

  it("shows a leader's panel the topics of its own quests", async () => {
    const { app, store } = await setup();
    store.assign({ questId: "q-1", space: "Acme", name: "T7 run", by: "agent", byAgent: false });
    store.assign({ questId: "q-2", space: "Acme", name: "Seeded QA", by: "agent", byAgent: false });
    const everything = await (await app.request("/topics?space=Acme")).json();
    expect(everything.topics.map((topic: { name: string }) => topic.name).sort()).toEqual(["Seeded QA", "T7 run"]);
    const own = await (await app.request("/topics?leader=leader")).json();
    expect(own.topics.map((topic: { name: string }) => topic.name)).toEqual(["T7 run"]);
  });

  // New thread: the user starts a thread on purpose, a lightweight conversation of the leader that
  // is not a topic. It joins a topic when filed there, or by following the first quest started
  // from it.
  it("starts, lists and files a leader's threads, and lets a quest started from one pull it along", async () => {
    const { app, store, send } = await setup();
    const refused = await send("/topics/threads", "POST", { leader: "leader", name: "Quick question" });
    expect(refused.status).toBe(404);

    store.enableLeader("leader");
    const { thread } = await (
      await send("/topics/threads", "POST", { leader: "leader", name: "Quick question", startedFrom: "Q-2" })
    ).json();
    expect(thread).toMatchObject({ name: "Quick question", leaderId: "leader", startedFrom: "q-2" });
    expect((await (await app.request("/topics?leader=leader")).json()).topics).toEqual([]);
    const [listed] = (await (await app.request("/topics/threads?leader=leader")).json()).threads;
    // The Threads view orders idle threads by interaction: with no message yet, its creation.
    expect(listed.interactionAt).toBe(listed.createdAt);

    // q-1 was started from a message in the thread: filing it pulls the thread into its topic.
    const quest = (await import("../quest-store.js")) as unknown as { getQuest: (id: string) => Promise<unknown> };
    const q1 = (await quest.getQuest("q-1")) as { relationships?: unknown };
    q1.relationships = { startedFrom: { sessionId: "leader", messageId: "m", threadKey: thread.key, timestamp: 1 } };
    await send("/topics/assign", "POST", { questId: "q-1", topic: "T7 run" });
    const [filed] = (await (await app.request("/topics/threads?leader=leader")).json()).threads;
    expect(filed.topic).toMatchObject({ name: "T7 run" });
    const own = await (await app.request("/topics?leader=leader")).json();
    expect(own.topics[0]).toMatchObject({ name: "T7 run", threads: [{ name: "Quick question" }] });
  });

  it("lists each thread with its current status, however old", async () => {
    // A thread's row in the status row shows its Ready summary; the list carries every thread's
    // status from the leader's saved statuses, not only recent ones.
    const statuses: Record<string, LeaderThreadStatus> = {};
    const { store, send, app } = await setup(statuses);
    store.enableLeader("leader");
    const { thread } = await (await send("/topics/threads", "POST", { leader: "leader", name: "Old question" })).json();
    statuses[thread.key] = {
      kind: "ready",
      label: "Thread Ready",
      threadKey: thread.key,
      summary: "answered last month",
      messageId: "a-old",
      timestamp: 1,
      updatedAt: 1,
    };
    const [listed] = (await (await app.request("/topics/threads?leader=leader")).json()).threads;
    expect(listed.status).toMatchObject({ kind: "ready", summary: "answered last month", threadKey: thread.key });
  });

  it("starts a thread about a Library artifact, which its thread list and the leader's tag name", async () => {
    // Questions asked from an artifact's view go to a thread tied to that artifact: the view finds
    // it again in the leader's thread list, and the leader is told which artifact it is about.
    const { app, store, send } = await setup();
    store.enableLeader("leader");
    const artifact = { id: "c0a3178d-6b34-436f-9c7b-640c4510a376", title: "The Rocq proof eval, explained" };
    const { thread } = await (
      await send("/topics/threads", "POST", { leader: "leader", name: artifact.title, startedFrom: "q-2", artifact })
    ).json();
    expect(thread).toMatchObject({ startedFrom: "q-2", artifact });
    const [listed] = (await (await app.request("/topics/threads?leader=leader")).json()).threads;
    expect(listed.artifact).toEqual(artifact);
    // A malformed artifact is left out rather than stored.
    const plain = (
      await (await send("/topics/threads", "POST", { leader: "leader", name: "x", artifact: { id: 1 } })).json()
    ).thread;
    expect(plain.artifact).toBeUndefined();
  });

  // Jiayi: a leader's proposals and questions with no home went to Main, so they showed up in
  // whatever topic was on screen. A leader opens a thread for them instead, filed under a topic.
  it("lets a leader open a thread of its own, filed under a topic, and leaves none behind for an unknown topic", async () => {
    const { app, store, send, setCaller } = await setup();
    store.enableLeader("leader");
    store.assign({ questId: "q-2", space: "Acme", name: "T7 run", by: "agent", byAgent: false });
    setCaller("leader");
    const { thread } = await (
      await send("/topics/threads", "POST", { leader: "leader", name: "Faster eval sweeps", topic: "T7 run" })
    ).json();
    expect(thread).toMatchObject({ name: "Faster eval sweeps", startedBy: "leader", topic: { name: "T7 run" } });

    const refused = await send("/topics/threads", "POST", { leader: "leader", name: "Stray", topic: "No such topic" });
    expect(refused.status).toBe(404);
    const threads = (await (await app.request("/topics/threads?leader=leader")).json()).threads;
    expect(threads.map((entry: { name: string }) => entry.name)).toEqual(["Faster eval sweeps"]);

    // The user starting one (the browser, not the leader) is not the leader's.
    setCaller(null);
    const mine = (await (await send("/topics/threads", "POST", { leader: "leader", name: "Mine" })).json()).thread;
    expect(mine.startedBy).toBeUndefined();
  });

  // The assistant joins a new thread onto the earlier conversation it continues; the user's Undo
  // makes it a thread of its own again, and the leader hears of it.
  it("lets the user undo a join", async () => {
    const { store, ctx, unjoined, send } = await setup();
    store.enableLeader("leader");
    const earlier = store.startThread({ space: "Acme", name: "Composer sits low", leaderId: "leader" });
    const later = store.startThread({ space: "Acme", name: "Composer a bit high", leaderId: "leader" });
    joinThread(ctx.wsBridge, store, {
      leaderId: "leader",
      threadKey: later.key,
      intoKey: earlier.key,
      by: "assistant",
    });
    const undone = await send("/topics/threads/unjoin", "POST", { leader: "leader", thread: later.key });
    expect((await undone.json()).thread.joinedInto).toBeUndefined();
    expect(unjoined).toEqual([["leader", expect.objectContaining({ key: later.key, from: earlier.key })]]);
    expect((await send("/topics/threads/unjoin", "POST", { leader: "leader" })).status).toBe(400);
  });

  // Home shows a line of news per thread: the assistant's once written, a stand-in before that.
  it("shows the assistant's lines for a leader's threads, which win over the stand-ins", async () => {
    const { app, store, lines: assistantLines } = await setup();
    store.enableLeader("leader");
    const lines = async () => (await (await app.request("/topics/home-lines?leader=leader&quests=q-1")).json()).lines;
    // q-1 is done with a debrief summary: its stand-in.
    expect((await lines())["q-1"]).toMatchObject({ text: "Launched; not tried on an iPhone.", source: "debrief" });
    assistantLines.setHomeLines("leader", [{ key: "q-1", text: "T7 is live; the phone check is left." }]);
    expect((await lines())["q-1"]).toMatchObject({ text: "T7 is live; the phone check is left.", source: "assistant" });
    // Another leader's line for the quest is that leader's.
    assistantLines.setHomeLines("other", [{ key: "q-1", text: "Other leader's line." }]);
    expect((await lines())["q-1"]).toMatchObject({ text: "T7 is live; the phone check is left." });
  });

  it("shows the leader's newer Waiting words in a line's place until newer news", async () => {
    // Jiayi (Dec 1): after a new request, a thread's line kept telling the last finished request
    // while the leader had marked the thread Waiting on the new one.
    const statuses: Record<string, LeaderThreadStatus> = {};
    const status = (threadKey: string, kind: "waiting" | "ready", summary: string, timestamp: number) =>
      ({
        kind,
        label: kind === "waiting" ? "Thread Waiting" : "Thread Ready",
        threadKey,
        summary,
        messageId: "m",
        timestamp,
        updatedAt: timestamp,
      }) as const;
    const { app, store, lines: assistantLines } = await setup(statuses);
    store.enableLeader("leader");
    const thread = store.startThread({ space: "Acme", name: "Relay", leaderId: "leader" });
    const lines = async () => (await (await app.request("/topics/home-lines?leader=leader&quests=q-1")).json()).lines;
    // The assistant's line about the last finished result.
    assistantLines.noteResult("leader", "q-1", { kind: "answer", text: "Sixth version checked." });
    const resultAt = assistantLines.resultsToLine("leader")[0]!.at;
    assistantLines.markResultsLined("leader", ["q-1"], resultAt);
    assistantLines.setHomeLines("leader", [{ key: "q-1", text: "Sixth version checked; print it." }]);
    expect(assistantLines.homeLines("leader")["q-1"]).toMatchObject({ about: resultAt });

    // The leader marks the thread Waiting on the new request after that result: its words show,
    // even though the assistant wrote the line later (the line is still about the older result).
    statuses["q-1"] = status("q-1", "waiting", "Worker is revising the seventh version", resultAt + 1);
    // A plain thread's status, keyed by its address, reaches its line too (it had none yet).
    statuses[thread.address!] = status(thread.address!, "waiting", "Checking the relay", 5);
    expect(await lines()).toMatchObject({
      "q-1": { text: "Worker is revising the seventh version", source: "waiting" },
      [thread.key]: { text: "Checking the relay", source: "waiting" },
    });

    // Waiting words older than the news the line tells leave the line; newer Ready words do too.
    statuses["q-1"] = status("q-1", "waiting", "Sixth version in review", resultAt - 1);
    expect((await lines())["q-1"]).toMatchObject({ text: "Sixth version checked; print it.", source: "assistant" });
    statuses["q-1"] = status("q-1", "ready", "Sixth version answered and quest closed", resultAt + 1);
    expect((await lines())["q-1"]).toMatchObject({ text: "Sixth version checked; print it.", source: "assistant" });
  });
});
