import type { BrowserIncomingMessage, ContentBlock } from "../server/session-types.js";
import { questQuizIdsOf } from "./quest-quiz-messages.js";
import { isCodexLeaderRecoveryDiagnosticSourceId } from "./injected-event-message.js";
import { messageQuestThreads } from "./message-threads.js";
import { toolRelationKey } from "./tool-relation-key.js";

/**
 * Where a leader's messages are, by thread, tool and kind, so opening one thread reads that thread
 * instead of the leader's whole history. A thread window used to pass over every message a dozen
 * times; with 58,000 messages that held the server for 0.4 s and more per open (Dec 22).
 *
 * The index of a history is kept and brought up to date on each use. New messages are added at the
 * end. A replaced message is a new object, seen by comparing references. A message edited in place
 * (attached to a thread, an answer accepted, a tool call still streaming) is seen because each use
 * reads again the newest `RECHECK_ROWS` messages and a moving window of the older ones, and every
 * message after an edit is reported (`noteHistoryEdited`, from the same call that saves the edit).
 * From the first change on, the rows are taken out and added again.
 */

export type IncludeMessage = (message: BrowserIncomingMessage, historyIndex: number) => boolean;
type Messages = ReadonlyArray<BrowserIncomingMessage>;

/** What the index keeps about a message; it is indexed again when any of this changes. */
interface Row {
  message: BrowserIncomingMessage;
  included: boolean;
  /** The quest and topic threads it is routed or attached to. */
  threads: ReadonlySet<string>;
  /** The tools it calls or answers, and the tool call it runs under. */
  tools: readonly string[];
  /** The tools whose results it previews. */
  previews: readonly string[];
  content: unknown;
  contentLength: number;
  role: unknown;
}

/** Newest rows indexed again on every use: a message can still be streaming into its last block. */
const STREAMING_ROWS = 16;
/** Newest rows read again on every use: an unfinished turn's rows change until it ends. */
const RECHECK_ROWS = 512;
/** Older rows read again on every use, so an unreported edit is noticed within a few dozen uses. */
const SWEEP_ROWS = 1024;

const WRITTEN_FOR_THE_USER: ReadonlySet<string> = new Set(["leader_user_message", "markdown_report"]);
const NO_ROWS: readonly number[] = [];
const NO_KEYS: readonly string[] = [];

export class ThreadHistoryIndex {
  private readonly rows: Row[] = [];
  private readonly threads = new Map<string, number[]>();
  private readonly tools = new Map<string, number[]>();
  private readonly previews = new Map<string, number[]>();
  private readonly userRows: number[] = [];
  private readonly answerRows: number[] = [];
  private readonly turnMarks: number[] = [];
  private readonly quizRows: number[] = [];
  private readonly quizIds = new Map<number, string[]>();
  private readonly readings = new Map<string, { through: number; value: unknown }>();
  private sweepFrom = 0;
  private recheckAll = false;

  constructor(private readonly includeMessage?: IncludeMessage) {}

  /** Included messages of a quest's or topic's thread by their own routing, oldest first. */
  inThread(threadKey: string): readonly number[] {
    return this.threads.get(threadKey) ?? NO_ROWS;
  }

  /** Included messages that call or answer this tool, or run under it. */
  withTool(relation: string): readonly number[] {
    return this.tools.get(relation) ?? NO_ROWS;
  }

  /** Included result previews of this tool. */
  previewsOf(relation: string): readonly number[] {
    return this.previews.get(relation) ?? NO_ROWS;
  }

  /** Every `user_message` of the history, included or not. */
  get users(): readonly number[] {
    return this.userRows;
  }

  /** Every message written for a leader's user: those with a leader role, `leader_user_message` and reports. */
  get answers(): readonly number[] {
    return this.answerRows;
  }

  /** Every message that names a quest quiz, with the quests it names. */
  get quizzes(): ReadonlyArray<{ historyIndex: number; questIds: readonly string[] }> {
    return this.quizRows.map((historyIndex) => ({ historyIndex, questIds: this.quizIds.get(historyIndex)! }));
  }

  /** The included messages that start or end a turn. */
  get turns(): readonly number[] {
    return this.turnMarks;
  }

  included(historyIndex: number): boolean {
    return this.rows[historyIndex]?.included ?? false;
  }

  threadsOf(historyIndex: number): ReadonlySet<string> {
    return this.rows[historyIndex]!.threads;
  }

  toolsOf(historyIndex: number): readonly string[] {
    return this.rows[historyIndex]!.tools;
  }

  previewToolsOf(historyIndex: number): readonly string[] {
    return this.rows[historyIndex]!.previews;
  }

  /**
   * What `name` reads from the history's first messages, kept and read on from use to use instead of from
   * the start. `readOn` takes the value read so far (undefined at first) on over the rows `from` to `to`.
   * The newest messages, which can still change, are left to the caller: it reads the rows from `through`
   * on into a copy. A change of an earlier message starts the reading over. With `atMost` it reads no
   * further than there, for reading a long history in steps ahead of its first use.
   */
  readFromStart<T>(
    name: string,
    readOn: (value: T | undefined, from: number, to: number) => T,
    atMost = Number.POSITIVE_INFINITY,
  ): { value: T; through: number } {
    const kept = this.readings.get(name) as { through: number; value: T } | undefined;
    const from = kept?.through ?? 0;
    const through = Math.max(from, Math.min(atMost, this.rows.length - RECHECK_ROWS));
    const reading = { through, value: readOn(kept?.value, from, through) };
    this.readings.set(name, reading);
    return reading;
  }

  /** Every row is read again on the next `sync`. */
  noteEdited(): void {
    this.recheckAll = true;
  }

  /** Brings the index up to date with `messages`. */
  sync(messages: Messages): void {
    const from = this.firstChange(messages);
    this.recheckAll = false;
    this.removeFrom(from);
    this.extend(messages, messages.length);
  }

  /** Adds the messages before `through` that it does not have yet; the next `sync` checks and completes it. */
  extend(messages: Messages, through: number): void {
    for (let index = this.rows.length; index < through; index++) this.add(messages[index]!, index);
  }

  private firstChange(messages: Messages): number {
    const end = Math.max(0, Math.min(this.rows.length, messages.length) - STREAMING_ROWS);
    let same = 0;
    while (same < end && this.rows[same]!.message === messages[same]) same++;
    const tail = Math.max(0, end - RECHECK_ROWS);
    const sweep = this.sweepFrom < tail ? this.sweepFrom : 0;
    this.sweepFrom = sweep + SWEEP_ROWS;
    const spans = this.recheckAll
      ? [[0, end]]
      : [
          [sweep, Math.min(tail, sweep + SWEEP_ROWS)],
          [tail, end],
        ];
    for (const [start, stop] of spans) {
      for (let index = start!; index < Math.min(stop!, same); index++) {
        if (this.edited(this.rows[index]!, index)) same = index;
      }
    }
    return same;
  }

  private edited(row: Row, index: number): boolean {
    const { message } = row;
    const content = contentOf(message);
    return (
      row.content !== content ||
      row.contentLength !== lengthOf(content) ||
      row.role !== roleOf(message) ||
      row.included !== this.includes(message, index) ||
      this.rerouted(row, index)
    );
  }

  /** Whether the message's threads changed. How it belongs to them can change alone (attached, then handed off). */
  private rerouted(row: Row, index: number): boolean {
    const threads = messageQuestThreads(row.message);
    if (threads === row.threads) return false;
    if (!sameKeys(row.threads, threads)) return true;
    row.threads = threads;
    this.forgetReadings(index);
    return false;
  }

  private forgetReadings(from: number): void {
    for (const [name, { through }] of this.readings) if (through > from) this.readings.delete(name);
  }

  private includes(message: BrowserIncomingMessage, index: number): boolean {
    return !this.includeMessage || this.includeMessage(message, index);
  }

  private add(message: BrowserIncomingMessage, index: number): void {
    const content = contentOf(message);
    const row: Row = {
      message,
      included: this.includes(message, index),
      threads: messageQuestThreads(message),
      tools: toolRelations(message),
      previews: previewRelations(message),
      content,
      contentLength: lengthOf(content),
      role: roleOf(message),
    };
    this.rows.push(row);
    if (message.type === "user_message") this.userRows.push(index);
    if (row.role != null || WRITTEN_FOR_THE_USER.has(message.type)) this.answerRows.push(index);
    const quizIds = questQuizIdsOf(message);
    if (quizIds.length > 0) {
      this.quizRows.push(index);
      this.quizIds.set(index, quizIds);
    }
    if (!row.included) return;
    if (startsConversationTurn(message) || message.type === "result") this.turnMarks.push(index);
    for (const key of row.threads) append(this.threads, key, index);
    for (const key of row.tools) append(this.tools, key, index);
    for (const key of row.previews) append(this.previews, key, index);
  }

  private removeFrom(from: number): void {
    this.forgetReadings(from);
    for (let index = this.rows.length - 1; index >= from; index--) {
      const row = this.rows.pop()!;
      for (const key of row.threads) dropLast(this.threads, key, index);
      for (const key of row.tools) dropLast(this.tools, key, index);
      for (const key of row.previews) dropLast(this.previews, key, index);
      this.quizIds.delete(index);
    }
    for (const list of [this.userRows, this.answerRows, this.turnMarks, this.quizRows]) {
      while (list.length > 0 && list[list.length - 1]! >= from) list.pop();
    }
  }
}

const EVERY_MESSAGE: IncludeMessage = () => true;
const indexes = new WeakMap<Messages, Map<IncludeMessage, ThreadHistoryIndex>>();

/** The index of `messages`, up to date, over the messages `includeMessage` accepts (all without it). */
export function threadHistoryIndex(messages: Messages, includeMessage?: IncludeMessage): ThreadHistoryIndex {
  const index = keptIndex(messages, includeMessage);
  if (!readNow?.synced.has(index)) {
    index.sync(messages);
    readNow?.synced.add(index);
  }
  return index;
}

/**
 * The index of `messages` with at least those before `through`, for reading a long history in steps ahead
 * of its first use. It may be behind on later changes, which its next use catches up on.
 */
export function extendThreadHistoryIndex(
  messages: Messages,
  includeMessage: IncludeMessage | undefined,
  through: number,
): ThreadHistoryIndex {
  const index = keptIndex(messages, includeMessage);
  index.extend(messages, through);
  return index;
}

function keptIndex(messages: Messages, includeMessage: IncludeMessage | undefined): ThreadHistoryIndex {
  let byFilter = indexes.get(messages);
  if (!byFilter) indexes.set(messages, (byFilter = new Map()));
  const filter = includeMessage ?? EVERY_MESSAGE;
  let index = byFilter.get(filter);
  if (!index) {
    // A caller that makes its filter anew each time gets an index of its own; the last one is kept.
    if (byFilter.size >= 2) byFilter.delete(byFilter.keys().next().value!);
    byFilter.set(filter, (index = new ThreadHistoryIndex(includeMessage)));
  }
  return index;
}

/**
 * The index of `messages` when something keeps one, else null. For passes over a whole history that
 * also run on histories nobody opens and on copies, where building an index costs more than the pass.
 */
export function keptThreadHistoryIndex(messages: Messages, includeMessage?: IncludeMessage): ThreadHistoryIndex | null {
  const kept = indexes.get(messages)?.has(includeMessage ?? EVERY_MESSAGE);
  return kept ? threadHistoryIndex(messages, includeMessage) : null;
}

/** The reading in progress: the indexes it brought up to date, and what it worked out from a history. */
let readNow: { synced: Set<ThreadHistoryIndex>; values: Map<string, { messages: Messages; value: unknown }> } | null =
  null;

/**
 * Runs `read`, which changes no history, bringing each index it uses up to date only once and
 * working out what `oncePerReading` names only once.
 */
export function readHistoryOnce<T>(read: () => T): T {
  if (readNow) return read();
  readNow = { synced: new Set(), values: new Map() };
  try {
    return read();
  } finally {
    readNow = null;
  }
}

/** `compute()`, once per reading and history: a fact several threads of one window ask for. */
export function oncePerReading<T>(name: string, messages: Messages, compute: () => T): T {
  if (!readNow) return compute();
  const known = readNow.values.get(name);
  if (known?.messages === messages) return known.value as T;
  const value = compute();
  readNow.values.set(name, { messages, value });
  return value;
}

/** Stored messages of this history were edited in place. */
export function noteHistoryEdited(messages: Messages): void {
  for (const index of indexes.get(messages)?.values() ?? []) index.noteEdited();
}

/** A message that starts a conversation turn: any user message but a recovery diagnostic. */
export function startsConversationTurn(
  message: BrowserIncomingMessage | undefined,
): message is Extract<BrowserIncomingMessage, { type: "user_message" }> {
  return message?.type === "user_message" && !isCodexLeaderRecoveryDiagnosticSourceId(message.agentSource?.sessionId);
}

function toolRelations(message: BrowserIncomingMessage): readonly string[] {
  const parent = (message as { parent_tool_use_id?: unknown }).parent_tool_use_id;
  if (message.type !== "assistant" && typeof parent !== "string") return NO_KEYS;
  const keys = new Set<string>();
  for (const block of message.type === "assistant" ? message.message.content : []) {
    const id = toolIdOf(block);
    if (id) keys.add(toolRelationKey(message, id));
  }
  if (typeof parent === "string") keys.add(toolRelationKey(message, parent));
  return [...keys];
}

function toolIdOf(block: ContentBlock): string | null {
  if (block.type === "tool_use") return block.id;
  return block.type === "tool_result" ? block.tool_use_id : null;
}

function previewRelations(message: BrowserIncomingMessage): readonly string[] {
  if (message.type !== "tool_result_preview") return NO_KEYS;
  return [...new Set(message.previews.map((preview) => toolRelationKey(message, preview.tool_use_id)))];
}

function contentOf(message: BrowserIncomingMessage): unknown {
  if (message.type === "assistant") return message.message.content;
  if (message.type === "user_message" || message.type === "leader_user_message") return message.content;
  return message.type === "tool_result_preview" ? message.previews : undefined;
}

function lengthOf(content: unknown): number {
  return typeof content === "string" || Array.isArray(content) ? content.length : 0;
}

function roleOf(message: BrowserIncomingMessage): unknown {
  return message.type === "assistant" ? message.leaderThreadRole : undefined;
}

function sameKeys(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  if (left === right) return true;
  return left.size === right.size && [...left].every((key) => right.has(key));
}

function append(lists: Map<string, number[]>, key: string, index: number): void {
  const list = lists.get(key);
  if (list) list.push(index);
  else lists.set(key, [index]);
}

function dropLast(lists: Map<string, number[]>, key: string, index: number): void {
  const list = lists.get(key);
  if (!list || list[list.length - 1] !== index) return;
  if (list.length === 1) lists.delete(key);
  else list.pop();
}
