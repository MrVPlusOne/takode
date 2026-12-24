import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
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
 * The leaders' threads API on a disposable store with mocked quests: starting and listing threads,
 * undoing a join, and each thread's line of news (the assistant's when written).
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
    { questId: "q-2", title: "Small photo copy", status: "in_progress", sessionSpaceSlug: "Acme", createdAt: 2 },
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
    isLeader: (id) => id === "leader",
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
                // Written in a Library topic's conversation, before topics were retired.
                { type: "user_message", id: "u-t", content: "old", timestamp: 3, threadKey: "topic:aaaaaaaa" },
              ],
              notifications: [
                { id: "n1", category: "needs-input", summary: "Which context lengths?", threadKey: "q-2", done: false },
                { id: "n2", category: "review", summary: "Answer in main | Done", threadKey: "main", done: false },
                { id: "n3", category: "needs-input", summary: "Answered already", threadKey: "q-1", done: true },
              ],
              board: new Map([
                [
                  "q-2",
                  { questId: "q-2", title: "Small photo copy", status: "IMPLEMENTING", createdAt: 1, updatedAt: 1 },
                ],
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

describe("leader thread routes", () => {
  it("starts and lists a leader's threads, and only a leader's", async () => {
    const { app, send } = await setup();
    const refused = await send("/topics/threads", "POST", { leader: "worker", name: "Quick question" });
    expect(refused.status).toBe(404);

    const { thread } = await (
      await send("/topics/threads", "POST", { leader: "leader", name: "Quick question", startedFrom: "Q-2" })
    ).json();
    expect(thread).toMatchObject({ name: "Quick question", leaderId: "leader", startedFrom: "q-2" });
    const [listed] = (await (await app.request("/topics/threads?leader=leader")).json()).threads;
    // The Threads view orders idle threads by interaction: with no message yet, its creation.
    expect(listed.interactionAt).toBe(listed.createdAt);
  });

  it("lists each thread with its current status, however old", async () => {
    // A thread's row in the status row shows its Ready summary; the list carries every thread's
    // status from the leader's saved statuses, not only recent ones.
    const statuses: Record<string, LeaderThreadStatus> = {};
    const { store, send, app } = await setup(statuses);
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
    const artifact = { id: "a27f0001-7c2d-4e8f-9a01-2b3c4d5e6f76", title: "The photo search test, explained" };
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
  // whatever was on screen. A leader opens a thread for them instead.
  it("lets a leader open a thread of its own", async () => {
    const { send, setCaller } = await setup();
    setCaller("leader");
    const { thread } = await (
      await send("/topics/threads", "POST", { leader: "leader", name: "Faster eval sweeps" })
    ).json();
    expect(thread).toMatchObject({ name: "Faster eval sweeps", startedBy: "leader" });

    // The user starting one (the browser, not the leader) is not the leader's.
    setCaller(null);
    const mine = (await (await send("/topics/threads", "POST", { leader: "leader", name: "Mine" })).json()).thread;
    expect(mine.startedBy).toBeUndefined();
  });

  // The assistant joins a new thread onto the earlier conversation it continues; the user's Undo
  // makes it a thread of its own again, and the leader hears of it.
  it("names a retired topic an old address points at, and says whether anything was written in it", async () => {
    // The browser shows such an address read-only, or goes Home when nothing was written there.
    const topic = (id: string, name: string) => ({
      id,
      space: "Acme",
      name,
      nameSource: "agent",
      aliases: [],
      createdAt: 1,
      updatedAt: 1,
      page: null,
      events: [],
    });
    await writeFile(
      join(root, "topics.json"),
      JSON.stringify({
        version: 1,
        topics: {
          "aaaaaaaa-0000": topic("aaaaaaaa-0000", "Library and topic pages"),
          "bbbbbbbb-0000": topic("bbbbbbbb-0000", "Never written in"),
        },
        questTopics: {},
        cursors: {},
      }),
    );
    const { app, store } = await setup();
    const thread = store.startThread({ space: "Acme", name: "A thread", leaderId: "leader" });
    const ask = (key: string) => app.request(`/topics/retired?leader=leader&key=${encodeURIComponent(key)}`);
    expect(await (await ask("topic:aaaaaaaa")).json()).toEqual({ name: "Library and topic pages", messages: true });
    expect(await (await ask("topic:bbbbbbbb")).json()).toEqual({ name: "Never written in", messages: false });
    expect((await ask(thread.key)).status).toBe(404);
    expect((await ask("topic:cccccccc")).status).toBe(404);
  });

  it("lets the user undo a join", async () => {
    const { store, ctx, unjoined, send } = await setup();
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
