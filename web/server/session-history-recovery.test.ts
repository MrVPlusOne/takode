import { cpSync, existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionStore, type PersistedSession } from "./session-store.js";
import type { BrowserIncomingMessage } from "./session-types.js";
import {
  recoverArchivedSessionHistories,
  runRequestedHistoryRecovery,
  type HistoryRecoveryOptions,
} from "./session-history-recovery.js";

function session(id: string, messageHistory: BrowserIncomingMessage[]): PersistedSession {
  return {
    id,
    state: { session_id: id, cwd: "/repo" } as PersistedSession["state"],
    messageHistory,
    pendingMessages: [],
    pendingPermissions: [],
  };
}

/** A stable CLI session id per test session, as transcripts are named. */
function cliSessionId(id: string): string {
  const index = ["from-snapshot", "from-frozen-log", "from-transcript", "intact", "lost"].indexOf(id);
  return `0000000${index}-0000-4000-8000-000000000000`;
}

function turn(id: string, text: string): BrowserIncomingMessage[] {
  return [
    { type: "user_message", id, content: text, timestamp: 1_000 },
    { type: "result", data: { type: "result", subtype: "success", uuid: `r-${id}` } } as BrowserIncomingMessage,
  ];
}

/** Writes what a save of a session's empty placeholder left behind, the way the bug did: a store started afresh. */
async function wipe(dir: string, id: string): Promise<void> {
  const hot = JSON.parse(readFileSync(join(dir, `${id}.json`), "utf8"));
  const store = new SessionStore(dir);
  await store.saveSync({ ...hot, messageHistory: [], toolResults: [], _frozenCount: 0, _frozenToolResultCount: 0 });
  await store.flushAll();
}

/**
 * Five archived sessions, one per case: a large history with an earlier copy, a small one whose frozen log is still
 * on disk, a large one with only a Claude Code transcript, an intact one whose save dropped its archived flag and
 * excerpts, and one with nothing left.
 */
async function wipedStore() {
  const root = mkdtempSync(join(tmpdir(), "history-recovery-"));
  const dir = join(root, "sessions");
  const snapshot = join(root, "snapshot");
  const transcripts = join(root, "transcripts");
  mkdirSync(transcripts);
  const big = turn("big-1", "y".repeat(1_200_000));
  const store = new SessionStore(dir);
  for (const [id, history] of [
    ["from-snapshot", big],
    ["from-frozen-log", turn("small-1", "small history")],
    ["from-transcript", turn("t-1", "z".repeat(1_200_000))],
    ["intact", turn("i-1", "intact history")],
    ["lost", turn("l-1", "x".repeat(1_200_000))],
  ] as const) {
    await store.saveSync(session(id, [...history]));
  }
  await store.flushAll();
  store.saveLauncher(
    ["from-snapshot", "from-frozen-log", "from-transcript", "intact", "lost"].map((id) => ({
      sessionId: id,
      archived: true,
      archivedAt: 5_000,
      cliSessionId: cliSessionId(id),
      backendType: "claude-sdk",
    })),
  );
  await store.flushAll();
  cpSync(dir, snapshot, { recursive: true });
  for (const id of ["from-snapshot", "from-frozen-log", "from-transcript", "lost"]) await wipe(dir, id);
  // The earlier copy holds the other sessions as already wiped, as a copy taken after their wipe would.
  for (const name of readdirSync(snapshot))
    if (!name.startsWith("from-snapshot") && name !== "launcher.json") rmSync(join(snapshot, name));
  for (const name of readdirSync(dir))
    if (!name.startsWith("from-snapshot") && name !== "launcher.json") cpSync(join(dir, name), join(snapshot, name));
  writeFileSync(
    join(transcripts, `${cliSessionId("from-transcript")}.jsonl`),
    [
      { type: "user", timestamp: "2026-12-20T10:00:00Z", message: { role: "user", content: "rebuild me" } },
      {
        type: "assistant",
        timestamp: "2026-12-20T10:01:00Z",
        message: { id: "m", content: [{ type: "text", text: "ok" }] },
      },
    ]
      .map((line) => JSON.stringify(line))
      .join("\n"),
  );
  return { root, dir, snapshot, transcripts, big };
}

const files = (dir: string) =>
  Object.fromEntries(
    readdirSync(dir).map((name) => [name, existsSync(join(dir, name)) && readFileSync(join(dir, name), "utf8")]),
  );

describe("recoverArchivedSessionHistories", () => {
  it("reports the best surviving copy of each wiped archived session in a dry run, writing nothing", async () => {
    const { dir, snapshot, transcripts } = await wipedStore();
    const before = files(dir);

    const results = await recoverArchivedSessionHistories({
      store: new SessionStore(dir),
      snapshotDirectories: [snapshot],
      transcriptDirectories: [transcripts],
      apply: false,
    });

    expect(Object.fromEntries(results.map((result) => [result.sessionId, result.action]))).toEqual({
      "from-snapshot": "restore-from-snapshot",
      "from-frozen-log": "repoint-frozen-log",
      "from-transcript": "rebuild-from-transcript",
      intact: "repair-archive-fields",
      lost: "nothing-to-recover",
    });
    expect(files(dir)).toEqual(before);
  });

  it("flags sessions whose exact copy cannot be read whole, or whose transcript another session also claims", async () => {
    // A copy that loads short must not silently lose to a lossier source, and a CLI session id two sessions share
    // could hand one session the other's transcript.
    const { dir, snapshot, transcripts } = await wipedStore();
    writeFileSync(join(snapshot, "from-snapshot.json"), "{ not json");
    const launcher = JSON.parse(readFileSync(join(dir, "launcher.json"), "utf8"));
    launcher.find((entry: { sessionId: string }) => entry.sessionId === "lost").cliSessionId =
      cliSessionId("from-transcript");
    writeFileSync(join(dir, "launcher.json"), JSON.stringify(launcher));

    const results = await recoverArchivedSessionHistories({
      store: new SessionStore(dir),
      snapshotDirectories: [snapshot],
      transcriptDirectories: [transcripts],
      apply: false,
    });

    const byId = Object.fromEntries(results.map((result) => [result.sessionId, result]));
    expect(byId["from-snapshot"]).toMatchObject({ action: "needs-review" });
    expect(byId["from-snapshot"]!.warnings![0]).toContain(snapshot);
    expect(byId["from-transcript"]).toMatchObject({ action: "needs-review" });
    expect(byId["from-transcript"]!.warnings![0]).toContain("belongs to more than one session");
  });
});

describe("runRequestedHistoryRecovery", () => {
  it("applies a requested recovery once, with its own backups and a verified report", async () => {
    const { root, dir, snapshot, transcripts, big } = await wipedStore();
    const requests = join(dir, "history-recovery");
    const log: string[] = [];
    const start = () => runRequestedHistoryRecovery(dir, requests, (line) => log.push(line));

    mkdirSync(requests);
    writeFileSync(
      join(requests, "request.json"),
      JSON.stringify({ snapshotDirectories: [snapshot], transcriptDirectories: [transcripts] }),
    );
    await start();

    const [run] = readdirSync(requests);
    expect(readdirSync(requests)).toEqual([run]);
    expect(readdirSync(join(requests, run!)).sort()).toEqual([
      "backup",
      "report.json",
      "request.json",
      "results.jsonl",
    ]);
    const lines = readFileSync(join(requests, run!, "results.jsonl"), "utf8")
      .trim()
      .split("\n");
    expect(lines.map((line) => JSON.parse(line).sessionId).sort()).toEqual([
      "from-frozen-log",
      "from-snapshot",
      "from-transcript",
      "intact",
      "lost",
    ]);
    const report = JSON.parse(readFileSync(join(requests, run!, "report.json"), "utf8"));
    expect(report.unverified).toEqual([]);
    expect(report.sessions.filter((result: { verified?: boolean }) => result.verified).length).toBe(4);
    const reloaded = new SessionStore(dir);
    expect((await reloaded.load("from-snapshot"))!.messageHistory).toEqual(big);
    expect((await reloaded.load("from-frozen-log"))!.messageHistory).toEqual(turn("small-1", "small history"));
    const rebuilt = (await reloaded.load("from-transcript"))!.messageHistory as any[];
    expect(rebuilt.map((row) => row.type)).toEqual(["user_message", "user_message", "assistant", "result"]);
    expect(rebuilt[1].content).toBe("rebuild me");
    for (const id of ["from-snapshot", "from-frozen-log", "from-transcript", "intact"]) {
      const hot = JSON.parse(readFileSync(join(dir, `${id}.json`), "utf8"));
      expect(hot).toMatchObject({ archived: true, archivedAt: 5_000 });
      expect(hot._searchExcerpts.length).toBeGreaterThan(0);
      // Every recovery backs up the history files too, repairs included: their save can replace them.
      const backups = readdirSync(join(requests, run!, "backup", id));
      expect(backups.some((name) => name.startsWith(`${id}.history`))).toBe(true);
    }
    // The notice of a rebuilt history is not something to search for.
    const rebuiltHot = JSON.parse(readFileSync(join(dir, "from-transcript.json"), "utf8"));
    expect(rebuiltHot._searchExcerpts.map((excerpt: { content: string }) => excerpt.content)).toEqual([
      "rebuild me",
      "ok",
    ]);

    // The request moved with its run, so the next start does nothing; a new request gets a new run folder and
    // leaves the first run's backups as they were.
    const firstBackups = files(join(requests, run!, "backup", "from-snapshot"));
    await start();
    expect(readdirSync(requests)).toEqual([run]);
    writeFileSync(
      join(requests, "request.json"),
      JSON.stringify({ snapshotDirectories: [], transcriptDirectories: [] }),
    );
    await start();
    expect(readdirSync(requests)).toHaveLength(2);
    expect(files(join(requests, run!, "backup", "from-snapshot"))).toEqual(firstBackups);
    expect(log.some((line) => line.includes("Done"))).toBe(true);
    expect(root).toBeTruthy();
  });
});

describe("runRequestedHistoryRecovery without a request or with a failing session", () => {
  afterEach(() => vi.restoreAllMocks());

  it("does nothing at a start without a request file", async () => {
    const { dir } = await wipedStore();
    const before = files(dir);
    const log: string[] = [];

    await runRequestedHistoryRecovery(dir, join(dir, "history-recovery"), (line) => log.push(line));

    expect(files(dir)).toEqual(before);
    expect(existsSync(join(dir, "history-recovery"))).toBe(false);
    expect(log).toEqual([]);
  });

  it("reports a session whose save fails and goes on with the others, leaving the server's store clean", async () => {
    // A failed save used to stop the run and leave an unsaved-state record in the server's own store, which then
    // refused every later shutdown. The run now writes through a store of its own.
    const { dir, snapshot, transcripts } = await wipedStore();
    const requests = join(dir, "history-recovery");
    mkdirSync(requests);
    writeFileSync(
      join(requests, "request.json"),
      JSON.stringify({ snapshotDirectories: [snapshot], transcriptDirectories: [transcripts] }),
    );
    const save = SessionStore.prototype.saveSync;
    vi.spyOn(SessionStore.prototype, "saveSync").mockImplementation(function (this: SessionStore, session) {
      if (session.id === "from-frozen-log") return Promise.reject(new Error("disk full"));
      return save.call(this, session);
    });
    const serverStore = new SessionStore(dir);

    await runRequestedHistoryRecovery(dir, requests, () => {});

    const [run] = readdirSync(requests);
    const report = JSON.parse(readFileSync(join(requests, run!, "report.json"), "utf8"));
    expect(report.failed).toEqual(["from-frozen-log"]);
    const failed = report.sessions.find((result: { sessionId: string }) => result.sessionId === "from-frozen-log");
    expect(failed).toMatchObject({ action: "failed", error: "Error: disk full" });
    expect(report.sessions.filter((result: { verified?: boolean }) => result.verified).length).toBe(3);
    await expect(serverStore.flushAll()).resolves.toBeUndefined();
  });
});
