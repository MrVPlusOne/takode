import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LANDING_TEST_SESSION_PREFIX } from "../shared/landing-test-run.js";
import type { LandingRunnerRequest } from "./landing-queue-manager.js";
import { LandingTestRuns } from "./landing-test-runs.js";

/**
 * The server's side of a pre-submit check on a landing machine: who may follow
 * and report it, and every way it ends without a result, since the worker's
 * command then runs the check itself instead of waiting forever. The real CLI
 * and runner are covered by bin/takode-land.e2e.test.ts.
 */
describe("landing test runs", () => {
  let now: number;
  let away: string | null;
  let launches: LandingRunnerRequest[];
  let runs: LandingTestRuns;

  beforeEach(() => {
    now = 1_000_000;
    away = null;
    launches = [];
    runs = new LandingTestRuns({
      launchRunner: async (request) => void launches.push(request),
      machineUnavailable: () => away,
      machineName: (hostId) => hostId ?? "coordinator",
      now: () => now,
    });
  });
  afterEach(() => {
    // The sweep timer stops itself once no run is left.
    now += 60 * 60_000;
    runs.sweep();
    now += 60 * 60_000;
    runs.sweep();
  });

  const start = (callerSessionId = "worker") =>
    runs.start({
      target: { repo: "app", branch: "main" },
      place: { hostId: "build", baseCheckout: "/src/app" },
      callerSessionId,
      base: "a".repeat(40),
      tip: "b".repeat(40),
      bundleId: "b-00000001",
    });

  it("gives the caller each output line once and the result last, and nobody else anything", async () => {
    const run = await start();
    runs.report(run.id, { lines: ["one", "two"] });
    expect(runs.follow(run.id, "worker", 0)).toEqual({ lines: ["one", "two"], next: 2 });
    // An answer that got lost is asked for again.
    expect(runs.follow(run.id, "worker", 0)).toEqual({ lines: ["one", "two"], next: 2 });
    runs.report(run.id, { lines: ["three"], result: { ok: true } });
    expect(runs.follow(run.id, "worker", 2)).toEqual({ lines: ["three"], next: 3, result: { ok: true } });
    expect(runs.follow(run.id, "other", 0)).toBeNull();
    expect(runs.stop(run.id, "other")).toBe(false);
  });

  it("accepts only the runner's own credentials, and none once the check ended", async () => {
    const run = await start();
    const { sessionId, token } = launches[0]!;
    expect(sessionId).toBe(`${LANDING_TEST_SESSION_PREFIX}${run.id}`);
    expect(runs.verify(sessionId, token)?.id).toBe(run.id);
    expect(runs.verify(sessionId, `${token}x`)).toBeNull();
    expect(runs.verify("worker", token)).toBeNull();
    // A stopped check is refused at its next report, which makes the runner stop.
    expect(runs.stop(run.id, "worker")).toBe(true);
    expect(runs.verify(sessionId, token)).toBeNull();
  });

  it("ends without a result when the machine goes away or the runner falls silent", async () => {
    const lost = await start();
    away = "is offline";
    expect(runs.follow(lost.id, "worker", 0)?.noResult?.reason).toBe("build is offline.");
    away = null;
    const silent = await start();
    now += 50_000;
    runs.report(silent.id, {});
    now += 50_000;
    expect(runs.follow(silent.id, "worker", 0)?.noResult).toBeUndefined();
    now += 20_000;
    expect(runs.follow(silent.id, "worker", 0)?.noResult?.reason).toContain("stopped reporting");
  });

  it("stops a check whose worker is gone, and gives its checkout number to the next one", async () => {
    const [first, second] = [await start(), await start("other")];
    expect([first.slot, second.slot]).toEqual([1, 2]);
    // An update of that machine waits while a check runs there.
    expect([runs.isActiveOn("build"), runs.isActiveOn("other")]).toEqual([true, false]);
    now += 70_000;
    runs.report(first.id, {});
    runs.report(second.id, {});
    runs.follow(second.id, "other", 0);
    runs.sweep();
    expect(runs.follow(first.id, "worker", 0)?.noResult?.reason).toContain("is gone");
    expect((await start()).slot).toBe(1);
  });
});
