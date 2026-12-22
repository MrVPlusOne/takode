import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EVERY_AGENT_RULES_COMMIT_HINT } from "../shared/every-agent-rules.js";
import { isMemoryServerCommand, memoryCommandInputFile, runMemoryCommand } from "./memory-command.js";

describe("memory command routing", () => {
  // The `memory` CLI sends exactly these commands to the server, the only writer of memory data.
  // Catalog reads count as writes because they record freshness snapshots and handles.
  it("classifies commands that write memory data or bookkeeping as server commands", () => {
    for (const args of [
      ["catalog"],
      ["catalog", "show", "voice", "--seen", "mem-0123456789"],
      ["--root", "/tmp/m", "catalog", "diff"],
      ["helpful", "voice/a.md", "--why", "it helped"],
      ["verify", "voice/a.md", "--why", "still true"],
      ["mv", "a.md", "b.md"],
      ["write", "voice/a.md", "--file", "-"],
      ["rm", "voice/a.md"],
      ["commit", "--message", "x"],
      ["lock", "acquire", "--owner", "w"],
      ["lock", "release"],
    ]) {
      expect({ args, server: isMemoryServerCommand(args) }).toEqual({ args, server: true });
    }
    for (const args of [
      [],
      ["help"],
      ["catalog", "--help"],
      ["repo", "path"],
      ["read", "voice/a.md"],
      ["grep", "pattern", "--ignore-case"],
      ["lint"],
      ["doctor"],
      ["status"],
      ["diff"],
      ["lock"],
      ["lock", "status"],
      ["recall", "anything"],
    ]) {
      expect({ args, server: isMemoryServerCommand(args) }).toEqual({ args, server: false });
    }
  });

  it("names the file a server-run move or write needs from the caller", () => {
    expect(memoryCommandInputFile(["mv", "--plan", "/tmp/plan.txt"])).toBe("/tmp/plan.txt");
    expect(memoryCommandInputFile(["write", "voice/a.md", "--file", "-"])).toBe("-");
    expect(memoryCommandInputFile(["mv", "a.md", "b.md"])).toBeUndefined();
    expect(memoryCommandInputFile(["catalog", "--plan", "/tmp/plan.txt"])).toBeUndefined();
  });
});

describe("runMemoryCommand", () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "memory-command-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  // A folder needs a README description before notes in it can be committed.
  const voiceReadme = async () => {
    await mkdir(join(root, "voice"), { recursive: true });
    await writeFile(join(root, "voice", "README.md"), '---\ndescription: "Read for voice."\n---\n');
  };

  // Leaders record a rule the user states in their own space's memory, where other leaders never see
  // it. The commit is where they are reminded to ask; workers and tidying commits get no reminder.
  it("reminds a leader that commits a note, and nobody else, about rules for every agent", async () => {
    const run = (args: string[], isLeader: boolean) =>
      runMemoryCommand(["--root", root, ...args], {
        session: "s1",
        readTextFile: async () => "",
        describeSession: (session) => ({ session, ...(isLeader ? { isLeader } : {}) }),
      });
    const commit = async (text: string, isLeader: boolean, ...extra: string[]) => {
      await run(["lock", "acquire", "--owner", "s1"], isLeader);
      await writeFile(
        join(root, "voice", "a.md"),
        `---\ndescription: "Read for a."\ntype: decision\nsource: [q-1]\n---\n${text}\n`,
      );
      const result = await run(["commit", "--message", text, "--source", "q-1", "--quest", "q-1", ...extra], isLeader);
      expect(result.stdout).toContain("committed");
      return result.stdout.includes(EVERY_AGENT_RULES_COMMIT_HINT);
    };
    await run(["catalog", "show"], true);
    await voiceReadme();
    expect(await commit("one", true)).toBe(true);
    expect(await commit("two", false)).toBe(false);
    expect(await commit("three", true, "--operation", "repair")).toBe(false);
    // Who is a leader is not part of the usage record.
    await run(["read", "voice/a.md"], true);
    const usage = await readFile(join(root, ".git", "takode-memory-usage.jsonl"), "utf-8");
    expect(usage).not.toContain("isLeader");
  });

  // The command runs inside the server process, so it must report through its result
  // instead of writing to or exiting the process.
  it("captures output, errors and exit codes instead of touching the process", async () => {
    const context = { defaults: { root }, readTextFile: async () => "" };

    const help = await runMemoryCommand(["help"], context);
    expect(help).toMatchObject({ exitCode: 0, stderr: "" });
    expect(help.stdout).toContain("Usage: memory [options] <command> [args]");

    const unknown = await runMemoryCommand(["upsert"], context);
    expect(unknown.exitCode).toBe(1);
    expect(unknown.stderr).toBe("Error: Unknown memory command: upsert\n");
    expect(unknown.stdout).toContain("Usage: memory");

    const badTtl = await runMemoryCommand(["lock", "acquire", "--ttl-ms", "-5"], context);
    expect(badTtl).toEqual({ exitCode: 1, stdout: "", stderr: "Error: --ttl-ms must be a positive integer\n" });
  });

  it("reads a move plan through the context instead of the local filesystem", async () => {
    await mkdir(join(root, "voice"), { recursive: true });
    await writeFile(
      join(root, "voice", "a.md"),
      '---\ndescription: "Read when a."\ntype: decision\nsource: [q-1]\n---\n\nA.\n',
    );
    const plans: string[] = [];
    const context = {
      defaults: { root },
      readTextFile: async (path: string) => {
        plans.push(path);
        return "voice/a.md audio/a.md\n";
      },
    };
    expect((await runMemoryCommand(["lock", "acquire"], context)).exitCode).toBe(0);

    const moved = await runMemoryCommand(["mv", "--plan", "sent-by-client.txt"], context);

    expect(plans).toEqual(["sent-by-client.txt"]);
    expect(moved).toMatchObject({ exitCode: 0, stderr: "" });
    expect(moved.stdout).toContain("Moved 1 note(s)");
  });

  // Agents on machines without the repo read, search and edit notes only through
  // these commands, so they must cover the whole note lifecycle and keep every
  // path inside the repo.
  it("reads, searches, writes and removes notes by repo-relative path", async () => {
    const drafts: Record<string, string> = {
      draft: '---\ndescription: "Read when b."\ntype: decision\nsource: [q-1]\n---\n\nBeta Line.\n',
    };
    const context = { defaults: { root }, readTextFile: async (path: string) => drafts[path] ?? "" };
    const run = (args: string[]) => runMemoryCommand(args, context);

    // Writes need the lock, like every other repo change.
    expect((await run(["write", "voice/b.md", "--file", "draft"])).stderr).toContain("Acquire the memory repo lock");
    expect((await run(["lock", "acquire"])).exitCode).toBe(0);
    expect(await run(["write", "voice/b.md", "--file", "draft"])).toMatchObject({
      exitCode: 0,
      stdout: "Wrote voice/b.md.\n",
    });

    expect((await run(["read", "voice/b.md"])).stdout).toBe(drafts.draft);
    expect((await run(["grep", "beta", "--ignore-case"])).stdout).toBe("voice/b.md:7:Beta Line.\n");
    expect((await run(["grep", "beta"])).stdout).toBe("No matches.\n");
    expect((await run(["grep", "Beta", "other"])).stdout).toBe("No matches.\n");

    for (const args of [
      ["read", "../outside.md"],
      ["write", ".git/hooks.md", "--file", "draft"],
      ["write", "voice/b.txt", "--file", "draft"],
    ]) {
      expect({ args, exitCode: (await run(args)).exitCode }).toEqual({ args, exitCode: 1 });
    }

    expect((await run(["rm", "voice/b.md"])).stdout).toBe("Removed voice/b.md.\n");
    expect((await run(["read", "voice/b.md"])).stderr).toBe("Error: Not a memory note: voice/b.md\n");
  });

  // The lock belongs to the requesting session: others cannot write under it while its holder
  // lives, and the next writer takes it over as soon as the holder session has ended.
  it("enforces the lock holder and recovers a dead holder's lock", async () => {
    const draft = '---\ndescription: "Read when c."\ntype: decision\nsource: [q-1]\n---\n\nC.\n';
    const ended = new Set<string>();
    const as = (session: string) => (args: string[]) =>
      runMemoryCommand(args, {
        defaults: { root },
        session,
        isSessionGone: (holder) => ended.has(holder),
        readTextFile: async () => draft,
      });
    const holder = as("session-a");
    const other = as("session-b");
    await voiceReadme();

    expect((await holder(["lock", "acquire", "--owner", "a"])).exitCode).toBe(0);
    // Live holder: another session can neither write, commit nor take the lock.
    const refused = await other(["write", "voice/c.md", "--file", "draft"]);
    expect(refused).toMatchObject({ exitCode: 1 });
    expect(refused.stderr).toContain("held by session session-a (owner a), not by session session-b");
    expect(
      (await other(["commit", "--message", "x", "--source", "q-1", "--memory-id", "voice/c.md"])).stderr,
    ).toContain("not by session session-b");
    expect((await other(["lock", "acquire"])).stderr).toContain("already locked by a (session-a)");
    expect((await holder(["write", "voice/c.md", "--file", "draft"])).exitCode).toBe(0);

    // Dead holder: its lock is taken over without waiting for expiry, and the old holder is refused.
    ended.add("session-a");
    expect((await other(["lock", "acquire", "--owner", "b"])).exitCode).toBe(0);
    expect((await holder(["rm", "voice/c.md"])).stderr).toContain("held by session session-b");
    expect((await other(["commit", "--message", "x", "--source", "q-1", "--memory-id", "voice/c.md"])).stdout).toMatch(
      /^committed [0-9a-f]+/,
    );
  });

  // A session waiting for the lock once released the holder's lock, leaving the holder writing
  // without one. Only the holder releases; --force breaks another's lock and the holder is told.
  it("lets only the holder release the lock, and tells the holder when --force breaks it", async () => {
    const told: { holder: string; by: string | undefined }[] = [];
    const as = (session: string) => (args: string[]) =>
      runMemoryCommand(args, {
        defaults: { root },
        session,
        isSessionGone: () => false,
        readTextFile: async () => "",
        tellLockBroken: (holder, by) => {
          told.push({ holder, by });
          return true;
        },
      });
    const holder = as("session-a");
    const other = as("session-b");

    expect((await holder(["lock", "acquire", "--owner", "a"])).exitCode).toBe(0);
    const refused = await other(["lock", "release"]);
    expect(refused.exitCode).toBe(1);
    expect(refused.stderr).toContain("held by session session-a (owner a), not by session session-b");
    expect(refused.stderr).toContain("Only its holder releases it");
    expect((await holder(["lock", "status"])).stdout).toContain("locked: a");
    expect(told).toEqual([]);

    const forced = await other(["lock", "release", "--force"]);
    expect(forced.exitCode).toBe(0);
    expect(forced.stdout).toContain("Broke the lock of session session-a (owner a");
    expect(forced.stdout).toContain("it was told");
    expect(told).toEqual([{ holder: "session-a", by: "session-b" }]);
    expect((await holder(["lock", "status"])).stdout).toBe("unlocked\n");

    // The holder's own release needs no force and tells nobody; releasing nothing is fine.
    expect((await holder(["lock", "acquire", "--owner", "a"])).exitCode).toBe(0);
    expect((await holder(["lock", "release"])).stdout).toBe("unlocked\n");
    expect((await other(["lock", "release"])).exitCode).toBe(0);
    expect(told).toHaveLength(1);
  });

  // Two sessions read a note; one saves an update; the other's later save from its stale
  // draft must be refused rather than silently undo that update. Reading again makes the
  // save go through, and a session's own commit (which re-stamps `updated:`) never counts
  // as someone else's change.
  it("refuses to replace a note that changed since the saving session read it", async () => {
    const draft = (body: string) => `---\ndescription: "Read when d."\ntype: decision\nsource: [q-1]\n---\n\n${body}\n`;
    const as =
      (session: string) =>
      (args: string[], body = "") =>
        runMemoryCommand(args, { defaults: { root }, session, readTextFile: async () => draft(body) });
    const a = as("session-a");
    const b = as("session-b");
    const write = (run: ReturnType<typeof as>, body: string) => run(["write", "voice/d.md", "--file", "-"], body);
    const commit = (run: ReturnType<typeof as>) =>
      run(["commit", "--message", "x", "--source", "q-1", "--memory-id", "voice/d.md"]);
    const current = async () => (await a(["read", "voice/d.md"])).stdout;

    // Session A creates the note and commits; its next save from a draft still works.
    await voiceReadme();
    await a(["lock", "acquire"]);
    expect((await write(a, "One.")).exitCode).toBe(0);
    expect((await commit(a)).exitCode).toBe(0);
    expect((await write(a, "One, edited.")).exitCode).toBe(0);
    expect((await commit(a)).exitCode).toBe(0);
    await a(["lock", "release"]);

    // Session B reads it and saves an update.
    await b(["read", "voice/d.md"]);
    await b(["lock", "acquire"]);
    expect((await write(b, "Two.")).exitCode).toBe(0);
    expect((await commit(b)).exitCode).toBe(0);
    await b(["lock", "release"]);

    // Session A's save from its older version is refused and leaves B's update in place.
    await a(["lock", "acquire"]);
    const stale = await write(a, "Three.");
    expect(stale.exitCode).toBe(1);
    expect(stale.stderr).toContain("voice/d.md changed since this session last read it");
    expect(stale.stderr).toContain("memory read voice/d.md");
    expect(await current()).toContain("Two.");
    // That read refreshed A's view, so the merged save now goes through.
    expect((await write(a, "Two, then three.")).exitCode).toBe(0);

    // A session that never read an existing note cannot replace it blindly.
    await a(["lock", "release"]);
    const c = as("session-c");
    await c(["lock", "acquire"]);
    const blind = await write(c, "Four.");
    expect(blind.stderr).toContain("voice/d.md exists and this session has not read it");
    expect(await current()).toContain("Two, then three.");

    // A note removed since it was read is not silently recreated; a second write confirms it.
    await c(["read", "voice/d.md"]);
    await c(["lock", "release"]);
    await a(["lock", "acquire"]);
    expect((await a(["rm", "voice/d.md"])).exitCode).toBe(0);
    await a(["lock", "release"]);
    await c(["lock", "acquire"]);
    expect((await write(c, "Five.")).stderr).toContain("voice/d.md was removed or moved since this session read it");
    expect((await write(c, "Five.")).exitCode).toBe(0);
  });
});
