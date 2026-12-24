import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, join } from "node:path";
import { machineFor, type MachineFileStat } from "./session-machine.js";

/** Largest remote file copied whole for local processing such as image previews. */
const MAX_COPIED_FILE_BYTES = 50 * 1024 * 1024;
/** Remote files are streamed and kept in blocks of this size, so a player's jumps fetch little. */
const BLOCK_BYTES = 1024 * 1024;
/** Blocks fetched ahead of the reader, which keeps the host link busy between two of them. */
const BLOCKS_AHEAD = 2;
/** What a server keeps of its hosts' files: this much, the last used first, and nothing unused for this long. */
const MAX_CACHE_BYTES = 2 * 1024 ** 3;
const MAX_UNUSED_MS = 3 * 24 * 3_600_000;
const CLEAN_EVERY_MS = 3_600_000;
/** Also cleaned after this much new data, so one long film can't grow the cache far past its size. */
const CLEAN_AFTER_BYTES = 256 * 1024 * 1024;

/** Fetches in progress, so requests arriving together (a player's first byte ranges) share one. */
const copying = new Map<string, Promise<string>>();
const fetchingBlocks = new Map<string, Promise<Buffer>>();
let addedSinceCleaning = 0;

/**
 * A local copy of a file on a remote host, for code that needs a real local
 * path (image variants). Copies are keyed by host, path and size+mtime, so a
 * changed file is fetched again.
 */
export async function localCopyOfHostFile(hostId: string, path: string, knownSize?: number): Promise<string> {
  const machine = machineFor(hostId);
  const info = await machine.stat(path);
  if (!info?.isFile) throw new Error(`File not found on host: ${path}`);
  const size = knownSize ?? info.size;
  if (size > MAX_COPIED_FILE_BYTES) throw new Error(`File is too large to preview from a remote host: ${path}`);
  const dir = join(cacheRoot(), hostId);
  const target = join(dir, `${cacheKey(hostId, path, info)}${extname(path).toLowerCase()}`);
  if (await markUsed(target)) return target;
  const pending = copying.get(target);
  if (pending) return pending;
  const copy = (async () => {
    await mkdir(dir, { recursive: true });
    const temp = `${target}.${process.pid}.tmp`;
    await writeFile(temp, await machine.readFile(path));
    await rename(temp, target);
    noteAdded(info.size);
    return target;
  })().finally(() => copying.delete(target));
  copying.set(target, copy);
  return copy;
}

/**
 * Bytes `start` up to `end` of a file on a remote host, fetched as they are read. What was fetched is
 * kept for a while, so watching again, jumping back or downloading takes only the missing parts from
 * the host.
 */
export function hostFileRange(
  hostId: string,
  path: string,
  info: Pick<MachineFileStat, "size" | "mtimeMs">,
  start: number,
  end: number,
): ReadableStream<Uint8Array> {
  const dir = join(cacheRoot(), hostId, `${cacheKey(hostId, path, info)}.blocks`);
  const ahead: Promise<Buffer>[] = [];
  let next = Math.floor(start / BLOCK_BYTES);
  let position = start;
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        for (; ahead.length <= BLOCKS_AHEAD && next * BLOCK_BYTES < end; next++) {
          const block = hostFileBlock(hostId, path, info.size, dir, next);
          block.catch(() => {}); // reported when its turn comes, or not at all when the reader left
          ahead.push(block);
        }
        const block = await ahead.shift();
        if (block) {
          const offset = position % BLOCK_BYTES;
          const chunk = block.subarray(offset, Math.min(block.length, offset + end - position));
          position += chunk.length;
          controller.enqueue(new Uint8Array(chunk));
        }
        if (position >= end) controller.close();
      },
    },
    { highWaterMark: 0 },
  );
}

/** One block of a host's file: the kept copy, or fetched and kept. */
async function hostFileBlock(hostId: string, path: string, size: number, dir: string, index: number): Promise<Buffer> {
  const target = join(dir, String(index));
  const offset = index * BLOCK_BYTES;
  const length = Math.min(BLOCK_BYTES, size - offset);
  const kept = await readFile(target).catch(() => null);
  if (kept?.length === length) {
    void markUsed(target);
    return kept;
  }
  const pending = fetchingBlocks.get(target);
  if (pending) return pending;
  const fetching = (async () => {
    const block = await machineFor(hostId).readRange(path, offset, length);
    try {
      await mkdir(dir, { recursive: true });
      const temp = `${target}.${process.pid}.tmp`;
      await writeFile(temp, block);
      await rename(temp, target);
      noteAdded(length);
    } catch (error) {
      console.warn("[host-file-cache] Could not keep part of a host's file:", error);
    }
    return block;
  })().finally(() => fetchingBlocks.delete(target));
  fetchingBlocks.set(target, fetching);
  return fetching;
}

function cacheRoot(): string {
  return join(homedir(), ".companion", "remote-host-cache");
}

function cacheKey(hostId: string, path: string, info: Pick<MachineFileStat, "size" | "mtimeMs">): string {
  return createHash("sha256").update(`${hostId}\0${path}\0${info.size}\0${info.mtimeMs}`).digest("hex");
}

/** Records that a kept file was used now, which cleaning goes by; false when it isn't there. */
async function markUsed(path: string): Promise<boolean> {
  const now = new Date();
  return utimes(path, now, now).then(
    () => true,
    () => false,
  );
}

function noteAdded(bytes: number): void {
  addedSinceCleaning += bytes;
  if (addedSinceCleaning < CLEAN_AFTER_BYTES) return;
  addedSinceCleaning = 0;
  void cleanHostFileCache();
}

/** Clears unused remote files now and every hour; started once with the server. */
export function startHostFileCacheCleaning(): void {
  void cleanHostFileCache();
  setInterval(() => void cleanHostFileCache(), CLEAN_EVERY_MS).unref();
}

/** Deletes what nobody used for `maxUnusedMs`, then the longest unused until at most `maxBytes` remain. */
export async function cleanHostFileCache({
  maxBytes = MAX_CACHE_BYTES,
  maxUnusedMs = MAX_UNUSED_MS,
}: {
  maxBytes?: number;
  maxUnusedMs?: number;
} = {}): Promise<void> {
  try {
    const root = cacheRoot();
    const entries = await readdir(root, { recursive: true, withFileTypes: true }).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return [];
        throw error;
      },
    );
    const files: { path: string; size: number; usedAt: number }[] = [];
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const path = join(entry.parentPath, entry.name);
      const info = await stat(path).catch(() => null);
      if (info) files.push({ path, size: info.size, usedAt: info.mtimeMs });
    }
    files.sort((a, b) => b.usedAt - a.usedAt);
    const oldest = Date.now() - maxUnusedMs;
    let kept = 0;
    for (const file of files) {
      kept += file.size;
      if (file.usedAt < oldest || kept > maxBytes) await rm(file.path, { force: true });
    }
  } catch (error) {
    console.error("[host-file-cache] Cleaning failed:", error);
  }
}
