import { mkdir, readdir, stat, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { CommandOutputEnds, HostRequest, HostResponse } from "../../shared/host-protocol.js";
import {
  CommandLog,
  EXEC_EXCERPT_BYTES,
  locateLines,
  locateTail,
  logSize,
  readLogEnds,
  shortLogEnds,
  type LogEnds,
} from "./command-log.js";

/** Output is written to its file after this long even when short, so what a running command wrote survives its node. */
const SPILL_AFTER_MS = 2_000;
/** Output nobody can have use for any more is deleted: this old, or beyond this much in all, oldest first. */
const KEEP_MS = 7 * 24 * 60 * 60_000;
const KEEP_BYTES = 2 * 1024 * 1024 * 1024;
const SWEEP_EVERY_MS = 10 * 60_000;
/** Output kept in memory from each end when the file cannot be written. */
const LATEST_BYTES = EXEC_EXCERPT_BYTES / 2;
const PROC_ID = /^[\w-]+$/;

/**
 * The output of the commands this machine runs for the coordinator
 * (`keepOutput`), one file per command that wrote more than an excerpt, under
 * `~/.companion/exec-output`. The coordinator gets the two ends of each and
 * asks for the rest when someone wants it.
 */
export class KeptOutputs {
  private readonly live = new Map<string, KeptOutput>();
  private lastSweepAt = 0;

  constructor(
    private readonly log: (message: string) => void,
    private readonly dir = join(homedir(), ".companion", "exec-output"),
  ) {}

  open(procId: string): KeptOutput {
    const output = new KeptOutput(this.path(procId), () => this.sweep());
    this.live.set(procId, output);
    return output;
  }

  /** The command stopped writing: what the coordinator keeps of its output. */
  async close(procId: string): Promise<CommandOutputEnds> {
    const output = this.live.get(procId)!;
    const ends = await output.close();
    this.live.delete(procId);
    return packEnds(ends, output.total);
  }

  /** Answer the coordinator's `command_output`. */
  async locate(
    request: Extract<HostRequest, { kind: "command_output" }>,
  ): Promise<Extract<HostResponse, { kind: "command_output" }>> {
    const path = this.path(request.procId);
    const live = this.live.get(request.procId);
    await live?.spill();
    if (!live?.failed && !(await exists(path))) return { kind: "command_output", output: null };
    if (live?.failed) {
      // Only what memory has; there is no file to read more from.
      const ends = request.ends && { ends: packEnds(live.endsInMemory(), live.total) };
      return { kind: "command_output", output: ends ? { path, total: 0, offset: 0, length: 0, ...ends } : null };
    }
    const total = await logSize(path);
    const range = request.lines
      ? await locateLines(path, ...request.lines)
      : request.tail
        ? await locateTail(path, request.tail)
        : { offset: 0, length: total };
    const ends = request.ends ? { ends: packEnds(await readLogEnds(path), live?.total ?? total) } : {};
    return { kind: "command_output", output: { path, total, ...range, ...ends } };
  }

  private path(procId: string): string {
    if (!PROC_ID.test(procId)) throw new Error(`Not a process id: ${procId}`);
    return join(this.dir, `${procId}.log`);
  }

  /** Make room before a new file: create the folder and delete output past its time or the size limit. */
  private async sweep(): Promise<void> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const now = Date.now();
    if (now - this.lastSweepAt < SWEEP_EVERY_MS) return;
    this.lastSweepAt = now;
    const files: { path: string; size: number; mtimeMs: number }[] = [];
    for (const name of await readdir(this.dir)) {
      if (!name.endsWith(".log") || this.live.has(name.slice(0, -".log".length))) continue;
      const path = join(this.dir, name);
      const info = await stat(path).catch(() => null);
      if (info) files.push({ path, size: info.size, mtimeMs: info.mtimeMs });
    }
    let kept = 0;
    for (const file of files.sort((a, b) => b.mtimeMs - a.mtimeMs)) {
      kept += file.size;
      if (kept <= KEEP_BYTES && now - file.mtimeMs < KEEP_MS) continue;
      await unlink(file.path).catch((error) => this.log(`Could not delete old command output ${file.path}: ${error}`));
    }
  }
}

/** One command's output: in memory while short and new, then in its file. */
export class KeptOutput {
  total = 0;
  private chunks: Buffer[] = [];
  private log: CommandLog | null = null;
  private spillTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * The start of the output and its latest bytes, kept in memory too: a
   * machine that cannot write to its disk is one whose output is wanted.
   */
  private readonly start = Buffer.alloc(EXEC_EXCERPT_BYTES);
  private startBytes = 0;
  private latest: Buffer = Buffer.alloc(0);

  constructor(
    private readonly path: string,
    /** Gets the folder ready for a new file. */
    private readonly prepare: () => Promise<void>,
  ) {}

  write(chunk: Buffer): void {
    this.total += chunk.length;
    this.startBytes += chunk.copy(this.start, this.startBytes);
    this.latest = Buffer.concat([this.latest, chunk.subarray(-LATEST_BYTES)]);
    if (this.latest.length > LATEST_BYTES) this.latest = Buffer.from(this.latest.subarray(-LATEST_BYTES));
    if (this.log) {
      this.log.write(chunk);
      return;
    }
    this.chunks.push(chunk);
    if (this.total > EXEC_EXCERPT_BYTES) void this.spill();
    else this.spillTimer ??= setTimeout(() => void this.spill(), SPILL_AFTER_MS);
  }

  /** Have everything written so far in the file. */
  async spill(): Promise<void> {
    this.stopTimer();
    if (this.total === 0) return;
    if (!this.log) {
      this.log = new CommandLog(this.path, 0, 0, this.prepare());
      for (const chunk of this.chunks) this.log.write(chunk);
      this.chunks = [];
    }
    await this.log.flush();
  }

  async close(): Promise<LogEnds> {
    this.stopTimer();
    if (!this.log) return shortLogEnds(Buffer.concat(this.chunks));
    await this.log.close();
    const ends = this.failed ? null : await readLogEnds(this.path).catch(() => null);
    // The coordinator gets all of it, or all that is left of it.
    if (!ends || ends.head.length === ends.bytes) await unlink(this.path).catch(() => {});
    return ends ?? this.endsInMemory();
  }

  /** Whether the output could not be written to its file. */
  get failed(): boolean {
    return Boolean(this.log?.error);
  }

  /** The output as memory has it: all of it when short, else its ends around a note of what was lost. */
  endsInMemory(): LogEnds {
    const start = this.start.subarray(0, this.startBytes);
    if (this.total <= this.startBytes) return shortLogEnds(Buffer.from(start));
    const head = start.subarray(0, LATEST_BYTES);
    const lost = this.total - head.length - this.latest.length;
    const reason = this.log?.error ?? "its file could not be read";
    const note = `\n[... ${lost} bytes of output lost: this machine could not store them: ${reason} ...]\n`;
    return shortLogEnds(Buffer.concat([head, Buffer.from(note), this.latest]));
  }

  private stopTimer(): void {
    if (this.spillTimer) clearTimeout(this.spillTimer);
    this.spillTimer = null;
  }
}

function packEnds(ends: LogEnds, total: number): CommandOutputEnds {
  return {
    total,
    bytes: ends.bytes,
    lines: ends.lines,
    head: ends.head.toString("base64"),
    tail: ends.tail.toString("base64"),
  };
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}
