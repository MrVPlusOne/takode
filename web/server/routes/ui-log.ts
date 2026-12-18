import { Hono } from "hono";
import { parseLogTime } from "../../shared/logging.js";
import { UI_LOG_STEP_RETENTION_DAYS, type SequencedUiLogEvent, type StoredUiLogEvent } from "../../shared/ui-log.js";
import { getSettings } from "../settings-manager.js";
import { uiLogBatchSchema, uiLogEventSchema, uiMomentUploadSchema } from "../ui-log-schema.js";
import { createLogger } from "../server-logger.js";
import { computeUiLogStats, devicesByClient, resolveByClient } from "../ui-log-stats.js";
import { UiLogStore } from "../ui-log-store.js";
import { buildUiMomentPictureHtml } from "../ui-moment-picture.js";
import type { VisualRenderer } from "../visual-renderer.js";

const DEFAULT_LOG_WINDOW_MS = 2 * 60 * 60 * 1000;
const log = createLogger("ui-log");
const DEFAULT_STATS_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * The UI log (see `shared/ui-log.ts`): browsers upload steps and marked moments while the user has
 * it on in Settings > Diagnostics; agents read steps, counts and moments through `takode ui`.
 */
export function createUiLogRoutes(options: {
  renderer: Pick<VisualRenderer, "renderDocument">;
  store?: UiLogStore;
}): Hono {
  const store = options.store ?? new UiLogStore();
  const api = new Hono();
  const enabled = () => getSettings().diagnostics?.uiLog === true;

  api.post("/ui-log/batches", async (c) => {
    if (!enabled()) return c.json({ error: "The UI log is off" }, 409);
    const parsed = uiLogBatchSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success)
      return c.json({ error: "Invalid UI log batch", detail: describeIssue(parsed.error.issues[0]) }, 400);
    // Events outside the allowlist are dropped one by one: a recorder bug in one kind of event
    // must not stop the others from being saved (the page would retry the batch forever).
    const events: SequencedUiLogEvent[] = [];
    let problem: string | undefined;
    for (const raw of parsed.data.events) {
      const event = uiLogEventSchema.safeParse(raw);
      if (event.success) events.push(event.data as SequencedUiLogEvent);
      else problem ??= `${(raw as { k?: unknown })?.k ?? "?"} ${describeIssue(event.error.issues[0])}`;
    }
    const rejected = parsed.data.events.length - events.length;
    if (problem) log.warn(`Dropped ${rejected} UI log events outside the allowlist; first: ${problem}`);
    const stored = events.length ? await store.append({ client: parsed.data.client, events }) : 0;
    return c.json({ stored, rejected, ...(problem ? { problem } : {}) });
  });

  api.get("/ui-log/events", async (c) => {
    const range = readRange(c.req.query("since"), c.req.query("until"), DEFAULT_LOG_WINDOW_MS);
    if ("error" in range) return c.json(range, 400);
    const events = resolveByClient(
      filterDevice(await store.read({ ...range, geometry: c.req.query("geometry") === "1" }), c.req.query("device")),
    );
    const kinds = c.req.query("kinds")?.split(",").filter(Boolean);
    const selected = kinds?.length ? events.filter((event) => kinds.includes(event.k)) : events;
    const limit = Math.max(1, Math.min(5000, Number(c.req.query("limit")) || 200));
    return c.json({ ...range, matching: selected.length, events: selected.slice(-limit) });
  });

  api.get("/ui-log/stats", async (c) => {
    const range = readRange(c.req.query("since"), c.req.query("until"), DEFAULT_STATS_WINDOW_MS);
    if ("error" in range) return c.json(range, 400);
    const events = filterDevice(await store.read(range), c.req.query("device"));
    return c.json(computeUiLogStats(events, { ...range, area: c.req.query("area") || undefined }));
  });

  api.post("/ui-log/moments", async (c) => {
    if (!enabled()) return c.json({ error: "The UI log is off" }, 409);
    const parsed = uiMomentUploadSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success)
      return c.json({ error: "Invalid UI moment", detail: describeIssue(parsed.error.issues[0]) }, 400);
    const { context, ...moment } = parsed.data;
    const saved = await store.saveMoment({ ...moment, ...(context ? { context } : {}), createdAt: Date.now() });
    return c.json({ id: saved.id });
  });

  api.get("/ui-log/moments", async (c) => c.json({ moments: await store.moments() }));

  api.get("/ui-log/moments/:id", async (c) => {
    const moment = await store.moment(c.req.param("id"));
    return moment ? c.json(moment) : c.json({ error: "No such UI moment" }, 404);
  });

  api.get("/ui-log/moments/:id/picture", async (c) => {
    const moment = await store.moment(c.req.param("id"));
    if (!moment) return c.json({ error: "No such UI moment" }, 404);
    try {
      const png = await options.renderer.renderDocument({
        html: buildUiMomentPictureHtml(moment),
        format: "png",
        width: Math.max(320, moment.snapshot.vw),
      });
      return c.body(new Uint8Array(png), 200, { "Content-Type": "image/png" });
    } catch (error) {
      return c.json(
        { error: `Could not draw the moment: ${error instanceof Error ? error.message : String(error)}` },
        503,
      );
    }
  });

  api.delete("/ui-log", async (c) => {
    await store.clear();
    return c.json({ ok: true });
  });

  return api;
}

function readRange(
  sinceRaw: string | undefined,
  untilRaw: string | undefined,
  defaultWindow: number,
): { since: number; until: number } | { error: string } {
  const now = Date.now();
  const since = sinceRaw ? parseLogTime(sinceRaw, now) : now - defaultWindow;
  const until = untilRaw ? parseLogTime(untilRaw, now) : now;
  if (since === undefined || until === undefined) return { error: "Invalid time range" };
  // Nothing older than the step retention exists; don't read a year of missing day files.
  return { since: Math.max(since, now - (UI_LOG_STEP_RETENTION_DAYS + 1) * 86_400_000), until };
}

function filterDevice(events: StoredUiLogEvent[], device: string | undefined): StoredUiLogEvent[] {
  if (!device) return events;
  const devices = devicesByClient(events);
  return events.filter((event) => devices.get(event.c) === device);
}

/** Where in the upload a validation failed, so a recorder bug can be found from the browser's error. */
function describeIssue(issue: { path: PropertyKey[]; message: string } | undefined): string | undefined {
  return issue ? `${issue.path.map(String).join(".")}: ${issue.message}` : undefined;
}
