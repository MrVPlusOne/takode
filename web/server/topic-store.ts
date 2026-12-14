import { stripInlineMarkdown } from "../shared/markdown-plain-text.js";
import {
  isThreadNumberKey,
  normalizeTopicKey,
  rememberThreadNumbers,
  topicHandle,
  topicIdOfViewKey,
} from "../shared/topic-thread-key.js";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  TOPIC_TENTATIVE_MS,
  type QuestTopicMap,
  type TopicChange,
  type TopicDetail,
  type TopicEvent,
  type TopicNameSource,
  type TopicRenameSuggestion,
  type TopicSummary,
  type ThreadSummary,
  type TopicThreadRef,
  type ThreadArtifact,
} from "../shared/library-topics.js";

/**
 * Library topics on disk (`topics.json` beside the artifact library): topics per session space,
 * which topic each quest is filed under, each topic's page and the events since it was written,
 * and per leader: the switch, its Scribe (session, pause, the user's instructions, spend
 * of replaced Scribes) and how far each page covers its activity. Also the change list whose entries can be undone, and
 * rename suggestions waiting for the user. Writes are whole-file and atomic, chained in order.
 */

const MAX_EVENTS_PER_TOPIC = 200;
/** A leader's cursor alone is written at most this often; see `setCursor`. */
const CURSOR_WRITE_INTERVAL_MS = 60_000;
const MAX_CHANGES = 300;
const MAX_QUESTS_TOLD = 500;
/** Where a topic stands: at most this many lines, each at most this long (links count as their text). */
const STANDS_LINES_MAX = 3;
const STANDS_LINE_MAX = 110;
/** How long the panel offers a change to undo before it goes away on its own. */
export const CHANGE_SHOWN_MS = 24 * 60 * 60 * 1000;

interface StoredTopic {
  id: string;
  space: string;
  name: string;
  nameSource: TopicNameSource;
  aliases: string[];
  createdAt: number;
  updatedAt: number;
  page: string | null;
  /** Newest event any page write covered (for display); see `coveredThrough` per leader. */
  upToDateAt: number | null;
  writtenAt: number | null;
  /** When a Scribe last confirmed the page needs no change (`write-page --unchanged`). */
  checkedAt?: number;
  /** Per leader: the page covers that leader's events up to this time. */
  coveredThrough?: Record<string, number>;
  /** Bumped by each page write, so a Scribe that read an older page cannot overwrite a newer one. */
  pageRevision?: number;
  events: TopicEvent[];
  /**
   * Per leader: where the topic stands, in one to three short lines its Scribe rewrites on every
   * update (it replaced the Now lists, which went stale and asked the user to tick them off).
   */
  stands?: Record<string, { lines: string[]; at: number }>;
  /**
   * Retired: the Now entries Scribes kept before. Each leader's Scribe reads its own once to fold
   * what is still open into its first "where it stands", which drops them.
   */
  now?: LegacyNowEntry[];
  /** The user's lasting requests for this page (sections to keep, what to show). */
  instructions?: { text: string; updatedAt: number };
  /** Set when merged or folded into another topic; such a topic is hidden. */
  mergedInto?: string;
  /** A leader started it (filing a quest under a new name): that leader's Scribe checks it is distinct enough. */
  reviewFor?: string;
  /**
   * The local images the page shows, by the path it uses: the modification time last reported to
   * Scribes (or found when first checked). A later time means the picture was redrawn since.
   */
  pictures?: Record<string, number>;
  /** Per folder of those images: images in it changed up to this time were already offered to Scribes. */
  pictureFolders?: Record<string, number>;
  /**
   * Set on a thread the user started (New thread), which is stored like a topic for its thread
   * plumbing but is not one: never listed or paged as a topic, never matched by name.
   */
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
  /** When its leader's Scribe was asked to file it, after it settled under no topic. */
  sortAskedAt?: number;
  /**
   * The quest whose thread it became: its whole request was handed off to that quest, so the chat
   * and the quest are one conversation from then on (its messages are attached to the quest).
   */
  quest?: string;
  /** The earlier thread it was joined onto (see `ThreadSummary.joinedInto`). */
  joinedInto?: string;
  /** The quest or thread it was joined onto by the Scribe (for Undo; a handoff is not undone). */
  joinedBy?: string;
  /**
   * When its leader's Scribe was asked whether it continues an earlier conversation: once it
   * settled, when where its request went is known. (Before Nov 1 2026 this was also the naming ask.)
   */
  joinCheckedAt?: number;
  /** When its leader's Scribe was asked to name it, as soon as the user started it. */
  nameAskedAt?: number;
  /**
   * The conversation the Scribe moved it out of after joining it there by mistake: its next join
   * says so, so the user sees the move.
   */
  movedFrom?: string;
}

interface LegacyNowEntry {
  group: string;
  who?: string;
  text: string;
  leaderId?: string;
  doneAt?: number;
}

type Undo =
  | { kind: "rename"; topicId: string; name: string; nameSource: TopicNameSource }
  | { kind: "merge"; from: StoredTopic; intoId: string; intoAliases: string[]; questIds: string[] }
  | { kind: "move"; questId: string; fromTopicId: string | null; createdTopicId?: string }
  /** Quests moved together under one topic: one change, one Undo. */
  | {
      kind: "moves";
      toTopicId: string;
      moves: Array<{ questId: string; fromTopicId: string | null }>;
      createdTopicId?: string;
    };

interface StoredChange extends TopicChange {
  undo: Undo;
  /** The user put it out of the panel without undoing it. */
  dismissed?: boolean;
}

interface StoredSuggestion {
  id: string;
  topicId: string;
  name: string;
  reason?: string;
  leaderId?: string;
  at: number;
  status: "pending" | "accepted" | "dismissed";
}

interface TopicState {
  version: 1;
  topics: Record<string, StoredTopic>;
  questTopics: Record<string, string>;
  /** The leaders whose topics have started: every leader's do; its Scribe initializes once. */
  enabledLeaders: Record<string, { enabledAt: number; initializedAt?: number }>;
  /** Retired with topics-off mode: leaders the user had turned topics off for. Dropped on load. */
  disabledLeaders?: Record<string, number>;
  /** Retired with topics-off mode: when topics became on by default. Dropped on load. */
  onByDefaultSince?: number;
  /** Retired: dismissals of the hint that offered topics while they were opt-in. Not read. */
  hintDismissed?: Record<string, number>;
  /** Per leader: its Scribe. */
  scribes?: Record<string, StoredScribe>;
  /** Sequence number of the newest event, so a Scribe is sent each event exactly once. */
  eventSeq?: number;
  /** Retired design: one hidden page writer per space. Read once at startup to archive them. */
  writers?: Record<string, string>;
  suggestions?: StoredSuggestion[];
  /** Per leader: history messages already read for events. */
  cursors: Record<string, number>;
  /** Per quest under a topic: its ticked checks and feedback entries already turned into events. */
  questMarks?: Record<string, QuestMark>;
  changes: StoredChange[];
  /** The number the next thread gets (`t-N`). */
  nextThreadNumber?: number;
}

/** A leader's Scribe: the worker in its herd that keeps its topic pages, and how the user set it. */
interface StoredScribe {
  sessionId?: string;
  paused?: boolean;
  /** The user's lasting instructions for the leader's topics and pages. */
  instructions?: ScribeInstructions;
  /** Events up to this sequence number were sent to the Scribe. */
  deliveredSeq?: number;
  /** Quests with no topic the Scribe was already told about (newest last, capped). */
  questsTold?: string[];
  /** Save time of the instructions this Scribe session was sent. */
  instructionsSentAt?: number;
  /** The page format the Scribe last wrote its pages in (it is asked once to rewrite older ones). */
  pageFormat?: number;
  /**
   * How many topics the leader had when its Scribe was last asked to merge some (over the target).
   * It is asked again only once the count grows past that, so a Scribe that found nothing to merge
   * isn't asked on every update; back under the target, it is cleared.
   */
  consolidationAskedAt?: number;
  /** The user's messages to other leaders up to this time were sent to the Scribe. */
  elsewhereSeen?: number;
  /** Loose-ends messages to the leader today, so a Scribe can't flood it. */
  looseEnds?: { day: string; count: number };
  /**
   * The Scribe's line of news per quest or thread for the leader's Home (`q-N` / `topic:<handle>`
   * to its newest line), newest kept; see `setHomeLines`.
   */
  homeLines?: Record<string, HomeLineRecord>;
  /**
   * Threads with new results the Scribe hasn't been sent yet (`q-N` / `topic:<handle>` to its
   * results, oldest first), cleared once a message carries them. Saved before Dec 14, 2026 as the
   * newest result alone.
   */
  resultsToLine?: Record<string, PendingResult[] | PendingResult>;
  /**
   * When the result each thread's line was last asked for arrived, until the Scribe writes that
   * line, which is then about it (`HomeLineRecord.about`).
   */
  linedResults?: Record<string, number>;
}

/** What of a quest was already reported to Scribes: ticked checks (by text) and feedback count. */
export interface QuestMark {
  checked: string[];
  feedback: number;
}

/** A Scribe's line of news for one quest or thread. */
export interface HomeLineRecord {
  text: string;
  /** When the Scribe wrote it. */
  at: number;
  /**
   * When the result it was asked to tell arrived; a line the Scribe wrote unasked has none. A line
   * written after the leader's newer Waiting status may still be about an older result.
   */
  about?: number;
}

export interface ScribeInstructions {
  text: string;
  updatedAt: number;
}

/** A result in one of a leader's threads waiting for its Scribe's next message. */
export interface PendingResult {
  /** "answer", "report" or "quest-complete". */
  kind: string;
  /** Its text, as much as the Scribe is sent. */
  text: string;
  at: number;
  /** The user's request it answers, quoted with its link, when known. */
  request?: string;
}

/** The Scribe's Home lines kept per leader: enough for every thread its Home lists. */
const HOME_LINES_KEPT = 300;

/** Results not yet sent kept per thread, newest kept. */
const RESULTS_KEPT_PER_THREAD = 8;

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
      this.coverMergedEvents();
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
        console.error("[library-topics] Unreadable topics file, keeping it aside:", error);
        await rename(join(this.root, "topics.json"), join(this.root, `topics.unreadable-${this.now()}.json`)).catch(
          () => {},
        );
      }
      this.handleIds = null;
      this.state = {
        version: 1,
        topics: {},
        questTopics: {},
        enabledLeaders: {},
        cursors: {},
        changes: [],
      };
    }
  }

  get loaded(): boolean {
    return this.state !== null;
  }

  /**
   * Brings a saved store from an older version up to date, so nothing reads a missing part:
   * containers added since are created, and what retired features left is dropped: the opt-outs of
   * topics-off mode (every leader has topics now; leaders that had them off start them at startup)
   * and the Scribe's order for the leader's overview.
   */
  private upgradeState(state: TopicState): void {
    state.questTopics ??= {};
    state.enabledLeaders ??= {};
    state.cursors ??= {};
    state.changes ??= [];
    for (const topic of Object.values(state.topics)) {
      topic.events ??= [];
      topic.aliases ??= [];
    }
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

  // ─── Leaders ──────────────────────────────────────────────────────────────

  isLeaderEnabled(sessionId: string): boolean {
    return !!this.s().enabledLeaders[sessionId];
  }

  enabledLeaderIds(): string[] {
    return Object.keys(this.s().enabledLeaders);
  }

  /**
   * Starts topics for a leader (every leader has them); returns whether its Scribe still has to
   * initialize, which it does once: sorting the leader's recent work into topics.
   */
  enableLeader(sessionId: string): { needsInitialization: boolean } {
    const leaders = this.s().enabledLeaders;
    if (!leaders[sessionId]) {
      leaders[sessionId] = { enabledAt: this.now() };
      this.dirty = true;
    }
    return { needsInitialization: !leaders[sessionId].initializedAt };
  }

  /** The leader's topics have started and its Scribe has not been asked to initialize yet. */
  needsInitialization(sessionId: string): boolean {
    const leader = this.s().enabledLeaders[sessionId];
    return !!leader && !leader.initializedAt;
  }

  markInitialized(sessionId: string): void {
    const leader = this.s().enabledLeaders[sessionId];
    if (!leader) return;
    leader.initializedAt = this.now();
    this.dirty = true;
  }

  // ─── Scribes ──────────────────────────────────────────────────────────────

  scribeSession(leaderId: string): string | undefined {
    return this.s().scribes?.[leaderId]?.sessionId;
  }

  /** Sets a leader's Scribe session; a new session has been sent no instructions yet. */
  setScribeSession(leaderId: string, sessionId: string | undefined): void {
    const scribe = this.scribeRecord(leaderId);
    if (scribe.sessionId === sessionId) return;
    scribe.sessionId = sessionId;
    scribe.instructionsSentAt = undefined;
    this.dirty = true;
  }

  /** The user's messages to other leaders up to this time were sent to the leader's Scribe. */
  elsewhereSeen(leaderId: string): number | undefined {
    return this.s().scribes?.[leaderId]?.elsewhereSeen;
  }

  setElsewhereSeen(leaderId: string, at: number): void {
    this.scribeRecord(leaderId).elsewhereSeen = at;
    this.dirty = true;
  }

  /**
   * Saves the Scribe's lines of news for its leader's Home, one per quest or thread, replacing each
   * one's earlier line. Keeps the newest HOME_LINES_KEPT. A line asked for a result is about it.
   */
  setHomeLines(leaderId: string, lines: ReadonlyArray<{ key: string; text: string }>): void {
    const scribe = this.scribeRecord(leaderId);
    const at = this.now();
    const all = { ...scribe.homeLines };
    for (const line of lines) {
      const about = scribe.linedResults?.[line.key];
      all[line.key] = { text: line.text, at, ...(about !== undefined ? { about } : {}) };
      delete scribe.linedResults?.[line.key];
    }
    const kept = Object.entries(all)
      .sort(([, a], [, b]) => b.at - a.at)
      .slice(0, HOME_LINES_KEPT);
    scribe.homeLines = Object.fromEntries(kept);
    this.dirty = true;
  }

  /**
   * The newest line of news any leader's Scribe wrote for a quest or thread, for a topic page, which
   * is not one leader's (a quest's line is usually written by its own leader's Scribe only).
   */
  newestHomeLine(key: string): { text: string; at: number } | undefined {
    let newest: { text: string; at: number } | undefined;
    for (const scribe of Object.values(this.s().scribes ?? {})) {
      const line = scribe.homeLines?.[key];
      if (line && (!newest || line.at > newest.at)) newest = line;
    }
    return newest;
  }

  /**
   * A new result in one of the leader's threads. It joins the thread's results not yet sent, so an
   * answer that leaves a decision to the user still reaches the Scribe when its quest finishes a
   * minute later (Dec 14, 2026: the finished quest used to replace the answer, and four threads that
   * were the user's move went unmarked).
   */
  noteResult(leaderId: string, key: string, result: { kind: string; text: string; request?: string }): void {
    const scribe = this.scribeRecord(leaderId);
    // Messages go every few minutes, so only a Scribe that keeps failing gathers more than this.
    const kept = [...pendingResults(scribe, key), { ...result, at: this.now() }].slice(-RESULTS_KEPT_PER_THREAD);
    scribe.resultsToLine = { ...scribe.resultsToLine, [key]: kept };
    this.dirty = true;
  }

  /**
   * The leader's threads with results not yet sent to its Scribe, each with its results oldest first
   * and when the newest arrived; the thread whose newest result is oldest comes first.
   */
  resultsToLine(leaderId: string): Array<{ key: string; at: number; results: PendingResult[] }> {
    const scribe = this.s().scribes?.[leaderId];
    return Object.keys(scribe?.resultsToLine ?? {})
      .map((key) => {
        const results = pendingResults(scribe!, key);
        return { key, at: Math.max(...results.map((result) => result.at)), results };
      })
      .filter((thread) => thread.results.length > 0)
      .sort((a, b) => a.at - b.at);
  }

  /** A message carried these threads' results up to `before`; results that arrived after it stay. */
  markResultsLined(leaderId: string, keys: readonly string[], before: number): void {
    const scribe = this.s().scribes?.[leaderId];
    if (!scribe?.resultsToLine) return;
    for (const key of keys) {
      const results = pendingResults(scribe, key);
      const sent = results.filter((result) => result.at <= before);
      if (!sent.length) continue;
      const left = results.filter((result) => result.at > before);
      if (left.length) scribe.resultsToLine[key] = left;
      else delete scribe.resultsToLine[key];
      scribe.linedResults = { ...scribe.linedResults, [key]: Math.max(...sent.map((result) => result.at)) };
    }
    this.dirty = true;
  }

  /** The Scribe's lines of news for the leader's Home, by quest or thread key. */
  homeLines(leaderId: string): Readonly<Record<string, HomeLineRecord>> {
    return this.s().scribes?.[leaderId]?.homeLines ?? {};
  }

  /**
   * Counts a loose-ends message from the leader's Scribe to the leader, at most `max` a day (local
   * day of the server); false when today's are used up.
   */
  countLooseEnds(leaderId: string, max: number): boolean {
    const scribe = this.scribeRecord(leaderId);
    const day = new Date(this.now()).toDateString();
    const sent = scribe.looseEnds?.day === day ? scribe.looseEnds.count : 0;
    if (sent >= max) return false;
    scribe.looseEnds = { day, count: sent + 1 };
    this.dirty = true;
    return true;
  }

  /** Events up to this sequence number were sent to the leader's Scribe. */
  deliveredSeq(leaderId: string): number {
    return this.s().scribes?.[leaderId]?.deliveredSeq ?? 0;
  }

  /** The newest event's sequence number. */
  eventSeq(): number {
    return this.s().eventSeq ?? 0;
  }

  /** Marks events up to `seq`, and these quests with no topic, as sent to the Scribe. */
  /** Topics a leader started that its Scribe hasn't checked yet. */
  topicsToReview(leaderId: string): TopicSummary[] {
    return this.liveTopics()
      .filter((topic) => topic.reviewFor === leaderId)
      .map((topic) => this.summary(topic));
  }

  /** A leader started this topic: its Scribe checks with its next message that it is distinct enough. */
  markForReview(topicId: string, leaderId: string): void {
    const topic = this.live(topicId);
    if (!topic || topic.nameSource === "user") return;
    topic.reviewFor = leaderId;
    this.dirty = true;
  }

  reviewed(topicIds: readonly string[]): void {
    for (const id of topicIds) {
      const topic = this.s().topics[id];
      if (topic?.reviewFor) {
        delete topic.reviewFor;
        this.dirty = true;
      }
    }
  }

  consolidationAskedAt(leaderId: string): number | undefined {
    return this.s().scribes?.[leaderId]?.consolidationAskedAt;
  }

  setConsolidationAskedAt(leaderId: string, count: number | undefined): void {
    const scribe = this.scribeRecord(leaderId);
    if (scribe.consolidationAskedAt === count) return;
    scribe.consolidationAskedAt = count;
    this.dirty = true;
  }

  markDelivered(leaderId: string, seq: number, questIds: readonly string[] = []): void {
    const scribe = this.scribeRecord(leaderId);
    scribe.deliveredSeq = Math.max(seq, scribe.deliveredSeq ?? 0);
    if (questIds.length) scribe.questsTold = [...(scribe.questsTold ?? []), ...questIds].slice(-MAX_QUESTS_TOLD);
    this.dirty = true;
  }

  questsTold(leaderId: string): ReadonlySet<string> {
    return new Set(this.s().scribes?.[leaderId]?.questsTold ?? []);
  }

  pageFormat(leaderId: string): number {
    return this.s().scribes?.[leaderId]?.pageFormat ?? 1;
  }

  setPageFormat(leaderId: string, format: number): void {
    this.scribeRecord(leaderId).pageFormat = format;
    this.dirty = true;
  }

  /** Whether the Scribe session has been sent the current instructions. */
  instructionsSent(leaderId: string): boolean {
    const scribe = this.s().scribes?.[leaderId];
    return !scribe?.instructions || scribe.instructionsSentAt === scribe.instructions.updatedAt;
  }

  markInstructionsSent(leaderId: string): void {
    const scribe = this.scribeRecord(leaderId);
    scribe.instructionsSentAt = scribe.instructions?.updatedAt;
    this.dirty = true;
  }

  leaderOfScribe(sessionId: string): string | undefined {
    return Object.entries(this.s().scribes ?? {}).find(([, scribe]) => scribe.sessionId === sessionId)?.[0];
  }

  isScribePaused(leaderId: string): boolean {
    return !!this.s().scribes?.[leaderId]?.paused;
  }

  setScribePaused(leaderId: string, paused: boolean): void {
    this.scribeRecord(leaderId).paused = paused || undefined;
    this.dirty = true;
  }

  scribeInstructions(leaderId: string): ScribeInstructions | undefined {
    return this.s().scribes?.[leaderId]?.instructions;
  }

  setScribeInstructions(leaderId: string, text: string): void {
    const clean = text.trim().slice(0, 4000);
    this.scribeRecord(leaderId).instructions = clean ? { text: clean, updatedAt: this.now() } : undefined;
    this.dirty = true;
  }

  /** Page writers of the retired per-space design, to be archived once; forgets them. */
  takeLegacyWriters(): string[] {
    const ids = Object.values(this.s().writers ?? {});
    if (ids.length === 0) return [];
    delete this.s().writers;
    this.dirty = true;
    return ids;
  }

  questMark(questId: string): QuestMark | undefined {
    return this.s().questMarks?.[questId];
  }

  setQuestMark(questId: string, mark: QuestMark): void {
    const state = this.s();
    state.questMarks = { ...state.questMarks, [questId]: mark };
    this.dirty = true;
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

  // ─── Topics and quests ────────────────────────────────────────────────────

  /** A live topic of the space by name or former name, ignoring case and spacing. */
  findByName(space: string, name: string): StoredTopic | undefined {
    const wanted = normalizeName(name);
    return this.liveTopics(space).find(
      (topic) => normalizeName(topic.name) === wanted || topic.aliases.some((alias) => normalizeName(alias) === wanted),
    );
  }

  topicOfQuest(questId: string): StoredTopic | undefined {
    const id = this.s().questTopics[questId];
    return id ? this.live(id) : undefined;
  }

  questTopicMap(questIds: readonly string[]): QuestTopicMap {
    const map: QuestTopicMap = {};
    for (const questId of questIds) {
      const topic = this.topicOfQuest(questId);
      if (topic) map[questId] = { id: topic.id, name: topic.name };
    }
    return map;
  }

  questsOf(topicId: string): string[] {
    return Object.entries(this.s().questTopics)
      .filter(([, id]) => id === topicId)
      .map(([questId]) => questId);
  }

  /**
   * Files a quest under a topic by name, creating the topic when none of the space has that name.
   * Filing a quest already under another topic moves it, and the move can be undone.
   */
  assign(input: {
    questId: string;
    space: string;
    name: string;
    by: TopicNameSource;
    byAgent: boolean;
    /** The quest's leader, whose Scribe hears of the filing. */
    leaderId?: string;
    /** The caller records the move itself (several quests moved as one change). */
    unrecorded?: boolean;
  }): {
    topic: TopicSummary;
    created: boolean;
    moved: boolean;
  } {
    const name = cleanName(input.name);
    let topic = this.findByName(input.space, name);
    const created = !topic;
    if (!topic) topic = this.createTopic(input.space, name, input.by);
    const previous = this.topicOfQuest(input.questId);
    if (previous?.id === topic.id) return { topic: this.summary(topic), created, moved: false };
    this.s().questTopics[input.questId] = topic.id;
    topic.updatedAt = this.now();
    this.addEvent(topic.id, {
      at: this.now(),
      kind: "quest_filed",
      questId: input.questId,
      ...(input.byAgent ? { byScribe: true } : {}),
      ...(input.leaderId ? { leaderId: input.leaderId } : {}),
    });
    if (previous && !input.unrecorded) {
      this.recordChange(
        input.space,
        `Moved ${input.questId} from "${previous.name}" to "${topic.name}"`,
        input.byAgent,
        {
          kind: "move",
          questId: input.questId,
          fromTopicId: previous.id,
          ...(created ? { createdTopicId: topic.id } : {}),
        },
      );
    }
    this.dirty = true;
    return { topic: this.summary(topic), created, moved: !!previous };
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
   * The leader wrote in a thread: its newest activity (a thread the leader opened has no message
   * from the user to start it). Unlike the user writing, this doesn't make a read thread active.
   */
  threadWritten(threadId: string, at: number): void {
    const thread = this.thread(threadId)?.thread;
    if (!thread || (thread.lastMessageAt ?? 0) >= at) return;
    thread.lastMessageAt = at;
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
   * Files a thread under an existing topic of its space (a lone thread never makes a new topic;
   * topics grow from work). Its later messages are that topic's news.
   */
  fileThread(threadId: string, topicRef: string, byAgent: boolean): ThreadSummary {
    const thread = this.thread(threadId);
    if (!thread?.thread) throw new TopicStoreError("Thread not found.", 404);
    const topic = this.resolve(topicRef, thread.space);
    if (!topic || topic.thread) {
      throw new TopicStoreError(
        `No topic "${topicRef}". A thread joins an existing topic; new topics grow from quests.`,
        404,
      );
    }
    if (thread.thread.topicId === topic.id) return this.threadSummary(thread);
    thread.thread.topicId = topic.id;
    this.addEvent(topic.id, {
      at: this.now(),
      kind: "message",
      text: `The thread "${thread.name}" was filed here`,
      leaderId: thread.thread.leaderId,
      ...(byAgent ? { byScribe: true } : {}),
    });
    this.dirty = true;
    this.onThreadChange?.(thread.thread.leaderId);
    return this.threadSummary(thread);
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
  unjoinThread(threadKey: string, byScribe = false): { thread: ThreadSummary; from: string } {
    const thread = this.thread(threadKey);
    const own = thread?.thread;
    if (!thread || !own?.joinedBy) throw new TopicStoreError(`${threadKey} was not joined onto another conversation.`);
    const from = own.joinedBy;
    delete own.quest;
    delete own.joinedInto;
    delete own.joinedBy;
    if (byScribe) own.movedFrom = from;
    else delete own.movedFrom;
    this.dirty = true;
    this.onThreadChange?.(own.leaderId);
    return { thread: this.threadSummary(thread), from };
  }

  /**
   * Threads the user just started, still called by their first words, that the Scribe wasn't asked
   * to name yet: it names them at once, since the leader is answering. Recent ones only.
   */
  threadsToName(leaderId: string): Array<ThreadSummary & { firstMessage?: string }> {
    return this.recentUserThreads(leaderId)
      .filter((topic) => topic.aliases.length === 0 && !topic.thread!.nameAskedAt && !topic.thread!.joinCheckedAt)
      .map((topic) => this.withFirstMessage(topic));
  }

  /**
   * Threads to ask the Scribe about: does each continue an earlier conversation? Only once a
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

  /** Where the Scribe moved a thread out of before this join (see `StoredThread.movedFrom`), once. */
  takeMovedFrom(threadKey: string): string | undefined {
    const own = this.thread(threadKey)?.thread;
    const movedFrom = own?.movedFrom;
    if (own && movedFrom) {
      delete own.movedFrom;
      this.dirty = true;
    }
    return movedFrom;
  }

  /** Records that the Scribe was asked to name these threads. */
  markThreadsNameAsked(threadIds: readonly string[]): void {
    this.markThreads(threadIds, (thread) => (thread.nameAskedAt = this.now()));
  }

  /** Records that the Scribe was asked whether these threads continue earlier conversations. */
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

  /** A quest was filed under a topic: a thread it was started from, under no topic yet, follows it. */
  threadFollowsQuest(threadKey: string | undefined, topicId: string): ThreadSummary | null {
    const thread = threadKey ? this.thread(threadKey) : undefined;
    if (!thread?.thread || thread.thread.topicId) return null;
    return this.fileThread(thread.id, topicId, false);
  }

  /**
   * You read a thread's last answer: it settles (leaves Active). Returns the thread when this
   * settled it and it is under no topic, so its leader's Scribe can file it; null otherwise.
   */
  settleThread(threadKey: string): ThreadSummary | null {
    const thread = this.thread(threadKey);
    if (!thread?.thread || thread.thread.settledAt) return null;
    thread.thread.settledAt = this.now();
    this.dirty = true;
    this.onThreadChange?.(thread.thread.leaderId);
    return thread.thread.topicId ? null : this.threadSummary(thread);
  }

  /** Settled threads under no topic that the Scribe wasn't asked to file yet. */
  settledUnfiledThreads(leaderId: string): Array<ThreadSummary & { firstMessage?: string }> {
    return Object.values(this.s().topics)
      .filter(
        (topic) =>
          topic.thread?.leaderId === leaderId &&
          !topic.mergedInto &&
          !topic.thread.quest &&
          !topic.thread.joinedInto &&
          topic.thread.settledAt &&
          !topic.thread.topicId &&
          !topic.thread.sortAskedAt,
      )
      .map((topic) => ({
        ...this.threadSummary(topic),
        ...(topic.thread?.firstMessage ? { firstMessage: topic.thread.firstMessage } : {}),
      }));
  }

  /** Records that the Scribe was asked to file these settled threads. */
  markThreadsSortAsked(threadIds: readonly string[]): void {
    for (const id of threadIds) {
      const thread = this.s().topics[id]?.thread;
      if (thread) thread.sortAskedAt = this.now();
    }
    if (threadIds.length) this.dirty = true;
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
    const under = thread.topicId ? this.live(thread.topicId) : undefined;
    return {
      id: topic.id,
      key: `topic:${topicHandle(topic.id)}`,
      ...(thread.number !== undefined ? { number: thread.number, address: `t-${thread.number}` } : {}),
      name: topic.name,
      leaderId: thread.leaderId,
      ...(thread.startedBy ? { startedBy: thread.startedBy } : {}),
      ...(thread.startedFrom ? { startedFrom: thread.startedFrom } : {}),
      ...(thread.artifact ? { artifact: thread.artifact } : {}),
      ...(under ? { topic: { id: under.id, name: under.name } } : {}),
      createdAt: topic.createdAt,
      activityAt: thread.lastMessageAt ?? topic.createdAt,
      ...(thread.settledAt ? { settledAt: thread.settledAt } : {}),
      ...(thread.lastMessageAt === undefined ? { empty: true } : {}),
      ...(thread.quest ? { quest: thread.quest } : {}),
      ...(thread.joinedInto ? { joinedInto: thread.joinedInto } : {}),
    };
  }

  /** Renames a topic; a name the user chose is never changed by an agent. */
  rename(topicId: string, name: string, by: TopicNameSource, byAgent: boolean): TopicSummary {
    const topic = this.require(topicId);
    const clean = cleanName(name);
    if (byAgent && topic.nameSource === "user") {
      throw new TopicStoreError(
        `"${topic.name}" was named by the user; suggest a new name instead of renaming it.`,
        403,
      );
    }
    const clash = this.findByName(topic.space, clean);
    if (clash && clash.id !== topic.id)
      throw new TopicStoreError(`Topic "${clash.name}" already exists; merge instead.`, 409);
    if (topic.name === clean) return this.summary(topic);
    const undo: Undo = { kind: "rename", topicId, name: topic.name, nameSource: topic.nameSource };
    if (!topic.aliases.includes(topic.name)) topic.aliases.push(topic.name);
    topic.aliases = topic.aliases.filter((alias) => normalizeName(alias) !== normalizeName(clean));
    this.recordChange(topic.space, `Renamed "${topic.name}" to "${clean}"`, byAgent, undo);
    topic.name = clean;
    topic.nameSource = by;
    topic.updatedAt = this.now();
    this.dirty = true;
    if (topic.thread) this.onThreadChange?.(topic.thread.leaderId);
    return this.summary(topic);
  }

  /**
   * A Scribe's new name for a topic the user named: shown to the user with Accept and Dismiss,
   * and nothing changes until accepted. A name the user dismissed is not suggested again.
   */
  suggestRename(
    topicId: string,
    name: string,
    leaderId: string | undefined,
    reason?: string,
  ): TopicRenameSuggestion | { skipped: string } {
    const topic = this.require(topicId);
    const clean = cleanName(name);
    const suggestions = (this.s().suggestions ??= []);
    const same = (candidate: StoredSuggestion) =>
      candidate.topicId === topic.id && normalizeName(candidate.name) === normalizeName(clean);
    if (suggestions.some((candidate) => same(candidate) && candidate.status === "dismissed")) {
      return {
        skipped: `The user dismissed renaming "${topic.name}" to "${clean}" before, so it is not suggested again.`,
      };
    }
    const pending = suggestions.find((candidate) => same(candidate) && candidate.status === "pending");
    if (pending) return this.publicSuggestion(pending)!;
    // A newer suggestion for the same topic replaces an older pending one.
    for (const candidate of suggestions) {
      if (candidate.topicId === topic.id && candidate.status === "pending") candidate.status = "dismissed";
    }
    const suggestion: StoredSuggestion = {
      id: randomUUID(),
      topicId: topic.id,
      name: clean,
      ...(reason?.trim() ? { reason: reason.trim().slice(0, 300) } : {}),
      ...(leaderId ? { leaderId } : {}),
      at: this.now(),
      status: "pending",
    };
    suggestions.push(suggestion);
    if (suggestions.length > MAX_CHANGES) suggestions.splice(0, suggestions.length - MAX_CHANGES);
    this.dirty = true;
    return this.publicSuggestion(suggestion)!;
  }

  suggestions(space?: string): TopicRenameSuggestion[] {
    return (this.s().suggestions ?? [])
      .filter((suggestion) => suggestion.status === "pending")
      .flatMap((suggestion) => {
        const view = this.publicSuggestion(suggestion);
        const topic = this.live(suggestion.topicId);
        return view && topic && (!space || topic.space === space) ? [view] : [];
      });
  }

  /** The user's answer to a rename suggestion; accepting renames the topic in the user's name. */
  answerSuggestion(id: string, accept: boolean): TopicSummary | null {
    const suggestion = (this.s().suggestions ?? []).find((candidate) => candidate.id === id);
    if (!suggestion || suggestion.status !== "pending") throw new TopicStoreError("Suggestion not found.", 404);
    suggestion.status = accept ? "accepted" : "dismissed";
    this.dirty = true;
    return accept ? this.rename(suggestion.topicId, suggestion.name, "user", false) : null;
  }

  private publicSuggestion(suggestion: StoredSuggestion): TopicRenameSuggestion | null {
    const topic = this.live(suggestion.topicId);
    if (!topic) return null;
    return {
      id: suggestion.id,
      topicId: topic.id,
      topicName: topic.name,
      name: suggestion.name,
      ...(suggestion.reason ? { reason: suggestion.reason } : {}),
      at: suggestion.at,
    };
  }

  /** Moves every quest of `fromId` into `intoId`; "fold" is the same for a tentative topic nothing joined. */
  merge(fromId: string, intoId: string, byAgent: boolean, verb: "Merged" | "Folded" = "Merged"): TopicSummary {
    const from = this.require(fromId);
    const into = this.require(intoId);
    if (from.id === into.id) throw new TopicStoreError("A topic cannot be merged into itself.");
    if (from.space !== into.space) throw new TopicStoreError("Topics of different spaces cannot be merged.");
    const questIds = this.questsOf(from.id);
    const undo: Undo = { kind: "merge", from: structuredClone(from), intoId, intoAliases: [...into.aliases], questIds };
    for (const questId of questIds) this.s().questTopics[questId] = into.id;
    for (const alias of [from.name, ...from.aliases]) {
      if (normalizeName(alias) !== normalizeName(into.name) && !into.aliases.includes(alias)) into.aliases.push(alias);
    }
    // Events the merged topic's page took in stay taken in: the merging Scribe carries that page over.
    // (Other leaders' Scribes, whose events these may be, never hear of them again.)
    const waiting = new Set(pendingOf(from));
    const moved = from.events.map((event) => (waiting.has(event) ? event : { ...event, covered: true }));
    into.events = [...into.events, ...moved].sort((a, b) => a.at - b.at).slice(-MAX_EVENTS_PER_TOPIC);
    into.updatedAt = this.now();
    from.mergedInto = into.id;
    this.addEvent(into.id, {
      at: this.now(),
      kind: "message",
      text: `${verb} "${from.name}" into this topic`,
      ...(byAgent ? { byScribe: true } : {}),
    });
    this.recordChange(into.space, `${verb} "${from.name}" into "${into.name}"`, byAgent, undo);
    this.dirty = true;
    return this.summary(into);
  }

  /** Files a quest under another topic, existing (by ID) or new (by name). */
  move(questId: string, target: { topicId?: string; name?: string }, space: string, byAgent: boolean): TopicSummary {
    if (target.topicId) {
      const topic = this.require(target.topicId);
      return this.assign({ questId, space: topic.space, name: topic.name, by: topic.nameSource, byAgent }).topic;
    }
    if (!target.name) throw new TopicStoreError("Name the topic to move the quest to.");
    return this.assign({ questId, space, name: target.name, by: byAgent ? "agent" : "user", byAgent }).topic;
  }

  /**
   * Moves several quests under one topic as one change with one Undo, as when a topic is split or
   * its edge with another is redrawn. A new name starts a topic. Quests already there stay put.
   */
  moveMany(
    questIds: string[],
    target: { topicId?: string; name?: string },
    space: string,
    byAgent: boolean,
  ): TopicSummary {
    const targetTopic = target.topicId ? this.require(target.topicId) : undefined;
    const name = targetTopic?.name ?? target.name;
    if (!name) throw new TopicStoreError("Name the topic to move the quests to.");
    const into = targetTopic?.space ?? space;
    const by = targetTopic?.nameSource ?? (byAgent ? "agent" : "user");
    const moves: Array<{ questId: string; fromTopicId: string | null; fromName?: string }> = [];
    let summary: TopicSummary | undefined;
    let createdTopicId: string | undefined;
    for (const questId of [...new Set(questIds)]) {
      const previous = this.topicOfQuest(questId);
      const result = this.assign({ questId, space: into, name, by, byAgent, unrecorded: true });
      summary = result.topic;
      if (result.created) createdTopicId = result.topic.id;
      if (previous?.id !== result.topic.id) {
        moves.push({ questId, fromTopicId: previous?.id ?? null, ...(previous ? { fromName: previous.name } : {}) });
      }
    }
    if (!summary) throw new TopicStoreError("Name the quests to move.");
    if (moves.length) {
      this.recordChange(into, movesText(moves, summary.name), byAgent, {
        kind: "moves",
        toTopicId: summary.id,
        moves: moves.map(({ questId, fromTopicId }) => ({ questId, fromTopicId })),
        ...(createdTopicId ? { createdTopicId } : {}),
      });
    }
    return summary;
  }

  /** Reverts a change; later changes to the same topics are kept. */
  undo(changeId: string): TopicChange {
    const change = this.s().changes.find((candidate) => candidate.id === changeId);
    if (!change) throw new TopicStoreError("Change not found.", 404);
    if (change.undone) throw new TopicStoreError("This change was already undone.", 409);
    const undo = change.undo;
    // Pages written since the change describe it; their topics get the undo as a fix to make.
    const affected: string[] = [];
    if (undo.kind === "rename") {
      const topic = this.require(undo.topicId);
      topic.aliases = topic.aliases.filter((alias) => alias !== undo.name);
      if (!topic.aliases.includes(topic.name)) topic.aliases.push(topic.name);
      topic.name = undo.name;
      topic.nameSource = undo.nameSource;
    } else if (undo.kind === "merge") {
      const into = this.s().topics[undo.intoId];
      this.s().topics[undo.from.id] = structuredClone(undo.from);
      this.handleIds = null;
      for (const questId of undo.questIds) {
        if (this.s().questTopics[questId] === undo.intoId) this.s().questTopics[questId] = undo.from.id;
      }
      affected.push(undo.from.id, undo.intoId);
      if (into) {
        into.aliases = undo.intoAliases;
        const fromEventKeys = new Set(undo.from.events.map(eventKey));
        into.events = into.events.filter((event) => !fromEventKeys.has(eventKey(event)));
      }
    } else if (undo.kind === "move") {
      const movedTo = this.s().questTopics[undo.questId];
      if (movedTo && movedTo !== undo.createdTopicId) affected.push(movedTo);
      if (undo.fromTopicId) affected.push(undo.fromTopicId);
      if (undo.fromTopicId) this.s().questTopics[undo.questId] = undo.fromTopicId;
      else delete this.s().questTopics[undo.questId];
      if (undo.createdTopicId && this.questsOf(undo.createdTopicId).length === 0) {
        delete this.s().topics[undo.createdTopicId];
        this.handleIds = null;
      }
    } else {
      // Only quests still where the change put them go back; later moves of a quest are kept.
      if (undo.toTopicId !== undo.createdTopicId) affected.push(undo.toTopicId);
      for (const move of undo.moves) {
        if (this.s().questTopics[move.questId] !== undo.toTopicId) continue;
        if (move.fromTopicId) {
          this.s().questTopics[move.questId] = move.fromTopicId;
          affected.push(move.fromTopicId);
        } else delete this.s().questTopics[move.questId];
      }
      if (undo.createdTopicId && this.questsOf(undo.createdTopicId).length === 0) {
        delete this.s().topics[undo.createdTopicId];
        this.handleIds = null;
      }
    }
    for (const topicId of new Set(affected)) {
      if (this.s().topics[topicId]?.page) {
        this.addEvent(topicId, { at: this.now(), kind: "undone", text: `The user undid: ${change.text}` });
      }
    }
    change.undone = true;
    this.dirty = true;
    return publicChange(change);
  }

  // ─── Events and pages ─────────────────────────────────────────────────────

  addEvent(topicId: string, event: TopicEvent): void {
    let topic = this.live(topicId);
    if (!topic) return;
    if (topic.thread) {
      // Writing in a settled thread makes it active again; a filed thread's news is its topic's.
      if (event.kind === "message") {
        topic.thread.lastMessageAt = event.at;
        delete topic.thread.settledAt;
        delete topic.thread.sortAskedAt;
        this.dirty = true;
        this.onThreadChange?.(topic.thread.leaderId);
      }
      const under = topic.thread.topicId ? this.live(topic.thread.topicId) : undefined;
      if (!under) return;
      topic = under;
    }
    const state = this.s();
    state.eventSeq = (state.eventSeq ?? 0) + 1;
    topic.events.push({ ...event, seq: state.eventSeq });
    if (topic.events.length > MAX_EVENTS_PER_TOPIC) topic.events.splice(0, topic.events.length - MAX_EVENTS_PER_TOPIC);
    this.dirty = true;
  }

  /**
   * Events the page does not include yet; with `leaderId`, only that leader's (and events of no
   * leader), as its Scribe handles them.
   */
  pendingEvents(topicId: string, leaderId?: string): TopicEvent[] {
    return pendingOf(this.require(topicId), leaderId);
  }

  /**
   * Compares the images a page shows (and their folders) with what Scribes were told: `stats` has
   * each image's current modification time (null when gone), `folders` the images found beside them.
   * Returns what changed since, and records it as told: a picture redrawn after it was last
   * reported, or first seen newer than the page's text; an image in a folder changed since the folder
   * was last looked at (on the first look, at least as new as the pictures the page shows there).
   */
  notePictures(
    topicId: string,
    stats: Record<string, number | null>,
    folders: Record<string, Array<{ path: string; mtimeMs: number }>>,
  ): { redrawn: Array<{ path: string; mtimeMs: number }>; added: Array<{ path: string; mtimeMs: number }> } {
    const topic = this.require(topicId);
    const seen = (topic.pictures ??= {});
    const textAt = topic.writtenAt ?? 0;
    const redrawn: Array<{ path: string; mtimeMs: number }> = [];
    for (const [path, mtimeMs] of Object.entries(stats)) {
      if (mtimeMs === null) continue;
      const before = seen[path];
      if (before === undefined ? mtimeMs > textAt : mtimeMs > before) redrawn.push({ path, mtimeMs });
      if (before !== mtimeMs) {
        seen[path] = mtimeMs;
        this.dirty = true;
      }
    }
    const added: Array<{ path: string; mtimeMs: number }> = [];
    const lookedAt = (topic.pictureFolders ??= {});
    for (const [folder, images] of Object.entries(folders)) {
      // First look at a folder: images at least as new as the ones the page shows there are offered.
      const shown = images.filter((image) => stats[image.path] != null).map((image) => image.mtimeMs);
      const since = lookedAt[folder] ?? (shown.length ? Math.min(...shown) : textAt);
      for (const image of images) {
        if (!(image.path in stats) && image.mtimeMs > since) added.push(image);
      }
      const newest = Math.max(since, ...images.map((image) => image.mtimeMs));
      if (lookedAt[folder] !== newest) {
        lookedAt[folder] = newest;
        this.dirty = true;
      }
    }
    return { redrawn, added };
  }

  /** The topic's pictures redrawn after its text: picture events no page write covered yet. */
  picturesNewerThanText(topicId: string): boolean {
    return pendingOf(this.require(topicId)).some((event) => event.kind === "picture");
  }

  /** The leader whose Scribe last wrote the page (the one that covered events latest), if known. */
  pageWriter(topicId: string): string | undefined {
    const covered = Object.entries(this.require(topicId).coveredThrough ?? {});
    return covered.sort((a, b) => b[1] - a[1])[0]?.[0];
  }

  /** When a Scribe last saved the page or confirmed it needs no change. */
  pageTouchedAt(topicId: string): number {
    const topic = this.require(topicId);
    return Math.max(topic.writtenAt ?? 0, topic.checkedAt ?? 0);
  }

  pageRevision(topicId: string): number {
    return this.require(topicId).pageRevision ?? 0;
  }

  /**
   * Saves a page that covers the Scribe's leader's events up to `upToDateAt`. With `revision`,
   * the write is refused when another Scribe saved the page since this one read it.
   */
  writePage(
    topicId: string,
    markdown: string,
    upToDateAt: number,
    options: { leaderId?: string; revision?: number } = {},
  ): TopicDetail {
    const topic = this.require(topicId);
    if (!markdown.trim()) throw new TopicStoreError("The page is empty.");
    if (options.revision !== undefined && options.revision !== (topic.pageRevision ?? 0)) {
      throw new TopicStoreError(
        "The page changed since you read it (another leader's Scribe saved it). Run `takode scribe changes` again and merge your update into the current page.",
        409,
      );
    }
    topic.page = markdown;
    if (options.leaderId) {
      topic.coveredThrough = {
        ...topic.coveredThrough,
        [options.leaderId]: Math.max(upToDateAt, topic.coveredThrough?.[options.leaderId] ?? 0),
      };
    } else {
      topic.coveredThrough = undefined;
    }
    topic.upToDateAt = Math.max(upToDateAt, topic.upToDateAt ?? 0);
    topic.pageRevision = (topic.pageRevision ?? 0) + 1;
    topic.writtenAt = this.now();
    topic.updatedAt = this.now();
    this.dirty = true;
    return this.detail(topic.id);
  }

  /** Where the topic stands, per leader that wrote it: the given leader's first, then the newest. */
  stands(topicId: string, leaderId?: string): Array<{ leaderId: string; lines: string[]; at: number }> {
    return Object.entries(this.require(topicId).stands ?? {})
      .map(([id, stand]) => ({ leaderId: id, ...stand }))
      .sort((a, b) => Number(b.leaderId === leaderId) - Number(a.leaderId === leaderId) || b.at - a.at);
  }

  /**
   * A Scribe writes where the topic stands for its leader's work, replacing what it wrote before:
   * one to three lines, each one short line (links count as their text). No lines clears it. Its
   * leader's retired Now entries are taken in by this, so they go.
   */
  setStands(topicId: string, leaderId: string, lines: readonly string[]): string[] {
    const topic = this.require(topicId);
    const clean = lines
      .map((line) =>
        line
          .replace(/^\s*[-*]\s+/, "")
          .replace(/\s+/g, " ")
          .trim(),
      )
      .filter(Boolean);
    if (clean.length > STANDS_LINES_MAX) {
      throw new TopicStoreError(
        `Where it stands takes at most ${STANDS_LINES_MAX} lines; keep what matters most now and fold the rest.`,
      );
    }
    for (const line of clean) {
      const length = line.replace(/\]\([^)]*\)/g, "]").length;
      if (length > STANDS_LINE_MAX) {
        throw new TopicStoreError(
          `A line reads ${length} characters; keep each to one short line (${STANDS_LINE_MAX} at most) and link to the detail: "${line.slice(0, 60)}…"`,
        );
      }
    }
    const stands = { ...topic.stands };
    if (clean.length) stands[leaderId] = { lines: clean, at: this.now() };
    else delete stands[leaderId];
    topic.stands = Object.keys(stands).length ? stands : undefined;
    if (topic.now) {
      topic.now = topic.now.filter((entry) => entry.leaderId !== leaderId);
      if (!topic.now.length) delete topic.now;
    }
    topic.updatedAt = this.now();
    this.dirty = true;
    return clean;
  }

  /** A leader's retired Now entries still open, which its Scribe folds into where the topic stands. */
  legacyNow(topicId: string, leaderId: string): string[] {
    return (this.require(topicId).now ?? [])
      .filter((entry) => !entry.doneAt && (!entry.leaderId || entry.leaderId === leaderId))
      .map((entry) => entry.text);
  }

  /**
   * Merges before Oct 29 left events that a merged-in topic's page had taken in waiting on the
   * topic they moved to, where only their own leader's Scribe could clear them (often never): they
   * are marked taken in, as merges now do.
   */
  private coverMergedEvents(): void {
    const topics = Object.values(this.s().topics);
    // A topic merged into one that was merged further passes its events on: repeat until settled.
    for (let pass = 0, changed = true; changed && pass < 5; pass += 1) {
      changed = false;
      for (const from of topics) {
        const into = from.mergedInto ? this.s().topics[from.mergedInto] : undefined;
        if (!into) continue;
        const waiting = new Set(pendingOf(from).map(eventKey));
        const takenIn = new Set(from.events.map(eventKey).filter((key) => !waiting.has(key)));
        into.events = into.events.map((event) => {
          if (event.covered || !takenIn.has(eventKey(event))) return event;
          changed = true;
          return { ...event, covered: true };
        });
      }
      if (changed) this.dirty = true;
    }
  }

  /**
   * The leader's events up to `upToDateAt` need nothing on the page: they count as covered, and so
   * do events of no leader up to then, which any write covers.
   */
  markCovered(topicId: string, upToDateAt: number, leaderId: string): void {
    const topic = this.require(topicId);
    topic.checkedAt = this.now();
    topic.upToDateAt = Math.max(upToDateAt, topic.upToDateAt ?? 0);
    topic.coveredThrough = {
      ...topic.coveredThrough,
      [leaderId]: Math.max(upToDateAt, topic.coveredThrough?.[leaderId] ?? 0),
    };
    this.dirty = true;
  }

  // ─── Reads ────────────────────────────────────────────────────────────────

  /** A live topic by ID, unique ID prefix, or name in the given space. */
  resolve(ref: string, space?: string): StoredTopic | undefined {
    // A thread key names its topic too (`topic:<handle>`), as does a thread number (`t-17`).
    if (/^topic:[0-9a-f]/i.test(ref)) ref = ref.slice("topic:".length);
    else if (isThreadNumberKey(ref)) ref = topicIdOfViewKey(ref) ?? ref;
    const topics = this.s().topics;
    const direct = topics[ref];
    if (direct) return this.live(direct.id);
    if (ref.length >= 4) {
      const matches = Object.keys(topics).filter((id) => id.startsWith(ref) && !topics[id].mergedInto);
      if (matches.length === 1) return topics[matches[0]];
    }
    if (space) return this.findByName(space, ref);
    const byName = Object.values(topics).filter(
      (topic) => !topic.mergedInto && normalizeName(topic.name) === normalizeName(ref),
    );
    return byName.length === 1 ? byName[0] : undefined;
  }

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

  /** Topics, most recent activity first (page rewrites don't count as activity). */
  list(space?: string): TopicSummary[] {
    return this.liveTopics(space)
      .map((topic) => this.summary(topic))
      .sort((a, b) => b.activityAt - a.activityAt);
  }

  spaces(): string[] {
    return [...new Set(this.liveTopics().map((topic) => topic.space))].sort();
  }

  detail(topicId: string): TopicDetail {
    const topic = this.require(topicId);
    return {
      ...this.summary(topic),
      aliases: [...topic.aliases],
      page: topic.page,
      writtenAt: topic.writtenAt ?? null,
      instructions: topic.instructions?.text ?? "",
      events: [...topic.events],
    };
  }

  /** Saves the user's lasting requests for a topic's page (replacing them); returns the saved text. */
  setTopicInstructions(topicId: string, text: string): string {
    const topic = this.require(topicId);
    const clean = text.trim().slice(0, 4000);
    topic.instructions = clean ? { text: clean, updatedAt: this.now() } : undefined;
    this.dirty = true;
    return clean;
  }

  /**
   * The changes the panel still offers to undo, newest first: made in the last day, not undone and
   * not dismissed. Older ones go away on their own; tidying stays undoable while it is news.
   */
  changes(space?: string, limit = 20): TopicChange[] {
    const since = this.now() - CHANGE_SHOWN_MS;
    return this.s()
      .changes.filter(
        (change) => (!space || change.space === space) && !change.undone && !change.dismissed && change.at >= since,
      )
      .slice(-limit)
      .reverse()
      .map(publicChange);
  }

  /** Takes changes out of the panel without undoing them. */
  dismissChanges(changeIds: string[]): void {
    for (const change of this.s().changes) {
      if (changeIds.includes(change.id)) change.dismissed = true;
    }
    this.dirty = true;
  }

  summary(topic: StoredTopic): TopicSummary {
    const questIds = this.questsOf(topic.id);
    return {
      id: topic.id,
      space: topic.space,
      name: topic.name,
      nameSource: topic.nameSource,
      tentative:
        topic.nameSource !== "user" && questIds.length < 2 && this.now() - topic.createdAt < TOPIC_TENTATIVE_MS,
      createdAt: topic.createdAt,
      updatedAt: topic.updatedAt,
      questIds,
      summary: pageSummary(topic.page),
      upToDateAt: topic.upToDateAt,
      // A done mark is already on the page (taken off it), so it is not waiting for a Scribe.
      pendingEvents: pendingOf(topic).filter((event) => event.kind !== "now_done").length,
      ...activityOf(topic),
      ...(latestHistoryLine(topic.page) ? { latestUpdate: latestHistoryLine(topic.page) } : {}),
      ...(this.threadRefs(topic.id).length ? { threads: this.threadRefs(topic.id) } : {}),
    };
  }

  private threadRefs(topicId: string): TopicThreadRef[] {
    return this.threadsUnder(topicId).map((thread) => ({ handle: topicHandle(thread.id), name: thread.name }));
  }

  /** Whether the user undid a merge or fold of this topic: a Scribe should not redo it. */
  userUndidMerge(topicId: string): boolean {
    return this.s().changes.some(
      (change) => change.undone && change.undo.kind === "merge" && change.undo.from.id === topicId,
    );
  }

  /** Agent-named topics a day old that nothing joined: candidates to fold into a better topic. */
  foldCandidates(space: string): TopicSummary[] {
    return this.liveTopics(space)
      .filter(
        (topic) =>
          topic.nameSource !== "user" &&
          !this.userUndidMerge(topic.id) &&
          this.questsOf(topic.id).length < 2 &&
          this.now() - topic.createdAt >= TOPIC_TENTATIVE_MS,
      )
      .map((topic) => this.summary(topic));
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
      .catch((error) => console.error("[library-topics] Failed to write topics:", error));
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
      page: null,
      upToDateAt: null,
      writtenAt: null,
      events: [],
    };
    this.s().topics[topic.id] = topic;
    this.handleIds = null;
    return topic;
  }

  private recordChange(space: string, text: string, byAgent: boolean, undo: Undo): void {
    const changes = this.s().changes;
    changes.push({ id: randomUUID(), at: this.now(), space, text, byAgent, undone: false, undo });
    if (changes.length > MAX_CHANGES) changes.splice(0, changes.length - MAX_CHANGES);
  }

  /** Live topics, threads left out (they are stored here but are not topics). */
  private liveTopics(space?: string): StoredTopic[] {
    return Object.values(this.s().topics).filter(
      (topic) => !topic.mergedInto && !topic.thread && (!space || topic.space === space),
    );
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

  private scribeRecord(leaderId: string): StoredScribe {
    const scribes = (this.s().scribes ??= {});
    scribes[leaderId] ??= {};
    return scribes[leaderId];
  }
}

/** A thread's results not yet sent to the Scribe, oldest first (one, as saved before Dec 14, 2026). */
function pendingResults(scribe: StoredScribe, key: string): PendingResult[] {
  const saved = scribe.resultsToLine?.[key];
  if (!saved) return [];
  return Array.isArray(saved) ? saved : [saved];
}

/**
 * Events a page does not cover. Each leader's coverage counts for its own events; events of no
 * leader (older ones) count as covered by any write.
 */
function pendingOf(topic: StoredTopic, leaderId?: string): TopicEvent[] {
  const none = Number.NEGATIVE_INFINITY;
  // Pages written before per-leader coverage cover everyone's events up to `upToDateAt`.
  const covered = (leader: string | undefined) =>
    leader && topic.coveredThrough ? (topic.coveredThrough[leader] ?? none) : (topic.upToDateAt ?? none);
  return topic.events.filter((event) => {
    if (event.covered) return false;
    if (leaderId && event.leaderId && event.leaderId !== leaderId) return false;
    return event.at > covered(event.leaderId);
  });
}

/** One line for quests moved together: `Moved q-1, q-2 and 3 more to "B" from "A" (4) and "C" (1)`. */
function movesText(moves: ReadonlyArray<{ questId: string; fromName?: string }>, to: string): string {
  const shown = moves.slice(0, 3).map((move) => move.questId);
  const quests = moves.length > 3 ? `${shown.join(", ")} and ${moves.length - 3} more` : joinAnd(shown);
  const from = new Map<string, number>();
  for (const move of moves) from.set(move.fromName ?? "", (from.get(move.fromName ?? "") ?? 0) + 1);
  const sources = [...from].map(([name, count]) =>
    name ? `"${name}"${from.size > 1 || moves.length > 1 ? ` (${count})` : ""}` : `no topic (${count})`,
  );
  return `Moved ${quests} to "${to}" from ${joinAnd(sources)}`;
}

function joinAnd(items: string[]): string {
  return items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

function cleanName(name: string): string {
  const clean = name.replace(/\s+/g, " ").trim().slice(0, 80);
  if (!clean) throw new TopicStoreError("A topic needs a name.");
  return clean;
}

function normalizeName(name: string): string {
  return name.toLowerCase().replace(/\s+/g, " ").trim();
}

function eventKey(event: TopicEvent): string {
  return `${event.at}|${event.kind}|${event.questId ?? ""}|${event.messageIndex ?? ""}`;
}

function publicChange(change: StoredChange): TopicChange {
  const { undo: _undo, dismissed: _dismissed, ...rest } = change;
  return rest;
}

/** The page's one-sentence lead (text before its first heading), else "Where it stands", else its first paragraph. */
/** What happened last in a topic: its newest event that is news (not a Scribe's own tidying). */
function activityOf(topic: StoredTopic): Pick<TopicSummary, "activityAt" | "latestActivity"> {
  const latest = topic.events
    .filter(
      (event) =>
        !event.byScribe && event.kind !== "now_done" && event.kind !== "page_request" && event.kind !== "picture",
    )
    .reduce<TopicEvent | null>((newest, event) => (!newest || event.at >= newest.at ? event : newest), null);
  // Events exist only since topics were turned on; the route adds the quests' own changes.
  if (!latest) return { activityAt: 0 };
  const quest = latest.questId ?? "";
  const text =
    latest.kind === "quest_done"
      ? `${quest} finished`
      : latest.kind === "quest_filed"
        ? `${quest} filed here`
        : latest.kind === "message"
          ? quest
            ? `You wrote in ${quest}`
            : plainLine(latest.text ?? "")
          : latest.kind === "artifact"
            ? `${plainLine(latest.text ?? "")} saved`
            : latest.kind === "check"
              ? `A check was ticked in ${quest}`
              : latest.kind === "note"
                ? `Note on ${quest}`
                : plainLine(latest.text ?? "");
  return {
    activityAt: latest.at,
    latestActivity: { at: latest.at, text, ...(latest.questId ? { questId: latest.questId } : {}) },
  };
}

/** The first line under the page's History (or older Recent) heading, as plain text. */
function latestHistoryLine(page: string | null): string | undefined {
  const section = /^##\s+(?:History|Recent)\s*$([\s\S]*?)(?=^##\s|(?![\s\S]))/im.exec(page ?? "");
  const line = section?.[1]?.split("\n").find((candidate) => /^[-*]\s+/.test(candidate));
  return line ? plainLine(line.replace(/^[-*]\s+/, "")) : undefined;
}

/** Markdown in one plain line: link labels kept, emphasis dropped, capped. */
function plainLine(markdown: string): string {
  const plain = stripInlineMarkdown(markdown).replace(/\s+/g, " ").trim();
  return plain.length > 240 ? `${plain.slice(0, 239).trimEnd()}…` : plain;
}

export function pageSummary(page: string | null): string {
  if (!page) return "";
  // The page opens with its one-sentence summary; older pages lead with "Where it stands".
  const lead = page.startsWith("#")
    ? ""
    : page
        .split(/\n#/)[0]!
        .trim()
        .split(/\n\s*\n/)[0]!;
  const section = /^#+\s*where it stands\s*\n+([\s\S]*?)(?:\n#|\n\s*\n|$)/im.exec(page);
  const text =
    (lead || undefined) ??
    section?.[1] ??
    page
      .replace(/^#.*$/gm, "")
      .trim()
      .split(/\n\s*\n/)[0] ??
    "";
  const plain = stripInlineMarkdown(text).replace(/\s+/g, " ").trim();
  return plain.length > 240 ? `${plain.slice(0, 239).trimEnd()}…` : plain;
}
