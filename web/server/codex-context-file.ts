/**
 * Reads how much a Codex thread's next model request carries from the thread's
 * own record on disk (its "rollout"), and takes images out of that record.
 *
 * Codex resends a thread's whole history with every request, and it writes each
 * piece of that history to the rollout as the exact JSON it sends, images
 * included. So the size of those pieces is the size of the request's history,
 * and the count of images is exact, including images no app-server notification
 * mentions. Checked against captured requests of Codex 0.173 to Copilot
 * (December 2026): the measure was up to 1% above the request's body.
 *
 * This runs on the session's machine (`host-operations.ts`): a rollout can hold
 * tens of megabytes of images, and only the numbers cross the host link.
 */
import { appendFile, mkdir, open, readdir, type FileHandle } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

/** What a thread's history adds to each model request, and how far its rollout was read to know it. */
export interface CodexContextSize {
  /** The rollout file the numbers come from. */
  path: string;
  /** Bytes of that file already read, so the next measure reads only what was added since. */
  offset: number;
  /** Size of the history as JSON, images included. */
  bytes: number;
  images: number;
}

/** What a history may add to a request; null for any number of images. Crosses the host link, so no `Infinity`. */
export interface CodexContextLimits {
  maxBytes: number;
  maxImages: number | null;
}

/** A stretch of a rollout file that belongs to the thread's history. */
interface Segment {
  path: string;
  start: number;
  /** Where the history leaves this file, or null when it goes on to the end. */
  end: number | null;
}

/** The JSON object of a message part, by position in its line or file. */
interface Part {
  at: number;
  length: number;
}

interface ImagePart extends Part {
  path: string;
}

const READ_CHUNK_BYTES = 1024 * 1024;
const LINE_HEAD = /^\{"timestamp":"[^"]*",(?:"ordinal":\d+,)?"type":"(\w+)","payload":/;
/** An image part as Codex writes it. Inside text its quotes would be escaped, so text never matches. */
const IMAGE_PART = Buffer.from('{"type":"input_image",');
/** What the model reads where an image was. */
export const LEFT_OUT_IMAGE_NOTE =
  "[Takode left this image out to keep requests within the model API's size limit. View it again if you still need it.]";
/** The part that replaces an image's, up to its padding and closing brace. */
const NOTE_PART = Buffer.from(`{"type":"input_text","text":${JSON.stringify(LEFT_OUT_IMAGE_NOTE)}`);

/**
 * The size of the history Codex sends for the thread recorded in `path`.
 * Continues from an earlier measure of the same file. A rollout Codex has not
 * written yet is an empty history.
 */
export async function measureCodexContext(path: string, from?: CodexContextSize | null): Promise<CodexContextSize> {
  const resumed = from?.path === path ? from : null;
  const size: CodexContextSize = resumed ? { ...resumed } : { path, offset: 0, bytes: 0, images: 0 };
  const segments: Segment[] = resumed ? [{ path, start: resumed.offset, end: null }] : await historySegments(path);
  for (const segment of segments) {
    for await (const { line, end } of readLines(segment)) {
      if (segment.path === path) size.offset = end;
      const entry = historyEntry(line);
      if (!entry) continue;
      if (entry.replaces) {
        size.bytes = 0;
        size.images = 0;
      }
      size.bytes += entry.bytes;
      size.images += entry.images.length;
    }
  }
  return size;
}

/**
 * Replaces the oldest images of the thread's history with a note, in place,
 * until the rest fits `limits`, and returns how many were replaced. Codex reads
 * the change when it loads the thread again.
 *
 * Each note is padded to its image's length, because Codex addresses a rollout
 * by byte offset: from its database and from threads that were forked or
 * reverted from this one. The removed parts are kept, with their positions,
 * under `takode-left-out-images` in the Codex home.
 */
export async function leaveOutCodexImages(path: string, limits: CodexContextLimits): Promise<number> {
  let bytes = 0;
  let images: ImagePart[] = [];
  for (const segment of await historySegments(path)) {
    for await (const { line, at } of readLines(segment)) {
      const entry = historyEntry(line);
      if (!entry) continue;
      if (entry.replaces) {
        bytes = 0;
        images = [];
      }
      bytes += entry.bytes;
      // A compaction's line also holds what it replaced, so an image there may not be sent at all.
      if (entry.replaces) continue;
      for (const part of entry.images) {
        images.push({ path: segment.path, at: at + part.at, length: part.length });
      }
    }
  }

  const leftOut: ImagePart[] = [];
  let kept = images.length;
  for (const image of images) {
    if (bytes <= limits.maxBytes && (limits.maxImages === null || kept <= limits.maxImages)) break;
    leftOut.push(image);
    bytes -= image.length;
    kept--;
  }
  for (const file of new Set(leftOut.map((image) => image.path))) {
    await replaceImages(
      file,
      leftOut.filter((image) => image.path === file),
    );
  }
  return leftOut.length;
}

async function replaceImages(path: string, images: ImagePart[]): Promise<void> {
  const keepDir = join(codexHomeOf(path), "takode-left-out-images");
  await mkdir(keepDir, { recursive: true });
  const file = await open(path, "r+");
  try {
    for (const { at, length } of images) {
      if (length <= NOTE_PART.length) continue;
      const part = Buffer.alloc(length);
      await readFully(file, part, at);
      await appendFile(join(keepDir, basename(path)), JSON.stringify({ at, part: part.toString("latin1") }) + "\n");
      const padded = Buffer.alloc(length, " ");
      NOTE_PART.copy(padded);
      padded.write("}", length - 1);
      await file.write(padded, 0, length, at);
    }
  } finally {
    await file.close();
  }
}

/**
 * The files a thread's history is spread over, oldest first. A thread that was
 * reverted or forked starts a new file, which names the file and position its
 * earlier history ends at.
 */
async function historySegments(path: string): Promise<Segment[]> {
  const segments: Segment[] = [{ path, start: 0, end: null }];
  for (;;) {
    const base = await historyBase(segments[0].path);
    if (!base) return segments;
    const basePath = await findRollout(path, base.id);
    if (!basePath) throw new Error(`No rollout file ${base.id}, which ${segments[0].path} continues`);
    segments.unshift({ path: basePath, start: 0, end: base.end });
  }
}

async function historyBase(path: string): Promise<{ id: string; end: number } | null> {
  for await (const { line } of readLines({ path, start: 0, end: null })) {
    const base = JSON.parse(line.toString("utf8"))?.payload?.history_base;
    return typeof base?.thread_id === "string" && typeof base.end_byte_offset === "number"
      ? { id: base.thread_id, end: base.end_byte_offset }
      : null;
  }
  return null;
}

/** A rollout's file name ends with its ID; files are grouped by day under `sessions`. */
async function findRollout(relatedPath: string, id: string): Promise<string | null> {
  const sessions = join(codexHomeOf(relatedPath), "sessions");
  const entries = await readdir(sessions, { recursive: true });
  const found = entries.find((entry) => entry.endsWith(`${id}.jsonl`));
  return found ? join(sessions, found) : null;
}

/** `<codex home>/sessions/YYYY/MM/DD/rollout-….jsonl` */
function codexHomeOf(rolloutPath: string): string {
  return dirname(dirname(dirname(dirname(dirname(rolloutPath)))));
}

/** What a rollout line adds to the history: an item, or a compaction's replacement of all before it. */
function historyEntry(line: Buffer): { bytes: number; images: Part[]; replaces: boolean } | null {
  const head = LINE_HEAD.exec(line.subarray(0, 200).toString("latin1"));
  // The payload runs to the brace that closes the line; a comma follows it in the request.
  if (head?.[1] === "response_item") {
    return {
      bytes: line.length - head[0].length - notePadding(line),
      images: partsIn(line, IMAGE_PART),
      replaces: false,
    };
  }
  if (head?.[1] !== "compacted") return null;
  const history = Buffer.from(JSON.stringify(JSON.parse(line.toString("utf8")).payload?.replacement_history ?? []));
  return { bytes: history.length, images: partsIn(history, IMAGE_PART), replaces: true };
}

/** Padding after the notes in a line, which Codex drops when it reads the line. */
function notePadding(line: Buffer): number {
  return partsIn(line, NOTE_PART).reduce((sum, part) => sum + part.length - NOTE_PART.length - 1, 0);
}

/** The JSON objects in a line that start with `opening`, which must hold no brace of their own. */
function partsIn(line: Buffer, opening: Buffer): Part[] {
  const parts: Part[] = [];
  for (let at = line.indexOf(opening); at >= 0; at = line.indexOf(opening, at + 1)) {
    const end = line.indexOf("}", at);
    if (end < 0) break;
    parts.push({ at, length: end + 1 - at });
  }
  return parts;
}

/** The complete lines of a segment, each with where it starts and where the next one does. */
async function* readLines(segment: Segment): AsyncGenerator<{ line: Buffer; at: number; end: number }> {
  let file: FileHandle;
  try {
    file = await open(segment.path, "r");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  try {
    let at = segment.start;
    let position = segment.start;
    let pieces: Buffer[] = [];
    while (segment.end === null || position < segment.end) {
      const chunk = Buffer.alloc(Math.min(READ_CHUNK_BYTES, (segment.end ?? Infinity) - position));
      const { bytesRead } = await file.read(chunk, 0, chunk.length, position);
      if (bytesRead === 0) return;
      position += bytesRead;
      let rest = chunk.subarray(0, bytesRead);
      for (let newline = rest.indexOf(10); newline >= 0; newline = rest.indexOf(10)) {
        const line = Buffer.concat([...pieces, rest.subarray(0, newline)]);
        pieces = [];
        rest = rest.subarray(newline + 1);
        const end = at + line.length + 1;
        yield { line, at, end };
        at = end;
      }
      if (rest.length > 0) pieces.push(rest);
    }
  } finally {
    await file.close();
  }
}

async function readFully(file: FileHandle, buffer: Buffer, position: number): Promise<void> {
  for (let read = 0; read < buffer.length; ) {
    const { bytesRead } = await file.read(buffer, read, buffer.length - read, position + read);
    if (bytesRead === 0) throw new Error("The rollout ended inside an image");
    read += bytesRead;
  }
}
