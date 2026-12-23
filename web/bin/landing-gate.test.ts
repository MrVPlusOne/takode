import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseLandingGateConfig } from "../shared/landing-queue.js";
import { probeFails, runGate, type GateRunOptions, type LandingGateConfig } from "./landing-gate.js";

/**
 * A stand-in for Vitest that honors the flags the gate adds: it reads
 * fake-tests.json in its working directory ({ file: { test: "pass" | "fail" |
 * "flaky" | "fails-twice" } }), runs only the positional files when given, writes
 * a Vitest-shaped JSON report to --outputFile and exits 1 on failures. "flaky"
 * fails the first run and "fails-twice" the first two; `{"__crash__": true}`
 * exits without a report, like a runner that could not start; `{"__killed__": {...}}` writes
 * the progress file the gate's reporter would (ended files with their failures, started files)
 * and dies by SIGKILL before reporting, like a run the memory guard stopped. `__unhandled__`
 * lists unhandled errors printed the way Vitest prints them: `{ message, file?,
 * when }`, where `file` names the test file Vitest blames (the error shows only
 * when that file runs), and `when` is "always", "first" (first run only) or
 * "whole" (only in a run of the whole suite, like a leak that needs full-suite load).
 */
const FAKE_VITEST = `
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const args = process.argv.slice(2);
const output = args.find((a) => a.startsWith("--outputFile="))?.slice("--outputFile=".length);
const only = args.filter((a) => !a.startsWith("-"));
const spec = JSON.parse(readFileSync("fake-tests.json", "utf8"));
if (spec.__crash__) { console.error("runner crashed before reporting"); process.exit(1); }
if (spec.__killed__) {
  const progress = process.env.TAKODE_GATE_PROGRESS;
  const { ended = {}, running = [] } = spec.__killed__;
  for (const [file, failed] of Object.entries(ended)) {
    writeFileSync(progress, JSON.stringify({ event: "start", file: join(process.cwd(), file) }) + "\\n", { flag: "a" });
    writeFileSync(progress, JSON.stringify({ event: "end", file: join(process.cwd(), file), state: failed.length ? "failed" : "passed", failed: failed.map((name) => ({ name, error: "AssertionError: expected 1 to be 2" })) }) + "\\n", { flag: "a" });
  }
  for (const file of running) writeFileSync(progress, JSON.stringify({ event: "start", file: join(process.cwd(), file) }) + "\\n", { flag: "a" });
  for (let i = 0; i < 200; i++) process.stdout.write("·\\n");
  process.kill(process.pid, "SIGKILL");
}
const testResults = [];
let failed = 0;
let unhandled = 0;
for (const [index, error] of (spec.__unhandled__ ?? []).entries()) {
  if (error.file && only.length && !only.includes(error.file)) continue;
  if (error.when === "whole" && only.length) continue;
  if (error.when === "first") {
    const marker = join(process.cwd(), ".unhandled-" + index);
    if (existsSync(marker)) continue;
    writeFileSync(marker, "x");
  }
  unhandled++;
  console.error("\u001b[31m⎯⎯⎯⎯⎯ Uncaught Exception ⎯⎯⎯⎯⎯\u001b[39m");
  console.error(error.message);
  console.error(" ❯ dispatchSetState node_modules/react-dom/cjs/react-dom-client.development.js:9126:13");
  if (error.file) console.error('This error originated in "' + error.file + '" test file. It does not mean the error was thrown inside the file itself.');
  console.error("⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯");
}
for (const [file, tests] of Object.entries(spec)) {
  if (file === "__unhandled__") continue;
  if (only.length && !only.includes(file)) continue;
  const assertionResults = Object.entries(tests).map(([name, kind]) => {
    let status = kind === "fail" ? "failed" : "passed";
    if (kind === "flaky" || kind === "fails-twice") {
      const marker = join(process.cwd(), ".runs-" + file + "-" + name);
      const runs = existsSync(marker) ? readFileSync(marker, "utf8").length : 0;
      status = runs < (kind === "flaky" ? 1 : 2) ? "failed" : "passed";
      writeFileSync(marker, "x".repeat(runs + 1));
    }
    if (status === "failed") failed++;
    return { fullName: name, status, ...(status === "failed" ? { failureMessages: ["AssertionError: expected " + name + " to pass\\n    at test.ts:1:1"] } : {}) };
  });
  testResults.push({ name: join(process.cwd(), file), status: assertionResults.some((t) => t.status === "failed") ? "failed" : "passed", assertionResults });
}
writeFileSync(output, JSON.stringify({ success: failed === 0 && unhandled === 0, testResults }));
console.log(failed ? failed + " failed" : "all passed");
process.exit(failed || unhandled ? 1 : 0);
`;

type UnhandledSpec = { message: string; file?: string; when: "always" | "first" | "whole" };

describe("landing gate rerun-and-compare", () => {
  let root: string;
  let candidate: string;
  let baseline: string;
  let config: LandingGateConfig;
  const lines: string[] = [];

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "landing-gate-"));
    // Reach the fixtures through a symlinked directory, as macOS does for every
    // temp path (/var -> /private/var): test runners report resolved paths, so
    // the gate must not assume they start with the path it was given.
    await mkdir(join(root, "real"));
    await symlink(join(root, "real"), join(root, "link"));
    candidate = join(root, "link", "candidate");
    baseline = join(root, "link", "baseline");
    for (const dir of [candidate, baseline]) {
      await mkdir(dir);
      await writeFile(join(dir, "fake-vitest.mjs"), FAKE_VITEST);
      await writeFile(join(dir, "lint.sh"), "cat lint-output.txt; test ! -s lint-output.txt\n");
      await writeFile(join(dir, "lint-output.txt"), "");
    }
    config = parseLandingGateConfig({
      version: 1,
      steps: [
        { name: "lint", run: ["sh", "lint.sh"] },
        { name: "tests", kind: "vitest", run: [process.execPath, "fake-vitest.mjs"] },
      ],
    });
    lines.length = 0;
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const tests = (dir: string, spec: Record<string, Record<string, string> | UnhandledSpec[]>) =>
    writeFile(join(dir, "fake-tests.json"), JSON.stringify(spec));
  const options = (): GateRunOptions => ({
    dir: candidate,
    config,
    log: (line) => lines.push(line),
    baselineDir: async () => baseline,
  });

  it("passes a clean tree and reports flaky tests that pass on rerun", async () => {
    await tests(candidate, { "a.test.ts": { one: "pass", two: "flaky" }, "b.test.ts": { three: "pass" } });
    const result = await runGate(options());
    expect(result.ok).toBe(true);
    expect(result.flaky).toEqual(["a.test.ts > two"]);
    expect(result.preexisting).toEqual([]);
  });

  it("does not blame failures that also happen on the baseline", async () => {
    // Environment-only failures (for example the DevBox's known failing tests) fail on both trees.
    await tests(candidate, { "env.test.ts": { owner: "fail" }, "a.test.ts": { one: "pass" } });
    await tests(baseline, { "env.test.ts": { owner: "fail" }, "a.test.ts": { one: "pass" } });
    const result = await runGate(options());
    expect(result.ok).toBe(true);
    expect(result.preexisting).toEqual(["env.test.ts > owner"]);
  });

  it("matches failures between a checkout reached through a symlink and a baseline reached directly", async () => {
    // `takode land test` gates the worktree but runs the baseline in a temp
    // checkout; on macOS only one of them sits behind the /var symlink.
    await tests(candidate, { "env.test.ts": { owner: "fail" }, "a.test.ts": { one: "pass" } });
    await tests(baseline, { "env.test.ts": { owner: "fail" }, "a.test.ts": { one: "pass" } });
    const result = await runGate({ ...options(), baselineDir: async () => join(root, "real", "baseline") });
    expect(result.ok).toBe(true);
    expect(result.preexisting).toEqual(["env.test.ts > owner"]);
  });

  it("fails on a new failure and returns a probe limited to the failing file", async () => {
    await tests(candidate, { "env.test.ts": { owner: "fail" }, "a.test.ts": { one: "fail", two: "pass" } });
    await tests(baseline, { "env.test.ts": { owner: "fail" }, "a.test.ts": { one: "pass", two: "pass" } });
    const result = await runGate(options());
    expect(result.ok).toBe(false);
    expect(result.failedStep).toBe("tests");
    expect(result.newFailures).toEqual(["a.test.ts > one"]);
    expect(result.preexisting).toEqual(["env.test.ts > owner"]);
    expect(result.probe?.files).toEqual(["a.test.ts"]);
    // The baseline does not show the failure; the candidate still does.
    expect(await probeFails(baseline, result.probe!, options())).toBe(false);
    expect(await probeFails(candidate, result.probe!, options())).toBe(true);
  });

  it("does not blame a test that fails twice here but passes on the base and then here", async () => {
    // Load flakiness can fail a test twice in a row; one more run of just its file decides.
    await tests(candidate, { "a.test.ts": { slow: "fails-twice" } });
    await tests(baseline, { "a.test.ts": { slow: "pass" } });
    const result = await runGate(options());
    expect(result.ok).toBe(true);
    expect(result.flaky).toEqual(["a.test.ts > slow"]);
  });

  // An unhandled error is not tied to a test, so it used to bounce every batch it hit even when it was
  // pre-existing (a MessageFeed test's leaked state update firing after jsdom teardown under full-suite
  // load). It now takes part in the same rerun-and-compare rule as a failing test.
  describe("unhandled errors", () => {
    const leak = "ReferenceError: window is not defined";

    it("treats a leak that only shows under full-suite load as flaky when its file passes alone", async () => {
      await tests(candidate, {
        "feed.test.tsx": { scrolls: "pass" },
        "other.test.ts": { one: "pass" },
        __unhandled__: [{ message: leak, file: "feed.test.tsx", when: "whole" }],
      });
      const result = await runGate(options());
      expect(result.ok).toBe(true);
      expect(result.flaky).toEqual([`feed.test.tsx > (unhandled) ${leak}`]);
      // Only the blamed file reran, not the whole suite.
      const rerun = lines.filter((line) => line.includes("fake-vitest.mjs"))[1];
      expect(rerun).toMatch(/ feed\.test\.tsx$/);
    });

    it("does not blame a change for a leak the baseline has too", async () => {
      const spec = {
        "feed.test.tsx": { scrolls: "pass" },
        __unhandled__: [{ message: leak, file: "feed.test.tsx", when: "always" as const }],
      };
      await tests(candidate, spec);
      await tests(baseline, spec);
      const result = await runGate(options());
      expect(result.ok).toBe(true);
      expect(result.preexisting).toEqual([`feed.test.tsx > (unhandled) ${leak}`]);
    });

    it("fails on a new leak that reproduces in its file and not on the baseline", async () => {
      await tests(candidate, {
        "feed.test.tsx": { scrolls: "pass" },
        __unhandled__: [{ message: "TypeError: Cannot read 42 of undefined", file: "feed.test.tsx", when: "always" }],
      });
      await tests(baseline, { "feed.test.tsx": { scrolls: "pass" } });
      const result = await runGate(options());
      expect(result.ok).toBe(false);
      expect(result.newFailures).toEqual(["feed.test.tsx > (unhandled) TypeError: Cannot read # of undefined"]);
      expect(result.probe?.files).toEqual(["feed.test.tsx"]);
      expect(await probeFails(baseline, result.probe!, options())).toBe(false);
      expect(await probeFails(candidate, result.probe!, options())).toBe(true);
    });

    // The q-2432 bounce: a whole-step rerun for an unattributed error hit an unrelated flaky test,
    // which then counted as new because the baseline passed. Rerun failures now go through the
    // per-test rule, and the error itself is compared with the baseline.
    it("handles an error that names no file by rerunning the whole step and comparing per test", async () => {
      await tests(candidate, {
        "feed.test.tsx": { scrolls: "pass" },
        "handoff.test.ts": { refuses: "fails-twice" },
        __unhandled__: [{ message: leak, when: "first" }],
      });
      await tests(baseline, { "feed.test.tsx": { scrolls: "pass" }, "handoff.test.ts": { refuses: "pass" } });
      const result = await runGate(options());
      // The error is gone on the whole-step rerun; the load-flaky test fails there again, passes on
      // the baseline and then passes in a run of its own file, so it is flaky too, not new.
      expect(result.ok).toBe(true);
      expect(result.flaky).toEqual([`(unhandled) ${leak}`, "handoff.test.ts > refuses"]);
    });

    it("fails on an unattributed error that the baseline does not have", async () => {
      await tests(candidate, {
        "feed.test.tsx": { scrolls: "pass" },
        __unhandled__: [{ message: "Error: socket hang up", when: "always" }],
      });
      await tests(baseline, { "feed.test.tsx": { scrolls: "pass" } });
      const result = await runGate(options());
      expect(result.ok).toBe(false);
      expect(result.newFailures).toEqual(["(unhandled) Error: socket hang up"]);
      expect(result.probe?.files).toBeUndefined();
    });
  });

  it("fails when the test runner produces no report, even if the baseline breaks the same way", async () => {
    await tests(candidate, { __crash__: true } as never);
    await tests(baseline, { __crash__: true } as never);
    const result = await runGate(options());
    expect(result.ok).toBe(false);
    expect(result.newFailures).toEqual(["tests (the run stopped before Vitest wrote its report: exit code 1)"]);
    expect(result.excerpt).toContain("runner crashed before reporting");
  });

  // A bounce once held only the dot reporter's output: the run died before Vitest wrote its
  // report, so nobody knew which test failed and the worker reran the whole suite. The gate's
  // progress reporter names the tests that failed before the run died and the files still running,
  // and the excerpt leaves out the dots.
  it("names failed and still-running tests when the run dies before its report", async () => {
    await tests(candidate, {
      __killed__: { ended: { "a.test.ts": [], "b.test.ts": ["adds numbers"] }, running: ["c.test.ts"] },
    } as never);
    const result = await runGate(options());
    expect(result.ok).toBe(false);
    expect(result.newFailures).toEqual([
      "tests (the run stopped before Vitest wrote its report: killed by SIGKILL)",
      "b.test.ts > adds numbers (AssertionError: expected 1 to be 2)",
      "c.test.ts > (still running when the run stopped)",
    ]);
    expect(result.excerpt).not.toContain("·");
  });

  // Each new failure carries the first line of its error, and the failing run's report is kept.
  it("gives each new failure its first error line and keeps the failing report", async () => {
    await tests(candidate, { "a.test.ts": { one: "fail" } });
    await tests(baseline, { "a.test.ts": { one: "pass" } });
    const result = await runGate(options());
    expect(result.newFailures).toEqual(["a.test.ts > one"]);
    expect(result.errors).toEqual({ "a.test.ts > one": "AssertionError: expected one to pass" });
    expect(result.reportDir).toBeTruthy();
    await rm(result.reportDir!, { recursive: true, force: true });
  });

  it("compares a failing command step's output with the baseline's", async () => {
    await tests(candidate, { "a.test.ts": { one: "pass" } });
    await writeFile(join(candidate, "lint-output.txt"), "src/old.ts:12 error: bad\n");
    await writeFile(join(baseline, "lint-output.txt"), "src/old.ts:10 error: bad\n");
    const same = await runGate(options());
    expect(same.ok).toBe(true);
    expect(same.preexisting).toEqual(["lint (same failure output on the baseline)"]);

    await writeFile(join(candidate, "lint-output.txt"), "src/old.ts:12 error: bad\nsrc/new.ts:3 error: worse\n");
    const fresh = await runGate(options());
    expect(fresh.ok).toBe(false);
    expect(fresh.failedStep).toBe("lint");
    expect(fresh.excerpt).toContain("src/new.ts:3 error: worse");
  });

  it("without a baseline (trying a draft gate), fails on what still fails after the rerun", async () => {
    // A draft is tried on the checkout as it is, often with no change of its own, so there is
    // nothing to compare with: flaky tests still pass on rerun, but other failures count.
    await tests(candidate, { "a.test.ts": { steady: "pass", shaky: "flaky", broken: "fail" } });
    const { baselineDir: _unused, ...draft } = options();
    const result = await runGate(draft);
    expect(result.ok).toBe(false);
    expect(result.flaky).toEqual(["a.test.ts > shaky"]);
    expect(result.newFailures).toEqual(["a.test.ts > broken"]);

    await tests(candidate, { "a.test.ts": { steady: "pass" } });
    await writeFile(join(candidate, "lint-output.txt"), "src/old.ts:12 error: bad\n");
    const lint = await runGate(draft);
    expect(lint.ok).toBe(false);
    expect(lint.failedStep).toBe("lint");
  });

  it("runs only the selected tests in a focused run and keeps the other steps whole", async () => {
    // A focused pre-submit run (`takode land test <paths>`): other steps such as lint still
    // run in full, and failures outside the chosen files are left to the landing queue.
    await tests(candidate, { "a.test.ts": { one: "pass" }, "b.test.ts": { two: "fail" } });
    const focused = await runGate({ ...options(), testSelection: { tests: ["a.test.ts"] } });
    expect(focused.ok).toBe(true);
    expect(lines.some((line) => line.startsWith("$ (.) sh lint.sh"))).toBe(true);
    expect(lines.find((line) => line.includes("fake-vitest.mjs"))).toMatch(/ a\.test\.ts$/);

    // The selection also limits the rerun and the baseline check of a failing chosen file.
    await tests(baseline, { "a.test.ts": { one: "pass" }, "b.test.ts": { two: "pass" } });
    lines.length = 0;
    const failing = await runGate({ ...options(), testSelection: { tests: ["b.test.ts"] } });
    expect(failing.ok).toBe(false);
    expect(failing.newFailures).toEqual(["b.test.ts > two"]);
    expect(lines.filter((line) => line.includes("fake-vitest.mjs")).every((line) => line.endsWith(" b.test.ts"))).toBe(
      true,
    );

    // --no-tests: no paths for the test step skips it, even though b.test.ts would fail.
    lines.length = 0;
    const checksOnly = await runGate({ ...options(), testSelection: { tests: [] } });
    expect(lines.some((line) => line.includes("fake-vitest.mjs"))).toBe(false);
    expect(lines).toContain("Skipping step tests: no tests selected for it.");
    expect(checksOnly.ok).toBe(true);
  });

  it("fails a focused run whose selection matches no test file, even if the baseline matches none either", async () => {
    // A mistyped path or a source file instead of its test must not read as a clean run.
    await tests(candidate, { "a.test.ts": { one: "pass" } });
    await tests(baseline, { "a.test.ts": { one: "pass" } });
    const result = await runGate({ ...options(), testSelection: { tests: ["a.ts"] } });
    expect(result.ok).toBe(false);
    expect(result.newFailures).toEqual(["tests (no test files match a.ts)"]);
  });

  it("always runs the gate's own quick tests in a focused run, whatever the worker chose", async () => {
    // Rules over all source files break on changes whose author never heard of them, so the gate
    // names them (`always`) and even a run with no chosen tests includes them.
    config.steps.find((step) => step.name === "tests")!.always = ["rules.guard.test.ts"];
    await tests(candidate, { "a.test.ts": { one: "pass" }, "rules.guard.test.ts": { rule: "fail" } });
    await tests(baseline, { "a.test.ts": { one: "pass" }, "rules.guard.test.ts": { rule: "pass" } });
    for (const chosen of [["a.test.ts"], []]) {
      const result = await runGate({ ...options(), testSelection: { tests: chosen } });
      expect(result.newFailures).toEqual(["rules.guard.test.ts > rule"]);
    }
    // They do not hide that a chosen path matches no test.
    const mistyped = await runGate({ ...options(), testSelection: { tests: ["a.ts"] } });
    expect(mistyped.newFailures).toEqual(["tests (no test files match a.ts)"]);
  });

  it("runs every command behind the prefix that limits what a check may take, and can drop failing reports", async () => {
    // On a shared landing machine a worker's check runs at a low priority, installs and baseline
    // runs included, and leaves no report nobody would read.
    await tests(candidate, { "a.test.ts": { one: "fail" } });
    await tests(baseline, { "a.test.ts": { one: "pass" } });
    const counter = join(root, "prefixed");
    const prefix = ["sh", "-c", 'echo "$1" >> "$0"; exec "$@"', counter];
    const result = await runGate({ ...options(), prefix, discardReports: true });
    expect(result.newFailures).toEqual(["a.test.ts > one"]);
    expect(result.reportDir).toBeUndefined();
    const commands = lines.filter((line) => line.startsWith("$ (")).length;
    expect((await readFile(counter, "utf-8")).trim().split("\n")).toHaveLength(commands);
  });

  it("rejects a malformed gate config and keeps only known fields", () => {
    expect(() => parseLandingGateConfig({ version: 1, steps: [] })).toThrow("at least one step");
    expect(() => parseLandingGateConfig({ version: 1, steps: [{ name: "x", run: [] }] })).toThrow("run command");
    expect(() => parseLandingGateConfig({ version: 1, steps: [{ name: "x", run: ["true"], always: ["a"] }] })).toThrow(
      "for a vitest step only",
    );
    expect(() => parseLandingGateConfig({ version: 1, steps: [{ name: "x", cwd: "../up", run: ["true"] }] })).toThrow(
      "inside the checkout",
    );
    expect(() =>
      parseLandingGateConfig({
        version: 1,
        steps: [
          { name: "x", run: ["true"] },
          { name: "x", run: ["true"] },
        ],
      }),
    ).toThrow("unique");
    expect(
      parseLandingGateConfig({ version: 1, extra: true, steps: [{ name: "x", run: ["true"], note: "dropped" }] }),
    ).toEqual({ version: 1, steps: [{ name: "x", run: ["true"] }] });
  });
});
