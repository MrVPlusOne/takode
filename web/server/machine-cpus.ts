import { readFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";

// What Linux lets this process use of the machine's CPUs. A container often sees all of them and is
// stopped by a quota instead, which runtimes and `nproc` do not tell.

/** The CPUs this process may run on, in order; undefined where Linux's /proc is missing. */
export async function allowedCpus(root = "/"): Promise<number[] | undefined> {
  return expandCpuList(statusField(await readText(join(root, "proc/self/status")), "Cpus_allowed_list"));
}

export interface CpuLimit {
  /** CPUs available under affinity and cgroup quota, or undefined when nothing limits them. */
  cpus?: number;
  /** A cgroup CPU usage counter for measuring busy CPUs: v2 `cpu.stat`, or v1 `cpuacct.usage`. */
  usageFile?: { path: string; kind: "v2" | "v1" };
}

export async function cpuLimit(root = "/"): Promise<CpuLimit> {
  const affinity = (await allowedCpus(root))?.length;
  const cgroup = await cgroupCpuLimit(root);
  const counts = [affinity, cgroup.cpus].filter((n): n is number => n !== undefined);
  return { cpus: counts.length ? Math.min(...counts) : undefined, usageFile: cgroup.usageFile };
}

/**
 * The tightest CPU quota on this process's cgroups and their ancestors (a parent's
 * quota also caps its children), with the usage counter of the cgroup that sets it.
 */
export async function cgroupCpuLimit(root: string): Promise<CpuLimit> {
  const memberships = (await readText(join(root, "proc/self/cgroup"))) ?? "";
  const levels: CpuLimit[] = [];
  for (const line of memberships.split("\n")) {
    const [id, controllers, path] = splitMembership(line);
    if (path === undefined) continue;
    if (id === "0" && controllers === "") {
      levels.push(...(await walk(join(root, "sys/fs/cgroup"), path, readV2)));
    } else if (controllers.split(",").includes("cpu")) {
      // v1 mounts each hierarchy under its controller list, e.g. cpu,cpuacct; some systems only link plain cpu.
      for (const mount of new Set([controllers, "cpu"])) {
        const found = await walk(join(root, "sys/fs/cgroup", mount), path, readV1);
        levels.push(...found);
        if (found.some((level) => level.cpus !== undefined || level.usageFile)) break;
      }
    }
  }
  const limited = levels.filter((level) => level.cpus !== undefined).sort((a, b) => a.cpus! - b.cpus!)[0];
  // Without any quota, measure the innermost cgroup that has a usage counter.
  return limited ?? { usageFile: levels.find((level) => level.usageFile)?.usageFile };
}

type ReadLevel = (dir: string) => Promise<CpuLimit>;

/** Each level from the cgroup's directory up to the hierarchy root; namespaced mounts may lack the inner levels. */
async function walk(mount: string, path: string, read: ReadLevel): Promise<CpuLimit[]> {
  const top = resolve(mount);
  const inside = (dir: string) => dir.startsWith(top + sep);
  const levels: CpuLimit[] = [];
  // A path outside this cgroup namespace (it starts with /..) leaves only the mount root to read.
  const start = resolve(top, `.${path}`);
  for (let dir = inside(start) ? start : top; ; dir = dirname(dir)) {
    levels.push(await read(dir));
    if (!inside(dir)) return levels;
  }
}

async function readV2(dir: string): Promise<CpuLimit> {
  const max = await readText(join(dir, "cpu.max"));
  const stat = await readText(join(dir, "cpu.stat"));
  const usageFile = stat === undefined ? undefined : ({ path: join(dir, "cpu.stat"), kind: "v2" } as const);
  const [quota, period] = (max ?? "").trim().split(/\s+/);
  return { cpus: quotaCpus(Number(quota), Number(period)), usageFile };
}

async function readV1(dir: string): Promise<CpuLimit> {
  const quota = Number((await readText(join(dir, "cpu.cfs_quota_us")))?.trim());
  const period = Number((await readText(join(dir, "cpu.cfs_period_us")))?.trim());
  const usage = await readText(join(dir, "cpuacct.usage"));
  const usageFile = usage === undefined ? undefined : ({ path: join(dir, "cpuacct.usage"), kind: "v1" } as const);
  return { cpus: quotaCpus(quota, period), usageFile };
}

/** Whole CPUs a CFS quota allows; "max" or -1 (and anything unreadable) mean no quota. */
function quotaCpus(quota: number, period: number): number | undefined {
  if (!(quota > 0) || !(period > 0)) return undefined;
  return Math.max(1, Math.floor(quota / period));
}

function splitMembership(line: string): [string, string, string | undefined] {
  const first = line.indexOf(":");
  const second = line.indexOf(":", first + 1);
  if (first < 0 || second < 0) return ["", "", undefined];
  return [line.slice(0, first), line.slice(first + 1, second), line.slice(second + 1)];
}

/** Count of a Linux CPU list such as "0-3,8,10-11"; undefined when absent or malformed. */
export function parseCpuList(list: string | undefined): number | undefined {
  return expandCpuList(list)?.length;
}

/** The CPUs of a Linux CPU list such as "0-3,8,10-11", in order; undefined when absent or malformed. */
export function expandCpuList(list: string | undefined): number[] | undefined {
  if (!list?.trim()) return undefined;
  const cpus: number[] = [];
  for (const part of list.trim().split(",")) {
    const match = /^(\d+)(?:-(\d+))?$/.exec(part.trim());
    if (!match) return undefined;
    const low = Number(match[1]);
    const high = match[2] === undefined ? low : Number(match[2]);
    if (high < low) return undefined;
    for (let cpu = low; cpu <= high; cpu++) cpus.push(cpu);
  }
  return cpus;
}

function statusField(status: string | undefined, field: string): string | undefined {
  return status
    ?.split("\n")
    .find((line) => line.startsWith(`${field}:`))
    ?.slice(field.length + 1);
}

async function readText(path: string): Promise<string | undefined> {
  return readFile(path, "utf-8").catch(() => undefined);
}
