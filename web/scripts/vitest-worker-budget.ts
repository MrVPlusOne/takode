import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { availableParallelism, cpus, loadavg } from "node:os";
import { promisify } from "node:util";
import { allowedCpus, cgroupCpuLimit, cpuLimit, type CpuLimit } from "../server/machine-cpus.js";

/**
 * How many test workers one Vitest run should start.
 *
 * Several agents often run the suite at once; each starting a worker per CPU
 * starves process- and git-heavy tests into timeouts without finishing any
 * sooner overall. So a run sizes its pool to the CPUs it may actually use,
 * minus the ones already busy.
 *
 * The CPUs a run may use are the fewest of the CPUs the runtime reports, the
 * CPUs this process may be scheduled on (affinity, as with cpuset job slots),
 * and the CPU quota of its cgroup (as in containers). Bun's
 * `os.availableParallelism()` honors neither of the last two, so a container
 * with a 15-CPU quota on a 96-CPU node otherwise starts dozens of workers.
 *
 * Busy CPUs come from the load average only when the run may use the whole
 * machine. Inside a quota or a CPU subset the load average describes the whole
 * node, so busy CPUs are the cgroup's measured CPU use over a short sample.
 */
export async function vitestWorkerCount(root = "/", sampleMs = 300): Promise<number> {
  const machineCpus = cpus().length || availableParallelism();
  const limit = await cpuLimit(root);
  const budget = Math.max(1, Math.min(availableParallelism(), limit.cpus ?? Infinity));
  const constrained = budget < machineCpus;
  const busy = constrained ? ((await sampleBusyCpus(limit.usageFile, sampleMs)) ?? 0) : loadavg()[0]!;
  return workersFor(budget, busy);
}

/**
 * Keep this test run, and every worker and process it starts, to the CPUs
 * `testCpus` picks. Call it before starting workers: they inherit the set.
 */
export async function confineToTestCpus(root = "/", pid = process.pid): Promise<void> {
  const cpus = await testCpus(root);
  if (!cpus) return;
  try {
    await promisify(execFile)("taskset", ["--all-tasks", "--pid", "--cpu-list", cpus.join(","), String(pid)]);
  } catch (error) {
    console.warn(`Tests could not keep to ${cpus.length} CPUs below the CPU quota: ${(error as Error).message}`);
  }
}

/**
 * The CPUs a test run should keep to, or undefined to leave it where it is.
 *
 * A container whose CPU quota is smaller than the CPUs it can run on (the
 * DevBox: 15 of 96) is frozen whole for the rest of each 100 ms period once its
 * processes have used up the quota. A full suite spread over all those CPUs
 * uses it up in a burst, so the Takode server and every session in the
 * container stall with it: restarts took 5-8x longer during landing gates. Kept
 * to fewer CPUs than the quota, tests cannot use it all, and a quarter of it
 * stays free for everything else. Every run picks the same CPUs, so runs at the
 * same time share them instead of adding up.
 */
export async function testCpus(root = "/"): Promise<number[] | undefined> {
  const allowed = await allowedCpus(root);
  const quota = (await cgroupCpuLimit(root)).cpus;
  if (!allowed || quota === undefined || allowed.length <= quota) return undefined;
  const share = quota - Math.ceil(quota / 4);
  // The highest-numbered ones, away from CPU 0, which tends to take more interrupts.
  return share >= 1 ? allowed.slice(-share) : undefined;
}

/**
 * Leave one CPU for the main process, and on a busy machine keep at least half
 * the budget (and four workers). The pool is fixed for the whole run, while the
 * load that shrank it usually ends first: a run sized at four workers next to
 * another run kept four workers after that run finished and took twice as long.
 */
export function workersFor(budget: number, busyCpus: number): number {
  const idle = Math.round(budget - busyCpus);
  const floor = Math.max(4, Math.ceil(budget / 2));
  return Math.max(1, Math.min(budget - 1, Math.max(floor, idle)));
}

/** CPUs busy in the cgroup over a short sample, or undefined when it has no readable usage counter. */
export async function sampleBusyCpus(usageFile: CpuLimit["usageFile"], sampleMs: number): Promise<number | undefined> {
  if (!usageFile) return undefined;
  const before = await readUsageMicros(usageFile);
  const start = performance.now();
  await new Promise((resolve) => setTimeout(resolve, sampleMs));
  const after = await readUsageMicros(usageFile);
  if (before === undefined || after === undefined) return undefined;
  return (after - before) / ((performance.now() - start) * 1000);
}

/** A cgroup's total CPU use so far, in microseconds. */
export async function readUsageMicros(usageFile: NonNullable<CpuLimit["usageFile"]>): Promise<number | undefined> {
  const text = await readText(usageFile.path);
  if (text === undefined) return undefined;
  const value = usageFile.kind === "v2" ? Number(/^usage_usec\s+(\d+)/m.exec(text)?.[1]) : Number(text.trim()) / 1000;
  return Number.isFinite(value) ? value : undefined;
}

async function readText(path: string): Promise<string | undefined> {
  return readFile(path, "utf-8").catch(() => undefined);
}
