import { exec } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFile, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dropOriginal, dropTranscripts, preserveTranscript } from "./batch-transcripts.js";

/**
 * Where batch items' transcripts are kept, against real files in the test run's disposable home.
 * Machines are fakes that run the real commands here; the remote one records them.
 */

const remote = vi.hoisted(() => ({ hostId: "host-1", commands: [] as string[] }));

vi.mock("./remote-host/session-machine.js", () => ({
  machineFor: (hostId?: string) => ({
    exec: async (command: string) => {
      if (hostId === remote.hostId) remote.commands.push(command);
      return promisify(exec)(command, { maxBuffer: 4 * 1024 * 1024 });
    },
    stat: (path: string) => stat(path),
  }),
}));

const cliSessionId = randomUUID();
const original = join(homedir(), ".claude", "projects", "-work-demo", `${cliSessionId}.jsonl`);
const kept = join(homedir(), ".companion", "batches", "transcripts", "bt-demo", "a-1.jsonl");

function launcherWith(hostId?: string) {
  return {
    getSession: () => ({ sessionId: "s", cliSessionId, backendType: "claude-sdk", hostId }),
  } as unknown as Parameters<typeof preserveTranscript>[0];
}

async function writeOriginal(text: string) {
  await mkdir(dirname(original), { recursive: true });
  await writeFile(original, text);
}

afterEach(async () => {
  remote.commands.length = 0;
  await rm(original, { force: true });
  await dropTranscripts("bt-demo");
});

describe("preserveTranscript", () => {
  it("links a conversation that ran here, which outlives the backend deleting its own file", async () => {
    await writeOriginal('{"n":1}\n');
    expect(await preserveTranscript(launcherWith(), "s", "bt-demo/a-1")).toBe(kept);
    expect((await stat(kept)).ino).toBe((await stat(original)).ino);

    await rm(original);
    expect(await readFile(kept, "utf8")).toBe('{"n":1}\n');
  });

  it("never empties an original an earlier link points to", async () => {
    await writeOriginal('{"n":1}\n');
    await preserveTranscript(launcherWith(), "s", "bt-demo/a-1");
    await appendFile(original, '{"n":2}\n');
    // Kept again, now as a copy: the old link must go before anything is written.
    await preserveTranscript(launcherWith(remote.hostId), "s", "bt-demo/a-1");
    expect(await readFile(original, "utf8")).toBe('{"n":1}\n{"n":2}\n');
    expect(await readFile(kept, "utf8")).toBe('{"n":1}\n{"n":2}\n');
    expect((await stat(kept)).ino).not.toBe((await stat(original)).ino);
  });

  it("copies one from another machine, in pieces", async () => {
    // Just over one 1 MiB piece, so it takes two.
    const text = `${"x".repeat(1024 * 1024)}\nend\n`;
    await writeOriginal(text);
    await preserveTranscript(launcherWith(remote.hostId), "s", "bt-demo/a-1");
    expect(await readFile(kept, "utf8")).toBe(text);
    expect(remote.commands.filter((command) => command.startsWith("dd "))).toHaveLength(2);
  });

  it("keeps every file of a Codex conversation that continued in a second one", async () => {
    const day = join(homedir(), ".companion", "codex-home", "s", "sessions", "2026", "12", "23");
    await mkdir(day, { recursive: true });
    await writeFile(join(day, `rollout-2026-12-23T00-10-00-${cliSessionId}.jsonl`), "first");
    await writeFile(join(day, `rollout-2026-12-23T01-20-00-${cliSessionId}_${randomUUID()}.jsonl`), "second");
    const launcher = { getSession: () => ({ sessionId: "s", cliSessionId, backendType: "codex" }) } as never;
    expect(await preserveTranscript(launcher, "s", "bt-demo/a-1")).toBe(`${kept}, a-1.part2.jsonl`);
    expect(await readFile(kept, "utf8")).toBe("first");
    expect(await readFile(kept.replace("a-1", "a-1.part2"), "utf8")).toBe("second");
  });

  it("keeps nothing when the backend has no file for the session", async () => {
    expect(await preserveTranscript(launcherWith(), "s", "bt-demo/a-1")).toBeUndefined();
  });
});

describe("dropTranscripts", () => {
  it("deletes the batch's transcripts and leaves the backend's own file", async () => {
    await writeOriginal('{"n":1}\n');
    await preserveTranscript(launcherWith(), "s", "bt-demo/a-1");
    await dropTranscripts("bt-demo");
    await expect(stat(kept)).rejects.toThrow();
    expect(await readFile(original, "utf8")).toBe('{"n":1}\n');
  });
});

describe("dropOriginal", () => {
  const stoppedAt = 1_000_000;
  const codexDay = join(homedir(), ".companion", "codex-home", "item", "sessions", "2026", "12", "23");
  const codexFile = join(codexDay, `rollout-2026-12-23T00-10-00-${cliSessionId}.jsonl`);
  const continued = join(codexDay, `rollout-2026-12-23T01-20-00-${cliSessionId}_${randomUUID()}.jsonl`);
  const otherThread = join(codexDay, `rollout-2026-12-23T00-10-00-${randomUUID()}.jsonl`);
  const item = {
    sessionId: "item",
    cliSessionId,
    backendType: "codex",
    archived: true,
    lastActivityAt: stoppedAt,
    batchItem: { batchId: "bt-demo" },
  };

  /** Drop the original of an item session with these changes, next to these other sessions. */
  async function drop(changes: object = {}, others: object[] = []) {
    const info = { ...item, ...changes };
    const launcher = { getSession: () => info, listSessions: () => [info, ...others] } as never;
    await dropOriginal(launcher, "item", "bt-demo", stoppedAt);
  }

  const exists = (path: string) =>
    stat(path).then(
      () => true,
      () => false,
    );

  it("deletes every file of the conversation and nothing else", async () => {
    await mkdir(codexDay, { recursive: true });
    for (const path of [codexFile, continued, otherThread]) await writeFile(path, "{}");
    await drop();
    expect(await Promise.all([codexFile, continued, otherThread].map(exists))).toEqual([false, false, true]);
  });

  it("deletes a Gemini conversation's database and logs, not the files it made", async () => {
    const home = join(homedir(), ".gemini", "antigravity-cli");
    const log = join(home, "brain", cliSessionId, ".system_generated", "logs", "transcript_full.jsonl");
    const made = join(home, "brain", cliSessionId, "notes.md");
    const database = join(home, "conversations", `${cliSessionId}.db`);
    for (const path of [log, made, database]) {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, "x");
    }
    await drop({ backendType: "antigravity" });
    expect(await Promise.all([log, made, database].map(exists))).toEqual([false, true, false]);
  });

  it.each<[string, object, object[]]>([
    ["is not an item of this batch", { batchItem: { batchId: "bt-other" } }, []],
    ["is no batch item at all", { batchItem: undefined }, []],
    ["was unarchived", { archived: false }, []],
    ["was used after the batch stopped", { lastActivityAt: stoppedAt + 120_000 }, []],
    ["was written to after the batch stopped", { lastUserMessageAt: stoppedAt + 120_000 }, []],
    ["shares its conversation with another session", {}, [{ sessionId: "other", cliSessionId }]],
    ["has no usable conversation id", { cliSessionId: "*" }, []],
  ])("keeps the file of a session that %s", async (_why, changes, others) => {
    await mkdir(codexDay, { recursive: true });
    await writeFile(codexFile, "{}");
    await drop(changes, others);
    expect(await exists(codexFile)).toBe(true);
  });
});
