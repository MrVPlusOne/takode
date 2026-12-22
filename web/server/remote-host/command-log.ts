import { appendFile, open, stat } from "node:fs/promises";
import { fileChunks } from "./file-chunks.js";

/** Output kept from the start of a command; past it only the last LOG_TAIL_BYTES are kept. */
const LOG_HEAD_BYTES = 100 * 1024 * 1024;
const LOG_TAIL_BYTES = 4 * 1024 * 1024;
const LOG_FLUSH_MS = 200;
/** Output shown by default: this much from both ends of longer output. */
export const EXEC_EXCERPT_BYTES = 20_000;
/** The last lines of a log are looked for in this much of its end. */
const TAIL_READ_BYTES = 256 * 1024;

/**
 * A command's output log, appended in batches. Past LOG_HEAD_BYTES it keeps
 * only the newest LOG_TAIL_BYTES in memory and writes them, after a note of
 * what was left out, when the command ends: long output keeps both ends.
 */
export class CommandLog {
  private pending: Buffer[] = [];
  private tail: Buffer[] = [];
  private tailBytes = 0;
  private omitted = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private chain: Promise<void>;
  /** Why output could not be written, when it could not. */
  error: string | null = null;

  constructor(
    readonly path: string,
    /** Bytes already in the file. */
    private headBytes = 0,
    /** Bytes the command has produced. */
    public total = headBytes,
    /** What the first write waits for, such as the log's folder. */
    ready: Promise<void> = Promise.resolve(),
  ) {
    this.chain = ready;
  }

  write(chunk: Buffer): void {
    this.total += chunk.length;
    const room = Math.max(0, LOG_HEAD_BYTES - this.headBytes);
    if (room > 0) {
      const head = chunk.subarray(0, room);
      this.pending.push(head);
      this.headBytes += head.length;
      chunk = chunk.subarray(head.length);
      this.timer ??= setTimeout(() => void this.flush(), LOG_FLUSH_MS);
    }
    if (chunk.length === 0) return;
    this.tail.push(chunk);
    this.tailBytes += chunk.length;
    while (this.tail.length > 1 && this.tailBytes - this.tail[0]!.length >= LOG_TAIL_BYTES) {
      const dropped = this.tail.shift()!;
      this.tailBytes -= dropped.length;
      this.omitted += dropped.length;
    }
  }

  /** Write what is waiting; resolves once it is in the file. */
  flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.pending.length > 0) {
      const data = Buffer.concat(this.pending);
      this.pending = [];
      this.append(data);
    }
    return this.chain;
  }

  /** The command ended: write everything, including the kept tail of over-long output. */
  close(): Promise<void> {
    void this.flush();
    if (this.tail.length > 0) {
      const note = this.omitted > 0 ? `\n[... ${this.omitted} bytes of output omitted ...]\n` : "";
      this.append(Buffer.concat([Buffer.from(note), ...this.tail]));
      this.tail = [];
    }
    return this.chain;
  }

  private append(data: Buffer): void {
    this.chain = this.chain
      .then(() => appendFile(this.path, data))
      .catch((error) => {
        if (this.error) return; // said already
        this.error = error instanceof Error ? error.message : String(error);
        console.error(`[command-log] Could not write ${this.path}:`, error);
      });
  }
}

/** The two ends of a log, about EXEC_EXCERPT_BYTES together; a short log is all `head`. */
export interface LogEnds {
  bytes: number;
  lines: number;
  head: Buffer;
  tail: Buffer;
}

export async function logSize(path: string): Promise<number> {
  return stat(path).then(
    (info) => info.size,
    () => 0,
  );
}

/** The ends of a log file, cut at line breaks where there are any. */
export async function readLogEnds(path: string): Promise<LogEnds> {
  const bytes = await logSize(path);
  if (bytes <= EXEC_EXCERPT_BYTES) return shortLogEnds(bytes === 0 ? Buffer.alloc(0) : await readRange(path, 0, bytes));
  const half = EXEC_EXCERPT_BYTES / 2;
  const head = await readRange(path, 0, half);
  const tail = await readRange(path, bytes - half, bytes);
  const headCut = head.lastIndexOf(0x0a);
  const tailCut = tail.indexOf(0x0a);
  const lines = await countLines(path);
  if (headCut === -1 || tailCut === -1)
    return { bytes, lines, head: wholeCharacters(head), tail: wholeCharacters(tail) };
  return { bytes, lines, head: head.subarray(0, headCut + 1), tail: tail.subarray(tailCut + 1) };
}

/** The ends of output short enough to be shown whole. */
export function shortLogEnds(output: Buffer): LogEnds {
  return { bytes: output.length, lines: countOutputLines(output), head: output, tail: Buffer.alloc(0) };
}

/**
 * The ends as shown for command `id`: all of a short log, else both ends with
 * a note naming exactly what was left out and the commands that show it.
 */
export function describeLogEnds(ends: LogEnds, id: string): string {
  const head = ends.head.toString("utf-8");
  const tail = ends.tail.toString("utf-8");
  if (ends.head.length === ends.bytes) return head;
  const all = `all of it: \`takode exec logs ${id}\` (for long output, save it to a file: \`takode exec logs ${id} > ${id}.log\`)`;
  if (!head.endsWith("\n")) {
    const from = ends.head.length + 1;
    const to = ends.bytes - ends.tail.length;
    return `${head}\n[... bytes ${from}-${to} not shown; just those: \`takode exec logs ${id} --bytes ${from}-${to}\`; ${all}. To copy a file from another machine, use \`takode cp\` ...]\n${tail}`;
  }
  const from = countOutputLines(ends.head) + 1;
  const to = ends.lines - countOutputLines(ends.tail);
  return `${head}[... lines ${from}-${to} not shown; just those: \`takode exec logs ${id} --lines ${from}-${to}\`; ${all} ...]\n${tail}`;
}

/** A part of a log file: `length` bytes from `offset`. */
export interface LogRange {
  offset: number;
  length: number;
}

/** Where lines `from` to `to` (1-based, inclusive) of a log are. */
export async function locateLines(path: string, from: number, to: number): Promise<LogRange> {
  let line = 1;
  let position = 0;
  let start = from === 1 ? 0 : null;
  for await (const chunk of fileChunks(path)) {
    for (let index = chunk.indexOf(0x0a); index !== -1; index = chunk.indexOf(0x0a, index + 1)) {
      line++;
      if (line === from) start = position + index + 1;
      if (line === to + 1) return { offset: start!, length: position + index + 1 - start! };
    }
    position += chunk.length;
  }
  return start === null ? { offset: position, length: 0 } : { offset: start, length: position - start };
}

/** Where the last `count` lines of a log are, among its last TAIL_READ_BYTES. */
export async function locateTail(path: string, count: number): Promise<LogRange> {
  const bytes = await logSize(path);
  const start = Math.max(0, bytes - TAIL_READ_BYTES);
  const end = start === bytes ? Buffer.alloc(0) : await readRange(path, start, bytes);
  let cut = end.at(-1) === 0x0a ? end.length - 1 : end.length;
  for (let line = 0; line < Math.max(1, count); line++) {
    cut = cut <= 0 ? -1 : end.lastIndexOf(0x0a, cut - 1);
    if (cut === -1) break;
  }
  return { offset: start + cut + 1, length: end.length - cut - 1 };
}

/** Bytes `start` to `end` (exclusive) of a file, fewer when it ends before. */
export async function readRange(path: string, start: number, end: number): Promise<Buffer> {
  const handle = await open(path, "r");
  try {
    const buffer = Buffer.alloc(end - start);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** Lines in a piece of output, counting a last line without a line break. */
function countOutputLines(output: Buffer): number {
  if (output.length === 0) return 0;
  return countNewlines(output) + (output.at(-1) === 0x0a ? 0 : 1);
}

function countNewlines(bytes: Buffer): number {
  let count = 0;
  for (let index = bytes.indexOf(0x0a); index !== -1; index = bytes.indexOf(0x0a, index + 1)) count++;
  return count;
}

/** Lines in the file, counting a last line without a line break. */
async function countLines(path: string): Promise<number> {
  let count = 0;
  let last = 0x0a;
  for await (const chunk of fileChunks(path)) {
    count += countNewlines(chunk);
    last = chunk[chunk.length - 1] ?? last;
  }
  return last === 0x0a ? count : count + 1;
}

/** `bytes` without a character cut in half at either end, so it decodes cleanly. */
function wholeCharacters(bytes: Buffer): Buffer {
  let start = 0;
  while (start < 4 && start < bytes.length && (bytes[start]! & 0xc0) === 0x80) start++;
  let lead = bytes.length - 1;
  while (lead > bytes.length - 4 && lead > start && (bytes[lead]! & 0xc0) === 0x80) lead--;
  const first = bytes[lead] ?? 0;
  const width = first >= 0xf0 ? 4 : first >= 0xe0 ? 3 : first >= 0xc0 ? 2 : 1;
  return bytes.subarray(start, lead + width > bytes.length ? lead : bytes.length);
}
