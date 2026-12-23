import { Hono, type Context } from "hono";
import { readFile, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { FULL_SUITE_POOL_PREFIX, type LandingTarget } from "../../shared/landing-queue.js";
import type { LandingTestPlace, LandingTestReport } from "../../shared/landing-test-run.js";
import { LandingQueueError } from "../landing-queue-manager.js";
import {
  COMPANION_AUTH_TOKEN_HEADER as AUTH_TOKEN_HEADER,
  COMPANION_SESSION_ID_HEADER as SESSION_ID_HEADER,
} from "./auth.js";
import type { RouteContext } from "./context.js";
import { landingError, parseTarget, sha } from "./landing-queue.js";

const BUNDLE_ID = /^b-[0-9a-f]{8}$/;

/**
 * Pre-submit checks on the branch's landing machine: `takode land test` asks
 * where they run, starts one with its commits as a bundle and follows it; the
 * runner there fetches its assignment and reports with its own credentials.
 */
export function createLandingTestRoutes(ctx: RouteContext, bundleDir = join(homedir(), ".companion", "bundles")) {
  const api = new Hono();
  const removeBundle = (bundleId: string) =>
    Promise.all(["bundle", "json"].map((kind) => rm(join(bundleDir, `${bundleId}.${kind}`), { force: true })));

  const guard = (c: Context) => {
    const auth = ctx.authenticateTakodeCaller(c);
    if ("response" in auth) return { response: auth.response };
    const queue = ctx.wsBridge.landingQueue;
    if (!queue) return { response: c.json({ error: "Landing queue not available" }, 503) };
    return { auth, queue };
  };

  /** The unfinished check a runner's request is about; one that ended is refused, which makes the runner stop. */
  const runnerGuard = (c: Context) => {
    const queue = ctx.wsBridge.landingQueue;
    const run = queue?.tests.verify(c.req.header(SESSION_ID_HEADER), c.req.header(AUTH_TOKEN_HEADER));
    if (!queue || run?.id !== c.req.param("id"))
      return { response: c.json({ error: "Only a running check's own runner can do this." }, 403) };
    return { queue, run: run! };
  };

  async function placeFor(
    queue: NonNullable<RouteContext["wsBridge"]["landingQueue"]>,
    target: LandingTarget,
    callerHostId: string | undefined,
  ): Promise<LandingTestPlace | null> {
    const machine = (await queue.branches()).find(
      (branch) => branch.target.repo === target.repo && branch.target.branch === target.branch,
    )?.machine;
    if (!machine) return null;
    return {
      machineName: machine.name,
      here: machine.hostId === callerHostId,
      ...(machine.testCpus ? { testCpus: machine.testCpus } : {}),
      ...(machine.hostId ? { fullPool: `${FULL_SUITE_POOL_PREFIX}${target.repo}@${machine.name}` } : {}),
      ...(machine.unavailable ? { unavailable: machine.unavailable } : {}),
    };
  }

  api.get("/landing/tests/place", async (c) => {
    const g = guard(c);
    if ("response" in g) return g.response;
    try {
      const target = parseTarget({ repo: c.req.query("repo"), branch: c.req.query("branch") });
      return c.json({ place: await placeFor(g.queue, target, g.auth.caller.hostId) });
    } catch (error) {
      return landingError(c, error);
    }
  });

  api.post("/landing/tests", async (c) => {
    const g = guard(c);
    if ("response" in g) return g.response;
    try {
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const target = parseTarget(body.target);
      if (typeof body.bundleId !== "string" || !BUNDLE_ID.test(body.bundleId))
        throw new LandingQueueError(400, "bundleId must name an uploaded bundle.");
      const machine = (await g.queue.gates.get(target))?.machine;
      if (!machine) throw new LandingQueueError(409, "No landing machine is chosen for this branch.");
      const { hostId, baseCheckout, testCpus } = machine;
      const run = await g.queue.tests.start({
        target,
        place: { ...(hostId ? { hostId } : {}), baseCheckout },
        ...(testCpus ? { testCpus } : {}),
        callerSessionId: g.auth.callerId,
        base: sha(body.base, "base"),
        tip: sha(body.tip, "tip"),
        bundleId: body.bundleId,
        ...(body.selection === undefined ? {} : { selection: parseSelection(body.selection) }),
      });
      return c.json({ id: run.id }, 201);
    } catch (error) {
      return landingError(c, error);
    }
  });

  api.get("/landing/tests/:id", async (c) => {
    const g = guard(c);
    if ("response" in g) return g.response;
    const progress = g.queue.tests.follow(c.req.param("id"), g.auth.callerId, Number(c.req.query("after")) || 0);
    return progress ? c.json(progress) : c.json({ error: "No such landing test of this session." }, 404);
  });

  api.delete("/landing/tests/:id", async (c) => {
    const g = guard(c);
    if ("response" in g) return g.response;
    return c.json({ stopped: g.queue.tests.stop(c.req.param("id"), g.auth.callerId) });
  });

  api.get("/landing/tests/:id/assignment", async (c) => {
    const g = runnerGuard(c);
    if ("response" in g) return g.response;
    const { base, tip, bundleId, selection, slot, testCpus } = g.run;
    try {
      const bundle = (await readFile(join(bundleDir, `${bundleId}.bundle`))).toString("base64");
      // It travels once and serves nothing else: submitting uploads its own.
      await removeBundle(bundleId);
      return c.json({ base, tip, bundleId, selection, slot, testCpus, bundle });
    } catch {
      return c.json({ error: `Bundle ${bundleId} was not found on this server.` }, 404);
    }
  });

  api.post("/landing/tests/:id/report", async (c) => {
    const g = runnerGuard(c);
    if ("response" in g) return g.response;
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const noResult = body.noResult as { reason?: unknown } | undefined;
    const report: LandingTestReport = {
      lines: Array.isArray(body.lines) ? body.lines.map(String) : [],
      ...(body.result === undefined ? {} : { result: body.result }),
      ...(noResult ? { noResult: { reason: String(noResult.reason ?? "No reason given.") } } : {}),
    };
    g.queue.tests.report(g.run.id, report);
    return c.json({ ok: true });
  });

  return api;
}

function parseSelection(raw: unknown): Record<string, string[]> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new LandingQueueError(400, "selection must map gate steps to test paths.");
  return Object.fromEntries(
    Object.entries(raw).map(([step, paths]) => [step, Array.isArray(paths) ? paths.map(String) : []]),
  );
}
