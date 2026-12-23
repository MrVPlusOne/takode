/**
 * `takode land test` on the branch's landing machine. The worker's command
 * uploads its commits, follows the check there and gets the same output and
 * result as a local run. When that machine has no room or goes away, it says
 * so and the check runs where the worker is.
 */
import { execFile } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { cpus, constants as osConstants } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import type { LandingGateConfig, LandingTarget } from "../shared/landing-queue.js";
import { landingQueueKey } from "../shared/landing-queue.js";
import {
  LANDING_TEST_SESSION_PREFIX,
  type LandingTestAssignment,
  type LandingTestPlace,
  type LandingTestProgress,
  type LandingTestReport,
} from "../shared/landing-test-run.js";
import {
  type GateResult,
  type GateRunOptions,
  installDependencies,
  runGate,
  stopActiveGateCommands,
} from "./landing-gate.js";
import { git } from "./landing-git.js";
import { apiDelete, apiGet, apiPost, getCallerSessionId, isTransientApiError } from "./takode-core.js";

const FOLLOW_MS = 1_000;
/** The worker's command waits this long for a server that is away, such as during a restart. */
const SERVER_AWAY_MS = 90_000;
const REPORT_MS = 1_500;
/** The runner reports at least this often, so the server knows it is alive. */
const HEARTBEAT_MS = 10_000;
const STOP_SIGNALS: NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];
/**
 * Below this speed, compared with an unlimited command there, a check would
 * crawl and the worker's machine does better. Tests on busy machines set it to 0.
 */
const MIN_SPEED = Number(process.env.TAKODE_LANDING_TEST_MIN_SPEED ?? 0.5);

/** Where the branch's checks run for this caller; null without a chosen machine (or on a server without this). */
export async function landingTestPlace(base: string, target: LandingTarget): Promise<LandingTestPlace | null> {
  const query = `repo=${encodeURIComponent(target.repo)}&branch=${encodeURIComponent(target.branch)}`;
  const answer = await apiGet(base, `/landing/tests/place?${query}`).catch((error: Error) => {
    if (/^(Not Found|HTTP 404)/.test(error.message)) return { place: null };
    throw error;
  });
  return (answer as { place: LandingTestPlace | null }).place;
}

/**
 * Commands of a check run at the lowest priority and on these CPUs only (all
 * without a list), so the machine's landings and own work go first. On Linux
 * that is the idle class: beside other idle-class work on the same CPUs, nice
 * 19 alone left a check waiting milliseconds after every file it read.
 */
export function limitedPrefix(cpus: string | undefined): string[] {
  if (process.platform !== "linux") return ["nice", "-n", "19"];
  return ["nice", "-n", "19", "chrt", "-i", "0", ...(cpus ? ["taskset", "-c", cpus] : [])];
}

/** Run the check on the landing machine; null when it gave no result there, after saying why. */
export async function runOnLandingMachine(
  base: string,
  input: {
    target: LandingTarget;
    place: LandingTestPlace;
    change: { baseSha: string; head: string };
    selection?: Record<string, string[]>;
    uploadBundle: () => Promise<string>;
  },
): Promise<GateResult | null> {
  const { target, place, change, selection } = input;
  const here = (reason: string) => {
    console.log(`${reason} Running the check on this machine instead.`);
    return null;
  };
  const role = `${place.machineName}, where checks for ${landingQueueKey(target)} run,`;
  if (place.unavailable) return here(`${role} ${place.unavailable}.`);
  console.log(`Running it on ${place.machineName}, this branch's landing machine.`);
  const started = await input
    .uploadBundle()
    .then((bundleId) =>
      apiPost(base, "/landing/tests", {
        ...{ target, base: change.baseSha, tip: change.head, bundleId },
        ...(selection ? { selection } : {}),
      }),
    )
    .catch((error: Error) => error);
  if (started instanceof Error) return here(`The check could not start on ${place.machineName}: ${started.message}.`);
  const { id } = started as { id: string };
  const onStop = (signal: NodeJS.Signals) => {
    console.log(`Stopped by ${signal}; stopping the check on ${place.machineName}.`);
    const exit = () => process.exit(128 + (osConstants.signals[signal] ?? 15));
    void apiDelete(base, `/landing/tests/${id}`).then(exit, exit);
  };
  for (const signal of STOP_SIGNALS) process.on(signal, onStop);
  try {
    let next = 0;
    let reachedAt = Date.now();
    for (;;) {
      const progress = await apiGet(base, `/landing/tests/${id}?after=${next}`).then(
        (answer) => answer as LandingTestProgress,
        (error: Error) => error,
      );
      if (progress instanceof Error) {
        // A restarted server no longer knows the check.
        const forgotten = progress.message.startsWith("No such landing test");
        if (forgotten || Date.now() - reachedAt > SERVER_AWAY_MS)
          return here(`The check on ${place.machineName} was lost (${progress.message}).`);
      } else {
        reachedAt = Date.now();
        for (const line of progress.lines) console.log(line);
        next = progress.next;
        if (progress.result) return progress.result as GateResult;
        if (progress.noResult) return here(progress.noResult.reason);
      }
      await new Promise((resolve) => setTimeout(resolve, FOLLOW_MS));
    }
  } finally {
    for (const signal of STOP_SIGNALS) process.off(signal, onStop);
  }
}

/**
 * The checkout a check uses. It keeps its path between checks, so tools that
 * cache by path (an incremental type check) stay fast, but not its files.
 */
export function testCheckoutPath(landingHome: string, target: LandingTarget, slot: number): string {
  return join(landingHome, "tests", `${target.repo}-${target.branch.replace(/[^A-Za-z0-9._-]/g, "_")}-${slot}`);
}

/** The runner on the landing machine: run the assigned check and leave nothing behind. */
export async function runAssignedTest(
  base: string,
  input: {
    target: LandingTarget;
    baseCheckout: string;
    /** The branch's saved gate; absent when it has none any more. */
    config?: LandingGateConfig;
    checkout: (slot: number) => string;
    /** Take the checkout for this process; returns its release. */
    lock: (checkout: string) => Promise<() => Promise<void>>;
  },
): Promise<void> {
  const { baseCheckout, config } = input;
  const id = getCallerSessionId().slice(LANDING_TEST_SESSION_PREFIX.length);
  const reporter = startReporter(base, id);
  let cleanup = async () => {};
  let stopping = false;
  const stop = async (code: number) => {
    stopping = true;
    stopActiveGateCommands("SIGTERM");
    await cleanup();
    process.exit(code);
  };
  // The server refuses reports of a check nobody waits for any more.
  reporter.onRefused(() => void stop(1));
  for (const signal of STOP_SIGNALS) process.on(signal, () => void stop(128 + (osConstants.signals[signal] ?? 15)));
  let final: LandingTestReport;
  try {
    if (!config) throw new Error(`No landing gate is saved for ${landingQueueKey(input.target)} any more`);
    const assignment = (await apiGet(base, `/landing/tests/${id}/assignment`)) as LandingTestAssignment;
    const prefix = limitedPrefix(assignment.testCpus);
    const speed = await relativeSpeed(prefix, Math.min(8, cpuCount(assignment.testCpus)));
    console.log(`A limited command runs at ${Math.round(speed * 100)}% of an unlimited one's speed here.`);
    if (speed < MIN_SPEED) {
      final = { noResult: { reason: "That machine is too busy for it right now." } };
    } else {
      const dir = input.checkout(assignment.slot);
      const baseline = `${dir}-baseline`;
      const ref = `refs/takode/landing-tests/${id}`;
      const unlock = await input.lock(dir);
      let cleaned: Promise<void> | undefined;
      let adding: Promise<void> = Promise.resolve();
      // A stopped check adds no checkout after its cleanup, which waits for one being added.
      const add = (path: string, commit: string) =>
        stopping ? new Promise<void>(() => {}) : (adding = addCheckout(baseCheckout, path, commit));
      cleanup = () =>
        (cleaned ??= (async () => {
          await adding.catch(() => undefined);
          for (const path of [dir, baseline]) await removeCheckout(baseCheckout, path);
          await git(baseCheckout, ["update-ref", "-d", ref]).catch(() => undefined);
          await unlock();
        })());
      await cleanupLeftovers(baseCheckout, [dir, baseline]);
      await fetchAssignedCommits(baseCheckout, assignment, ref, dir);
      await add(dir, assignment.tip);
      let baselineReady: Promise<string> | undefined;
      const options: GateRunOptions = {
        dir,
        config,
        prefix,
        discardReports: true,
        log: reporter.log,
        phase: (phase) => reporter.log(`[phase] ${phase}`),
        ...(assignment.selection ? { testSelection: assignment.selection } : {}),
        baselineDir: () =>
          (baselineReady ??= (async () => {
            await add(baseline, assignment.base);
            await installDependencies(baseline, config, options);
            return baseline;
          })()),
      };
      final = { result: await runGate(options) };
    }
  } catch (error) {
    final = { noResult: { reason: `The check could not run there: ${(error as Error).message}.` } };
  } finally {
    await cleanup();
  }
  await reporter.finish(final);
  process.exit(0);
}

/** Sends output lines and heartbeats to the server, and the end after everything before it. */
function startReporter(base: string, id: string) {
  let pending: string[] = [];
  let sentAt = 0;
  let refused = () => {};
  let sending: Promise<void> = Promise.resolve();
  const send = async (report: LandingTestReport): Promise<void> => {
    const lines = pending;
    pending = [];
    sentAt = Date.now();
    await apiPost(base, `/landing/tests/${id}/report`, { ...report, lines }).catch((error: Error) => {
      if (!isTransientApiError(error)) return refused();
      // The server is away for a moment: keep the lines for the next report.
      pending = [...lines, ...pending];
      throw error;
    });
  };
  const timer = setInterval(() => {
    if (pending.length === 0 && Date.now() - sentAt < HEARTBEAT_MS) return;
    sending = sending.then(() => send({})).catch(() => undefined);
  }, REPORT_MS);
  return {
    log: (line: string) => {
      console.log(line);
      pending.push(line);
    },
    onRefused: (listener: () => void) => {
      refused = listener;
    },
    finish: async (report: LandingTestReport) => {
      clearInterval(timer);
      await sending;
      for (let attempt = 0; attempt < 10; attempt++) {
        const sent = await send(report).then(
          () => true,
          () => false,
        );
        if (sent) return;
        await new Promise((resolve) => setTimeout(resolve, 2_000));
      }
    },
  };
}

async function fetchAssignedCommits(
  baseCheckout: string,
  { bundle, tip }: LandingTestAssignment,
  ref: string,
  dir: string,
): Promise<void> {
  const file = `${dir}.bundle`;
  await mkdir(dirname(file), { recursive: true });
  try {
    await writeFile(file, Buffer.from(bundle, "base64"));
    await git(baseCheckout, ["fetch", "--quiet", "--no-tags", file, `HEAD:${ref}`]);
  } finally {
    await rm(file, { force: true });
  }
  if ((await git(baseCheckout, ["rev-parse", ref])) !== tip)
    throw new Error("its bundle does not end at the tested tip");
}

async function addCheckout(baseCheckout: string, dir: string, commit: string): Promise<void> {
  await git(baseCheckout, ["worktree", "add", "--quiet", "--detach", "--force", dir, commit]);
}

async function removeCheckout(baseCheckout: string, dir: string): Promise<void> {
  await git(baseCheckout, ["worktree", "remove", "--force", dir]).catch(() =>
    rm(dir, { recursive: true, force: true }),
  );
}

/** Remove what a check that was killed outright left in this slot. */
async function cleanupLeftovers(baseCheckout: string, dirs: string[]): Promise<void> {
  for (const dir of dirs) await removeCheckout(baseCheckout, dir);
}

/** Reads and computes in small turns for 0.8 s, as test runs do, and prints how many turns it got. */
const SPEED_PROBE = `
const { readFile } = require("node:fs/promises");
(async () => {
  let turns = 0;
  for (const end = performance.now() + 800; performance.now() < end; turns++) {
    await readFile("/dev/null");
    for (let i = 0; i < 20000; i++);
  }
  console.log(turns);
})();`;

/** How fast limited commands run here now, compared with unlimited ones: `count` probes of each, one after the other. */
export async function relativeSpeed(prefix: string[], count: number): Promise<number> {
  const limited = await probeTurns(prefix, count);
  return limited / Math.max(1, await probeTurns([], count));
}

async function probeTurns(prefix: string[], count: number): Promise<number> {
  const probes = Array.from({ length: count }, async () => {
    const [command, ...args] = [...prefix, process.execPath, "-e", SPEED_PROBE];
    const { stdout } = await promisify(execFile)(command!, args);
    return Number(stdout);
  });
  return (await Promise.all(probes)).reduce((sum, turns) => sum + turns, 0);
}

/** How many CPUs a `taskset` list names; without one, the machine's. */
export function cpuCount(list: string | undefined): number {
  if (!list) return cpus().length;
  return list.split(",").reduce((sum, range) => {
    const [from, to = from] = range.split("-").map(Number);
    return sum + to! - from! + 1;
  }, 0);
}
