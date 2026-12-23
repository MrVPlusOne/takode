/**
 * What sessions run is kept to fewer CPUs than the machine has, so the server never waits for one. Which
 * CPUs is decided from Linux's /proc and /sys files (each test builds a fake root with those a case needs);
 * that started processes really stay on them is tested with real ones.
 */
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { allowedCpus } from "./machine-cpus.js";
import { keepCpusFreeForServer, onSessionCpus, sessionCpus } from "./session-cpus.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

/** A machine whose cores have two threads each, numbered next to each other, as on the DevBox. */
async function machine(allowed: string, quota: string, threads = 0) {
  const root = await mkdtemp(join(tmpdir(), "session-cpus-"));
  roots.push(root);
  const files: Record<string, string> = {
    "proc/self/cgroup": "0::/\n",
    "proc/self/status": `Cpus_allowed_list:\t${allowed}\n`,
    "sys/fs/cgroup/cpu.max": `${quota} 100000\n`,
  };
  for (let cpu = 0; cpu < threads; cpu++) {
    const first = cpu - (cpu % 2);
    files[`sys/devices/system/cpu/cpu${cpu}/topology/thread_siblings_list`] = `${first}-${first + 1}\n`;
  }
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return root;
}

describe("sessionCpus", () => {
  it("leaves two CPUs of a container's quota free and takes one thread of each core", async () => {
    // The DevBox: 15 of 96. Neighbouring threads would give 13 CPUs the speed of seven cores.
    expect(await sessionCpus(await machine("0-95", "1500000", 96))).toEqual([
      71, 73, 75, 77, 79, 81, 83, 85, 87, 89, 91, 93, 95,
    ]);
  });

  it("takes second threads only once every core is in use", async () => {
    expect(await sessionCpus(await machine("0-15", "max", 16))).toEqual(
      [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 1].sort((a, b) => a - b),
    );
  });

  it("leaves one CPU free on a small machine and does not divide a single one", async () => {
    expect(await sessionCpus(await machine("0-3", "max"))).toEqual([1, 2, 3]);
    expect(await sessionCpus(await machine("0-95", "100000"))).toBeUndefined();
  });

  it("does not narrow a server that already runs on a session's CPUs, as one under test does", async () => {
    expect(await sessionCpus(await machine("83-95", "1500000"))).toBeUndefined();
  });

  it("changes nothing without Linux's files (macOS)", async () => {
    const root = await mkdtemp(join(tmpdir(), "session-cpus-"));
    roots.push(root);
    expect(await sessionCpus(root)).toBeUndefined();
  });
});

describe("onSessionCpus", () => {
  it("starts processes as usual until CPUs are kept free, and passes on what goes wrong", () => {
    expect(onSessionCpus(() => 5)).toBe(5);
    expect(() =>
      onSessionCpus(() => {
        throw new Error("no such program");
      }),
    ).toThrow("no such program");
  });

  it("keeps a started process and what it starts to the session CPUs, and this process where it was", async (test) => {
    const own = await allowedCpus();
    // macOS cannot keep a process to some CPUs, and one CPU cannot be divided.
    if (!own || own.length < 2) return test.skip();
    // As if the CPUs the tests run on were the whole machine.
    const root = await machine(own.join(","), "max");
    const shared = (await sessionCpus(root))!;
    expect(shared.length).toBeLessThan(own.length);
    const logged: string[] = [];
    await keepCpusFreeForServer((message) => logged.push(message), root);
    expect(logged[0]).toContain(`share ${shared.length} CPUs`);

    const show = "grep Cpus_allowed_list /proc/self/status";
    // The grandchild starts at once, before anything could have changed the child from outside.
    const child = onSessionCpus(() => spawn("sh", ["-c", `sh -c '${show}'; ${show}`]));
    let out = "";
    child.stdout.on("data", (data) => (out += String(data)));
    await new Promise((resolve) => child.once("close", resolve));
    const lists = [...out.matchAll(/Cpus_allowed_list:\s*(\S+)/g)].map((match) => match[1]!);
    expect(lists).toHaveLength(2);
    for (const list of lists) {
      expect(await allowedCpus(await machine(list, "max"))).toEqual(shared);
    }
    expect(await allowedCpus()).toEqual(own);
  });
});
