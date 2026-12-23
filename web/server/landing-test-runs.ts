import { randomBytes } from "node:crypto";
import {
  LANDING_TEST_SESSION_PREFIX,
  type LandingTestProgress,
  type LandingTestReport,
  type LandingTestRequest,
} from "../shared/landing-test-run.js";
import type { LandingTarget } from "../shared/landing-queue.js";
import type { LandingPlace } from "./landing-place.js";
import type { LandingRunnerRequest } from "./landing-queue-manager.js";
import { issueRunnerToken, runnerTokenMatches } from "./landing-runner-credentials.js";

/** Runners report at least every 10 s; one silent for this long is gone. */
const RUNNER_SILENCE_MS = 60_000;
/** The worker's command asks every second; without it nobody wants the result any more. */
const CALLER_SILENCE_MS = 60_000;
/** A finished check is kept this long for its caller to read the end. */
const KEEP_FINISHED_MS = 5 * 60_000;
const SWEEP_MS = 10_000;

export interface LandingTestRun extends LandingTestRequest {
  id: string;
  target: LandingTarget;
  place: LandingPlace;
  testCpus?: string;
  slot: number;
  callerSessionId: string;
}

interface TrackedRun {
  run: LandingTestRun;
  tokenHash: string;
  lines: string[];
  /** Lines already dropped from `lines` because the caller has them. */
  dropped: number;
  outcome?: Pick<LandingTestProgress, "result" | "noResult">;
  runnerSeenAt: number;
  callerSeenAt: number;
  endedAt?: number;
}

/**
 * Pre-submit checks running on landing machines. Each one is a runner process
 * started like a landing's, with its own one-off credentials. Kept in memory
 * only: after a server restart the runner is refused and stops, and the
 * worker's command runs the check on its own machine.
 */
export class LandingTestRuns {
  private runs = new Map<string, TrackedRun>();
  private sweepTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private deps: {
      launchRunner: (request: LandingRunnerRequest) => Promise<void>;
      machineUnavailable: (hostId: string) => string | null;
      machineName: (hostId: string | undefined) => string;
      now?: () => number;
    },
  ) {}

  /** Start a check on `place`; its end, also a failed start, is read with `follow`. */
  async start(input: Omit<LandingTestRun, "id" | "slot">): Promise<LandingTestRun> {
    const id = `lt-${randomBytes(4).toString("hex")}`;
    const run: LandingTestRun = { ...input, id, slot: this.freeSlot(input.place.hostId) };
    const { token, tokenHash } = issueRunnerToken();
    const now = this.now();
    this.runs.set(id, { run, tokenHash, lines: [], dropped: 0, runnerSeenAt: now, callerSeenAt: now });
    this.sweepTimer ??= setInterval(() => this.sweep(), SWEEP_MS);
    this.sweepTimer.unref?.();
    try {
      await this.deps.launchRunner({
        launchId: id,
        target: run.target,
        ...(run.place.hostId ? { hostId: run.place.hostId } : {}),
        baseCheckout: run.place.baseCheckout,
        sessionId: `${LANDING_TEST_SESSION_PREFIX}${id}`,
        token,
        check: "test",
      });
    } catch (error) {
      this.end(id, `It could not start on ${this.machine(run)}: ${(error as Error).message}.`);
    }
    return run;
  }

  /** The unfinished run a runner's credentials name, or null. */
  verify(sessionId: string | undefined, token: string | undefined): LandingTestRun | null {
    if (!sessionId?.startsWith(LANDING_TEST_SESSION_PREFIX) || !token) return null;
    const tracked = this.runs.get(sessionId.slice(LANDING_TEST_SESSION_PREFIX.length));
    if (!tracked || tracked.outcome || !runnerTokenMatches(tracked.tokenHash, token)) return null;
    return tracked.run;
  }

  report(id: string, report: LandingTestReport): void {
    const tracked = this.runs.get(id);
    if (!tracked || tracked.outcome) return;
    tracked.runnerSeenAt = this.now();
    tracked.lines.push(...(report.lines ?? []));
    if (report.result !== undefined) this.settle(tracked, { result: report.result });
    else if (report.noResult) this.settle(tracked, { noResult: report.noResult });
  }

  /** What happened since line `after`; null for a run this caller did not start (or one from before a restart). */
  follow(id: string, callerSessionId: string, after: number): LandingTestProgress | null {
    const tracked = this.runs.get(id);
    if (tracked?.run.callerSessionId !== callerSessionId) return null;
    this.endIfUnreachable(tracked);
    tracked.callerSeenAt = this.now();
    // The caller has everything before `after`, so long runs keep only what is new.
    const drop = Math.min(Math.max(after - tracked.dropped, 0), tracked.lines.length);
    tracked.lines.splice(0, drop);
    tracked.dropped += drop;
    return {
      lines: [...tracked.lines],
      next: tracked.dropped + tracked.lines.length,
      ...tracked.outcome,
    };
  }

  isActiveOn(hostId: string): boolean {
    return [...this.runs.values()].some(({ run, outcome }) => !outcome && run.place.hostId === hostId);
  }

  /** The caller gave up: the runner is refused at its next report and stops. */
  stop(id: string, callerSessionId: string): boolean {
    if (this.runs.get(id)?.run.callerSessionId !== callerSessionId) return false;
    this.end(id, "It was stopped.");
    return true;
  }

  /** The server saw a runner exit. Returns false when it was not a test's. */
  runnerExited(launchId: string, detail: string): boolean {
    if (!this.runs.has(launchId)) return false;
    this.end(launchId, `Its runner ended before it finished (${detail}).`);
    return true;
  }

  sweep(): void {
    const now = this.now();
    for (const [id, tracked] of this.runs) {
      if (tracked.endedAt) {
        if (now - tracked.endedAt > KEEP_FINISHED_MS) this.runs.delete(id);
        continue;
      }
      this.endIfUnreachable(tracked);
      if (now - tracked.callerSeenAt > CALLER_SILENCE_MS) this.end(id, "The command that asked for it is gone.");
    }
    if (this.runs.size > 0 || !this.sweepTimer) return;
    clearInterval(this.sweepTimer);
    this.sweepTimer = null;
  }

  private endIfUnreachable({ run, runnerSeenAt }: TrackedRun): void {
    const away = run.place.hostId ? this.deps.machineUnavailable(run.place.hostId) : null;
    if (away) this.end(run.id, `${this.machine(run)} ${away}.`);
    else if (this.now() - runnerSeenAt > RUNNER_SILENCE_MS)
      this.end(run.id, `The check on ${this.machine(run)} stopped reporting.`);
  }

  private end(id: string, reason: string): void {
    const tracked = this.runs.get(id);
    if (tracked && !tracked.outcome) this.settle(tracked, { noResult: { reason } });
  }

  private settle(tracked: TrackedRun, outcome: NonNullable<TrackedRun["outcome"]>): void {
    tracked.outcome = outcome;
    tracked.endedAt = this.now();
  }

  private freeSlot(hostId: string | undefined): number {
    const used = new Set(
      [...this.runs.values()].filter((r) => !r.outcome && r.run.place.hostId === hostId).map((r) => r.run.slot),
    );
    let slot = 1;
    while (used.has(slot)) slot++;
    return slot;
  }

  private machine(run: LandingTestRun): string {
    return this.deps.machineName(run.place.hostId);
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }
}
