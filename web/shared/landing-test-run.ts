/**
 * Pre-submit checks (`takode land test`) that run on the branch's landing
 * machine instead of the worker's. The server starts a runner there like a
 * landing's; the worker's command follows its output and gets its result.
 */

/** Session ID prefix of a test runner's credentials. */
export const LANDING_TEST_SESSION_PREFIX = "landing-test:";

/** What to test: the worker's commits after `base`, as an uploaded bundle. */
export interface LandingTestRequest {
  base: string;
  tip: string;
  bundleId: string;
  /** Chosen test paths by gate step; absent for the whole gate. */
  selection?: Record<string, string[]>;
}

/** Where a branch's pre-submit checks run, for one caller. */
export interface LandingTestPlace {
  machineName: string;
  /** The caller already is on that machine. */
  here: boolean;
  /** CPUs the checks may use there, as a `taskset` list; absent for all. */
  testCpus?: string;
  /** Lease pool that caps concurrent full runs there; absent when none applies. */
  fullPool?: string;
  /** Why it cannot run one now, worded to follow its name ("is offline"). */
  unavailable?: string;
}

/** What the runner on the landing machine needs. */
export interface LandingTestAssignment extends LandingTestRequest {
  /** The bundle, in base64. */
  bundle: string;
  /** Number of the checkout to use, so checks at the same time never share one. */
  slot: number;
  testCpus?: string;
}

/** Why a check gave no result; the worker's command then runs it on its own machine. */
export interface LandingTestNoResult {
  /** A full sentence. */
  reason: string;
}

/** What the worker's command reads while it follows a check. */
export interface LandingTestProgress {
  /** Output lines from the requested position on. */
  lines: string[];
  next: number;
  /** The gate's result, once finished (`GateResult`; the server passes it through). */
  result?: unknown;
  noResult?: LandingTestNoResult;
}

/** What the runner sends: new output lines, and finally its result or why there is none. */
export interface LandingTestReport {
  lines?: string[];
  result?: unknown;
  noResult?: LandingTestNoResult;
}

/** Whether a string is a CPU list `taskset -c` takes, such as `96-127` or `0-3,8`. */
export function isCpuList(value: string): boolean {
  return /^\d+(-\d+)?(,\d+(-\d+)?)*$/.test(value);
}
