import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { cpSync, mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, renameSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AuxiliaryWorktreeRegistry } from "./auxiliary-worktree-registry.js";
import { AuxiliaryWorktreeLifecycle } from "./auxiliary-worktrees.js";
import type { WorktreeTracker, WorktreeMapping } from "./worktree-tracker.js";
import { archiveOwnedWorktreeBranch, captureCreatedWorktreeBranch } from "./worktree-branch-retirement.js";
import { restoreArchivedBranchAsync } from "./git-utils.js";
import { cleanupWorktree, createArchivedWorktreeCleanupQueue } from "./routes/worktree-cleanup.js";
import { registerAuxiliaryWorktreeRoutes } from "./routes/auxiliary-worktree-routes.js";
import { Hono } from "hono";
import type { RouteContext } from "./routes/context.js";
import { registerSessionsArchiveRoutes } from "./routes/sessions-archive-routes.js";
import { registerSessionDeleteRoute } from "./routes/sessions-delete-route.js";

let root: string;
let repo: string;
let registry: AuxiliaryWorktreeRegistry;
let lifecycle: AuxiliaryWorktreeLifecycle;
let owners: Array<{ sessionId: string; cwd: string; archived?: boolean }>;
let mappings: Array<Partial<WorktreeMapping> & { sessionId: string; worktreePath: string }>;
let tracker: WorktreeTracker;

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: "pipe" }).trim();
}

function checkout(name = "auxiliary") {
  const path = join(root, name);
  git(repo, "worktree", "add", "-b", name, path, "main");
  return path;
}

function isolateGitEnvironment() {
  for (const key of Object.keys(process.env)) if (key.startsWith("GIT_")) vi.stubEnv(key, undefined);
  vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
}

// The base repository is built once and copied per test; rebuilding it spawned
// several git processes per test, which added up under concurrent suite load.
let templateRoot: string;
beforeAll(() => {
  isolateGitEnvironment();
  templateRoot = mkdtempSync(join(tmpdir(), "auxiliary-lifecycle-template-"));
  const templateRepo = join(templateRoot, "repo");
  mkdirSync(templateRepo);
  git(templateRepo, "-c", "init.templateDir=", "init", "-b", "main");
  git(templateRepo, "config", "user.name", "Fixture");
  git(templateRepo, "config", "user.email", "fixture@example.invalid");
  // .venv is a rebuildable environment; environment/ stands for ignored outputs worth keeping.
  writeFileSync(join(templateRepo, ".gitignore"), "environment/\n.venv/\n");
  git(templateRepo, "add", ".gitignore");
  git(templateRepo, "commit", "-m", "Fixture base");
  vi.unstubAllEnvs();
});
afterAll(() => {
  rmSync(templateRoot, { recursive: true, force: true });
});

beforeEach(() => {
  // Every Git write and destructive path is contained by this disposable root.
  root = mkdtempSync(join(tmpdir(), "auxiliary-lifecycle-test-"));
  repo = join(root, "repo");
  cpSync(join(templateRoot, "repo"), repo, { recursive: true });
  isolateGitEnvironment();
  git(repo, "config", "core.hooksPath", join(root, "no-hooks"));
  registry = new AuxiliaryWorktreeRegistry(join(root, "metadata", "auxiliary-worktrees.json"));
  owners = [{ sessionId: "owner", cwd: repo, archived: false }];
  mappings = [];
  tracker = {
    auxiliary: registry,
    load: () => mappings,
    isWorktreeInUse: () => false,
    removeBySession: vi.fn(),
    getBySession: () => null,
  } as unknown as WorktreeTracker;
  lifecycle = new AuxiliaryWorktreeLifecycle(registry, () => owners, tracker);
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe("auxiliary checkout lifecycle", () => {
  it("persists multiple registrations and removes only clean temporary environments while preserving branches", async () => {
    const temporary = checkout();
    const retained = checkout("publication");
    mkdirSync(join(temporary, ".venv"));
    writeFileSync(join(temporary, ".venv", "cache"), "disposable dependency environment");
    await lifecycle.register("owner", temporary, "temporary");
    await lifecycle.register("owner", retained, "retained");
    // A fresh instance observes authoritative metadata after restart.
    const restored = new AuxiliaryWorktreeRegistry(registry.path);
    expect(await restored.list("owner")).toHaveLength(2);
    await expect(lifecycle.cleanup("owner")).rejects.toThrow("archived");
    owners[0].archived = true;
    await lifecycle.cleanup("owner");
    expect(existsSync(temporary)).toBe(false);
    expect(existsSync(retained)).toBe(true);
    expect(git(repo, "rev-parse", "refs/heads/auxiliary")).toBe(git(repo, "rev-parse", "main"));
    expect(git(repo, "rev-parse", "refs/heads/publication")).toBe(git(repo, "rev-parse", "main"));
    expect((await restored.list("owner")).map((record) => record.cleanupStatus)).toEqual(["done", undefined]);
  });

  it("retains shared protection after the retaining session leaves the session catalog", async () => {
    const path = checkout();
    await lifecycle.register("owner", path, "temporary");
    owners.push({ sessionId: "shared", cwd: repo });
    await lifecycle.register("shared", path, "retained");
    owners = [owners[0]];
    owners[0].archived = true;
    await lifecycle.cleanup("owner");
    expect(existsSync(path)).toBe(true);
    expect((await registry.list("owner"))[0]).toMatchObject({
      cleanupStatus: "blocked",
      cleanupReason: expect.stringContaining("another session"),
    });
  });

  it.each([
    "dirty",
    "detached-ahead",
    "locked",
    "primary",
    "active-alias",
    "active-subdirectory",
    "changed-identity",
    "corrupt-primary",
    "ignored-output",
    "hidden-change",
    "running-process",
  ])("refuses unsafe %s cleanup without deleting the environment", async (reason) => {
    const path = checkout();
    await lifecycle.register("owner", path, "temporary");
    let running: ChildProcess | undefined;
    if (reason === "dirty") writeFileSync(join(path, "untracked"), "keep");
    if (reason === "ignored-output") {
      mkdirSync(join(path, "environment"));
      writeFileSync(join(path, "environment", "results.json"), "outputs nobody committed");
    }
    if (reason === "hidden-change") {
      git(path, "update-index", "--skip-worktree", ".gitignore");
      writeFileSync(join(path, ".gitignore"), "environment/\n.venv/\n# local edit\n");
    }
    if (reason === "running-process") {
      running = spawn("sleep", ["60"], { cwd: path, stdio: "ignore" });
      await new Promise((resolve) => running!.once("spawn", resolve));
    }
    if (reason === "detached-ahead") {
      git(path, "checkout", "--detach");
      await lifecycle.register("owner", path, "temporary");
      writeFileSync(join(path, "work"), "keep");
      git(path, "add", "work");
      git(path, "commit", "-m", "Unmerged work");
    }
    if (reason === "locked") git(repo, "worktree", "lock", path);
    if (reason === "primary") mappings.push({ sessionId: "foreign-store-session", worktreePath: path });
    if (reason === "active-alias") {
      const alias = join(root, "alias");
      symlinkSync(path, alias);
      owners.push({ sessionId: "active", cwd: alias });
    }
    if (reason === "active-subdirectory") {
      mkdirSync(join(path, "environment"));
      owners.push({ sessionId: "active", cwd: join(path, "environment") });
    }
    if (reason === "changed-identity") {
      renameSync(path, `${path}-preserved`);
      git(repo, "worktree", "prune");
      git(repo, "worktree", "add", path, "auxiliary");
    }
    if (reason === "corrupt-primary")
      tracker.load = () => {
        throw new Error("Unreadable ownership metadata");
      };
    owners[0].archived = true;
    try {
      await lifecycle.cleanup("owner");
    } finally {
      running?.kill();
    }
    expect(existsSync(path)).toBe(true);
    expect((await registry.list("owner"))[0]).toMatchObject({
      cleanupStatus: "blocked",
      cleanupReason: expect.any(String),
      // Only blocks caused by someone else are retried automatically.
      cleanupBlock: {
        dirty: "changes",
        "detached-ahead": "commits",
        locked: "error",
        primary: "in-use",
        "active-alias": "in-use",
        "active-subdirectory": "in-use",
        "changed-identity": "identity",
        "corrupt-primary": "error",
        "ignored-output": "changes",
        "hidden-change": "changes",
        "running-process": "in-use",
      }[reason],
    });
  });

  // Built checkouts hold ignored compiled extensions and generated sources; they must not keep the
  // checkout forever, while ignored outputs still do.
  it.each([
    ["removes", "built files only", false],
    ["keeps", "a C++ file no .pyx generates", true],
  ])("%s a checkout whose ignored files are %s", async (_outcome, _files, kept) => {
    const path = checkout();
    mkdirSync(join(repo, ".git", "info"), { recursive: true });
    writeFileSync(join(repo, ".git", "info", "exclude"), "*.so\n*.cpp\ngenerated/\n");
    git(repo, "config", "--add", "takode.rebuildableIgnored", "generated/**/kernel_*.py");
    mkdirSync(join(path, "ext"));
    writeFileSync(join(path, "ext", "batch.pyx"), "# Cython source, untracked here only for the fixture");
    git(path, "add", "ext/batch.pyx");
    git(path, "commit", "-m", "Cython source");
    writeFileSync(join(path, "ext", "batch.cpp"), "// generated by Cython");
    writeFileSync(join(path, "ext", "batch.cpython-312-x86_64-linux-gnu.so"), "compiled");
    mkdirSync(join(path, "generated", "sm100"), { recursive: true });
    writeFileSync(join(path, "generated", "sm100", "kernel_gather.py"), "# generated");
    if (kept) writeFileSync(join(path, "ext", "handwritten.cpp"), "// not generated");
    await lifecycle.register("owner", path, "temporary");
    owners[0].archived = true;
    await lifecycle.cleanup("owner");
    expect(existsSync(path)).toBe(kept);
    if (kept)
      expect((await registry.list("owner"))[0].cleanupReason).toBe(
        "Worktree has ignored files that are not rebuildable: ext/handwritten.cpp",
      );
  });

  // Neither a folder name inside an output folder nor a catch-all repo glob may excuse real outputs.
  it.each(["nested-build", "bare-wildcard-glob"])("keeps ignored outputs despite a %s", async (reason) => {
    const path = checkout();
    mkdirSync(join(path, "environment", "build"), { recursive: true });
    writeFileSync(join(path, "environment", "build", "report.json"), "results");
    if (reason === "bare-wildcard-glob") {
      git(repo, "config", "--add", "takode.rebuildableIgnored", "**/report.json");
      git(repo, "config", "--add", "takode.rebuildableIgnored", "*");
    }
    await lifecycle.register("owner", path, "temporary");
    owners[0].archived = true;
    await lifecycle.cleanup("owner");
    expect(existsSync(path)).toBe(true);
    expect((await registry.list("owner"))[0].cleanupReason).toContain("environment/build/report.json");
  });

  // ext4 reuses freed inodes, so a checkout deleted and made again at the same path can look identical.
  it("keeps a checkout made again at the registered path, which lacks the registration marker", async () => {
    const path = checkout();
    await lifecycle.register("owner", path, "temporary");
    git(repo, "worktree", "remove", path);
    git(repo, "worktree", "add", path, "auxiliary");
    owners[0].archived = true;
    await lifecycle.cleanup("owner");
    expect(existsSync(path)).toBe(true);
    expect((await registry.list("owner"))[0]).toMatchObject({ cleanupBlock: "identity" });
  });

  // Registrations from before markers still need their branch unchanged, the only guard they had.
  it.each([
    ["removes", false],
    ["keeps", true],
  ])("%s an unmarked older registration depending on a branch switch", async (_outcome, switched) => {
    const path = checkout();
    await lifecycle.register("owner", path, "temporary");
    await registry.update(async (records) => {
      delete records[0].marker;
    });
    if (switched) git(path, "checkout", "-b", "another-branch");
    owners[0].archived = true;
    await lifecycle.cleanup("owner");
    expect(existsSync(path)).toBe(switched);
  });

  it("retries automatically only checkouts kept by another session, never ones kept for their own contents", async () => {
    const inUse = checkout();
    const dirty = checkout("dirty");
    const older = checkout("older");
    await lifecycle.register("owner", inUse, "temporary");
    await lifecycle.register("owner", dirty, "temporary");
    await lifecycle.register("owner", older, "temporary");
    owners.push({ sessionId: "helper", cwd: inUse, archived: false });
    writeFileSync(join(dirty, "untracked"), "keep");
    writeFileSync(join(older, "untracked"), "keep");
    owners[0].archived = true;
    await lifecycle.cleanup("owner");
    // A block recorded before kinds were recorded counts as needing a leader.
    await registry.update(async (records) => {
      const record = records.find((candidate) => candidate.worktreePath.endsWith("older"))!;
      record.cleanupStatus = "blocked";
      record.cleanupReason = "Worktree identity or branch changed since registration";
      delete record.cleanupBlock;
    });
    // Someone else cleans the dirty checkout, and the helper finishes.
    rmSync(join(dirty, "untracked"));
    rmSync(join(older, "untracked"));
    owners[1].archived = true;
    await lifecycle.retryBlocked();
    expect(existsSync(inUse)).toBe(false);
    expect(existsSync(dirty)).toBe(true);
    expect(existsSync(older)).toBe(true);
  });

  // Leaders and Scribes often run in a home directory that contains every managed checkout. Such a
  // session does not use those checkouts; treating it as a user blocked every temporary cleanup.
  it("removes a temporary checkout while an unarchived session works in a directory containing it", async () => {
    const path = checkout();
    owners.push({ sessionId: "home-leader", cwd: root, archived: false });
    await lifecycle.register("owner", path, "temporary");
    owners[0].archived = true;
    await lifecycle.cleanup("owner");
    expect(existsSync(path)).toBe(false);
    expect((await registry.list("owner"))[0]).toMatchObject({ cleanupStatus: "done" });
  });

  it("lets a session in a containing directory register checkouts, but not one inside a primary checkout", async () => {
    const path = checkout();
    owners.push({ sessionId: "home-leader", cwd: root, archived: false });
    await expect(lifecycle.register("home-leader", path, "temporary")).resolves.toMatchObject({
      worktreePath: expect.stringContaining("auxiliary"),
    });
    const nested = checkout("nested-in-primary");
    mappings.push({ sessionId: "worker", worktreePath: root });
    await expect(lifecycle.register("owner", nested, "temporary")).rejects.toThrow("primary checkout");
  });

  // A disk mounted again after a machine restart gets a new device number while every inode stays.
  it("still recognizes a checkout whose device number changed since registration", async () => {
    const path = checkout();
    await lifecycle.register("owner", path, "temporary");
    await registry.update(async (records) => {
      const [, worktreeInode, , gitDirInode] = records[0].identity.split(":");
      records[0].identity = `1:${worktreeInode}:1:${gitDirInode}`;
    });
    owners[0].archived = true;
    await lifecycle.cleanup("owner");
    expect(existsSync(path)).toBe(false);
  });

  // Removing a checkout keeps every branch, so unmerged commits on a branch survive it. Squash-merged
  // pull requests never reach the base branch, which used to keep such checkouts forever.
  it("removes a checkout whose branches hold unmerged commits, including one it switched to, keeping both", async () => {
    const path = checkout();
    await lifecycle.register("owner", path, "temporary");
    writeFileSync(join(path, "work"), "unmerged");
    git(path, "add", "work");
    git(path, "commit", "-m", "Unmerged work");
    const registeredTip = git(path, "rev-parse", "HEAD");
    git(path, "checkout", "-b", "another-branch");
    git(path, "commit", "--allow-empty", "-m", "More unmerged work");
    const switchedTip = git(path, "rev-parse", "HEAD");
    owners[0].archived = true;
    await lifecycle.cleanup("owner");
    expect(existsSync(path)).toBe(false);
    expect(git(repo, "rev-parse", "refs/heads/auxiliary")).toBe(registeredTip);
    expect(git(repo, "rev-parse", "refs/heads/another-branch")).toBe(switchedTip);
  });

  it("retries a blocked checkout once the session working inside it is archived", async () => {
    const path = checkout();
    await lifecycle.register("owner", path, "temporary");
    owners.push({ sessionId: "helper", cwd: path, archived: false });
    owners[0].archived = true;
    await lifecycle.cleanup("owner");
    expect((await registry.list("owner"))[0]).toMatchObject({ cleanupStatus: "blocked" });
    owners[1].archived = true;
    // Archiving the helper queues its own cleanup, which then retries other sessions' blocked checkouts.
    const pending = new Map<string, Promise<void>>();
    const queue = createArchivedWorktreeCleanupQueue({
      launcher: { getSession: () => undefined, setWorktreeCleanupState: vi.fn() },
      pendingWorktreeCleanups: pending,
      worktreeTracker: tracker,
      auxiliary: lifecycle,
    });
    queue("helper");
    await pending.get("helper");
    expect(existsSync(path)).toBe(false);
    expect((await registry.list("owner"))[0]).toMatchObject({ cleanupStatus: "done" });
  });

  it("rejects registering the main repository or a directory inside a checkout", async () => {
    const path = checkout();
    mkdirSync(join(path, "nested"));
    await expect(lifecycle.register("owner", repo, "retained")).rejects.toThrow("main repository");
    await expect(lifecycle.register("owner", join(path, "nested"), "retained")).rejects.toThrow("root");
    expect(await registry.list()).toEqual([]);
  });

  it("serializes registrations across instances and fails closed on corrupt persisted metadata", async () => {
    const path = checkout();
    await lifecycle.register("owner", path, "retained");
    let release!: () => void;
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const held = registry.update(async () => {
      entered();
      await gate;
    });
    await started;
    await expect(new AuxiliaryWorktreeRegistry(registry.path).update(async () => {})).rejects.toThrow("busy");
    release();
    await held;
    writeFileSync(registry.path, "{corrupt");
    owners[0].archived = true;
    await expect(lifecycle.cleanup("owner")).rejects.toThrow();
    expect(existsSync(path)).toBe(true);
  });

  it("preserves a registered retained checkout even through primary force cleanup", async () => {
    const path = checkout();
    await lifecycle.register("owner", path, "retained");
    const result = await cleanupWorktree(
      {
        sessionId: "other",
        worktreePath: path,
        repoRoot: repo,
        branch: "main",
        actualBranch: "auxiliary",
        createdAt: 1,
      },
      tracker,
      true,
    );
    expect(result).toMatchObject({ cleaned: false, reason: expect.stringContaining("retention") });
    expect(existsSync(path)).toBe(true);
  });

  it("preserves a managed primary branch when the archive helper removes its checkout", async () => {
    // Covers the actual Git effect, beyond the legacy route mock expectations.
    const path = checkout();
    const result = await cleanupWorktree(
      {
        sessionId: "owner",
        worktreePath: path,
        repoRoot: repo,
        branch: "main",
        actualBranch: "auxiliary",
        createdAt: 1,
      },
      tracker,
      true,
    );
    expect(result).toMatchObject({ cleaned: true });
    expect(existsSync(path)).toBe(false);
    expect(git(repo, "rev-parse", "refs/heads/auxiliary")).toBe(git(repo, "rev-parse", "main"));
  });

  it("queues nonblocking archive cleanup for a session whose primary directory is not a worktree", async () => {
    const path = checkout();
    await lifecycle.register("owner", path, "temporary");
    owners[0].archived = true;
    const pending = new Map<string, Promise<void>>();
    const launcher = { getSession: () => owners[0], setWorktreeCleanupState: vi.fn() };
    const queue = createArchivedWorktreeCleanupQueue({
      launcher,
      pendingWorktreeCleanups: pending,
      worktreeTracker: tracker,
      auxiliary: lifecycle,
    });
    expect(queue("owner")).toMatchObject({ status: "pending" });
    expect(pending.has("owner")).toBe(true);
    await pending.get("owner");
    expect(existsSync(path)).toBe(false);
    expect(launcher.setWorktreeCleanupState).toHaveBeenLastCalledWith(
      "owner",
      expect.objectContaining({ status: "done" }),
    );
  });

  it("rejects unarchive while cleanup is queued and rechecks retirement before deleting", async () => {
    // Explicit gates exercise the race without sleeps or timing assumptions.
    const path = checkout();
    await lifecycle.register("owner", path, "temporary");
    owners[0].archived = true;
    let enter!: () => void;
    let release!: () => void;
    const entered = new Promise<void>((resolve) => {
      enter = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const holding = registry.update(async () => {
      enter();
      await gate;
    });
    await entered;
    const cleaning = lifecycle.cleanup("owner");
    const app = new Hono();
    const relaunch = vi.fn();
    registerSessionsArchiveRoutes(app, {
      resolveId: (id: string) => id,
      launcher: { getSession: () => owners[0], relaunch },
      isAuxiliaryCleanupPending: (id: string) => lifecycle.isCleaning(id),
    } as any);
    expect((await app.request("/sessions/owner/unarchive", { method: "POST" })).status).toBe(409);
    expect(relaunch).not.toHaveBeenCalled();
    owners[0].archived = false;
    const rejected = expect(cleaning).rejects.toThrow("archived");
    release();
    await holding;
    await rejected;
    expect(existsSync(path)).toBe(true);
  });
});

describe("auxiliary worktree routes", () => {
  it("refuses permanent session deletion before killing when temporary ownership metadata still needs resolution", async () => {
    // A rejected delete must leave both session lifecycle and checkout intact.
    const path = checkout();
    await lifecycle.register("owner", path, "temporary");
    const kill = vi.fn();
    const app = new Hono();
    registerSessionDeleteRoute(
      app,
      {
        resolveId: (id: string) => id,
        launcher: { kill },
      } as unknown as RouteContext,
      new Map(),
      lifecycle,
    );
    const response = await app.request("/sessions/owner", { method: "DELETE" });
    expect(response.status).toBe(409);
    expect(kill).not.toHaveBeenCalled();
    expect(existsSync(path)).toBe(true);
    expect(owners[0].archived).toBe(false);
  });
  it("lets the leader retry an exact blocked temporary checkout after its work is preserved", async () => {
    const path = checkout();
    await lifecycle.register("owner", path, "temporary");
    owners[0].archived = true;
    writeFileSync(join(path, "untracked"), "keep");
    const app = new Hono();
    registerAuxiliaryWorktreeRoutes(
      app,
      {
        resolveId: (id: string) => id,
        authenticateTakodeCaller: () => ({ callerId: "leader", caller: {} }),
      } as unknown as RouteContext,
      lifecycle,
    );
    const retry = () =>
      app.request("/sessions/owner/worktrees/cleanup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ path }),
      });
    expect((await retry()).status).toBe(409);
    // Fixture-owned work is committed and merged, not discarded to pass the gate.
    git(path, "add", "untracked");
    git(path, "commit", "-m", "Preserve fixture work");
    git(repo, "merge", "--ff-only", "auxiliary");
    expect((await retry()).status).toBe(200);
    expect(existsSync(path)).toBe(false);
    expect(git(repo, "rev-parse", "auxiliary")).toBe(git(repo, "rev-parse", "main"));
  });
  it("authenticates registration ownership and returns only operational session metadata", async () => {
    const path = checkout();
    const app = new Hono();
    const ctx = {
      resolveId: (id: string) => id,
      authenticateTakodeCaller: (c: any, options?: { requireOrchestrator?: boolean }) => {
        if (!c.req.header("fixture-auth")) return { response: c.json({ error: "unauthorized" }, 403) };
        if (options?.requireOrchestrator) return { response: c.json({ error: "leader only" }, 403) };
        return { callerId: "owner", caller: { injectedSystemPrompt: "private".repeat(10000) } };
      },
    } as unknown as RouteContext;
    registerAuxiliaryWorktreeRoutes(app, ctx, lifecycle);
    const request = (id: string, body: object, auth = true) =>
      app.request(`/sessions/${id}/worktrees`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(auth ? { "fixture-auth": "yes" } : {}) },
        body: JSON.stringify(body),
      });
    expect((await request("owner", { path, retention: "retained" }, false)).status).toBe(403);
    expect((await request("other", { path, retention: "retained" })).status).toBe(403);
    expect((await request("owner", { path })).status).toBe(400);
    expect((await request("owner", { path, retention: "retained" })).status).toBe(200);
    const response = await app.request("/sessions/owner/worktrees", { headers: { "fixture-auth": "yes" } });
    const text = await response.text();
    expect(text).toContain('"retention":"retained"');
    expect(text).not.toContain("gitDir");
    expect(text).not.toContain("identity");
    expect(text).not.toContain("private".repeat(100));
    expect(
      (await app.request("/sessions/owner/worktrees/cleanup", { method: "POST", headers: { "fixture-auth": "yes" } }))
        .status,
    ).toBe(403);
  });
});

describe("original disposable worker branch retirement", () => {
  async function original() {
    const path = checkout("worker-wt-1234");
    const disposableBranch = await captureCreatedWorktreeBranch(path, "worker-wt-1234");
    const target: WorktreeMapping = {
      sessionId: "owner",
      worktreePath: path,
      repoRoot: repo,
      branch: "main",
      actualBranch: disposableBranch.name,
      disposableBranch,
      createdAt: 1,
    };
    return { path, target };
  }

  it("force-removes original dirty/generated/untracked files and retires the owned branch with recoverable committed work", async () => {
    // Original archive is forceful even though auxiliary/retry policies are stricter.
    const { path, target } = await original();
    writeFileSync(join(path, "committed"), "committed content");
    git(path, "add", "committed");
    git(path, "commit", "-m", "Worker work");
    const tip = git(path, "rev-parse", "HEAD");
    writeFileSync(join(path, "committed"), "uncommitted edit");
    writeFileSync(join(path, "leftover"), "untracked");
    mkdirSync(join(path, "environment"));
    writeFileSync(join(path, "environment", "generated"), "ignored output");
    const session = {
      ...owners[0],
      cwd: path,
      archived: true,
      isWorktree: true,
      repoRoot: repo,
      branch: "main",
      actualBranch: target.actualBranch,
      disposableBranch: target.disposableBranch,
    };
    owners = [session];
    const pending = new Map<string, Promise<void>>();
    const setWorktreeCleanupState = vi.fn();
    const queue = createArchivedWorktreeCleanupQueue({
      launcher: { getSession: () => session, listSessions: () => [session], setWorktreeCleanupState },
      pendingWorktreeCleanups: pending,
      worktreeTracker: tracker,
      auxiliary: lifecycle,
    });
    queue("owner");
    await pending.get("owner");
    expect(existsSync(path)).toBe(false);
    expect(() => git(repo, "rev-parse", "--verify", `refs/heads/${target.actualBranch}`)).toThrow();
    expect(git(repo, "rev-parse", `refs/companion/archived/${target.actualBranch}`)).toBe(tip);
    expect(setWorktreeCleanupState).toHaveBeenLastCalledWith("owner", expect.objectContaining({ status: "done" }));
    expect(await restoreArchivedBranchAsync(repo, target.actualBranch!)).toBe(tip);
    expect(git(repo, "show", `${target.actualBranch}:committed`)).toBe("committed content");
  });

  it.each([
    "unproven",
    "malformed-proof",
    "retained",
    "upstream",
    "published",
    "primary-user",
    "port-target",
    "auxiliary-base",
    "other-checkout",
    "changed-lineage",
    "promoted-leader",
  ])("keeps a %s branch without blocking original environment removal", async (reason) => {
    const { path, target } = await original();
    let branchUsers: () => any[] = () => [];
    if (reason === "unproven") target.disposableBranch = undefined;
    if (reason === "malformed-proof") target.disposableBranch!.initialTip = "unproven";
    if (reason === "retained") git(repo, "config", `branch.${target.actualBranch}.takodeRetain`, "true");
    if (reason === "upstream") {
      git(repo, "config", `branch.${target.actualBranch}.remote`, ".");
      git(repo, "config", `branch.${target.actualBranch}.merge`, "refs/heads/main");
    }
    if (reason === "published") git(repo, "update-ref", `refs/remotes/fixture/${target.actualBranch}`, "HEAD");
    if (reason === "primary-user")
      mappings.push({
        sessionId: "foreign",
        repoRoot: repo,
        branch: "main",
        actualBranch: target.actualBranch,
        worktreePath: join(root, "other"),
      });
    if (reason === "promoted-leader")
      branchUsers = () => [{ sessionId: "owner", archived: true, isOrchestrator: true }];
    if (reason === "port-target")
      branchUsers = () => [{ sessionId: "other", worktreePortTarget: { repoRoot: repo, branch: target.actualBranch } }];
    if (reason === "auxiliary-base") {
      const additional = checkout("retained");
      await lifecycle.register("owner", additional, "retained");
      // Registrations from when cleanup used a base branch still name one, which keeps that branch.
      await registry.update(async (records) => {
        records.find((record) => record.worktreePath.endsWith("retained"))!.baseBranch = target.actualBranch;
      });
    }
    if (reason === "other-checkout") git(repo, "worktree", "add", "--force", join(root, "other"), target.actualBranch!);
    if (reason === "changed-lineage") {
      const unrelated = git(repo, "commit-tree", "HEAD^{tree}", "-m", "Unrelated history");
      git(repo, "update-ref", `refs/heads/${target.actualBranch}`, unrelated);
    }
    writeFileSync(join(path, "leftover"), "remove this environment");
    const result = await cleanupWorktree(target, tracker, true, { archiveOwnedBranch: true, branchUsers });
    expect(result).toMatchObject({ cleaned: true });
    expect(result?.reason).toBeUndefined();
    expect(existsSync(path)).toBe(false);
    expect(git(repo, "rev-parse", `refs/heads/${target.actualBranch}`)).toMatch(/^[a-f0-9]{40}$/);
  });

  it("keeps the branch if the recovery ref cannot be saved, while still removing the original environment", async () => {
    const { path, target } = await original();
    const archiveDir = join(repo, ".git", "refs", "companion", "archived");
    mkdirSync(archiveDir, { recursive: true });
    writeFileSync(join(archiveDir, `${target.actualBranch}.lock`), "fixture lock");
    writeFileSync(join(path, "leftover"), "untracked");
    const result = await cleanupWorktree(target, tracker, true, { archiveOwnedBranch: true });
    expect(result).toMatchObject({ cleaned: true, reason: expect.stringContaining("branch cleanup failed") });
    expect(existsSync(path)).toBe(false);
    expect(git(repo, "rev-parse", target.actualBranch!)).toBe(target.disposableBranch!.initialTip);
  });

  it("atomically refuses a stale branch tip without creating a misleading recovery ref", async () => {
    const { path, target } = await original();
    const oldTip = target.disposableBranch!.initialTip;
    git(repo, "worktree", "remove", path);
    git(repo, "commit", "--allow-empty", "-m", "Concurrent advance");
    const newTip = git(repo, "rev-parse", "HEAD");
    git(repo, "update-ref", `refs/heads/${target.actualBranch}`, newTip);
    await expect(archiveOwnedWorktreeBranch(repo, target.actualBranch!, oldTip)).rejects.toThrow();
    expect(git(repo, "rev-parse", target.actualBranch!)).toBe(newTip);
    expect(() => git(repo, "rev-parse", "--verify", `refs/companion/archived/${target.actualBranch}`)).toThrow();
  });

  it("does not overwrite an older recovery tip when an archive name is already occupied", async () => {
    const { path, target } = await original();
    const olderTip = target.disposableBranch!.initialTip;
    git(repo, "update-ref", `refs/companion/archived/${target.actualBranch}`, olderTip);
    git(path, "commit", "--allow-empty", "-m", "New committed work");
    const currentTip = git(path, "rev-parse", "HEAD");
    const result = await cleanupWorktree(target, tracker, true, { archiveOwnedBranch: true });
    expect(result).toMatchObject({ cleaned: true, reason: expect.stringContaining("branch cleanup failed") });
    expect(existsSync(path)).toBe(false);
    expect(git(repo, "rev-parse", target.actualBranch!)).toBe(currentTip);
    expect(git(repo, "rev-parse", `refs/companion/archived/${target.actualBranch}`)).toBe(olderTip);
  });

  it("preserves a shared original checkout reached through a path alias", async () => {
    // Force-removal is not permission to delete another session's checkout.
    const { path, target } = await original();
    const alias = join(root, "shared-alias");
    symlinkSync(path, alias);
    mappings.push({
      sessionId: "another-owner",
      worktreePath: alias,
      repoRoot: repo,
      actualBranch: target.actualBranch,
    });
    const result = await cleanupWorktree(target, tracker, true, { archiveOwnedBranch: true });
    expect(result).toMatchObject({ cleaned: false });
    expect(existsSync(path)).toBe(true);
    expect(git(repo, "rev-parse", target.actualBranch!)).toBe(target.disposableBranch!.initialTip);
  });

  it("treats repeated archive cleanup as idempotent after branch retirement", async () => {
    const { target } = await original();
    expect(await cleanupWorktree(target, tracker, true, { archiveOwnedBranch: true })).toMatchObject({
      cleaned: true,
      reason: undefined,
    });
    expect(await cleanupWorktree(target, tracker, true, { archiveOwnedBranch: true })).toMatchObject({
      cleaned: true,
      reason: undefined,
    });
    expect(git(repo, "rev-parse", `refs/companion/archived/${target.actualBranch}`)).toBe(
      target.disposableBranch!.initialTip,
    );
  });

  it("keeps selected retry non-forcing even for a proven disposable branch", async () => {
    const { path, target } = await original();
    writeFileSync(join(path, "leftover"), "keep until retry safety is resolved");
    expect(await cleanupWorktree(target, tracker, false, { archiveOwnedBranch: true })).toMatchObject({
      cleaned: false,
      dirty: true,
    });
    expect(existsSync(path)).toBe(true);
    expect(git(repo, "rev-parse", target.actualBranch!)).toBe(target.disposableBranch!.initialTip);
  });
});

/**
 * Registrations for checkouts their session already removed by hand used to stay
 * listed forever and blocked archive cleanup with a Git error. A session can now
 * unregister them, list marks them, and archive cleanup drops them.
 */
describe("stale auxiliary registrations", () => {
  function routes(callerId: string, sessions: Record<string, { herdedBy?: string }> = {}) {
    const app = new Hono();
    registerAuxiliaryWorktreeRoutes(
      app,
      {
        resolveId: (id: string) => id,
        authenticateTakodeCaller: () => ({ callerId, caller: {} }),
        launcher: { getSession: (id: string) => sessions[id] },
      } as unknown as RouteContext,
      lifecycle,
    );
    return app;
  }
  const unregister = (app: Hono, body: object) =>
    app.request("/sessions/owner/worktrees/unregister", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  it("drops a temporary registration whose checkout is gone instead of reporting it blocked", async () => {
    const path = checkout();
    await lifecycle.register("owner", path, "temporary");
    git(repo, "worktree", "remove", path);
    owners[0].archived = true;
    const [record] = await lifecycle.cleanup("owner");
    expect(record.cleanupStatus).toBe("done");
    expect(await registry.list("owner")).toEqual([]);
  });

  it("lists a removed checkout as missing until it is unregistered, leaving files alone", async () => {
    const removed = checkout();
    const kept = checkout("kept");
    await lifecycle.register("owner", removed, "temporary");
    await lifecycle.register("owner", kept, "retained");
    git(repo, "worktree", "remove", removed);
    const app = routes("owner");

    const listed = await (await app.request("/sessions/owner/worktrees")).json();
    expect(listed.worktrees.map((record: { pathState: string }) => record.pathState)).toEqual(["missing", "present"]);

    expect((await unregister(app, { path: removed })).status).toBe(200);
    // Unregistering a present checkout drops only its metadata.
    expect((await unregister(app, { path: kept })).status).toBe(200);
    expect(existsSync(kept)).toBe(true);
    expect(await registry.list("owner")).toEqual([]);
    expect((await unregister(app, { path: kept })).status).toBe(409);
  });

  it("lets the leader that herds a worker unregister for it, and no one else", async () => {
    const path = checkout();
    await lifecycle.register("owner", path, "retained");
    const sessions = { owner: { herdedBy: "leader" } };
    expect((await unregister(routes("stranger", sessions), { path })).status).toBe(403);
    expect((await unregister(routes("leader", sessions), { path })).status).toBe(200);
    expect(await registry.list("owner")).toEqual([]);
  });
});
