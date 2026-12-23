import type { CodexContextLimits, CodexContextSize } from "./codex-context-file.js";
import { getCodexThreadIdFromParams } from "./codex-native-subagent-adapter-controller.js";
import { sessionTag } from "./session-tag.js";
import type { BrowserOutgoingMessage } from "./session-types.js";

/**
 * GitHub Copilot's limit on a Codex request's body: this many bytes are
 * accepted and one more is refused with "413 Payload Too Large" (measured
 * December 22, 2026). Codex resends every image in a thread's history with each
 * request, so from then on every request of the thread fails, a compaction
 * request included. Codex itself compacts only for tokens, and large
 * screenshots are few tokens for their size: 24 of them filled a request at
 * 300K of 700K tokens.
 */
export const CODEX_REQUEST_MAX_BYTES = 32 * 1024 * 1024;
/** Room for what a request carries besides the history measured, such as settings and a compaction's prompt. */
const REQUEST_OVERHEAD_BYTES = 256 * 1024;

/**
 * Images Copilot accepts in one request to some of its models, whatever their
 * size; the others took 500 (measured December 22, 2026). A refusal teaches the
 * guard the limit for a model not listed here.
 */
const LIMITED_IMAGE_COUNT = 50;
const IMAGE_COUNT_LIMITED_MODEL = /^gpt-(5\.|6-|6\.2-astra)/;

/**
 * The room kept for a turn's next step, which is sent before Takode can stop
 * it: the largest step of the conversation so far, and at least this much.
 */
const MIN_STEP_ROOM = { bytes: 2 * 1024 * 1024, images: 5 };

/** Recoveries from refused requests in one turn before its failure is reported after all. */
const MAX_RECOVERIES_PER_TURN = 3;

/** How long after thread/compact/start was accepted the compaction's turn may take to start. */
const COMPACTION_START_TIMEOUT_MS = 30_000;

/** How long a starting session waits for its first measure; it takes 1.5 s for a 240 MB record. */
const MEASURE_WAIT_MS = 10_000;

const REFUSED_SIZE = /unexpected status 413|payload too large/i;
const REFUSED_IMAGE_COUNT = /exceeded maximum number of images/i;

/** The thread's record on the session's machine (`codex-context-file.ts`). */
export interface CodexContextFile {
  measure(path: string, from: CodexContextSize | null): Promise<CodexContextSize>;
  leaveOutImages(path: string, limits: CodexContextLimits): Promise<number>;
}

/** What the guard needs from the Codex adapter. */
export interface CodexImageCompactionHost {
  readonly sessionId: string;
  readonly model: string | undefined;
  /** Absent when nothing can read the thread's record; the guard then only compacts on request. */
  readonly contextFile: CodexContextFile | undefined;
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
  emitError(message: string): void;
  /** Label the next compaction: Takode's for images, or one the user asked for. */
  markCompactionCause(cause: "image_limit" | "manual"): void;
  /** A compaction that was shown as running ended without Codex saying so. */
  closeOpenCompaction(): void;
  /** Stop the Codex process, so the bridge starts it again from the thread's record. */
  restartProcess(): void;
}

interface Run {
  /** The turn the bridge knows: the one interrupted, or null between turns. */
  turnId: string | null;
  stage: "interrupting" | "compacting" | "leaving_out" | "continuing";
  /** The user asked for this compaction. */
  manual: boolean;
  /** The model API refused a request as too large, so a compaction would be refused too. */
  refused: string | null;
  /** What the model is told when its turn goes on. */
  note: string;
  /** The compaction's own Codex turn, which the bridge never hears about. */
  compactionTurnId: string | null;
  /** The user stopped the turn meanwhile: end it after the current step instead of continuing. */
  stopRequested: boolean;
  /** Input that arrived meanwhile, sent on when the compaction is over. */
  held: BrowserOutgoingMessage[];
}

/**
 * Keeps a Codex thread's requests within what the model API accepts, measured
 * from the thread's own record (`codex-context-file.ts`).
 *
 * Normally it compacts the thread just before a request would be too large:
 * ahead of a turn, or in the middle of one by interrupting it, compacting and
 * continuing it. Codex's compaction on Copilot keeps no images. When a request
 * is refused after all (one step added more than the room kept for it), a
 * compaction would be refused too, so the guard replaces the oldest images in
 * the thread's record with notes, has Codex load the thread again, and
 * continues the turn: nothing but those images is lost.
 *
 * In the middle of a turn the bridge never sees the turn end: the interrupted
 * turn's and the compaction's results are dropped, and the turn that continues
 * the work stands in for the interrupted one under its turn id, so its result,
 * and any input steered into it, reach the bridge as the original turn's.
 */
export class CodexImageCompactionGuard {
  private path: string | null = null;
  private size: CodexContextSize | null = null;
  private largestStep = { bytes: 0, images: 0 };
  private imageCountLimited: boolean;
  private measuring: Promise<void> | null = null;
  private measureAgain = false;
  private run: Run | null = null;
  private recoveries = 0;
  /** The turn continuing an interrupted one, and the interrupted turn's id the bridge knows. */
  private alias: { actual: string; turnId: string } | null = null;
  /** A compaction failed: no other until the next turn starts, so a broken one is not retried in a loop. */
  private blocked = false;
  /** Held input is going back through the adapter and must not be held again. */
  private releasing = false;

  constructor(private readonly host: CodexImageCompactionHost) {
    this.imageCountLimited = !host.model || IMAGE_COUNT_LIMITED_MODEL.test(host.model);
  }

  /** The thread's record is now the file at `path`: at start, resume and revert. Resolves once it is measured. */
  attachContextFile(path: unknown): Promise<void> {
    this.path = typeof path === "string" && path ? path : null;
    this.size = null;
    this.largestStep = { bytes: 0, images: 0 };
    // A machine that does not answer must not keep the session from starting.
    return Promise.race([this.measure(), new Promise<void>((resolve) => setTimeout(resolve, MEASURE_WAIT_MS))]);
  }

  /**
   * Codex reports token usage after each step's output joined the history, just
   * as it sends the next request: measure then, and compact in the middle of
   * the turn once the following step might not fit.
   */
  observeStepEnd(params: Record<string, unknown>): void {
    if (this.isOtherThread(params)) return;
    void this.measure().then(() => this.maybeCompactMidTurn());
  }

  /** Codex got an error it will retry. A request that is too large stays so: recover at once. */
  observeRetriedError(params: Record<string, unknown>): void {
    if (this.isOtherThread(params) || params.willRetry !== true) return;
    const refusal = refusalIn(params.error);
    const actual = this.host.currentTurnId();
    if (!refusal || !actual || (params.turnId && params.turnId !== actual)) return;
    if (this.run) {
      if (this.run.refused) return;
      this.run.refused = refusal;
      if (this.run.stage === "compacting") this.interrupt(actual);
      return;
    }
    if (!this.mayRecover()) return;
    this.run = this.newRun(this.bridgeTurnId(actual), "interrupting", { refused: refusal });
    this.interrupt(actual);
  }

  /** Whether an item belongs to the turn that only makes Codex load the thread again: nothing to show. */
  hidesItem(params: Record<string, unknown>): boolean {
    return this.run?.stage === "leaving_out" && asRecord(params.item)?.type === "contextCompaction";
  }

  /**
   * The user's `/compact`: compact now. A running turn is interrupted for it and
   * goes on afterwards.
   */
  requestCompaction(): void {
    // On the outgoing queue, so a turn requested just before has started and is seen here.
    this.host.enqueue("compact", async () => {
      if (this.run || !this.host.threadId()) return;
      this.recoveries = 0;
      const actual = this.host.currentTurnId();
      this.run = this.newRun(actual && this.bridgeTurnId(actual), actual ? "interrupting" : "compacting", {
        manual: true,
        note: "Takode compacted this conversation in the middle of your turn because you were sent /compact.",
      });
      if (actual) this.interrupt(actual);
      else this.startCompaction();
    });
  }

  /**
   * Called with each message for Codex before it goes out. Returns true when
   * the guard keeps it: input arriving while a compaction runs, and a message
   * starting a turn on a thread that is too large, which then waits for the
   * compaction it starts.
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
    if (this.host.currentTurnId() || msg.type === "codex_steer_pending") return false;
    this.blocked = false;
    this.recoveries = 0;
    if (!this.nearLimit()) return false;
    console.log(`[codex-image-compaction] Compacting session ${this.tag()} before its next turn: ${this.describe()}`);
    this.run = this.newRun(null, "compacting");
    this.run.held.push(msg);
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
    if (run?.stage === "leaving_out" && !run.compactionTurnId) {
      run.compactionTurnId = turnId;
      this.interrupt(turnId);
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
  onTurnCompleted(turnId: string, status: string | undefined, error?: unknown): "drop" | string {
    const run = this.run;
    const bridgeTurnId = this.bridgeTurnId(turnId);
    const refusal = status === "completed" ? null : refusalIn(error);
    if (this.alias?.actual === turnId) this.alias = null;
    if (run && refusal) run.refused = refusal;

    if (run?.stage === "interrupting" && bridgeTurnId === run.turnId) {
      // Ended before the interrupt reached it, or stopped by the user: it ends as usual,
      // and the next turn compacts first.
      if ((status !== "interrupted" && !refusal) || run.stopRequested) {
        // A compaction the user asked for still runs, now that the turn is over.
        if (run.manual && !run.stopRequested) {
          run.turnId = null;
          this.startCompaction();
        } else this.finishRun();
        return bridgeTurnId;
      }
      this.startCompaction();
      return "drop";
    }
    if (run?.stage === "compacting" && turnId === run.compactionTurnId) {
      if (status === "completed") this.compactionSucceeded();
      else if (run.refused && !run.stopRequested && this.mayRecover()) this.leaveOutImages();
      else this.compactionFailed(errorText(error) ?? `it ended as ${status}`);
      return "drop";
    }
    if (run?.stage === "leaving_out" && turnId === run.compactionTurnId) {
      void this.replaceImagesAndReload(run, turnId);
      return "drop";
    }
    if (!run && refusal && this.mayRecover()) {
      this.run = this.newRun(bridgeTurnId, "leaving_out", { refused: refusal });
      this.leaveOutImages();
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
    if (this.run || this.blocked || !actual || !this.nearLimit()) return;
    console.log(`[codex-image-compaction] Interrupting session ${this.tag()} to compact it: ${this.describe()}`);
    this.run = this.newRun(this.bridgeTurnId(actual), "interrupting");
    this.interrupt(actual);
  }

  private interrupt(turnId: string): void {
    const threadId = this.host.threadId();
    this.host.enqueue("image_compaction_interrupt", async () => {
      try {
        await this.host.call("turn/interrupt", { threadId, turnId });
      } catch (err) {
        // The turn goes on and ends by itself; its end then closes the run.
        console.warn(`[codex-image-compaction] Interrupt failed for session ${this.tag()}:`, err);
      }
    });
  }

  private startCompaction(): void {
    const run = this.run;
    if (!run) return;
    // A request that would be refused is not worth sending: make room without one.
    if (run.refused || this.overLimit()) {
      if (this.mayRecover()) return this.leaveOutImages();
    }
    run.stage = "compacting";
    run.refused = null;
    this.host.markCompactionCause(run.manual ? "manual" : "image_limit");
    this.requestCompactionTurn(run, (reason) => this.compactionFailed(reason));
  }

  /** Ask Codex for a compaction, which it runs as a turn of its own. */
  private requestCompactionTurn(run: Run, failed: (reason: string) => void): void {
    const { stage } = run;
    run.compactionTurnId = null;
    this.host.enqueue("image_compaction", async () => {
      try {
        await this.host.call("thread/compact/start", { threadId: this.host.threadId() });
      } catch (err) {
        console.warn(`[codex-image-compaction] Compaction failed to start for session ${this.tag()}:`, err);
        return failed(String(err));
      }
      // Codex starts the compaction's turn at once; without one the held input would wait forever.
      setTimeout(() => {
        if (this.run !== run || run.stage !== stage || run.compactionTurnId) return;
        console.warn(`[codex-image-compaction] No compaction started for session ${this.tag()}`);
        failed("Codex did not start it");
      }, COMPACTION_START_TIMEOUT_MS);
    });
  }

  private compactionSucceeded(): void {
    // Nothing of what was measured is left.
    this.size = null;
    this.largestStep = { bytes: 0, images: 0 };
    void this.measure();
    this.continueOrFinish();
  }

  private compactionFailed(reason: string): void {
    this.blocked = true;
    this.host.closeOpenCompaction();
    if (this.run?.manual && !this.run.stopRequested) this.host.emitError(`Compaction failed: ${reason}`);
    this.continueOrFinish();
  }

  /**
   * Make room without a model request. Codex rereads a thread's record only
   * when it reverts the thread to before one of its turns, so this starts a
   * compaction just to interrupt it and has a turn to revert.
   */
  private leaveOutImages(): void {
    const run = this.run;
    if (!run) return;
    this.recoveries++;
    run.stage = "leaving_out";
    // Codex may have been compacting by itself when the request was refused.
    this.host.closeOpenCompaction();
    if (REFUSED_IMAGE_COUNT.test(run.refused ?? "")) this.imageCountLimited = true;
    console.warn(
      `[codex-image-compaction] Leaving out old images of session ${this.tag()}: ${this.describe()}` +
        (run.refused ? `, refused with "${run.refused}"` : ""),
    );
    this.requestCompactionTurn(run, (reason) => this.recoveryFailed(run, reason));
  }

  private async replaceImagesAndReload(run: Run, beforeTurnId: string): Promise<void> {
    let leftOut = 0;
    try {
      leftOut = await this.host.contextFile!.leaveOutImages(this.path!, {
        maxBytes: CODEX_REQUEST_MAX_BYTES / 2,
        maxImages: this.imageCountLimited ? LIMITED_IMAGE_COUNT / 2 : null,
      });
      if (leftOut === 0) return this.recoveryFailed(run, "the conversation has no images to leave out");
      const reverted = asRecord(
        await this.host.call("thread/revert", { threadId: this.host.threadId(), beforeTurnId }),
      );
      await this.attachContextFile(asRecord(reverted?.thread)?.path);
      console.log(`[codex-image-compaction] Left ${leftOut} images out of session ${this.tag()}: ${this.describe()}`);
      run.note =
        `Takode left the ${leftOut} oldest images out of this conversation in the middle of your turn, because the ` +
        "model API refused a request that was too large. View again any you still need, only a few at a time and no " +
        "larger than needed.";
    } catch (err) {
      this.recoveryFailed(run, String(err));
      // The images are out of the record all the same, and a new process reads it.
      if (leftOut > 0) this.host.restartProcess();
      return;
    }
    if (this.run !== run) return;
    run.refused = null;
    // The user asked for a compaction, which now fits.
    if (run.manual && !run.stopRequested) this.startCompaction();
    else this.continueOrFinish();
  }

  private recoveryFailed(run: Run, reason: string): void {
    if (this.run !== run) return;
    console.warn(`[codex-image-compaction] Could not make room in session ${this.tag()}: ${reason}`);
    this.blocked = true;
    const message = `${run.refused ?? "The conversation is too large to send"} (Takode could not leave out old images: ${reason})`;
    if (run.turnId) this.host.emitTurnResult(run.turnId, "failed", message);
    else this.host.emitError(message);
    this.finishRun();
  }

  private continueOrFinish(): void {
    const run = this.run;
    if (!run?.turnId) return this.finishRun();
    if (run.stopRequested) {
      this.host.emitTurnResult(run.turnId, "interrupted");
      return this.finishRun();
    }
    run.stage = "continuing";
    this.startContinuation(run, run.turnId);
  }

  private startContinuation(run: Run, turnId: string): void {
    this.host.enqueue("image_compaction_continue", async () => {
      if (this.run !== run || run.stage !== "continuing") return;
      if (run.stopRequested) {
        this.host.emitTurnResult(turnId, "interrupted");
        return this.finishRun();
      }
      try {
        // Codex keeps the thread's model, effort and other settings from the turn before.
        const text = `${run.note} Continue the task you were working on.`;
        const result = (await this.host.call("turn/start", {
          threadId: this.host.threadId(),
          input: [{ type: "text", text, text_elements: [] }],
        })) as { turn?: { id?: unknown } };
        if (typeof result?.turn?.id === "string") this.adoptContinuation(result.turn.id);
      } catch (err) {
        console.warn(`[codex-image-compaction] Could not continue session ${this.tag()} after compacting:`, err);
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

  private newRun(turnId: string | null, stage: Run["stage"], options: Partial<Run> = {}): Run {
    return {
      turnId,
      stage,
      manual: false,
      refused: null,
      note:
        `Takode compacted this conversation in the middle of your turn: its images were about to make requests too ` +
        "large for the model API. The images from before this point are no longer in your context; view or capture " +
        "again any you still need.",
      compactionTurnId: null,
      stopRequested: false,
      held: [],
      ...options,
    };
  }

  /** Whether making room by leaving out images can be tried (again) in this turn. */
  private mayRecover(): boolean {
    return !!this.host.contextFile && !!this.path && this.recoveries < MAX_RECOVERIES_PER_TURN;
  }

  /** Whether the thread's next step might make a request too large. */
  private nearLimit(): boolean {
    return this.exceedsWith({
      bytes: Math.max(this.largestStep.bytes, MIN_STEP_ROOM.bytes),
      images: Math.max(this.largestStep.images, MIN_STEP_ROOM.images),
    });
  }

  /** Whether a request with the thread's history is too large already. */
  private overLimit(): boolean {
    return this.exceedsWith({ bytes: 0, images: 0 });
  }

  private exceedsWith(room: { bytes: number; images: number }): boolean {
    if (!this.size || this.size.images === 0) return false;
    return (
      this.size.bytes + REQUEST_OVERHEAD_BYTES + room.bytes > CODEX_REQUEST_MAX_BYTES ||
      (this.imageCountLimited && this.size.images + room.images > LIMITED_IMAGE_COUNT)
    );
  }

  /** Bring the measured size up to date. Calls while one is under way share the one after it. */
  private measure(): Promise<void> {
    this.measureAgain = true;
    this.measuring ??= (async () => {
      while (this.measureAgain) {
        this.measureAgain = false;
        await this.measureOnce();
      }
    })().finally(() => {
      this.measuring = null;
    });
    return this.measuring;
  }

  private async measureOnce(): Promise<void> {
    const { path, size: before } = this;
    if (!path || !this.host.contextFile) return;
    try {
      const size = await this.host.contextFile.measure(path, before);
      // Replaced meanwhile by a revert or a compaction, which the next measure covers.
      if (this.path !== path || this.size !== before) return;
      if (before) {
        this.largestStep.bytes = Math.max(this.largestStep.bytes, size.bytes - before.bytes);
        this.largestStep.images = Math.max(this.largestStep.images, size.images - before.images);
      }
      this.size = size;
    } catch (err) {
      console.warn(`[codex-image-compaction] Could not measure the context of session ${this.tag()}:`, err);
    }
  }

  private isOtherThread(params: Record<string, unknown>): boolean {
    const threadId = getCodexThreadIdFromParams(params);
    return !!threadId && threadId !== this.host.threadId();
  }

  private describe(): string {
    if (!this.size) return "context not measured";
    return `${(this.size.bytes / 1024 / 1024).toFixed(1)} MiB with ${this.size.images} images in its context`;
  }

  private tag(): string {
    return sessionTag(this.host.sessionId);
  }
}

/** The model API's message when it refused a request for its size or its number of images, else null. */
function refusalIn(error: unknown): string | null {
  const text = [asRecord(error)?.message, asRecord(error)?.additionalDetails]
    .filter((part) => typeof part === "string")
    .find((part) => REFUSED_SIZE.test(part) || REFUSED_IMAGE_COUNT.test(part));
  return text ?? null;
}

function errorText(error: unknown): string | null {
  const message = asRecord(error)?.message;
  return typeof message === "string" ? message : null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}
