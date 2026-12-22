import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * What the assistant keeps between restarts (`assistant.json` beside the Library's topics): its
 * session, whether the user paused it, the user's lasting instructions for it, and per leader the
 * results it has not been sent yet, the lines it wrote for the leader's threads and how many
 * reminders it sent the leader today. Writes are chained and atomic, like the topics store.
 */

export interface AssistantInstructions {
  text: string;
  updatedAt: number;
}

/** A result in one of a leader's threads waiting for the assistant's next message. */
export interface PendingResult {
  /** "answer", "report" or "quest-complete". */
  kind: string;
  /** Its text, as much as the assistant is sent. */
  text: string;
  at: number;
  /** The user's request it answers, quoted with its link, when known. */
  request?: string;
}

/** The assistant's line of news for one quest or thread. */
export interface HomeLineRecord {
  text: string;
  /** When the assistant wrote it. */
  at: number;
  /**
   * When the result it was asked to tell arrived; a line written unasked has none. A line written
   * after the leader's newer Waiting status may still be about an older result.
   */
  about?: number;
}

interface LeaderRecord {
  /** Threads (`q-N` / `topic:<handle>`) with results not sent yet, oldest first. */
  resultsToLine?: Record<string, PendingResult[]>;
  /** When the result each thread's line was last asked for arrived, until the line is written. */
  linedResults?: Record<string, number>;
  /** The newest line per quest or thread, newest kept. */
  homeLines?: Record<string, HomeLineRecord>;
  /** Reminders to the leader today, so the assistant can't flood it. */
  reminders?: { day: string; count: number };
  /** The user's lasting instructions for this leader's items (first saved for its retired Scribe). */
  instructions?: AssistantInstructions;
  /** Save time of this leader's instructions the current session was sent. */
  instructionsSentAt?: number;
}

interface AssistantState {
  version: 1;
  sessionId?: string;
  paused?: boolean;
  instructions?: AssistantInstructions;
  /** Save time of the instructions the current session was sent. */
  instructionsSentAt?: number;
  /** The user's messages up to this time were sent to the assistant. */
  userSeenAt?: number;
  leaders: Record<string, LeaderRecord>;
}

/** What a leader's retired Scribe left that the assistant carries on: its pending results and lines. */
export interface ScribeCarryOver {
  /** The user's lasting instructions saved for the Scribe: they become instructions for this leader's items. */
  instructions?: { text: string; updatedAt?: number; at?: number };
  resultsToLine?: Record<string, PendingResult[] | PendingResult>;
  linedResults?: Record<string, number>;
  homeLines?: Record<string, HomeLineRecord>;
}

/** Lines kept per leader: enough for every thread its Home lists. */
const HOME_LINES_KEPT = 300;
/** Results not yet sent kept per thread, newest kept. */
const RESULTS_KEPT_PER_THREAD = 8;
const INSTRUCTIONS_MAX = 4000;

export class AssistantStore {
  private state: AssistantState | null = null;
  private writeChain: Promise<void> = Promise.resolve();
  private dirty = false;

  constructor(
    readonly root: string,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Loads the saved state. The first time (no file yet), `carryOver` supplies what each leader's
   * Scribe left: results it had not been sent and the lines it wrote, so the Threads list keeps
   * them. The topics file they come from is left as it was.
   */
  async load(carryOver: () => Record<string, ScribeCarryOver> = () => ({})): Promise<void> {
    if (this.state) return;
    const path = join(this.root, "assistant.json");
    try {
      const parsed = JSON.parse(await readFile(path, "utf-8")) as AssistantState;
      if (parsed?.version !== 1 || typeof parsed.leaders !== "object") throw new Error("unknown assistant format");
      this.state = parsed;
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
        console.error("[assistant] Unreadable assistant file, keeping it aside:", error);
        await rename(path, join(this.root, `assistant.unreadable-${this.now()}.json`)).catch(() => {});
      }
    }
    this.state = { version: 1, leaders: {} };
    for (const [leaderId, scribe] of Object.entries(carryOver())) {
      const record: LeaderRecord = {};
      const results = Object.entries(scribe.resultsToLine ?? {}).map(
        ([key, saved]) => [key, Array.isArray(saved) ? saved : [saved]] as const,
      );
      if (results.length) record.resultsToLine = Object.fromEntries(results);
      if (scribe.linedResults && Object.keys(scribe.linedResults).length) record.linedResults = scribe.linedResults;
      if (scribe.homeLines && Object.keys(scribe.homeLines).length) record.homeLines = scribe.homeLines;
      const text = scribe.instructions?.text?.trim();
      if (text) record.instructions = { text: text.slice(0, INSTRUCTIONS_MAX), updatedAt: this.now() };
      if (Object.keys(record).length) this.state.leaders[leaderId] = record;
    }
    this.dirty = true;
  }

  get loaded(): boolean {
    return this.state !== null;
  }

  // ─── The assistant ────────────────────────────────────────────────────────

  sessionId(): string | undefined {
    return this.s().sessionId;
  }

  /** Sets the assistant's session; a new session has been sent no instructions yet. */
  setSessionId(sessionId: string | undefined): void {
    const state = this.s();
    if (state.sessionId === sessionId) return;
    state.sessionId = sessionId;
    this.resendInstructions();
  }

  isPaused(): boolean {
    return !!this.s().paused;
  }

  setPaused(paused: boolean): void {
    this.s().paused = paused || undefined;
    this.dirty = true;
  }

  instructions(): AssistantInstructions | undefined {
    return this.s().instructions;
  }

  setInstructions(text: string): void {
    const clean = text.trim().slice(0, INSTRUCTIONS_MAX);
    this.s().instructions = clean ? { text: clean, updatedAt: this.now() } : undefined;
    this.dirty = true;
  }

  /**
   * The user's instructions, general and per leader, go again with the next message: at each server
   * start, since what a failing assistant set aside is not kept across a restart.
   */
  resendInstructions(): void {
    const state = this.s();
    state.instructionsSentAt = undefined;
    for (const record of Object.values(state.leaders)) record.instructionsSentAt = undefined;
    this.dirty = true;
  }

  /** Whether the current session has been sent the current instructions. */
  instructionsSent(): boolean {
    const state = this.s();
    return !state.instructions || state.instructionsSentAt === state.instructions.updatedAt;
  }

  /** `sent` false: a message that carried them was given up, so they go again with the next. */
  markInstructionsSent(sent = true): void {
    const state = this.s();
    state.instructionsSentAt = sent ? state.instructions?.updatedAt : undefined;
    this.dirty = true;
  }

  /** The user's messages up to this time were sent to the assistant. */
  userSeenAt(): number | undefined {
    return this.s().userSeenAt;
  }

  setUserSeenAt(at: number): void {
    this.s().userSeenAt = at;
    this.dirty = true;
  }

  // ─── Per leader ───────────────────────────────────────────────────────────

  /**
   * A new result in one of the leader's threads. It joins the thread's results not yet sent, so an
   * answer that leaves a decision to the user still reaches the assistant when its quest finishes a
   * minute later.
   */
  noteResult(leaderId: string, key: string, result: { kind: string; text: string; request?: string }): void {
    const record = this.leader(leaderId);
    const kept = [...(record.resultsToLine?.[key] ?? []), { ...result, at: this.now() }].slice(
      -RESULTS_KEPT_PER_THREAD,
    );
    record.resultsToLine = { ...record.resultsToLine, [key]: kept };
    this.dirty = true;
  }

  /**
   * The leader's threads with results not yet sent, each with its results oldest first and when the
   * newest arrived; the thread whose newest result is oldest comes first.
   */
  resultsToLine(leaderId: string): Array<{ key: string; at: number; results: PendingResult[] }> {
    return Object.entries(this.s().leaders[leaderId]?.resultsToLine ?? {})
      .filter(([, results]) => results.length > 0)
      .map(([key, results]) => ({ key, at: Math.max(...results.map((result) => result.at)), results }))
      .sort((a, b) => a.at - b.at);
  }

  /**
   * A message that carried these results was given up: they wait to be sent again, before any that
   * arrived since, within the per-thread limit.
   */
  requeueResults(leaderId: string, threads: ReadonlyArray<{ key: string; results: readonly PendingResult[] }>): void {
    const record = this.leader(leaderId);
    for (const { key, results } of threads) {
      const waiting = record.resultsToLine?.[key] ?? [];
      const known = new Set(waiting.map((result) => result.at));
      const back = results.filter((result) => !known.has(result.at));
      record.resultsToLine = { ...record.resultsToLine, [key]: [...back, ...waiting].slice(-RESULTS_KEPT_PER_THREAD) };
    }
    this.dirty = true;
  }

  /** A message carried these threads' results up to `before`; results that arrived after it stay. */
  markResultsLined(leaderId: string, keys: readonly string[], before: number): void {
    const record = this.s().leaders[leaderId];
    if (!record?.resultsToLine) return;
    for (const key of keys) {
      const results = record.resultsToLine[key] ?? [];
      const sent = results.filter((result) => result.at <= before);
      if (!sent.length) continue;
      const left = results.filter((result) => result.at > before);
      if (left.length) record.resultsToLine[key] = left;
      else delete record.resultsToLine[key];
      record.linedResults = { ...record.linedResults, [key]: Math.max(...sent.map((result) => result.at)) };
    }
    this.dirty = true;
  }

  /**
   * Saves lines of news for the leader's threads, replacing each one's earlier line, and keeps the
   * newest HOME_LINES_KEPT. A line asked for a result is about it.
   */
  setHomeLines(leaderId: string, lines: ReadonlyArray<{ key: string; text: string }>): void {
    const record = this.leader(leaderId);
    const at = this.now();
    const all = { ...record.homeLines };
    for (const line of lines) {
      const about = record.linedResults?.[line.key];
      all[line.key] = { text: line.text, at, ...(about !== undefined ? { about } : {}) };
      delete record.linedResults?.[line.key];
    }
    record.homeLines = Object.fromEntries(
      Object.entries(all)
        .sort(([, a], [, b]) => b.at - a.at)
        .slice(0, HOME_LINES_KEPT),
    );
    this.dirty = true;
  }

  /** The lines of news for the leader's threads, by quest or thread key. */
  homeLines(leaderId: string): Readonly<Record<string, HomeLineRecord>> {
    return this.s().leaders[leaderId]?.homeLines ?? {};
  }

  /** The newest line any leader's thread has for a quest or thread key. */
  newestHomeLine(key: string): HomeLineRecord | undefined {
    let newest: HomeLineRecord | undefined;
    for (const record of Object.values(this.s().leaders)) {
      const line = record.homeLines?.[key];
      if (line && (!newest || line.at > newest.at)) newest = line;
    }
    return newest;
  }

  /** The user's lasting instructions for one leader's items. */
  leaderInstructions(leaderId: string): AssistantInstructions | undefined {
    return this.s().leaders[leaderId]?.instructions;
  }

  /** Every leader with instructions of its own, by leader session ID. */
  allLeaderInstructions(): Array<{ leaderId: string; text: string }> {
    return Object.entries(this.s().leaders).flatMap(([leaderId, record]) =>
      record.instructions ? [{ leaderId, text: record.instructions.text }] : [],
    );
  }

  /** Replaces the user's instructions for one leader's items ("" clears them). */
  setLeaderInstructions(leaderId: string, text: string): void {
    const clean = text.trim().slice(0, INSTRUCTIONS_MAX);
    this.leader(leaderId).instructions = clean ? { text: clean, updatedAt: this.now() } : undefined;
    this.dirty = true;
  }

  /** Whether the current session has been sent this leader's current instructions. */
  leaderInstructionsSent(leaderId: string): boolean {
    const record = this.s().leaders[leaderId];
    return !record?.instructions || record.instructionsSentAt === record.instructions.updatedAt;
  }

  /** `sent` false: a message that carried them was given up, so they go again with the next. */
  markLeaderInstructionsSent(leaderId: string, sent = true): void {
    const record = this.leader(leaderId);
    record.instructionsSentAt = sent ? record.instructions?.updatedAt : undefined;
    this.dirty = true;
  }

  /** Counts a reminder to the leader, at most `max` a day (server's local day); false when used up. */
  countReminder(leaderId: string, max: number): boolean {
    const record = this.leader(leaderId);
    const day = new Date(this.now()).toDateString();
    const sent = record.reminders?.day === day ? record.reminders.count : 0;
    if (sent >= max) return false;
    record.reminders = { day, count: sent + 1 };
    this.dirty = true;
    return true;
  }

  flush(): Promise<void> {
    if (!this.state || !this.dirty) return this.writeChain;
    this.dirty = false;
    const json = JSON.stringify(this.state);
    this.writeChain = this.writeChain
      .then(async () => {
        await mkdir(this.root, { recursive: true });
        const tempPath = join(this.root, "assistant.json.tmp");
        await writeFile(tempPath, json, "utf-8");
        await rename(tempPath, join(this.root, "assistant.json"));
      })
      .catch((error) => console.error("[assistant] Failed to write the assistant's state:", error));
    return this.writeChain;
  }

  private leader(leaderId: string): LeaderRecord {
    const leaders = this.s().leaders;
    leaders[leaderId] ??= {};
    return leaders[leaderId];
  }

  private s(): AssistantState {
    if (!this.state) throw new Error("The assistant's state is not loaded yet.");
    return this.state;
  }
}
