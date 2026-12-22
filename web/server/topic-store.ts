import { rememberThreadNumbers, topicHandle, topicIdOfViewKey } from "../shared/topic-thread-key.js";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ScribeCarryOver } from "./assistant-store.js";
import type { ThreadArtifact, ThreadSummary, TopicNameSource } from "../shared/leader-threads.js";

/**
 * The leaders' threads on disk (`topics.json` beside the artifact library). Each thread is stored as
 * a record of the Library topics quests were once filed under, which share its addressing (a
 * `topic:<handle>` key). Topics are no longer kept: their records, pages and events stay in the file
 * as they were, read only to keep old topic conversations opening, and every write keeps them.
 * Writes are whole-file and atomic, chained in order.
 */

/** A leader's cursor alone is written at most this often; see `setCursor`. */
const CURSOR_WRITE_INTERVAL_MS = 60_000;

/**
 * A stored record: a thread (with `thread`), or a Library topic quests were once filed under. Only
 * what threads and old topic conversations read is typed; a topic's page, events and other retired
 * parts stay in the file untouched.
 */
interface StoredTopic {
  id: string;
  space: string;
  name: string;
  nameSource: TopicNameSource;
  aliases: string[];
  createdAt: number;
  updatedAt: number;
  /** Set when merged or folded into another topic; such a topic is hidden. */
  mergedInto?: string;
  /** Set on a thread (New thread, `takode thread new`), which is stored like a topic but is not one. */
  thread?: StoredThread;
}

interface StoredThread {
  leaderId: string;
  /** Its short address's number (`t-17`): global, in the order threads started. */
  number?: number;
  /** The leader opened it itself, for something it proposes or asks; else the user did. */
  startedBy?: "leader";
  startedFrom?: string;
  /** The Library artifact it is about, when started from that artifact's view. */
  artifact?: ThreadArtifact;
  /** The topic it is filed under. */
  topicId?: string;
  settledAt?: number;
  /** When a message was last written in it (its own events are not kept). */
  lastMessageAt?: number;
  /** The user's first message, shortened: what the thread is about, for filing it. */
  firstMessage?: string;
  /** When its leader's Scribe was asked to file it, after it settled under no topic (retired). */
  sortAskedAt?: number;
  /**
   * The quest whose thread it became: its whole request was handed off to that quest, so the chat
   * and the quest are one conversation from then on (its messages are attached to the quest).
   */
  quest?: string;
  /** The earlier thread it was joined onto (see `ThreadSummary.joinedInto`). */
  joinedInto?: string;
  /** The quest or thread it was joined onto by the assistant (for Undo; a handoff is not undone). */
  joinedBy?: string;
  /**
   * When the assistant was asked whether it continues an earlier conversation: once it
   * settled, when where its request went is known. (Before Nov 1 2026 this was also the naming ask.)
   */
  joinCheckedAt?: number;
  /** When the assistant was asked to name it, as soon as the user started it. */
  nameAskedAt?: number;
  /**
   * The conversation the assistant moved it out of after joining it there by mistake: its next join
   * says so, so the user sees the move.
   */
  movedFrom?: string;
}

/** The file's state; parts of retired features (pages, changes, suggestions) are kept but not read. */
interface TopicState {
  version: 1;
  topics: Record<string, StoredTopic>;
  /** Which topic each quest was filed under, for old topic conversations. */
  questTopics: Record<string, string>;
  /** Retired with topics-off mode: leaders the user had turned topics off for. Dropped on load. */
  disabledLeaders?: Record<string, number>;
  /** Retired with topics-off mode: when topics became on by default. Dropped on load. */
  onByDefaultSince?: number;
  /** Per leader: its retired Scribe (`scribeCarryOver`). */
  scribes?: Record<string, StoredScribe>;
  /** Per leader: history messages already read for thread activity. */
  cursors: Record<string, number>;
  /** The number the next thread gets (`t-N`). */
  nextThreadNumber?: number;
}

/**
 * What a leader's retired Scribe kept (it wrote the topic pages until the assistant replaced it). Only
 * the parts the assistant carries on are read (`scribeCarryOver`); the rest stays as it was saved.
 */
interface StoredScribe {
  instructions?: ScribeCarryOver["instructions"];
  homeLines?: ScribeCarryOver["homeLines"];
  resultsToLine?: ScribeCarryOver["resultsToLine"];
  linedResults?: ScribeCarryOver["linedResults"];
}

/** New threads younger than this are checked for continuing an earlier conversation. */
const JOIN_CHECK_WINDOW_MS = 2 * 24 * 60 * 60_000;

export class TopicStoreError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 404 | 409 = 400,
  ) {
    super(message);
  }
}

export class TopicStore {
  private state: TopicState | null = null;
  /** Topic ID by thread handle, built on first use and dropped whenever a topic is added or removed. */
  private handleIds: Map<string, string> | null = null;
  private writeChain: Promise<void> = Promise.resolve();
  private dirty = false;
  private cursorsChanged = false;
  private lastWriteAt = 0;
  /** Told whenever one of a leader's threads changes, so an open Threads menu updates at once. */
  onThreadChange?: (leaderId: string) => void;

  constructor(
    readonly root: string,
    private readonly now: () => number = Date.now,
  ) {}

  async load(): Promise<void> {
    if (this.state) return;
    try {
      const parsed = JSON.parse(await readFile(join(this.root, "topics.json"), "utf-8")) as TopicState;
      if (parsed?.version !== 1 || typeof parsed.topics !== "object") throw new Error("unknown topics format");
      this.state = parsed;
      this.handleIds = null;
      this.upgradeState(parsed);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
        console.error("[leader-threads] Unreadable threads file, keeping it aside:", error);
        await rename(join(this.root, "topics.json"), join(this.root, `topics.unreadable-${this.now()}.json`)).catch(
          () => {},
        );
      }
      this.handleIds = null;
      this.state = { version: 1, topics: {}, questTopics: {}, cursors: {} };
    }
  }

  get loaded(): boolean {
    return this.state !== null;
  }

  /**
   * Brings a saved store from an older version up to date, so nothing reads a missing part:
   * containers added since are created, threads get their numbers, and what retired features left
   * is dropped: the opt-outs of topics-off mode and the Scribe's order for the leader's overview.
   */
  private upgradeState(state: TopicState): void {
    state.questTopics ??= {};
    state.cursors ??= {};
    for (const topic of Object.values(state.topics)) topic.aliases ??= [];
    if (state.disabledLeaders || state.onByDefaultSince) {
      delete state.disabledLeaders;
      delete state.onByDefaultSince;
      this.dirty = true;
    }
    this.numberThreads(state);
    // Retired with the leader's overview: the Scribe's order for it.
    for (const scribe of Object.values(state.scribes ?? {}) as Array<Record<string, unknown>>) {
      if (!("overviewOrder" in scribe)) continue;
      delete scribe.overviewOrder;
      this.dirty = true;
    }
  }

  // ─── Retired Scribes ──────────────────────────────────────────────────────

  /**
   * What each leader's retired Scribe left that the assistant carries on (the user's instructions
   * saved for it, its results not sent yet and the lines it wrote), read once when the assistant
   * first starts. The records stay as they are.
   */
  scribeCarryOver(): Record<string, ScribeCarryOver> {
    return Object.fromEntries(
      Object.entries(this.s().scribes ?? {}).map(([leaderId, scribe]) => [
        leaderId,
        {
          ...(scribe.instructions ? { instructions: scribe.instructions } : {}),
          ...(scribe.resultsToLine ? { resultsToLine: scribe.resultsToLine } : {}),
          ...(scribe.linedResults ? { linedResults: scribe.linedResults } : {}),
          ...(scribe.homeLines ? { homeLines: scribe.homeLines } : {}),
        },
      ]),
    );
  }

  cursorFor(leaderId: string): number | undefined {
    return this.s().cursors[leaderId];
  }

  setCursor(leaderId: string, count: number): void {
    if (this.s().cursors[leaderId] === count) return;
    this.s().cursors[leaderId] = count;
    // The cursor moves with every save of a leader, and writing the whole topics file (over a
    // megabyte) each time kept the server busy. A message that records an event marks the store
    // changed, so the cursor written with it covers it; re-reading the other messages after a
    // restart records nothing, so a cursor change alone is written at most once a minute.
    this.cursorsChanged = true;
  }

  // ─── Threads (and the topics quests were once filed under) ────────────────

  topicOfQuest(questId: string): StoredTopic | undefined {
    const id = this.s().questTopics[questId];
    return id ? this.live(id) : undefined;
  }

  questsOf(topicId: string): string[] {
    return Object.entries(this.s().questTopics)
      .filter(([, id]) => id === topicId)
      .map(([questId]) => questId);
  }

  /**
   * Gives every thread without one its number (`t-N`), in the order threads started, after the
   * numbers already given, and makes them known to address resolution.
   */
  private numberThreads(state: TopicState): void {
    const threads = Object.values(state.topics).filter((topic) => topic.thread);
    let next = Math.max(state.nextThreadNumber ?? 1, ...threads.map((topic) => (topic.thread!.number ?? 0) + 1));
    const unnumbered = threads
      .filter((topic) => topic.thread!.number === undefined)
      .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
    for (const topic of unnumbered) topic.thread!.number = next++;
    if (unnumbered.length || state.nextThreadNumber !== next) this.dirty = true;
    state.nextThreadNumber = next;
    rememberThreadNumbers(threads.map((topic) => [topic.thread!.number!, topic.id] as const));
  }

  /**
   * Starts a thread the user opened with New thread: a lightweight conversation of the leader's
   * space, named after its first words until the leader names it. It is not a topic.
   */
  startThread(input: {
    space: string;
    name: string;
    leaderId: string;
    startedFrom?: string;
    firstMessage?: string;
    startedBy?: "leader";
    artifact?: ThreadArtifact;
  }): ThreadSummary {
    const topic = this.createTopic(input.space, cleanName(input.name), "agent");
    const firstMessage = input.firstMessage?.trim().slice(0, 400);
    const state = this.s();
    const number = state.nextThreadNumber ?? 1;
    state.nextThreadNumber = number + 1;
    rememberThreadNumbers([[number, topic.id]]);
    topic.thread = {
      leaderId: input.leaderId,
      number,
      ...(input.startedBy ? { startedBy: input.startedBy } : {}),
      ...(input.startedFrom ? { startedFrom: input.startedFrom } : {}),
      ...(input.artifact ? { artifact: { id: input.artifact.id, title: input.artifact.title } } : {}),
      ...(firstMessage ? { firstMessage } : {}),
    };
    this.dirty = true;
    this.onThreadChange?.(input.leaderId);
    return this.threadSummary(topic);
  }

  /**
   * Someone wrote in a thread: its newest activity. The user writing makes a thread they had read
   * (settled) active again; the leader writing (in a thread it opened, say) doesn't.
   */
  threadWritten(threadId: string, at: number, byUser = false): void {
    const thread = this.thread(threadId)?.thread;
    if (!thread) return;
    const reopens = byUser && thread.settledAt !== undefined;
    if ((thread.lastMessageAt ?? 0) >= at && !reopens) return;
    thread.lastMessageAt = Math.max(thread.lastMessageAt ?? 0, at);
    if (byUser) delete thread.settledAt;
    this.dirty = true;
    this.onThreadChange?.(thread.leaderId);
  }

  /** Every leader's threads, newest activity first. */
  allThreads(): ThreadSummary[] {
    return Object.values(this.s().topics)
      .filter((topic) => topic.thread && !topic.mergedInto)
      .map((topic) => this.threadSummary(topic))
      .sort((a, b) => b.activityAt - a.activityAt);
  }

  /** The threads of this leader (the user's and its own), newest activity first. */
  threadsOf(leaderId: string): ThreadSummary[] {
    return Object.values(this.s().topics)
      .filter((topic) => topic.thread?.leaderId === leaderId && !topic.mergedInto)
      .map((topic) => this.threadSummary(topic))
      .sort((a, b) => b.activityAt - a.activityAt);
  }

  /** A thread by ID or handle (also `topic:<handle>`); undefined for topics and unknown refs. */
  thread(ref: string): StoredTopic | undefined {
    // A thread number (`t-17`) or key (`topic:<handle>`), else an ID or handle.
    const id = this.idOfHandle(topicIdOfViewKey(ref) ?? topicHandle(ref));
    const topic = id ? this.s().topics[id] : undefined;
    return topic?.thread ? topic : undefined;
  }

  /**
   * Removes a thread whose first message never arrived (its send failed). A thread anyone wrote
   * in is a conversation and stays.
   */
  removeThread(threadKey: string): void {
    const thread = this.thread(threadKey);
    if (!thread?.thread) throw new TopicStoreError("Thread not found.", 404);
    if (thread.thread.lastMessageAt !== undefined)
      throw new TopicStoreError("Only a thread with no messages can be removed.", 409);
    delete this.s().topics[thread.id];
    this.handleIds = null;
    this.dirty = true;
    this.onThreadChange?.(thread.thread.leaderId);
  }

  /**
   * A side chat whose whole request was handed off to a quest becomes that quest's thread: it
   * leaves the thread lists, and its views show the quest. Returns false when it isn't a thread or
   * already became one quest's thread (a chat is one quest's conversation, not several).
   */
  threadBecomesQuest(threadKey: string, questId: string): boolean {
    const thread = this.thread(threadKey);
    if (!thread?.thread || thread.thread.quest) return false;
    thread.thread.quest = questId;
    this.dirty = true;
    this.onThreadChange?.(thread.thread.leaderId);
    return true;
  }

  /** The threads that became a quest's thread (handed off or joined onto it): their messages read there. */
  threadsOfQuest(questId: string): StoredTopic[] {
    const quest = questId.toLowerCase();
    return Object.values(this.s().topics).filter((topic) => topic.thread?.quest?.toLowerCase() === quest);
  }

  /** The threads joined onto a thread (by its ID): their messages read in its conversation. */
  threadsJoinedInto(threadId: string): StoredTopic[] {
    const key = `topic:${topicHandle(threadId)}`;
    return Object.values(this.s().topics).filter((topic) => topic.thread?.joinedInto === key);
  }

  /**
   * The leader's Scribe joined a thread onto the earlier conversation it continues: a quest's
   * thread (the thread becomes that quest's, as after a handoff) or another thread of the same
   * leader, which becomes active again. The thread leaves the lists; its messages read after the
   * earlier ones. Throws when the join can't be made.
   */
  joinThread(threadKey: string, intoKey: string): ThreadSummary {
    const thread = this.thread(threadKey);
    if (!thread?.thread) throw new TopicStoreError(`${threadKey} is not a thread.`, 404);
    const own = thread.thread;
    if (own.quest || own.joinedInto)
      throw new TopicStoreError(`${threadKey} is already part of ${own.quest ?? own.joinedInto}.`, 409);
    if (/^q-\d+$/.test(intoKey)) {
      own.quest = intoKey;
    } else {
      const into = this.thread(intoKey);
      if (!into?.thread || into.id === thread.id) throw new TopicStoreError(`${intoKey} is not another thread.`, 404);
      if (into.thread.leaderId !== own.leaderId)
        throw new TopicStoreError("A thread joins another thread of the same leader.", 409);
      if (into.thread.quest || into.thread.joinedInto) {
        throw new TopicStoreError(
          `${intoKey} is part of ${into.thread.quest ?? into.thread.joinedInto} now: join onto that instead.`,
          409,
        );
      }
      own.joinedInto = `topic:${topicHandle(into.id)}`;
      // The earlier thread carries on: it is active again, at the newer thread's latest activity.
      delete into.thread.settledAt;
      into.thread.lastMessageAt = Math.max(into.thread.lastMessageAt ?? 0, own.lastMessageAt ?? this.now());
    }
    own.joinedBy = own.quest ?? own.joinedInto;
    this.dirty = true;
    this.onThreadChange?.(own.leaderId);
    return this.threadSummary(thread);
  }

  /**
   * Undoes a join the Scribe made; returns where the thread had been joined, or throws. `byScribe`:
   * the Scribe itself undid a wrong join, so a join it makes next says where the thread came from.
   */
  unjoinThread(threadKey: string, byAssistant = false): { thread: ThreadSummary; from: string } {
    const thread = this.thread(threadKey);
    const own = thread?.thread;
    if (!thread || !own?.joinedBy) throw new TopicStoreError(`${threadKey} was not joined onto another conversation.`);
    const from = own.joinedBy;
    delete own.quest;
    delete own.joinedInto;
    delete own.joinedBy;
    if (byAssistant) own.movedFrom = from;
    else delete own.movedFrom;
    this.dirty = true;
    this.onThreadChange?.(own.leaderId);
    return { thread: this.threadSummary(thread), from };
  }

  /**
   * Threads the user just started, still called by their first words, that the assistant wasn't asked
   * to name yet: it names them at once, since the leader is answering. Recent ones only.
   */
  threadsToName(leaderId: string): Array<ThreadSummary & { firstMessage?: string }> {
    return this.recentUserThreads(leaderId)
      .filter((topic) => topic.aliases.length === 0 && !topic.thread!.nameAskedAt && !topic.thread!.joinCheckedAt)
      .map((topic) => this.withFirstMessage(topic));
  }

  /**
   * Threads to ask the assistant about: does each continue an earlier conversation? Only once a
   * thread settled (the user read its leader's answer), when where its request went is known (a
   * request handed off to a quest makes the thread that quest's, so it isn't asked about at all).
   * Joining isn't urgent, unlike naming (Jiayi, Nov 1: a join made while the leader was still
   * filing the request put a thread into the quest it was opened from, not the one it went to).
   */
  threadsToCheckForJoin(leaderId: string): Array<ThreadSummary & { firstMessage?: string }> {
    return this.recentUserThreads(leaderId)
      .filter((topic) => topic.thread!.settledAt && !topic.thread!.joinCheckedAt)
      .map((topic) => this.withFirstMessage(topic));
  }

  /** Where the assistant moved a thread out of before this join (see `StoredThread.movedFrom`), once. */
  takeMovedFrom(threadKey: string): string | undefined {
    const own = this.thread(threadKey)?.thread;
    const movedFrom = own?.movedFrom;
    if (own && movedFrom) {
      delete own.movedFrom;
      this.dirty = true;
    }
    return movedFrom;
  }

  /** Records that the assistant was asked to name these threads. */
  markThreadsNameAsked(threadIds: readonly string[]): void {
    this.markThreads(threadIds, (thread) => (thread.nameAskedAt = this.now()));
  }

  /** A message that asked about these threads was given up: they are asked about again. */
  unmarkThreadsAsked(threadIds: readonly string[], what: "name" | "join"): void {
    this.markThreads(threadIds, (thread) => {
      if (what === "name") delete thread.nameAskedAt;
      else delete thread.joinCheckedAt;
    });
  }

  /** Records that the assistant was asked whether these threads continue earlier conversations. */
  markThreadsJoinChecked(threadIds: readonly string[]): void {
    this.markThreads(threadIds, (thread) => (thread.joinCheckedAt = this.now()));
  }

  /** A leader's recent threads the user started that are conversations of their own. */
  private recentUserThreads(leaderId: string): StoredTopic[] {
    const since = this.now() - JOIN_CHECK_WINDOW_MS;
    return Object.values(this.s().topics).filter(
      (topic) =>
        topic.thread?.leaderId === leaderId &&
        !topic.mergedInto &&
        topic.thread.startedBy !== "leader" &&
        !topic.thread.quest &&
        !topic.thread.joinedInto &&
        topic.thread.lastMessageAt !== undefined &&
        topic.createdAt >= since,
    );
  }

  private withFirstMessage(topic: StoredTopic): ThreadSummary & { firstMessage?: string } {
    return {
      ...this.threadSummary(topic),
      ...(topic.thread?.firstMessage ? { firstMessage: topic.thread.firstMessage } : {}),
    };
  }

  private markThreads(threadIds: readonly string[], mark: (thread: StoredThread) => void): void {
    for (const id of threadIds) {
      const thread = this.s().topics[id]?.thread;
      if (thread) mark(thread);
    }
    if (threadIds.length) this.dirty = true;
  }

  /**
   * You read a thread's last answer: it settles (leaves Active), and the assistant may then check
   * whether it continues an earlier conversation. Returns the thread when this settled it.
   */
  settleThread(threadKey: string): ThreadSummary | null {
    const thread = this.thread(threadKey);
    if (!thread?.thread || thread.thread.settledAt) return null;
    thread.thread.settledAt = this.now();
    this.dirty = true;
    this.onThreadChange?.(thread.thread.leaderId);
    return this.threadSummary(thread);
  }

  /** The threads filed under a topic. */
  threadsUnder(topicId: string): StoredTopic[] {
    return Object.values(this.s().topics).filter(
      (topic) =>
        topic.thread?.topicId === topicId && !topic.mergedInto && !topic.thread.quest && !topic.thread.joinedInto,
    );
  }

  private threadSummary(topic: StoredTopic): ThreadSummary {
    const thread = topic.thread!;
    return {
      id: topic.id,
      key: `topic:${topicHandle(topic.id)}`,
      ...(thread.number !== undefined ? { number: thread.number, address: `t-${thread.number}` } : {}),
      name: topic.name,
      leaderId: thread.leaderId,
      ...(thread.startedBy ? { startedBy: thread.startedBy } : {}),
      ...(thread.startedFrom ? { startedFrom: thread.startedFrom } : {}),
      ...(thread.artifact ? { artifact: thread.artifact } : {}),
      createdAt: topic.createdAt,
      activityAt: thread.lastMessageAt ?? topic.createdAt,
      ...(thread.settledAt ? { settledAt: thread.settledAt } : {}),
      ...(thread.lastMessageAt === undefined ? { empty: true } : {}),
      ...(thread.quest ? { quest: thread.quest } : {}),
      ...(thread.joinedInto ? { joinedInto: thread.joinedInto } : {}),
    };
  }

  /**
   * Renames a thread; a name the user chose is never changed by an agent. The name it had is kept
   * as an alias: a thread with none still has its first words for a name (`threadsToName`).
   */
  rename(threadId: string, name: string, by: TopicNameSource, byAgent: boolean): ThreadSummary {
    const topic = this.thread(threadId);
    if (!topic) throw new TopicStoreError("Thread not found.", 404);
    const clean = cleanName(name);
    if (byAgent && topic.nameSource === "user") {
      throw new TopicStoreError(`"${topic.name}" was named by the user; it keeps that name.`, 403);
    }
    if (topic.name === clean) return this.threadSummary(topic);
    if (!topic.aliases.includes(topic.name)) topic.aliases.push(topic.name);
    topic.aliases = topic.aliases.filter((alias) => normalizeName(alias) !== normalizeName(clean));
    topic.name = clean;
    topic.nameSource = by;
    topic.updatedAt = this.now();
    this.dirty = true;
    this.onThreadChange?.(topic.thread!.leaderId);
    return this.threadSummary(topic);
  }

  // ─── Reads ────────────────────────────────────────────────────────────────

  /**
   * The live topic a thread handle names (`topic-thread-key.ts`): the topic whose ID starts with it,
   * or the topic it was merged into.
   */
  resolveHandle(handle: string): StoredTopic | undefined {
    const id = this.idOfHandle(topicHandle(handle));
    return id ? this.live(id) : undefined;
  }

  /** The handles whose threads a live topic's conversation shows: its own and those merged into it. */
  handlesOf(topicId: string): string[] {
    return Object.values(this.s().topics)
      .filter((topic) => this.live(topic.id)?.id === topicId)
      .map((topic) => topicHandle(topic.id));
  }

  flush(): Promise<void> {
    if (!this.state) return this.writeChain;
    const cursorsDue = this.cursorsChanged && this.now() - this.lastWriteAt >= CURSOR_WRITE_INTERVAL_MS;
    if (!this.dirty && !cursorsDue) return this.writeChain;
    this.dirty = false;
    this.cursorsChanged = false;
    this.lastWriteAt = this.now();
    const json = JSON.stringify(this.state);
    this.writeChain = this.writeChain
      .then(async () => {
        await mkdir(this.root, { recursive: true });
        const tempPath = join(this.root, "topics.json.tmp");
        await writeFile(tempPath, json, "utf-8");
        await rename(tempPath, join(this.root, "topics.json"));
      })
      .catch((error) => console.error("[leader-threads] Failed to write threads:", error));
    return this.writeChain;
  }

  private createTopic(space: string, name: string, by: TopicNameSource): StoredTopic {
    const now = this.now();
    // A topic's thread is named by the first 8 hex digits of its ID, so they must be unique.
    const taken = new Set(Object.keys(this.s().topics).map(topicHandle));
    let id = randomUUID();
    while (taken.has(topicHandle(id))) id = randomUUID();
    const topic: StoredTopic = {
      id,
      space,
      name,
      nameSource: by,
      aliases: [],
      createdAt: now,
      updatedAt: now,
    };
    this.s().topics[topic.id] = topic;
    this.handleIds = null;
    return topic;
  }

  /**
   * The ID of the first stored topic with this handle. Leader projections resolve a thread key once
   * per message and notification on every recompute, so this must not scan every topic.
   */
  private idOfHandle(handle: string): string | undefined {
    if (!this.handleIds) {
      this.handleIds = new Map();
      for (const id of Object.keys(this.s().topics)) {
        const key = topicHandle(id);
        if (!this.handleIds.has(key)) this.handleIds.set(key, id);
      }
    }
    return this.handleIds.get(handle);
  }

  private live(id: string): StoredTopic | undefined {
    let topic = this.s().topics[id];
    // A merged topic's quests and links lead to the topic it went into.
    for (let hops = 0; topic?.mergedInto && hops < 10; hops += 1) topic = this.s().topics[topic.mergedInto];
    return topic && !topic.mergedInto ? topic : undefined;
  }

  private require(id: string): StoredTopic {
    const topic = this.live(id);
    if (!topic) throw new TopicStoreError("Topic not found.", 404);
    return topic;
  }

  private s(): TopicState {
    if (!this.state) throw new Error("Topic store is not loaded");
    return this.state;
  }
}

function cleanName(name: string): string {
  const clean = name.replace(/\s+/g, " ").trim().slice(0, 80);
  if (!clean) throw new TopicStoreError("A topic needs a name.");
  return clean;
}

function normalizeName(name: string): string {
  return name.toLowerCase().replace(/\s+/g, " ").trim();
}
