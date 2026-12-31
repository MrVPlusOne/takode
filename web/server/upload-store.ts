import { appendFile, chmod, mkdir, readdir, readFile, rename, rm, stat, statfs, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import {
  MAX_UPLOAD_PART_BYTES,
  UPLOAD_ID_PATTERN,
  type StoredUpload,
  type UploadProgress,
  type UploadStart,
} from "../shared/uploads.js";

/** An upload never takes the disk below this: a full disk stops every write on it, Takode's own included. */
const RESERVED_FREE_BYTES = 10 * 2 ** 30;
/** A part-uploaded file nobody went on with is dropped after this long. Finished ones never are. */
const UNFINISHED_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
const README = `Files the user uploaded in Takode: their own originals, often the only copy here.
Never change, move or delete them. Work on a copy. Only the user deletes them, in Settings > Sessions > Uploaded Files.
`;

/** A refusal the browser shows to the user; trying the same again won't help. */
export class UploadRefusedError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 | 507 = 400,
  ) {
    super(message);
  }
}

/** Kept beside the folder that holds the file, as `<folder>.json`. */
interface UploadRecord {
  id: string;
  /** `<date>-<id>`, under the store's root. */
  folder: string;
  name: string;
  size: number;
  fingerprint: string;
  createdAt: number;
  finishedAt?: number;
  /** The session whose message carries it, from when the message was sent. */
  sessionId?: string;
}

/**
 * The files the user uploaded: `<root>/<date>-<id>/<its own name>`, a record beside each folder.
 *
 * A file grows as `<date>-<id>.partial` and gets its name only when it is whole, so no one takes a
 * part for the film. How much is there is the partial file's size: after any interruption, a crash included, the
 * browser asks and goes on from that byte. A finished file and its folder are made read-only, so an
 * agent's script can't overwrite or delete the user's original by accident.
 */
export class UploadStore {
  private readonly records = new Map<string, UploadRecord>();
  private loaded: Promise<void> | null = null;
  private readonly busy = new Map<string, Promise<unknown>>();
  readonly root: string;

  constructor(
    private readonly options: { root?: string; freeBytes?: (path: string) => Promise<number>; now?: () => number } = {},
  ) {
    this.root = options.root ?? join(homedir(), ".companion", "uploads");
  }

  /** Starts an upload, or says how much of it is already here when the same file is picked again. */
  async start(input: UploadStart): Promise<UploadProgress> {
    if (!UPLOAD_ID_PATTERN.test(input.id)) throw new UploadRefusedError("Invalid upload.");
    if (!Number.isSafeInteger(input.size) || input.size < 0) throw new UploadRefusedError("Invalid file size.");
    await this.load();
    await this.dropAbandoned();
    return this.inTurn(input.id, async () => {
      const known = this.records.get(input.id);
      const name = safeFileName(input.name);
      const same = known?.size === input.size && known.fingerprint === input.fingerprint;
      if (known && same) {
        const received = await this.received(known);
        await this.checkRoom(input.size - received);
        return known.finishedAt || input.size > received ? progress(known, received) : this.finish(known);
      }
      if (known?.finishedAt) throw new UploadRefusedError("This file is already uploaded.", 409);
      await this.checkRoom(input.size);
      // Another file under the same id: the iPhone converts a film anew each time it is picked.
      if (known) await this.discard(known);
      const createdAt = known?.createdAt ?? this.now();
      const record: UploadRecord = {
        id: input.id,
        folder: `${localDay(createdAt)}-${input.id.replaceAll("-", "").slice(-8)}`,
        name,
        size: input.size,
        fingerprint: input.fingerprint,
        createdAt,
        ...(known?.sessionId ? { sessionId: known.sessionId } : {}),
      };
      await mkdir(this.folder(record), { recursive: true });
      await writeFile(join(this.root, "README.txt"), README);
      await writeFile(this.partialPath(record), "");
      await this.save(record);
      return record.size === 0 ? this.finish(record) : progress(record, 0);
    });
  }

  /**
   * Adds a part that begins at byte `offset`. A part that doesn't continue the file (sent twice, or
   * by two tabs) is left out; the answer says where to go on.
   */
  async append(id: string, offset: number, part: Uint8Array): Promise<UploadProgress> {
    if (part.byteLength > MAX_UPLOAD_PART_BYTES) throw new UploadRefusedError("This part is too large.");
    return this.inTurn(id, async () => {
      const record = await this.require(id);
      const received = await this.received(record);
      if (record.finishedAt || offset !== received) return progress(record, received);
      if (received + part.byteLength > record.size) {
        throw new UploadRefusedError("The file changed while it was uploading. Attach it again.");
      }
      await this.checkRoom(record.size - received);
      await appendFile(this.partialPath(record), part);
      const now = received + part.byteLength;
      return now === record.size ? this.finish(record) : progress(record, now);
    });
  }

  async get(id: string): Promise<StoredUpload | null> {
    await this.load();
    const record = this.records.get(id);
    return record ? this.stored(record) : null;
  }

  /** Every upload that is still here, newest first. */
  async list(): Promise<StoredUpload[]> {
    await this.load();
    await this.dropAbandoned();
    const uploads: StoredUpload[] = [];
    for (const record of [...this.records.values()].sort((a, b) => b.createdAt - a.createdAt)) {
      const upload = await this.stored(record);
      if (upload) uploads.push(upload);
    }
    return uploads;
  }

  /**
   * Notes the session whose message carries the file, or null for a message taken back. While it has
   * one, taking the file out of a draft keeps it.
   */
  async setSession(id: string, sessionId: string | null): Promise<void> {
    await this.inTurn(id, async () => {
      const { sessionId: _before, ...record } = await this.require(id);
      await this.save({ ...record, ...(sessionId ? { sessionId } : {}) });
    });
  }

  /** The user took the file out of a draft: it goes, unless a message carries it. */
  async removeUnsent(id: string): Promise<void> {
    await this.load();
    await this.inTurn(id, async () => {
      const record = this.records.get(id);
      if (record && !record.sessionId) await this.discard(record);
    });
  }

  /** Deletes an upload for good, the original included. Only the user asks for this, in Settings. */
  async remove(id: string): Promise<void> {
    await this.inTurn(id, async () => this.discard(await this.require(id)));
  }

  freeBytes(): Promise<number> {
    return (this.options.freeBytes ?? readFreeBytes)(this.root);
  }

  /** Whether a path names an uploaded file: those are on this machine whichever machine a session runs on. */
  contains(path: string): boolean {
    return resolve(path).startsWith(this.root + sep);
  }

  private async checkRoom(bytes: number): Promise<void> {
    if (bytes <= 0) return;
    const room = (await this.freeBytes()) - RESERVED_FREE_BYTES;
    if (bytes <= room) return;
    const gb = (value: number) => (Math.max(0, value) / 2 ** 30).toFixed(1);
    throw new UploadRefusedError(
      `Not enough disk space: this needs ${gb(bytes)} GB, and ${gb(room)} GB can be used (Takode keeps 10 GB free).`,
      507,
    );
  }

  private async finish(record: UploadRecord): Promise<UploadProgress> {
    const path = this.path(record);
    await rename(this.partialPath(record), path);
    await chmod(path, 0o444);
    await chmod(this.folder(record), 0o555);
    await this.save({ ...record, finishedAt: this.now() });
    return { received: record.size, finished: true };
  }

  private async stored(record: UploadRecord): Promise<StoredUpload | null> {
    const received = await this.received(record);
    // Deleted by hand.
    if (record.finishedAt && received === 0 && record.size > 0) return null;
    return {
      id: record.id,
      name: record.name,
      size: record.size,
      createdAt: record.createdAt,
      ...progress(record, received),
      ...(record.finishedAt ? { path: this.path(record) } : {}),
      ...(record.sessionId ? { sessionId: record.sessionId } : {}),
    };
  }

  private async received(record: UploadRecord): Promise<number> {
    return (await statOrNull(record.finishedAt ? this.path(record) : this.partialPath(record)))?.size ?? 0;
  }

  private async dropAbandoned(): Promise<void> {
    for (const record of [...this.records.values()]) {
      if (record.finishedAt) continue;
      await this.inTurn(record.id, async () => {
        const current = this.records.get(record.id);
        if (!current || current.finishedAt) return;
        const touched = (await statOrNull(this.partialPath(current)))?.mtimeMs ?? current.createdAt;
        if (this.now() - touched > UNFINISHED_KEEP_MS) await this.discard(current);
      });
    }
  }

  private async discard(record: UploadRecord): Promise<void> {
    // Read-only since it finished, which stops deletion too.
    await chmod(this.folder(record), 0o755).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    await rm(this.folder(record), { recursive: true, force: true });
    await rm(this.partialPath(record), { force: true });
    await rm(this.recordPath(record), { force: true });
    this.records.delete(record.id);
  }

  private async require(id: string): Promise<UploadRecord> {
    await this.load();
    const record = this.records.get(id);
    if (!record) throw new UploadRefusedError("This upload was removed. Attach the file again.", 404);
    return record;
  }

  private load(): Promise<void> {
    return (this.loaded ??= this.readRecords());
  }

  private async readRecords(): Promise<void> {
    const names = await readdir(this.root).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      try {
        const record = JSON.parse(await readFile(join(this.root, name), "utf-8")) as UploadRecord;
        this.records.set(record.id, record);
      } catch (error) {
        console.error(`[uploads] Unreadable record ${name}; its file is kept but not listed:`, error);
      }
    }
  }

  private async save(record: UploadRecord): Promise<void> {
    const path = this.recordPath(record);
    await writeFile(`${path}.tmp`, JSON.stringify(record));
    await rename(`${path}.tmp`, path);
    this.records.set(record.id, record);
  }

  private folder(record: UploadRecord): string {
    return join(this.root, record.folder);
  }

  private path(record: UploadRecord): string {
    return join(this.folder(record), record.name);
  }

  private partialPath(record: UploadRecord): string {
    return `${this.folder(record)}.partial`;
  }

  private recordPath(record: UploadRecord): string {
    return `${this.folder(record)}.json`;
  }

  /** One change to an upload at a time. */
  private inTurn<T>(id: string, work: () => Promise<T>): Promise<T> {
    const turn = (this.busy.get(id) ?? Promise.resolve()).then(work, work);
    const settled = turn.catch(() => {});
    this.busy.set(id, settled);
    void settled.then(() => {
      if (this.busy.get(id) === settled) this.busy.delete(id);
    });
    return turn;
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }
}

let shared: UploadStore | null = null;

/** The server's uploads, under its own `~/.companion`. */
export function uploadStore(): UploadStore {
  return (shared ??= new UploadStore());
}

export function setUploadStoreForTest(store: UploadStore | null): void {
  shared = store;
}

function progress(record: UploadRecord, received: number): UploadProgress {
  return { received, finished: record.finishedAt !== undefined };
}

/** The name the user knows the file by, without what would leave its folder or break a link to it. */
function safeFileName(name: string): string {
  const base = name.split(/[/\\]/).pop() ?? "";
  const cleaned = [
    ...base
      .replace(/[\u0000-\u001f\u007f<>]/g, "_")
      .trim()
      .replace(/^\.+/, ""),
  ];
  const dot = cleaned.lastIndexOf(".");
  const extension = dot > 0 && cleaned.length - dot <= 12 ? cleaned.slice(dot) : [];
  const stem = cleaned.slice(0, cleaned.length - extension.length);
  // File systems count bytes: 255 at most, and a character can take four.
  while (Buffer.byteLength(stem.join("") + extension.join("")) > 200) stem.pop();
  return stem.join("") + extension.join("") || "file";
}

async function readFreeBytes(root: string): Promise<number> {
  await mkdir(root, { recursive: true });
  const disk = await statfs(root);
  return disk.bavail * disk.bsize;
}

/** The day as `2026-12-30`, in the server's time zone. */
function localDay(at: number): string {
  return new Date(at).toLocaleDateString("sv-SE");
}

function statOrNull(path: string) {
  return stat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
}
