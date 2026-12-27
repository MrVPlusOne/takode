import {
  type Batch,
  type BatchBudget,
  type BatchDefaults,
  type BatchItem,
  type BatchItemAttempt,
  type BatchItemDecision,
  type BatchItemSpec,
  type BatchWake,
  batchWakeText,
  BATCH_HOLDER_PREFIX,
  BATCH_ITEM_KEY_PATTERN,
  BATCH_MESSAGE_SOURCE,
  BATCH_MESSAGE_TAG,
  BATCH_NAME_PATTERN,
  FINISHED_ITEM_STATES,
  waitsForPilot,
  batchProgress,
  formatBatchProgress,
  parseItemReportOutcome,
} from "../shared/batches.js";
import { formatQuestJourneyDuration as formatDuration } from "../shared/quest-journey.js";
import {
  COUNCIL_MESSAGE_SOURCE,
  COUNCIL_MESSAGE_TAG,
  type CouncilBackend,
  councilMemberList,
  type CouncilAdditionResult,
  type CouncilAnswerKind,
  councilProgressText,
  isCouncilRunning,
} from "../shared/council.js";
import type { BackgroundTaskInfo } from "./bridge/adapter-interface.js";
import type { BatchStore } from "./batch-store.js";
import { MIN_COUNCIL_MEMBERS } from "../shared/council-members.js";
import { CouncilAnswers } from "./council-answers.js";
import { ANSWER_ROUND_TASK, LONG_COMMAND_ADVICE, stalledMemberMessage } from "./council-messages.js";
import { CouncilRunner, memberBrief, newCouncilMembers } from "./council-runner.js";
import type { ResourceLeaseManager } from "./resource-lease-manager.js";

/** How often running items are checked, pool slots renewed and waiting reports sent. */
export const BATCH_SWEEP_INTERVAL_MS = 30_000;
/** An item that has not answered its brief this long after starting, and is not working, failed to start. */
const ITEM_START_TIMEOUT_MS = 15 * 60_000;
/** An item that waits this long for an answer to a prompt is stopped and failed, freeing its pool slot. */
export const ITEM_PROMPT_WAIT_MS = 30 * 60_000;
/** A running item whose process has been gone this long, without its turn ending, failed. */
const ITEM_PROCESS_GONE_MS = 2 * 60_000;
/** Reports wait this long after the user or the leader interrupted the owner, unless its next turn ends first. */
const OWNER_INTERRUPT_HOLD_MS = 10 * 60_000;
/** A batch, closed or not, that has not run for this long loses its items' transcripts; briefs and reports stay. */
const TRANSCRIPT_KEEP_MS = 30 * 24 * 60 * 60_000;
/**
 * Closed batches are kept this long for `batch list --all` and reading items later, then dropped,
 * unless an item session is still kept for its work.
 */
const CLOSED_BATCH_KEEP_MS = 30 * 24 * 60 * 60_000;
/** Pool slots are renewed by every sweep and lapse this long after the last one (a stopped server). */
const ITEM_SLOT_TTL_MS = 5 * 60_000;
/** Tells the owner to look at a report that names no outcome. */
const UNCLEAR_REPORT_NOTE =
  "its report does not start with Done, Blocked or Failed, so check it: mark the item if its piece is finished, or send it what it asks for";
/** This many items failing one after another reach the owner before the batch is done. */
const FAILURES_IN_A_ROW = 3;
/** Longest report kept per item. */
const MAX_REPORT_CHARS = 20_000;
/** Report text one message to the owner carries in total; longer reports are one command away. */
const DELIVERY_REPORT_BUDGET_CHARS = 24_000;
const MIN_REPORT_CHARS_PER_ITEM = 600;
const MAX_ITEMS_PER_BATCH = 500;
/** An ended council keeps its members this long for follow-up questions, then archives them. */
export const COUNCIL_FOLLOW_UP_MS = 24 * 60 * 60_000;
const MAX_CONCURRENCY = 50;
const DEFAULT_CONCURRENCY = 4;

/** Who is asking: the session behind a `takode batch` command. */
export interface BatchCaller {
  sessionId: string;
  isLeader: boolean;
}

/** An item's session as the manager needs to see it. */
export interface BatchSessionView {
  archived: boolean;
  /** Working on a turn, or paused: either way it is not ready for new input. */
  generating: boolean;
  pendingPermissions: number;
  /** What its open prompt asks, in a line, and the tool asking, when it has one. */
  promptSummary?: string;
  promptTool?: string;
  /** Its backend process is running or starting (not stopped or exited). */
  processRunning: boolean;
  lastActivityAt: number;
  /** Its latest completed message or finished tool call. */
  lastProgressAt?: number;
  /** Council members only: when the user or another session last wrote to it. */
  writtenToAt?: number;
  /** Council members only: the latest sign of work from its sub-agents. */
  subagentsActiveAt?: number;
  /** A message to it waits to reach its backend, so a turn that ends now did not answer it. */
  queuedInput?: boolean;
  /** It waits in line for a lease, or a command of its waits for a pool slot. */
  queuedForSlot?: boolean;
}

export interface StartedItemSession {
  sessionId: string;
  sessionNum: number | null;
  hostId?: string;
  /** For worktree items: its branch and the commit it started from. */
  branch?: string;
  baseCommit?: string;
}

export interface BatchManagerDeps {
  store: BatchStore;
  now?: () => number;
  /** The session that holds the quest in progress, or null. */
  questOwner: (questId: string) => Promise<string | null>;
  /** The leader herding a session, if any. */
  leaderOf: (sessionId: string) => string | undefined;
  /** Whether a session exists and is not archived. */
  sessionLive: (sessionId: string) => boolean;
  sessionNum: (sessionId: string) => number | null;
  /** Create an item's session (and worktree); its brief is sent separately. */
  startItemSession: (batch: Batch, item: BatchItem) => Promise<StartedItemSession>;
  /** Give a session a message; `source` tells it apart in the feed, `questId` routes it to the quest's thread when the session is a leader. */
  send: (
    sessionId: string,
    text: string,
    source: { sessionId: string; sessionLabel?: string },
    questId?: string,
  ) => void;
  /** The branch the owner's checkout is on, or null when it is on none (detached, or no Git checkout). */
  ownerBranch: (ownerSessionId: string) => string | null;
  /** Item sessions that exist and are not archived, with the batch item they were started for. */
  itemSessions: () => { sessionId: string; batchId: string; itemKey: string }[];
  sessionView: (sessionId: string) => BatchSessionView | null;
  /**
   * The session's last top-level answer, when it answered its latest message:
   * null while that message still waits for a reply.
   */
  lastReply: (sessionId: string) => string | null;
  /** Whether something will start the session's next turn: a timer, a background job, a lease queue. */
  hasResumeSource: (sessionId: string) => boolean;
  /** A worktree item's commit and uncommitted file count; throws, or gives no count, when it cannot tell. */
  readCheckout: (item: BatchItem, sessionId: string) => Promise<{ commit?: string; uncommitted?: number } | null>;
  /**
   * Keep the session's full conversation, as its backend wrote it, in a lasting place (backends
   * delete old transcripts) under `name`; returns where it is, or undefined when there is none.
   */
  preserveTranscript: (sessionId: string, name: string) => Promise<string | undefined>;
  /** Delete the transcripts kept for a batch. */
  dropTranscripts?: (batchId: string) => Promise<void>;
  /**
   * Delete the backend's own file of an archived item's conversation, unless the session was used
   * after its batch stopped at `stoppedAt` or something else needs it; fails while its machine is offline.
   */
  dropOriginal?: (sessionId: string, batchId: string, stoppedAt: number) => Promise<void>;
  /**
   * Archive an item's session, keeping only `summary` of its stored conversation. Its worktree goes
   * only when it holds no uncommitted files, unless `discardUncommitted`.
   */
  retireSession: (
    sessionId: string,
    summary: string,
    source?: { sessionId: string; sessionLabel?: string },
    discardUncommitted?: boolean,
  ) => Promise<void>;
  /**
   * Stop a finished item's process so it holds no memory while the owner reads its report; a later
   * message starts it again in the same conversation.
   */
  stopSession?: (sessionId: string) => Promise<void>;
  interrupt: (sessionId: string) => Promise<unknown>;
  leases?: Pick<ResourceLeaseManager, "hold" | "renewHold" | "releaseHold" | "registerSystemOwner">;
  /** The batch changed; the UI may refresh. */
  changed?: (batch: Batch) => void;
  /** Cancel a session's timers. */
  cancelTimers?: (sessionId: string) => Promise<void>;
  /** Runs a check shortly after an item's turn ends, once its background jobs show (default: 2 s later). */
  afterTurnEnd?: (run: () => void) => void;
  /** Where council members' answers are kept (default: `~/.companion/batches/councils`). */
  councilAnswers?: CouncilAnswers;
}

export interface CreateCouncilInput {
  title: string;
  /** The question and what to read, as the asker wrote it. */
  brief: string;
  /** The thread it is asked in; `main` outside leaders. */
  threadKey: string;
  /** In the user's order: the first one merges when it can. */
  members: { key: string; name: string; backend: CouncilBackend; model?: string; effort?: string; focus?: string }[];
  /** The folder members start in. */
  cwd: string;
}

export interface CreateBatchInput {
  questId: string;
  name: string;
  owner?: string;
  items: BatchItemSpec[];
  preamble?: string;
  defaults: BatchDefaults;
  pool?: string;
  concurrency?: number;
  wake?: BatchWake;
  deadlineMs?: number;
  /** Start only this many items (the first ones) until the owner releases the batch. */
  pilot?: number;
}

export class BatchError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 404 | 409 = 400,
  ) {
    super(message);
  }
}

/**
 * Runs batches: starts their items as pool slots and the batch's concurrency
 * allow, notices when an item has finished (its turn ended and nothing will
 * resume it), records its report and checkout in the manifest, tells the owner,
 * and archives items the owner has dealt with. Items are light sessions no
 * leader herds, so they use no worker slots and never wake a leader.
 */
export class BatchManager {
  private readonly now: () => number;
  private batches: Batch[] = [];
  private budgets: BatchBudget[] = [];
  /** Item session id -> its batch and key. */
  private readonly itemsBySession = new Map<string, { batchId: string; key: string }>();
  /** Items stopped once already for making no progress in their current round. */
  private readonly nudged = new Set<string>();
  /** Running items whose process is gone, and since when. */
  private readonly processGoneSince = new Map<string, number>();
  /** Batches whose old conversations could not be deleted, logged once each. */
  private readonly dropFailures = new Set<string>();
  /** Owners whose last turn the user or leader interrupted: their reports wait (until when). */
  private readonly ownerHeldUntil = new Map<string, number>();
  private readonly pumps = new Map<string, Promise<void>>();
  /** Report deliveries started by turn ends, awaited by tests. */
  private readonly deliveries = new Set<Promise<void>>();
  private readonly councils: CouncilRunner;
  readonly councilAnswers: CouncilAnswers;
  private loaded = false;

  constructor(private readonly deps: BatchManagerDeps) {
    this.now = deps.now ?? Date.now;
    this.councilAnswers = deps.councilAnswers ?? new CouncilAnswers();
    this.councils = new CouncilRunner(
      {
        now: this.now,
        send: (sessionId, text, source) => this.deps.send(sessionId, text, source),
        lastReply: (sessionId) => this.deps.lastReply(sessionId),
        hasResumeSource: (sessionId) => this.deps.hasResumeSource(sessionId),
        lastProgressAt: (sessionId) => this.deps.sessionView(sessionId)?.lastProgressAt ?? 0,
        interrupt: (sessionId) => this.deps.interrupt(sessionId),
        finish: (batch, item, state, report) => this.finish(batch, item, state, report),
        queueRound: (_batch, item, message) => this.queueRound(item, message),
        startOver: (batch, item, opening) => this.startOver(batch, item, opening),
        archive: (batch, item) => this.retire(batch, item),
        askerCanHear: (batch) => this.ownerCanHear(batch),
        tellAsker: (batch, text) => this.sendOwner(batch, text),
        sessionLabel: (item) => (item.sessionNum != null ? `#${item.sessionNum}` : undefined),
        savedAndPump: async (batch) => {
          await this.saved(batch);
          void this.pump(batch);
        },
        checkLater: (batch, item, ms) => {
          setTimeout(() => void this.settleAndSave(batch, item), ms).unref?.();
        },
      },
      this.councilAnswers,
    );
  }

  async start(): Promise<void> {
    const data = await this.deps.store.load();
    this.prune(data);
    this.batches = data.batches;
    this.budgets = data.budgets;
    for (const batch of this.batches) {
      for (const item of batch.items) {
        if (item.sessionId) this.itemsBySession.set(item.sessionId, { batchId: batch.id, key: item.key });
        // A start the last server did not finish: a session it made gets its brief, else the item waits again.
        if (item.state === "starting") {
          item.state = "queued";
          if (item.sessionId) item.pendingMessage ??= briefText(batch, item);
          item.attempt = Math.max(0, item.attempt - 1);
        }
      }
    }
    await this.retireStrays();
    this.loaded = true;
    this.deps.leases?.registerSystemOwner(BATCH_HOLDER_PREFIX, (lease) => {
      const batch = this.batchOfHolder(lease.holderId ?? "");
      if (batch) void this.pump(batch);
    });
    for (const batch of this.openBatches()) void this.pump(batch);
  }

  /** Open batches (and closed ones that still keep work, or all with `includeClosed`), without councils. */
  list(filter: { questId?: string; ownerSessionId?: string; includeClosed?: boolean } = {}): Batch[] {
    return this.batches.filter(
      (batch) =>
        !batch.council &&
        (!filter.questId || batch.questId === filter.questId) &&
        (!filter.ownerSessionId || batch.ownerSessionId === filter.ownerSessionId) &&
        (filter.includeClosed || !batch.closedAt || this.keptSessions(batch).length > 0),
    );
  }

  /**
   * Item sessions of a batch that still exist although it is closed: kept, not archived, for the
   * uncommitted work in their worktrees. Such a batch stays listed and is never dropped.
   */
  keptSessions(batch: Batch): string[] {
    if (!batch.closedAt) return [];
    const sessions = batch.items.flatMap((item) => [
      ...(item.sessionId && !item.archived ? [item.sessionId] : []),
      ...(item.attempts ?? []).flatMap((attempt) =>
        attempt.sessionId && !attempt.archived ? [attempt.sessionId] : [],
      ),
    ]);
    return sessions.filter((sessionId) => this.deps.sessionLive(sessionId));
  }

  /** Councils, newest first: the open ones, or all still on record. */
  listCouncils(filter: { askerSessionId?: string; includeClosed?: boolean } = {}): Batch[] {
    return this.batches
      .filter(
        (batch) =>
          batch.council &&
          (!filter.askerSessionId || batch.ownerSessionId === filter.askerSessionId) &&
          (filter.includeClosed || !batch.closedAt),
      )
      .reverse();
  }

  get(batchId: string): Batch | undefined {
    return this.batches.find((batch) => batch.id === batchId);
  }

  budgetFor(questId: string): BatchBudget | undefined {
    return this.budgets.find((budget) => budget.questId === questId);
  }

  /** The batch and item a session runs, if it is a batch item. */
  itemOf(sessionId: string): { batch: Batch; item: BatchItem } | null {
    const ref = this.itemsBySession.get(sessionId);
    const batch = ref ? this.get(ref.batchId) : undefined;
    const item = batch?.items.find((candidate) => candidate.key === ref?.key);
    return batch && item ? { batch, item } : null;
  }

  /** Whether `callerId` may direct an item's session (send to it, answer it): its owner or the owner's leader. */
  mayDirect(callerId: string, itemSessionId: string): boolean {
    const found = this.itemOf(itemSessionId);
    if (!found) return false;
    const owner = found.batch.ownerSessionId;
    return callerId === owner || this.deps.leaderOf(owner) === callerId;
  }

  /** Whether a session is an item that waits in line for a lease or for its command's pool slot. */
  queuedForSlot(sessionId: string): boolean {
    return !!this.itemOf(sessionId) && this.deps.sessionView(sessionId)?.queuedForSlot === true;
  }

  /**
   * The owner's batches that still have items to finish, as background jobs:
   * the board's stall check and quiet turns then see the owner waiting on them,
   * for as long as their items show signs of life.
   */
  backgroundTasks(ownerSessionId: string): BackgroundTaskInfo[] {
    const running = this.listCouncils({ askerSessionId: ownerSessionId }).filter((batch) =>
      isCouncilRunning(batch.council!.phase),
    );
    return (
      this.list({ ownerSessionId })
        // A batch waiting for its owner to release it is the owner's move, not a wait.
        .filter((batch) => batch.items.some((item) => !FINISHED_ITEM_STATES.has(item.state)) && !this.pilotDone(batch))
        .concat(running)
        .map((batch) => {
          const activeAt = Math.max(batch.createdAt, ...batch.items.map(itemActiveAt));
          return {
            taskId: `batch:${batch.id}`,
            ...(batch.council ? { council: { id: batch.id, threadKey: batch.questId } } : {}),
            description: batch.council
              ? `AI council "${batch.council.title}": ${councilProgressText({ ...batch.council, members: councilMemberList(batch.council) })}`
              : `batch ${batch.name}: ${formatBatchProgress(batchProgress(batch))}`,
            startedAt: batch.createdAt,
            activeAt,
            ...(batch.deadline ? { expectedMs: batch.deadline - batch.createdAt } : {}),
          };
        })
    );
  }

  async create(input: CreateBatchInput, caller: BatchCaller): Promise<Batch> {
    this.assertLoaded();
    const name = input.name.trim();
    if (!BATCH_NAME_PATTERN.test(name)) {
      throw new BatchError("A batch name is 1-64 letters, digits, dots, dashes or underscores, starting with one");
    }
    const ownerSessionId = await this.deps.questOwner(input.questId);
    if (!ownerSessionId) throw new BatchError(`${input.questId} has no owner working on it`, 409);
    if (input.owner && input.owner !== ownerSessionId) {
      throw new BatchError(`The owner of ${input.questId} is another session`, 409);
    }
    if (this.list({ questId: input.questId }).some((batch) => batch.name === name)) {
      throw new BatchError(`${input.questId} already has an open batch named ${name}`, 409);
    }
    const concurrency = clampConcurrency(input.concurrency ?? DEFAULT_CONCURRENCY);
    this.authorizeCreate(input.questId, ownerSessionId, caller, input.items.length, concurrency);
    const defaults = { ...input.defaults };
    if (defaults.worktree) {
      const branch = this.deps.ownerBranch(ownerSessionId);
      if (!branch)
        throw new BatchError("The owner's checkout is on no branch, so items have nothing to start from", 409);
      defaults.baseBranch = branch;
    } else if (!defaults.cwd) {
      // Items run without the owner watching; sharing its checkout by default would let them change it.
      throw new BatchError("Give items a folder of their own with --cwd, or a worktree each with --worktree");
    }
    const now = this.now();
    const batch: Batch = {
      id: `bt-${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}`,
      name,
      questId: input.questId,
      ownerSessionId,
      createdBy: caller.sessionId,
      createdAt: now,
      ...(input.preamble?.trim() ? { preamble: input.preamble.trim() } : {}),
      defaults,
      ...(this.deps.leaderOf(ownerSessionId) ? { leaderSessionId: this.deps.leaderOf(ownerSessionId) } : {}),
      ...(input.pool ? { pool: input.pool } : {}),
      concurrency,
      wake: input.wake ?? "done",
      ...(input.deadlineMs ? { deadline: now + input.deadlineMs } : {}),
      items: newItems(input.items, [], now, caller.sessionId),
    };
    if (input.pilot !== undefined) {
      if (!Number.isInteger(input.pilot) || input.pilot < 1 || input.pilot >= batch.items.length) {
        throw new BatchError(`--pilot must be a whole number from 1 to ${batch.items.length - 1}`);
      }
      batch.pilotKeys = batch.items.slice(0, input.pilot).map((item) => item.key);
    }
    this.batches.push(batch);
    await this.saved(batch);
    void this.pump(batch);
    return batch;
  }

  /**
   * Start an AI council for the session that asks. It owns the members
   * like a batch's items, whatever thread it asks in. `CouncilRunner` moves the rounds on.
   */
  async createCouncil(input: CreateCouncilInput, caller: BatchCaller): Promise<Batch> {
    this.assertLoaded();
    if (this.itemOf(caller.sessionId))
      throw new BatchError("A council member or batch item cannot call a council", 403);
    const leader = this.deps.leaderOf(caller.sessionId);
    if (leader && !caller.isLeader) {
      throw new BatchError("Ask your leader to call the council: the answer comes to the session that called it", 403);
    }
    const title = input.title.trim();
    if (!title || title.length > 120) throw new BatchError("A council needs a title of at most 120 characters");
    if (!input.brief.trim()) throw new BatchError("The brief is empty");
    const { members } = input;
    if (members.length < MIN_COUNCIL_MEMBERS) throw new BatchError("A council needs at least two members", 409);
    const now = this.now();
    const batch: Batch = {
      id: `ac-${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}`,
      name: title,
      questId: input.threadKey,
      ownerSessionId: caller.sessionId,
      createdBy: caller.sessionId,
      createdAt: now,
      preamble: input.brief.trim(),
      defaults: { backend: members[0]!.backend, worktree: false, cwd: input.cwd },
      // Members run with the asker's permissions, or its leader's when it has one.
      leaderSessionId: leader ?? caller.sessionId,
      concurrency: members.length,
      wake: "done",
      items: newItems(
        members.map(({ key, backend, model, effort }) => ({
          key,
          brief: ANSWER_ROUND_TASK,
          backend,
          ...(model ? { model } : {}),
          ...(effort ? { effort } : {}),
        })),
        [],
        now,
        caller.sessionId,
      ),
      council: { title, phase: "answer", members: newCouncilMembers(members) },
    };
    this.batches.push(batch);
    await this.saved(batch);
    void this.pump(batch);
    return batch;
  }

  /** A council member hands in its answer for the current round. */
  async handIn(sessionId: string, answer: CouncilAnswerKind, text: string) {
    this.assertLoaded();
    const found = this.itemOf(sessionId);
    if (!found?.batch.council || found.batch.closedAt)
      throw new BatchError("Only a council member hands in answers", 403);
    if (!text.trim()) throw new BatchError("The answer is empty");
    return this.asBatchError(this.councils.handIn(found.batch, found.item, answer, text.trim()));
  }

  /** Give a member a fresh session now, instead of waiting for it to get stuck. */
  async replaceMember(councilId: string, member: string, caller: BatchCaller): Promise<Batch> {
    const { batch, item } = this.councilMember(councilId, member, caller);
    await this.asBatchError(this.councils.replace(batch, item));
    return batch;
  }

  /** Let a member go on that was stopped by hand, or that waits after a failed turn. */
  async continueMember(councilId: string, member: string, caller: BatchCaller): Promise<Batch> {
    const { batch, item } = this.councilMember(councilId, member, caller);
    await this.asBatchError(this.councils.continueNow(batch, item));
    return batch;
  }

  private councilMember(councilId: string, member: string, caller: BatchCaller) {
    const batch = this.openCouncil(councilId);
    this.authorize(batch, caller);
    const item = batch.items.find((candidate) => candidate.key === member);
    if (!item) {
      const members = batch.items.map(({ key }) => key).join(", ");
      throw new BatchError(`${member} is not in this council; its members are ${members}`, 404);
    }
    return { batch, item };
  }

  /** Add something while the council runs, for every member or only one; says what that does for each. */
  async addToCouncil(
    councilId: string,
    member: string,
    text: string,
    caller: BatchCaller,
  ): Promise<CouncilAdditionResult> {
    const { batch, item } =
      member === "all"
        ? { batch: this.openCouncil(councilId), item: null }
        : this.councilMember(councilId, member, caller);
    this.authorize(batch, caller);
    if (!text.trim()) throw new BatchError("The message is empty");
    return this.asBatchError(this.councils.add(batch, text.trim(), item?.key));
  }

  /** Ask members of an ended council a follow-up; their replies reach the caller as they come. */
  async askMembers(councilId: string, member: string, question: string, caller: BatchCaller): Promise<string[]> {
    const batch = this.openCouncil(councilId);
    this.authorize(batch, caller);
    if (!question.trim()) throw new BatchError("The question is empty");
    if (isCouncilRunning(batch.council!.phase)) {
      throw new BatchError(
        "The council is still running. Add something to its question with `takode council add`, or ask when you have its answer",
        409,
      );
    }
    const targets = this.select(batch, member === "all" ? "all" : [member]).filter(
      (item) =>
        item.sessionId &&
        !item.archived &&
        FINISHED_ITEM_STATES.has(item.state) &&
        !batch.council!.members[item.key]!.asked,
    );
    if (targets.length === 0) throw new BatchError(`${member} has no session free to answer`, 409);
    for (const item of targets) this.councils.ask(batch, item, question.trim());
    await this.saved(batch);
    void this.pump(batch);
    return targets.map((item) => item.key);
  }

  /** Archive a council's members; one that still runs is stopped without a result. */
  async closeCouncil(councilId: string, caller: BatchCaller | null): Promise<Batch> {
    const batch = this.openCouncil(councilId);
    if (caller) this.authorize(batch, caller);
    return this.closeBatch(batch, "the council was closed");
  }

  private openCouncil(councilId: string): Batch {
    this.assertLoaded();
    const batch = this.get(councilId);
    if (!batch?.council) throw new BatchError(`No council ${councilId}`, 404);
    if (batch.closedAt) throw new BatchError("This council is closed", 409);
    return batch;
  }

  private async asBatchError<T>(result: Promise<T>): Promise<T> {
    try {
      return await result;
    } catch (error) {
      throw new BatchError(error instanceof Error ? error.message : String(error), 409);
    }
  }

  /** After checking the pilot items' reports, let the rest of the batch start. */
  async release(batchId: string, caller: BatchCaller): Promise<Batch> {
    const batch = this.openBatch(batchId);
    this.authorize(batch, caller);
    if (!batch.pilotKeys) throw new BatchError(`Batch ${batch.name} has no pilot`);
    if (batch.pilotReleased) throw new BatchError(`Batch ${batch.name} was released already`, 409);
    batch.pilotReleased = true;
    await this.saved(batch);
    void this.pump(batch);
    return batch;
  }

  /** Change when the owner hears about finished items; reports it already waits for go by the new mode. */
  async setWake(batchId: string, wake: BatchWake, caller: BatchCaller): Promise<Batch> {
    const batch = this.openBatch(batchId);
    this.authorize(batch, caller);
    batch.wake = wake;
    await this.flush(batch);
    await this.saved(batch);
    return batch;
  }

  /** The owner read these items' whole reports by itself, so they are not sent to it again. */
  async noteRead(batchId: string, keys: string[], caller: BatchCaller): Promise<void> {
    const batch = this.get(batchId);
    if (!batch?.pending?.length || batch.council || caller.sessionId !== batch.ownerSessionId) return;
    dropPending(
      batch,
      batch.items.filter((item) => keys.includes(item.key)),
    );
    await this.saved(batch);
  }

  /** All pilot items have finished and other items wait for the owner to release them. */
  private pilotDone(batch: Batch): boolean {
    if (!batch.pilotKeys || batch.pilotReleased) return false;
    const waiting = batch.items.some((item) => item.state === "queued" && waitsForPilot(batch, item.key));
    return (
      waiting &&
      batch.items.every((item) => !batch.pilotKeys!.includes(item.key) || FINISHED_ITEM_STATES.has(item.state))
    );
  }

  async add(batchId: string, specs: BatchItemSpec[], caller: BatchCaller): Promise<Batch> {
    const batch = this.openBatch(batchId);
    this.authorize(batch, caller);
    if (!this.isLeaderOf(batch, caller)) this.checkBudget(batch.questId, specs.length, batch.concurrency);
    batch.items.push(...newItems(specs, batch.items, this.now(), caller.sessionId));
    await this.saved(batch);
    void this.pump(batch);
    return batch;
  }

  /** Leaders: what the owner of a quest may start on its own. */
  async setBudget(
    questId: string,
    maxItems: number,
    maxConcurrency: number,
    caller: BatchCaller,
  ): Promise<BatchBudget> {
    this.assertLoaded();
    const owner = await this.deps.questOwner(questId);
    if (!owner) throw new BatchError(`${questId} has no owner working on it`, 409);
    if (!caller.isLeader || this.deps.leaderOf(owner) !== caller.sessionId) {
      throw new BatchError(`Only the leader of ${questId}'s owner sets its batch budget`, 403);
    }
    if (!Number.isInteger(maxItems) || maxItems < 0 || maxItems > MAX_ITEMS_PER_BATCH) {
      throw new BatchError(`--items must be a whole number from 0 to ${MAX_ITEMS_PER_BATCH}`);
    }
    const budget: BatchBudget = {
      questId,
      leaderSessionId: caller.sessionId,
      maxItems,
      maxConcurrency: clampConcurrency(maxConcurrency),
      setAt: this.now(),
    };
    this.budgets = [...this.budgets.filter((existing) => existing.questId !== questId), budget];
    (await this.deps.store.load()).budgets = this.budgets;
    await this.deps.store.save();
    return budget;
  }

  /**
   * Give finished items a further message in their own conversation (a next round, an answer to
   * a Blocked report). Rounds queue like new items: they start as the batch's concurrency and
   * pool allow.
   */
  async sendTo(batchId: string, keys: string[] | "all" | "failed", message: string, caller: BatchCaller) {
    const batch = this.openBatch(batchId);
    this.authorize(batch, caller);
    if (!message.trim()) throw new BatchError("The message is empty");
    const targets = this.select(batch, keys).filter(
      (item) => item.sessionId && !item.archived && FINISHED_ITEM_STATES.has(item.state),
    );
    if (targets.length === 0) throw new BatchError("None of those items has finished with a session to send to");
    for (const item of targets) this.queueRound(item, message);
    dropPending(batch, targets);
    await this.saved(batch);
    void this.pump(batch);
    return targets.map((item) => item.key);
  }

  private queueRound(item: BatchItem, message: string): void {
    item.state = "queued";
    item.pendingMessage = message;
    item.queuedAt = this.now();
    delete item.decision;
  }

  /** Archive an item's session and queue the item for a fresh one, which gets `opening` (or its brief) first. */
  private async startOver(batch: Batch, item: BatchItem, opening?: string): Promise<void> {
    if (item.sessionId && !item.archived) await this.retire(batch, item);
    if (item.sessionId) {
      this.itemsBySession.delete(item.sessionId);
      this.nudged.delete(item.sessionId);
    }
    resetForRetry(item, this.now());
    if (opening) item.pendingMessage = opening;
  }

  /** Start failed, blocked or cancelled items over in fresh sessions. */
  async retry(batchId: string, keys: string[] | "all" | "failed", caller: BatchCaller) {
    const batch = this.openBatch(batchId);
    this.authorize(batch, caller);
    const targets = this.select(batch, keys).filter((item) => ["failed", "blocked", "cancelled"].includes(item.state));
    if (targets.length === 0) throw new BatchError("None of those items is failed, blocked or cancelled");
    for (const item of targets) await this.startOver(batch, item);
    dropPending(batch, targets);
    await this.saved(batch);
    void this.pump(batch);
    return targets.map((item) => item.key);
  }

  /**
   * Record what the owner did with finished items; their sessions are then archived. Uncommitted
   * files in an item's worktree, or a worktree that cannot be checked, stop it unless `discard`.
   */
  async mark(
    batchId: string,
    keys: string[] | "all",
    decision: BatchItemDecision,
    caller: BatchCaller,
    options: { discard?: boolean } = {},
  ) {
    const batch = this.openBatch(batchId);
    this.authorize(batch, caller);
    const targets = this.select(batch, keys);
    const unfinished = targets.filter((item) => !FINISHED_ITEM_STATES.has(item.state));
    if (unfinished.length > 0) {
      throw new BatchError(`Not finished yet: ${unfinished.map((item) => item.key).join(", ")}`, 409);
    }
    const open = targets.filter((item) => item.sessionId && !item.archived);
    if (batch.defaults.worktree && !options.discard) {
      for (const item of open) await this.recordCheckout(batch, item);
      const kept = open.flatMap((item) => (item.uncommitted === 0 ? [] : [`${item.key} (${uncommittedText(item)})`]));
      if (kept.length > 0) {
        await this.saved(batch);
        throw new BatchError(
          `Nothing marked, since archiving would lose work: ${kept.join(", ")}. Commit or copy what you need, or add --discard to throw it away.`,
          409,
        );
      }
    }
    for (const item of targets) item.decision = decision;
    for (const item of open) await this.retire(batch, item, options);
    dropPending(batch, targets);
    await this.saved(batch);
    return targets.map((item) => item.key);
  }

  /** Stop queued or running items. */
  async cancel(batchId: string, keys: string[] | "all", caller: BatchCaller) {
    const batch = this.openBatch(batchId);
    this.authorize(batch, caller);
    const targets = this.select(batch, keys).filter((item) => !FINISHED_ITEM_STATES.has(item.state));
    for (const item of targets) await this.cancelItem(batch, item, "cancelled by the owner or its leader");
    dropPending(batch, targets);
    await this.saved(batch);
    void this.pump(batch);
    return targets.map((item) => item.key);
  }

  /**
   * Stop what still runs and archive every item: the batch is over. An item whose worktree has
   * uncommitted files, or cannot be checked, is stopped, not archived, so its work stays.
   */
  async close(batchId: string, caller: BatchCaller | null, reason = "closed by the owner or its leader") {
    const batch = this.openBatch(batchId);
    if (caller) this.authorize(batch, caller);
    return this.closeBatch(batch, reason);
  }

  private async closeBatch(batch: Batch, reason: string): Promise<Batch> {
    if (batch.council && isCouncilRunning(batch.council.phase)) {
      batch.council.phase = "stopped";
      batch.council.endedAt = this.now();
    }
    for (const item of batch.items) {
      if (!FINISHED_ITEM_STATES.has(item.state)) await this.cancelItem(batch, item, reason);
      else if (!item.archived && item.sessionId) await this.retire(batch, item);
    }
    batch.closedAt = this.now();
    delete batch.pending;
    await this.saved(batch);
    return batch;
  }

  /**
   * A session ended a turn. An item's turn end is recorded (a restart's is not: the restart
   * continues the turn), and it may have finished. An owner may now take its waiting reports,
   * unless the user or its leader interrupted it: then they wait for its next turn.
   */
  onTurnEnded(
    sessionId: string,
    outcome: {
      unfinished: boolean;
      restart?: boolean;
      interrupted?: boolean;
      /** The user or a leader stopped the turn, not Takode. */
      byHand?: boolean;
      durationMs?: number;
    },
  ): void {
    const found = this.itemOf(sessionId);
    if (found && !outcome.restart) {
      const { batch, item } = found;
      item.turnEndedAt = this.now();
      item.turnFailed = outcome.unfinished;
      if (batch.council) this.councils.turnEnded(batch, item, outcome);
      if (FINISHED_ITEM_STATES.has(item.state) && item.state !== "cancelled" && !item.archived) {
        // Someone (the user, in the item's chat) gave a finished item more to do; it reports again.
        item.state = "running";
        item.sentAt = item.turnEndedAt;
      }
      // Background jobs a turn started show up a moment after it ends.
      const run = () => void this.settleAndSave(batch, item);
      if (this.deps.afterTurnEnd) this.deps.afterTurnEnd(run);
      else setTimeout(run, 2_000);
    }
    const owned = [...this.list({ ownerSessionId: sessionId }), ...this.listCouncils({ askerSessionId: sessionId })];
    if (owned.length === 0) return;
    if (outcome.interrupted && !outcome.restart) {
      this.ownerHeldUntil.set(sessionId, this.now() + OWNER_INTERRUPT_HOLD_MS);
      return;
    }
    this.ownerHeldUntil.delete(sessionId);
    for (const batch of owned) {
      const delivery = this.flush(batch)
        .then(() => this.saved(batch))
        .catch((error) => console.error(`[batches] Could not deliver reports of ${batch.id}:`, error))
        .finally(() => this.deliveries.delete(delivery));
      this.deliveries.add(delivery);
    }
  }

  /**
   * A running item made no progress for a while (see turn-stall-alerts). The
   * first time it is interrupted and asked to continue; the second time it
   * fails. The owner hears both.
   */
  async onItemStalled(sessionId: string, detail: string): Promise<void> {
    const found = this.itemOf(sessionId);
    if (!found || found.item.state !== "running") return;
    const { batch, item } = found;
    await this.deps.interrupt(sessionId).catch(() => undefined);
    if (!this.nudged.has(sessionId)) {
      this.nudged.add(sessionId);
      item.sentAt = this.now();
      if (batch.council && isCouncilRunning(batch.council.phase)) {
        this.deps.send(sessionId, stalledMemberMessage(detail, batch.council.phase), COUNCIL_MESSAGE_SOURCE);
        return;
      }
      this.deps.send(
        sessionId,
        `${BATCH_MESSAGE_TAG} Your turn made no progress for 15 minutes (${detail}), so Takode stopped it. Continue your piece. ${LONG_COMMAND_ADVICE} If something blocks it, stop and report \`Blocked:\` with what you need.`,
        BATCH_MESSAGE_SOURCE,
      );
      this.sendOwner(
        batch,
        `${BATCH_MESSAGE_TAG} ${batch.name}: ${this.itemLabel(item)} made no progress for 15 minutes (${detail}). Takode stopped its turn and asked it to continue once.`,
      );
      return;
    }
    item.note = `made no progress for 15 minutes twice (${detail})`;
    if (batch.council) this.councils.noteStuck(batch, item);
    await this.finish(batch, item, "failed", "");
    if (batch.council) await this.flush(batch);
    await this.saved(batch);
  }

  /** Check running items, renew their pool slots, send waiting reports and deadline notices. */
  async sweep(): Promise<void> {
    if (!this.loaded) return;
    for (const batch of this.openBatches()) {
      try {
        await this.checkOwner(batch);
        if (batch.closedAt) continue;
        for (const item of batch.items) await this.settle(batch, item);
        await this.renewSlots(batch);
        this.checkDeadline(batch);
        await this.flush(batch);
        void this.pump(batch);
      } catch (error) {
        console.error(`[batches] Sweep of batch ${batch.id} failed:`, error);
      }
    }
    const data = await this.deps.store.load();
    await this.dropOldTranscripts();
    this.prune(data);
    this.batches = data.batches;
    await this.deps.store.save();
  }

  /**
   * An archived owner's batch moves to whoever now holds the quest; with nobody, it is orphaned:
   * running items finish, nothing new starts and its reports wait, and the leader hears once.
   */
  private async checkOwner(batch: Batch): Promise<void> {
    const asked = this.deps.sessionLive(batch.ownerSessionId);
    if (batch.council) {
      // Nobody else waits for a council's answer; members stay a day for follow-ups, then go.
      const over = batch.council.endedAt !== undefined && this.now() - batch.council.endedAt > COUNCIL_FOLLOW_UP_MS;
      if (!asked || over) await this.closeBatch(batch, "the session that called the council was archived");
      return;
    }
    if (asked) {
      delete batch.orphanedAt;
      return;
    }
    const previous = batch.ownerSessionId;
    const next = await this.deps.questOwner(batch.questId);
    const leader = this.deps.leaderOf(previous) ?? batch.leaderSessionId;
    if (next && next !== previous && this.deps.sessionLive(next)) {
      batch.ownerSessionId = next;
      delete batch.orphanedAt;
      this.sendOwner(
        batch,
        `${BATCH_MESSAGE_TAG} ${batch.name}: you now own this batch of ${batch.questId}, since its earlier owner${this.numLabel(previous)} was archived. ${formatBatchProgress(batchProgress(batch))}. \`takode batch show ${batch.id}\` lists its items and what earlier reports said. You hear ${batchWakeText(batch.wake)}.`,
      );
      return;
    }
    if (batch.orphanedAt) return;
    batch.orphanedAt = this.now();
    if (leader) {
      this.deps.send(
        leader,
        `${BATCH_MESSAGE_TAG} ${batch.name} on ${batch.questId}: its owner${this.numLabel(previous)} was archived and no session holds the quest now. Running items finish and their reports wait; nothing new starts. When a worker claims ${batch.questId} the batch moves to it; or end it with \`takode batch close ${batch.id}\` (items with uncommitted work are kept, not archived).`,
        { ...BATCH_MESSAGE_SOURCE, sessionLabel: `Batch ${batch.name}` },
        batch.questId,
      );
    }
  }

  /** Wait until no item start is in progress (tests). */
  async _flushForTest(): Promise<void> {
    for (let round = 0; round < 50; round += 1) {
      await Promise.all([...this.deliveries]);
      const pending = [...this.pumps.values()];
      await Promise.all(pending);
      if ([...this.pumps.values()].every((pump, index) => pump === pending[index])) return;
    }
  }

  // ── Starting items ────────────────────────────────────────────────────────

  /** Start queued items while the batch has room; one pump per batch at a time. */
  private pump(batch: Batch): Promise<void> {
    const previous = this.pumps.get(batch.id) ?? Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(() => this.pumpNow(batch))
      .catch((error) => console.error(`[batches] Could not start items of ${batch.id}:`, error));
    this.pumps.set(batch.id, next);
    return next;
  }

  private async pumpNow(batch: Batch): Promise<void> {
    while (!batch.closedAt && !batch.orphanedAt) {
      const running = batch.items.filter((item) => item.state === "starting" || item.state === "running").length;
      // The item already waiting in the pool goes first, so a slot the pool gives it is never left unused.
      const startable = (item: BatchItem) => item.state === "queued" && !waitsForPilot(batch, item.key);
      const next = batch.items.find((item) => startable(item) && item.waitingForSlot) ?? batch.items.find(startable);
      if (!next || running >= batch.concurrency) return;
      if (batch.pool && !(await this.holdSlot(batch, next))) {
        next.waitingForSlot = true;
        return;
      }
      delete next.waitingForSlot;
      if (next.pendingMessage && next.sessionId && !next.archived) await this.startRound(batch, next);
      else await this.startItem(batch, next);
    }
  }

  /** Give a finished item its next round, in its own conversation. */
  private async startRound(batch: Batch, item: BatchItem): Promise<void> {
    const message = item.pendingMessage!;
    delete item.pendingMessage;
    item.state = "running";
    item.attempt += 1;
    // A round's clock (and the wait for its answer) starts when the round is sent.
    item.startedAt = item.sentAt = this.now();
    delete item.endedAt;
    delete item.note;
    delete item.report;
    delete item.turnFailed;
    this.nudged.delete(item.sessionId!);
    this.deps.send(item.sessionId!, message, this.ownerSource(batch));
    await this.saved(batch);
  }

  private async holdSlot(batch: Batch, item: BatchItem): Promise<boolean> {
    const leases = this.deps.leases;
    if (!leases || !batch.pool) return true;
    const state = await leases.hold({
      resourceKeys: [batch.pool],
      holderId: holderId(batch, item),
      callerSessionId: batch.ownerSessionId,
      questId: batch.questId,
      purpose: `batch ${batch.name} item ${item.key}`,
      ttlMs: ITEM_SLOT_TTL_MS,
    });
    return state.status === "held";
  }

  private async startItem(batch: Batch, item: BatchItem): Promise<void> {
    item.state = "starting";
    item.attempt += 1;
    item.startedAt = this.now();
    delete item.note;
    // A session made for it before it was started over was archived meanwhile; this is a new one.
    delete item.archived;
    delete item.transcript;
    await this.saved(batch);
    try {
      const started = await this.deps.startItemSession(batch, item);
      item.sessionId = started.sessionId;
      this.itemsBySession.set(started.sessionId, { batchId: batch.id, key: item.key });
      item.sessionNum = started.sessionNum;
      await this.saved(batch);
      if (batch.closedAt || item.state !== "starting") {
        // Cancelled (or its batch closed) while its session was being made.
        await this.retire(batch, item);
        await this.saved(batch);
        return;
      }
      item.sessionNum = started.sessionNum;
      if (started.hostId) item.hostId = started.hostId;
      if (started.branch) item.branch = started.branch;
      if (started.baseCommit) item.baseCommit = started.baseCommit;
      item.state = "running";
      item.lastActivityAt = item.sentAt = this.now();
      delete item.turnEndedAt;
      delete item.turnFailed;
      // Recorded before the brief goes out: a restart never sends it twice (at worst the item
      // never got it, and fails as unanswered).
      const opening = item.pendingMessage ?? briefText(batch, item);
      delete item.pendingMessage;
      await this.saved(batch);
      this.deps.send(started.sessionId, opening, this.ownerSource(batch));
    } catch (error) {
      item.note = `could not start: ${error instanceof Error ? error.message : String(error)}`;
      await this.finish(batch, item, "failed", "");
    }
    await this.saved(batch);
  }

  // ── Finishing items ───────────────────────────────────────────────────────

  private async settleAndSave(batch: Batch, item: BatchItem): Promise<void> {
    try {
      await this.settle(batch, item);
      await this.flush(batch);
      await this.saved(batch);
      void this.pump(batch);
    } catch (error) {
      console.error(`[batches] Could not check item ${item.key} of ${batch.id}:`, error);
    }
  }

  /** Decide whether a running item has finished, failed, or waits for the owner. */
  private async settle(batch: Batch, item: BatchItem): Promise<void> {
    if (item.state !== "running" || !item.sessionId) return;
    const sessionId = item.sessionId;
    const view = this.deps.sessionView(sessionId);
    if (view && !view.archived) {
      item.lastActivityAt = Math.max(item.lastActivityAt ?? 0, view.lastActivityAt);
      if (view.pendingPermissions === 0) delete item.promptSince;
    }
    if (batch.council && (await this.councils.settleMember(batch, item, view))) return;
    if (!view || view.archived) {
      item.note = "its session ended";
      await this.finish(batch, item, "failed", "");
      return;
    }
    if (view.pendingPermissions > 0) {
      await this.settlePrompt(batch, item, view);
      return;
    }
    if (view.generating) {
      this.processGoneSince.delete(sessionId);
      return;
    }
    // Its latest message still has to reach the process (a resumed one may first end a turn of its own).
    const sinceTurn = this.now() - (item.turnEndedAt ?? 0);
    if (view.queuedInput && view.processRunning && !item.turnFailed && sinceTurn < ITEM_START_TIMEOUT_MS) return;
    // Finished means its latest turn ended after its latest message, and nothing will resume it.
    const answered = (item.turnEndedAt ?? 0) >= (item.sentAt ?? item.startedAt ?? 0);
    if (!answered) {
      if (!view.processRunning) {
        const goneSince = this.processGoneSince.get(sessionId) ?? this.now();
        this.processGoneSince.set(sessionId, goneSince);
        if (this.now() - goneSince >= ITEM_PROCESS_GONE_MS) {
          item.note = "its process stopped before its turn ended";
          await this.finish(batch, item, "failed", "");
        }
        return;
      }
      this.processGoneSince.delete(sessionId);
      // Counted from its last sign of life, so a session still being taken over after a restart is not failed.
      const since = Math.max(item.sentAt ?? item.startedAt ?? 0, item.lastActivityAt ?? 0);
      if (this.now() - since > ITEM_START_TIMEOUT_MS && !this.deps.hasResumeSource(sessionId)) {
        item.note = "it never answered its message";
        await this.finish(batch, item, "failed", "");
      }
      return;
    }
    this.processGoneSince.delete(sessionId);
    if (this.deps.hasResumeSource(sessionId)) return;
    const reply = this.deps.lastReply(sessionId) ?? "";
    if (item.turnFailed) {
      item.note = "its last turn failed or was interrupted";
      await this.finish(batch, item, "failed", reply);
      return;
    }
    const outcome = parseItemReportOutcome(reply);
    // Shown as Blocked, which reaches the owner at once whatever the batch's wake.
    if (!outcome) item.note = UNCLEAR_REPORT_NOTE;
    await this.finish(batch, item, outcome ?? "blocked", reply);
  }

  /**
   * An item waits for an answer to a prompt (a permission request or a question). Its owner may
   * not answer it: the owner's leader is asked, as it is for its own workers. Unanswered, the item
   * is stopped and failed so it does not hold its pool slot forever.
   */
  private async settlePrompt(batch: Batch, item: BatchItem, view: BatchSessionView): Promise<void> {
    const what = view.promptSummary ? ` (${view.promptSummary})` : "";
    if (!item.promptSince) {
      item.promptSince = this.now();
      const leader = this.deps.leaderOf(batch.ownerSessionId) ?? batch.leaderSessionId;
      const ref = item.sessionNum ?? item.sessionId;
      // Questions and plans are the leader's to answer; tool permissions are the user's, as for workers.
      const answerable = view.promptTool === "AskUserQuestion" || view.promptTool === "ExitPlanMode";
      const how = answerable
        ? `See it with \`takode pending ${ref}\` and answer with \`takode answer ${ref} ...\`; anything that needs the user's approval goes to the user first.`
        : `Tool permissions are the user's to grant: ask the user to approve or deny it in [#${ref}](session:${ref})'s chat, or stop the item with \`${batch.council ? `takode council close ${batch.id}` : `takode batch cancel ${batch.id} ${item.key}`}\`.`;
      if (batch.council) {
        const member = this.itemLabel(item);
        this.sendOwner(
          batch,
          `${COUNCIL_MESSAGE_TAG} ${batch.name}: ${member} waits for an answer to a prompt${what}. ${how} Unanswered in ${Math.round(ITEM_PROMPT_WAIT_MS / 60_000)} minutes, it counts as stuck.`,
        );
        return;
      }
      if (leader) {
        this.deps.send(
          leader,
          `${BATCH_MESSAGE_TAG} ${batch.name} on ${batch.questId}: item ${this.itemLabel(item)} of owner${this.numLabel(batch.ownerSessionId)} waits for an answer to a prompt${what}. ${how} Unanswered, the item fails in ${Math.round(ITEM_PROMPT_WAIT_MS / 60_000)} minutes.`,
          { ...BATCH_MESSAGE_SOURCE, sessionLabel: `Batch ${batch.name}` },
          batch.questId,
        );
      }
      this.sendOwner(
        batch,
        `${BATCH_MESSAGE_TAG} ${batch.name}: ${this.itemLabel(item)} waits for an answer to a prompt${what}. Your leader was asked to answer it${leader ? "" : " (none was found)"}; unanswered, it fails in ${Math.round(ITEM_PROMPT_WAIT_MS / 60_000)} minutes.`,
      );
      return;
    }
    if (this.now() - item.promptSince < ITEM_PROMPT_WAIT_MS) return;
    await this.deps.interrupt(item.sessionId!).catch(() => undefined);
    item.note = `nobody answered its prompt${what} in ${Math.round(ITEM_PROMPT_WAIT_MS / 60_000)} minutes`;
    delete item.promptSince;
    if (batch.council) this.councils.noteStuck(batch, item);
    await this.finish(batch, item, "failed", "");
  }

  private async finish(batch: Batch, item: BatchItem, state: "done" | "blocked" | "failed", report: string) {
    // A council may give the item a fresh session while this still waits.
    const sessionId = item.sessionId;
    item.state = state;
    item.endedAt = this.now();
    item.report = report.slice(0, MAX_REPORT_CHARS);
    await this.recordCheckout(batch, item);
    await this.releaseSlot(batch, item);
    // A member's timers would go on waking it after its round, and its remarks are nobody's answer.
    if (sessionId && batch.council) await this.deps.cancelTimers?.(sessionId).catch(() => undefined);
    if (sessionId) await this.deps.stopSession?.(sessionId).catch(() => undefined);
    batch.pending = [...new Set([...(batch.pending ?? []), item.key])];
  }

  private async cancelItem(batch: Batch, item: BatchItem, reason: string): Promise<void> {
    const wasStarted = item.state === "starting" || item.state === "running";
    item.state = "cancelled";
    item.note = reason;
    item.endedAt = this.now();
    delete item.pendingMessage;
    delete item.waitingForSlot;
    await this.releaseSlot(batch, item);
    if (item.sessionId && wasStarted) await this.deps.interrupt(item.sessionId).catch(() => undefined);
    if (item.sessionId && !item.archived) await this.retire(batch, item);
  }

  private async recordCheckout(batch: Batch, item: BatchItem): Promise<void> {
    if (!batch.defaults.worktree || !item.sessionId) return;
    const checkout = await this.deps.readCheckout(item, item.sessionId).catch(() => null);
    if (checkout?.commit) item.commit = checkout.commit;
    if (checkout?.uncommitted !== undefined) item.uncommitted = checkout.uncommitted;
    else delete item.uncommitted;
  }

  /**
   * Archive an item's session, keeping its brief, its report, its full transcript for a while
   * and (Takode's archive does it) its branch's commit under the archived ref. An item whose
   * worktree has uncommitted files, or cannot be checked, is only stopped, unless `discard`.
   */
  private async retire(batch: Batch, item: BatchItem, options: { discard?: boolean } = {}): Promise<void> {
    if (!item.sessionId) return;
    if (batch.defaults.worktree && !options.discard) {
      await this.recordCheckout(batch, item);
      if (item.uncommitted !== 0) {
        await this.deps.stopSession?.(item.sessionId).catch(() => undefined);
        const earlier = item.note?.replace(/(; )?kept unarchived: .*$/, "");
        item.note = [earlier, `kept unarchived: ${uncommittedText(item)}`].filter(Boolean).join("; ");
        return;
      }
    }
    item.transcript ??= await this.deps
      .preserveTranscript(item.sessionId, `${batch.id}/${item.key}-${item.attempt}`)
      .catch(() => undefined);
    if (batch.council) {
      await this.archiveItem(batch, item, await this.councils.archiveNote(batch, item), {
        source: COUNCIL_MESSAGE_SOURCE,
      });
      return;
    }
    const summary = [
      `${BATCH_MESSAGE_TAG} Item ${item.key} of batch ${batch.name} (${item.state}${item.decision ? `, ${item.decision}` : ""}).`,
      "Takode kept only its brief and its final report when it archived this session.",
      item.transcript
        ? `The full transcript is in ${item.transcript} on the Takode server's machine, until the batch has not run for a month.`
        : "",
      item.branch ? `Its branch's commits are kept under ${archivedRef(item.branch)}.` : "",
    ]
      .filter(Boolean)
      .join(" ");
    await this.archiveItem(batch, item, summary, options);
  }

  private async archiveItem(
    batch: Batch,
    item: BatchItem,
    summary: string,
    options: { source?: { sessionId: string; sessionLabel?: string }; discard?: boolean },
  ): Promise<void> {
    try {
      await this.deps.retireSession(item.sessionId!, summary, options.source, options.discard);
      item.archived = true;
    } catch (error) {
      console.error(`[batches] Could not archive item ${item.key} of ${batch.id}:`, error);
    }
  }

  // ── Telling the owner ────────────────────────────────────────────────────

  /**
   * Send the owner the reports it has not had, in one message, once it is not
   * busy. With wake `done` they wait until every item finished, except Blocked ones (unclear
   * reports among them) and failures in a row, which need the owner now.
   */
  private async flush(batch: Batch): Promise<void> {
    if (batch.council) return this.councils.advance(batch);
    const pending = (batch.pending ?? [])
      .map((key) => batch.items.find((item) => item.key === key))
      .filter((item): item is BatchItem => !!item);
    if (pending.length === 0) return;
    const progress = batchProgress(batch);
    const allFinished = progress.finished === progress.total;
    // Pilot reports come as soon as the pilot is done: the rest wait for the owner's release.
    const holdBack = batch.wake === "done" && !allFinished && !this.pilotDone(batch);
    const failing = holdBack && failingInARow(batch);
    const due = holdBack
      ? pending.filter((item) => item.state === "blocked" || (failing && item.state === "failed"))
      : pending;
    if (due.length === 0 || batch.orphanedAt || !this.ownerCanHear(batch)) return;
    if (typeof batch.wake === "number") batch.wake = batch.wake > due.length ? batch.wake - due.length : "done";
    this.sendOwner(batch, this.reportMessage(batch, due, allFinished, failing));
    dropPending(batch, due);
  }

  /** The owner is idle, and the user or its leader did not just interrupt it. */
  private ownerCanHear(batch: Batch): boolean {
    if (this.deps.sessionView(batch.ownerSessionId)?.generating) return false;
    const heldUntil = this.ownerHeldUntil.get(batch.ownerSessionId);
    return heldUntil === undefined || this.now() >= heldUntil;
  }

  private checkDeadline(batch: Batch): void {
    if (!batch.deadline || batch.deadlineSent || this.now() < batch.deadline) return;
    const progress = batchProgress(batch);
    if (progress.finished === progress.total) return;
    batch.deadlineSent = true;
    batch.wake = "each";
    const unfinished = batch.items.filter((item) => !FINISHED_ITEM_STATES.has(item.state));
    this.sendOwner(
      batch,
      [
        `${BATCH_MESSAGE_TAG} ${batch.name}: the deadline passed with ${unfinished.length} item${unfinished.length === 1 ? "" : "s"} unfinished. ${formatBatchProgress(progress)}.`,
        `Still unfinished: ${unfinished.map((item) => `${item.key} (${item.state})`).join(", ")}.`,
        `They keep running; stop them with \`takode batch cancel ${batch.id} <keys>\`. Reports now come as items finish; \`takode batch wake ${batch.id} done\` sends them once, at the end.`,
      ].join("\n"),
    );
  }

  private reportMessage(batch: Batch, items: BatchItem[], allFinished: boolean, failing: boolean): string {
    const progress = formatBatchProgress(batchProgress(batch));
    const head = allFinished
      ? `${BATCH_MESSAGE_TAG} ${batch.name}: all items have finished. ${progress}.`
      : `${BATCH_MESSAGE_TAG} ${batch.name}: ${items.length} item${items.length === 1 ? "" : "s"} finished. ${progress}.`;
    const perItem = Math.max(MIN_REPORT_CHARS_PER_ITEM, Math.floor(DELIVERY_REPORT_BUDGET_CHARS / items.length));
    const blocks = items.map((item) => this.itemBlock(batch, item, perItem));
    const next = [
      `Full report: \`takode batch show ${batch.id} --item <key>\`.`,
      batch.defaults.worktree
        ? `After merging or skipping a result: \`takode batch mark ${batch.id} <keys> merged|rejected\` (this archives the item; uncommitted files stop it, unless you add --discard).`
        : `After using or skipping a result: \`takode batch mark ${batch.id} <keys> merged|rejected\` (this archives the item).`,
      `Send an item more: \`takode batch send ${batch.id} <keys> --message-file -\`; start one over: \`takode batch retry ${batch.id} <keys>\`.`,
    ];
    const earlier = batch.items.filter((item) => !items.includes(item) && !item.decision && item.state !== "cancelled");
    if (allFinished && earlier.length > 0) {
      next.unshift(`You already had the reports of: ${earlier.map((item) => item.key).join(", ")}.`);
    }
    if (!allFinished) {
      const other = batch.wake === "done" ? "each" : "done";
      next.push(
        `From here you hear ${batchWakeText(batch.wake)}. To hear ${batchWakeText(other)} instead: \`takode batch wake ${batch.id} ${other}\`.`,
      );
    }
    if (failing) {
      next.unshift(
        `The last ${FAILURES_IN_A_ROW} items to finish all failed, so you hear before the rest are done. If they share a cause (the brief, the machine, a tool), cancel what is left (\`takode batch cancel ${batch.id} <keys>\`) and fix it first.`,
      );
    }
    if (this.pilotDone(batch)) {
      const waiting = batch.items.filter((item) => item.state === "queued" && waitsForPilot(batch, item.key)).length;
      next.unshift(
        `The pilot is done; ${waiting} item${waiting === 1 ? " waits" : "s wait"} for you. If the pilot results show the briefs were understood, start the rest with \`takode batch release ${batch.id}\`. If not, fix that first: cancel the waiting items (\`takode batch cancel ${batch.id} <keys>\`) and add corrected ones with \`takode batch add\`, or give pilot items a next round.`,
      );
    }
    return [head, "", ...blocks, next.join("\n")].join("\n");
  }

  private itemBlock(batch: Batch, item: BatchItem, maxReportChars: number): string {
    const ran = item.startedAt && item.endedAt ? `, ${formatDuration(item.endedAt - item.startedAt)}` : "";
    const lines = [`## ${item.key}: ${item.state}${item.sessionNum != null ? ` (#${item.sessionNum}${ran})` : ""}`];
    if (item.note) lines.push(`Note: ${item.note}.`);
    if (batch.defaults.worktree && item.branch) {
      const uncommitted = item.uncommitted === 0 ? "" : `; ${uncommittedText(item)}`;
      lines.push(
        `Branch \`${item.branch}\`${item.commit ? ` at ${item.commit.slice(0, 12)}` : ""}${item.baseCommit ? ` (started from ${item.baseCommit.slice(0, 12)})` : ""}${uncommitted}; merge it by its commit, which stays under ${archivedRef(item.branch)} once the item is archived.`,
      );
    }
    const report = item.report?.trim() ?? "";
    if (report) {
      lines.push(
        report.length > maxReportChars
          ? `${report.slice(0, maxReportChars)}\n[report cut; see the full report]`
          : report,
      );
    } else if (item.state !== "cancelled") {
      lines.push("(no report)");
    }
    return `${lines.join("\n")}\n`;
  }

  private sendOwner(batch: Batch, text: string): void {
    this.deps.send(
      batch.ownerSessionId,
      text,
      batch.council ? COUNCIL_MESSAGE_SOURCE : { ...BATCH_MESSAGE_SOURCE, sessionLabel: `Batch ${batch.name}` },
      batch.questId,
    );
  }

  // ── Helpers ──────────────────────────────────────────────────────────────

  private authorizeCreate(
    questId: string,
    ownerSessionId: string,
    caller: BatchCaller,
    itemCount: number,
    concurrency: number,
  ) {
    if (caller.isLeader && this.deps.leaderOf(ownerSessionId) === caller.sessionId) return;
    if (caller.sessionId !== ownerSessionId) {
      throw new BatchError(`Only ${questId}'s owner or its leader may start a batch for it`, 403);
    }
    this.checkBudget(questId, itemCount, concurrency);
  }

  /** An owner's own batches on a quest stay within the budget its leader set. */
  private checkBudget(questId: string, newItems: number, concurrency: number) {
    const budget = this.budgetFor(questId);
    if (!budget) {
      throw new BatchError(
        `No batch budget is set for ${questId}: ask your leader to set one (takode batch budget ${questId} --items N --concurrency N) or to start the batch`,
        403,
      );
    }
    // Items the quest's owners added themselves count, in their own batches and in their leader's.
    const used = this.batches
      .filter((batch) => batch.questId === questId && !batch.council)
      .flatMap((batch) =>
        batch.items.filter((item) => (item.addedBy ?? batch.createdBy) !== budget.leaderSessionId),
      ).length;
    if (used + newItems > budget.maxItems) {
      throw new BatchError(
        `That would make ${used + newItems} items on ${questId}; its budget allows ${budget.maxItems}. Ask your leader for more.`,
        403,
      );
    }
    if (concurrency > budget.maxConcurrency) {
      throw new BatchError(`The budget for ${questId} allows ${budget.maxConcurrency} items at once`, 403);
    }
  }

  private authorize(batch: Batch, caller: BatchCaller): void {
    if (caller.sessionId === batch.ownerSessionId || this.isLeaderOf(batch, caller)) return;
    throw new BatchError(`Only the owner of batch ${batch.name} or its leader may change it`, 403);
  }

  private isLeaderOf(batch: Batch, caller: BatchCaller): boolean {
    return caller.isLeader && this.deps.leaderOf(batch.ownerSessionId) === caller.sessionId;
  }

  private openBatch(batchId: string): Batch {
    this.assertLoaded();
    const batch =
      this.get(batchId) ?? this.batches.find((candidate) => !candidate.closedAt && candidate.name === batchId);
    if (batch?.council) throw new BatchError(`${batchId} is an AI council; use \`takode council\``, 409);
    if (!batch) throw new BatchError(`No batch ${batchId}`, 404);
    if (batch.closedAt) throw new BatchError(`Batch ${batch.name} is closed`, 409);
    return batch;
  }

  private openBatches(): Batch[] {
    return this.batches.filter((batch) => !batch.closedAt);
  }

  private select(batch: Batch, keys: string[] | "all" | "failed"): BatchItem[] {
    if (keys === "all") return [...batch.items];
    if (keys === "failed") return batch.items.filter((item) => item.state === "failed");
    const unknown = keys.filter((key) => !batch.items.some((item) => item.key === key));
    if (unknown.length > 0) throw new BatchError(`No such items in ${batch.name}: ${unknown.join(", ")}`, 404);
    return batch.items.filter((item) => keys.includes(item.key));
  }

  private numLabel(sessionId: string): string {
    const num = this.deps.sessionNum(sessionId);
    return num != null ? ` #${num}` : "";
  }

  /**
   * Delete the conversations of batches that stopped long ago, many of which nobody ever closes:
   * the backends' own files, then the transcripts kept here.
   */
  private async dropOldTranscripts(): Promise<void> {
    for (const batch of this.batches) {
      const kept = keptTranscripts(batch);
      if (kept.length === 0) continue;
      if (batch.items.some((item) => item.state === "starting" || item.state === "running")) continue;
      const stoppedAt = Math.max(batch.createdAt, ...batch.items.map(itemActiveAt));
      const quietMs = this.now() - stoppedAt;
      if (quietMs < TRANSCRIPT_KEEP_MS) continue;
      // Tried again by the next sweeps, such as once an offline machine is back; one gone for good is given up.
      const givenUp = quietMs >= 2 * TRANSCRIPT_KEEP_MS;
      try {
        for (const run of kept) {
          if (!run.sessionId) continue;
          await this.deps.dropOriginal?.(run.sessionId, batch.id, stoppedAt).catch((error) => {
            if (!givenUp) throw error;
          });
        }
        await this.deps.dropTranscripts?.(batch.id);
        for (const run of kept) delete run.transcript;
        console.log(`[batches] Deleted ${kept.length} conversations of ${batch.id}, which has not run for a month`);
      } catch (error) {
        if (this.dropFailures.has(batch.id)) continue;
        this.dropFailures.add(batch.id);
        console.error(`[batches] Could not delete the conversations of ${batch.id} yet:`, error);
      }
    }
  }

  /** Drop batches closed long ago, once their conversations are deleted, unless they still keep work. */
  private prune(data: { batches: Batch[] }): void {
    const cutoff = this.now() - CLOSED_BATCH_KEEP_MS;
    data.batches = data.batches.filter(
      (batch) =>
        !batch.closedAt ||
        batch.closedAt > cutoff ||
        this.keptSessions(batch).length > 0 ||
        keptTranscripts(batch).length > 0,
    );
  }

  /**
   * Archive item sessions no batch item knows about: a start the last server did not record before
   * it stopped. Sessions of earlier attempts kept for their uncommitted work stay.
   */
  private async retireStrays(): Promise<void> {
    const known = new Set<string>();
    for (const batch of this.batches) {
      for (const item of batch.items) {
        if (item.sessionId) known.add(item.sessionId);
        for (const attempt of item.attempts ?? []) if (attempt.sessionId) known.add(attempt.sessionId);
      }
    }
    const loaded = new Set(this.batches.map((batch) => batch.id));
    for (const stray of this.deps.itemSessions()) {
      // Only a session of a batch still on record can be a stray start; others are left alone.
      if (known.has(stray.sessionId) || !loaded.has(stray.batchId)) continue;
      await this.deps
        .retireSession(
          stray.sessionId,
          `${BATCH_MESSAGE_TAG} An unrecorded start of item ${stray.itemKey}; the item started again.`,
        )
        .catch((error) => console.error(`[batches] Could not archive stray item session ${stray.sessionId}:`, error));
    }
  }

  private itemLabel(item: BatchItem): string {
    return item.sessionNum != null ? `${item.key} (#${item.sessionNum})` : item.key;
  }

  /** Briefs and follow-ups reach items as messages from their owner. */
  private ownerSource(batch: Batch) {
    const num = this.deps.sessionNum(batch.ownerSessionId);
    return {
      sessionId: batch.ownerSessionId,
      sessionLabel: `${num != null ? `#${num} ` : ""}(${batch.council ? "AI council" : "batch"} ${batch.name})`,
    };
  }

  private batchOfHolder(holder: string): Batch | undefined {
    const rest = holder.slice(BATCH_HOLDER_PREFIX.length);
    return this.get(rest.split(".")[0] ?? "");
  }

  private async renewSlots(batch: Batch): Promise<void> {
    const leases = this.deps.leases;
    if (!leases || !batch.pool) return;
    for (const item of batch.items) {
      const holds =
        item.state === "starting" || item.state === "running" || (item.state === "queued" && item.waitingForSlot);
      if (holds) await leases.renewHold(holderId(batch, item)).catch(() => undefined);
    }
  }

  private async releaseSlot(batch: Batch, item: BatchItem): Promise<void> {
    if (!batch.pool || !this.deps.leases) return;
    await this.deps.leases.releaseHold(holderId(batch, item)).catch(() => undefined);
  }

  private async saved(batch: Batch): Promise<void> {
    await this.deps.store.save();
    this.deps.changed?.(batch);
  }

  private assertLoaded(): void {
    if (!this.loaded) throw new BatchError("Batches are not loaded yet", 409);
  }
}

/**
 * Whether items fail one after another, which a shared cause such as a bad brief would explain, and
 * enough of those failures are news to the owner: as many again as it already heard of, so a batch
 * it lets go on does not keep waking it.
 */
function failingInARow(batch: Batch): boolean {
  const latest = batch.items
    .filter((item) => FINISHED_ITEM_STATES.has(item.state) && item.state !== "cancelled")
    .sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))
    .slice(0, FAILURES_IN_A_ROW);
  if (latest.length < FAILURES_IN_A_ROW || latest.some((item) => item.state !== "failed")) return false;
  const failed = batch.items.filter((item) => item.state === "failed" && !item.decision);
  const unheard = failed.filter((item) => batch.pending?.includes(item.key)).length;
  return unheard >= FAILURES_IN_A_ROW && unheard >= failed.length - unheard;
}

/** Why a worktree item's checkout must not go. */
function uncommittedText(item: BatchItem): string {
  if (item.uncommitted === undefined) return "its worktree could not be checked for uncommitted files";
  return `${item.uncommitted} uncommitted file${item.uncommitted === 1 ? "" : "s"} in its worktree`;
}

/** Take items out of the reports still to be sent: the owner has them, or dealt with the items already. */
function dropPending(batch: Batch, items: BatchItem[]): void {
  batch.pending = (batch.pending ?? []).filter((key) => !items.some((item) => item.key === key));
}

/** The item's first message: the batch's preamble, then its own brief. */
function briefText(batch: Batch, item: BatchItem): string {
  const preamble = batch.council ? memberBrief(batch, item.key) : batch.preamble;
  return preamble ? `${preamble}\n\n${item.brief}` : item.brief;
}

/** Where Takode's archive keeps an item branch's commits. */
function archivedRef(branch: string): string {
  return `refs/companion/archived/${branch}`;
}

/** `batch:<batch id>.<item key>`: lease holder IDs are a prefix, a colon and one word without colons. */
function holderId(batch: Batch, item: BatchItem): string {
  return `${BATCH_HOLDER_PREFIX}${batch.id}.${item.key}`;
}

function clampConcurrency(value: number): number {
  if (!Number.isInteger(value) || value < 1 || value > MAX_CONCURRENCY) {
    throw new BatchError(`--concurrency must be a whole number from 1 to ${MAX_CONCURRENCY}`);
  }
  return value;
}

/** Check new item specs against each other and the batch's existing items. */
function newItems(specs: BatchItemSpec[], existing: BatchItem[], now: number, addedBy: string): BatchItem[] {
  if (specs.length === 0) throw new BatchError("A batch needs at least one item");
  if (existing.length + specs.length > MAX_ITEMS_PER_BATCH) {
    throw new BatchError(`A batch holds at most ${MAX_ITEMS_PER_BATCH} items`);
  }
  const keys = new Set(existing.map((item) => item.key));
  return specs.map((spec) => {
    const key = typeof spec.key === "string" ? spec.key.trim() : "";
    if (!BATCH_ITEM_KEY_PATTERN.test(key)) {
      throw new BatchError(`Item key "${key}" must be 1-64 letters, digits, dots, dashes or underscores`);
    }
    if (keys.has(key)) throw new BatchError(`Item key ${key} appears twice`);
    keys.add(key);
    if (typeof spec.brief !== "string" || !spec.brief.trim()) throw new BatchError(`Item ${key} has no brief`);
    return {
      key,
      brief: spec.brief.trim(),
      ...(spec.backend ? { backend: spec.backend } : {}),
      ...(spec.model ? { model: spec.model } : {}),
      ...(spec.effort ? { effort: spec.effort } : {}),
      state: "queued" as const,
      attempt: 0,
      queuedAt: now,
      addedBy,
    };
  });
}

/** The batch's attempts, current and earlier, whose transcript is still kept. */
function keptTranscripts(batch: Batch): (BatchItem | BatchItemAttempt)[] {
  return batch.items.flatMap((item) => [item, ...(item.attempts ?? [])]).filter((run) => run.transcript);
}

/** The item's latest sign of life, over all its attempts. */
function itemActiveAt(item: BatchItem): number {
  const attempts = (item.attempts ?? []).flatMap((attempt) => [attempt.startedAt ?? 0, attempt.endedAt ?? 0]);
  return Math.max(item.lastActivityAt ?? 0, item.startedAt ?? 0, item.endedAt ?? 0, ...attempts);
}

/** Keep the attempt that ended in the item's history, then make it a fresh queued item. */
function resetForRetry(item: BatchItem, now: number): void {
  item.attempts = [
    ...(item.attempts ?? []),
    {
      attempt: item.attempt,
      state: item.state,
      ...(item.sessionId ? { sessionId: item.sessionId, sessionNum: item.sessionNum ?? null } : {}),
      ...(item.startedAt ? { startedAt: item.startedAt } : {}),
      ...(item.endedAt ? { endedAt: item.endedAt } : {}),
      ...(item.report ? { report: item.report } : {}),
      ...(item.branch ? { branch: item.branch } : {}),
      ...(item.commit ? { commit: item.commit } : {}),
      ...(item.uncommitted ? { uncommitted: item.uncommitted } : {}),
      ...(item.transcript ? { transcript: item.transcript } : {}),
      ...(item.note ? { note: item.note } : {}),
      ...(item.archived ? { archived: true } : {}),
    },
  ];
  for (const field of [
    "sessionId",
    "sessionNum",
    "startedAt",
    "endedAt",
    "lastActivityAt",
    "report",
    "branch",
    "baseCommit",
    "commit",
    "uncommitted",
    "transcript",
    "hostId",
    "note",
    "archived",
    "decision",
    "sentAt",
    "turnEndedAt",
    "turnFailed",
    "promptSince",
    "waitingForSlot",
    "pendingMessage",
  ] as const) {
    delete item[field];
  }
  item.state = "queued";
  item.queuedAt = now;
}
