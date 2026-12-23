import { dlopen, FFIType, ptr } from "bun:ffi";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { allowedCpus, cgroupCpuLimit, expandCpuList } from "./machine-cpus.js";

/** Bytes of a kernel CPU set, enough for 1024 CPUs. */
const CPU_SET_BYTES = 128;

/** The CPUs for what sessions run, as a kernel CPU set, once this machine keeps some free. */
let sessionSet: Uint8Array | null = null;
let libc: ReturnType<typeof openLibc> | null = null;

/**
 * From here on, `onSessionCpus` keeps what it starts to fewer CPUs than the machine has. Only the
 * coordinator's machine asks for it: there, sessions' builds and tests otherwise use up every CPU and
 * the server, which does its work on one thread, waits. `nice` does not help in a container with a CPU
 * quota: once its processes have used the quota up, all of them stop for the rest of the 100 ms.
 *
 * Does nothing where Linux's CPU affinity is missing (macOS).
 */
export async function keepCpusFreeForServer(log: (message: string) => void, root = "/"): Promise<void> {
  if (process.platform !== "linux") return;
  const cpus = await sessionCpus(root);
  if (!cpus) return;
  try {
    libc = openLibc();
    const set = new Uint8Array(CPU_SET_BYTES);
    for (const cpu of cpus) set[cpu >> 3]! |= 1 << (cpu & 7);
    sessionSet = set;
    log(`Sessions' processes share ${cpus.length} CPUs (${cpus.join(",")}); the rest stay free for Takode`);
  } catch (error) {
    log(`Cannot keep CPUs free for the server: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * Runs `start`, which starts a process for a session, so that the process and everything it starts
 * share the CPUs sessions may use. A process begins with the CPUs of the thread that starts it, so
 * this thread takes them on for that moment; set afterwards, a quick command could have started
 * others already.
 */
export function onSessionCpus<T>(start: () => T): T {
  if (!sessionSet || !libc) return start();
  const own = new Uint8Array(CPU_SET_BYTES);
  if (libc.symbols.sched_getaffinity(0, CPU_SET_BYTES, ptr(own)) < 0) return start();
  if (libc.symbols.sched_setaffinity(0, CPU_SET_BYTES, ptr(sessionSet)) < 0) return start();
  try {
    return start();
  } finally {
    libc.symbols.sched_setaffinity(0, CPU_SET_BYTES, ptr(own));
  }
}

/**
 * The CPUs sessions' processes share, or undefined to leave them where they are: all but two of what
 * this machine or container may use (all but one of fewer than eight). The server and node on a machine
 * pick the same ones, so they never add up to more. One thread of each core comes first: two threads of
 * one core share its speed.
 */
export async function sessionCpus(root = "/"): Promise<number[] | undefined> {
  const allowed = await allowedCpus(root);
  if (!allowed) return undefined;
  const quota = (await cgroupCpuLimit(root)).cpus;
  // Kept below the quota already, as a server started inside a session is.
  if (quota !== undefined && allowed.length < quota) return undefined;
  const usable = quota ?? allowed.length;
  const share = usable - (usable < 8 ? 1 : 2);
  if (share < 1) return undefined;

  const seenOfCore = new Map<string, number>();
  const ranked: Array<{ cpu: number; sibling: number }> = [];
  // The highest-numbered first, away from CPU 0, which tends to take more interrupts.
  for (const cpu of allowed.toReversed()) {
    const core = await coreOf(root, cpu);
    const sibling = seenOfCore.get(core) ?? 0;
    seenOfCore.set(core, sibling + 1);
    ranked.push({ cpu, sibling });
  }
  return ranked
    .sort((a, b) => a.sibling - b.sibling)
    .slice(0, share)
    .map(({ cpu }) => cpu)
    .sort((a, b) => a - b);
}

/** A name shared by the CPUs that are threads of one core. */
async function coreOf(root: string, cpu: number): Promise<string> {
  const path = join(root, `sys/devices/system/cpu/cpu${cpu}/topology/thread_siblings_list`);
  const siblings = expandCpuList(await readFile(path, "utf-8").catch(() => undefined));
  return siblings?.join() ?? `cpu ${cpu}`;
}

function openLibc() {
  const affinity = { args: [FFIType.i32, FFIType.u64, FFIType.ptr], returns: FFIType.i32 } as const;
  return dlopen("libc.so.6", { sched_getaffinity: affinity, sched_setaffinity: affinity });
}
