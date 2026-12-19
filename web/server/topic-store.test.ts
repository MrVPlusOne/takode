import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { CHANGE_SHOWN_MS, TopicStore, pageSummary } from "./topic-store.js";
import { pageImages } from "./topic-service.js";
import { TOPIC_TENTATIVE_MS, type TopicRenameSuggestion } from "../shared/library-topics.js";

/**
 * Library topics on disposable state: filing quests under topics in the user's words, tentative
 * topics, renames that never touch a name the user chose, merges and moves with Undo. (What the
 * leader's Scribe is told and when: topic-service.test.ts.)
 */

const NOW = Date.UTC(2026, 9, 23, 19, 0);
const DAY = 24 * 60 * 60 * 1000;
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

describe("topic store", () => {
  it("files quests under topics by name, keeps new topics tentative until a second quest joins", async () => {
    const store = await newStore();
    const first = store.assign({ questId: "q-1", space: "Acme", name: "T7 run", by: "agent", byAgent: false });
    expect(first).toMatchObject({ created: true, topic: { name: "T7 run", tentative: true } });
    // Same subject, different spacing and case: the same topic.
    const second = store.assign({ questId: "q-2", space: "Acme", name: "t7  Run", by: "agent", byAgent: false });
    expect(second).toMatchObject({ created: false, topic: { tentative: false, questIds: ["q-1", "q-2"] } });
    // Other spaces never share topics.
    expect(store.assign({ questId: "q-3", space: "Takode", name: "T7 run", by: "agent", byAgent: false }).created).toBe(
      true,
    );

    const lonely = store.assign({ questId: "q-4", space: "Acme", name: "One-off", by: "agent", byAgent: false });
    now += TOPIC_TENTATIVE_MS + 1;
    expect(store.foldCandidates("Acme").map((topic) => topic.id)).toEqual([lonely.topic.id]);
  });

  it("never lets a Scribe rename a topic the user named: it suggests, and the user accepts or dismisses", async () => {
    const store = await newStore();
    const { topic } = store.assign({
      questId: "q-1",
      space: "Acme",
      name: "Find 7B duties",
      by: "agent",
      byAgent: false,
    });
    store.rename(topic.id, "T7 run", "user", false);
    expect(() => store.rename(topic.id, "Coding T7", "agent", true)).toThrow(/named by the user/);
    // Renames keep the old name findable.
    expect(store.findByName("Acme", "Find 7B duties")?.name).toBe("T7 run");

    const first = store.suggestRename(
      topic.id,
      "Coding T7",
      "leader",
      "Two runs now share this topic",
    ) as TopicRenameSuggestion;
    expect(store.suggestions("Acme")).toEqual([expect.objectContaining({ topicName: "T7 run", name: "Coding T7" })]);
    store.answerSuggestion(first.id, false);
    expect(store.suggestions("Acme")).toEqual([]);
    // A dismissed name is not suggested again (the Scribe is told why, with no error); another one can
    // be, and accepting renames as the user.
    expect(store.suggestRename(topic.id, "coding  t7", "leader")).toMatchObject({
      skipped: expect.stringContaining("dismissed"),
    });
    const second = store.suggestRename(topic.id, "T7 coding run", "leader") as TopicRenameSuggestion;
    expect(store.answerSuggestion(second.id, true)).toMatchObject({ name: "T7 coding run", nameSource: "user" });
  });

  it("merges, moves and undoes each change", async () => {
    const store = await newStore();
    const t7 = store.assign({ questId: "q-1", space: "Acme", name: "T7 run", by: "agent", byAgent: false }).topic;
    const twin = store.assign({ questId: "q-2", space: "Acme", name: "256K twin", by: "agent", byAgent: false }).topic;
    store.merge(twin.id, t7.id, true, "Folded");
    expect(store.topicOfQuest("q-2")?.id).toBe(t7.id);
    expect(store.list("Acme").map((topic) => topic.name)).toEqual(["T7 run"]);
    const [fold] = store.changes("Acme");
    expect(fold).toMatchObject({ text: 'Folded "256K twin" into "T7 run"', byAgent: true, undone: false });

    store.writePage(t7.id, "## Where it stands\nIncludes the twin.", now);
    now += 1000;
    store.undo(fold.id);
    expect(store.topicOfQuest("q-2")?.name).toBe("256K twin");
    // Takode knows the user undid it (a Scribe that tries again is told so), and it is no longer offered for folding.
    expect(store.userUndidMerge(twin.id)).toBe(true);
    now += TOPIC_TENTATIVE_MS + 1;
    expect(store.foldCandidates("Acme").map((topic) => topic.name)).not.toContain("256K twin");
    now -= TOPIC_TENTATIVE_MS + 1;
    // The page that described the fold is asked to drop it.
    expect(store.pendingEvents(t7.id).map((event) => event.text)).toEqual([
      'The user undid: Folded "256K twin" into "T7 run"',
    ]);
    expect(
      store
        .list("Acme")
        .map((topic) => topic.name)
        .sort(),
    ).toEqual(["256K twin", "T7 run"]);

    store.move("q-1", { name: "Seeded QA" }, "Acme", false);
    const [move] = store.changes("Acme");
    expect(move.text).toBe('Moved q-1 from "T7 run" to "Seeded QA"');
    store.undo(move.id);
    expect(store.topicOfQuest("q-1")?.name).toBe("T7 run");
    // The topic the move created is gone again.
    expect(store.findByName("Acme", "Seeded QA")).toBeUndefined();
  });

  it("moves several quests as one change with one Undo, as when a topic is split or an edge redrawn", async () => {
    // Redrawing the edge between two topics moves a handful of quests at once; the user sees one
    // line for them and undoes them together, and a quest moved again since stays where it is now.
    const store = await newStore();
    const library = store.assign({ questId: "q-1", space: "Takode", name: "Library", by: "agent", byAgent: false });
    for (const questId of ["q-2", "q-3"]) {
      store.assign({ questId, space: "Takode", name: "Library", by: "agent", byAgent: false });
    }
    const feed = store.assign({ questId: "q-4", space: "Takode", name: "Chat feed", by: "agent", byAgent: false });
    store.writePage(library.topic.id, "Artifacts and topic pages.", now);
    now += 1000;

    const moved = store.moveMany(["q-1", "q-2", "q-4"], { name: "Leader navigation" }, "Takode", true);
    expect(moved).toMatchObject({ name: "Leader navigation", questIds: ["q-1", "q-2", "q-4"] });
    const changes = store.changes("Takode");
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({
      text: 'Moved q-1, q-2 and q-4 to "Leader navigation" from "Library" (2) and "Chat feed" (1)',
      byAgent: true,
    });

    store.move("q-4", { name: "Chat feed" }, "Takode", false);
    store.undo(changes[0]!.id);
    expect(store.topicOfQuest("q-1")?.id).toBe(library.topic.id);
    expect(store.topicOfQuest("q-2")?.id).toBe(library.topic.id);
    expect(store.topicOfQuest("q-4")?.id).toBe(feed.topic.id);
    // The topic the change started is gone again, and the page that lost quests is told once.
    expect(store.findByName("Takode", "Leader navigation")).toBeUndefined();
    expect(store.pendingEvents(library.topic.id).filter((event) => event.kind === "undone")).toHaveLength(1);
  });

  it("lets a Scribe mark events of no leader read along with its own", async () => {
    // Events of no leader count as covered by any write; marking a topic read (nothing on the page
    // to change) must cover them too, or the Scribe is reminded about them forever.
    const store = await newStore();
    const { topic } = store.assign({ questId: "q-1", space: "Acme", name: "T7 run", by: "agent", byAgent: false });
    store.writePage(topic.id, "The T7 run.", now, { leaderId: "leader" });
    now += 1000;
    store.assign({ questId: "q-2", space: "Acme", name: "T7 run", by: "agent", byAgent: false });
    store.assign({ questId: "q-3", space: "Acme", name: "T7 run", by: "agent", byAgent: false, leaderId: "leader" });
    expect(store.pendingEvents(topic.id, "leader")).toHaveLength(2);
    store.markCovered(topic.id, now, "leader");
    expect(store.pendingEvents(topic.id, "leader")).toEqual([]);
  });

  it("keeps events a merged topic's page took in from waiting on the topic they move to", async () => {
    // Another leader's quest filed in "Server", whose page that leader's Scribe wrote, then merged
    // into "Ops": only that leader's Scribe could clear it there, and it never hears of it again.
    const store = await newStore();
    const ops = store.assign({ questId: "q-1", space: "Acme", name: "Ops", by: "agent", byAgent: false }).topic;
    const server = store.assign({
      ...{ questId: "q-2", space: "Acme", name: "Server", by: "agent" as const, byAgent: false, leaderId: "other" },
    }).topic;
    store.writePage(server.id, "## Where it stands\nRestarts.", now, { leaderId: "other" });
    now += 1000;
    store.assign({ questId: "q-3", space: "Acme", name: "Server", by: "agent", byAgent: false, leaderId: "other" });
    store.merge(server.id, ops.id, true);
    // The filing the page had taken in no longer waits; the newer one still does, for its Scribe.
    expect(
      store
        .pendingEvents(ops.id)
        .filter((event) => event.kind === "quest_filed")
        .map((event) => event.questId),
    ).toEqual(["q-1", "q-3"]);
    expect(store.list("Acme")[0]?.pendingEvents).toBe(3);
  });

  it("repairs events earlier merges left waiting, when it loads", async () => {
    // Merges before the fix moved taken-in events without marking them: loading marks them.
    const store = await newStore();
    const ops = store.assign({ questId: "q-1", space: "Acme", name: "Ops", by: "agent", byAgent: false }).topic;
    const server = store.assign({
      ...{ questId: "q-2", space: "Acme", name: "Server", by: "agent" as const, byAgent: false, leaderId: "other" },
    }).topic;
    store.writePage(server.id, "## Where it stands\nRestarts.", now, { leaderId: "other" });
    store.writePage(ops.id, "## Where it stands\nOps.", now, { leaderId: "leader" });
    store.merge(server.id, ops.id, true);
    await store.flush();
    const file = join(root, "topics.json");
    const saved = JSON.parse(await readFile(file, "utf-8"));
    for (const event of saved.topics[ops.id].events) delete event.covered;
    await writeFile(file, JSON.stringify(saved));
    const reloaded = new TopicStore(root, () => now);
    stores.push(reloaded);
    await reloaded.load();
    expect(reloaded.pendingEvents(ops.id).filter((event) => event.questId === "q-2")).toEqual([]);
  });

  it("offers changes to undo for a day, until undone or dismissed", async () => {
    // The panel lists recent changes with Undo; they must not stay there for good: undone,
    // dismissed and day-old changes leave the list (dismissing keeps the change itself).
    const store = await newStore();
    const t7 = store.assign({ questId: "q-1", space: "Acme", name: "T7 run", by: "agent", byAgent: false }).topic;
    const twin = store.assign({ questId: "q-2", space: "Acme", name: "256K twin", by: "agent", byAgent: false }).topic;
    const qa = store.assign({ questId: "q-3", space: "Acme", name: "Seeded QA", by: "agent", byAgent: false }).topic;
    store.merge(twin.id, t7.id, true, "Folded");
    now += 1000;
    store.merge(qa.id, t7.id, true, "Folded");
    const [newer, older] = store.changes("Acme");
    expect(newer.text).toBe('Folded "Seeded QA" into "T7 run"');

    store.dismissChanges([newer.id]);
    expect(store.changes("Acme").map((change) => change.id)).toEqual([older.id]);
    expect(store.topicOfQuest("q-3")?.name).toBe("T7 run");
    store.undo(older.id);
    expect(store.changes("Acme")).toEqual([]);

    store.move("q-1", { name: "Evals" }, "Acme", false);
    expect(store.changes("Acme")).toHaveLength(1);
    now += CHANGE_SHOWN_MS + 1;
    expect(store.changes("Acme")).toEqual([]);
  });

  it("orders topics by their newest real activity and sums up each one's news", async () => {
    // Main's topic list shows what moved: a page rewrite (every Scribe rewrites after a restart) is
    // not activity, while a finished quest or the user's message is. Each topic also carries its
    // newest History line and what in its Now waits on the user.
    const store = await newStore();
    now = NOW;
    const t7 = store.assign({ questId: "q-1", space: "Acme", name: "T7 run", by: "agent", byAgent: false }).topic;
    now = NOW + 1000;
    const qa = store.assign({ questId: "q-2", space: "Acme", name: "Seeded QA", by: "agent", byAgent: false }).topic;
    now = NOW + 2000;
    store.addEvent(t7.id, { at: now, kind: "quest_done", questId: "q-1", text: "Launch T7" });
    now = NOW + 3000;
    store.writePage(
      qa.id,
      "QA data.\n\n## History\n- **Oct 24** · Mix tuned ([q-2](quest:q-2)).\n- **Oct 23** · Older.",
      now,
    );

    const [first, second] = store.list("Acme");
    expect(first).toMatchObject({
      name: "T7 run",
      activityAt: NOW + 2000,
      latestActivity: { text: "q-1 finished", questId: "q-1" },
    });
    expect(second).toMatchObject({
      name: "Seeded QA",
      activityAt: NOW + 1000,
      latestUpdate: "Oct 24 · Mix tuned (q-2).",
    });
  });

  // Threads (New thread) are lightweight conversations, not topics: never listed or matched as
  // topics. One joins a topic when the leader files it there, or follows the first quest started
  // from it into that quest's topic; it never makes a topic by itself. Reading its last answer
  // settles it; writing in it makes it active again.
  it("keeps threads apart from topics, files them under existing topics and lets quests pull them along", async () => {
    const store = await newStore();
    const thread = store.startThread({ space: "Acme", name: "Why wasn't the old draft…", leaderId: "lead" });
    expect(thread).toMatchObject({ name: "Why wasn't the old draft…", leaderId: "lead", activityAt: NOW });
    expect(thread.key).toBe(`topic:${thread.id.replace(/-/g, "").slice(0, 8)}`);
    expect(store.list("Acme")).toEqual([]);
    // A quest filed under the thread's name makes a topic of its own, never the thread.
    const named = store.assign({
      questId: "q-1",
      space: "Acme",
      name: "Why wasn't the old draft…",
      by: "agent",
      byAgent: false,
    });
    expect(named.created).toBe(true);
    expect(() => store.fileThread(thread.id, "No such topic", false)).toThrow(/new topics grow from quests/);

    const t7 = store.assign({ questId: "q-2", space: "Acme", name: "T7 run", by: "agent", byAgent: false }).topic;
    expect(store.fileThread(thread.key, "T7 run", false).topic).toEqual({ id: t7.id, name: "T7 run" });
    expect(store.list("Acme").find((topic) => topic.id === t7.id)?.threads).toEqual([
      { handle: thread.id.replace(/-/g, "").slice(0, 8), name: "Why wasn't the old draft…" },
    ]);

    const second = store.startThread({ space: "Acme", name: "Seeded QA mix", leaderId: "lead" });
    expect(store.threadFollowsQuest(second.key, named.topic.id)?.topic?.id).toBe(named.topic.id);
    // Once filed, a later quest's topic doesn't move it.
    expect(store.threadFollowsQuest(second.key, t7.id)).toBeNull();

    // Reading its last answer settles a thread; one under no topic is then the Scribe's to file.
    const third = store.startThread({ space: "Acme", name: "Quick question", leaderId: "lead" });
    expect(store.settleThread(third.key)?.id).toBe(third.id);
    expect(store.settleThread(third.key)).toBeNull();
    expect(store.settledUnfiledThreads("lead").map((thread) => thread.id)).toEqual([third.id]);
    store.markThreadsSortAsked([third.id]);
    expect(store.settledUnfiledThreads("lead")).toEqual([]);
    expect(store.settleThread(second.key)).toBeNull();
    // Writing in it again makes it active again, and brings it to the top of the list.
    store.addEvent(third.id, { at: NOW + 5000, kind: "message", text: "one more thing" });
    expect(store.threadsOf("lead")[0]).toMatchObject({ id: third.id, activityAt: NOW + 5000 });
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

  it("records the quest a side chat became, once, and leaves it out of filing and topic conversations", async () => {
    // A chat whose whole request was handed off to a quest is that quest's conversation now: the
    // browser shows it as the quest, the Scribe doesn't file it, and a topic doesn't list it.
    const store = await newStore();
    const changes: string[] = [];
    store.onThreadChange = (leaderId) => changes.push(leaderId);
    const t7 = store.assign({ questId: "q-2", space: "Acme", name: "T7 run", by: "agent", byAgent: false }).topic;
    const chat = store.startThread({ space: "Acme", name: "Fix the eval stall", leaderId: "lead" });
    store.fileThread(chat.key, "T7 run", false);
    expect(store.threadBecomesQuest(chat.key, "q-9")).toBe(true);
    expect(store.threadBecomesQuest(chat.key, "q-10")).toBe(false);
    expect(store.threadsOf("lead")[0]).toMatchObject({ key: chat.key, quest: "q-9" });
    // The quest's window reads the chat's messages, including ones still routed to the chat.
    expect(store.threadsOfQuest("q-9").map((thread) => thread.id)).toEqual([chat.id]);
    expect(store.threadsOfQuest("q-10")).toEqual([]);
    expect(store.threadsUnder(t7.id)).toEqual([]);
    store.settleThread(chat.key);
    expect(store.settledUnfiledThreads("lead")).toEqual([]);
    expect(changes).toContain("lead");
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
    store.addEvent(live.id, { at: NOW + 1000, kind: "message", text: "first message" });
    expect(store.threadsOf("lead").map((thread) => [thread.name, thread.empty])).toEqual([
      ["Answered", undefined],
      ["Never sent", true],
    ]);
    expect(() => store.removeThread(live.key)).toThrow(/no messages/);
    store.removeThread(dead.key);
    expect(store.threadsOf("lead").map((thread) => thread.name)).toEqual(["Answered"]);
    store.assign({ questId: "q-2", space: "Acme", name: "T7 run", by: "agent", byAgent: false });
    store.fileThread(live.key, "T7 run", false);
    store.settleThread(live.key);
    // Started twice, written in, removed, filed, settled.
    expect(changes).toEqual(["lead", "lead", "lead", "lead", "lead", "lead"]);
  });

  it("counts events after the page and summarizes the page by its opening sentence", async () => {
    const store = await newStore();
    const { topic } = store.assign({ questId: "q-1", space: "Acme", name: "T7 run", by: "agent", byAgent: false });
    expect(store.summary(store.resolve(topic.id)!).pendingEvents).toBe(1);
    store.writePage(topic.id, "## Where it stands\nStep ~165; the [twin](session:1:2) tracks T7.\n\n## Made\n- x", now);
    expect(store.list("Acme")[0]).toMatchObject({ pendingEvents: 0, summary: "Step ~165; the twin tracks T7." });
    expect(pageSummary("No headings here.\n\nSecond paragraph")).toBe("No headings here.");
    // A page opens with its one-sentence summary, which the topic list shows.
    expect(pageSummary("Library of topics and artifacts.\n## Now\n- Nothing open.")).toBe(
      "Library of topics and artifacts.",
    );

    await store.flush();
    const reloaded = await newStore();
    expect(reloaded.list("Acme")[0]).toMatchObject({ name: "T7 run", pendingEvents: 0 });
  });
});

describe("page images", () => {
  it("finds the local images a page shows, written as paths or as the server's image URLs", () => {
    // Scribes write plots as the server's image URL for a file; both forms name the file.
    const url = "/api/fs/file-link/image?path=%2Fruns%2Ft7%2Fevals.png&isRelative=0&variant=full";
    const page = `![a](${url})\n![b](~/plots/b.png)\n![c](https://example.com/c.png)\n![d](notes.md)`;
    expect(pageImages(page)).toEqual([
      { src: url, path: "/runs/t7/evals.png" },
      { src: "~/plots/b.png", path: "~/plots/b.png" },
    ]);
  });
});
