import { workedAheadBlockError, workedAheadBlockForWorker } from "../bridge/worked-ahead.js";
import { findAssignedBoardRowsForWorker } from "./work-evidence-context.js";
import { Hono, type Context } from "hono";
import { access, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import * as questStore from "../quest-store.js";
import { getTakodeQuestOwnerSessionId } from "../../shared/quest-owner.js";
import { LandingQueueError } from "../landing-queue-manager.js";
import {
  parseLandingGateConfig,
  type LandingEntryOutcome,
  type LandingGateConfig,
  type LandingPreSubmitTest,
  type LandingPushPlan,
  type LandingRunReport,
  type LandingTarget,
} from "../../shared/landing-queue.js";
import type { RouteContext } from "./context.js";
import {
  COMPANION_AUTH_TOKEN_HEADER as AUTH_TOKEN_HEADER,
  COMPANION_SESSION_ID_HEADER as SESSION_ID_HEADER,
} from "./auth.js";

const SHA = /^[0-9a-f]{40}$/;
const BUNDLE_ID = /^b-[0-9a-f]{8}$/;

/**
 * Landing queue routes for `takode land`. Workers submit entries; the runner the
 * queue starts claims them as one landing run and reports its plan and outcome.
 * Runners authenticate with their own one-off credentials, never as a session.
 * The queue logic lives in LandingQueueManager. Saved landing gates opt a
 * repository branch into the queue and tell every machine's `takode land` what
 * to run.
 */
export function createLandingQueueRoutes(ctx: RouteContext, bundleDir = join(homedir(), ".companion", "bundles")) {
  const api = new Hono();

  const guard = (c: Context) => {
    const auth = ctx.authenticateTakodeCaller(c);
    if ("response" in auth) return { response: auth.response };
    const queue = ctx.wsBridge.landingQueue;
    if (!queue) return { response: c.json({ error: "Landing queue not available" }, 503) };
    return { auth, queue };
  };

  /** A landing runner's request, authenticated by its launch credentials. */
  const runnerGuard = (c: Context) => {
    const queue = ctx.wsBridge.landingQueue;
    if (!queue) return { response: c.json({ error: "Landing queue not available" }, 503) };
    const runner = queue.verifyRunner(c.req.header(SESSION_ID_HEADER), c.req.header(AUTH_TOKEN_HEADER));
    if (!runner) return { response: c.json({ error: "Only the landing queue's current runner can do this." }, 403) };
    return { runner, queue };
  };

  api.post("/takode/land/submit", async (c) => {
    const g = guard(c);
    if ("response" in g) return g.response;
    try {
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const target = parseTarget(body.target);
      if (typeof body.bundleId !== "string" || !BUNDLE_ID.test(body.bundleId))
        throw new LandingQueueError(400, "bundleId must name an uploaded bundle.");
      await access(join(bundleDir, `${body.bundleId}.bundle`)).catch(() => {
        throw new LandingQueueError(400, `Bundle ${body.bundleId} was not found on this server.`);
      });
      const base = sha(body.base, "base");
      const tip = sha(body.tip, "tip");
      const commits = Array.isArray(body.commits)
        ? body.commits.map((commit: { sha?: unknown; subject?: unknown }) => ({
            sha: sha(commit?.sha, "commit"),
            subject: String(commit?.subject ?? "").slice(0, 300),
          }))
        : [];
      if (commits.length === 0 || commits.at(-1)!.sha !== tip)
        throw new LandingQueueError(400, "commits must list the entry's commits, oldest first, ending at tip.");
      const questId = typeof body.questId === "string" && body.questId ? body.questId.toLowerCase() : undefined;
      if (questId) {
        if (!/^q-\d+$/.test(questId)) throw new LandingQueueError(400, "questId must match q-N.");
        const quest = await questStore.getQuest(questId);
        if (!quest || getTakodeQuestOwnerSessionId(quest) !== g.auth.callerId)
          throw new LandingQueueError(403, `${questId} is not claimed by this session.`);
      }
      // Work done ahead of a question the user has not answered never lands while it is open.
      const [assignment] = questId
        ? findAssignedBoardRowsForWorker({ ...ctx, workerSessionId: g.auth.callerId, questId })
        : [];
      const aheadError = questId
        ? workedAheadBlockError({
            leader: assignment ? ctx.wsBridge.getSession(assignment.leaderSessionId) : undefined,
            worker: ctx.wsBridge.getSession(g.auth.callerId),
            questId,
          })
        : workedAheadBlockForWorker(
            (ctx.launcher.listSessions?.() ?? []).flatMap((info) => ctx.wsBridge.getSession(info.sessionId) ?? []),
            g.auth.callerId,
          );
      if (aheadError) throw new LandingQueueError(409, aheadError);
      const preparationId = typeof body.preparationId === "string" ? body.preparationId : undefined;
      if (preparationId !== undefined && !/^[a-f0-9]{32}$/.test(preparationId))
        throw new LandingQueueError(400, "preparationId must be an exact preparation ID.");
      const result = await g.queue.submit({
        callerSessionId: g.auth.callerId,
        hostId: g.auth.caller.hostId,
        target,
        baseCheckout: checkoutPath(body.baseCheckout),
        questId,
        preparationId,
        bundleId: body.bundleId,
        base,
        tip,
        commits,
        preSubmitTest: parsePreSubmitTest(body.preSubmitTest),
      });
      return c.json(result, 201);
    } catch (error) {
      return landingError(c, error);
    }
  });

  api.get("/takode/land/queue", async (c) => {
    const g = guard(c);
    if ("response" in g) return g.response;
    try {
      const target = parseTarget({ repo: c.req.query("repo"), branch: c.req.query("branch") });
      return c.json(await g.queue.snapshot(target));
    } catch (error) {
      return landingError(c, error);
    }
  });

  api.get("/takode/land/entries/:id", async (c) => {
    const g = guard(c);
    if ("response" in g) return g.response;
    const entry = await g.queue.getEntry(c.req.param("id"));
    if (!entry) return c.json({ error: `No landing entry ${c.req.param("id")}.` }, 404);
    return c.json({ entry });
  });

  api.post("/takode/land/entries/:id/withdraw", async (c) => {
    const g = guard(c);
    if ("response" in g) return g.response;
    try {
      const caller = g.auth.callerId;
      const entry = await g.queue.withdraw(
        c.req.param("id"),
        caller,
        (owner) => g.auth.caller.isOrchestrator === true && ctx.launcher.getSession(owner)?.herdedBy === caller,
      );
      return c.json({ entry });
    } catch (error) {
      return landingError(c, error);
    }
  });

  // The escape hatch: a leader, or an owner of a waiting change, starts a runner on its own machine.
  api.post("/takode/land/runner", async (c) => {
    const g = guard(c);
    if ("response" in g) return g.response;
    try {
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const target = parseTarget(body.target);
      if (g.auth.caller.isOrchestrator !== true) {
        const snapshot = await g.queue.snapshot(target);
        if (!snapshot.entries.some((entry) => entry.sessionId === g.auth.callerId && entry.state === "pending"))
          throw new LandingQueueError(403, "Only a leader or the owner of a waiting change can start a runner.");
      }
      const runner = await g.queue.startRunnerByHand({
        callerSessionId: g.auth.callerId,
        target,
        hostId: g.auth.caller.hostId,
        baseCheckout: checkoutPath(body.baseCheckout),
      });
      return c.json({ runner }, 201);
    } catch (error) {
      return landingError(c, error);
    }
  });

  api.post("/takode/land/runs", async (c) => {
    const g = runnerGuard(c);
    if ("response" in g) return g.response;
    try {
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      return c.json(await g.queue.claim(g.runner, parseTarget(body.target)));
    } catch (error) {
      return landingError(c, error);
    }
  });

  api.get("/takode/land/runs/:id/bundles/:bundleId", async (c) => {
    const g = runnerGuard(c);
    if ("response" in g) return g.response;
    const bundleId = c.req.param("bundleId");
    if (!BUNDLE_ID.test(bundleId) || !(await g.queue.runCarriesBundle(c.req.param("id"), g.runner, bundleId)))
      return c.json({ error: "That bundle is not part of this run." }, 404);
    try {
      return c.json({ data: (await readFile(join(bundleDir, `${bundleId}.bundle`))).toString("base64") });
    } catch {
      return c.json({ error: `Bundle ${bundleId} was not found on this server.` }, 404);
    }
  });

  api.post("/takode/land/runs/:id/:action", async (c) => {
    const g = runnerGuard(c);
    if ("response" in g) return g.response;
    try {
      const runId = c.req.param("id");
      const caller = g.runner;
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      switch (c.req.param("action")) {
        case "heartbeat":
          return c.json({
            run: await g.queue.heartbeat(runId, caller, optionalString(body.phase), optionalString(body.logPath)),
          });
        case "plan":
          return c.json({ run: await g.queue.recordPlan(runId, caller, parsePlan(body.plan)) });
        case "finish":
          return c.json({ run: await g.queue.finish(runId, caller, parseReport(body.report)) });
        case "reconcile":
          if (typeof body.pushed !== "boolean") throw new LandingQueueError(400, "pushed must be true or false.");
          return c.json({ run: await g.queue.reconcile(runId, caller, body.pushed) });
        default:
          throw new LandingQueueError(404, "Unknown landing run action.");
      }
    } catch (error) {
      return landingError(c, error);
    }
  });

  // Saved landing gates. A repository branch with a gate lands through the queue.
  api.get("/takode/land/gates", async (c) => {
    const g = guard(c);
    if ("response" in g) return g.response;
    return c.json({ gates: await g.queue.gates.list() });
  });

  api.get("/takode/land/gate", async (c) => {
    // Runners read the gate they run; sessions read it for `land test` and `gate show`.
    const runner = runnerGuard(c);
    const g = "runner" in runner ? runner : guard(c);
    if ("response" in g) return g.response;
    try {
      const target = parseTarget({ repo: c.req.query("repo"), branch: c.req.query("branch") });
      return c.json({ gate: await g.queue.gates.get(target) });
    } catch (error) {
      return landingError(c, error);
    }
  });

  api.post("/takode/land/gate", async (c) => {
    const g = guard(c);
    if ("response" in g) return g.response;
    try {
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const target = parseTarget(body.target);
      let config: LandingGateConfig;
      try {
        config = parseLandingGateConfig(body.config);
      } catch (error) {
        throw new LandingQueueError(400, (error as Error).message);
      }
      const callerId = g.auth.callerId;
      return c.json(
        await g.queue.gates.set(target, config, {
          sessionId: callerId,
          sessionNum: ctx.launcher.getSessionNum(callerId),
        }),
      );
    } catch (error) {
      return landingError(c, error);
    }
  });

  api.delete("/takode/land/gate", async (c) => {
    const g = guard(c);
    if ("response" in g) return g.response;
    try {
      const target = parseTarget({ repo: c.req.query("repo"), branch: c.req.query("branch") });
      return c.json({ removed: await g.queue.gates.remove(target) });
    } catch (error) {
      return landingError(c, error);
    }
  });

  return api;
}

function landingError(c: Context, error: unknown): Response {
  if (error instanceof LandingQueueError) return c.json({ error: error.message }, error.status);
  const message = error instanceof Error ? error.message : "Landing queue operation failed.";
  console.warn("[landing-queue] Request failed:", message);
  return c.json({ error: message }, 409);
}

function parseTarget(raw: unknown): LandingTarget {
  const target = raw as Partial<LandingTarget> | null;
  const repo = typeof target?.repo === "string" ? target.repo.trim().toLowerCase() : "";
  const branch = typeof target?.branch === "string" ? target.branch.trim() : "";
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(repo)) throw new LandingQueueError(400, "target.repo must be a repository name.");
  if (!branch || branch === "HEAD" || !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(branch))
    throw new LandingQueueError(400, "target.branch must be a branch name.");
  return { repo, branch };
}

function sha(value: unknown, name: string): string {
  if (typeof value !== "string" || !SHA.test(value))
    throw new LandingQueueError(400, `${name} must be a full lowercase SHA.`);
  return value;
}

function checkoutPath(value: unknown): string {
  if (typeof value !== "string" || !isAbsolute(value))
    throw new LandingQueueError(400, "baseCheckout must be the absolute path of the base checkout.");
  return value;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

function parsePreSubmitTest(raw: unknown): LandingPreSubmitTest {
  const test = raw as Record<string, unknown> | null;
  if (test?.kind === "passed" && typeof test.patchId === "string" && typeof test.tree === "string") {
    return {
      kind: "passed",
      patchId: test.patchId,
      tree: sha(test.tree, "preSubmitTest.tree"),
      summary: String(test.summary ?? "").slice(0, 500),
      at: typeof test.at === "number" ? test.at : Date.now(),
    };
  }
  if (test?.kind === "focused" && typeof test.patchId === "string" && typeof test.tree === "string") {
    const tests = Array.isArray(test.tests) ? test.tests.filter((path) => typeof path === "string") : [];
    return {
      kind: "focused",
      patchId: test.patchId,
      tree: sha(test.tree, "preSubmitTest.tree"),
      tests: tests.slice(0, 100).map((path) => path.slice(0, 300)),
      summary: String(test.summary ?? "").slice(0, 500),
      at: typeof test.at === "number" ? test.at : Date.now(),
    };
  }
  if (test?.kind === "skipped" && typeof test.reason === "string" && test.reason.trim())
    return { kind: "skipped", reason: test.reason.trim().slice(0, 500) };
  throw new LandingQueueError(400, "preSubmitTest must record a passing `takode land test` or a skip reason.");
}

function parseMapping(raw: unknown): LandingPushPlan["mapping"][string] {
  if (!Array.isArray(raw) || raw.length === 0) throw new LandingQueueError(400, "Each mapping needs commits.");
  return raw.map((commit: Record<string, unknown>) => ({
    source: sha(commit?.source, "mapping source"),
    target: sha(commit?.target, "mapping target"),
    subject: String(commit?.subject ?? "").slice(0, 300),
    ...(commit?.integrated === true ? { integrated: true } : {}),
  }));
}

function parsePlan(raw: unknown): LandingPushPlan {
  const plan = raw as Record<string, unknown> | null;
  const mapping = plan?.mapping as Record<string, unknown> | undefined;
  if (!mapping || typeof mapping !== "object") throw new LandingQueueError(400, "plan.mapping is required.");
  return {
    base: sha(plan?.base, "plan.base"),
    tip: sha(plan?.tip, "plan.tip"),
    mapping: Object.fromEntries(Object.entries(mapping).map(([id, commits]) => [id, parseMapping(commits)])),
  };
}

function parseReport(raw: unknown): LandingRunReport {
  const report = raw as Record<string, unknown> | null;
  if (!report || !Array.isArray(report.outcomes)) throw new LandingQueueError(400, "report.outcomes is required.");
  const outcomes: LandingEntryOutcome[] = report.outcomes.map((item: Record<string, unknown>) => {
    const entryId = String(item?.entryId ?? "");
    if (item?.outcome === "landed") return { entryId, outcome: "landed", mapping: parseMapping(item.mapping) };
    const reason = String(item?.reason ?? "").slice(0, 1000) || "No reason given.";
    if (item?.outcome === "bounced")
      return { entryId, outcome: "bounced", reason, ...(item.details ? { details: String(item.details) } : {}) };
    if (item?.outcome === "requeue") return { entryId, outcome: "requeue", reason };
    throw new LandingQueueError(400, `Unknown outcome for entry ${entryId}.`);
  });
  const strings = (value: unknown) =>
    Array.isArray(value) ? value.map((item) => String(item).slice(0, 300)).slice(0, 50) : undefined;
  return {
    outcomes,
    ...(report.pushedTip ? { pushedTip: sha(report.pushedTip, "pushedTip") } : {}),
    summary: String(report.summary ?? "").slice(0, 2000),
    ...(strings(report.flaky) ? { flaky: strings(report.flaky) } : {}),
    ...(strings(report.preexisting) ? { preexisting: strings(report.preexisting) } : {}),
    ...(typeof report.logPath === "string" ? { logPath: report.logPath } : {}),
  };
}
