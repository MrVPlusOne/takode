import { HOST_PART_BYTES, type FilePart, type HostResponse } from "../../shared/host-protocol.js";
import { unpackPart } from "./file-parts.js";
import { HostTimeoutError, HostUnavailableError } from "./host-link-errors.js";
import type { HostLinkManager } from "./host-link-manager.js";

/** Parts on their way to or from one host at once, on a link that keeps up. */
const MAX_LANES = 4;
/** A part slower than this means the link is saturated, so fewer go at once. */
const SLOW_PART_MS = 3_000;
const PART_TIMEOUT_MS = 120_000;
/** How long a read waits for a host whose link dropped. */
const RECONNECT_MS = 2 * 60_000;
const RETRY_MS = 1_000;

/** Whether a request failed because of the link rather than the file, so asking again may work. */
export function isLinkTrouble(error: unknown): boolean {
  return error instanceof HostUnavailableError || error instanceof HostTimeoutError;
}

/** The parts under way with one host. */
interface Lanes {
  limit: number;
  busy: number;
  waiting: (() => void)[];
}

/**
 * Files and command output on hosts, read and written in parts of at most
 * HOST_PART_BYTES. Every reader and writer of a host shares its few lanes, so
 * however much is copied at once, only a little is ever on the host link, and
 * heartbeats, sessions and small requests keep getting through.
 */
export class HostFiles {
  private readonly lanes = new Map<string, Lanes>();

  constructor(private readonly links: Pick<HostLinkManager, "request">) {}

  info(hostId: string, path: string): Promise<Extract<HostResponse, { kind: "file_info" }>> {
    return this.links.request(hostId, { kind: "file_info", path }, PART_TIMEOUT_MS);
  }

  /** One part of a file, still packed. */
  readPart(hostId: string, path: string, offset: number, length: number): Promise<FilePart & { size: number }> {
    return this.inLane(hostId, () =>
      this.links.request(hostId, { kind: "file_read", path, offset, length }, PART_TIMEOUT_MS),
    );
  }

  async writePart(hostId: string, path: string, offset: number, part: FilePart): Promise<void> {
    await this.inLane(hostId, () =>
      this.links.request(hostId, { kind: "file_write", path, offset, ...part }, PART_TIMEOUT_MS),
    );
  }

  /** Put a completely written file in place; checking a large one takes a while. */
  async finish(
    hostId: string,
    file: { part: string; path: string; size: number; sha256: string; mode?: number },
  ): Promise<string> {
    return (await this.links.request(hostId, { kind: "file_finish", ...file }, 30 * 60_000)).path;
  }

  /**
   * `length` bytes of a host's file from `offset`, in order. Only a few parts
   * ahead of the reader are fetched, and a link that drops is waited for.
   */
  async *read(hostId: string, path: string, offset: number, length: number): AsyncGenerator<Buffer> {
    const end = offset + length;
    const ahead: Promise<Buffer>[] = [];
    let next = offset;
    for (;;) {
      for (; next < end && ahead.length < MAX_LANES; next += HOST_PART_BYTES) {
        const part = this.readThroughDrops(hostId, path, next, Math.min(HOST_PART_BYTES, end - next));
        part.catch(() => {}); // reported when its turn comes, or not at all when the reader left
        ahead.push(part);
      }
      const part = await ahead.shift();
      if (!part) return;
      yield part;
    }
  }

  /** Up to `maxBytes` of a file. */
  async readFile(hostId: string, path: string, maxBytes = Number.POSITIVE_INFINITY): Promise<Buffer> {
    const first = await this.readPart(hostId, path, 0, Math.min(HOST_PART_BYTES, maxBytes));
    const chunks = [await unpackPart(first)];
    const length = Math.min(first.size, maxBytes);
    const got = chunks[0]!.length;
    if (got < length) for await (const chunk of this.read(hostId, path, got, length - got)) chunks.push(chunk);
    return Buffer.concat(chunks);
  }

  private async readThroughDrops(hostId: string, path: string, offset: number, length: number): Promise<Buffer> {
    const deadline = Date.now() + RECONNECT_MS;
    for (;;) {
      try {
        const data = await unpackPart(await this.readPart(hostId, path, offset, length));
        if (data.length < length) throw new Error(`${path} became shorter while it was read`);
        return data;
      } catch (error) {
        if (!isLinkTrouble(error) || Date.now() > deadline) throw error;
        await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
      }
    }
  }

  private async inLane<T>(hostId: string, run: () => Promise<T>): Promise<T> {
    let lanes = this.lanes.get(hostId);
    if (!lanes) this.lanes.set(hostId, (lanes = { limit: MAX_LANES, busy: 0, waiting: [] }));
    if (lanes.busy >= lanes.limit) await new Promise<void>((resolve) => lanes.waiting.push(resolve));
    else lanes.busy++;
    const started = Date.now();
    try {
      return await run();
    } finally {
      lanes.limit =
        Date.now() - started > SLOW_PART_MS ? Math.max(1, lanes.limit - 1) : Math.min(MAX_LANES, lanes.limit + 1);
      lanes.busy--;
      while (lanes.busy < lanes.limit && lanes.waiting.length > 0) {
        lanes.busy++;
        lanes.waiting.shift()!();
      }
    }
  }
}
