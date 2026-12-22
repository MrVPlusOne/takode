import { open } from "node:fs/promises";

const CHUNK_BYTES = 256 * 1024;

/**
 * The bytes of a file in order, `length` of them from `offset`, or up to its
 * end. Use this instead of `createReadStream`: in Bun 1.3.10, leaving a loop
 * over such a stream early can make another one that is open at that moment
 * end without any of its data or an error.
 */
export async function* fileChunks(
  path: string,
  offset = 0,
  length = Number.POSITIVE_INFINITY,
): AsyncGenerator<Buffer, void> {
  const end = offset + length;
  const handle = await open(path, "r");
  try {
    for (let position = offset; position < end; ) {
      const buffer = Buffer.allocUnsafe(Math.min(CHUNK_BYTES, end - position));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
      if (bytesRead === 0) return;
      position += bytesRead;
      yield buffer.subarray(0, bytesRead);
    }
  } finally {
    await handle.close();
  }
}
