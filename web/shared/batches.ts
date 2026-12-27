/**
 * Batches: many similar one-off pieces of one quest's work, run as light
 * sessions under the quest's owner instead of as workers a leader herds. The
 * server starts the pieces (items) as a pool and the batch allow, delivers each
 * finished item's report straight to the owner and keeps a manifest of them;
 * items use no worker slots and never wake the leader. Shared by the server,
 * the `takode batch` CLI and the quest UI.
 */

/** Sender of the messages a batch sends its owner; the feed shows them as collapsed chips. */
export const BATCH_MESSAGE_SOURCE = { sessionId: "batch", sessionLabel: "Batch" } as const;
/** Every message a batch sends its owner starts with this tag. */
export const BATCH_MESSAGE_TAG = "[Batch]";
/** Holder ID prefix of the pool slots running items hold (`batch:<batch id>.<item key>`). */
export const BATCH_HOLDER_PREFIX = "batch:";
/** Item keys name output files and session titles, so they stay short and path-safe. */
export const BATCH_ITEM_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** Batch names follow the same rule. */
export const BATCH_NAME_PATTERN = BATCH_ITEM_KEY_PATTERN;

/**
 * Where an item stands. `starting` covers creating its session (and worktree);
 * `done`, `blocked` and `failed` come from its final report (or a failed last
 * turn); `cancelled` items were stopped by the owner or the leader.
 */
export type BatchItemState = "queued" | "starting" | "running" | "done" | "blocked" | "failed" | "cancelled";

/** What the owner did with a finished item's result. */
export type BatchItemDecision = "merged" | "rejected";

/**
 * When the owner hears about finished items: `done` once, when every item has
 * finished; `each` as they finish (several that finish while it is busy arrive
 * together); a number, each of the next that many, then `done`. Whatever it is,
 * a Blocked item, one waiting for a permission answer and items that fail one
 * after another reach the owner at once.
 */
export type BatchWake = "each" | "done" | number;

/** A wake mode as given in a command or request (`each`, `done` or a whole number from 1), or null. */
export function parseBatchWake(value: unknown): BatchWake | null {
  if (value === "each" || value === "done") return value;
  const count = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  return typeof count === "number" && Number.isInteger(count) && count >= 1 ? count : null;
}

/** When the owner hears next, in words that complete "The owner hears ...". */
export function batchWakeText(wake: BatchWake): string {
  if (wake === "done") return "once, when every item has finished";
  if (wake === "each") return "as items finish";
  return `about ${wake === 1 ? "the next item" : `each of the next ${wake} items`} as it finishes, then once, when every item has finished`;
}

export const FINISHED_ITEM_STATES: ReadonlySet<BatchItemState> = new Set(["done", "blocked", "failed", "cancelled"]);

/** One piece as the creator describes it. */
export interface BatchItemSpec {
  /** Unique within the batch: names the item in commands, its session and its branch. */
  key: string;
  /** What the item is asked to do; the batch's preamble, if any, comes before it. */
  brief: string;
  backend?: string;
  model?: string;
  effort?: string;
}

/** An earlier attempt of an item, kept when the item is started over (`batch retry`). */
export interface BatchItemAttempt {
  attempt: number;
  state: BatchItemState;
  sessionId?: string;
  sessionNum?: number | null;
  startedAt?: number;
  endedAt?: number;
  report?: string;
  branch?: string;
  commit?: string;
  /** Uncommitted files in its worktree when last checked; absent when that could not be told. */
  uncommitted?: number;
  transcript?: string;
  note?: string;
  /** Its session was archived; one that was not is kept for its uncommitted work. */
  archived?: boolean;
}

export interface BatchItem extends BatchItemSpec {
  state: BatchItemState;
  decision?: BatchItemDecision;
  /** Starts at 0 while queued; each start, retry or new round adds one. */
  attempt: number;
  sessionId?: string;
  sessionNum?: number | null;
  queuedAt: number;
  startedAt?: number;
  endedAt?: number;
  /** Latest sign of life of its session (a message, a finished tool call). */
  lastActivityAt?: number;
  /** The item's final message: its report to the owner. */
  report?: string;
  /** Its worktree branch, for items that change code. */
  branch?: string;
  /** The commit its worktree started from. */
  baseCommit?: string;
  /** Its worktree's commit when it finished. */
  commit?: string;
  /** Uncommitted files left in its worktree when it finished. */
  uncommitted?: number;
  /** Where the archived item's full conversation is on the coordinator, until its batch has not run for a month. */
  transcript?: string;
  hostId?: string;
  /** Why it failed or was cancelled, or what it waits for. */
  note?: string;
  /** Its session was archived (and its stored history trimmed to the report). */
  archived?: boolean;
  /** Who added it: the owner's own items count against the budget its leader set. */
  addedBy?: string;
  /** It waits in its batch's lease pool for a slot (the next item of the batch to start). */
  waitingForSlot?: boolean;
  /** A next round (`batch send`) waiting for room under the batch's concurrency and pool. */
  pendingMessage?: string;
  /** When its latest brief or round was sent. */
  sentAt?: number;
  /** When its latest turn ended (restarts excluded), and whether that turn failed or was interrupted. */
  turnEndedAt?: number;
  turnFailed?: boolean;
  /** Since when it waits for an answer to a prompt (a permission request or a question). */
  promptSince?: number;
  /** Earlier attempts, oldest first. */
  attempts?: BatchItemAttempt[];
}

/** Settings every item of a batch starts with unless the item names its own. */
export interface BatchDefaults {
  backend: string;
  model?: string;
  effort?: string;
  /** Each item gets its own worktree and branch off the owner's branch. */
  worktree: boolean;
  /** Folder non-worktree items run in (required for them, so they never share the owner's checkout by default). */
  cwd?: string;
  /** The owner's branch when the batch was created; worktree items start from its tip at their own start. */
  baseBranch?: string;
}

export interface Batch {
  id: string;
  name: string;
  /** The quest whose work it splits; for an AI council, the key of the thread it was asked in. */
  questId: string;
  ownerSessionId: string;
  /** The session that created it: the owner's leader, or the owner within its budget. */
  createdBy: string;
  createdAt: number;
  /** Text every item's brief starts with. */
  preamble?: string;
  defaults: BatchDefaults;
  /** Resource-lease pool a running item holds a slot of, bounding the machine's load. */
  pool?: string;
  /** Most items running at once. */
  concurrency: number;
  wake: BatchWake;
  /** Epoch ms when the owner hears about the batch even if items still run. */
  deadline?: number;
  /** The deadline message went out. */
  deadlineSent?: boolean;
  /** Keys of finished items whose reports the owner has not been sent yet. */
  pending?: string[];
  /** Items that run first (`--pilot N`); the others wait until the owner releases the batch. */
  pilotKeys?: string[];
  /** The owner checked the pilot items and let the rest start. */
  pilotReleased?: boolean;
  /** The leader of the owner when the batch was created, told when the batch needs it. */
  leaderSessionId?: string;
  /** Its owner was archived with no one taking over the quest: nothing new starts until someone does. */
  orphanedAt?: number;
  closedAt?: number;
  /**
   * Set when the batch is an AI council: its items are the members, its owner the
   * session that asked, and `preamble` the question's brief. Batch lists and commands leave it out.
   */
  council?: import("./council.js").Council;
  items: BatchItem[];
}

/** What a leader lets an owner start on its own for one quest. */
export interface BatchBudget {
  questId: string;
  leaderSessionId: string;
  /** Items the owner's own batches on this quest may hold in total. */
  maxItems: number;
  /** Most items one of its batches may run at once. */
  maxConcurrency: number;
  setAt: number;
}

export interface BatchProgress {
  total: number;
  queued: number;
  /** Starting or running. */
  running: number;
  /** These four count only items the owner has not marked merged or rejected yet. */
  done: number;
  blocked: number;
  failed: number;
  cancelled: number;
  merged: number;
  rejected: number;
  /** Done, blocked, failed or cancelled. */
  finished: number;
}

export function batchProgress(batch: Pick<Batch, "items">): BatchProgress {
  const progress: BatchProgress = {
    total: batch.items.length,
    queued: 0,
    running: 0,
    done: 0,
    blocked: 0,
    failed: 0,
    cancelled: 0,
    merged: 0,
    rejected: 0,
    finished: 0,
  };
  for (const item of batch.items) {
    if (item.state === "queued") progress.queued += 1;
    else if (item.state === "starting" || item.state === "running") progress.running += 1;
    else if (!item.decision) progress[item.state] += 1;
    if (FINISHED_ITEM_STATES.has(item.state)) progress.finished += 1;
    if (item.decision) progress[item.decision] += 1;
  }
  return progress;
}

/**
 * One line for the batch: "28 items: 13 merged, 2 done, 8 running, 5 queued, 0 failed".
 * Failed is always named.
 */
export function formatBatchProgress(progress: BatchProgress): string {
  const parts = [
    progress.merged > 0 ? `${progress.merged} merged` : "",
    progress.rejected > 0 ? `${progress.rejected} rejected` : "",
    progress.done > 0 ? `${progress.done} done` : "",
    progress.blocked > 0 ? `${progress.blocked} blocked` : "",
    progress.running > 0 ? `${progress.running} running` : "",
    progress.queued > 0 ? `${progress.queued} queued` : "",
    progress.cancelled > 0 ? `${progress.cancelled} cancelled` : "",
    `${progress.failed} failed`,
  ].filter(Boolean);
  return `${progress.total} item${progress.total === 1 ? "" : "s"}: ${parts.join(", ")}`;
}

/**
 * The outcome an item's final report states with its first word (`Done:`,
 * `Blocked:` or `Failed:`, as its instructions ask), whatever list or heading
 * marks come before it. Null when it names none: such a report may be empty or
 * ask for something in any words, so the owner has to say whether it is done.
 */
export function parseItemReportOutcome(report: string): "done" | "blocked" | "failed" | null {
  const word = /^[^\p{L}\p{N}]*(done|blocked|failed)(?![\p{L}\p{N}])/iu.exec(report)?.[1];
  return (word?.toLowerCase() as "done" | "blocked" | "failed" | undefined) ?? null;
}

/**
 * A batch as the API shows it (`GET /api/batches`): items without their briefs,
 * reports cut to their start (`reportHead`); the detail view adds them back.
 */
export interface BatchView {
  id: string;
  name: string;
  questId: string;
  ownerSessionId: string;
  ownerNum: number | null;
  createdAt: number;
  defaults: BatchDefaults;
  pool?: string;
  concurrency: number;
  wake: BatchWake;
  deadline?: number;
  closedAt?: number;
  orphanedAt?: number;
  /** Closed, but this many item sessions are kept for their uncommitted work. */
  kept?: number;
  pilotKeys?: string[];
  pilotReleased?: boolean;
  progress: BatchProgress;
  progressText: string;
  preamble?: string;
  items: BatchItemView[];
}

export type BatchItemView = Omit<BatchItem, "brief" | "report" | "transcript" | "pendingMessage"> & {
  reportHead?: string;
  brief?: string;
  report?: string;
  transcript?: string;
};

/** What an item is waiting for, in a few words, when it waits for something other than its own work. */
export function itemWaitLabel(
  item: Pick<BatchItem, "key" | "state" | "waitingForSlot" | "promptSince">,
  batch?: Pick<Batch, "pilotKeys" | "pilotReleased">,
): string | null {
  if (item.state === "running" && item.promptSince) return "waits for an answer to a prompt";
  if (item.state === "queued" && waitsForPilot(batch, item.key)) return "waits for the pilot to be released";
  if (item.state === "queued" && item.waitingForSlot) return "waiting for a pool slot";
  return null;
}

/** Whether an item waits for the owner to release the batch after its pilot items. */
export function waitsForPilot(batch: Pick<Batch, "pilotKeys" | "pilotReleased"> | undefined, key: string): boolean {
  return !!batch?.pilotKeys && !batch.pilotReleased && !batch.pilotKeys.includes(key);
}
