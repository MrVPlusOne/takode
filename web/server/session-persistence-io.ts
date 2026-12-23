import { randomUUID } from "node:crypto";
import { open, rename, stat, unlink } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { fileChunks } from "./remote-host/file-chunks.js";
import type { PersistedSession } from "./session-store.js";

/** Sync a complete candidate before atomically replacing the previous session file. */
export async function replaceSessionFile(path: string, chunks: Iterable<string>): Promise<void> {
  // Non-JSON suffix keeps interrupted candidates out of startup discovery.
  const candidate = `${path}.${randomUUID()}.tmp`;
  try {
    const file = await open(candidate, "wx", 0o600);
    try {
      await writeChunks(file, chunks);
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(candidate, path);
  } finally {
    try {
      await unlink(candidate);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        console.warn(`[session-store] Could not remove candidate ${candidate}:`, error);
      }
    }
  }
}

/**
 * The lines of a file, without their line breaks. `end` is where the next line starts; a last line without a
 * line break has none, because a write that stopped short may have left it.
 */
export async function* readFileLines(path: string): AsyncGenerator<{ line: Buffer; end?: number }, void> {
  let unfinished: Buffer[] = [];
  let chunkStart = 0;
  for await (const chunk of fileChunks(path)) {
    let start = 0;
    for (let end = chunk.indexOf(10); end !== -1; end = chunk.indexOf(10, start)) {
      yield { line: Buffer.concat([...unfinished, chunk.subarray(start, end)]), end: chunkStart + end + 1 };
      unfinished = [];
      start = end + 1;
    }
    if (start < chunk.length) unfinished.push(chunk.subarray(start));
    chunkStart += chunk.length;
  }
  if (unfinished.length > 0) yield { line: Buffer.concat(unfinished) };
}

/**
 * Write the existing JSONL format without building a whole frozen-batch string. With `appendAt`, the size of the
 * log the session's saved state counts on, the rows go right after it: whatever follows was left by a process that
 * died while adding to the log, and a record added after half a record would make both unreadable. Returns the new
 * size.
 */
export async function writeFrozenHistory(
  path: string,
  sessionId: string,
  messages: PersistedSession["messageHistory"],
  toolResults: NonNullable<PersistedSession["toolResults"]>,
  appendAt?: number,
): Promise<number> {
  const chunks = frozenChunks(sessionId, messages, toolResults, appendAt === undefined);
  if (appendAt === undefined) {
    await replaceSessionFile(path, chunks);
    return (await stat(path)).size;
  }

  const file = await open(path, "a+");
  let originalSize: number | undefined;
  try {
    const { size } = await file.stat();
    if (size < appendAt) throw new Error(`${path} holds ${size} of the ${appendAt} bytes saved in it`);
    originalSize = appendAt;
    if (size > appendAt) await file.truncate(appendAt);
    await writeChunks(file, chunks);
    await file.sync();
    return (await file.stat()).size;
  } catch (error) {
    // Failed appends must not leave half a record that a retry could extend.
    try {
      if (originalSize !== undefined) {
        await file.truncate(originalSize);
        await file.sync();
      }
    } catch (rollbackError) {
      throw new AggregateError([error, rollbackError], `Failed to restore frozen prefix: ${path}`);
    }
    throw error;
  } finally {
    await file.close();
  }
}

async function writeChunks(file: FileHandle, chunks: Iterable<string>): Promise<void> {
  let pending = "";
  for (const chunk of chunks) {
    pending += chunk;
    if (pending.length < 64 * 1024) continue;
    await file.writeFile(pending, "utf8");
    pending = "";
  }
  if (pending) await file.writeFile(pending, "utf8");
}

function* frozenChunks(
  sessionId: string,
  messages: PersistedSession["messageHistory"],
  toolResults: NonNullable<PersistedSession["toolResults"]>,
  header: boolean,
): Generator<string> {
  if (header) yield JSON.stringify({ v: 1, sessionId }) + "\n";
  for (const message of messages) yield JSON.stringify(message) + "\n";
  if (!toolResults.length) return;
  yield '{"_toolResults":[';
  for (let index = 0; index < toolResults.length; index++) {
    if (index) yield ",";
    yield JSON.stringify(toolResults[index]);
  }
  yield "]}\n";
}
