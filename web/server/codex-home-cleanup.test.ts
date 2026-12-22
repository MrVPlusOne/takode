import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearArchivedCodexHomes, clearDisposableCodexFiles, startCodexHomeCleanup } from "./codex-home-cleanup.js";
import type { SdkSessionInfo } from "./session-info.js";

/** Operations asked of a remote host; ones for this machine run for real. */
const remoteCalls = vi.hoisted(() => [] as Array<{ hostId: string; args: unknown[] }>);
vi.mock("./remote-host/host-operations.js", () => ({
  onMachine: async (hostId: string | undefined, _name: string, sessions: Array<{ sessionId: string }>) => {
    if (!hostId) return clearDisposableCodexFiles(sessions);
    remoteCalls.push({ hostId, args: [sessions] });
    return 0;
  },
}));

let codexHome: string;
beforeEach(async () => {
  codexHome = await mkdtemp(join(tmpdir(), "codex-home-cleanup-"));
  remoteCalls.length = 0;
});
afterEach(() => rm(codexHome, { recursive: true, force: true }));

/** A session home as Codex and Takode leave it, with a conversation and settings beside the disposable files. */
async function makeHome(sessionId: string): Promise<string> {
  const home = join(codexHome, sessionId);
  for (const file of [
    ".tmp/plugins/.git/HEAD",
    ".tmp/plugins/plugins/example/SKILL.md",
    ".tmp/plugins.sha",
    ".tmp/plugins.sync.lock",
    ".tmp/plugins-clone-AbC123/README.md",
    ".tmp/plugins-backup-AbC123/repo/README.md",
    ".tmp/plugin-share-local-paths-v1.json",
    ".tmp/marketplaces/own/marketplace.json",
    "vendor_imports/skills/README.md",
    "skills/.system/imagegen/SKILL.md",
    "sessions/2026/12/21/rollout-1.jsonl",
    "config.toml",
    "state_5.sqlite",
    "thread_history_1.sqlite",
    "logs_2.sqlite",
    "logs_2.sqlite-wal",
    "logs_2.sqlite-shm",
  ]) {
    await mkdir(dirname(join(home, file)), { recursive: true });
    await writeFile(join(home, file), "x");
  }
  return home;
}

const session = (sessionId: string, extra: Partial<SdkSessionInfo> = {}) =>
  ({ sessionId, backendType: "codex", archived: true, state: "exited", codexHome, ...extra }) as SdkSessionInfo;

const hasPlugins = (sessionId: string) => existsSync(join(codexHome, sessionId, ".tmp", "plugins"));

describe("clearDisposableCodexFiles", () => {
  it("deletes the diagnostic log and the copies a launch makes again, and keeps the conversation, settings and the user's own plugin data", async () => {
    const home = await makeHome("one");

    expect(await clearDisposableCodexFiles([{ sessionId: "one", codexHome }])).toBe(1);

    expect((await readdir(home)).sort()).toEqual([
      ".tmp",
      "config.toml",
      "sessions",
      "state_5.sqlite",
      "thread_history_1.sqlite",
    ]);
    expect((await readdir(join(home, ".tmp"))).sort()).toEqual([
      "marketplaces",
      "plugin-share-local-paths-v1.json",
      "plugins.sync.lock",
    ]);
    expect(existsSync(join(home, "sessions/2026/12/21/rollout-1.jsonl"))).toBe(true);
  });

  // A server stopped during a deletion leaves its trash folder behind; the next sweep must finish it.
  it("finishes an interrupted deletion, and skips homes that are clear or missing", async () => {
    const leftover = join(codexHome, "one", ".takode-trash-old");
    await mkdir(join(leftover, "0"), { recursive: true });
    await mkdir(join(codexHome, "clear"));

    const sessions = ["one", "clear", "missing"].map((sessionId) => ({ sessionId, codexHome }));
    expect(await clearDisposableCodexFiles(sessions)).toBe(1);

    expect(existsSync(leftover)).toBe(false);
    expect(existsSync(join(codexHome, "missing"))).toBe(false);
  });
});

describe("clearArchivedCodexHomes", () => {
  it("clears only archived Codex sessions of the given machine", async () => {
    for (const id of ["archived", "active", "remote"]) await makeHome(id);

    await clearArchivedCodexHomes(undefined, [
      session("archived"),
      session("active", { archived: false }),
      session("remote", { hostId: "laptop" }),
    ]);

    expect(hasPlugins("archived")).toBe(false);
    expect(hasPlugins("active")).toBe(true);
    expect(hasPlugins("remote")).toBe(true);
    expect(remoteCalls).toEqual([]);
  });
});

describe("startCodexHomeCleanup", () => {
  // A session archived while its host was offline is cleared when the host is back; status
  // changes of a host that stays online must not sweep it again.
  it("sweeps this machine at start and a remote host each time it comes online", async () => {
    await makeHome("here");
    let report: (status: { hostId: string; online: boolean }) => void = () => {};
    startCodexHomeCleanup({ listSessions: () => [session("here"), session("there", { hostId: "laptop" })] }, {
      onStatusChange: (listener: unknown) => {
        report = listener as typeof report;
        return () => {};
      },
    } as unknown as Parameters<typeof startCodexHomeCleanup>[1]);
    await vi.waitFor(() => expect(hasPlugins("here")).toBe(false));

    for (const online of [true, true, false, true]) report({ hostId: "laptop", online });

    await vi.waitFor(() => expect(remoteCalls).toHaveLength(2));
    // The remote host resolves its own Codex home; the coordinator's path means nothing there.
    expect(remoteCalls[0]).toEqual({ hostId: "laptop", args: [[{ sessionId: "there" }]] });
  });
});
