import { appendFile, mkdir, readFile, readdir, rm, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import {
  UI_LOG_GEOMETRY_RETENTION_DAYS,
  UI_LOG_MAX_BYTES,
  UI_LOG_MOMENT_RETENTION_DAYS,
  UI_LOG_STEP_RETENTION_DAYS,
  type StoredUiLogEvent,
  type UiGeometry,
  type UiLogBatch,
  type UiMoment,
  type UiMomentSummary,
} from "../shared/ui-log.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const CLEANUP_INTERVAL_MS = 10 * 60 * 1000;
const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;
const MOMENT_FILE = /^(um-[0-9a-f]{8})\.json$/;

/**
 * The UI log on the coordinator: one file per day for the steps (kept a month) and one for their
 * geometry (kept a few days), appended to and never rewritten, plus one file per marked moment.
 * It lives outside Git and is not in `coordinator-state.ts`, so backups and coordinator moves skip it.
 */
export class UiLogStore {
  private pending: Promise<unknown> = Promise.resolve();
  private lastCleanup = 0;
  /** Highest sequence number stored per page, so a retried upload is not stored twice. */
  private readonly stored = new Map<string, number>();

  constructor(
    readonly directory = join(homedir(), ".companion", "ui-log"),
    private readonly maxBytes = UI_LOG_MAX_BYTES,
  ) {}

  /** Appends a page's new events; ones already stored (by sequence number) are skipped. */
  append(batch: UiLogBatch, now = Date.now()): Promise<number> {
    return this.exclusive(async () => {
      const client = batch.client.slice(0, 8);
      const after = this.stored.get(batch.client) ?? 0;
      const fresh = batch.events.filter((event) => event.seq > after);
      if (!fresh.length) return 0;
      const steps = new Map<string, string[]>();
      const geometry = new Map<string, string[]>();
      for (const { g, ...event } of fresh) {
        const day = dayOf(event.t);
        push(steps, day, JSON.stringify({ c: client, ...event }));
        if (g) push(geometry, day, JSON.stringify({ c: client, seq: event.seq, g }));
      }
      for (const [folder, lines] of [
        ["steps", steps],
        ["geometry", geometry],
      ] as const) {
        if (!lines.size) continue;
        await mkdir(join(this.directory, folder), { recursive: true, mode: 0o700 });
        for (const [day, entries] of lines) {
          await appendFile(join(this.directory, folder, `${day}.jsonl`), `${entries.join("\n")}\n`, { mode: 0o600 });
        }
      }
      this.stored.set(batch.client, Math.max(after, ...fresh.map((event) => event.seq)));
      if (now - this.lastCleanup >= CLEANUP_INTERVAL_MS) {
        this.lastCleanup = now;
        await this.cleanup(now);
      }
      return fresh.length;
    });
  }

  /** Steps between `since` and `until`, oldest first, with their geometry when it is still kept. */
  read(range: { since: number; until: number; geometry?: boolean }): Promise<StoredUiLogEvent[]> {
    return this.exclusive(async () => {
      const days = daysBetween(range.since, range.until);
      const seen = new Set<string>();
      const events: StoredUiLogEvent[] = [];
      for (const day of days) {
        for (const event of await readLines<StoredUiLogEvent>(join(this.directory, "steps", `${day}.jsonl`))) {
          const key = `${event.c}:${event.seq}`;
          if (event.t < range.since || event.t > range.until || seen.has(key)) continue;
          seen.add(key);
          events.push(event);
        }
      }
      if (range.geometry && events.length) {
        const boxes = new Map<string, UiGeometry>();
        for (const day of days) {
          const lines = await readLines<{ c: string; seq: number; g: UiGeometry }>(
            join(this.directory, "geometry", `${day}.jsonl`),
          );
          for (const line of lines) boxes.set(`${line.c}:${line.seq}`, line.g);
        }
        for (const event of events) {
          const g = boxes.get(`${event.c}:${event.seq}`);
          if (g) event.g = g;
        }
      }
      return events.sort((a, b) => a.t - b.t || a.seq - b.seq);
    });
  }

  /** Saves a marked moment under a new ID. */
  saveMoment(moment: Omit<UiMoment, "id">): Promise<UiMoment> {
    return this.exclusive(async () => {
      const saved: UiMoment = { id: `um-${randomBytes(4).toString("hex")}`, ...moment };
      await mkdir(join(this.directory, "moments"), { recursive: true, mode: 0o700 });
      await writeFile(join(this.directory, "moments", `${saved.id}.json`), JSON.stringify(saved), { mode: 0o600 });
      return saved;
    });
  }

  moment(id: string): Promise<UiMoment | null> {
    if (!/^um-[0-9a-f]{8}$/.test(id)) return Promise.resolve(null);
    return this.exclusive(async () => {
      try {
        return JSON.parse(await readFile(join(this.directory, "moments", `${id}.json`), "utf8")) as UiMoment;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
    });
  }

  /** Moments, newest first. */
  moments(): Promise<UiMomentSummary[]> {
    return this.exclusive(async () => {
      const summaries: UiMomentSummary[] = [];
      for (const name of await list(join(this.directory, "moments"))) {
        if (!MOMENT_FILE.test(name)) continue;
        const moment = JSON.parse(await readFile(join(this.directory, "moments", name), "utf8")) as UiMoment;
        summaries.push({
          id: moment.id,
          createdAt: moment.createdAt,
          ...(moment.context ? { device: moment.context.device } : {}),
          pointed: moment.pointed.length,
          events: moment.events.length,
          nodes: moment.snapshot.nodes.length,
        });
      }
      return summaries.sort((a, b) => b.createdAt - a.createdAt);
    });
  }

  /** Deletes everything recorded (Settings' Clear button). */
  clear(): Promise<void> {
    return this.exclusive(async () => {
      await rm(this.directory, { recursive: true, force: true });
      this.stored.clear();
    });
  }

  /** Drops what is past its retention, then the oldest files while the total is over the size cap. */
  private async cleanup(now: number): Promise<void> {
    const files: Array<{ path: string; age: number; size: number; rank: number }> = [];
    const retention = { geometry: UI_LOG_GEOMETRY_RETENTION_DAYS, steps: UI_LOG_STEP_RETENTION_DAYS };
    for (const [folder, days] of Object.entries(retention)) {
      for (const name of await list(join(this.directory, folder))) {
        const match = DAY_FILE.exec(name);
        if (!match) continue;
        const path = join(this.directory, folder, name);
        // A day file is past retention once its last moment (the day's end) is.
        const age = now - (Date.parse(`${match[1]}T00:00:00Z`) + DAY_MS);
        if (age > days * DAY_MS) await unlink(path);
        else files.push({ path, age, size: (await stat(path)).size, rank: folder === "geometry" ? 0 : 1 });
      }
    }
    for (const name of await list(join(this.directory, "moments"))) {
      if (!MOMENT_FILE.test(name)) continue;
      const path = join(this.directory, "moments", name);
      const info = await stat(path);
      const age = now - info.mtimeMs;
      if (age > UI_LOG_MOMENT_RETENTION_DAYS * DAY_MS) await unlink(path);
      else files.push({ path, age, size: info.size, rank: 2 });
    }
    let total = files.reduce((sum, file) => sum + file.size, 0);
    // Geometry goes first, then steps, then moments; oldest first within each.
    files.sort((a, b) => a.rank - b.rank || b.age - a.age);
    for (const file of files) {
      if (total <= this.maxBytes) break;
      await unlink(file.path);
      total -= file.size;
    }
  }

  /** Runs retention and the size cap now (also run every ten minutes while recording). */
  runCleanup(now = Date.now()): Promise<void> {
    return this.exclusive(() => this.cleanup(now));
  }

  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.pending.then(operation);
    // The caller handles a failure; it must not block later writes.
    this.pending = result.catch(() => undefined);
    return result;
  }
}

function dayOf(t: number): string {
  return new Date(t).toISOString().slice(0, 10);
}

function daysBetween(since: number, until: number): string[] {
  const days: string[] = [];
  for (let t = Date.parse(`${dayOf(since)}T00:00:00Z`); t <= until; t += DAY_MS) days.push(dayOf(t));
  return days;
}

function push(map: Map<string, string[]>, key: string, value: string): void {
  const entries = map.get(key);
  if (entries) entries.push(value);
  else map.set(key, [value]);
}

async function list(directory: string): Promise<string[]> {
  try {
    return await readdir(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

/** A day file's entries; a line cut short by a crash mid-append is skipped. */
async function readLines<T>(path: string): Promise<T[]> {
  let content: string;
  try {
    content = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const entries: T[] = [];
  for (const line of content.split("\n")) {
    if (!line) continue;
    try {
      entries.push(JSON.parse(line) as T);
    } catch {
      console.warn(`[ui-log] Skipping an unreadable line in ${path}`);
    }
  }
  return entries;
}
