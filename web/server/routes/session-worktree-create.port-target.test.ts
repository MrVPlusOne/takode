import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { verifyReplacementWorkEvidence } from "../work-evidence-replacement.js";
import { prepareWorktreeForSessionCreate } from "./session-worktree-create.js";

/**
 * Which branch a worker's commits port to when its checkout is in another repository than its
 * leader's, or in a repository without a remote. Real Git repositories under a temporary root, with
 * worker worktrees in the test run's disposable HOME. A "remote host" runs the host operations here,
 * and records which host each one was asked on, so the checks prove they run on the right machine.
 */
const { hostCalls } = vi.hoisted(() => ({ hostCalls: [] as Array<{ hostId: string; name: string }> }));

vi.mock("../remote-host/session-machine.js", () => ({
  requestOnHost: async (hostId: string, request: { name: string; args: unknown[] }) => {
    hostCalls.push({ hostId, name: request.name });
    const { performHostOperation } = await import("../remote-host/host-operations.js");
    return { result: await performHostOperation(request.name, request.args) };
  },
}));

let root: string;

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: "pipe" }).trim();
}

/** A repository with one commit on `main`. */
function newRepo(name: string): string {
  const path = join(root, name);
  mkdirSync(path);
  git(path, "init", "-q", "-b", "main");
  git(path, "-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", name);
  return path;
}

async function prepare(body: Record<string, unknown>, cwd: string, hostId?: string, isOrchestrator = false) {
  const result = await prepareWorktreeForSessionCreate({
    body: { useWorktree: true, ...body },
    cwd,
    hostId,
    isOrchestrator,
    emit: vi.fn(async () => {}),
    throwPreparationError: (message) => {
      throw new Error(message);
    },
  });
  return result!.worktreeInfo;
}

beforeEach(() => {
  for (const key of Object.keys(process.env)) if (key.startsWith("GIT_")) vi.stubEnv(key, undefined);
  vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  root = realpathSync(mkdtempSync(join(tmpdir(), "worktree-port-target-test-")));
  hostCalls.length = 0;
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe("port targets in the worker's own repository", () => {
  it("drops a leader's target in another repository for the worker's checkout, which lands locally without a remote", async () => {
    // `takode spawn --host laptop --cwd <new local-only repo>` from a leader in another repository:
    // the spawn hands over the leader's checkout and branch, which this repository doesn't have.
    const leaderRepo = newRepo("leader");
    const printingRepo = newRepo("3d-printing");
    const info = await prepare(
      {
        branch: "leader-wt-1",
        worktreePortTarget: {
          repoRoot: leaderRepo,
          branch: "leader-wt-1",
          worktreePath: leaderRepo,
          sourceSessionId: "leader",
          sourceLabel: "leader #1",
        },
      },
      printingRepo,
      "laptop",
    );

    expect(info.branch).toBe("main");
    expect(info.portTarget).toEqual({
      repoRoot: printingRepo,
      branch: "main",
      worktreePath: printingRepo,
      hostId: "laptop",
    });
    expect(info.repoRoot).toBe(printingRepo);
    expect(git(info.worktreePath, "rev-parse", "--show-toplevel")).toBe(info.worktreePath);
    // The worker's history is read on its machine; the leader's checkout is on the coordinator's.
    expect(hostCalls.map((call) => call.name)).toContain("rootCommits");
    expect(hostCalls.every((call) => call.hostId === "laptop")).toBe(true);

    // The worker's commit, landed on the repository's own main, is then valid Work evidence there:
    // no remote, delivery-target approval or force completion is needed.
    const identity = ["-c", "user.name=T", "-c", "user.email=t@example.com"];
    git(info.worktreePath, ...identity, "commit", "-q", "--allow-empty", "-m", "lamp");
    git(printingRepo, ...identity, "cherry-pick", "--allow-empty", git(info.worktreePath, "rev-parse", "HEAD"));
    const landed = git(printingRepo, "rev-parse", "HEAD");
    const evidence = await verifyReplacementWorkEvidence(
      { isWorktree: true, hostId: "laptop", worktreePortTarget: info.portTarget },
      [landed],
    );
    expect(evidence).toMatchObject({ mode: "worktree", checkoutPath: printingRepo, commitShas: [landed] });
  });

  it("keeps the leader's target for a worker on another machine in a clone of the same repository", async () => {
    // Same history on both machines: commits still go to the leader's checkout (carried with takode bundle).
    const leaderRepo = newRepo("leader");
    const clone = join(root, "clone");
    execFileSync("git", ["clone", "-q", leaderRepo, clone], { stdio: "pipe" });
    const leaderTarget = { repoRoot: leaderRepo, branch: "leader-wt-1", worktreePath: leaderRepo };
    const info = await prepare({ branch: "leader-wt-1", worktreePortTarget: leaderTarget }, clone, "laptop");

    expect(info.branch).toBe("leader-wt-1");
    expect(info.portTarget).toEqual(leaderTarget);
  });

  it("keeps a published branch remote-backed and gives a local-only one its checkout", async () => {
    // A branch on origin is pushed at port time, so its target names no checkout. A repository
    // without a remote (or an unpushed branch) lands in the checkout the session was asked from.
    const origin = newRepo("origin");
    const published = join(root, "published");
    execFileSync("git", ["clone", "-q", origin, published], { stdio: "pipe" });
    expect((await prepare({}, published)).portTarget).toEqual({ repoRoot: published, branch: "main" });

    const localOnly = newRepo("local-only");
    expect((await prepare({}, localOnly)).portTarget).toEqual({
      repoRoot: localOnly,
      branch: "main",
      worktreePath: localOnly,
    });
    // A leader's own target is its worktree branch, unchanged here.
    const leader = await prepare({}, localOnly, undefined, true);
    expect(leader.portTarget).toEqual({ repoRoot: localOnly, branch: leader.actualBranch });
  });
});
