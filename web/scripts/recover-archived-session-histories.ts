/**
 * Offline recovery of archived session histories that were saved as empty.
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
 * Run it against a server whose build no longer saves the placeholder, then restart the server, so no running
 * session object writes an empty history over a recovered one. Without `apply` it only reports. Every file a
 * recovery replaces is copied to the backup folder first.
 */
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { buildSessionActivityRecord } from "../server/activity-stream.js";
import { LauncherStateFile } from "../server/launcher-state-file.js";
import { SessionStore, type PersistedSession } from "../server/session-store.js";
import {
  rebuildClaudeHistory,
  rebuildCodexHistory,
  rebuiltHistoryAfter,
  type RebuiltHistory,
} from "./session-history-from-transcripts.js";

export interface HistoryRecoveryOptions {
  /** The live sessions folder (`~/.companion/sessions/<port>`). */
  sessionsDirectory: string;
  /** Earlier copies of that folder (backups, snapshots). Their histories are Takode's own, so they are tried first. */
  snapshotDirectories: string[];
  /** Folders searched, recursively, for CLI transcripts named with the session's CLI session id at the end. */
  transcriptDirectories: string[];
  /** Where every file a recovery replaces is copied first. */
  backupDirectory: string;
  /** Write the recovered histories; without it, only report what would be done. */
  apply: boolean;
  /** Date given in the notice of rebuilt histories. */
  now?: Date;
}

export type HistoryRecoveryAction =
  | "restore-from-snapshot"
  | "repoint-frozen-log"
  | "frozen-log-and-transcript"
  | "rebuild-from-transcript"
  | "repair-archive-fields"
  | "nothing-to-recover";

export interface SessionHistoryRecovery {
  sessionId: string;
  sessionNum?: number;
  action: HistoryRecoveryAction;
  /** Messages of the recovered history (for a repair, of the intact one). */
  messages: number;
  /** Where the history came from. */
  source?: string;
}

interface LauncherEntry {
  sessionId: string;
  sessionNum?: number;
  archived?: boolean;
  archivedAt?: number;
  cliSessionId?: string;
  backendType?: string;
}

/** Recovers every archived session of `sessionsDirectory` that has an empty saved history; see the file comment. */
export async function recoverArchivedSessionHistories(
  options: HistoryRecoveryOptions,
): Promise<SessionHistoryRecovery[]> {
  const store = new SessionStore(options.sessionsDirectory);
  const launcher = (await new LauncherStateFile(options.sessionsDirectory).loadList<LauncherEntry[]>()) ?? [];
  const transcripts = await indexTranscripts(options.transcriptDirectories);
  const results: SessionHistoryRecovery[] = [];
  for (const entry of launcher.filter((session) => session.archived === true)) {
    const hot = await readHot(options.sessionsDirectory, entry.sessionId);
    if (!hot) continue;
    const result = await recoverSession(entry, hot, { store, transcripts, options });
    if (result) results.push(result);
  }
  if (options.apply) await store.flushAll();
  return results;
}

interface RecoveryContext {
  store: SessionStore;
  transcripts: Map<string, string>;
  options: HistoryRecoveryOptions;
}

async function recoverSession(
  entry: LauncherEntry,
  hot: PersistedSession,
  context: RecoveryContext,
): Promise<SessionHistoryRecovery | null> {
  const id = entry.sessionId;
  const report = (action: HistoryRecoveryAction, history: RebuiltHistory | null, source?: string) => ({
    sessionId: id,
    ...(entry.sessionNum !== undefined ? { sessionNum: entry.sessionNum } : {}),
    action,
    messages: history?.messageHistory.length ?? 0,
    ...(source ? { source } : {}),
  });

  if (!savedHistoryIsEmpty(hot)) {
    if (hot.archived === true && hot._searchExcerpts?.length) return null;
    // Loading can write repairs, so a dry run reads only the hot file.
    if (!context.options.apply) return { ...report("repair-archive-fields", null), messages: savedHistoryLength(hot) };
    await backUp(context.options, id, { historyFiles: false });
    const saved = await context.store.load(id);
    if (!saved?.messageHistory.length) return null;
    const history = { messageHistory: saved.messageHistory, toolResults: saved.toolResults ?? [] };
    await writeRecovered(saved, history, entry, context);
    return report("repair-archive-fields", history);
  }

  const found = await findHistory(entry, context);
  if (!found) return report("nothing-to-recover", null);
  if (context.options.apply) {
    await backUp(context.options, id, { historyFiles: true });
    const current = await context.store.load(id);
    await writeRecovered(current ?? hot, found.history, entry, context);
    if (!(await context.store.loadActivityRecord(id))) {
      const record = buildSessionActivityRecord(found.history.messageHistory, hot.state.isOrchestrator === true);
      await context.store.saveActivityRecord(id, record);
    }
  }
  return report(found.action, found.history, found.source);
}

/** The best surviving copy of a session's history, or null when none survived. */
async function findHistory(
  entry: LauncherEntry,
  context: RecoveryContext,
): Promise<{ action: HistoryRecoveryAction; history: RebuiltHistory; source: string } | null> {
  const id = entry.sessionId;
  let snapshot: { history: RebuiltHistory; source: string } | null = null;
  for (const dir of context.options.snapshotDirectories) {
    const saved = await loadSnapshotCopy(dir, id);
    if (!saved?.messageHistory.length) continue;
    if (snapshot && snapshot.history.messageHistory.length >= saved.messageHistory.length) continue;
    snapshot = { history: { messageHistory: saved.messageHistory, toolResults: saved.toolResults ?? [] }, source: dir };
  }
  if (snapshot) return { action: "restore-from-snapshot", ...snapshot };

  const transcriptPath = entry.cliSessionId ? context.transcripts.get(entry.cliSessionId) : undefined;
  const transcript = transcriptPath ? await rebuildFromTranscript(transcriptPath, entry, context.options) : null;
  const frozen = await context.store.readFrozenLog(id);
  if (frozen.messages.length > 0) {
    const prefix = { messageHistory: frozen.messages, toolResults: frozen.toolResults };
    const since = Math.max(0, ...frozen.messages.map((row) => ("timestamp" in row && Number(row.timestamp)) || 0));
    const tail = transcript ? rebuiltHistoryAfter(transcript, since) : null;
    if (!tail?.messageHistory.length) return { action: "repoint-frozen-log", history: prefix, source: "frozen log" };
    return {
      action: "frozen-log-and-transcript",
      history: {
        messageHistory: [...prefix.messageHistory, ...tail.messageHistory],
        toolResults: [...prefix.toolResults, ...tail.toolResults],
      },
      source: `frozen log, then ${transcriptPath}`,
    };
  }
  if (transcript?.messageHistory.length) {
    return { action: "rebuild-from-transcript", history: transcript, source: transcriptPath! };
  }
  return null;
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
  history: RebuiltHistory,
  entry: LauncherEntry,
  { store }: RecoveryContext,
): Promise<void> {
  const archivedAt = entry.archivedAt ?? session.archivedAt;
  const saved = await store.saveSync({
    ...session,
    messageHistory: history.messageHistory,
    toolResults: history.toolResults,
    archived: true,
    ...(archivedAt !== undefined ? { archivedAt } : {}),
    _searchExcerpts: SessionStore.extractSearchExcerpts(history.messageHistory),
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
 * hard links shares its files with the live folder, so the snapshot itself is never loaded.
 */
async function loadSnapshotCopy(snapshotDirectory: string, sessionId: string): Promise<PersistedSession | null> {
  const names = (await readdir(snapshotDirectory).catch(() => [])).filter(
    (name) => name === `${sessionId}.json` || name.startsWith(`${sessionId}.history`),
  );
  if (!names.includes(`${sessionId}.json`)) return null;
  const copy = await mkdtemp(join(tmpdir(), "session-history-recovery-"));
  try {
    // The hot file first: a history file copied before it could be newer than the head it names.
    for (const name of names.sort((a) => (a.endsWith(".json") ? -1 : 1))) {
      await copyFile(join(snapshotDirectory, name), join(copy, name));
    }
    return await new SessionStore(copy).loadForReading(sessionId).catch(() => null);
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

/** Copies the session's hot file, and its frozen log and history files when asked, into the backup folder. */
async function backUp(options: HistoryRecoveryOptions, sessionId: string, { historyFiles }: { historyFiles: boolean }) {
  const target = join(options.backupDirectory, sessionId);
  await mkdir(target, { recursive: true });
  for (const name of await readdir(options.sessionsDirectory)) {
    if (name !== `${sessionId}.json` && !(historyFiles && name.startsWith(`${sessionId}.history`))) continue;
    await copyFile(join(options.sessionsDirectory, name), join(target, name));
  }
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
      if (!id) continue;
      const { size } = await stat(path);
      if ((index.get(id)?.size ?? -1) < size) index.set(id, { path, size });
    }
  };
  for (const dir of directories) await visit(dir);
  return new Map([...index].map(([id, { path }]) => [id, path]));
}

/** `bun scripts/recover-archived-session-histories.ts <options.json>`: the options file holds HistoryRecoveryOptions. */
if (import.meta.main) {
  const [optionsFile] = process.argv.slice(2);
  if (!optionsFile) throw new Error("Usage: recover-archived-session-histories.ts <options.json>");
  const options = JSON.parse(await readFile(optionsFile, "utf8")) as HistoryRecoveryOptions;
  const results = await recoverArchivedSessionHistories(options);
  const counts: Record<string, { sessions: number; messages: number }> = {};
  for (const result of results) {
    const count = (counts[result.action] ??= { sessions: 0, messages: 0 });
    count.sessions++;
    count.messages += result.messages;
  }
  console.log(JSON.stringify({ applied: options.apply, counts, sessions: results }, null, 1));
}
