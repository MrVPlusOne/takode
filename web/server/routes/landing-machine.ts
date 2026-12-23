import { Hono, type Context } from "hono";
import {
  landingQueueKey,
  type LandingBranchView,
  type LandingCheckReport,
  type LandingCheckStep,
  type LandingMachineChoice,
  type LandingTarget,
} from "../../shared/landing-queue.js";
import { isCpuList } from "../../shared/landing-test-run.js";
import type { CliLauncher } from "../cli-launcher.js";
import type { LandingPlace } from "../landing-place.js";
import { LandingQueueError, type LandingQueueManager } from "../landing-queue-manager.js";
import { onMachine } from "../remote-host/host-operations.js";
import { LOCAL_HOST_ID } from "../remote-host/host-registry.js";
import {
  COMPANION_AUTH_TOKEN_HEADER as AUTH_TOKEN_HEADER,
  COMPANION_SESSION_ID_HEADER as SESSION_ID_HEADER,
} from "./auth.js";
import { checkoutPath, landingError, parseTarget } from "./landing-queue.js";

/**
 * Where a branch's landings run: the choice Settings and `takode land machine`
 * show and change, and checks that a machine can run them. A machine is
 * checked before it is chosen, so landings never start to rely on one that
 * cannot push or has no checkout.
 */
export function createLandingMachineRoutes(deps: {
  queue: LandingQueueManager;
  /** A machine by name or host ID; the coordinator's own is `LOCAL_HOST_ID`. */
  resolveMachine: (nameOrId: string) => Promise<{ id: string; name: string } | null>;
  machineNames: () => Promise<string[]>;
  launcher: Pick<CliLauncher, "listSessions">;
}) {
  const { queue, launcher } = deps;
  const api = new Hono();

  /** The machine and checkout a request names; the checkout is found among the ones sessions use when it is left out. */
  async function resolvePlace(target: LandingTarget, machine: unknown, checkout: unknown): Promise<LandingPlace> {
    if (typeof machine !== "string" || !machine) throw new LandingQueueError(400, "machine must name a machine.");
    const found = await deps.resolveMachine(machine);
    if (!found)
      throw new LandingQueueError(
        404,
        `There is no machine named ${machine}. Known machines: ${(await deps.machineNames()).join(", ")}.`,
      );
    const hostId = found.id === LOCAL_HOST_ID ? undefined : found.id;
    const unavailable = hostId ? queue.machineUnavailable(hostId) : null;
    if (unavailable) throw new LandingQueueError(409, `${found.name} ${unavailable}, so it cannot be checked now.`);
    const where = hostId ? { hostId } : {};
    if (checkout !== undefined) {
      const named = checkoutPath(checkout);
      const baseCheckout = await onMachine(hostId, "findRepoCheckout", target.repo, [named]);
      if (!baseCheckout)
        throw new LandingQueueError(409, `${named} on ${found.name} is not a clone of ${target.repo} (by its origin).`);
      return { ...where, baseCheckout };
    }
    const folders = [
      ...(await queue.knownCheckouts(target, hostId)),
      ...launcher
        .listSessions()
        .flatMap((session) => (session.hostId === hostId ? [session.repoRoot ?? session.cwd] : [])),
    ];
    const baseCheckout = await onMachine(hostId, "findRepoCheckout", target.repo, [...new Set(folders)]);
    if (!baseCheckout)
      throw new LandingQueueError(
        409,
        `Takode knows no checkout of ${target.repo} on ${found.name}. Clone it there (an agent can), then name its folder: takode land machine set ${found.name} --checkout <path>.`,
      );
    return { ...where, baseCheckout };
  }

  async function branch(target: LandingTarget): Promise<LandingBranchView | undefined> {
    return (await queue.branches()).find((candidate) => candidate.key === landingQueueKey(target));
  }

  async function requireBranch(target: LandingTarget): Promise<LandingBranchView> {
    const found = await branch(target);
    if (!found)
      throw new LandingQueueError(
        409,
        `No landing gate is saved for ${landingQueueKey(target)}, so it does not land through the landing queue.`,
      );
    return found;
  }

  api.get("/landing/branches", async (c) => {
    try {
      return c.json({ branches: await queue.branches() });
    } catch (error) {
      return landingError(c, error);
    }
  });

  api.patch("/landing/machine", async (c) => {
    try {
      const body = await jsonBody(c);
      const target = parseTarget(body.target);
      const current = (await requireBranch(target)).machine;
      if (body.machine === null) {
        await queue.chooseMachine(target, null);
        return c.json({ branch: await branch(target) });
      }
      if (body.otherwise !== undefined && body.otherwise !== "fallback" && body.otherwise !== "wait")
        throw new LandingQueueError(400, "otherwise must be fallback or wait.");
      const otherwise: LandingMachineChoice["otherwise"] = body.otherwise ?? current?.otherwise ?? "fallback";
      if (body.testCpus !== undefined && (typeof body.testCpus !== "string" || !isTestCpus(body.testCpus)))
        throw new LandingQueueError(400, "testCpus must be a CPU list such as 96-127, or all.");
      // Only how it is used changes: nothing to check, and it may be away right now.
      if (body.machine === undefined) {
        if (!current) throw new LandingQueueError(400, "machine must name a machine, or be null to choose none.");
        await queue.chooseMachine(target, { ...choiceOf(current), otherwise, ...testCpusFrom(body, current) });
        return c.json({ branch: await branch(target) });
      }
      const place = await resolvePlace(target, body.machine, body.checkout);
      const { id } = await queue.checks.start({ target, place, full: false });
      const check = await queue.checks.finished(id);
      if (check.state !== "passed")
        return c.json({ error: `${check.machineName} cannot run these landings yet: ${check.problem}`, check }, 422);
      // Another machine has other CPUs, so its limit is not carried over.
      const same = current?.hostId === place.hostId ? current : null;
      await queue.chooseMachine(target, { ...place, otherwise, ...testCpusFrom(body, same) });
      return c.json({ branch: await branch(target) });
    } catch (error) {
      return landingError(c, error);
    }
  });

  api.post("/landing/machine/checks", async (c) => {
    try {
      const body = await jsonBody(c);
      const target = parseTarget(body.target);
      await requireBranch(target);
      const place = await resolvePlace(target, body.machine, body.checkout);
      return c.json({ check: await queue.checks.start({ target, place, full: body.full === true }) }, 201);
    } catch (error) {
      return landingError(c, error);
    }
  });

  api.get("/landing/machine/checks/:id", (c) => {
    const check = queue.checks.get(c.req.param("id"));
    return check ? c.json({ check }) : c.json({ error: `No landing machine check ${c.req.param("id")}.` }, 404);
  });

  // The runner of a check reports with its own one-off credentials.
  api.post("/landing/machine/checks/:id/report", async (c) => {
    const check = queue.checks.verify(c.req.header(SESSION_ID_HEADER), c.req.header(AUTH_TOKEN_HEADER));
    if (check?.id !== c.req.param("id"))
      return c.json({ error: "Only a running check's own runner can report on it." }, 403);
    queue.checks.report(check.id, parseCheckReport(await jsonBody(c)));
    return c.json({ ok: true });
  });

  return api;
}

/** The choice without what is only for showing it. */
function choiceOf({ hostId, baseCheckout, otherwise }: LandingMachineChoice): LandingMachineChoice {
  return { ...(hostId ? { hostId } : {}), baseCheckout, otherwise };
}

function isTestCpus(value: string): boolean {
  return value === "all" || isCpuList(value);
}

/** The CPU limit a request sets (`all` removes it), or else the current one. */
function testCpusFrom(body: Record<string, unknown>, current: LandingMachineChoice | null): { testCpus?: string } {
  const testCpus = (body.testCpus as string | undefined) ?? current?.testCpus;
  return testCpus && testCpus !== "all" ? { testCpus } : {};
}

async function jsonBody(c: Context): Promise<Record<string, unknown>> {
  return (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
}

function parseCheckReport(raw: Record<string, unknown>): LandingCheckReport {
  const done = raw.done as Record<string, unknown> | undefined;
  return {
    steps: (Array.isArray(raw.steps) ? raw.steps : []).slice(0, 30).map(
      (step: Record<string, unknown>): LandingCheckStep => ({
        name: String(step?.name ?? "").slice(0, 100),
        ok: step?.ok === true,
        detail: String(step?.detail ?? "").slice(0, 4000),
        seconds: typeof step?.seconds === "number" ? step.seconds : 0,
      }),
    ),
    ...(typeof raw.phase === "string" ? { phase: raw.phase.slice(0, 200) } : {}),
    ...(typeof raw.logPath === "string" ? { logPath: raw.logPath } : {}),
    ...(done
      ? { done: { ok: done.ok === true, ...(done.problem ? { problem: String(done.problem).slice(0, 4000) } : {}) } }
      : {}),
  };
}
