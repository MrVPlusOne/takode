import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { isCpuList } from "../shared/landing-test-run.js";
import { cpuCount, limitedPrefix, relativeSpeed } from "./landing-remote-test.js";

/** The parts of a check on the landing machine that the end-to-end test in takode-land.e2e.test.ts cannot decide. */
describe("room for a check on the landing machine", () => {
  it("reads CPU lists and refuses anything else", () => {
    expect(cpuCount("96-127")).toBe(32);
    expect(cpuCount("0-3,8")).toBe(5);
    expect(["96-127", "0", "0-3,8"].every(isCpuList)).toBe(true);
    // The list becomes an argument on that machine.
    expect(["", "all", "1-", "0; rm -rf x", "-1"].some(isCpuList)).toBe(false);
  });

  // `taskset` and the idle class are Linux tools.
  it.runIf(process.platform === "linux")("notices when a check would crawl beside other work", async () => {
    // One of this process's own CPUs, since others may be kept free for the Takode server. Beside 20
    // equally urgent loops a check gets about 5% of it: far below half even of what a busy machine leaves.
    const allowed = /^Cpus_allowed_list:\s*(\d+)/m.exec(await readFile("/proc/self/status", "utf-8"));
    const prefix = limitedPrefix(allowed![1]);
    const [command, ...args] = [...prefix, "sh", "-c", "while :; do :; done"];
    const others = Array.from({ length: 20 }, () => spawn(command!, args, { stdio: "ignore" }));
    try {
      expect(await relativeSpeed(prefix, 1)).toBeLessThan(0.5);
    } finally {
      for (const child of others) child.kill("SIGKILL");
    }
  });
});
