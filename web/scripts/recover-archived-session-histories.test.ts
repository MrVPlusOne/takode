import { cpSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SessionStore, type PersistedSession } from "../server/session-store.js";
import type { BrowserIncomingMessage } from "../server/session-types.js";
import { recoverArchivedSessionHistories, type HistoryRecoveryOptions } from "./recover-archived-session-histories.js";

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

describe("recoverArchivedSessionHistories", () => {
  it("recovers each wiped archived session from its best surviving copy and repairs archive fields", async () => {
    // Five archived sessions, one per case: a large history with an earlier copy, a small one whose frozen log is
    // still on disk, a large one with only a Claude Code transcript, an intact one whose save dropped its archived
    // flag and excerpts, and one with nothing left.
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
    // The earlier copy of the other wiped sessions predates their history, as a backup of a new session would.
    for (const name of readdirSync(snapshot))
      if (!name.startsWith("from-snapshot") && name !== "launcher.json") {
        writeFileSync(join(snapshot, name), name.endsWith(".json") ? readFileSync(join(dir, name)) : "");
      }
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
    const options: HistoryRecoveryOptions = {
      sessionsDirectory: dir,
      snapshotDirectories: [snapshot],
      transcriptDirectories: [transcripts],
      backupDirectory: join(root, "backup"),
      apply: false,
    };
    const hotFiles = () =>
      Object.fromEntries(readdirSync(dir).map((name) => [name, readFileSync(join(dir, name), "utf8")]));
    const before = hotFiles();

    const dryRun = await recoverArchivedSessionHistories(options);
    expect(Object.fromEntries(dryRun.map((result) => [result.sessionId, result.action]))).toEqual({
      "from-snapshot": "restore-from-snapshot",
      "from-frozen-log": "repoint-frozen-log",
      "from-transcript": "rebuild-from-transcript",
      intact: "repair-archive-fields",
      lost: "nothing-to-recover",
    });
    expect(hotFiles()).toEqual(before);

    await recoverArchivedSessionHistories({ ...options, apply: true });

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
      expect(readdirSync(join(root, "backup", id))).toContain(`${id}.json`);
    }
    // Running it again finds nothing more to do.
    const again = await recoverArchivedSessionHistories(options);
    expect(again.map((result) => result.action)).toEqual(["nothing-to-recover"]);
  });
});
