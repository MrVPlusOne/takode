import { appendFile, link, mkdir, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { CliLauncher } from "./cli-launcher.js";
import { machineFor } from "./remote-host/session-machine.js";

type SessionLookup = Pick<CliLauncher, "getSession">;
type SessionInfo = NonNullable<ReturnType<CliLauncher["getSession"]>>;

/** Where the coordinator keeps batch items' transcripts, one folder per batch. */
const TRANSCRIPTS_DIR = join(homedir(), ".companion", "batches", "transcripts");

/** A transcript from another machine travels in pieces of this size, and stops after this many pieces. */
const TRANSCRIPT_CHUNK_BYTES = 1024 * 1024;
const MAX_TRANSCRIPT_CHUNKS = 256;

/** A session's last messages can arrive just after its batch was seen to stop. */
const STOP_GRACE_MS = 60_000;

/**
 * Keep the session's full conversation on the coordinator
 * (`~/.companion/batches/transcripts/<batch>/<name>.jsonl`): Claude Code deletes its own
 * transcripts after a month, and Takode data belongs on the coordinator. For a session that ran
 * here it is a hard link to the backend's own file, which takes no space and stays when the
 * backend deletes its name for it; writing into it would change the original. One from another
 * machine is copied. Codex continues a reverted conversation in a new file, kept beside the first
 * as `<name>.part2.jsonl`. Returns the paths, comma-separated. `BatchManager` decides when they go.
 */
export async function preserveTranscript(
  launcher: SessionLookup,
  sessionId: string,
  name: string,
): Promise<string | undefined> {
  const info = launcher.getSession(sessionId);
  if (!info || !/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(name)) return undefined;
  const kept: string[] = [];
  for (const source of await findTranscript(info)) {
    const dest = join(TRANSCRIPTS_DIR, `${name}${kept.length > 0 ? `.part${kept.length + 1}` : ""}.jsonl`);
    await keepFile(info.hostId, source, dest);
    kept.push(kept.length > 0 ? basename(dest) : dest);
  }
  return kept.join(", ") || undefined;
}

/** Link the file into the coordinator's folder, or copy it when it is on another machine. */
async function keepFile(hostId: string | undefined, source: string, dest: string): Promise<void> {
  await mkdir(dirname(dest), { recursive: true });
  // Never write over an earlier one in place: it may be a link to an original.
  await rm(dest, { force: true });
  if (!hostId) {
    const linked = await link(source, dest).then(
      () => true,
      (error) => {
        console.warn(`[batches] Copying transcript ${source}, which could not be linked:`, error);
        return false;
      },
    );
    if (linked) return;
  }
  await copyTranscript(hostId, source, dest);
}

/** Delete the transcripts kept for a batch; `dropOriginal` deletes the backends' own files. */
export async function dropTranscripts(batchId: string): Promise<void> {
  if (!/^[A-Za-z0-9._-]+$/.test(batchId)) return;
  await rm(join(TRANSCRIPTS_DIR, batchId), { recursive: true, force: true });
}

/** Copy in 1 MiB pieces, so a long transcript on a remote host never travels as one huge message. */
async function copyTranscript(hostId: string | undefined, source: string, dest: string): Promise<void> {
  const machine = machineFor(hostId);
  const size = (await machine.stat(source))?.size ?? 0;
  await writeFile(dest, "");
  const chunks = Math.min(Math.ceil(size / TRANSCRIPT_CHUNK_BYTES), MAX_TRANSCRIPT_CHUNKS);
  for (let index = 0; index < chunks; index += 1) {
    const { stdout } = await machine.exec(
      `dd if='${source.replace(/'/g, "")}' bs=${TRANSCRIPT_CHUNK_BYTES} skip=${index} count=1 status=none | base64 -w0`,
      { cwd: "/", timeout: 30_000, maxBuffer: TRANSCRIPT_CHUNK_BYTES * 2 },
    );
    await appendFile(dest, Buffer.from(stdout.trim(), "base64"));
  }
  if (size > chunks * TRANSCRIPT_CHUNK_BYTES) {
    await appendFile(
      dest,
      `\n[Takode: transcript cut at ${chunks} MiB of ${Math.ceil(size / TRANSCRIPT_CHUNK_BYTES)} MiB]\n`,
    );
  }
}

/**
 * Delete the backend's own record of an archived item's conversation on the machine it ran on,
 * since Codex and Antigravity never do. It stays when the session is not this batch's, was
 * unarchived or used after the batch stopped at `stoppedAt`, or shares its conversation with
 * another session. Fails while that machine is offline.
 */
export async function dropOriginal(
  launcher: Pick<CliLauncher, "getSession" | "listSessions">,
  sessionId: string,
  batchId: string,
  stoppedAt: number,
): Promise<void> {
  const info = launcher.getSession(sessionId);
  if (!info?.archived || info.batchItem?.batchId !== batchId) return;
  if (Math.max(info.lastActivityAt ?? 0, info.lastUserMessageAt ?? 0) > stoppedAt + STOP_GRACE_MS) return;
  const id = info.cliSessionId;
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return;
  if (launcher.listSessions().some((other) => other.sessionId !== sessionId && other.cliSessionId === id)) return;
  const files = transcriptGlob(info);
  if (!files) return;
  const command =
    info.backendType === "antigravity"
      ? // The conversation itself is a database; the brain folder's other files are its work.
        `rm -rf ${ANTIGRAVITY_HOME}/brain/${id}/.system_generated ${ANTIGRAVITY_HOME}/conversations/${id}.db*`
      : `rm -f ${files}`;
  await machineFor(info.hostId).exec(command, { cwd: "/", timeout: 30_000 });
}

const ANTIGRAVITY_HOME = `"$HOME"/.gemini/antigravity-cli`;

/** The files the session's backend keeps its full conversation in, oldest first, on the machine it ran on. */
async function findTranscript(info: SessionInfo): Promise<string[]> {
  const files = transcriptGlob(info);
  if (!files) return [];
  const { stdout } = await machineFor(info.hostId).exec(`ls -1d ${files} 2>/dev/null || true`, {
    cwd: "/",
    timeout: 15_000,
  });
  return stdout.split("\n").filter((line) => line.trim());
}

/** Shell pattern of those files. */
function transcriptGlob(info: SessionInfo): string | undefined {
  const id = info.cliSessionId;
  if (!id || !/^[A-Za-z0-9._-]+$/.test(id)) return undefined;
  if (info.backendType === "codex") {
    const home = info.codexHome
      ? `'${info.codexHome.replace(/'/g, "")}'`
      : `"$HOME/.companion/codex-home/${info.sessionId}"`;
    return `${home}/sessions/*/*/*/*${id}*.jsonl`;
  }
  if (info.backendType === "claude-sdk" || !info.backendType) return `"$HOME"/.claude/projects/*/${id}.jsonl`;
  // agy keeps each conversation under its id, the full log (with tool output) beside a shorter one.
  if (info.backendType === "antigravity") {
    return `${ANTIGRAVITY_HOME}/brain/${id}/.system_generated/logs/transcript_full.jsonl`;
  }
  return undefined;
}
