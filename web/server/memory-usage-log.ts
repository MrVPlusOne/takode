import { access, appendFile, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * How memory is used: every `memory read` of a note, and every helpful or verified mark with
 * its reason, by session and quest. Kept per repo under `.git` (never committed, like the marks
 * themselves), so curation can see which notes are read and useful, Memory phases can see which
 * notes their quest read, and a correction can reach the sessions that read the old version.
 */

export type MemoryUsageKind = "read" | "helpful" | "verify";

export interface MemoryUsageEvent {
  /** ISO time of the event. */
  at: string;
  kind: MemoryUsageKind;
  /** Repo-relative note path. */
  path: string;
  /** Session that read or marked the note. */
  session?: string;
  sessionNum?: number;
  /** Quest the session was working on, and its Journey phase then. */
  quest?: string;
  phase?: string;
  /** Version of the note that was read (`noteVersion`), to tell whether it changed since. */
  version?: string;
  /** Why the note helped, or what was checked to verify it. */
  why?: string;
}

/** Who is reading or marking, as the server knows it (session number, claimed quest and its phase). */
export interface MemoryUsageReader {
  session?: string;
  sessionNum?: number;
  quest?: string;
  phase?: string;
  /** Leader of `quest`; not recorded, used to keep corrections from telling it about its own quest. */
  questLeader?: string;
  /** Whether the session is a leader; not recorded, used for advice that only leaders can act on. */
  isLeader?: boolean;
}

/** The fields of a reader that go into usage events. */
export function usageEventFields(
  reader: MemoryUsageReader | undefined,
): Omit<MemoryUsageReader, "questLeader" | "isLeader"> {
  if (!reader) return {};
  const { questLeader: _leader, isLeader: _isLeader, ...fields } = reader;
  return fields;
}

const USAGE_FILE = "takode-memory-usage.jsonl";
/** Past this size the log is rewritten with only the last `KEEP_DAYS` days. */
const PRUNE_BYTES = 4 * 1024 * 1024;
const KEEP_DAYS = 90;

/** Appends per repo run one after another, so a prune never drops a concurrent append. */
const pendingWrites = new Map<string, Promise<void>>();

/** Append events to the repo's usage log. A repo without `.git` (read-only inspection) records nothing. */
export function recordMemoryUsage(root: string, events: MemoryUsageEvent[]): Promise<void> {
  if (!events.length) return Promise.resolve();
  const previous = pendingWrites.get(root) ?? Promise.resolve();
  const next = previous
    .then(() => appendEvents(root, events))
    .catch((error) => {
      console.warn(`[memory] Could not record memory usage in ${root}:`, error);
    });
  pendingWrites.set(root, next);
  return next;
}

/** Events since `sinceIso` (all when omitted), oldest first. Malformed lines are skipped. */
export async function readMemoryUsage(root: string, sinceIso?: string): Promise<MemoryUsageEvent[]> {
  await pendingWrites.get(root);
  let text: string;
  try {
    text = await readFile(usagePath(root), "utf-8");
  } catch {
    return [];
  }
  return parseEvents(text).filter((event) => !sinceIso || event.at >= sinceIso);
}

/**
 * Per note among `events`: how many sessions read it, and how many helpful marks it got. Readers
 * are counted once each, since an agent often reads a note again to edit it.
 */
export function usageCounts(events: MemoryUsageEvent[]): Map<string, { reads: number; helpful: number }> {
  const readers = new Map<string, Set<string>>();
  const counts = new Map<string, { reads: number; helpful: number }>();
  events.forEach((event, index) => {
    if (event.kind === "verify") return;
    const count = counts.get(event.path) ?? { reads: 0, helpful: 0 };
    counts.set(event.path, count);
    if (event.kind === "helpful") {
      count.helpful++;
      return;
    }
    const seen = readers.get(event.path) ?? new Set<string>();
    readers.set(event.path, seen.add(event.session ?? `unknown-${index}`));
    count.reads = seen.size;
  });
  return counts;
}

/** ISO time `days` days before `now`. */
export function daysAgoIso(days: number, now = Date.now()): string {
  return new Date(now - days * 86_400_000).toISOString();
}

async function appendEvents(root: string, events: MemoryUsageEvent[]): Promise<void> {
  try {
    await access(join(root, ".git"));
  } catch {
    return;
  }
  const path = usagePath(root);
  await appendFile(path, events.map((event) => `${JSON.stringify(event)}\n`).join(""), "utf-8");
  if ((await stat(path)).size <= PRUNE_BYTES) return;
  const cutoff = daysAgoIso(KEEP_DAYS);
  const kept = parseEvents(await readFile(path, "utf-8")).filter((event) => event.at >= cutoff);
  await writeFile(path, kept.map((event) => `${JSON.stringify(event)}\n`).join(""), "utf-8");
}

function parseEvents(text: string): MemoryUsageEvent[] {
  const events: MemoryUsageEvent[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line) as Partial<MemoryUsageEvent>;
      if (typeof event.at === "string" && typeof event.path === "string" && isKind(event.kind)) {
        events.push(event as MemoryUsageEvent);
      }
    } catch {
      continue; // A line cut short by a crash mid-append.
    }
  }
  return events;
}

function isKind(kind: unknown): kind is MemoryUsageKind {
  return kind === "read" || kind === "helpful" || kind === "verify";
}

function usagePath(root: string): string {
  return join(root, ".git", USAGE_FILE);
}
