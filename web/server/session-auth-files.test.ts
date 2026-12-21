import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { removeSessionAuthFiles } from "./session-auth-files.js";

// Lets a test make deleting one named file fail, as another server racing to delete it would.
const failingUnlinks = new Set<string>();
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    unlink: async (path: string) => {
      if (failingUnlinks.has(path.split("/").pop()!)) throw new Error("ENOENT: no such file or directory");
      return actual.unlink(path);
    },
  };
});

const roots: string[] = [];
afterEach(() => {
  failingUnlinks.clear();
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function homeWithFiles(files: Record<string, string>): { home: string; dir: string } {
  const home = mkdtempSync(join(tmpdir(), "session-auth-files-"));
  roots.push(home);
  const dir = join(home, ".companion", "session-auth");
  mkdirSync(dir, { recursive: true });
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
  return { home, dir };
}

describe("removeSessionAuthFiles", () => {
  it("deletes only the token files that name this server", async () => {
    // Another server sharing this home keeps its files; files without a server id
    // or that cannot be parsed cannot be attributed, so they stay too.
    const { home, dir } = homeWithFiles({
      "aaaa-this.json": JSON.stringify({ sessionId: "s1", authToken: "t1", serverId: "this" }),
      "bbbb-this.json": JSON.stringify({ sessionId: "s2", authToken: "t2", serverId: "this" }),
      "cccc-other.json": JSON.stringify({ sessionId: "s3", authToken: "t3", serverId: "other" }),
      "dddd.json": JSON.stringify({ sessionId: "s4", authToken: "t4" }),
      "eeee-this.json": "{not json",
    });

    expect(await removeSessionAuthFiles("this", home)).toBe(2);
    expect(readdirSync(dir).sort()).toEqual(["cccc-other.json", "dddd.json", "eeee-this.json"]);
  });

  it("goes on past a file it cannot delete", async () => {
    const { home, dir } = homeWithFiles({
      "aaaa-this.json": JSON.stringify({ sessionId: "s1", authToken: "t1", serverId: "this" }),
      "bbbb-this.json": JSON.stringify({ sessionId: "s2", authToken: "t2", serverId: "this" }),
      "cccc-this.json": JSON.stringify({ sessionId: "s3", authToken: "t3", serverId: "this" }),
    });
    failingUnlinks.add("aaaa-this.json");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    expect(await removeSessionAuthFiles("this", home)).toBe(2);
    expect(readdirSync(dir)).toEqual(["aaaa-this.json"]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("Could not delete 1"), [
      expect.stringContaining("aaaa-this.json"),
    ]);
  });

  it("does nothing when the folder does not exist", async () => {
    const home = mkdtempSync(join(tmpdir(), "session-auth-files-"));
    roots.push(home);
    expect(await removeSessionAuthFiles("this", home)).toBe(0);
  });
});
