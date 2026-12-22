/**
 * A landing runner's check of its own machine: what every landing run needs
 * (the branch from its remote, a commit identity, push access, the gate's
 * programs) and, for a full check, the branch's whole gate on its current tip
 * in a throwaway checkout. It lands and pushes nothing.
 */
import { access, constants, mkdir, rm } from "node:fs/promises";
import { delimiter, dirname, join } from "node:path";
import type {
  LandingCheckReport,
  LandingCheckStep,
  LandingGateConfig,
  LandingTarget,
} from "../shared/landing-queue.js";
import { git } from "./landing-git.js";
import { runGate } from "./landing-gate.js";

export interface LandingMachineCheckOptions {
  target: LandingTarget;
  baseCheckout: string;
  /** Remote-tracking ref of the target, already fetched. */
  remoteRef: string;
  /** The gate saved for the target. */
  config: LandingGateConfig;
  /** Throwaway checkout of a full check; absent for a quick one. */
  gateDir?: string;
  log: (line: string) => void;
  report: (report: Pick<LandingCheckReport, "phase" | "steps">) => void;
}

/** Run the check; resolves with its steps and, when one failed, what is wrong. */
export async function checkLandingMachine(
  options: LandingMachineCheckOptions,
): Promise<{ steps: LandingCheckStep[]; problem?: string }> {
  const { baseCheckout: base, target, remoteRef, config, log } = options;
  const steps: LandingCheckStep[] = [];
  /** Run one step; `check` returns what it found and throws what is wrong. */
  const step = async (name: string, check: () => Promise<string>): Promise<boolean> => {
    options.report({ phase: name, steps });
    const start = Date.now();
    const result = await check().then(
      (detail) => ({ ok: true, detail }),
      (error: Error) => ({ ok: false, detail: error.message }),
    );
    steps.push({ name, ...result, seconds: (Date.now() - start) / 1000 });
    log(`${result.ok ? "ok" : "FAILED"}  ${name}: ${result.detail}`);
    return result.ok;
  };

  const tip = await git(base, ["rev-parse", remoteRef]);
  await step("commit identity", async () => {
    const identity = await git(base, ["var", "GIT_COMMITTER_IDENT"]).catch(() => {
      throw new Error("Git has no user.name and user.email there; landed commits need them.");
    });
    return identity.replace(/\s+\d+ [+-]\d+$/, "");
  });
  await step("push access", async () => {
    // Pushing the branch's own tip changes nothing even if it were real; the dry run still has to be let in.
    await git(base, ["push", "--dry-run", "--quiet", "origin", `${tip}:refs/heads/${target.branch}`]);
    return `may push to ${target.branch}`;
  });
  await step("programs", async () => {
    const commands = [config.install?.run[0], ...config.steps.map((item) => item.run[0])].flatMap((item) => item ?? []);
    const programs = [...new Set(commands)].filter((program) => !program.includes("/"));
    const missing: string[] = [];
    for (const program of programs) if (!(await onPath(program))) missing.push(program);
    if (missing.length > 0)
      throw new Error(
        `The gate needs ${missing.join(", ")}, which ${missing.length === 1 ? "is" : "are"} not on PATH.`,
      );
    return programs.join(", ") || "none needed on PATH";
  });
  const { gateDir } = options;
  // A gate run on a machine that cannot push anyway only costs time.
  if (gateDir && steps.every((item) => item.ok))
    await step("full gate", () => runFullGate(options, gateDir, tip, (phase) => options.report({ phase, steps })));
  const failed = steps.filter((item) => !item.ok);
  return {
    steps,
    ...(failed.length > 0 ? { problem: failed.map((item) => `${item.name}: ${item.detail}`).join("\n") } : {}),
  };
}

async function runFullGate(
  { baseCheckout: base, target, config, log }: LandingMachineCheckOptions,
  dir: string,
  tip: string,
  phase: (phase: string) => void,
): Promise<string> {
  await mkdir(dirname(dir), { recursive: true });
  await git(base, ["worktree", "add", "--quiet", "--detach", "--force", dir, tip]);
  try {
    const result = await runGate({ dir, config, log, phase });
    const timings = Object.entries(result.timings)
      .map(([name, seconds]) => `${name} ${Math.round(seconds)}s`)
      .join(", ");
    if (!result.ok)
      throw new Error(
        [
          `Step ${result.failedStep} fails there on ${target.branch}'s current code (${timings}):`,
          ...result.newFailures.slice(0, 20).map((id) => `- ${id}`),
          result.excerpt.slice(-1500),
        ].join("\n"),
      );
    const flaky = result.flaky.length > 0 ? `; ${result.flaky.length} flaky, passed on rerun` : "";
    return `passed on ${tip.slice(0, 10)} (${timings}${flaky})`;
  } finally {
    await removeGateCheckout(base, dir);
  }
}

/** Remove a full check's throwaway checkout; also used when the check is stopped. */
export async function removeGateCheckout(base: string, dir: string): Promise<void> {
  await git(base, ["worktree", "remove", "--force", dir]).catch(() => rm(dir, { recursive: true, force: true }));
}

async function onPath(program: string): Promise<boolean> {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    const found = await access(join(dir, program), constants.X_OK).then(
      () => true,
      () => false,
    );
    if (found) return true;
  }
  return false;
}
