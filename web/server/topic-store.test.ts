import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { TopicStore } from "./topic-store.js";

/**
 * The leaders' threads on disposable state: starting, numbering, settling, handing off to a quest,
 * removing an empty one and renaming, and keeping the retired Library topics stored beside them
 * untouched. (When a thread was written in: topic-service.test.ts.)
 */

const NOW = Date.UTC(2026, 11, 21, 19, 0);
let root: string;
let now = NOW;
let stores: TopicStore[] = [];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "leader-threads-"));
  now = NOW;
  stores = [];
});

afterEach(async () => {
  // Removing the folder while a background save writes into it fails the removal now and then.
  await Promise.all(stores.map((store) => store.flush()));
  await rm(root, { recursive: true, force: true });
});

async function newStore() {
  const store = new TopicStore(root, () => now);
  stores.push(store);
  await store.load();
  return store;
}

describe("leader threads", () => {
  it("starts numbered threads, settles a read one and makes it active again when the user writes", async () => {
    const store = await newStore();
    const thread = store.startThread({ space: "Acme", name: "Why wasn't the old draft…", leaderId: "lead" });
    expect(thread).toMatchObject({
      name: "Why wasn't the old draft…",
      leaderId: "lead",
      activityAt: NOW,
      address: "t-1",
    });
    expect(thread.key).toBe(`topic:${thread.id.replace(/-/g, "").slice(0, 8)}`);
    expect(store.startThread({ space: "Acme", name: "Second", leaderId: "lead" }).address).toBe("t-2");
    expect(store.thread("t-1")?.id).toBe(thread.id);

    // Reading its last answer settles a thread, once; the user writing there makes it active again.
    expect(store.settleThread(thread.key)?.id).toBe(thread.id);
    expect(store.settleThread(thread.key)).toBeNull();
    store.threadWritten(thread.id, NOW + 5000, true);
    expect(store.threadsOf("lead")[0]).toMatchObject({ id: thread.id, activityAt: NOW + 5000 });
    expect(store.threadsOf("lead")[0]?.settledAt).toBeUndefined();
  });

  it("counts the leader writing in a thread as its activity without making a read thread active", async () => {
    // A thread the leader opened has no message from the user to start it: the leader's message is
    // its first, so it is not "not sent", and later answers move it up the list.
    const store = await newStore();
    const opened = store.startThread({
      space: "Acme",
      name: "Faster eval sweeps",
      leaderId: "lead",
      startedBy: "leader",
    });
    expect(store.threadsOf("lead")[0]).toMatchObject({ startedBy: "leader", empty: true });
    store.threadWritten(opened.id, NOW + 1000);
    expect(store.threadsOf("lead")[0]).toMatchObject({ activityAt: NOW + 1000 });
    expect(store.threadsOf("lead")[0]?.empty).toBeUndefined();
    store.settleThread(opened.key);
    store.threadWritten(opened.id, NOW + 2000);
    expect(store.threadsOf("lead")[0]?.settledAt).toBeDefined();
    // An older message (a replay) never moves it back.
    store.threadWritten(opened.id, NOW + 500);
    expect(store.threadsOf("lead")[0]?.activityAt).toBe(NOW + 2000);
  });

  it("records the quest a thread became, once", async () => {
    // A thread whose whole request was handed off to a quest is that quest's conversation now.
    const store = await newStore();
    const chat = store.startThread({ space: "Acme", name: "Fix the eval stall", leaderId: "lead" });
    expect(store.threadBecomesQuest(chat.key, "q-9")).toBe(true);
    expect(store.threadBecomesQuest(chat.key, "q-10")).toBe(false);
    expect(store.threadsOf("lead")[0]).toMatchObject({ key: chat.key, quest: "q-9" });
    // The quest's window reads the thread's messages, including ones still routed to it.
    expect(store.threadsOfQuest("q-9").map((thread) => thread.id)).toEqual([chat.id]);
    expect(store.threadsOfQuest("q-10")).toEqual([]);
  });

  it("removes only a thread whose first message never arrived, and reports each thread change", async () => {
    // A failed first send leaves a thread with nothing in it; the user can remove it. A thread
    // anyone wrote in is a conversation and stays. Every change is reported so open Threads menus
    // update at once instead of on their minute poll.
    const store = await newStore();
    const changes: string[] = [];
    store.onThreadChange = (leaderId) => changes.push(leaderId);
    const dead = store.startThread({ space: "Acme", name: "Never sent", leaderId: "lead" });
    const live = store.startThread({ space: "Acme", name: "Answered", leaderId: "lead" });
    store.threadWritten(live.id, NOW + 1000, true);
    expect(store.threadsOf("lead").map((thread) => [thread.name, thread.empty])).toEqual([
      ["Answered", undefined],
      ["Never sent", true],
    ]);
    expect(() => store.removeThread(live.key)).toThrow(/no messages/);
    store.removeThread(dead.key);
    expect(store.threadsOf("lead").map((thread) => thread.name)).toEqual(["Answered"]);
    store.settleThread(live.key);
    // Started twice, written in, removed, settled.
    expect(changes).toEqual(["lead", "lead", "lead", "lead", "lead"]);
  });

  it("names a thread, keeping its first words as an alias, and never renames one the user named", async () => {
    const store = await newStore();
    const thread = store.startThread({ space: "Acme", name: "The sidebar is slow to…", leaderId: "lead" });
    expect(store.threadsToName("lead")).toEqual([]);
    store.threadWritten(thread.id, NOW + 1000, true);
    expect(store.threadsToName("lead").map((entry) => entry.id)).toEqual([thread.id]);
    expect(store.rename(thread.id, "Sidebar slow on the phone", "agent", true).name).toBe("Sidebar slow on the phone");
    expect(store.threadsToName("lead")).toEqual([]);
    store.rename(thread.id, "Sidebar speed", "user", false);
    expect(() => store.rename(thread.id, "Something else", "agent", true)).toThrow(/named by the user/);
  });

  it("keeps the retired Library topics in the file untouched when it saves", async () => {
    // Topics are no longer kept, but their records stay on disk as they were.
    const topic = {
      id: "aaaaaaaa-0000-4000-8000-000000000000",
      space: "Acme",
      name: "T7 run",
      nameSource: "agent",
      aliases: [],
      createdAt: NOW - 1000,
      updatedAt: NOW - 1000,
      page: "# T7 run\n\nWhere the run stands.",
      events: [{ at: NOW - 900, kind: "quest_filed", questId: "q-2" }],
    };
    await writeFile(
      join(root, "topics.json"),
      JSON.stringify({
        version: 1,
        topics: { [topic.id]: topic },
        questTopics: { "q-2": topic.id },
        enabledLeaders: { lead: { enabledAt: NOW - 2000 } },
        cursors: {},
        changes: [{ id: "c1", text: "Renamed" }],
      }),
    );
    const store = await newStore();
    store.startThread({ space: "Acme", name: "New thread", leaderId: "lead" });
    await store.flush();
    const saved = JSON.parse(await readFile(join(root, "topics.json"), "utf-8"));
    expect(saved.topics[topic.id]).toEqual(topic);
    expect(saved.questTopics).toEqual({ "q-2": topic.id });
    expect(saved.enabledLeaders).toEqual({ lead: { enabledAt: NOW - 2000 } });
    expect(saved.changes).toEqual([{ id: "c1", text: "Renamed" }]);
    expect(store.resolveHandle("aaaaaaaa")?.name).toBe("T7 run");
  });
});
