import { spawn } from "node:child_process";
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
    // One CPU shared with four equally urgent loops leaves a check about a fifth of it.
    const [command, ...args] = [...limitedPrefix("0"), "sh", "-c", "while :; do :; done"];
    const others = [1, 2, 3, 4].map(() => spawn(command!, args, { stdio: "ignore" }));
    try {
      expect(await relativeSpeed(limitedPrefix("0"), 1)).toBeLessThan(0.5);
    } finally {
      for (const child of others) child.kill("SIGKILL");
    }
  });
});
