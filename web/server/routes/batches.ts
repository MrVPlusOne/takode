import { type Context, Hono } from "hono";
import {
  type Batch,
  type BatchItemSpec,
  type BatchView,
  batchProgress,
  formatBatchProgress,
  type BatchWake,
  parseBatchWake,
} from "../../shared/batches.js";
import { BatchError, type BatchCaller, type BatchManager } from "../batch-manager.js";
import { getBatchManager } from "../batch-registry.js";
import type { RouteContext } from "./context.js";

/** Characters of each item's report the compact view carries; the detail view has all of it. */
const REPORT_HEAD_CHARS = 280;

/**
 * Routes for batches (`takode batch`, and the quest UI's batch rows): anyone
 * may read them; the owner of a batch's quest and that owner's leader change
 * them, and only the leader sets what the owner may start on its own.
 */
export function createBatchRoutes(ctx: RouteContext, getManager: () => BatchManager | null = getBatchManager) {
  const api = new Hono();

  const kept = (batch: Batch) => getManager()?.keptSessions(batch).length ?? 0;
  const view = (batch: Batch, detail: boolean): BatchView => ({
    id: batch.id,
    name: batch.name,
    questId: batch.questId,
    ownerSessionId: batch.ownerSessionId,
    ownerNum: ctx.launcher.getSessionNum(batch.ownerSessionId) ?? null,
    createdAt: batch.createdAt,
    defaults: batch.defaults,
    ...(batch.pool ? { pool: batch.pool } : {}),
    concurrency: batch.concurrency,
    wake: batch.wake,
    ...(batch.deadline ? { deadline: batch.deadline } : {}),
    ...(batch.closedAt ? { closedAt: batch.closedAt } : {}),
    ...(batch.orphanedAt ? { orphanedAt: batch.orphanedAt } : {}),
    ...(kept(batch) ? { kept: kept(batch) } : {}),
    ...(batch.pilotKeys ? { pilotKeys: batch.pilotKeys, ...(batch.pilotReleased ? { pilotReleased: true } : {}) } : {}),
    progress: batchProgress(batch),
    progressText: formatBatchProgress(batchProgress(batch)),
    ...(detail && batch.preamble ? { preamble: batch.preamble } : {}),
    items: batch.items.map(({ brief, report, transcript, pendingMessage: _round, attempts, ...item }) => ({
      ...item,
      ...(attempts?.length
        ? { attempts: detail ? attempts : attempts.map(({ report: _report, ...attempt }) => attempt) }
        : {}),
      ...(report ? { reportHead: report.trim().slice(0, REPORT_HEAD_CHARS) } : {}),
      ...(detail ? { brief, ...(report ? { report } : {}), ...(transcript ? { transcript } : {}) } : {}),
    })),
  });

  const withManager = async (
    c: Context,
    run: (manager: BatchManager, caller: BatchCaller | null, body: Record<string, unknown>) => Promise<unknown>,
    options: { auth: boolean },
  ) => {
    const manager = getManager();
    if (!manager) return c.json({ error: "Batches are not available on this server yet" }, 503);
    let caller: BatchCaller | null = null;
    if (options.auth) {
      const auth = ctx.authenticateTakodeCaller(c);
      if ("response" in auth) return auth.response;
      caller = { sessionId: auth.callerId, isLeader: auth.caller.isOrchestrator === true };
    }
    const body = c.req.method === "GET" ? {} : ((await c.req.json().catch(() => ({}))) as Record<string, unknown>);
    try {
      return c.json((await run(manager, caller, body)) as Record<string, unknown>);
    } catch (error) {
      if (error instanceof BatchError) return c.json({ error: error.message }, error.status);
      throw error;
    }
  };

  api.get("/batches", (c) =>
    withManager(
      c,
      async (manager) => ({
        batches: manager
          .list({
            ...(c.req.query("questId") ? { questId: c.req.query("questId") } : {}),
            includeClosed: c.req.query("all") === "1",
          })
          .map((batch) => view(batch, c.req.query("detail") === "1")),
      }),
      { auth: false },
    ),
  );

  api.get("/batches/:id", (c) =>
    withManager(
      c,
      async (manager) => {
        const batch = manager.get(c.req.param("id")) ?? manager.list().find((b) => b.name === c.req.param("id"));
        if (!batch) throw new BatchError(`No batch ${c.req.param("id")}`, 404);
        return { batch: view(batch, true) };
      },
      { auth: false },
    ),
  );

  api.post("/takode/batches", (c) =>
    withManager(
      c,
      async (manager, caller, body) => {
        const batch = await manager.create(
          {
            questId: requiredString(body.questId, "questId"),
            name: requiredString(body.name, "name"),
            ...(typeof body.owner === "string" ? { owner: ctx.resolveId(body.owner) ?? body.owner } : {}),
            items: itemSpecs(body.items),
            ...(typeof body.preamble === "string" ? { preamble: body.preamble } : {}),
            defaults: {
              backend: typeof body.backend === "string" ? body.backend : defaultBackend(ctx, caller!.sessionId),
              ...(typeof body.model === "string" ? { model: body.model } : {}),
              ...(typeof body.effort === "string" ? { effort: body.effort } : {}),
              worktree: body.worktree === true,
              ...(typeof body.cwd === "string" ? { cwd: body.cwd } : {}),
            },
            ...(typeof body.pool === "string" && body.pool.trim() ? { pool: body.pool.trim() } : {}),
            ...(typeof body.concurrency === "number" ? { concurrency: body.concurrency } : {}),
            ...(body.wake !== undefined ? { wake: wakeMode(body.wake) } : {}),
            ...(typeof body.deadlineMs === "number" && body.deadlineMs > 0 ? { deadlineMs: body.deadlineMs } : {}),
            ...(body.pilot !== undefined ? { pilot: Number(body.pilot) } : {}),
          },
          caller!,
        );
        return { batch: view(batch, false) };
      },
      { auth: true },
    ),
  );

  api.post("/takode/batches/:id/items", (c) =>
    withManager(
      c,
      async (manager, caller, body) => ({
        batch: view(await manager.add(c.req.param("id"), itemSpecs(body.items), caller!), false),
      }),
      { auth: true },
    ),
  );

  api.post("/takode/batches/:id/send", (c) =>
    withManager(
      c,
      async (manager, caller, body) => ({
        items: await manager.sendTo(
          c.req.param("id"),
          itemKeys(body.keys),
          requiredString(body.message, "message"),
          caller!,
        ),
      }),
      { auth: true },
    ),
  );

  api.post("/takode/batches/:id/retry", (c) =>
    withManager(
      c,
      async (manager, caller, body) => ({
        items: await manager.retry(c.req.param("id"), itemKeys(body.keys), caller!),
      }),
      { auth: true },
    ),
  );

  api.post("/takode/batches/:id/wake", (c) =>
    withManager(
      c,
      async (manager, caller, body) => ({
        batch: view(await manager.setWake(c.req.param("id"), wakeMode(body.wake), caller!), false),
      }),
      { auth: true },
    ),
  );

  // `takode batch show` says which reports it showed its caller in full.
  api.post("/takode/batches/:id/read", (c) =>
    withManager(
      c,
      async (manager, caller, body) => {
        const keys = itemKeys(body.keys);
        if (Array.isArray(keys)) await manager.noteRead(c.req.param("id"), keys, caller!);
        return { ok: true };
      },
      { auth: true },
    ),
  );

  api.post("/takode/batches/:id/mark", (c) =>
    withManager(
      c,
      async (manager, caller, body) => {
        if (body.decision !== "merged" && body.decision !== "rejected") {
          throw new BatchError("decision must be merged or rejected");
        }
        const keys = itemKeys(body.keys);
        if (keys === "failed") throw new BatchError("Name the items to mark, or all");
        return {
          items: await manager.mark(c.req.param("id"), keys, body.decision, caller!, {
            discard: body.discard === true,
          }),
        };
      },
      { auth: true },
    ),
  );

  api.post("/takode/batches/:id/cancel", (c) =>
    withManager(
      c,
      async (manager, caller, body) => {
        const keys = itemKeys(body.keys);
        if (keys === "failed") throw new BatchError("Name the items to cancel, or all");
        return { items: await manager.cancel(c.req.param("id"), keys, caller!) };
      },
      { auth: true },
    ),
  );

  api.post("/takode/batches/:id/release", (c) =>
    withManager(
      c,
      async (manager, caller) => ({ batch: view(await manager.release(c.req.param("id"), caller!), false) }),
      { auth: true },
    ),
  );

  api.post("/takode/batches/:id/close", (c) =>
    withManager(
      c,
      async (manager, caller) => ({ batch: view(await manager.close(c.req.param("id"), caller!), false) }),
      { auth: true },
    ),
  );

  api.get("/takode/batch-budgets/:questId", (c) =>
    withManager(c, async (manager) => ({ budget: manager.budgetFor(c.req.param("questId")) ?? null }), {
      auth: true,
    }),
  );

  api.post("/takode/batch-budgets/:questId", (c) =>
    withManager(
      c,
      async (manager, caller, body) => ({
        budget: await manager.setBudget(
          c.req.param("questId"),
          Number(body.maxItems),
          Number(body.maxConcurrency),
          caller!,
        ),
      }),
      { auth: true },
    ),
  );

  return api;
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) throw new BatchError(`${field} is required`);
  return value;
}

function itemSpecs(value: unknown): BatchItemSpec[] {
  if (!Array.isArray(value)) throw new BatchError("items must be a list of { key, brief } objects");
  return value.map((entry) => {
    const item = (entry ?? {}) as Record<string, unknown>;
    return {
      key: typeof item.key === "string" ? item.key : "",
      brief: typeof item.brief === "string" ? item.brief : "",
      ...(typeof item.backend === "string" ? { backend: item.backend } : {}),
      ...(typeof item.model === "string" ? { model: item.model } : {}),
      ...(typeof item.effort === "string" ? { effort: item.effort } : {}),
    };
  });
}

function wakeMode(value: unknown): BatchWake {
  const wake = parseBatchWake(value);
  if (!wake) throw new BatchError('wake must be "each", "done" or a whole number from 1');
  return wake;
}

function itemKeys(value: unknown): string[] | "all" | "failed" {
  if (value === "all" || value === "failed") return value;
  if (Array.isArray(value) && value.every((key) => typeof key === "string") && value.length > 0) return value;
  throw new BatchError('keys must be a list of item keys, "all" or "failed"');
}

/** Items run on the caller's own backend unless the batch names one, as `takode spawn` does. */
function defaultBackend(ctx: RouteContext, callerId: string): string {
  const backend = ctx.launcher.getSession(callerId)?.backendType;
  return backend === "codex" || backend === "antigravity" ? backend : "claude";
}
