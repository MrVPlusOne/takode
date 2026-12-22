import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { BrowserIncomingMessage } from "./session-types.js";
import type { QuestmasterTask } from "./quest-types.js";
import { TopicStore } from "./topic-store.js";
import { historyMessageText } from "./history-text.js";
import { DAY, NOW, enable, setupService, userMessage } from "./test-fixtures/topic-service-fixture.js";

/**
 * The topic service on disposable state: topics starting for leaders, and the leaders' work recorded
 * as events of the topics their quests are filed under. Nothing writes pages from them any more: the
 * Scribes that did were retired for the assistant (assistant-service.test.ts). (The store itself:
 * topic-store.test.ts.)
 */

let root: string;
let now = NOW;
/** Stores made by the current test: the service saves in the background, so they settle first. */
let stores: TopicStore[] = [];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "library-topics-"));
  now = NOW;
  stores = [];
});

afterEach(async () => {
  vi.useRealTimers();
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

describe("topic service", () => {
  it("starts topics for leaders an older install had turned off, and drops its opt-outs", async () => {
    // Topics-off mode is retired. A store saved while some leaders had topics off, and from before
    // some parts existed, upgrades without errors: every leader gets topics.
    await writeFile(
      join(root, "topics.json"),
      JSON.stringify({
        version: 1,
        topics: { t1: { id: "t1", name: "T7 run", space: "Acme", createdAt: NOW - DAY, updatedAt: NOW - DAY } },
        questTopics: { "q-1": "t1" },
        enabledLeaders: {},
        disabledLeaders: { other: NOW - 2 * DAY },
        onByDefaultSince: NOW - 3 * DAY,
        scribes: { other: { instructions: { text: "Keep it short.", at: NOW - 3 * DAY } } },
      }),
    );
    const { service, store } = await setupService(newStore);
    await service.startLeaderTopics();
    expect(store.enabledLeaderIds().sort()).toEqual(["leader", "other"]);
    // Parts missing from the old file work: a topic with no events or aliases lists and takes events.
    expect(store.list("Acme").map((topic) => topic.name)).toEqual(["T7 run"]);
    store.addEvent("t1", { at: NOW, kind: "message", text: "hi" });
    await store.flush();
    const saved = JSON.parse(await readFile(join(root, "topics.json"), "utf-8"));
    expect(saved.disabledLeaders).toBeUndefined();
    expect(saved.onByDefaultSince).toBeUndefined();
    // What the retired Scribes kept stays as saved; the assistant reads its part once.
    expect(saved.scribes.other.instructions.text).toBe("Keep it short.");
  });

  it("gives a new leader topics when its session saves", async () => {
    const { service, store } = await setupService(newStore);
    service.sessionSaved("other");
    await vi.advanceTimersByTimeAsync(0);
    expect(store.isLeaderEnabled("other")).toBe(true);
  });

  it("records notes the user or leader adds to a quest, not ticked checks or write-ups", async () => {
    // A note that repeats a message of the user's the topic already has is skipped, and ticked review
    // checks stay with the quest.
    const { service, store, leader } = await setupService(newStore);
    enable(service, store, "leader");
    const topic = store.assign({ questId: "q-1", space: "Acme", name: "T7 run", by: "agent", byAgent: true });
    const quest = (checked: boolean, feedback: object[]) =>
      ({
        questId: "q-1",
        title: "Launch T7",
        status: "in_progress",
        leaderSessionId: "leader",
        verificationItems: [{ text: "Try it on the phone", checked }],
        feedback,
      }) as unknown as QuestmasterTask;
    const userNote = { author: "human", text: "Jiayi: the dashboard works now", ts: NOW, authorSessionId: "leader" };
    // The first look only records where the quest stands.
    service.questChanged(quest(false, [userNote]));
    expect(store.detail(topic.topic.id).events.filter((event) => event.kind === "note")).toHaveLength(0);
    leader.messageHistory.push(userMessage("Drop the old CSV export, nobody uses it anymore", "q-1", Date.now()));
    service.sessionSaved("leader");
    service.questChanged(
      quest(true, [
        userNote,
        { author: "agent", text: "Work done", ts: NOW, authorSessionId: "worker", kind: "phase_summary" },
        { author: "agent", text: "Worker comment", ts: NOW, authorSessionId: "worker" },
        { author: "agent", text: "The user says the old export no longer matters", ts: NOW, authorSessionId: "leader" },
        {
          author: "human",
          text: "Jiayi (Oct 30), verbatim: Drop the old CSV export, nobody uses it anymore",
          ts: NOW,
          authorSessionId: "leader",
        },
      ]),
    );
    const events = store.detail(topic.topic.id).events;
    expect(events.some((event) => event.kind === "check")).toBe(false);
    expect(events.filter((event) => event.kind === "note").map((event) => event.text)).toEqual([
      "The user says the old export no longer matters",
    ]);
  });

  it("records every completion of a reopened quest, with its wrap-up", async () => {
    const { service, store } = await setupService(newStore);
    enable(service, store, "leader");
    store.assign({ questId: "q-1", space: "Acme", name: "T7 run", by: "agent", byAgent: true, leaderId: "leader" });
    const finish = (completedAt: number, wrapUp: string) =>
      service.questChanged({
        questId: "q-1",
        title: "Launch T7",
        status: "done",
        leaderSessionId: "leader",
        completedAt,
        debriefTldr: wrapUp,
      } as unknown as QuestmasterTask);
    finish(Date.now(), "Submitted to the landing queue.");
    finish(Date.now() - 1, "Submitted to the landing queue.");
    vi.advanceTimersByTime(5 * 60_000);
    finish(Date.now(), "Landed; live after the restart.");
    const done = store.detail(store.findByName("Acme", "T7 run")!.id).events.filter((e) => e.kind === "quest_done");
    expect(done.map((event) => event.text)).toEqual([
      "Launch T7 · Submitted to the landing queue.",
      "Launch T7 · Landed; live after the restart.",
    ]);
  });

  it("saves the user's requests for one page", async () => {
    const { service, store } = await setupService(newStore);
    enable(service, store, "leader");
    const { topic } = store.assign({ questId: "q-1", space: "Acme", name: "Briefing", by: "agent", byAgent: true });
    service.setPageRequests(topic.id, "leader", "  Keep links to the two newest reports at the top. ");
    expect(store.detail(topic.id).instructions).toBe("Keep links to the two newest reports at the top.");
  });

  it("keeps where a topic stands per leader: a few short lines a Scribe rewrites, folding in its old Now", async () => {
    // The Now lists went stale and asked the user to tick items off. Where it stands is rewritten
    // whole on every update: at most three lines, each one short line.
    const store = await newStore();
    const { topic } = store.assign({ questId: "q-1", space: "Acme", name: "T7 run", by: "agent", byAgent: true });
    const raw = store as unknown as { s(): { topics: Record<string, { now?: object[] }> } };
    raw.s().topics[topic.id]!.now = [
      { group: "next", text: "compare with the twin", leaderId: "leader" },
      { group: "try", text: "the panel on the phone", leaderId: "other" },
      { group: "next", text: "done long ago", leaderId: "leader", doneAt: NOW },
    ];
    expect(store.legacyNow(topic.id, "leader")).toEqual(["compare with the twin"]);

    expect(() => store.setStands(topic.id, "leader", ["a", "b", "c", "d"])).toThrow(/at most 3 lines/);
    expect(() => store.setStands(topic.id, "leader", ["x".repeat(111)])).toThrow(/one short line/);
    // Links count as their text, and list bullets are dropped.
    const linked = `Waits on the twin's evals ([q-1](quest:q-1)) ${"·".repeat(60)}`;
    expect(store.setStands(topic.id, "leader", [`- ${linked}`, "  "])).toEqual([linked]);
    // Writing it takes in that leader's old Now entries; the other leader's stay for its Scribe.
    expect(store.legacyNow(topic.id, "leader")).toEqual([]);
    expect(store.legacyNow(topic.id, "other")).toEqual(["the panel on the phone"]);

    now = NOW + 1000;
    store.setStands(topic.id, "other", ["Twin evals running"]);
    expect(store.stands(topic.id, "other").map((stand) => stand.leaderId)).toEqual(["other", "leader"]);
    expect(store.stands(topic.id, "leader")[0]).toEqual({ leaderId: "leader", lines: [linked], at: NOW });
    // A rewrite replaces it whole; no lines clear it.
    store.setStands(topic.id, "leader", []);
    expect(store.stands(topic.id).map((stand) => stand.leaderId)).toEqual(["other"]);
  });

  it("reads a comment-only message's words from its comments, for events", async () => {
    // A user can answer only with comments on passages; the message's own content is then empty.
    const message = {
      ...userMessage("", "q-2713", NOW),
      annotations: [{ id: "a1", selectedText: "ready to launch", comment: "Okay, let's launch it once merged." }],
    } as unknown as BrowserIncomingMessage;
    expect(historyMessageText(message)).toContain("[comment 1] Okay, let's launch it once merged.");

    const { service, store, leader } = await setupService(newStore);
    enable(service, store, "leader");
    store.assign({ questId: "q-2713", space: "Acme", name: "T7 run", by: "agent", byAgent: false, leaderId: "leader" });
    leader.messageHistory.push(message);
    service.sessionSaved("leader");
    const topic = store.findByName("Acme", "T7 run")!;
    expect(store.pendingEvents(topic.id, "leader").at(-1)?.text).toContain("Okay, let's launch it once merged.");
  });

  it("counts the leader's message in a thread it opened as the thread's activity", async () => {
    // The leader writes first in a thread it opened, so the thread must not read "not sent".
    const { service, store, leader } = await setupService(newStore);
    enable(service, store, "leader");
    const opened = store.startThread({
      space: "Acme",
      name: "Faster eval sweeps",
      leaderId: "leader",
      startedBy: "leader",
    });
    leader.messageHistory.push({
      type: "assistant",
      message: { id: "a1", role: "assistant", content: [{ type: "text", text: "Proposal" }] },
      parent_tool_use_id: null,
      threadKey: opened.key,
      timestamp: NOW + 3000,
    } as unknown as BrowserIncomingMessage);
    service.sessionSaved("leader");
    expect(store.threadsOf("leader")[0]).toMatchObject({ key: opened.key, activityAt: NOW + 3000 });
    expect(store.threadsOf("leader")[0]?.empty).toBeUndefined();
  });

  it("files a quest's earlier messages under its topic when it is filed", async () => {
    // Messages in a quest's thread before it had a topic were nobody's events, so a decision made
    // while filing waited for the next message never reached the page.
    const { service, store, leader } = await setupService(newStore);
    enable(service, store, "leader");
    leader.messageHistory.push(userMessage("Use the smaller model", "q-5", Date.now()));
    service.sessionSaved("leader");
    store.assign({ questId: "q-5", space: "Acme", name: "T7 run", by: "agent", byAgent: true, leaderId: "leader" });
    service.questFiled({ questId: "q-5", createdAt: NOW - DAY }, "leader");
    service.questFiled({ questId: "q-5", createdAt: NOW - DAY }, "leader");
    const topic = store.findByName("Acme", "T7 run")!;
    const messages = store.detail(topic.id).events.filter((event) => event.kind === "message");
    expect(messages).toEqual([expect.objectContaining({ questId: "q-5", text: "Use the smaller model" })]);
  });
});
