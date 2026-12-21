import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { formatMemoryCorrectionNotice } from "../shared/memory-correction.js";
import { noteVersion } from "./memory-note-files.js";
import { daysAgoIso, readMemoryUsage } from "./memory-usage-log.js";

/** A read older than this is unlikely to still steer the reader's work. */
const NOTICE_WINDOW_DAYS = 7;

export interface MemoryCorrection {
  root: string;
  /** Notes the correcting commit changed or removed. */
  notes: string[];
  /** The commit's subject line: what was corrected. */
  subject: string;
  /** Session that made the correction; it is never told about its own change. */
  committer?: string;
  committerNum?: number;
  quest?: string;
  /** Leader of `quest`: it hears the quest's outcome anyway. */
  questLeader?: string;
}

/** What one session is told: the notice, and the notes it covers (a later correction of all of them replaces it). */
export interface MemoryCorrectionNotice {
  text: string;
  notes: string[];
}

/**
 * The notice for each session that read an earlier version of a corrected note within the last
 * week, keyed by session. A session that already read the corrected version gets none, and so
 * does the correcting quest's own team: its leader, and sessions that read the note for that quest.
 */
export async function memoryCorrectionNotices(
  correction: MemoryCorrection,
): Promise<Map<string, MemoryCorrectionNotice>> {
  const corrected = new Set(correction.notes);
  const current = new Map<string, string | undefined>();
  for (const path of corrected) {
    const content = await readFile(join(correction.root, path), "utf-8").catch(() => undefined);
    current.set(path, content === undefined ? undefined : noteVersion(content));
  }
  // Latest read of each corrected note per session.
  const latest = new Map<string, Map<string, string | undefined>>();
  for (const event of await readMemoryUsage(correction.root, daysAgoIso(NOTICE_WINDOW_DAYS))) {
    if (event.kind !== "read" || !event.session || !corrected.has(event.path)) continue;
    if (event.session === correction.committer || event.session === correction.questLeader) continue;
    if (correction.quest && event.quest === correction.quest) continue;
    const reads = latest.get(event.session) ?? new Map<string, string | undefined>();
    reads.set(event.path, event.version);
    latest.set(event.session, reads);
  }
  const notices = new Map<string, MemoryCorrectionNotice>();
  for (const [session, reads] of latest) {
    const stale = [...reads].filter(([path, version]) => version !== current.get(path)).map(([path]) => path);
    if (stale.length) notices.set(session, { text: formatNotice(correction, stale.sort(), current), notes: stale });
  }
  return notices;
}

function formatNotice(
  correction: MemoryCorrection,
  notes: string[],
  current: ReadonlyMap<string, string | undefined>,
): string {
  const by = [correction.committerNum !== undefined ? `#${correction.committerNum}` : "", correction.quest ?? ""]
    .filter(Boolean)
    .join(", ");
  return formatMemoryCorrectionNotice({
    notes,
    removed: notes.filter((path) => current.get(path) === undefined),
    subject: correction.subject,
    ...(by ? { by } : {}),
  });
}
