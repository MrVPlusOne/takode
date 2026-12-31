/**
 * The store of files the user uploads: resuming after an interruption at whatever byte the server
 * has, never losing or overwriting a finished original, and leaving the disk room.
 */
import { mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { UploadRefusedError, UploadStore } from "./upload-store.js";

const GB = 2 ** 30;
let root: string;
let free: number;
let now: number;
let store: UploadStore;

const open = () => new UploadStore({ root, freeBytes: async () => free, now: () => now });
const film = (change: Partial<Parameters<UploadStore["start"]>[0]> = {}) => ({
  id: "aaaaaaaa-0001",
  name: "IMG_0042.MOV",
  size: 6,
  fingerprint: "one",
  ...change,
});
const bytes = (text: string) => new TextEncoder().encode(text);

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "uploads-"));
  free = 100 * GB;
  now = Date.now();
  store = open();
});

afterEach(async () => {
  for (const upload of await store.list()) await store.remove(upload.id);
  await rm(root, { recursive: true, force: true });
});

describe("UploadStore", () => {
  it("puts parts together under the file's own name, read-only, once it is whole", async () => {
    expect(await store.start(film())).toEqual({ received: 0, finished: false });
    expect(await store.append("aaaaaaaa-0001", 0, bytes("abcd"))).toEqual({ received: 4, finished: false });
    // Until then nobody can take the part for the film.
    expect((await store.get("aaaaaaaa-0001"))?.path).toBeUndefined();
    expect(await store.append("aaaaaaaa-0001", 4, bytes("ef"))).toEqual({ received: 6, finished: true });

    const { path } = (await store.get("aaaaaaaa-0001"))!;
    expect(path).toMatch(/\/\d{4}-\d\d-\d\d-aaaa0001\/IMG_0042\.MOV$/);
    expect(await readFile(path!, "utf-8")).toBe("abcdef");
    // The permission bits, not a failed write: a test run as root could write anyway.
    expect((await stat(path!)).mode & 0o222).toBe(0);
    expect((await stat(dirname(path!))).mode & 0o222).toBe(0);
  });

  it("goes on from what it has after a restart, and leaves out a part sent twice", async () => {
    await store.start(film());
    await store.append("aaaaaaaa-0001", 0, bytes("abc"));

    store = open();
    // The answer to the first part got lost, so the browser sends it again.
    expect(await store.append("aaaaaaaa-0001", 0, bytes("abc"))).toEqual({ received: 3, finished: false });
    expect(await store.start(film())).toEqual({ received: 3, finished: false });
    await store.append("aaaaaaaa-0001", 3, bytes("def"));
    expect(await readFile((await store.get("aaaaaaaa-0001"))!.path!, "utf-8")).toBe("abcdef");
  });

  it("starts over when the file picked again is another one, but never over a finished file", async () => {
    await store.start(film());
    await store.append("aaaaaaaa-0001", 0, bytes("abc"));
    // The iPhone converted the film anew: same name, other bytes.
    expect(await store.start(film({ size: 4, fingerprint: "two" }))).toEqual({ received: 0, finished: false });
    await store.append("aaaaaaaa-0001", 0, bytes("WXYZ"));

    await expect(store.start(film({ fingerprint: "three" }))).rejects.toThrow(UploadRefusedError);
    expect(await readFile((await store.get("aaaaaaaa-0001"))!.path!, "utf-8")).toBe("WXYZ");
  });

  it("refuses what would leave less than 10 GB free, also while a file is going up", async () => {
    free = 12 * GB;
    await expect(store.start(film({ size: 3 * GB }))).rejects.toMatchObject({ status: 507 });
    expect(await store.start(film())).toEqual({ received: 0, finished: false });
    free = 5 * GB;
    await expect(store.append("aaaaaaaa-0001", 0, bytes("abc"))).rejects.toThrow(/Not enough disk space/);
  });

  it("drops only unfinished uploads by itself, after 7 days without progress", async () => {
    await store.start(film({ size: 3 }));
    await store.append("aaaaaaaa-0001", 0, bytes("abc"));
    await store.start(film({ id: "aaaaaaaa-0002" }));
    await store.append("aaaaaaaa-0002", 0, bytes("abc"));
    now += 8 * 24 * 60 * 60 * 1000;
    expect((await store.list()).map(({ id }) => id)).toEqual(["aaaaaaaa-0001"]);
    expect((await readdir(root)).filter((name) => name.includes("aaaa0002"))).toEqual([]);

    // One that still moves is kept however long ago it began.
    await store.start(film({ id: "aaaaaaaa-0003" }));
    now += 8 * 24 * 60 * 60 * 1000;
    const partial = (await readdir(root)).find((name) => name.endsWith("aaaa0003.partial"))!;
    await utimes(join(root, partial), now / 1000, now / 1000);
    expect((await store.list()).map(({ id }) => id)).toContain("aaaaaaaa-0003");
  });

  it("keeps a file a message carries when it is taken out of a draft", async () => {
    await store.start(film({ size: 0 }));
    await store.setSession("aaaaaaaa-0001", "session-1");
    await store.removeUnsent("aaaaaaaa-0001");
    expect(await store.get("aaaaaaaa-0001")).toMatchObject({ sessionId: "session-1", finished: true });

    // Taken back into the composer, it is the draft's again.
    await store.setSession("aaaaaaaa-0001", null);
    await store.removeUnsent("aaaaaaaa-0001");
    expect(await store.get("aaaaaaaa-0001")).toBeNull();
  });

  it("keeps names readable and inside the upload's folder", async () => {
    const names: Array<[string, string]> = [
      ["../../etc/passwd", "passwd"],
      ["春节 视频 (1).mov", "春节 视频 (1).mov"],
      ["a>b\n.mp4", "a_b_.mp4"],
      ["..", "file"],
      [`${"长".repeat(200)}.mp4`, `${"长".repeat(65)}.mp4`],
    ];
    for (const [index, [given, kept]] of names.entries()) {
      const id = `aaaaaaaa-1${index}00`;
      await store.start(film({ id, name: given, size: 0 }));
      const { path } = (await store.get(id))!;
      expect(path!.slice(dirname(path!).length + 1)).toBe(kept);
    }
  });

  it("lists the other uploads when one record is unreadable", async () => {
    await store.start(film({ size: 0 }));
    await writeFile(join(root, "2026-01-01-broken00.json"), "{");
    store = open();
    expect((await store.list()).map(({ id }) => id)).toEqual(["aaaaaaaa-0001"]);
  });
});
