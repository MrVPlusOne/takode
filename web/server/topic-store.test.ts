import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { BrowserIncomingMessage } from "./session-types.js";
import type { QuestmasterTask } from "./quest-types.js";
import { questSources } from "./quest-source-index.js";
import { CHANGE_SHOWN_MS, TopicStore, pageSummary } from "./topic-store.js";
import { PAGE_FORMAT, TopicService, pageImages, type TopicLeaderInfo, type TopicSessionLike } from "./topic-service.js";
import { historyMessageText } from "./history-text.js";
import { TOPIC_TENTATIVE_MS, type TopicRenameSuggestion } from "../shared/library-topics.js";

/**
 * Library topics on disposable state: filing quests under topics in the user's words, tentative
 * topics, renames that never touch a name the user chose, merges and moves with Undo, and the
 * leader's Scribe being told what changed as soon as it is idle, and not while paused.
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

function userMessage(text: string, threadKey: string, at: number): BrowserIncomingMessage {
  return {
    type: "user_message",
    content: text,
    timestamp: at,
    threadRefs: [{ threadKey, questId: threadKey, source: "explicit", attachedAt: at }],
  } as unknown as BrowserIncomingMessage;
}

/** A turn as history holds it: the user's timed message, then the untimed result with the turn's usage. */
type Quest = { questId: string; title: string; createdAt: number; leaderSessionId: string; status: string };

const LEADERS = {
  leader: {
    sessionId: "leader",
    sessionNum: 7,
    name: "Daily Leader",
    space: "Acme",
    isOrchestrator: true,
    archived: false,
  },
  other: {
    sessionId: "other",
    sessionNum: 9,
    name: "Data Leader",
    space: "Acme",
    isOrchestrator: true,
    archived: false,
  },
};

async function setupService(options: { assistantOrder?: boolean } = {}) {
  vi.useFakeTimers({ now: NOW, toFake: ["setTimeout", "clearTimeout", "Date"] });
  const store = await newStore();
  const leader: TopicSessionLike = { id: "leader", messageHistory: [], state: { treeGroupId: "acme-group" } };
  const sessions = new Map<string, TopicSessionLike>([
    ["leader", leader],
    ["other", { id: "other", messageHistory: [], state: {} }],
  ]);
  // 25 older quests make the leader worth a hint; recent ones are what a Scribe sorts.
  const quests: Quest[] = Array.from({ length: 25 }, (_, index) => ({
    questId: `q-${index}`,
    title: `Old quest ${index}`,
    createdAt: NOW - 40 * DAY,
    leaderSessionId: "leader",
    status: "done",
  }));
  const injected: Array<{ sessionId: string; text: string }> = [];
  const notices: Array<{ leaderId: string; text: string }> = [];
  const created: string[] = [];
  const busy = new Set<string>();
  const retired: string[] = [];
  // Scribes whose process is not running, and the ones restarted (same session).
  const stopped = new Set<string>();
  const relaunched: string[] = [];
  const messages = new Map<string, string>();
  // The remote host each session and leader runs on; absent means the coordinator's machine.
  const hosts = new Map<string, string>();
  const leaderHosts = new Map<string, string>();
  const unstartable = new Set<string>();
  const archivedLeaders = new Set<string>();
  const leaderInfo = (id: string) => {
    const leader = LEADERS[id as keyof typeof LEADERS];
    const hostId = leaderHosts.get(id);
    if (!leader) return leader;
    return { ...leader, ...(hostId ? { hostId } : {}), ...(archivedLeaders.has(id) ? { archived: true } : {}) };
  };
  // Files on the leader's machine, by path: their modification times.
  const files = new Map<string, number>();
  const service = new TopicService(store, {
    getSession: (id) => sessions.get(id),
    getLeaderInfo: leaderInfo,
    listLeaders: () => Object.keys(LEADERS).map((id) => leaderInfo(id)!),
    sessionNum: (id) => (id.startsWith("scribe") ? 100 + Number(id.split("-")[2]) : 7),
    leaderOf: (id) => (id in LEADERS ? id : undefined),
    listQuests: async () => quests as unknown as QuestmasterTask[],
    inject: (sessionId, text) => {
      injected.push({ sessionId, text });
      return true;
    },
    createScribe: async (info) => {
      if (info.hostId && unstartable.has(info.hostId)) throw new Error(`Host ${info.hostId} is offline`);
      const id = `scribe-${info.sessionId}-${created.length + 1}`;
      created.push(id);
      sessions.set(id, { id, messageHistory: [], state: {} });
      if (info.hostId) hosts.set(id, info.hostId);
      return id;
    },
    isScribeAlive: (id) => sessions.has(id),
    hostOf: (id) => hosts.get(id),
    isScribeBusy: (id) => busy.has(id),
    isScribeRunning: (id) => sessions.has(id) && !stopped.has(id),
    relaunchScribe: async (id) => {
      relaunched.push(id);
    },
    retireScribe: async (id) => {
      retired.push(id);
      sessions.delete(id);
    },
    notifyLeader: (leaderId, text) => notices.push({ leaderId, text }),
    messageText: (sessionNum, index) => messages.get(`${sessionNum}:${index}`) ?? null,
    broadcastChanged: () => {},
    fileModifiedAt: async (_leaderId, path) => files.get(path) ?? null,
    listImages: async (_leaderId, folder) =>
      [...files].flatMap(([path, mtimeMs]) =>
        path.slice(0, path.lastIndexOf("/")) === folder ? [{ path, mtimeMs }] : [],
      ),
    assistantOrder: () => options.assistantOrder === true,
    now: () => Date.now(),
  });
  return {
    ...{ store, service, leader, sessions, quests, injected, notices, created, busy, retired, messages },
    ...{ leaderHosts, unstartable, archivedLeaders, files, stopped, relaunched },
  };
}

/** Turns topics on for a leader and ends its initialization turn, so later tests start from quiet. */
async function enable(service: TopicService, store: TopicStore, leaderId: string) {
  // As topics starting for a leader do: its later messages are events, then its Scribe initializes.
  store.enableLeader(leaderId);
  const deps = (service as unknown as { deps: { getSession: (id: string) => TopicSessionLike | undefined } }).deps;
  store.setCursor(leaderId, deps.getSession(leaderId)?.messageHistory.length ?? 0);
  await service.deliver(leaderId);
  const scribe = store.scribeSession(leaderId)!;
  await service.scribeTurnEnded(scribe);
  return scribe;
}

/** A page with everything of the leader up to now, as a Scribe's write after reading `changes`. */
function writePage(store: TopicStore, name: string, leaderId = "leader") {
  store.writePage(store.findByName("Acme", name)!.id, "## Where it stands\nUp to date.", Date.now(), { leaderId });
}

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

describe("topic service", () => {
  it("starts topics for a leader with recent quests at once, with a Scribe that initializes", async () => {
    const { service, injected, store, created, quests } = await setupService();
    expect((await service.leaderStates())[0]).toMatchObject({ enabled: false, questCount: 25 });
    store.setScribeInstructions("leader", "One topic per training run.");
    quests.push({ questId: "q-new", title: "Recent", createdAt: NOW - DAY, leaderSessionId: "leader", status: "done" });

    await service.startLeaderTopics();
    expect(store.isLeaderEnabled("leader")).toBe(true);
    expect(created).toEqual(["scribe-leader-1"]);
    expect(injected.map((message) => message.sessionId)).toEqual(["scribe-leader-1"]);
    expect(injected[0].text).toContain("Start initialization for your leader #7");
    expect(injected[0].text).toContain("sort its recent work into topics");
    expect(injected[0].text).toContain('instructions: "One topic per training run."');
    // A leader with nothing recent gets topics too; its Scribe waits for its first quest.
    expect(store.isLeaderEnabled("other")).toBe(true);
  });

  it("starts topics for leaders an older install had turned off, and drops its opt-outs", async () => {
    // Jiayi: topics-off mode is retired. A store saved while some leaders (or every leader, from
    // Settings) had topics off, and from before some parts existed, upgrades without errors:
    // every leader gets topics, with its Scribe's saved instructions kept.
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
    const { service, store, quests } = await setupService();
    quests.push({ questId: "q-9", title: "Recent", createdAt: NOW - DAY, leaderSessionId: "other", status: "done" });
    await service.startLeaderTopics();
    expect(store.enabledLeaderIds().sort()).toEqual(["leader", "other"]);
    expect(store.scribeInstructions("other")?.text).toBe("Keep it short.");
    // Parts missing from the old file work: a topic with no events or aliases lists and takes events.
    expect(store.list("Acme").map((topic) => topic.name)).toEqual(["T7 run"]);
    store.addEvent("t1", { at: NOW, kind: "message", text: "hi" });
    await store.flush();
    const saved = JSON.parse(await readFile(join(root, "topics.json"), "utf-8"));
    expect(saved.disabledLeaders).toBeUndefined();
    expect(saved.onByDefaultSince).toBeUndefined();
  });

  it("gives a new leader topics when its session saves, and starts its Scribe with its first quest", async () => {
    const { service, store, created, quests } = await setupService();
    service.sessionSaved("other");
    await vi.advanceTimersByTimeAsync(0);
    expect(store.isLeaderEnabled("other")).toBe(true);
    // Nothing to sort yet, so no Scribe runs until there is.
    expect(created).toEqual([]);
    const quest = {
      questId: "q-first",
      title: "First",
      createdAt: NOW,
      leaderSessionId: "other",
      status: "in_progress",
    };
    quests.push(quest);
    service.questChanged(quest as unknown as QuestmasterTask);
    await vi.advanceTimersByTimeAsync(0);
    expect(created).toEqual(["scribe-other-1"]);
  });

  it("asks the Scribe to check each topic its leader starts, once", async () => {
    // A leader filing a quest under a new name starts a topic; its Scribe checks it is distinct and
    // merges it into the topic it plainly belongs to if not. Topics the Scribe starts aren't checked.
    const { service, injected, store } = await setupService();
    const scribe = await enable(service, store, "leader");
    const { topic } = store.assign({
      ...{
        questId: "q-2713",
        space: "Acme",
        name: "Eval stalls",
        by: "agent" as const,
        byAgent: false,
        leaderId: "leader",
      },
    });
    service.topicCreated(topic.id, "leader");
    // Like the leader's other activity, it waits a few minutes for a burst to settle.
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    expect(injected.at(-1)?.text).toContain("New topics your leader started");
    expect(injected.at(-1)?.text).toContain('- "Eval stalls"');
    expect(store.topicsToReview("leader")).toEqual([]);
    await service.scribeTurnEnded(scribe);
  });

  it("asks the Scribe to merge the quietest topics once its leader has more than the target", async () => {
    // Quietness is counted in the leader's quests since a topic's last activity, not in days.
    const { service, injected, store, quests } = await setupService();
    const scribe = await enable(service, store, "leader");
    const fileTopics = (from: number, to: number) => {
      for (let index = from; index < to; index += 1) {
        const questId = `q-t${index}`;
        quests.push({
          questId,
          title: `Work ${index}`,
          createdAt: NOW - (40 - index) * DAY,
          leaderSessionId: "leader",
          status: "done",
        });
        store.assign({ questId, space: "Acme", name: `Area ${index}`, by: "agent", byAgent: true });
      }
    };
    fileTopics(0, 16);
    service.changed("leader");
    await vi.advanceTimersByTimeAsync(0);
    const asked = injected.at(-1)?.text ?? "";
    expect(asked).toContain("Too many topics: 16, over the target of 15");
    // The oldest area had all 15 later quests filed elsewhere: it comes first.
    expect(asked).toContain('- "Area 0"');
    // The most active areas aren't offered.
    expect(asked).not.toContain('"Area 15"');
    expect(asked).toMatch(/"Area 0" \(\w+\): 15 since, 1 in it/);
    await service.scribeTurnEnded(scribe);

    // Still 16 (the Scribe found nothing to merge): not asked again until the count grows.
    injected.length = 0;
    service.changed("leader");
    await vi.advanceTimersByTimeAsync(0);
    expect(injected.map((message) => message.text).join("\n")).not.toContain("soft target");
    fileTopics(16, 17);
    service.changed("leader");
    await vi.advanceTimersByTimeAsync(0);
    expect(injected.at(-1)?.text).toContain("Too many topics: 17");
  });

  it("tells the Scribe when a picture its page shows is redrawn, or a new one appears beside it", async () => {
    // The T7 page: plots a monitor redraws in place. A redraw after the text was written, and a new
    // plot in the same folder, become events for the page's Scribe; until it writes the page again,
    // the page says its pictures are newer than its text.
    const { service, injected, store, files } = await setupService();
    const scribe = await enable(service, store, "leader");
    const plot = "/runs/t7/evals_by_data.png";
    files.set(plot, NOW - DAY);
    files.set("/runs/t7/older_unrelated.png", NOW - 2 * DAY);
    const { topic } = store.assign({ questId: "q-2713", space: "Acme", name: "T7 run", by: "agent", byAgent: true });
    vi.setSystemTime(NOW);
    store.writePage(topic.id, `## Latest plots\nData through Oct 29.\n\n![Evals](${plot})`, Date.now(), {
      leaderId: "leader",
    });
    await service.scribeTurnEnded(scribe);
    // First look: nothing is newer than the text.
    expect(await service.checkPictures(topic.id)).toEqual({ [plot]: NOW - DAY });
    expect(store.picturesNewerThanText(topic.id)).toBe(false);

    files.set(plot, NOW + 60_000);
    files.set("/runs/t7/progress_and_eval_lag.png", NOW + 90_000);
    vi.advanceTimersByTime(120_000);
    injected.length = 0;
    service.changed("leader");
    await vi.advanceTimersByTimeAsync(0);
    const message = injected.at(-1)?.text ?? "";
    expect(message).toContain(`the picture ${plot} on this page was redrawn`);
    expect(message).toContain("a new image appeared beside this page's pictures: /runs/t7/progress_and_eval_lag.png");
    expect(message).not.toContain("older_unrelated");
    expect(store.picturesNewerThanText(topic.id)).toBe(true);

    // Checking again finds nothing new; the Scribe's write takes the note away.
    expect(await service.checkPictures(topic.id)).toEqual({ [plot]: NOW + 60_000 });
    expect(store.pendingEvents(topic.id).filter((event) => event.kind === "picture")).toHaveLength(2);
    store.writePage(topic.id, `## Latest plots\nData through Oct 30.\n\n![Evals](${plot})`, Date.now(), {
      leaderId: "leader",
    });
    expect(store.picturesNewerThanText(topic.id)).toBe(false);
  });

  it("sends what changed as soon as the Scribe is idle, and holds later changes until its turn ends", async () => {
    const { service, injected, store, leader, busy, quests } = await setupService();
    const scribe = await enable(service, store, "leader");
    quests.push({
      questId: "q-2713",
      title: "Launch T7",
      createdAt: NOW,
      leaderSessionId: "leader",
      status: "refined",
    });
    store.assign({ questId: "q-2713", space: "Acme", name: "T7 run", by: "agent", byAgent: false, leaderId: "leader" });
    service.changed("leader");
    await vi.advanceTimersByTimeAsync(0);
    expect(injected.at(-1)?.text).toContain("q-2713 was put under this topic");
    // With its title, so the Scribe can check the quest belongs there without looking it up.
    expect(injected.at(-1)?.text).toContain('q-2713 was put under this topic: "Launch T7"');
    vi.advanceTimersByTime(10);
    writePage(store, "T7 run");
    await service.scribeTurnEnded(scribe);
    injected.length = 0;
    vi.advanceTimersByTime(1000);

    // The user's messages in the quest's tab go out after a few minutes' pause (a burst becomes one
    // message), with links to the messages.
    leader.messageHistory.push(userMessage("Keep 0.02, launch now", "q-2713", Date.now()));
    leader.messageHistory.push(userMessage("unrelated", "main", Date.now()));
    service.sessionSaved("leader");
    await vi.advanceTimersByTimeAsync(0);
    expect(injected).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    expect(injected).toHaveLength(1);
    expect(injected[0]).toMatchObject({ sessionId: scribe });
    expect(injected[0].text).toContain('the user wrote in q-2713 ([message](session:7:0)): "Keep 0.02, launch now"');
    expect(injected[0].text).not.toContain("unrelated");

    // While it works, the next message waits, and goes out when its turn ends.
    busy.add(scribe);
    leader.messageHistory.push(userMessage("Also redo the plots by data", "q-2713", Date.now()));
    service.sessionSaved("leader");
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    expect(injected).toHaveLength(1);
    vi.advanceTimersByTime(10);
    writePage(store, "T7 run");
    busy.delete(scribe);
    await service.scribeTurnEnded(scribe);
    expect(injected).toHaveLength(2);
    expect(injected[1].text).toContain("Also redo the plots by data");
    expect(injected[1].text).not.toContain("Keep 0.02");
  });

  it("does not echo a Scribe's own sorting and tidying back to it", async () => {
    const { service, injected, store } = await setupService();
    await enable(service, store, "leader");
    injected.length = 0;
    // A Scribe's filing (byAgent) needs a page update but is no news to the Scribe.
    store.assign({ questId: "q-1", space: "Acme", name: "T7 run", by: "agent", byAgent: true, leaderId: "leader" });
    service.changed("leader");
    await vi.advanceTimersByTimeAsync(0);
    expect(injected).toHaveLength(0);
    expect(store.pendingEvents(store.findByName("Acme", "T7 run")!.id, "leader")).toHaveLength(1);
  });

  it("shares a topic between leaders: each Scribe hears and covers its own leader's events", async () => {
    const { service, injected, store } = await setupService();
    const a = await enable(service, store, "leader");
    const b = await enable(service, store, "other");
    injected.length = 0;
    const { topic } = store.assign({
      questId: "q-1",
      space: "Acme",
      name: "T7 run",
      by: "agent",
      byAgent: false,
      leaderId: "leader",
    });
    store.assign({ questId: "q-2", space: "Acme", name: "T7 run", by: "agent", byAgent: false, leaderId: "other" });
    expect(await service.deliver("leader")).toBe("sent");
    expect(await service.deliver("other")).toBe("sent");
    expect(injected.map((message) => message.sessionId)).toEqual([a, b]);
    expect(injected[0].text).toContain("q-1 was put under");
    expect(injected[0].text).not.toContain("q-2");

    // A's page covers A's events only; B's Scribe still has its own to add.
    const revision = store.pageRevision(topic.id);
    store.writePage(topic.id, "## Where it stands\nA's part.", Date.now(), { leaderId: "leader", revision });
    expect(store.pendingEvents(topic.id, "leader")).toEqual([]);
    expect(store.pendingEvents(topic.id, "other").map((event) => event.questId)).toEqual(["q-2"]);
    // A write based on the page before A's is refused, so B merges instead of overwriting.
    expect(() =>
      store.writePage(topic.id, "## Where it stands\nB only.", Date.now(), { leaderId: "other", revision }),
    ).toThrow(/changed since you read it/);
  });

  it("names new quests with no topic and changed instructions, each once", async () => {
    const { service, injected, store, quests } = await setupService();
    const scribe = await enable(service, store, "leader");
    injected.length = 0;
    vi.advanceTimersByTime(1000);
    quests.push({
      questId: "q-90",
      title: "Check the twin",
      createdAt: Date.now(),
      leaderSessionId: "leader",
      status: "refined",
    });
    store.setScribeInstructions("leader", "One topic per training run.");
    service.changed("leader");
    await vi.advanceTimersByTimeAsync(0);
    expect(injected).toHaveLength(1);
    expect(injected[0].text).toContain('instructions changed: "One topic per training run."');
    expect(injected[0].text).toContain("- q-90 Check the twin");

    // Nothing new after its turn: no message.
    vi.advanceTimersByTime(10);
    await service.scribeTurnEnded(scribe);
    expect(injected).toHaveLength(1);
  });

  it("reminds a Scribe once when it stops with work left, then tells its leader", async () => {
    const { service, injected, notices, store } = await setupService();
    const scribe = await enable(service, store, "leader");
    const { topic } = store.assign({
      questId: "q-1",
      space: "Acme",
      name: "T7 run",
      by: "agent",
      byAgent: false,
      leaderId: "leader",
    });
    service.changed("leader");
    await vi.advanceTimersByTimeAsync(0);
    injected.length = 0;

    await service.scribeTurnEnded(scribe);
    expect(injected).toHaveLength(1);
    expect(injected[0].text).toContain('"T7 run": 1 event not on its page yet');
    expect(injected[0].text).toContain("see A reminder in your brief");

    await service.scribeTurnEnded(scribe);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      leaderId: "leader",
      text: expect.stringContaining("Your Scribe #101 stopped twice"),
    });

    // Marking the events read counts as done: the next message and turn end need no reminder.
    vi.advanceTimersByTime(10);
    service.event(topic.id, "leader", { at: Date.now(), kind: "message", text: "Launch it" });
    await vi.advanceTimersByTimeAsync(0);
    vi.advanceTimersByTime(10);
    store.markCovered(topic.id, Date.now(), "leader");
    injected.length = 0;
    await service.scribeTurnEnded(scribe);
    expect(injected).toHaveLength(0);
  });

  it("reminds a Scribe whose initialization sorted nothing", async () => {
    const { service, injected, store, quests } = await setupService();
    quests.push({ questId: "q-91", title: "A", createdAt: NOW, leaderSessionId: "leader", status: "done" });
    await enable(service, store, "leader");
    await service.scribeTurnEnded(store.scribeSession("leader")!);
    expect(injected.at(-1)?.text).toContain("none of 1 recent quests is under a topic yet");
  });

  it("hears about notes the user or leader adds to a quest with its next message, not ticked checks or write-ups", async () => {
    // Something the user resolves elsewhere reaches the topic as a leader's note on the quest. A
    // note doesn't wake the Scribe (it goes with the next message), one that repeats a message of
    // the user's it already has is skipped, and ticked review checks stay with the quest.
    const { service, injected, store, leader } = await setupService();
    const scribe = await enable(service, store, "leader");
    const topic = store.assign({
      questId: "q-1",
      space: "Acme",
      name: "T7 run",
      by: "agent",
      byAgent: true,
      leaderId: "leader",
    });
    await service.scribeTurnEnded(scribe);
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
    service.questChanged(quest(false, [userNote]));
    await vi.advanceTimersByTimeAsync(0);
    expect(store.detail(topic.topic.id).events.filter((event) => event.kind === "note")).toHaveLength(0);

    injected.length = 0;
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
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    expect(injected).toHaveLength(1);
    expect(injected[0]!.text).toContain('note on q-1: "The user says the old export no longer matters"');
    expect(injected[0]!.text).not.toContain("Try it on the phone");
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

  it("passes a Scribe's loose ends to its leader with its next delivery, a few times a day at most", async () => {
    // The Scribe works for the leader: requests with no answer or promises not kept reach the
    // leader, never the user, and can't flood it. They wait for the leader's next herd delivery
    // and ride along with it, so they never interrupt it on their own.
    const { service, notices, store } = await setupService();
    await enable(service, store, "leader");
    const notes = service.rideAlongNotes();
    expect(() => service.tellLeader("leader", ["x".repeat(161)])).toThrow(/one line/);
    expect(() => service.tellLeader("leader", ["a", "b", "c", "d", "e", "f"])).toThrow(/At most 5/);
    expect(service.tellLeader("leader", ["- The restart you promised after q-12 landed hasn't happened"])).toBe(true);
    expect(service.tellLeader("leader", ["two"])).toBe(true);
    expect(notices).toEqual([]);
    // The herd dispatcher takes them for the next delivery: both, as one block of text, once.
    const taken = notes.take("leader")!;
    expect(taken).toContain("noticed loose ends:\n- The restart you promised after q-12 landed hasn't happened");
    expect(taken).toContain("two");
    expect(notes.take("leader")).toBeNull();
    expect(service.tellLeader("leader", ["three"])).toBe(true);
    expect(service.tellLeader("leader", ["four"])).toBe(false);
    // A new day starts the count again.
    now = NOW + DAY;
    vi.setSystemTime(NOW + DAY);
    expect(service.tellLeader("leader", ["next day"])).toBe(true);
  });

  it("sends the Scribe's notes on their own when no delivery takes them, and keeps a failed one", async () => {
    // A leader with no herd events for two hours still hears; a delivery that failed puts its
    // notes back for the next one.
    const { service, notices, store } = await setupService();
    await enable(service, store, "leader");
    const notes = service.rideAlongNotes();
    service.tellLeader("leader", ["The draft for q-4 is still unsent"]);
    notes.restore("leader", notes.take("leader")!);
    expect(notices).toEqual([]);
    await vi.advanceTimersByTimeAsync(2 * 60 * 60_000);
    expect(notices).toEqual([
      { leaderId: "leader", text: expect.stringContaining("The draft for q-4 is still unsent") },
    ]);
    expect(notes.take("leader")).toBeNull();
  });

  it("asks the Scribe to name a thread the user just started at once, and reminds it until named", async () => {
    // The leader answers a new thread right away, so its name has to come quickly; other activity
    // waits the usual few minutes to arrive in one message.
    const { service, injected, store, leader } = await setupService();
    const scribe = await enable(service, store, "leader");
    injected.length = 0;
    const fresh = store.startThread({
      space: "Acme",
      name: "Sidebar is slow",
      leaderId: "leader",
      firstMessage: "The sidebar is slow to open on my phone.",
    });
    leader.messageHistory.push(userMessage("The sidebar is slow to open on my phone.", fresh.address!, Date.now()));
    service.sessionSaved("leader");
    await vi.advanceTimersByTimeAsync(0);
    const text = injected.at(-1)!.text;
    expect(text).toContain(`Threads the user just started (name each):\n- ${fresh.address} "Sidebar is slow"`);
    expect(text).toContain('It began: "The sidebar is slow to open on my phone."');
    // Not asked to join yet: where its request goes isn't known before the leader answers.
    expect(text).not.toContain("Threads that settled");
    // A Scribe that ends its turn without naming it is reminded; once named, nothing is left.
    await service.scribeTurnEnded(scribe);
    expect(injected.at(-1)!.text).toContain(`${fresh.address} has no name yet`);
    store.rename(fresh.id, "Sidebar slow to open on the phone", "agent", true);
    await service.scribeTurnEnded(scribe);
    injected.length = 0;
    expect(await service.deliver("leader")).toBe("nothing");
  });

  it("asks once a thread settled whether it continues an earlier one, with where it was opened", async () => {
    // Jiayi (Nov 1): asked at once, the Scribe joined a thread onto the quest it was opened from
    // before the leader filed its request elsewhere. Joins wait until the thread settles, and the
    // Scribe hears where it was opened (not what it continues). Earlier threads are the candidates.
    const { service, injected, store } = await setupService();
    const scribe = await enable(service, store, "leader");
    const earlier = store.startThread({ space: "Acme", name: "Collapsed composer sits low", leaderId: "leader" });
    store.threadWritten(earlier.id, Date.now());
    store.markThreadsJoinChecked([earlier.id]);
    const opened = store.startThread({ space: "Acme", name: "Status digest", leaderId: "leader", startedBy: "leader" });
    store.threadWritten(opened.id, Date.now());
    const fresh = store.startThread({
      space: "Acme",
      name: "Composer height",
      leaderId: "leader",
      startedFrom: "q-2938",
      firstMessage: "The composer is a little high now when the keyboard is closed.",
    });
    store.threadWritten(fresh.id, Date.now() + 1);
    store.rename(fresh.id, "Composer height with the keyboard closed", "agent", true);
    // A side quest filed from its message: its request went there, the one quest it may join.
    questSources.record([
      {
        questId: "q-5",
        relationships: { startedFrom: { sessionId: "leader", messageId: "m", threadKey: fresh.key, timestamp: 1 } },
      },
    ]);
    injected.length = 0;
    expect(await service.deliver("leader")).toBe("nothing");

    service.threadRead("leader", fresh.address!);
    await vi.advanceTimersByTimeAsync(0);
    const text = injected.at(-1)!.text;
    expect(text).toContain(
      `Threads that settled (check whether each continues an earlier conversation):\n- ${fresh.address} "Composer height with the keyboard closed"; opened while viewing q-2938; its requests went to q-5`,
    );
    // Asked about: only the settled thread. A thread the leader opened is its own subject, and the
    // earlier one was asked about before; both are among the threads it may continue.
    const [asked, candidates] = text.split("Earlier threads they might continue:");
    expect(asked).not.toContain(opened.address!);
    expect(asked).not.toContain(earlier.address!);
    expect(candidates).toContain(`- ${earlier.address} "Collapsed composer sits low"`);
    expect(candidates).toContain(opened.address!);
    await service.scribeTurnEnded(scribe);
    injected.length = 0;
    expect(await service.deliver("leader")).toBe("nothing");
  });

  it("asks the Scribe to rewrite a thread's Home line for each new result in it, and only once", async () => {
    // Jiayi (Nov 3): a thread's line says what its newest result is about, so every new unread
    // result (answer, report, finished quest) gives the Scribe a chance to rewrite it. A user's
    // message alone no longer asks for a line: the result it leads to will.
    const { service, injected, store, leader } = await setupService();
    const scribe = await enable(service, store, "leader");
    store.assign({ questId: "q-1", space: "Acme", name: "T7 run", by: "agent", byAgent: true, leaderId: "leader" });
    await service.scribeTurnEnded(scribe);
    injected.length = 0;
    leader.messageHistory.push(userMessage("Keep 0.02", "q-1", Date.now()));
    service.sessionSaved("leader");
    service.resultArrived({ leaderId: "leader", threadKey: "q-1", kind: "answer", text: "First answer." });
    service.resultArrived({ leaderId: "leader", threadKey: "Q-1", kind: "report", text: "T7 holds at 0.02." });
    // Main has no line of its own.
    service.resultArrived({ leaderId: "leader", threadKey: "main", kind: "answer", text: "Log answer." });
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    expect(injected).toHaveLength(1);
    // Every result of the thread since the last message, oldest first, with what kind each is: a
    // newer one no longer replaces an older one the Scribe hasn't seen (Dec 14, 2026).
    expect(injected[0]!.text).toContain(
      "New results (write each thread's Home line, and mark the ones that are the user's move):\n- q-1 ",
    );
    expect(injected[0]!.text).toContain(
      ", 2 results, oldest first:\n  - answer: First answer.\n  - report: T7 holds at 0.02.",
    );
    expect(injected[0]!.text).not.toContain("Log answer.");
    // Asked once: they leave the store.
    expect(store.resultsToLine("leader")).toEqual([]);
  });
  it("sends a new question to label by itself, once, and lets unlabelled marks ride along", async () => {
    // The assistant order of the Needs attention list (on): the Scribe labels its leader's questions,
    // which it never saw before. A new question goes like other news from the leader; a marked
    // thread without a label only rides along with the next message.
    const { service, injected, store, leader } = await setupService({ assistantOrder: true });
    const scribe = await enable(service, store, "leader");
    injected.length = 0;
    leader.notifications = [
      {
        id: "n-4",
        category: "needs-input",
        summary: "Ship T7 tonight?",
        timestamp: Date.now(),
        messageId: null,
        threadKey: "q-1",
        questions: [{ prompt: "Ship it?", suggestedAnswers: ["Yes", "Wait"] }],
        done: false,
      },
    ];
    leader.state.leaderYourMove = { "q-2": { note: "Choose a milestone", setAt: Date.now() } };
    service.questionArrived("leader");
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    expect(injected).toHaveLength(1);
    expect(injected[0]!.text).toContain(
      "Questions your leader asked the user (label each by its ref):\n- n-4 in q-1: Ship T7 tonight?",
    );
    expect(injected[0]!.text).toContain(
      "Threads waiting on the user without a label (label each):\n- q-2: Your move: Choose a milestone",
    );
    await service.scribeTurnEnded(scribe);
    // Listed once: left unlabelled, they don't wake the Scribe again.
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(injected).toHaveLength(1);
  });

  it("wakes the Scribe once for the unlabelled backlog when the assistant order starts", async () => {
    // Turned on (Dec 18), everything already waiting sat in Not sorted: unlabelled threads only ride
    // along with a Scribe's next message, and a quiet leader sends none. Turning it on, or starting
    // the server with it on, wakes each Scribe once with that backlog, threads included.
    const { service, injected, store, leader } = await setupService({ assistantOrder: true });
    const scribe = await enable(service, store, "leader");
    injected.length = 0;
    leader.state.leaderYourMove = { "q-2": { note: "Choose a milestone", setAt: Date.now() - DAY } };
    // On its own, an unlabelled thread wakes nothing.
    service.changed("leader");
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(injected).toHaveLength(0);
    service.labelBacklog();
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    expect(injected).toHaveLength(1);
    expect(injected[0]!.text).toContain(
      "Threads waiting on the user without a label (label each):\n- q-2: Your move: Choose a milestone",
    );
    // Once: still unlabelled after the Scribe's turn, it rides along again rather than waking it.
    await service.scribeTurnEnded(scribe);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(injected).toHaveLength(1);
  });

  it("sends nothing for the backlog when nothing waits unlabelled or the assistant order is off", async () => {
    const on = await setupService({ assistantOrder: true });
    await enable(on.service, on.store, "leader");
    on.injected.length = 0;
    on.service.labelBacklog();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(on.injected).toHaveLength(0);
    vi.useRealTimers();

    const off = await setupService();
    await enable(off.service, off.store, "leader");
    off.injected.length = 0;
    off.leader.state.leaderYourMove = { "q-2": { note: "Choose a milestone", setAt: Date.now() - DAY } };
    off.service.labelBacklog();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(off.injected).toHaveLength(0);
  });

  it("leaves the Scribe out of labelling while the assistant order is off", async () => {
    // Off (the default), the Scribe works as before the assistant order: a question wakes nothing,
    // and a result's message asks for its Home line and mark only.
    const { service, injected, store, leader } = await setupService();
    await enable(service, store, "leader");
    injected.length = 0;
    leader.notifications = [
      {
        id: "n-4",
        category: "needs-input",
        summary: "Ship T7 tonight?",
        timestamp: Date.now(),
        messageId: null,
        threadKey: "q-1",
        done: false,
      },
    ];
    service.questionArrived("leader");
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(injected).toHaveLength(0);
    service.resultArrived({ leaderId: "leader", threadKey: "q-1", kind: "answer", text: "T7 is live." });
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    expect(injected).toHaveLength(1);
    expect(injected[0]!.text).not.toContain("label");
  });

  it("sends a result on its own, with the user's request it answers, and lists open Your move marks", async () => {
    // A result was only news when other events came along, so a lone report (the game-dev roadmap,
    // Dec 8) waited for something else to happen before its Scribe saw it. Now it goes by itself,
    // with the request it answers, so the Scribe can tell whether the next step is the user's.
    const { service, injected, store, leader } = await setupService();
    const scribe = await enable(service, store, "leader");
    injected.length = 0;
    leader.messageHistory.push({
      ...userMessage("Research the landscape first, then we brainstorm milestones together", "q-1", Date.now()),
      leaderUserMessageId: "u7",
    } as unknown as BrowserIncomingMessage);
    const index = leader.messageHistory.length - 1;
    service.resultArrived({
      leaderId: "leader",
      threadKey: "q-1",
      kind: "report",
      text: "Roadmap: three milestones.",
      answerTo: ["u7"],
    });
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    expect(injected).toHaveLength(1);
    expect(injected[0]!.text).toContain(", report: Roadmap: three milestones.");
    expect(injected[0]!.text).toContain(
      `  In answer to the user's request: "Research the landscape first, then we brainstorm milestones together" ([message](session:7:${index}))`,
    );
    await service.scribeTurnEnded(scribe);

    // Open marks come along when the user said something, so the Scribe can clear one handled elsewhere.
    (leader.state as Record<string, unknown>).leaderYourMove = {
      "q-1": { note: "Choose a first milestone", setAt: Date.now() },
    };
    store.assign({ questId: "q-1", space: "Acme", name: "T7 run", by: "agent", byAgent: true, leaderId: "leader" });
    await service.scribeTurnEnded(scribe);
    injected.length = 0;
    leader.messageHistory.push(userMessage("Let's take milestone two", "q-1", Date.now()));
    service.sessionSaved("leader");
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    expect(injected.at(-1)?.text).toContain("Threads marked as the user's move");
    expect(injected.at(-1)?.text).toContain("- q-1 since ");
  });

  it("keeps an answer that hands the user a decision when its quest finishes before the Scribe hears", async () => {
    // Dec 14, 2026 (Daily Leader, q-3569): the answer ended "Scaling it up is your call", the quest
    // finished a minute later, and the Scribe's message three minutes after that listed only
    // "finished: q-3569 ready for review: ...", which its brief says not to mark. The answer was
    // also cut to its first 600 characters, so even alone its last line never reached the Scribe.
    // Now it shows its beginning and its end.
    const { service, injected, store, quests } = await setupService();
    const scribe = await enable(service, store, "leader");
    store.assign({ questId: "q-90", space: "Acme", name: "T7 run", by: "agent", byAgent: true, leaderId: "leader" });
    await service.scribeTurnEnded(scribe);
    injected.length = 0;
    const findings = Array.from({ length: 80 }, (_, row) => `Row ${row} lands in stretch, as banded on the 77B.`).join(
      " ",
    );
    service.resultArrived({
      leaderId: "leader",
      threadKey: "q-90",
      kind: "answer",
      text: `**Real software is the hard form.** ${findings}\n\nScaling it up is your call.`,
    });
    vi.advanceTimersByTime(60_000);
    quests.push({
      ...{ questId: "q-90", title: "Spec-writing pilot", createdAt: NOW, leaderSessionId: "leader", status: "done" },
      debriefTldr: "Stretch-heavy; gate on fairness first.",
    } as Quest);
    service.resultArrived({
      leaderId: "leader",
      threadKey: "q-90",
      kind: "quest-complete",
      text: "q-90 ready for review",
    });
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    const text = injected.at(-1)!.text;
    expect(text).toContain('- q-90 "Spec-writing pilot", 2 results, oldest first:');
    // The answer's beginning and its end, where the hand-off sits.
    expect(text).toContain(
      "  - answer: **Real software is the hard form.** Row 0 lands in stretch, as banded on the 77B.",
    );
    expect(text).toMatch(/ … .*Row 79 lands in stretch, as banded on the 77B\. Scaling it up is your call\.\n/);
    expect(text).not.toContain("Row 20 lands");
    // The finished quest says what its wrap-up says, not just that it is ready for review.
    expect(text).toContain("  - finished: Stretch-heavy; gate on fairness first.");
    expect(store.resultsToLine("leader")).toEqual([]);
  });

  it("keeps results that arrive while a message is out, and reads one saved the old way", async () => {
    const store = await newStore();
    store.noteResult("leader", "q-1", { kind: "answer", text: "First." });
    const sentAt = store.resultsToLine("leader")[0]!.at;
    now += 1000;
    store.noteResult("leader", "q-1", { kind: "quest-complete", text: "Finished." });
    // The message carried the answer only: the completion stays for the next one.
    store.markResultsLined("leader", ["q-1"], sentAt);
    expect(store.resultsToLine("leader")).toEqual([
      { key: "q-1", at: sentAt + 1000, results: [{ kind: "quest-complete", text: "Finished.", at: sentAt + 1000 }] },
    ]);
    // Before Dec 14, 2026 a thread kept one result, saved as the object itself.
    const scribes = (store as unknown as { s(): { scribes: Record<string, { resultsToLine: unknown }> } }).s().scribes;
    scribes.leader!.resultsToLine = { "q-2": { kind: "report", text: "Old.", at: 5 } };
    expect(store.resultsToLine("leader")).toEqual([
      { key: "q-2", at: 5, results: [{ kind: "report", text: "Old.", at: 5 }] },
    ]);
  });

  it("tells the Scribe what the user told other leaders since its last message, once", async () => {
    // Jiayi handled a follow-up through another leader and the page kept listing it: the Scribe saw
    // only its own leader. Each message now brings the user's messages to the other leaders.
    const { service, injected, store, leader, sessions } = await setupService();
    const scribe = await enable(service, store, "leader");
    store.assign({ questId: "q-1", space: "Acme", name: "T7 run", by: "agent", byAgent: true, leaderId: "leader" });
    await service.scribeTurnEnded(scribe);
    const other = sessions.get("other")!;
    other.messageHistory.push(userMessage("Republish the Lean tutorial with slides: true", "q-9", Date.now() - 1000));
    injected.length = 0;
    leader.messageHistory.push(userMessage("Keep 0.02", "q-1", Date.now()));
    service.sessionSaved("leader");
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    expect(injected).toHaveLength(1);
    expect(injected[0]!.text).toContain("What the user told other leaders meanwhile");
    expect(injected[0]!.text).toContain(
      'to #9 in q-9 ([message](session:9:0)): "Republish the Lean tutorial with slides: true"',
    );
    writePage(store, "T7 run");
    await service.scribeTurnEnded(scribe);

    // Already told: the next message doesn't repeat it, and such messages never wake the Scribe alone.
    other.messageHistory.push(userMessage("Thanks", "main", Date.now() + 10));
    expect(await service.deliver("leader")).toBe("nothing");
    vi.advanceTimersByTime(60_000);
    leader.messageHistory.push(userMessage("Launch now", "q-1", Date.now()));
    service.sessionSaved("leader");
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    expect(injected).toHaveLength(2);
    expect(injected[1]!.text).toContain('"Thanks"');
    expect(injected[1]!.text).not.toContain("Republish");
  });
  it("restarts running Scribes for a new context limit: idle ones now, busy ones when their turn ends", async () => {
    // Backends read the limit only when their process starts, and Jiayi wants a change in Settings
    // to apply at once. A restart keeps the session and its conversation; a Scribe whose process
    // isn't running needs none, since it takes the limit at its next start.
    const { service, store, created, retired, relaunched, busy, stopped } = await setupService();
    const idle = await enable(service, store, "leader");
    const working = await enable(service, store, "other");
    busy.add(working);

    await service.restartScribes();
    expect(relaunched).toEqual([idle]);

    // The busy one restarts when its turn ends, before its next message goes, and only once.
    busy.delete(working);
    await service.scribeTurnEnded(working);
    expect(relaunched).toEqual([idle, working]);
    await service.scribeTurnEnded(working);
    expect(relaunched).toEqual([idle, working]);

    // A stopped Scribe is left alone, and no Scribe was replaced.
    stopped.add(idle);
    await service.restartScribes();
    expect(relaunched).toEqual([idle, working, working]);
    expect(created).toEqual(["scribe-leader-1", "scribe-other-2"]);
    expect(retired).toEqual([]);
  });

  it("keeps the same Scribe however long it runs", async () => {
    // Scribes used to be replaced by a fresh one after 20 hours to bound their cost; Jiayi rejected
    // that. A Scribe now keeps running, and its context limit (in Settings) bounds what turns cost.
    const { service, injected, store, created, retired, leader } = await setupService();
    const scribe = await enable(service, store, "leader");
    store.assign({ questId: "q-1", space: "Acme", name: "T7 run", by: "agent", byAgent: true, leaderId: "leader" });
    await service.scribeTurnEnded(scribe);
    const say = async (text: string) => {
      leader.messageHistory.push(userMessage(text, "q-1", Date.now()));
      service.sessionSaved("leader");
      await vi.advanceTimersByTimeAsync(3 * 60_000);
    };
    await say("Keep 0.02");
    writePage(store, "T7 run");
    await service.scribeTurnEnded(scribe);

    vi.advanceTimersByTime(3 * 24 * 60 * 60_000);
    now = Date.now();
    await say("Launch now");
    await service.deliver("leader");
    expect(created).toEqual(["scribe-leader-1"]);
    expect(retired).toEqual([]);
    expect(injected.at(-1)).toMatchObject({
      sessionId: "scribe-leader-1",
      text: expect.stringContaining("Launch now"),
    });
  });
  it("starts no Scribe for an archived leader, even when its archived Scribe's last turn ends", async () => {
    // Archiving a leader with its workers archived its Scribe first; the Scribe's killed turn then
    // ended, its delivery retried, and a new Scribe started for the leader, left running after the
    // leader was archived (Dana, Nov 5). The Scribe now goes after its leader, and none starts for
    // an archived leader, also when the leader is archived while a new one is starting.
    const { service, store, created, retired, sessions, archivedLeaders } = await setupService();
    const scribe = await enable(service, store, "leader");
    archivedLeaders.add("leader");
    sessions.delete(scribe);
    await service.scribeTurnEnded(scribe, { unfinished: true });
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(await service.deliver("leader")).toBe("off");
    expect(created).toEqual([scribe]);

    // Restored, the leader gets a new Scribe at its next message, as a new leader does.
    archivedLeaders.delete("leader");
    await service.deliver("leader");
    expect(created).toEqual([scribe, "scribe-leader-2"]);

    // Archived again while its next Scribe was starting: that Scribe is archived, not used.
    const deps = (service as unknown as { deps: { createScribe: (leader: TopicLeaderInfo) => Promise<string> } }).deps;
    const createScribe = deps.createScribe;
    deps.createScribe = async (leader) => {
      archivedLeaders.add("leader");
      return createScribe(leader);
    };
    sessions.delete("scribe-leader-2");
    expect(await service.deliver("leader")).toBe("waiting");
    expect(created).toEqual([scribe, "scribe-leader-2", "scribe-leader-3"]);
    expect(retired).toEqual(["scribe-leader-3"]);
    expect(store.scribeSession("leader")).toBe("scribe-leader-2");
  });
  it("starts a Scribe on its leader's machine and moves one started elsewhere at its next message", async () => {
    // A leader on a remote host gets its Scribe there. A Scribe started on another machine (before
    // Scribes followed their leader) is replaced at its next message; the old one is archived only
    // after the new one starts, so a machine that can't start one leaves the old Scribe working.
    const { service, injected, store, created, retired, leaderHosts, unstartable, leader } = await setupService();
    const scribe = await enable(service, store, "leader");
    expect(scribe).toBe("scribe-leader-1");
    store.assign({ questId: "q-1", space: "Acme", name: "T7 run", by: "agent", byAgent: true, leaderId: "leader" });
    await service.scribeTurnEnded(scribe);
    const artifact = (title: string) => {
      leader.messageHistory.push(userMessage(title, "q-1", Date.now()));
      service.sessionSaved("leader");
    };

    // The leader's laptop can't start one now: the old Scribe keeps working.
    leaderHosts.set("leader", "laptop");
    unstartable.add("laptop");
    artifact("First");
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    expect(created).toEqual(["scribe-leader-1"]);
    expect(retired).toEqual([]);
    expect(injected.at(-1)).toMatchObject({ sessionId: "scribe-leader-1", text: expect.stringContaining("First") });
    writePage(store, "T7 run");
    await service.scribeTurnEnded(scribe);

    // Once it can, the next message goes to a new Scribe on the laptop and the old one is archived.
    unstartable.delete("laptop");
    artifact("Second");
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    // Lets the delivery the timer started finish (it saves the store on the way).
    await service.deliver("leader");
    expect(created).toEqual(["scribe-leader-1", "scribe-leader-2"]);
    expect(retired).toEqual(["scribe-leader-1"]);
    expect(store.scribeSession("leader")).toBe("scribe-leader-2");
    expect(injected.at(-1)).toMatchObject({ sessionId: "scribe-leader-2", text: expect.stringContaining("Second") });

    // On the leader's machine it stays.
    writePage(store, "T7 run");
    await service.scribeTurnEnded("scribe-leader-2");
    artifact("Third");
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(created).toHaveLength(2);
    expect(injected.at(-1)).toMatchObject({ sessionId: "scribe-leader-2", text: expect.stringContaining("Third") });
  });

  it("batches events over a few minutes, and lets saved artifacts ride along with the next message", async () => {
    // A Scribe round per event wastes work: a burst becomes one message after a 3-minute pause, and
    // nothing waits over 10 minutes. An artifact rarely changes a page, so it never wakes the Scribe.
    const { service, injected, store, leader } = await setupService();
    const scribe = await enable(service, store, "leader");
    const { topic } = store.assign({
      questId: "q-1",
      space: "Acme",
      name: "T7 run",
      by: "agent",
      byAgent: true,
      leaderId: "leader",
    });
    await service.scribeTurnEnded(scribe);
    injected.length = 0;
    const say = (text: string) => {
      leader.messageHistory.push(userMessage(text, "q-1", Date.now()));
      service.sessionSaved("leader");
    };

    service.artifactSaved({ sessionId: "leader", threadKey: "q-1", title: "Plots", kind: "figure", version: 1 });
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(injected).toHaveLength(0);

    say("First");
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    say("Second");
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(injected).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(injected).toHaveLength(1);
    expect(injected[0]!.text).toContain('"First"');
    expect(injected[0]!.text).toContain('"Second"');
    expect(injected[0]!.text).toContain('figure "Plots" was saved in q-1');
    writePage(store, "T7 run");
    await service.scribeTurnEnded(scribe);

    // A steady trickle still goes within 10 minutes.
    for (let minute = 0; minute < 12; minute += 2) {
      say(`Trickle ${minute}`);
      await vi.advanceTimersByTimeAsync(2 * 60_000);
    }
    expect(injected).toHaveLength(2);
    expect(store.detail(topic.id).events.at(-1)?.kind).toBe("message");
  });
  it("tells the Scribe every time a reopened quest finishes again, with its wrap-up", async () => {
    // Each landing completes a reopened quest; only the first completion used to reach the Scribe,
    // so pages kept saying work was waiting to land after it was live.
    const { service, injected, store } = await setupService();
    await enable(service, store, "leader");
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
    injected.length = 0;
    finish(Date.now(), "Submitted to the landing queue.");
    await vi.advanceTimersByTimeAsync(0);
    finish(Date.now() - 1, "Submitted to the landing queue.");
    vi.advanceTimersByTime(5 * 60_000);
    finish(Date.now(), "Landed; live after the restart.");
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    const done = store.detail(store.findByName("Acme", "T7 run")!.id).events.filter((e) => e.kind === "quest_done");
    expect(done.map((event) => event.text)).toEqual([
      "Launch T7 · Submitted to the landing queue.",
      "Launch T7 · Landed; live after the restart.",
    ]);
  });

  it("saves the user's requests for one page and tells the Scribe, unless it saved them itself", async () => {
    // A request such as "keep links to the two newest reports" belongs to one page; it is kept with
    // the topic and reaches the Scribe as news, but a Scribe saving it for the user hears nothing back.
    const { service, injected, store } = await setupService();
    await enable(service, store, "leader");
    const { topic } = store.assign({
      questId: "q-1",
      space: "Acme",
      name: "Daily briefing",
      by: "agent",
      byAgent: true,
      leaderId: "leader",
    });
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    injected.length = 0;

    service.setPageRequests(topic.id, "leader", "  Keep links to the two newest reports at the top. ");
    // At once, not after the few minutes' pause other news waits for: the user asked for this page
    // now, and waited on a page that still showed the old layout (Jiayi, Nov 6).
    await vi.advanceTimersByTimeAsync(0);
    expect(store.detail(topic.id).instructions).toBe("Keep links to the two newest reports at the top.");
    expect(injected.at(-1)?.text).toContain(
      `the user's requests for this page are now: "Keep links to the two newest reports at the top."`,
    );

    injected.length = 0;
    service.setPageRequests(topic.id, "leader", "Also a status table.", true);
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    expect(store.detail(topic.id).instructions).toBe("Also a status table.");
    expect(injected).toEqual([]);
  });

  it("hurries the events of a page the user has open, and counts only what its Scribe gets", async () => {
    // Jiayi (Nov 6) waited on "7 new events · Update now" and clicked it: three of the events were
    // another leader's (whose Scribe works in another space) and four were the Scribe's own filings,
    // none of which any Scribe would ever be sent. While a page is open (its panel asks for it every
    // 20 seconds), its waiting events go within a few minutes of the oldest, ride-alongs included.
    const { service, injected, store, leader } = await setupService();
    const scribe = await enable(service, store, "leader");
    const { topic } = store.assign({ questId: "q-1", space: "Acme", name: "T7 run", by: "agent", byAgent: true });
    writePage(store, "T7 run");
    await service.scribeTurnEnded(scribe);
    injected.length = 0;
    vi.advanceTimersByTime(1000);

    service.artifactSaved({ sessionId: "leader", threadKey: "q-1", title: "Plots", kind: "figure", version: 1 });
    service.event(topic.id, "leader", { at: Date.now(), kind: "quest_filed", questId: "q-2", byScribe: true });
    store.addEvent(topic.id, { at: Date.now(), kind: "message", leaderId: "other", text: "elsewhere" });
    // Alone, an artifact only rides along with the next message.
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(injected).toHaveLength(0);
    expect(service.waitingEvents(topic.id, "leader").map((event) => event.kind)).toEqual(["artifact"]);
    expect(service.pageUpdate("leader", topic.id)).toEqual({ updating: false, dueAt: null });

    // Opening the page sends it: it has waited longer than a burst's pause already.
    service.pageViewed("leader", topic.id);
    await vi.advanceTimersByTimeAsync(0);
    expect(injected).toHaveLength(1);
    expect(injected[0]!.text).toContain('figure "Plots" was saved in q-1');
    expect(service.pageUpdate("leader", topic.id).updating).toBe(true);
    writePage(store, "T7 run");
    await service.scribeTurnEnded(scribe);
    vi.advanceTimersByTime(1000);

    // A steady conversation would push its message back until a pause; with the page open it goes
    // three minutes after the first message, and the page says when.
    const started = Date.now();
    for (let minute = 0; minute < 3; minute += 1) {
      leader.messageHistory.push(userMessage(`Note ${minute}`, "q-1", Date.now()));
      service.sessionSaved("leader");
      await vi.advanceTimersByTimeAsync(0);
      service.pageViewed("leader", topic.id);
      if (minute === 0) expect(service.pageUpdate("leader", topic.id).dueAt).toBe(started + 3 * 60_000);
      await vi.advanceTimersByTimeAsync(60_000);
    }
    expect(injected).toHaveLength(2);
    expect(injected[1]!.text).toContain('"Note 0"');
    expect(injected[1]!.text).toContain('"Note 2"');
  });

  it("leaves the checks a finished quest left for the user with the quest", async () => {
    // Copied into the page they became chores; the quest keeps them, and the page's quest log
    // shows its wrap-up.
    const { service, injected, store } = await setupService();
    await enable(service, store, "leader");
    store.assign({ questId: "q-1", space: "Acme", name: "T7 run", by: "agent", byAgent: true, leaderId: "leader" });
    injected.length = 0;
    service.questChanged({
      questId: "q-1",
      title: "Launch T7",
      status: "done",
      leaderSessionId: "leader",
      debriefTldr: "Launched.",
      verificationItems: [{ text: "Check the dashboard on the phone", checked: false }],
    } as unknown as QuestmasterTask);
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    expect(injected[0]!.text).toContain("q-1 finished: Launch T7 · Launched.");
    expect(injected[0]!.text).not.toContain("Check the dashboard");
  });
  it("asks a Scribe once to rewrite pages written in an older format", async () => {
    // Pages from before the current page format stay as written until the Scribe is asked; it is
    // asked once (at startup), and a Scribe that initializes writes the current format already.
    const { service, injected, store } = await setupService();
    const scribe = await enable(service, store, "leader");
    store.assign({ questId: "q-1", space: "Acme", name: "T7 run", by: "agent", byAgent: true, leaderId: "leader" });
    store.setPageFormat("leader", PAGE_FORMAT - 1);
    injected.length = 0;

    service.askOutdatedScribes();
    await vi.advanceTimersByTimeAsync(0);
    expect(injected).toHaveLength(1);
    expect(injected[0]!.text).toContain("this asks for one change on each of your leader's topics");
    expect(injected[0]!.text).toContain("write where it stands with `takode scribe stands <topic>`");

    // A turn that rewrote nothing gets a reminder naming the pages left; the request stands.
    vi.advanceTimersByTime(10);
    await service.scribeTurnEnded(scribe);
    expect(injected).toHaveLength(2);
    expect(injected[1]!.text).toContain('1 page isn\'t rewritten yet: "T7 run"');
    expect(store.pageFormat("leader")).toBe(PAGE_FORMAT - 1);

    // Once every page is rewritten, the format is recorded and nobody is asked again. A page the
    // Scribe confirmed as already current (`write-page --unchanged`) counts as rewritten.
    vi.advanceTimersByTime(10);
    now = Date.now(); // the store's clock, which stamps when the page was checked
    store.markCovered(store.findByName("Acme", "T7 run")!.id, Date.now(), "leader");
    await service.scribeTurnEnded(scribe);
    expect(store.pageFormat("leader")).toBe(PAGE_FORMAT);
    service.askOutdatedScribes();
    await vi.advanceTimersByTimeAsync(0);
    expect(injected).toHaveLength(2);
  });

  it("counts pages rewritten before a reminder as rewritten", async () => {
    // After the Oct 26 restart a Scribe rewrote 3 pages, was reminded of the other 29, rewrote those,
    // and its leader was still told it stopped twice: the reminder restarted the clock, so the 3
    // pages from before it looked unwritten. Work counts from the request itself.
    const { service, injected, notices, store } = await setupService();
    const scribe = await enable(service, store, "leader");
    store.assign({ questId: "q-1", space: "Acme", name: "T7 run", by: "agent", byAgent: true, leaderId: "leader" });
    store.assign({ questId: "q-2", space: "Acme", name: "Twin", by: "agent", byAgent: true, leaderId: "leader" });
    store.setPageFormat("leader", PAGE_FORMAT - 1);
    service.askOutdatedScribes();
    await vi.advanceTimersByTimeAsync(0);
    injected.length = 0;
    const rewrite = (name: string) => {
      vi.advanceTimersByTime(10);
      now = Date.now(); // the store's clock, which stamps when the page was checked
      store.markCovered(store.findByName("Acme", name)!.id, Date.now(), "leader");
      vi.advanceTimersByTime(10); // the turn ends a little after the page was saved
    };

    rewrite("T7 run");
    await service.scribeTurnEnded(scribe);
    expect(injected).toHaveLength(1);
    expect(injected[0]!.text).toContain('1 page isn\'t rewritten yet: "Twin"');

    rewrite("Twin");
    await service.scribeTurnEnded(scribe);
    expect(notices).toHaveLength(0);
    expect(store.pageFormat("leader")).toBe(PAGE_FORMAT);
  });

  it("clears a Scribe's stopped state once a later turn leaves nothing of the request", async () => {
    // A Scribe that stopped twice may finish later, on its own or asked by its leader, in a turn
    // that answers no message of Takode's. Its status said "Stopped before finishing" until the
    // next message went; now the next finished turn checks again.
    const { service, injected, notices, store } = await setupService();
    const scribe = await enable(service, store, "leader");
    store.assign({ questId: "q-1", space: "Acme", name: "T7 run", by: "agent", byAgent: true, leaderId: "leader" });
    store.setPageFormat("leader", PAGE_FORMAT - 1);
    service.askOutdatedScribes();
    await vi.advanceTimersByTimeAsync(0);
    await service.scribeTurnEnded(scribe);
    await service.scribeTurnEnded(scribe);
    expect(notices).toHaveLength(1);
    expect((await service.activity("leader")).text).toBe("Stopped before finishing; your leader was told");

    // A turn that still leaves the page keeps the state.
    await service.scribeTurnEnded(scribe);
    expect((await service.activity("leader")).text).toBe("Stopped before finishing; your leader was told");

    vi.advanceTimersByTime(10);
    now = Date.now();
    store.markCovered(store.findByName("Acme", "T7 run")!.id, Date.now(), "leader");
    const sent = injected.length;
    await service.scribeTurnEnded(scribe);
    expect((await service.activity("leader")).text).toBe("Up to date");
    expect(store.pageFormat("leader")).toBe(PAGE_FORMAT);
    // Nothing more is sent or told for it.
    await vi.advanceTimersByTimeAsync(0);
    expect(injected).toHaveLength(sent);
    expect(notices).toHaveLength(1);
  });

  it("sends a request again after a failed turn, waiting longer each time, and tells the leader once", async () => {
    // A Scribe whose backend fails at once (no login, an outage) used to be sent its message again
    // at once, over a thousand turns in ten minutes. Now each failure in a row doubles the wait,
    // other updates wait too, the leader is told once after three, and a finished turn ends it.
    const { service, injected, notices, store } = await setupService();
    const scribe = await enable(service, store, "leader");
    store.assign({ questId: "q-1", space: "Acme", name: "T7 run", by: "agent", byAgent: false, leaderId: "leader" });
    service.changed("leader");
    await vi.advanceTimersByTimeAsync(0);
    const request = injected.at(-1)!.text;
    const sent = () => injected.length;

    await service.scribeTurnEnded(scribe, { unfinished: true });
    const before = sent();
    expect((await service.activity("leader")).text).toMatch(/^Its last turn failed; trying again at/);
    store.assign({ questId: "q-2", space: "Acme", name: "T7 run", by: "agent", byAgent: false, leaderId: "leader" });
    service.changed("leader");
    await vi.advanceTimersByTimeAsync(29_000);
    expect(sent()).toBe(before); // nothing goes during the wait, not even new events
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sent()).toBe(before + 1);
    expect(injected.at(-1)!.text).toContain("Your last turn was interrupted or failed");
    expect(injected.at(-1)!.text).toContain(request);
    expect((await service.activity("leader")).text).toBe("Asked again; waiting for the Scribe");

    // Second failure: a minute; third: two minutes, and the leader is told, once.
    await service.scribeTurnEnded(scribe, { unfinished: true });
    await vi.advanceTimersByTimeAsync(59_000);
    expect(sent()).toBe(before + 1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sent()).toBe(before + 2);
    expect(notices).toHaveLength(0);
    await service.scribeTurnEnded(scribe, { unfinished: true });
    expect(notices).toHaveLength(1);
    expect(notices[0]!.text).toContain("last 3 turns failed");
    expect((await service.activity("leader")).text).toMatch(/^Its turns keep failing/);
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    await service.scribeTurnEnded(scribe, { unfinished: true });
    expect(notices).toHaveLength(1);

    // A finished turn ends the wait: what waited goes at once.
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    const resent = sent();
    await service.scribeTurnEnded(scribe);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent()).toBe(resent + 1);
    expect(injected.at(-1)!.text).toContain("q-2");
  });

  it("waits while paused, and Update now goes through anyway", async () => {
    const { service, injected, store } = await setupService();
    await enable(service, store, "leader");
    store.setScribePaused("leader", true);
    injected.length = 0;
    const { topic } = store.assign({
      questId: "q-1",
      space: "Acme",
      name: "T7 run",
      by: "agent",
      byAgent: false,
      leaderId: "leader",
    });
    expect(await service.deliver("leader")).toBe("paused");
    expect(await service.requestUpdate("leader", topic.id)).toBe("sent");
    expect(injected).toHaveLength(1);
    expect(injected[0].text).toContain('The user asked to update now: "T7 run"');
  });

  it("reports what the Scribe is doing: initializing, updating, waiting, up to date", async () => {
    const { service, store, quests, busy } = await setupService();
    quests.push(
      { questId: "q-91", title: "A", createdAt: NOW, leaderSessionId: "leader", status: "done" },
      { questId: "q-92", title: "B", createdAt: NOW, leaderSessionId: "leader", status: "done" },
    );
    expect((await service.activity("leader")).state).toBe("off");
    await enable(service, store, "leader");
    store.assign({ questId: "q-91", space: "Acme", name: "Runs", by: "agent", byAgent: true, leaderId: "leader" });
    expect(await service.activity("leader")).toMatchObject({
      state: "initializing",
      text: "Sorting recent work into topics: 1 of 2 quests",
      sessionId: "scribe-leader-1",
    });
    store.assign({ questId: "q-92", space: "Acme", name: "Runs", by: "agent", byAgent: false, leaderId: "leader" });
    writePage(store, "Runs");
    await service.scribeTurnEnded("scribe-leader-1");
    busy.add("scribe-leader-1");
    expect((await service.activity("leader")).text).toBe("Updating Runs…");
    busy.clear();
    store.addEvent(store.findByName("Acme", "Runs")!.id, {
      at: Date.now() + 1,
      kind: "message",
      leaderId: "leader",
      text: "x",
    });
    await service.scribeTurnEnded("scribe-leader-1");
    expect(await service.activity("leader")).toMatchObject({ state: "waiting", pending: 1 });
    vi.advanceTimersByTime(10);
    writePage(store, "Runs");
    await service.scribeTurnEnded("scribe-leader-1");
    expect(await service.activity("leader")).toMatchObject({ state: "idle", text: "Up to date" });
  });

  it("reads a comment-only message's words from its comments, for events and the quote check", async () => {
    // A user can answer only with comments on passages; the message's own content is then empty.
    const message = {
      ...userMessage("", "q-2713", NOW),
      annotations: [{ id: "a1", selectedText: "ready to launch", comment: "Okay, let's launch it once merged." }],
    } as unknown as BrowserIncomingMessage;
    expect(historyMessageText(message)).toContain("[comment 1] Okay, let's launch it once merged.");

    const { service, store, leader } = await setupService();
    await enable(service, store, "leader");
    store.assign({ questId: "q-2713", space: "Acme", name: "T7 run", by: "agent", byAgent: false, leaderId: "leader" });
    leader.messageHistory.push(message);
    service.sessionSaved("leader");
    const topic = store.findByName("Acme", "T7 run")!;
    expect(store.pendingEvents(topic.id, "leader").at(-1)?.text).toContain("Okay, let's launch it once merged.");
  });

  it("counts the leader's message in a thread it opened as the thread's activity", async () => {
    // The leader writes first in a thread it opened, so the thread must not read "not sent".
    const { service, store, leader } = await setupService();
    await enable(service, store, "leader");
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

  it("checks that quoted decisions appear in the messages they link to", async () => {
    const { service, messages } = await setupService();
    messages.set("7:12", "Ok — keep 0.02, launch now. And   redo the plots");
    const page = [
      '- Oct 21 · "Keep 0.02, launch now" ([message](session:7:12)), and "redo the plots" ([message](session:7:12)).',
      '- Oct 22 · "Use 0.05 instead" ([message](session:7:12)).',
      '- Oct 23 · "Anything at all" ([message](session:7:99)) is not checked: that message cannot be read.',
      '- "keep 0.02 … the plots" ([message](session:7:12)) joins parts with an ellipsis.',
    ].join("\n");
    expect(service.checkQuotes(page)).toEqual(['"Use 0.05 instead" is not in message session:7:12']);
  });
});
