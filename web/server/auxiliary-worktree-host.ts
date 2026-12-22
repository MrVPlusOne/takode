/**
 * Host-side checks for auxiliary checkouts (`takode worktree register`). These run on the machine the
 * checkout lives on, as host operations, and only read it, except `markAuxiliaryWorktree` and removal.
 */
import { randomUUID } from "node:crypto";
import { readdir, readFile, readlink, realpath, stat, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { promisify } from "node:util";

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { execFile } = await import("node:child_process");
  const exec = promisify(execFile);
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (
      /^GIT_(DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|NAMESPACE|PREFIX)$/.test(
        key,
      )
    )
      delete env[key];
  }
  // Paths/refs are argv, never shell programs; Git failure is a cleanup veto.
  const { stdout } = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "-C", cwd, ...args], {
    timeout: 30_000,
    maxBuffer: 16 * 1024 * 1024,
    env,
  });
  return stdout.trim();
}

export async function canonicalWorktreePath(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return resolve(path);
    throw error;
  }
}

/** Whether `child` is `parent` or lies inside it. */
export function pathContains(parent: string, child: string): boolean {
  const rel = relative(resolve(parent), resolve(child));
  return rel === "" || (rel !== ".." && !rel.startsWith("../") && !rel.startsWith("/"));
}

export function pathsOverlap(a: string, b: string): boolean {
  return pathContains(a, b) || pathContains(b, a);
}

/** File in a checkout's Git admin folder naming that checkout. Git deletes the folder with the checkout. */
const MARKER_FILE = "takode-registration";

async function readMarker(gitDir: string): Promise<string | null> {
  try {
    return (await readFile(join(gitDir, MARKER_FILE), "utf8")).trim() || null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function inspectAuxiliaryWorktree(path: string) {
  const worktreePath = await realpath(path);
  const root = await realpath(await git(worktreePath, "rev-parse", "--show-toplevel"));
  if (root !== worktreePath) throw new Error("Register the worktree root, not a subdirectory");
  const gitDir = await realpath(await git(worktreePath, "rev-parse", "--absolute-git-dir"));
  const commonDir = await realpath(await git(worktreePath, "rev-parse", "--path-format=absolute", "--git-common-dir"));
  if (gitDir === commonDir) throw new Error("The main repository cannot be registered as an auxiliary worktree");
  const listing = await git(worktreePath, "worktree", "list", "--porcelain", "-z");
  const first = listing.split("\0")[0];
  if (!first.startsWith("worktree ")) throw new Error("Git worktree registry could not be resolved");
  const repoRoot = await realpath(first.slice("worktree ".length));
  const [worktreeStat, gitStat] = await Promise.all([
    stat(worktreePath, { bigint: true }),
    stat(gitDir, { bigint: true }),
  ]);
  const branch = await git(worktreePath, "rev-parse", "--abbrev-ref", "HEAD");
  return {
    worktreePath,
    repoRoot,
    gitDir,
    identity: `${worktreeStat.dev}:${worktreeStat.ino}:${gitStat.dev}:${gitStat.ino}`,
    branch: branch === "HEAD" ? null : branch,
    marker: await readMarker(gitDir),
  };
}

/**
 * Give a checkout a lasting identity: a random token in its Git admin folder, kept if one is already
 * there (several sessions may register one checkout). A new checkout at the same path gets a new
 * admin folder without it. Inode and device numbers are no substitute: remounts change device
 * numbers, ext4 reuses freed inodes, and some NFS servers' inodes do not fit the numbers Bun reports.
 */
export async function markAuxiliaryWorktree(gitDir: string): Promise<string> {
  const existing = await readMarker(gitDir);
  if (existing) return existing;
  const marker = randomUUID();
  await writeFile(join(gitDir, MARKER_FILE), `${marker}\n`, { flag: "wx" });
  return marker;
}

/**
 * Ignored folders that hold only what a build or install recreates. Any other ignored file, such as
 * outputs, local configuration or generated data, keeps the checkout.
 */
const REBUILDABLE_IGNORED = new Set([
  ".venv",
  "venv",
  "node_modules",
  "__pycache__",
  ".pytest_cache",
  ".ruff_cache",
  ".mypy_cache",
  ".tox",
  ".nox",
  ".cache",
  ".lake",
  ".gradle",
  ".next",
  ".turbo",
  "build",
  ".DS_Store",
]);

function rebuildable(path: string): boolean {
  return path.split("/").some((part) => REBUILDABLE_IGNORED.has(part) || part.endsWith(".egg-info"));
}

/** What a removal would lose, so it must not happen without someone deciding: uncommitted work or unheld commits. */
export interface AuxiliaryWorktreeKeep {
  kind: "changes" | "commits";
  reason: string;
}

/**
 * Host side: why a temporary checkout must stay, or null. Removing a checkout keeps every branch,
 * tag and remote ref, so it loses only what exists in the checkout alone: uncommitted changes
 * (including files hidden by skip-worktree or assume-unchanged), ignored files that are not
 * rebuildable environments or caches, and commits no branch, tag or remote holds.
 */
export async function auxiliaryWorktreeKeepReason(worktreePath: string): Promise<AuxiliaryWorktreeKeep | null> {
  if (await git(worktreePath, "status", "--porcelain", "--untracked-files=all")) {
    return { kind: "changes", reason: "Worktree has uncommitted changes" };
  }
  if (await hasHiddenChanges(worktreePath)) {
    return { kind: "changes", reason: "Worktree has changes to files marked skip-worktree or assume-unchanged" };
  }
  // Ignored folders are listed whole, so a large environment costs one line.
  const ignored = (
    await git(worktreePath, "status", "--porcelain", "--ignored=traditional", "--untracked-files=normal")
  )
    .split("\n")
    .filter((line) => line.startsWith("!! "))
    .map((line) => line.slice(3).replace(/\/$/, ""))
    .filter((path) => !rebuildable(path));
  if (ignored.length > 0) {
    const shown = ignored.slice(0, 3).join(", ");
    return {
      kind: "changes",
      reason: `Worktree has ignored files that are not rebuildable: ${shown}${ignored.length > 3 ? ` and ${ignored.length - 3} more` : ""}`,
    };
  }
  const unheld = await git(worktreePath, "rev-list", "--count", "HEAD", "--not", "--branches", "--tags", "--remotes");
  return unheld === "0"
    ? null
    : { kind: "commits", reason: "Worktree has commits that no branch, tag or remote holds" };
}

/** Whether a file Git was told not to look at (skip-worktree, assume-unchanged) differs from the index. */
async function hasHiddenChanges(worktreePath: string): Promise<boolean> {
  // `ls-files -v` tags skip-worktree files "S" and assume-unchanged ones with a lowercase letter.
  const hidden = (await git(worktreePath, "ls-files", "-v", "-z"))
    .split("\0")
    .filter((entry) => entry.startsWith("S ") || /^[a-z] /.test(entry))
    .map((entry) => entry.slice(2));
  for (const path of hidden) {
    // A skip-worktree file absent from the checkout is a sparse checkout's omission, not a change.
    if (!(await stat(join(worktreePath, path)).catch(() => null))) continue;
    const [indexed, current] = await Promise.all([
      git(worktreePath, "rev-parse", `:${path}`),
      git(worktreePath, "hash-object", "--", path),
    ]);
    if (indexed !== current) return true;
  }
  return false;
}

/**
 * Host side: how many processes work in the checkout (their working directory is it or inside it),
 * such as a dashboard or an evaluation started there. Linux reads /proc; macOS asks lsof.
 */
export async function processesInAuxiliaryWorktree(worktreePath: string): Promise<number> {
  const root = await canonicalWorktreePath(worktreePath);
  if (process.platform === "linux") {
    const pids = (await readdir("/proc")).filter((name) => /^\d+$/.test(name));
    // Other users' processes and ones that exit meanwhile can't be read; they don't count.
    const cwds = await Promise.all(pids.map((pid) => readlink(`/proc/${pid}/cwd`).catch(() => null)));
    return cwds.filter((cwd) => cwd !== null && pathContains(root, cwd)).length;
  }
  if (process.platform === "darwin") {
    const { execFile } = await import("node:child_process");
    const { stdout } = await promisify(execFile)("lsof", ["-a", "-d", "cwd", "-F", "n"], {
      timeout: 30_000,
      maxBuffer: 16 * 1024 * 1024,
    }).catch((error: { stdout?: string; code?: number }) => {
      // lsof exits 1 when some processes could not be read but still prints the rest.
      if (error.code === 1 && typeof error.stdout === "string") return { stdout: error.stdout };
      throw error;
    });
    return stdout.split("\n").filter((line) => line.startsWith("n") && pathContains(root, line.slice(1))).length;
  }
  throw new Error(`Cannot check which processes use a checkout on ${process.platform}`);
}

/** Host side: remove a checkout. No --force and no branch deletion; Git also vetoes locked/dirty worktrees. */
export async function removeAuxiliaryWorktree(repoRoot: string, worktreePath: string): Promise<void> {
  await git(repoRoot, "worktree", "remove", "--", worktreePath);
}
