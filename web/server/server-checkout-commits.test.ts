import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createServerCheckout } from "./server-checkout.js";
import { createCommitLocator } from "./server-checkout-commits.js";

// Real Git repositories under a temporary root: an "origin" that landings push to, and the clone
// the server runs from, which has not fetched them until something asks.

let root: string;
let origin: string;
let checkout: string;
let running: string;

function git(dir: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: dir, encoding: "utf-8" }).trim();
}

function commit(dir: string, file: string): string {
  writeFileSync(join(dir, file), file);
  git(dir, "add", file);
  git(dir, "commit", "--quiet", "-m", `add ${file}`);
  return git(dir, "rev-parse", "HEAD");
}

function identify(dir: string): void {
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test");
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "server-commits-"));
  origin = join(root, "origin");
  checkout = join(root, "checkout");
  git(root, "init", "--quiet", "-b", "main", origin);
  identify(origin);
  running = commit(origin, "a.txt");
  git(root, "clone", "--quiet", origin, checkout);
  identify(checkout);
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function serverCheckout(runningCommit = running) {
  return createServerCheckout({ dir: checkout, runningCommit, installDependencies: async () => {} });
}

it("tells a running change from one that landed since, even right after an older fetch", async () => {
  const server = serverCheckout();
  const locate = createCommitLocator({ dir: checkout, runningCommit: running, checkout: server });
  expect(await locate([running])).toBe("running");

  // The status is cached for a minute; a landing within it must still be found.
  await server.status();
  const landed = commit(origin, "b.txt");
  expect(await locate([running, landed])).toBe("landed");

  // After the restart onto it.
  const restarted = createCommitLocator({ dir: checkout, runningCommit: landed, checkout: serverCheckout(landed) });
  expect(await restarted([running, landed])).toBe("running");
});

it("ignores commits that never reached the server's branch", async () => {
  git(checkout, "checkout", "--quiet", "-b", "worker");
  const worktreeOnly = commit(checkout, "c.txt");
  git(checkout, "checkout", "--quiet", "main");
  const elsewhere = "1".repeat(40);
  const locate = createCommitLocator({ dir: checkout, runningCommit: running, checkout: serverCheckout() });

  // A quest that also delivered elsewhere is live once its commits here run.
  expect(await locate([worktreeOnly, elsewhere, running])).toBe("running");
  expect(await locate([worktreeOnly, elsewhere])).toBe("absent");
  expect(await locate([])).toBe("absent");
});

it("does not conclude anything when the branch cannot be fetched, and asks again later", async () => {
  const landed = commit(origin, "b.txt");
  git(checkout, "remote", "set-url", "origin", join(root, "gone"));
  let now = 0;
  const server = serverCheckout();
  const status = vi.spyOn(server, "status");
  const locate = createCommitLocator({ dir: checkout, runningCommit: running, checkout: server, now: () => now });
  expect(await locate([landed])).toBe("unknown");

  const reads = status.mock.calls.length;
  expect(await locate([landed])).toBe("unknown");
  expect(status.mock.calls.length).toBe(reads);

  git(checkout, "remote", "set-url", "origin", origin);
  now += 60_000;
  expect(await locate([landed])).toBe("landed");
});
