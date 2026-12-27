import { appendFile, link, mkdir, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { CliLauncher } from "./cli-launcher.js";
import { machineFor } from "./remote-host/session-machine.js";

type SessionLookup = Pick<CliLauncher, "getSession">;

/** Where the coordinator keeps batch items' transcripts, one folder per batch. */
const TRANSCRIPTS_DIR = join(homedir(), ".companion", "batches", "transcripts");

/** A transcript from another machine travels in pieces of this size, and stops after this many pieces. */
const TRANSCRIPT_CHUNK_BYTES = 1024 * 1024;
const MAX_TRANSCRIPT_CHUNKS = 256;

/**
 * Keep the session's full conversation on the coordinator
 * (`~/.companion/batches/transcripts/<batch>/<name>.jsonl`): Claude Code deletes its own
 * transcripts after a month, and Takode data belongs on the coordinator. For a session that ran
 * here it is a hard link to the backend's own file, which takes no space and stays when the
 * backend deletes its name for it; writing into it would change the original. One from another
 * machine is copied. `BatchManager` decides when they go.
 */
export async function preserveTranscript(
  launcher: SessionLookup,
  sessionId: string,
  name: string,
): Promise<string | undefined> {
  const source = await findTranscript(launcher, sessionId);
  if (!source || !/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(name)) return undefined;
  const hostId = launcher.getSession(sessionId)?.hostId;
  const dest = join(TRANSCRIPTS_DIR, `${name}.jsonl`);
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
    if (linked) return dest;
  }
  await copyTranscript(hostId, source, dest);
  return dest;
}

/** Delete a batch's transcripts; the backends' own files stay where they are. */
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

/** Where the session's backend keeps its full conversation, on the machine it ran on. */
async function findTranscript(launcher: SessionLookup, sessionId: string): Promise<string | undefined> {
  const info = launcher.getSession(sessionId);
  if (!info?.cliSessionId || !/^[A-Za-z0-9._-]+$/.test(info.cliSessionId)) return undefined;
  const id = info.cliSessionId;
  let command: string;
  if (info.backendType === "codex") {
    const home = info.codexHome
      ? `'${info.codexHome.replace(/'/g, "")}'`
      : `"$HOME/.companion/codex-home/${sessionId}"`;
    command = `ls -1d ${home}/sessions/*/*/*/*${id}*.jsonl 2>/dev/null | head -1`;
  } else if (info.backendType === "claude-sdk" || !info.backendType) {
    command = `ls -1d "$HOME"/.claude/projects/*/${id}.jsonl 2>/dev/null | head -1`;
  } else if (info.backendType === "antigravity") {
    // agy keeps each conversation under its id, the full log (with tool output) beside a shorter one.
    command = `ls -1d "$HOME"/.gemini/antigravity-cli/brain/${id}/.system_generated/logs/transcript_full.jsonl 2>/dev/null | head -1`;
  } else {
    return undefined;
  }
  const { stdout } = await machineFor(info.hostId).exec(command, { cwd: "/", timeout: 15_000 });
  return stdout.trim() || undefined;
}
