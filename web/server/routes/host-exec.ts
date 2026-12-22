import { Hono, type Context } from "hono";
import { Readable } from "node:stream";
import { HostExecError } from "../remote-host/host-exec.js";
import { COMMAND_OVERRUN_MESSAGE_SOURCE, commandOverrunMessage } from "../../shared/command-overrun.js";
import { LOG_LENGTH_HEADER, LOG_OFFSET_HEADER, LOG_PARTIAL_HEADER } from "../../shared/host-exec.js";
import type { RouteContext } from "./context.js";
import { sessionRefLabel } from "./resource-leases.js";

/**
 * Longest a caller may wait in one request for its command to end. The
 * server's HTTP idle timeout must stay longer (see `HTTP_IDLE_TIMEOUT_SECONDS`).
 */
export const MAX_WAIT_SECONDS = 30;

const BACKGROUND_REMOVED =
  "takode exec --background was removed: takode exec now runs until the command ends. " +
  "Run a long command with your own background mechanism (Claude: Bash run_in_background; Codex: a background terminal).";

/**
 * Routes for `takode exec`: sessions run commands on registered hosts and the
 * coordinator's own machine, then follow, read and stop them. Any session may
 * read any command's record and output; only the session that ran a command,
 * or a leader, may stop it.
 */
export function createHostExecRoutes(ctx: RouteContext) {
  const api = new Hono();

  const guard = (c: Context) => {
    const auth = ctx.authenticateTakodeCaller(c);
    if ("response" in auth) return { response: auth.response };
    const exec = ctx.options?.hostExec;
    if (!exec) return { response: c.json({ error: "takode exec is not available on this server" }, 503) };
    return { auth, exec };
  };

  api.post("/takode/exec", async (c) => {
    const g = guard(c);
    if ("response" in g) return g.response;
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    if (body.pool !== undefined && typeof body.pool !== "string")
      return c.json({ error: "pool must be a string" }, 400);
    const pool = typeof body.pool === "string" && body.pool.trim() ? body.pool : null;
    // With a pool, the machine may be left to the pool: any machine it has slots on.
    if (body.host !== undefined && typeof body.host !== "string")
      return c.json({ error: "host must be a string" }, 400);
    if (!pool && !(typeof body.host === "string" && body.host.trim()))
      return c.json({ error: "host is required" }, 400);
    if (typeof body.command !== "string") return c.json({ error: "command is required" }, 400);
    if (body.cwd !== undefined && typeof body.cwd !== "string") return c.json({ error: "cwd must be a string" }, 400);
    // A takode CLI from before its removal would leave the command without a caller, which stops it.
    if (body.background === true) return c.json({ error: BACKGROUND_REMOVED }, 400);
    const memoryLimitBytes = body.memoryLimitBytes;
    if (
      memoryLimitBytes !== undefined &&
      (typeof memoryLimitBytes !== "number" || !Number.isSafeInteger(memoryLimitBytes) || memoryLimitBytes <= 0)
    ) {
      return c.json({ error: "memoryLimitBytes must be a positive whole number" }, 400);
    }
    if (body.requestId !== undefined && typeof body.requestId !== "string")
      return c.json({ error: "requestId must be a string" }, 400);
    if (body.notifyAfterMs !== undefined && !isPositive(body.notifyAfterMs))
      return c.json({ error: "notifyAfterMs must be a positive number" }, 400);
    try {
      const job = await g.exec.start({
        sessionId: g.auth.callerId,
        sessionNum: ctx.launcher.getSessionNum(g.auth.callerId) ?? null,
        questId: ctx.wsBridge.getSession(g.auth.callerId)?.state.claimedQuestId ?? null,
        host: typeof body.host === "string" ? body.host : "",
        command: body.command,
        pool,
        cwd: typeof body.cwd === "string" ? body.cwd : null,
        ...(memoryLimitBytes !== undefined ? { memoryLimitBytes } : {}),
        ...(body.notifyAfterMs !== undefined ? { notifyAfterMs: body.notifyAfterMs } : {}),
        ...(body.requestId !== undefined ? { requestId: body.requestId } : {}),
        signal: c.req.raw.signal,
      });
      return c.json({ job }, 201);
    } catch (error) {
      if (!(error instanceof HostExecError)) throw error;
      // A caller that repeats its request until the machine is back is told to with 503.
      const retry = error.status === 409 && body.waitForHost === true;
      return c.json({ error: error.message }, retry ? 503 : error.status);
    }
  });

  api.get("/takode/exec/jobs", async (c) => {
    const g = guard(c);
    if ("response" in g) return g.response;
    const limit = Number(c.req.query("limit") ?? 20);
    const jobs = g.exec.list({
      ...(c.req.query("all") === "1" ? {} : { sessionId: g.auth.callerId }),
      limit: Number.isSafeInteger(limit) && limit > 0 ? limit : 20,
    });
    return c.json({ jobs });
  });

  /** A command's record; with `wait`, after it ends or that many seconds pass. */
  api.get("/takode/exec/jobs/:id", async (c) => {
    const g = guard(c);
    if ("response" in g) return g.response;
    const wait = Math.min(Math.max(Number(c.req.query("wait") ?? 0) || 0, 0), MAX_WAIT_SECONDS);
    const job = await g.exec.wait(c.req.param("id"), wait * 1000);
    if (!job) return notFound(c);
    // A command in line for a slot says where it stands, for its caller's periodic wait notes.
    const slotWait = g.exec.slotWait(job.id, sessionRefLabel(ctx, g.auth.callerId));
    return c.json({ job, ...(slotWait ? { slotWait } : {}) });
  });

  api.get("/takode/exec/jobs/:id/output", async (c) => {
    const g = guard(c);
    if ("response" in g) return g.response;
    const tail = c.req.query("tail");
    const tailLines = tail === undefined ? undefined : Number(tail);
    if (tailLines !== undefined && !(Number.isSafeInteger(tailLines) && tailLines > 0)) {
      return c.json({ error: "tail must be a positive number of lines" }, 400);
    }
    try {
      const output = await g.exec.readOutput(c.req.param("id"), tailLines === undefined ? {} : { tailLines });
      return output ? c.json(output) : notFound(c);
    } catch (error) {
      if (error instanceof HostExecError) return c.json({ error: error.message }, error.status);
      throw error;
    }
  });

  /**
   * A command's whole output as plain text, or a 1-based inclusive range of its lines or bytes
   * (`lines=A-B`, `bytes=A-B`). An answer that breaks off is shorter than its length header says;
   * `resume=1` marks the request for the rest, answered with 503 while the machine is offline.
   */
  api.get("/takode/exec/jobs/:id/log", async (c) => {
    const g = guard(c);
    if ("response" in g) return g.response;
    const lines = parseRange(c.req.query("lines"));
    const bytes = parseRange(c.req.query("bytes"));
    if (lines === "invalid" || bytes === "invalid") {
      return c.json({ error: "lines and bytes take a range such as 200-400 (1-based, inclusive)" }, 400);
    }
    try {
      const log = await g.exec.readLog(c.req.param("id"), {
        ...(lines ? { lines } : {}),
        ...(bytes ? { bytes } : {}),
        ...(c.req.query("resume") === "1" ? { resume: true } : {}),
      });
      if (!log) return notFound(c);
      return new Response(Readable.toWeb(log.stream) as unknown as ReadableStream, {
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          [LOG_OFFSET_HEADER]: String(log.offset),
          [LOG_LENGTH_HEADER]: String(log.length),
          ...(log.partial ? { [LOG_PARTIAL_HEADER]: encodeURIComponent(log.partial) } : {}),
        },
      });
    } catch (error) {
      if (error instanceof HostExecError) return c.json({ error: error.message }, error.status);
      throw error;
    }
  });

  api.post("/takode/exec/jobs/:id/kill", async (c) => {
    const g = guard(c);
    if ("response" in g) return g.response;
    const job = g.exec.get(c.req.param("id"));
    if (!job) return notFound(c);
    if (job.sessionId !== g.auth.callerId && !g.auth.caller.isOrchestrator) {
      return c.json({ error: "Only the session that ran it, or a leader, can stop it" }, 403);
    }
    return c.json({ job: g.exec.kill(job.id) });
  });

  /**
   * `takode run --notify-after` started a command on the caller's own machine:
   * until the run ends, it counts as one of the caller's background jobs,
   * expected to take that long (see `HostExec.startLocalRun`).
   */
  api.post("/takode/runs", async (c) => {
    const g = guard(c);
    if ("response" in g) return g.response;
    const { command, notifyAfterMs } = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    if (typeof command !== "string" || !isPositive(notifyAfterMs)) {
      return c.json({ error: "command and notifyAfterMs are required" }, 400);
    }
    return c.json({ id: g.exec.startLocalRun(g.auth.callerId, command, notifyAfterMs) }, 201);
  });

  api.delete("/takode/runs/:id", async (c) => {
    const g = guard(c);
    if ("response" in g) return g.response;
    g.exec.endLocalRun(g.auth.callerId, c.req.param("id"));
    return c.json({ ok: true });
  });

  /**
   * A command the caller started with a soft time limit (`takode run|exec
   * --notify-after`) is still going past it, so the caller is woken to check on
   * it. A `takode exec` command that has ended by now sends nothing.
   */
  api.post("/takode/command-overrun", async (c) => {
    const auth = ctx.authenticateTakodeCaller(c);
    if ("response" in auth) return auth.response;
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const { command, ranMs, notifyAfterMs, jobId } = body;
    if (typeof command !== "string" || !isPositive(ranMs) || !isPositive(notifyAfterMs)) {
      return c.json({ error: "command, ranMs and notifyAfterMs are required" }, 400);
    }
    if (jobId !== undefined && typeof jobId !== "string") return c.json({ error: "jobId must be a string" }, 400);
    let job: { id: string; host: string; queuedFor: string | null } | undefined;
    if (jobId !== undefined) {
      const record = ctx.options?.hostExec?.get(jobId);
      if (!record || record.sessionId !== auth.callerId) return c.json({ error: `No command ${jobId} of yours` }, 404);
      if (record.status !== "running" && record.status !== "queued") return c.json({ sent: false });
      job = { id: record.id, host: record.host, queuedFor: record.status === "queued" ? (record.pool ?? null) : null };
    }
    const text = commandOverrunMessage({ command, ranMs, notifyAfterMs, ...(job ? { job } : {}) });
    ctx.wsBridge.injectUserMessage(auth.callerId, text, COMMAND_OVERRUN_MESSAGE_SOURCE);
    return c.json({ sent: true });
  });

  return api;
}

function isPositive(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function notFound(c: Context) {
  return c.json({ error: `No command ${c.req.param("id")}; list them with takode exec list` }, 404);
}

/** `A-B` (or `A` for one) as 1-based inclusive bounds; undefined when absent. */
function parseRange(value: string | undefined): [number, number] | "invalid" | undefined {
  if (value === undefined) return undefined;
  const match = /^(\d+)(?:-(\d+))?$/.exec(value.trim());
  if (!match) return "invalid";
  const from = Number(match[1]);
  const to = Number(match[2] ?? match[1]);
  return from >= 1 && to >= from ? [from, to] : "invalid";
}
