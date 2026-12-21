/**
 * Recovery of archived session histories that were saved as empty.
 *
 * After a server restart, archived sessions were loaded without their history, and a later save of such a session
 * (a shared git status refresh, for one) replaced the saved history with that empty placeholder. Large histories lost
 * their history file; small ones kept their frozen log, which the saved session no longer pointed at. Many such
 * saves also dropped the archived flag and the search excerpts that archived-session search reads.
 *
 * For each archived session with an empty saved history, this takes the best surviving copy: an earlier copy of the
 * sessions folder (exact), else the frozen log left on disk (exact up to its last finished turn, continued from the
 * CLI transcript when one exists), else the CLI transcript alone (see session-history-from-transcripts.ts). It also
 * restores the archived flag, its time and the search excerpts of archived sessions whose history is intact.
 *
 * Writing must never meet a running server's own writes, so recovery is applied only at server start, before any
 * session is loaded or served, and only when a request file asks for it (runRequestedHistoryRecovery). A dry run,
 * which only reads, can run any time (`bun scripts/recover-archived-session-histories.ts`).
 */
import { constants } from "node:fs";
import { appendFile, copyFile, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { buildSessionActivityRecord } from "./activity-stream.js";
import { LauncherStateFile } from "./launcher-state-file.js";
import { SessionStore, type PersistedSession } from "./session-store.js";
import {
  HISTORY_RECOVERY_SOURCE,
  rebuildClaudeHistory,
  rebuildCodexHistory,
  rebuiltHistoryAfter,
  type RebuiltHistory,
} from "./session-history-from-transcripts.js";
import type { BrowserIncomingMessage } from "./session-types.js";

export interface HistoryRecoveryOptions {
  /** The store of the sessions folder to recover. */
  store: SessionStore;
  /** Earlier copies of that folder (backups, snapshots). Their histories are Takode's own, so they are tried first. */
  snapshotDirectories: string[];
  /** Folders searched, recursively, for CLI transcripts named with the session's CLI session id at the end. */
  transcriptDirectories: string[];
  /** With `apply`: a new folder that every file a recovery replaces is copied to first. */
  backupDirectory?: string;
  /** Write the recovered histories; without it, only report. Only at server start (runRequestedHistoryRecovery). */
  apply: boolean;
  /** Date given in the notice of rebuilt histories. */
  now?: Date;
  /** Called with each session's result as soon as it is done, so a run cut short still shows what it did. */
  onResult?: (result: SessionHistoryRecovery) => Promise<void>;
}

export type HistoryRecoveryAction =
  | "restore-from-snapshot"
  | "repoint-frozen-log"
  | "frozen-log-and-transcript"
  | "rebuild-from-transcript"
  | "repair-archive-fields"
  | "needs-review"
  | "failed"
  | "nothing-to-recover";

export interface SessionHistoryRecovery {
  sessionId: string;
  sessionNum?: number;
  action: HistoryRecoveryAction;
  /** Messages of the recovered history (for a repair, of the intact one). */
  messages: number;
  /** Where the history came from. */
  source?: string;
  /** Why a session needs review instead of recovery, or what a recovery should be checked for. */
  warnings?: string[];
  /** After applying: the session read back with exactly `messages` messages. */
  verified?: boolean;
  /** Why recovering the session failed; the run goes on with the next session. */
  error?: string;
}

interface LauncherEntry {
  sessionId: string;
  sessionNum?: number;
  archived?: boolean;
  archivedAt?: number;
  cliSessionId?: string;
  backendType?: string;
}

/** Recovers every archived session of the store's folder that has an empty saved history; see the file comment. */
export async function recoverArchivedSessionHistories(
  options: HistoryRecoveryOptions,
): Promise<SessionHistoryRecovery[]> {
  if (options.apply && !options.backupDirectory) throw new Error("Applying a recovery needs a backup folder");
  const directory = options.store.directory;
  const launcher = (await new LauncherStateFile(directory).loadList<LauncherEntry[]>()) ?? [];
  const context: RecoveryContext = {
    options,
    transcripts: await indexTranscripts(options.transcriptDirectories),
    sharedCliSessionIds: sharedValues(launcher.map((entry) => entry.cliSessionId)),
  };
  const results: SessionHistoryRecovery[] = [];
  for (const entry of launcher.filter((session) => session.archived === true)) {
    let result: SessionHistoryRecovery | null;
    try {
      const hot = await readHot(directory, entry.sessionId);
      result = hot && (await recoverSession(entry, hot, context));
      if (result && options.apply && writes(result.action)) {
        const saved = await options.store.loadForReading(entry.sessionId);
        result.verified = saved?.messageHistory.length === result.messages;
      }
    } catch (error) {
      const sessionNum = entry.sessionNum !== undefined ? { sessionNum: entry.sessionNum } : {};
      result = { sessionId: entry.sessionId, ...sessionNum, action: "failed", messages: 0, error: String(error) };
    }
    if (!result) continue;
    results.push(result);
    await options.onResult?.(result);
  }
  return results;
}

/** Where a server start looks for a recovery request, and keeps each run's backups, report and request. */
export const HISTORY_RECOVERY_DIRECTORY = "history-recovery";

/**
 * Applies a recovery to `sessionsDirectory` when `<directory>/request.json` asks for one
 * (`{ snapshotDirectories, transcriptDirectories }`). Called once at server start, before any session is loaded, so no
 * other writer touches the folder. It writes through a store of its own, dropped afterwards, so nothing of a failed
 * save (such as a record that blocks every later shutdown) reaches the server's store. Each run gets its own folder,
 * `<directory>/run-<time>/`, with the backups, `results.jsonl` (each session's result as it completes),
 * `report.json` and the request itself, which is moved there so the next start does not run it again. A failed
 * session is reported and the run goes on; a failed run, or an unreadable request, is logged and does not stop the
 * server.
 */
export async function runRequestedHistoryRecovery(
  sessionsDirectory: string,
  directory: string,
  log: (message: string) => void,
): Promise<void> {
  const requestPath = join(directory, "request.json");
  let request: Pick<HistoryRecoveryOptions, "snapshotDirectories" | "transcriptDirectories">;
  try {
    request = JSON.parse(await readFile(requestPath, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      log(`[history-recovery] Unreadable ${requestPath}: ${error}`);
    return;
  }
  const run = join(directory, `run-${new Date().toISOString().replace(/[:.]/g, "-")}`);
  try {
    await mkdir(run);
    await rename(requestPath, join(run, "request.json"));
    log(`[history-recovery] Recovering archived session histories; backups and report in ${run}`);
    const results = await recoverArchivedSessionHistories({
      store: new SessionStore(sessionsDirectory),
      snapshotDirectories: request.snapshotDirectories ?? [],
      transcriptDirectories: request.transcriptDirectories ?? [],
      backupDirectory: join(run, "backup"),
      apply: true,
      onResult: (result) => appendFile(join(run, "results.jsonl"), `${JSON.stringify(result)}\n`),
    });
    const report = summarize(results);
    await writeFile(join(run, "report.json"), JSON.stringify(report, null, 1));
    log(
      `[history-recovery] Done: ${JSON.stringify(report.counts)}; unverified=${report.unverified.length}, ` +
        `failed=${report.failed.length}`,
    );
  } catch (error) {
    log(`[history-recovery] Failed: ${String(error)}`);
    await writeFile(join(run, "report.json"), JSON.stringify({ error: String(error) }, null, 1)).catch((cause) =>
      log(`[history-recovery] Could not write the report: ${String(cause)}`),
    );
  }
}

/** Counts by action, the sessions whose read-back did not match, and every session's result. */
export function summarize(results: SessionHistoryRecovery[]) {
  const counts: Record<string, { sessions: number; messages: number }> = {};
  for (const result of results) {
    const count = (counts[result.action] ??= { sessions: 0, messages: 0 });
    count.sessions++;
    count.messages += result.messages;
  }
  const unverified = results.filter((result) => result.verified === false).map((result) => result.sessionId);
  const failed = results.filter((result) => result.action === "failed").map((result) => result.sessionId);
  return { counts, unverified, failed, sessions: results };
}

interface RecoveryContext {
  options: HistoryRecoveryOptions;
  transcripts: Map<string, string>;
  /** CLI session ids more than one session claims: their transcript could be another session's. */
  sharedCliSessionIds: Set<string>;
}

function writes(action: HistoryRecoveryAction): boolean {
  return action !== "needs-review" && action !== "failed" && action !== "nothing-to-recover";
}

async function recoverSession(
  entry: LauncherEntry,
  hot: PersistedSession,
  context: RecoveryContext,
): Promise<SessionHistoryRecovery | null> {
  const { store, apply } = context.options;
  const id = entry.sessionId;
  const report = (
    action: HistoryRecoveryAction,
    messages: number,
    extra: Pick<SessionHistoryRecovery, "source" | "warnings"> = {},
  ): SessionHistoryRecovery => ({
    sessionId: id,
    ...(entry.sessionNum !== undefined ? { sessionNum: entry.sessionNum } : {}),
    action,
    messages,
    ...(extra.source ? { source: extra.source } : {}),
    ...(extra.warnings?.length ? { warnings: extra.warnings } : {}),
  });

  if (!savedHistoryIsEmpty(hot)) {
    if (hot.archived === true && hot._searchExcerpts?.length) return null;
    // Loading can write repairs, so a dry run reads only the hot file.
    if (!apply) return report("repair-archive-fields", savedHistoryLength(hot));
    await backUp(context.options, id);
    const saved = await store.load(id);
    if (!saved?.messageHistory.length) return null;
    await writeRecovered(saved, saved.messageHistory, saved.toolResults ?? [], entry, store);
    return report("repair-archive-fields", saved.messageHistory.length);
  }

  const found = await findHistory(entry, context);
  if (!found.history) return report(found.warnings.length ? "needs-review" : "nothing-to-recover", 0, found);
  if (apply) {
    await backUp(context.options, id);
    const current = (await store.load(id)) ?? hot;
    await writeRecovered(current, found.history.messageHistory, found.history.toolResults, entry, store);
    if (!(await store.loadActivityRecord(id))) {
      const record = buildSessionActivityRecord(found.history.messageHistory, hot.state.isOrchestrator === true);
      await store.saveActivityRecord(id, record);
    }
  }
  return report(found.action, found.history.messageHistory.length, found);
}

interface FoundHistory {
  action: HistoryRecoveryAction;
  history?: RebuiltHistory;
  source?: string;
  warnings: string[];
}

/**
 * The best surviving copy of a session's history. When an exact copy exists but cannot be read whole, the session
 * needs review rather than a lossier source.
 */
async function findHistory(entry: LauncherEntry, context: RecoveryContext): Promise<FoundHistory> {
  const id = entry.sessionId;
  const warnings: string[] = [];
  let snapshot: { history: RebuiltHistory; source: string } | null = null;
  for (const dir of context.options.snapshotDirectories) {
    const copy = await loadSnapshotCopy(dir, id);
    if (copy.error) warnings.push(`snapshot ${dir}: ${copy.error}`);
    const saved = copy.session;
    if (!saved?.messageHistory.length) continue;
    if (snapshot && snapshot.history.messageHistory.length >= saved.messageHistory.length) continue;
    snapshot = { history: { messageHistory: saved.messageHistory, toolResults: saved.toolResults ?? [] }, source: dir };
  }
  if (warnings.length) return { action: "needs-review", warnings };
  if (snapshot) return { action: "restore-from-snapshot", ...snapshot, warnings };

  const cliSessionId = entry.cliSessionId;
  if (cliSessionId && context.sharedCliSessionIds.has(cliSessionId)) {
    warnings.push(`CLI session id ${cliSessionId} belongs to more than one session; its transcript was not used`);
  }
  const transcriptPath =
    cliSessionId && !context.sharedCliSessionIds.has(cliSessionId) ? context.transcripts.get(cliSessionId) : undefined;
  const transcript = transcriptPath ? await rebuildFromTranscript(transcriptPath, entry, context.options) : null;
  const frozen = await context.options.store.readFrozenLog(id);
  if (frozen.messages.length > 0) {
    const prefix = { messageHistory: frozen.messages, toolResults: frozen.toolResults };
    const since = Math.max(0, ...frozen.messages.map(timestampOf));
    const tail = transcript ? rebuiltHistoryAfter(transcript, since) : null;
    if (!tail?.messageHistory.length) {
      return { action: "repoint-frozen-log", history: prefix, source: "frozen log", warnings };
    }
    return {
      action: "frozen-log-and-transcript",
      history: {
        messageHistory: [...prefix.messageHistory, ...tail.messageHistory],
        toolResults: [...prefix.toolResults, ...tail.toolResults],
      },
      source: `frozen log, then ${transcriptPath}`,
      warnings,
    };
  }
  if (transcript?.messageHistory.length) {
    return { action: "rebuild-from-transcript", history: transcript, source: transcriptPath, warnings };
  }
  return { action: warnings.length ? "needs-review" : "nothing-to-recover", warnings };
}

function timestampOf(row: BrowserIncomingMessage): number {
  return ("timestamp" in row && Number(row.timestamp)) || 0;
}

async function rebuildFromTranscript(
  path: string,
  entry: LauncherEntry,
  options: HistoryRecoveryOptions,
): Promise<RebuiltHistory> {
  const lines = (await readFile(path, "utf8")).split("\n");
  const now = options.now ?? new Date();
  return entry.backendType === "codex" ? rebuildCodexHistory(lines, now) : rebuildClaudeHistory(lines, now);
}

/** Saves a history with the session's archive fields, through the store, which writes it in the right format. */
async function writeRecovered(
  session: PersistedSession,
  messageHistory: BrowserIncomingMessage[],
  toolResults: NonNullable<PersistedSession["toolResults"]>,
  entry: LauncherEntry,
  store: SessionStore,
): Promise<void> {
  const archivedAt = entry.archivedAt ?? session.archivedAt;
  // The notice of a rebuilt history says nothing about the session, so search leaves it out.
  const searchable = messageHistory.filter(
    (row) => row.type !== "user_message" || row.agentSource?.sessionId !== HISTORY_RECOVERY_SOURCE.sessionId,
  );
  const saved = await store.saveSync({
    ...session,
    messageHistory,
    toolResults,
    archived: true,
    ...(archivedAt !== undefined ? { archivedAt } : {}),
    _searchExcerpts: SessionStore.extractSearchExcerpts(searchable),
  });
  if (!saved) throw new Error(`Failed to save the recovered history of ${entry.sessionId}`);
}

function savedHistoryIsEmpty(hot: PersistedSession): boolean {
  return savedHistoryLength(hot) === 0;
}

function savedHistoryLength(hot: PersistedSession): number {
  const hotRows = hot.messageHistory?.length ?? 0;
  return hot._historyRef ? hot._historyRef.messageCount : (hot._frozenCount ?? 0) + hotRows;
}

/**
 * Loads a session from a copy of its files out of a snapshot folder. Loading can write repairs, and a snapshot of
 * hard links shares its files with the live folder, so the snapshot itself is never loaded. A copy that fails to
 * load, or loads fewer messages than its hot file counts (a cut-off frozen log), is reported as an error.
 */
async function loadSnapshotCopy(
  snapshotDirectory: string,
  sessionId: string,
): Promise<{ session?: PersistedSession; error?: string }> {
  const names = (await readdir(snapshotDirectory).catch(() => [])).filter(
    (name) => name === `${sessionId}.json` || name.startsWith(`${sessionId}.history`),
  );
  if (!names.includes(`${sessionId}.json`)) return {};
  const copy = await mkdtemp(join(tmpdir(), "session-history-recovery-"));
  try {
    // The hot file first: a history file copied before it could be newer than the head it names.
    for (const name of names.sort((a) => (a.endsWith(".json") ? -1 : 1))) {
      await copyFile(join(snapshotDirectory, name), join(copy, name));
    }
    const hot = (await readHot(copy, sessionId))!;
    const session = await new SessionStore(copy).loadForReading(sessionId);
    if (!session) return { error: "its hot file could not be read" };
    const expected = savedHistoryLength(hot);
    if (session.messageHistory.length < expected) {
      return { error: `loaded ${session.messageHistory.length} of ${expected} saved messages` };
    }
    return { session };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  } finally {
    await rm(copy, { recursive: true, force: true });
  }
}

async function readHot(dir: string, sessionId: string): Promise<PersistedSession | null> {
  try {
    return JSON.parse(await readFile(join(dir, `${sessionId}.json`), "utf8")) as PersistedSession;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** Copies the session's hot file, frozen log and history files into the backup folder, never over an earlier copy. */
async function backUp(options: HistoryRecoveryOptions, sessionId: string): Promise<void> {
  const target = join(options.backupDirectory!, sessionId);
  await mkdir(target, { recursive: true });
  const directory = options.store.directory;
  for (const name of await readdir(directory)) {
    if (name !== `${sessionId}.json` && !name.startsWith(`${sessionId}.history`)) continue;
    await copyFile(join(directory, name), join(target, name), constants.COPYFILE_EXCL);
  }
}

function sharedValues(values: (string | undefined)[]): Set<string> {
  const seen = new Set<string>();
  const shared = new Set<string>();
  for (const value of values) {
    if (!value) continue;
    if (seen.has(value)) shared.add(value);
    seen.add(value);
  }
  return shared;
}

const TRAILING_UUID = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/;

/** CLI transcripts by the CLI session id their file name ends with; the largest file wins when copies exist. */
async function indexTranscripts(directories: string[]): Promise<Map<string, string>> {
  const index = new Map<string, { path: string; size: number }>();
  const visit = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const item of entries) {
      const path = join(dir, item.name);
      if (item.isDirectory()) {
        await visit(path);
        continue;
      }
      const id = TRAILING_UUID.exec(basename(path))?.[1];
      if (!id || item.name.startsWith("._")) continue;
      const { size } = await stat(path);
      if ((index.get(id)?.size ?? -1) < size) index.set(id, { path, size });
    }
  };
  for (const dir of directories) await visit(dir);
  return new Map([...index].map(([id, { path }]) => [id, path]));
}
