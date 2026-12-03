import type { BrowserOutgoingMessage } from "./session-types.js";
import { sessionTag } from "./session-tag.js";
import { isCompactSlashCommand } from "./codex-adapter-utils.js";
import { getCodexThreadIdFromParams } from "./codex-native-subagent-adapter-controller.js";

/**
 * Images a Codex thread may hold before Takode compacts it.
 *
 * Codex resends every image in a thread's history with each model request, and
 * GitHub Copilot (like OpenAI's Responses API) refuses a request with more than
 * 50 images. From then on every request of the thread fails, a compaction
 * request included, since it carries the same images. Codex compacts only for
 * tokens, and 50 screenshots are far below that: a computer-use helper failed
 * at 245K of its 700K tokens, after 49 screenshots in a single turn. Codex's
 * compaction on Copilot keeps no images, so Takode compacts before the cap:
 * ahead of a turn when the thread already holds this many, and in the middle
 * of a turn by interrupting it, compacting and continuing it.
 *
 * The 10 images of margin cover what the count misses (see
 * `countCodexItemImages`) and images added while the interrupt is on its way.
 */
export const CODEX_CONTEXT_IMAGE_BUDGET = 40;

/** How long after thread/compact/start was accepted the compaction's turn may take to start. */
const COMPACTION_START_TIMEOUT_MS = 30_000;

/** What the model is told when its turn goes on after a compaction for images. */
export function codexImageCompactionContinuation(images: number): string {
  return (
    `Takode compacted this conversation in the middle of your turn: it held about ${images} images, ` +
    "and the model API rejects requests with more than 50. The images from before this point are no longer " +
    "in your context; view or capture again any you still need. Continue the task you were working on."
  );
}

const IMAGE_ENTRY = /"type"\s*:\s*"image"/g;

/**
 * Images a completed Codex item adds to its thread's history, as far as
 * app-server notifications show them.
 *
 * Computer use runs in code mode: the `exec` tool's script calls the
 * computer-use MCP tool and passes its screenshot on with `image()`. No
 * notification carries the `exec` output, but the nested MCP call's does,
 * with the screenshot written as JSON text inside the result
 * (`{"content":[{"type":"image",...}]}`), so image entries in result text are
 * counted too. A script that makes an image out of a file is the one case not
 * seen: in the Codex logs of the laptop's computer-use sessions (December 2026)
 * the count missed at most 3 of 65 images.
 */
export function countCodexItemImages(item: unknown): number {
  const record = asRecord(item);
  switch (record?.type) {
    case "imageView":
      return 1;
    case "mcpToolCall":
      return entries(asRecord(record.result)?.content).reduce((sum, entry) => {
        if (entry.type === "image") return sum + 1;
        return typeof entry.text === "string" ? sum + (entry.text.match(IMAGE_ENTRY)?.length ?? 0) : sum;
      }, 0);
    case "dynamicToolCall":
      return entries(record.contentItems).filter((entry) => entry.type === "inputImage").length;
    case "userMessage":
      return entries(record.content).filter((entry) => entry.type === "image" || entry.type === "localImage").length;
    default:
      return 0;
  }
}

/** What the guard needs from the Codex adapter. */
export interface CodexImageCompactionHost {
  readonly sessionId: string;
  threadId(): string | null;
  currentTurnId(): string | null;
  setCurrentTurnId(turnId: string): void;
  call(method: string, params: Record<string, unknown>): Promise<unknown>;
  /** Run on the adapter's outgoing queue, in order with the session's own input. */
  enqueue(label: string, run: () => Promise<void>): void;
  /** Send on a message the guard held while it compacted. */
  redispatch(msg: BrowserOutgoingMessage): void;
  /** End the turn the bridge knows, when the guard ends it itself. */
  emitTurnResult(turnId: string, status: string, errorMessage?: string): void;
  /** Label the next compaction as Takode's, for images. */
  markCompactionCause(): void;
  /** Keep the count with the session, so a relaunch that resumes the thread starts from it. */
  saveCount(state: CodexContextImages): void;
}

/** A thread's image count, as saved with the session. */
export interface CodexContextImages {
  threadId: string;
  count: number;
}

interface Run {
  /** The turn the bridge knows: the one interrupted, or null for a compaction ahead of a turn. */
  turnId: string | null;
  stage: "interrupting" | "compacting" | "continuing";
  /** Images counted when the compaction was decided, for the continuation's note. */
  images: number;
  /** The compaction's own Codex turn, which the bridge never hears about. */
  compactionTurnId: string | null;
  /** The user stopped the turn meanwhile: end it after the current step instead of continuing. */
  stopRequested: boolean;
  /** Input that arrived meanwhile, sent on when the compaction is over. */
  held: BrowserOutgoingMessage[];
}

/**
 * Keeps a Codex thread under the per-request image cap by compacting it (see
 * `CODEX_CONTEXT_IMAGE_BUDGET`).
 *
 * In the middle of a turn the bridge never sees the turn end: the interrupted
 * turn's and the compaction's results are dropped, and the turn that continues
 * the work stands in for the interrupted one under its turn id, so its result,
 * and any input steered into it, reach the bridge as the original turn's.
 */
export class CodexImageCompactionGuard {
  private count = 0;
  private run: Run | null = null;
  /** The turn continuing an interrupted one, and the interrupted turn's id the bridge knows. */
  private alias: { actual: string; turnId: string } | null = null;
  /** A compaction failed: no other until the next turn starts, so a broken one is not retried in a loop. */
  private blocked = false;
  /** Held input is going back through the adapter and must not be held again. */
  private releasing = false;

  constructor(
    private readonly host: CodexImageCompactionHost,
    private readonly saved?: CodexContextImages,
  ) {}

  /** The adapter started or resumed `threadId`; a resumed thread keeps its saved count. */
  attachThread(threadId: string): void {
    this.count = this.saved?.threadId === threadId ? this.saved.count : 0;
  }

  /** Count what a completed item adds, and compact in the middle of the turn once there is too much. */
  observeItemCompleted(params: Record<string, unknown>): void {
    const threadId = this.host.threadId();
    const itemThreadId = getCodexThreadIdFromParams(params);
    if (!threadId || (itemThreadId && itemThreadId !== threadId)) return;
    const item = asRecord(params.item);
    if (item?.type === "contextCompaction") {
      // Codex's compaction on Copilot keeps only text, whatever started it.
      this.setCount(0);
      return;
    }
    const added = countCodexItemImages(item);
    if (added === 0) return;
    this.setCount(this.count + added);
    this.maybeCompactMidTurn();
  }

  /**
   * Called with each message for Codex before it goes out. Returns true when
   * the guard keeps it: input arriving while a compaction runs, and a message
   * starting a turn on a thread with too many images, which then waits for
   * the compaction it starts.
   */
  intercept(msg: BrowserOutgoingMessage): boolean {
    if (this.releasing) return false;
    if (msg.type === "interrupt") {
      if (this.run) this.run.stopRequested = true;
      return false;
    }
    if (msg.type !== "user_message" && msg.type !== "codex_start_pending" && msg.type !== "codex_steer_pending") {
      return false;
    }
    if (this.run) {
      this.run.held.push(msg);
      return true;
    }
    const startsTurn =
      !this.host.currentTurnId() &&
      msg.type !== "codex_steer_pending" &&
      !(msg.type === "user_message" && isCompactSlashCommand(msg.content));
    if (!startsTurn) return false;
    this.blocked = false;
    if (this.count < CODEX_CONTEXT_IMAGE_BUDGET) return false;
    console.log(
      `[codex-image-compaction] Compacting session ${sessionTag(this.host.sessionId)} before its next turn: ` +
        `about ${this.count} images in its context`,
    );
    this.run = {
      turnId: null,
      stage: "compacting",
      images: this.count,
      compactionTurnId: null,
      stopRequested: false,
      held: [msg],
    };
    this.startCompaction();
    return true;
  }

  /** Codex started a turn. Returns true when it is the guard's own, which the bridge must not hear about. */
  claimTurnStart(turnId: string): boolean {
    const run = this.run;
    if (run?.stage === "compacting" && !run.compactionTurnId) {
      run.compactionTurnId = turnId;
      return true;
    }
    if (run?.stage === "continuing") {
      this.adoptContinuation(turnId);
      return true;
    }
    return false;
  }

  /**
   * Codex ended a turn. Returns "drop" when the bridge must not hear about it,
   * else the turn id to report its result under.
   */
  onTurnCompleted(turnId: string, status: string | undefined): "drop" | string {
    const run = this.run;
    const bridgeTurnId = this.bridgeTurnId(turnId);
    if (this.alias?.actual === turnId) this.alias = null;
    if (run?.stage === "interrupting" && bridgeTurnId === run.turnId) {
      // Ended before the interrupt reached it, or stopped by the user: it ends as usual,
      // and the next turn compacts first.
      if (status !== "interrupted" || run.stopRequested) {
        this.finishRun();
        return bridgeTurnId;
      }
      run.stage = "compacting";
      this.startCompaction();
      return "drop";
    }
    if (run?.stage === "compacting" && turnId === run.compactionTurnId) {
      this.compactionEnded(status === "completed");
      return "drop";
    }
    return bridgeTurnId;
  }

  /** The turn Codex is running for the turn id the bridge knows. */
  actualTurnId(turnId: string): string {
    return this.alias?.turnId === turnId ? this.alias.actual : turnId;
  }

  /** The turn id the bridge knows for a turn Codex is running. */
  bridgeTurnId(turnId: string): string {
    return this.alias?.actual === turnId ? this.alias.turnId : turnId;
  }

  private maybeCompactMidTurn(): void {
    const actual = this.host.currentTurnId();
    if (this.count < CODEX_CONTEXT_IMAGE_BUDGET || this.run || this.blocked || !actual) return;
    const threadId = this.host.threadId();
    if (!threadId) return;
    console.log(
      `[codex-image-compaction] Interrupting session ${sessionTag(this.host.sessionId)} to compact it: ` +
        `about ${this.count} images in its context`,
    );
    this.run = {
      turnId: this.bridgeTurnId(actual),
      stage: "interrupting",
      images: this.count,
      compactionTurnId: null,
      stopRequested: false,
      held: [],
    };
    this.host.enqueue("image_compaction_interrupt", async () => {
      try {
        await this.host.call("turn/interrupt", { threadId, turnId: actual });
      } catch (err) {
        // The turn goes on and ends by itself; its end then closes the run.
        console.warn(`[codex-image-compaction] Interrupt failed for session ${sessionTag(this.host.sessionId)}:`, err);
      }
    });
  }

  private startCompaction(): void {
    const threadId = this.host.threadId();
    const run = this.run;
    this.host.markCompactionCause();
    this.host.enqueue("image_compaction", async () => {
      try {
        await this.host.call("thread/compact/start", { threadId });
      } catch (err) {
        console.warn(
          `[codex-image-compaction] Compaction failed to start for session ${sessionTag(this.host.sessionId)}:`,
          err,
        );
        return this.compactionEnded(false);
      }
      // Codex starts the compaction's turn at once; without one the held input would wait forever.
      setTimeout(() => {
        if (this.run !== run || run?.stage !== "compacting" || run.compactionTurnId) return;
        console.warn(`[codex-image-compaction] No compaction started for session ${sessionTag(this.host.sessionId)}`);
        this.compactionEnded(false);
      }, COMPACTION_START_TIMEOUT_MS);
    });
  }

  private compactionEnded(succeeded: boolean): void {
    const run = this.run;
    if (!run) return;
    // Codex's compaction kept no images (its contextCompaction item usually said so already).
    if (succeeded) this.setCount(0);
    else this.blocked = true;
    if (!run.turnId) return this.finishRun();
    if (run.stopRequested) {
      this.host.emitTurnResult(run.turnId, "interrupted");
      return this.finishRun();
    }
    run.stage = "continuing";
    this.startContinuation(run.turnId, run.images);
  }

  private startContinuation(turnId: string, images: number): void {
    const threadId = this.host.threadId();
    this.host.enqueue("image_compaction_continue", async () => {
      if (this.run?.stage !== "continuing") return;
      if (this.run.stopRequested) {
        this.host.emitTurnResult(turnId, "interrupted");
        return this.finishRun();
      }
      try {
        // Codex keeps the thread's model, effort and other settings from the turn before.
        const result = (await this.host.call("turn/start", {
          threadId,
          input: [{ type: "text", text: codexImageCompactionContinuation(images), text_elements: [] }],
        })) as { turn?: { id?: unknown } };
        if (typeof result?.turn?.id === "string") this.adoptContinuation(result.turn.id);
      } catch (err) {
        console.warn(
          `[codex-image-compaction] Could not continue session ${sessionTag(this.host.sessionId)} after compacting:`,
          err,
        );
        this.host.emitTurnResult(turnId, "failed", `Takode compacted the conversation but could not continue: ${err}`);
        this.finishRun();
      }
    });
  }

  private adoptContinuation(actual: string): void {
    const run = this.run;
    if (run?.stage !== "continuing" || !run.turnId) return;
    this.alias = { actual, turnId: run.turnId };
    this.host.setCurrentTurnId(actual);
    this.finishRun();
  }

  private finishRun(): void {
    const held = this.run?.held ?? [];
    this.run = null;
    this.releasing = true;
    try {
      for (const msg of held) this.host.redispatch(msg);
    } finally {
      this.releasing = false;
    }
  }

  private setCount(count: number): void {
    const threadId = this.host.threadId();
    if (count === this.count || !threadId) return;
    this.count = count;
    this.host.saveCount({ threadId, count });
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function entries(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(asRecord).filter((entry) => entry !== null) : [];
}
