import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  LANDING_CHECK_SESSION_PREFIX,
  landingQueueKey,
  type LandingCheckReport,
  type LandingMachineCheck,
  type LandingTarget,
} from "../shared/landing-queue.js";
import type { LandingPlace } from "./landing-place.js";
import type { LandingRunnerRequest } from "./landing-queue-manager.js";

/** A check whose runner has not reported for this long has failed; runners report twice a minute. */
const SILENCE_LIMIT_MS = 3 * 60_000;
const MAX_KEPT_CHECKS = 20;

interface TrackedCheck {
  check: LandingMachineCheck;
  tokenHash: string;
  silence?: ReturnType<typeof setTimeout>;
  done: Promise<void>;
  resolveDone: () => void;
}

/**
 * Checks that a machine can run a branch's landings, before landings rely on
 * it. Each one starts a landing runner there exactly as a real landing would
 * (same launcher, environment and credentials check), which looks at what a
 * run needs and, for a full check, runs the gate on the branch's tip without
 * landing anything. Kept in memory only: a server restart ends them.
 */
export class LandingMachineChecks {
  private checks = new Map<string, TrackedCheck>();

  constructor(
    private deps: {
      launchRunner: (request: LandingRunnerRequest) => Promise<void>;
      machineName: (hostId: string | undefined) => string;
    },
  ) {}

  /** Start a check and return it at once; `finished` waits for its result. */
  async start(input: { target: LandingTarget; place: LandingPlace; full: boolean }): Promise<LandingMachineCheck> {
    const { target, place, full } = input;
    const token = randomBytes(24).toString("hex");
    const id = `lc-${randomBytes(4).toString("hex")}`;
    let resolveDone = () => {};
    const done = new Promise<void>((resolve) => (resolveDone = resolve));
    const check: LandingMachineCheck = {
      id,
      key: landingQueueKey(target),
      target,
      ...(place.hostId ? { hostId: place.hostId } : {}),
      machineName: this.deps.machineName(place.hostId),
      baseCheckout: place.baseCheckout,
      full,
      state: "running",
      startedAt: Date.now(),
      phase: "starting",
      steps: [],
    };
    const tracked: TrackedCheck = {
      check,
      tokenHash: createHash("sha256").update(token).digest("hex"),
      done,
      resolveDone,
    };
    this.checks.set(id, tracked);
    this.prune();
    this.expectReport(tracked);
    try {
      await this.deps.launchRunner({
        launchId: id,
        target,
        ...(place.hostId ? { hostId: place.hostId } : {}),
        baseCheckout: place.baseCheckout,
        sessionId: `${LANDING_CHECK_SESSION_PREFIX}${id}`,
        token,
        check: full ? "full" : "quick",
      });
    } catch (error) {
      this.settle(tracked, false, `A landing runner could not start there: ${(error as Error).message}`);
    }
    return check;
  }

  get(id: string): LandingMachineCheck | undefined {
    return this.checks.get(id)?.check;
  }

  async finished(id: string): Promise<LandingMachineCheck> {
    const tracked = this.checks.get(id)!;
    await tracked.done;
    return tracked.check;
  }

  /** The running check a request's credentials name, or null. */
  verify(sessionId: string | undefined, token: string | undefined): LandingMachineCheck | null {
    if (!sessionId?.startsWith(LANDING_CHECK_SESSION_PREFIX) || !token) return null;
    const tracked = this.checks.get(sessionId.slice(LANDING_CHECK_SESSION_PREFIX.length));
    if (tracked?.check.state !== "running") return null;
    const expected = Buffer.from(tracked.tokenHash, "hex");
    const actual = createHash("sha256").update(token).digest();
    return timingSafeEqual(expected, actual) ? tracked.check : null;
  }

  report(id: string, report: LandingCheckReport): void {
    const tracked = this.checks.get(id);
    if (tracked?.check.state !== "running") return;
    tracked.check.steps = report.steps;
    if (report.phase) tracked.check.phase = report.phase;
    if (report.logPath) tracked.check.logPath = report.logPath;
    if (report.done) this.settle(tracked, report.done.ok, report.done.problem);
    else this.expectReport(tracked);
  }

  /** The server saw a runner exit. Returns false when it was not a check's. */
  runnerExited(launchId: string, detail: string): boolean {
    const tracked = this.checks.get(launchId);
    if (!tracked) return false;
    if (tracked.check.state === "running")
      this.settle(tracked, false, `Its runner ended before reporting (${detail}).`);
    return true;
  }

  private expectReport(tracked: TrackedCheck): void {
    clearTimeout(tracked.silence);
    tracked.silence = setTimeout(
      () => this.settle(tracked, false, "Its runner stopped reporting (or its Takode build has no such check yet)."),
      SILENCE_LIMIT_MS,
    );
    tracked.silence.unref?.();
  }

  private settle(tracked: TrackedCheck, ok: boolean, problem: string | undefined): void {
    clearTimeout(tracked.silence);
    tracked.check.state = ok ? "passed" : "failed";
    tracked.check.finishedAt = Date.now();
    if (!ok) tracked.check.problem = problem ?? "The check failed.";
    tracked.resolveDone();
  }

  private prune(): void {
    for (const [id, { check }] of this.checks) {
      if (this.checks.size <= MAX_KEPT_CHECKS) return;
      if (check.state !== "running") this.checks.delete(id);
    }
  }
}
