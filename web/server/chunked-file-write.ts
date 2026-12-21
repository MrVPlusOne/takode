import { randomUUID } from "node:crypto";
import { open, rename, unlink } from "node:fs/promises";

/** iovec batches stay under the system's IOV_MAX (1024). */
const WRITE_BATCH = 512;

/**
 * Replace `path` with the chunks through a temporary file. The bytes go to the
 * kernel in batches without first being joined into one buffer, so the event
 * loop keeps running while the file is written, and a big file built from
 * cached pieces costs no new copy of itself.
 */
export async function replaceFileWithChunks(path: string, chunks: readonly Buffer[]): Promise<void> {
  const tempPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    const file = await open(tempPath, "wx");
    try {
      for (let start = 0; start < chunks.length; start += WRITE_BATCH) {
        const batch = chunks.slice(start, start + WRITE_BATCH);
        const expected = batch.reduce((total, chunk) => total + chunk.length, 0);
        const { bytesWritten } = await file.writev(batch);
        if (bytesWritten !== expected)
          throw new Error(`Short write to ${tempPath}: ${bytesWritten} of ${expected} bytes`);
      }
    } finally {
      await file.close();
    }
    await rename(tempPath, path);
  } catch (error) {
    await unlink(tempPath).catch((cleanupError: NodeJS.ErrnoException) => {
      if (cleanupError.code !== "ENOENT") console.warn(`[file-write] Could not remove ${tempPath}:`, cleanupError);
    });
    throw error;
  }
}
