import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performFileRequest } from "./file-parts.js";

/** The machine's side of `takode cp`; whole copies are covered by its own tests. */
describe("file parts", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "file-parts-"));
  });

  afterEach(() => rm(dir, { recursive: true, force: true }));

  // Checking a large file takes a while. When the link drops meanwhile, the request comes again
  // while the first is still at work, or after it was done: each time the file is in place.
  it("finishes a file once however often it is asked to", async () => {
    const data = Buffer.alloc(5_000_000, "x");
    await writeFile(join(dir, "part"), data, { mode: 0o600 });
    const finish = () =>
      performFileRequest({
        kind: "file_finish",
        part: join(dir, "part"),
        path: join(dir, "file"),
        size: data.length,
        sha256: createHash("sha256").update(data).digest("hex"),
        mode: 0o640,
      });
    const placed = { kind: "file_finish", path: join(dir, "file") };
    expect(await Promise.all([finish(), finish()])).toEqual([placed, placed]);
    expect(await finish()).toEqual(placed);
    expect(await readdir(dir)).toEqual(["file"]);
    expect((await readFile(join(dir, "file"))).equals(data)).toBe(true);
    expect((await stat(join(dir, "file"))).mode & 0o777).toBe(0o640);
  });
});
