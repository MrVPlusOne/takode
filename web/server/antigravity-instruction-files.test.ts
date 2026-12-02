import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { listAntigravityInstructionFiles } from "./antigravity-instruction-files.js";

const execFileAsync = promisify(execFile);

/** Runs the command the way the server's exec helpers do (a shell), with HOME pointed at the fixture. */
function runWithHome(home: string) {
  return async (command: string, cwd: string) =>
    (await execFileAsync("/bin/sh", ["-c", command], { cwd, env: { ...process.env, HOME: home } })).stdout;
}

describe("listAntigravityInstructionFiles", () => {
  let root = "";
  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
  });

  // The lookup Session Info shows must match agy's: global rules in ~/.gemini, then GEMINI.md,
  // AGENTS.md and .agents/rules/*.md from the repository root down to the session's folder,
  // and nothing above the repository root or CLAUDE.md files.
  it("lists global rules, then the repository's from its root down to the session's folder", async () => {
    root = await mkdtemp(join(tmpdir(), "agy-instructions-"));
    const home = join(root, "home");
    const repo = join(root, "work", "repo");
    const pkg = join(repo, "packages", "app");
    await mkdir(join(home, ".gemini"), { recursive: true });
    await mkdir(join(repo, ".agents", "rules"), { recursive: true });
    await mkdir(pkg, { recursive: true });
    await execFileAsync("git", ["init", "-q", repo]);
    await writeFile(join(home, ".gemini", "AGENTS.md"), "personal");
    await writeFile(join(root, "work", "AGENTS.md"), "above the repository: not read");
    await writeFile(join(repo, "AGENTS.md"), "repo");
    await writeFile(join(repo, "CLAUDE.md"), "Claude only");
    await writeFile(join(repo, ".agents", "rules", "style.md"), "rule");
    await writeFile(join(pkg, "GEMINI.md"), "package");

    const files = await listAntigravityInstructionFiles(pkg, runWithHome(home));

    // Compare by suffix: tmpdir may be a symlink (macOS /var -> /private/var) and the walk uses real paths.
    expect(files.map((path) => path.slice(path.indexOf("agy-instructions-")).replace(/^[^/]+/, ""))).toEqual([
      "/home/.gemini/AGENTS.md",
      "/work/repo/AGENTS.md",
      "/work/repo/.agents/rules/style.md",
      "/work/repo/packages/app/GEMINI.md",
    ]);
  });

  it("looks only in the session's folder outside a repository", async () => {
    root = await mkdtemp(join(tmpdir(), "agy-instructions-"));
    const folder = join(root, "notes");
    await mkdir(folder, { recursive: true });
    await writeFile(join(root, "AGENTS.md"), "parent: not read");

    expect(await listAntigravityInstructionFiles(folder, runWithHome(join(root, "no-home")))).toEqual([]);
  });
});
