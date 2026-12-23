/** `takode land machine`: see, check and choose which machine runs a branch's landings. */
import {
  landingQueueKey,
  type LandingBranchView,
  type LandingCheckStep,
  type LandingMachineCheck,
  type LandingTarget,
} from "../shared/landing-queue.js";
import { apiGet, apiPost, apiPatch } from "./takode-core.js";

export const LAND_MACHINE_HELP = `Usage: takode land machine [show|check|set|clear] [flags]

Choose which machine runs a branch's landings (the landing queue's full gate
and push), separately from where agents work: a faster machine, or the only one
with the GPU or environment the tests need. Without a choice, each landing runs
on the machine of the oldest waiting change.

  takode land machine [show] [--json]
      Where each branch's landings run, and where the last one did.
  takode land machine check <machine> [--checkout <path>] [--quick]
      Check that a machine can run this branch's landings, the way a landing
      would run there, without landing anything: fetching the branch, a commit
      identity, push access, the gate's programs, then the whole gate on the
      branch's current tip (this can take as long as a landing). --quick leaves
      out the gate run.
  takode land machine set <machine> [--checkout <path>] [--fallback | --wait] [--quick]
      Run that check, then choose the machine if it passes. When the machine is
      offline or fails to run a landing:
        --fallback  land on another machine meanwhile (the default)
        --wait      keep changes waiting for it; use this when the tests only
                    work there. Leaders hear about it after 10 minutes.
      For the machine already chosen, --fallback, --wait or --test-cpus alone
      changes just that, without a check.
  takode land machine set <machine> --test-cpus <list|all>
      The CPUs workers' own checks (\`takode land test\`) may use on that machine,
      such as 96-127; all of them by default. The checks run there, whatever
      machine the worker is on, at the lowest priority, so landings and the
      machine's own work go first. Landing runs are not limited.
  takode land machine clear
      Go back to the machine of the oldest waiting change.

<machine> is a name from \`takode host list\`, or the Takode server's own machine.
It needs a connected Takode node, a clone of the repository whose origin it may
push to, and the tools the gate runs. Takode finds the clone when sessions there
have used it; otherwise name it with --checkout.

Common flags: --branch <name> overrides the session's port target branch.`;

const POLL_MS = 2_000;

export interface LandMachineInput {
  command: string;
  machine?: string;
  checkout?: string;
  /** `taskset` list of the CPUs pre-submit checks may use, or `all`. */
  testCpus?: string;
  switches: Set<string>;
  /** The repository branch of the current checkout; read only by the commands that act on one branch. */
  target: () => Promise<LandingTarget>;
}

export async function landMachine(base: string, input: LandMachineInput): Promise<void> {
  const { command, machine, checkout, testCpus, switches } = input;
  if (switches.has("--help") || command === "help") return void console.log(LAND_MACHINE_HELP);
  if (command === "show") return showMachines(base, switches.has("--json"));
  if (command === "clear") {
    const target = await input.target();
    await call(() => apiPatch(base, "/landing/machine", { target, machine: null }));
    console.log(`Landings on ${landingQueueKey(target)} run on the machine of the oldest waiting change again.`);
    return;
  }
  if ((command !== "check" && command !== "set") || !machine) {
    console.log(LAND_MACHINE_HELP);
    process.exitCode = 1;
    return;
  }
  if (switches.has("--wait") && switches.has("--fallback")) throw new Error("Choose either --wait or --fallback.");
  const otherwise = switches.has("--wait") ? "wait" : switches.has("--fallback") ? "fallback" : undefined;
  const target = await input.target();
  const place = { target, machine, ...(checkout ? { checkout } : {}) };
  const options = { ...(otherwise ? { otherwise } : {}), ...(testCpus ? { testCpus } : {}) };
  if (command === "set" && (otherwise || testCpus) && !checkout) {
    const current = (await branches(base)).find((branch) => branch.key === landingQueueKey(target))?.machine;
    if (current?.name === machine) {
      const { branch } = await call<{ branch: LandingBranchView }>(() =>
        apiPatch(base, "/landing/machine", { target, ...options }),
      );
      return void console.log(describeBranch(branch));
    }
  }
  const full = !switches.has("--quick");
  if (full || command === "check") {
    const passed = await runCheck(base, { ...place, full });
    if (!passed) return;
  }
  if (command === "check") return;
  const { branch } = await call<{ branch: LandingBranchView }>(() =>
    apiPatch(base, "/landing/machine", { ...place, ...options }),
  );
  console.log(describeBranch(branch));
}

async function showMachines(base: string, json: boolean): Promise<void> {
  const all = await branches(base);
  if (json) return void console.log(JSON.stringify(all, null, 2));
  if (all.length === 0)
    return void console.log("No branch lands through the landing queue (`takode land gate --help`).");
  for (const branch of all) console.log(describeBranch(branch));
}

async function branches(base: string): Promise<LandingBranchView[]> {
  return (await call<{ branches: LandingBranchView[] }>(() => apiGet(base, "/landing/branches"))).branches;
}

/** Start a check, print its steps as they finish and return whether it passed. */
async function runCheck(
  base: string,
  request: { target: LandingTarget; machine: string; checkout?: string; full: boolean },
): Promise<boolean> {
  let { check } = await call<{ check: LandingMachineCheck }>(() => apiPost(base, "/landing/machine/checks", request));
  console.log(`Checking ${check.machineName} (${check.baseCheckout}) for ${check.key}.`);
  let shown = 0;
  let phase = "";
  for (;;) {
    for (const step of check.steps.slice(shown)) console.log(describeStep(step));
    shown = check.steps.length;
    if (check.state !== "running") break;
    if (check.phase !== phase && check.phase.startsWith("gate")) console.log(`  ... ${check.phase}`);
    phase = check.phase;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    ({ check } = await call<{ check: LandingMachineCheck }>(() => apiGet(base, `/landing/machine/checks/${check.id}`)));
  }
  if (check.state === "passed") {
    console.log(`PASSED: ${check.machineName} can run ${check.key}'s landings.`);
    return true;
  }
  const inSteps = check.steps.some((step) => !step.ok);
  console.log(`FAILED${inSteps ? "" : `: ${check.problem}`}${check.logPath ? ` (log there: ${check.logPath})` : ""}`);
  process.exitCode = 1;
  return false;
}

function describeStep(step: LandingCheckStep): string {
  return `  ${step.ok ? "ok" : "FAILED"}  ${step.name}: ${step.detail}`;
}

export function describeBranch({ key, machine, lastRun }: LandingBranchView): string {
  const where = machine
    ? `run on ${machine.name}${machine.unavailable ? ` (it ${machine.unavailable})` : ""}, checkout ${machine.baseCheckout}; when it can't, ${machine.otherwise === "wait" ? "changes wait for it" : "another machine lands them"}.\n  workers' own checks run there too${machine.testCpus ? `, on CPUs ${machine.testCpus}` : ""}`
    : "run on the machine of the oldest waiting change";
  const last = lastRun
    ? `\n  last run: ${new Date(lastRun.startedAt).toISOString().slice(0, 16).replace("T", " ")} UTC on ${lastRun.machineName}${lastRun.finishedAt ? `, ${Math.max(1, Math.round((lastRun.finishedAt - lastRun.startedAt) / 60_000))}m` : ", running"}${lastRun.insteadReason ? ` (${lastRun.insteadReason})` : ""}`
    : "";
  return `${key}: landings ${where}.${last}`;
}

/** Explain a server that predates landing machines instead of a bare 404. */
async function call<T>(request: () => Promise<unknown>): Promise<T> {
  try {
    return (await request()) as T;
  } catch (error) {
    if (/^(Not Found|HTTP 404|404)/.test((error as Error).message))
      throw new Error(
        "This Takode server cannot choose a landing machine yet (it needs a restart onto a build with `takode land machine`), or it restarted during the check.",
      );
    throw error;
  }
}
