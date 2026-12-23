import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { text } from "node:stream/consumers";
import { join } from "node:path";
import { promisify } from "node:util";
import { HostAgent, type HostAgentOptions } from "./host-agent.js";
import { HostExec, HostExecError, type HostExecDeps } from "./host-exec.js";
import { HostLinkManager } from "./host-link-manager.js";
import { buildInstalledCliWrapper } from "../cli-wrapper-paths.js";
import { FakeHostLink } from "../test-fixtures/fake-host-link.js";
import { describeExecOutcome, HOST_EXEC_MESSAGE_TAG } from "../../shared/host-exec.js";
import type { SessionTimer } from "../timer-types.js";

const HOST_ID = "host-1";

/**
 * The user's shell from their passwd entry (getent on Linux, dscl on macOS),
 * which the exec script uses. Bun's `userInfo().shell` reports `$SHELL`
 * instead, and an agent session's `$SHELL` can differ from the passwd entry.
 */
async function passwdShell(): Promise<string> {
  const lookup =
    'u=$(id -un); getent passwd "$u" 2>/dev/null | cut -d: -f7; dscl . -read "/Users/$u" UserShell 2>/dev/null | sed "s/^UserShell: *//"';
  const { stdout } = await promisify(execFile)("/bin/sh", ["-c", lookup]);
  return stdout.split("\n").find(Boolean) ?? process.env.SHELL ?? "/bin/sh";
}

/** A check timer of session-a on `host`, created at `createdAt`. */
function timerOn(host: string, id: string, createdAt: number): SessionTimer {
  return {
    id,
    sessionId: "session-a",
    title: `watch ${host}`,
    description: "",
    type: "recurring",
    originalSpec: "every 5m",
    nextFireAt: createdAt + 300_000,
    intervalMs: 300_000,
    createdAt,
    fireCount: 0,
    check: { command: "test -f done", host, checksSinceWake: 0 },
  };
}

async function waitFor(condition: () => boolean | Promise<boolean>, timeoutMs = 8_000): Promise<void> {
  const started = Date.now();
  while (!(await condition())) {
    if (Date.now() - started > timeoutMs) throw new Error("Timed out waiting for condition");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/**
 * `takode exec` end to end inside one process: a real HostAgent runs the
 * commands in the test user's own login shell over an in-memory host link,
 * and HostExec records them in a temporary folder. HOME points at a
 * temporary folder whose login profiles are noisy, the way cluster profiles
 * are, and set a variable the command can see.
 */
describe("HostExec", () => {
  let manager: HostLinkManager;
  let agent: HostAgent | null;
  let links: FakeHostLink[];
  let dir: string;
  let notices: Array<{ sessionId: string; text: string }>;
  let changed: string[];
  let home: string;
  const saved = { SHELL: process.env.SHELL, HOME: process.env.HOME };

  beforeEach(async () => {
    manager = new HostLinkManager();
    links = [];
    notices = [];
    changed = [];
    dir = await mkdtemp(join(tmpdir(), "host-exec-"));
    home = await mkdtemp(join(tmpdir(), "host-exec-home-"));
    const profile = 'echo "profile banner"; echo "profile warning" >&2; export PROFILE_VAR=from-profile\n';
    for (const name of [".profile", ".bash_profile", ".zprofile"]) await writeFile(join(home, name), profile);
    process.env.HOME = home;
    // A node started by a scheduler may have no SHELL at all; the passwd entry decides.
    delete process.env.SHELL;
  });

  afterEach(async () => {
    agent?.stop();
    agent = null;
    process.env.HOME = saved.HOME;
    process.env.SHELL = saved.SHELL;
    await rm(dir, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  });

  function connectHost(extra: Partial<HostAgentOptions> = {}): void {
    agent = new HostAgent({
      ...extra,
      coordinatorUrl: "http://coordinator.test",
      token: "token",
      apiProxyPort: 45_678,
      reconnectDelayMs: 20,
      log: () => {},
      connect: () => {
        const link = new FakeHostLink(manager, HOST_ID);
        links.push(link);
        return link.agentSide;
      },
    });
    agent.start();
  }

  function createExec(overrides: Partial<HostExecDeps> = {}): HostExec {
    return new HostExec({
      links: manager,
      resolveHost: async (name) => (name === "cobalt" || name === HOST_ID ? { id: HOST_ID, name: "cobalt" } : null),
      machineNames: async () => ["devbox", "cobalt"],
      execDisabled: () => false,
      notify: (sessionId, text) => notices.push({ sessionId, text }),
      onSessionChange: (sessionId) => changed.push(sessionId),
      dir,
      ...overrides,
    });
  }

  const run = (exec: HostExec, command: string, extra: { cwd?: string; memoryLimitBytes?: number } = {}) =>
    exec.start({
      sessionId: "session-a",
      sessionNum: 7,
      questId: "q-1",
      host: "cobalt",
      command,
      ...(extra.cwd ? { cwd: extra.cwd } : {}),
      ...(extra.memoryLimitBytes ? { memoryLimitBytes: extra.memoryLimitBytes } : {}),
    });

  async function finished(exec: HostExec, id: string) {
    await waitFor(async () => (await exec.wait(id, 500))?.status !== "running");
    return exec.get(id)!;
  }

  // The basic contract: output (stdout and stderr together) and the exit code
  // come back, the call is recorded with its session and quest, and its
  // caller gets the result itself: the session is sent no message.
  it("runs a foreground command and records its outcome and output", async () => {
    connectHost();
    await waitFor(() => manager.status(HOST_ID).online);
    const exec = createExec();
    const started = await run(exec, "echo out; echo err >&2; sleep 1; exit 3");
    expect(started).toMatchObject({ id: "x-1", host: "cobalt", status: "running", sessionNum: 7, questId: "q-1" });
    const job = await finished(exec, started.id);
    expect(job).toMatchObject({ status: "exited", exitCode: 3, signal: null });
    expect(job.endedAt).not.toBeNull();
    const output = await exec.readOutput(job.id);
    expect(output?.output.split("\n").sort()).toEqual(["", "err", "out"]);
    expect(notices).toEqual([]);
    // Start and end both refresh the session's waits.
    await waitFor(() => changed.length > 1);
    expect(changed).toEqual(["session-a", "session-a"]);
    // The record survives on disk for the audit trail.
    const stored = JSON.parse(await readFile(join(dir, "jobs.json"), "utf-8"));
    expect(stored.jobs[0]).toMatchObject({
      id: "x-1",
      command: "echo out; echo err >&2; sleep 1; exit 3",
      exitCode: 3,
    });
  });

  // Records are written from cached bytes of finished commands, and saves asked for during a write
  // share the next one, so busy machines no longer serialize the whole file on every start and end.
  // The file must still hold every command's final state, readable by the next coordinator, and a
  // change reported after a command ended (a late memory-guard kill) must reach the file.
  it("keeps every command's final record on disk while many start and end at once", async () => {
    connectHost();
    await waitFor(() => manager.status(HOST_ID).online);
    const exec = createExec();
    const started = await Promise.all(Array.from({ length: 12 }, (_, index) => run(exec, `echo ${index}`)));
    for (const job of started) await finished(exec, job.id);
    const procId = JSON.parse(await readFile(join(dir, "jobs.json"), "utf-8")).jobs[0].procId;
    exec.memoryKilled(procId, {
      kind: "memory_kill",
      reason: "machine",
      processes: 1,
      bytes: 5,
      programs: ["echo"],
      usedBytes: 9,
      limitBytes: 10,
    });
    await finished(exec, (await run(exec, "true")).id);

    // A command counts as ended just before its record is written.
    const read = async () => JSON.parse(await readFile(join(dir, "jobs.json"), "utf-8"));
    await waitFor(async () => (await read()).jobs.at(-1).status === "exited");
    const stored = await read();
    expect(stored.nextId).toBe(14);
    expect(stored.jobs.map((job: { id: string; status: string }) => [job.id, job.status])).toEqual(
      Array.from({ length: 13 }, (_, index) => [`x-${index + 1}`, "exited"]),
    );
    expect(stored.jobs[0].memoryKill).toMatchObject({ reason: "machine", bytes: 5 });
    const restored = createExec();
    await restored.restore();
    expect(restored.list()).toEqual(exec.list());
  });

  // Sessions that start thousands of short commands an hour must not lose a longer one: dropped by
  // its start time, a command that ran while 500 others came and went was gone the moment it ended,
  // and its caller got "No command x-1" instead of its result (25 times in two days on one server).
  // Once read it goes like any other, and one nobody reads goes a few minutes after its end.
  it("keeps a finished command until its caller has read it, however many finished since it started", async () => {
    const ended = (index: number, startedAt: number, endedAt: number) => ({
      id: `x-${index}`,
      procId: `proc-${index}`,
      hostId: HOST_ID,
      host: "cobalt",
      command: "true",
      cwd: null,
      sessionId: "session-a",
      sessionNum: 7,
      questId: null,
      status: "exited",
      startedAt,
      endedAt,
      exitCode: 0,
      signal: null,
      error: null,
      outputBytes: 0,
    });
    const long = ended(1, 1_000, 900_000);
    const short = Array.from({ length: 600 }, (_, index) => ended(index + 2, 2_000 + index, 100_000 + index));
    await writeFile(join(dir, "jobs.json"), JSON.stringify({ nextId: 602, jobs: [long, ...short] }));
    connectHost();
    await waitFor(() => manager.status(HOST_ID).online);
    let now = 900_000;
    const exec = createExec({ now: () => now });
    await exec.restore();
    await finished(exec, (await run(exec, "true")).id);
    expect(exec.get("x-1")).not.toBeNull();
    expect(exec.get("x-2")).toBeNull();

    // 500 more end after it. Unread, it stays; read, the next start drops it.
    const later = Array.from({ length: 500 }, (_, index) => ended(index + 700, 890_000, 901_000 + index));
    await writeFile(join(dir, "jobs.json"), JSON.stringify({ nextId: 1300, jobs: [long, ...later] }));
    now = 950_000;
    const busy = createExec({ now: () => now });
    await busy.restore();
    await run(busy, "true");
    expect(busy.get("x-1")).not.toBeNull();
    await busy.readOutput("x-1");
    await run(busy, "true");
    expect(busy.get("x-1")).toBeNull();

    const idle = createExec({ now: () => now });
    await writeFile(join(dir, "jobs.json"), JSON.stringify({ nextId: 1300, jobs: [long, ...later] }));
    await idle.restore();
    now += 3_600_000;
    await run(idle, "true");
    expect(idle.get("x-1")).toBeNull();
  });

  // A coordinator that stopped mid-save leaves its temporary file behind (each save writes its own,
  // up to the size of the records file); the next coordinator removes them and nothing else.
  it("removes unfinished saves a previous coordinator left behind", async () => {
    const leftovers = ["jobs.json.4242.0d2c.tmp", "jobs.json.tmp"];
    for (const name of [...leftovers, "jobs.json.notes"]) await writeFile(join(dir, name), "{");
    await createExec().restore();
    expect((await readdir(dir)).sort()).toEqual(["jobs.json.notes", "logs"]);
  });

  // An exec'd command carries no session identity, so Takode's session-aware
  // CLIs must refuse plainly there. Before, a bare `quest` was "command not
  // found" (its folder was not on the login PATH), the full path failed with
  // "bun not found", and with Bun present the host port answered a bare 401.
  it("makes Takode's session CLIs say they have no session identity", async () => {
    const bin = join(home, ".companion", "bin");
    await mkdir(bin, { recursive: true });
    // The script path is never reached: the wrapper stops before starting Bun.
    for (const name of ["quest", "takode"]) {
      await writeFile(join(bin, name), buildInstalledCliWrapper(name, join(dir, `${name}.ts`)), { mode: 0o755 });
    }
    connectHost();
    await waitFor(() => manager.status(HOST_ID).online);
    const exec = createExec();
    const job = await finished(exec, (await run(exec, "quest feedback add q-1 --text note; takode board show")).id);
    expect(job.exitCode).toBe(1);
    expect((await exec.readOutput(job.id))?.output.trim().split("\n")).toEqual([
      "quest: takode exec carries no session identity; run it from your own session",
      "takode: takode exec carries no session identity; run it from your own session",
    ]);
  });

  // Commands run in the host user's home unless told otherwise; a leading ~ is
  // that home too, resolved by the host's shell, and a missing folder fails
  // with the shell's own message.
  it("runs in the host user's home or the folder given", async () => {
    connectHost();
    await waitFor(() => manager.status(HOST_ID).online);
    const exec = createExec();
    const inHome = await finished(exec, (await run(exec, "pwd")).id);
    expect((await exec.readOutput(inHome.id))?.output.trim()).toBe(home);
    const tilde = await finished(exec, (await run(exec, "pwd", { cwd: "~" })).id);
    expect(tilde.cwd).toBe("~");
    expect((await exec.readOutput(tilde.id))?.output.trim()).toBe(home);
    const given = await finished(exec, (await run(exec, "pwd", { cwd: dir })).id);
    expect((await exec.readOutput(given.id))?.output.trim()).toBe(dir);
    const missing = await finished(exec, (await run(exec, "pwd", { cwd: join(dir, "missing") })).id);
    expect(missing).toMatchObject({ status: "exited", exitCode: 1 });
    expect((await exec.readOutput(missing.id))?.output).toContain("missing");
  });

  // Commands run as a login shell of the user's own shell from their passwd
  // entry, even without SHELL, so their profile applies; what the profile
  // itself prints never reaches the command's output.
  it("runs in the user's own login shell without the profile's output", async () => {
    connectHost();
    await waitFor(() => manager.status(HOST_ID).online);
    const exec = createExec();
    const job = await finished(exec, (await run(exec, 'echo "$SHELL $PROFILE_VAR"; echo err >&2')).id);
    const output = (await exec.readOutput(job.id))?.output;
    expect(output?.split("\n").sort()).toEqual(["", `${await passwdShell()} from-profile`, "err"]);
  });

  // Long output shows both ends and names the lines left out, and the log
  // gives all of it or any range of lines or bytes.
  it("shows both ends of long output and gives all of it or a range", async () => {
    connectHost();
    await waitFor(() => manager.status(HOST_ID).online);
    const exec = createExec();
    const job = await finished(exec, (await run(exec, "seq 1 20000")).id);
    const all = Array.from({ length: 20000 }, (_, index) => `${index + 1}\n`).join("");
    const shown = (await exec.readOutput(job.id))!;
    expect(shown.truncated).toBe(true);
    const marker = shown.output.match(
      /\[\.\.\. lines (\d+)-(\d+) not shown; just those: `takode exec logs x-1 --lines \1-\2`/,
    );
    expect(marker).not.toBeNull();
    const [from, to] = [Number(marker![1]), Number(marker![2])];
    // The excerpt's lines and the hidden range together are exactly the output.
    const visible = shown.output.split("\n").filter((line) => /^\d+$/.test(line));
    expect(visible).toEqual([
      ...Array.from({ length: from - 1 }, (_, index) => `${index + 1}`),
      ...Array.from({ length: 20000 - to }, (_, index) => `${to + index + 1}`),
    ]);
    const read = async (options: Parameters<HostExec["readLog"]>[1]) =>
      text((await exec.readLog(job.id, options))!.stream);
    expect(await read({})).toBe(all);
    expect(await read({ lines: [from, to] })).toBe(
      all
        .split("\n")
        .slice(from - 1, to)
        .join("\n") + "\n",
    );
    expect(await read({ bytes: [1, 6] })).toBe("1\n2\n3\n");
  });

  // What a command prints stays on its machine: the coordinator gets the two ends, whatever the
  // size, and fetches the rest when someone reads the log. Before, all of it crossed the link as it
  // was printed, read or not, and 500 MB of base64 took the machine offline.
  it("leaves long output on the machine until someone asks for it", async () => {
    connectHost();
    await waitFor(() => manager.status(HOST_ID).online);
    const exec = createExec();
    const received = () =>
      links
        .flatMap((link) => link.frames)
        .reduce((sum, { to, frame }) => (to === "coordinator" ? sum + frame.length : sum), 0);
    const go = join(dir, "go");
    const started = await run(
      exec,
      `head -c 3000000 /dev/urandom | base64 | tr -d '\\n'; while [ ! -e ${go} ]; do sleep 0.1; done; echo; echo end`,
    );
    // While it runs, too, its progress and output so far can be read.
    await waitFor(async () => ((await exec.readOutput(started.id))?.bytes ?? 0) === 4_000_000, 20_000);
    expect(exec.get(started.id)).toMatchObject({ status: "running", outputBytes: expect.any(Number) });
    await writeFile(go, "");
    const job = await finished(exec, started.id);
    expect(job).toMatchObject({ status: "exited", exitCode: 0, outputBytes: 4_000_005 });
    const shown = (await exec.readOutput(job.id))!;
    expect(shown).toMatchObject({ bytes: 4_000_005, truncated: true });
    expect(shown.output).toMatch(/\nend\n$/);
    expect(received()).toBeLessThan(100_000);
    expect((await readFile(join(dir, "logs", `${job.id}.log`))).length).toBeLessThan(21_000);

    // After a coordinator restart, all of it is still there to read, and only then crosses.
    const later = createExec();
    await later.restore();
    expect((await later.readOutput(job.id, { tailLines: 1 }))?.output).toBe("end\n");
    expect(received()).toBeLessThan(200_000);
    const log = await text((await later.readLog(job.id))!.stream);
    expect(log).toHaveLength(4_000_005);
    expect(received()).toBeGreaterThan(3_000_000);

    // Offline, the ends are still shown, and the rest says why it is not.
    agent?.stop();
    agent = null;
    await waitFor(() => !manager.status(HOST_ID).online);
    expect((await later.readOutput(job.id))?.output).toBe(shown.output);
    // They also stand in for the log and its last lines, marked as partial unless they are exact.
    const offline = "The output of x-1 is on cobalt, which is offline now";
    const ends = (await later.readLog(job.id))!;
    expect(await text(ends.stream)).toBe(shown.output);
    expect(ends.partial).toContain(offline);
    await expect(later.readLog(job.id, { lines: [1, 2] })).rejects.toThrow(offline);
    await expect(later.readLog(job.id, { resume: true })).rejects.toMatchObject({ status: 503 });
  }, 60_000);

  // A log being read when the link drops goes on where it was once the machine is back.
  it("goes on reading a log after the link dropped", async () => {
    connectHost();
    await waitFor(() => manager.status(HOST_ID).online);
    const exec = createExec();
    // Not a million: macOS's seq prints that as 1e+06, twice.
    const job = await finished(exec, (await run(exec, "seq 1 999999")).id);
    const chunks: Buffer[] = [];
    for await (const chunk of (await exec.readLog(job.id))!.stream) {
      if (chunks.length === 2) links.at(-1)!.drop();
      chunks.push(chunk as Buffer);
    }
    const lines = Buffer.concat(chunks).toString().trimEnd().split("\n");
    expect(lines).toHaveLength(999_999);
    expect(lines.every((line, index) => line === String(index + 1))).toBe(true);
    expect(links.length).toBeGreaterThan(1);
  });

  // A node from before outputs stayed on the machine sends everything; the coordinator keeps it
  // and shows and serves it the same way.
  it("keeps the output here for a node that cannot keep it", async () => {
    connectHost({ linkFeatures: ["text", "deflate"] });
    await waitFor(() => manager.status(HOST_ID).online);
    const exec = createExec();
    const job = await finished(exec, (await run(exec, "seq 1 20000")).id);
    expect((await exec.readOutput(job.id))?.output).toContain("not shown; just those: `takode exec logs x-1 --lines");
    agent?.stop();
    agent = null;
    expect(await text((await exec.readLog(job.id, { lines: [9_000, 9_001] }))!.stream)).toBe("9000\n9001\n");
    expect((await exec.readOutput(job.id, { tailLines: 2 }))?.output).toBe("19999\n20000\n");
  });

  // Links drop for seconds (a relay reconnects, the coordinator restarts): a command started just
  // then waits for the machine instead of failing its caller, and one already running goes on.
  it("carries running and new commands over a short link drop", async () => {
    connectHost({ reconnectDelayMs: 400 });
    await waitFor(() => manager.status(HOST_ID).online);
    const exec = createExec();
    const before = await run(exec, "sleep 0.2; echo before");
    links.at(-1)!.drop();
    expect(manager.status(HOST_ID).online).toBe(false);
    const during = await run(exec, "echo during");
    expect((await finished(exec, before.id)).exitCode).toBe(0);
    expect((await finished(exec, during.id)).exitCode).toBe(0);
    expect((await exec.readOutput(before.id))?.output).toBe("before\n");
    expect((await exec.readOutput(during.id))?.output).toBe("during\n");
  });

  // The last lines of a log are often all in the end that is kept, which then needs no note.
  it("gives the exact last lines of a log while the machine is offline when it kept them", async () => {
    connectHost();
    await waitFor(() => manager.status(HOST_ID).online);
    const exec = createExec();
    const job = await finished(exec, (await run(exec, "seq 1 20000")).id);
    agent?.stop();
    agent = null;
    await waitFor(() => !manager.status(HOST_ID).online);
    const exact = (await exec.readOutput(job.id, { tailLines: 2 }))!;
    expect(exact.output).toBe("19999\n20000\n");
    expect(exact.note).toBeUndefined();
    const beyond = (await exec.readOutput(job.id, { tailLines: 15_000 }))!;
    expect(beyond.output.endsWith("19999\n20000\n")).toBe(true);
    expect(beyond.note).toContain("offline now");
  });

  // While it waits for a machine to come back, a new command has no id its caller could stop it by.
  // A caller that gave up (a tool timeout) and tries again must not have it run twice.
  it("does not start a command whose caller went away while it waited for the machine", async () => {
    connectHost({ reconnectDelayMs: 600 });
    await waitFor(() => manager.status(HOST_ID).online);
    const exec = createExec();
    const marker = join(dir, "ran");
    links.at(-1)!.drop();
    const caller = new AbortController();
    const input = { sessionId: "session-a", sessionNum: 7, questId: null, host: "cobalt" };
    const start = exec.start({ ...input, command: `echo x >> ${marker}`, signal: caller.signal });
    setTimeout(() => caller.abort(), 100);
    await expect(start).rejects.toThrow("The caller went away");
    await waitFor(() => manager.status(HOST_ID).online);
    await finished(exec, (await run(exec, "sleep 0.3")).id);
    await expect(readFile(marker)).rejects.toThrow("ENOENT");
    expect(exec.list()).toHaveLength(1);
  });

  // A request whose answer was lost is sent again with its id: the session gets the command it
  // started, also from the next coordinator, and only for that id and session.
  it("starts a command once however often its request arrives", async () => {
    connectHost();
    await waitFor(() => manager.status(HOST_ID).online);
    const exec = createExec();
    const request = (sessionId: string, requestId: string) => ({
      sessionId,
      sessionNum: 7,
      questId: null,
      host: "cobalt",
      command: "echo once",
      requestId,
    });
    const [first, again] = await Promise.all([
      exec.start(request("session-a", "r1")),
      exec.start(request("session-a", "r1")),
    ]);
    expect(again.id).toBe(first.id);
    await finished(exec, first.id);
    expect((await exec.start(request("session-a", "r1"))).id).toBe(first.id);
    expect((await exec.start(request("session-b", "r1"))).id).not.toBe(first.id);
    expect((await exec.start(request("session-a", "r2"))).id).not.toBe(first.id);
    const next = createExec();
    await next.restore();
    expect((await next.start(request("session-a", "r1"))).id).toBe(first.id);
  });

  // Right after a restart no machine has connected yet; a command started then waits for its
  // machine, and one waiting when the server stops is told to ask the next one.
  it("carries a new command over a coordinator restart", async () => {
    connectHost({ reconnectDelayMs: 300 });
    await waitFor(() => manager.status(HOST_ID).online);
    const before = createExec();
    links.at(-1)!.drop();
    const waiting = run(before, "echo never");
    before.releaseWaits();
    await expect(waiting).rejects.toMatchObject({ status: 503, message: "The server is restarting" });

    manager = new HostLinkManager();
    const exec = createExec();
    expect(manager.status(HOST_ID).lastSeenAt).toBeNull();
    const job = await finished(exec, (await run(exec, "echo hello")).id);
    expect((await exec.readOutput(job.id))?.output).toBe("hello\n");
  });

  // A running command is the session's work in progress, which its waits and
  // the board's stall check show, but its end sends no message: its caller
  // (often the agent's own background shell) gets the result, so the command
  // is not something that starts the session's next turn.
  it("counts a running command as work in progress that sends no message", async () => {
    connectHost();
    await waitFor(() => manager.status(HOST_ID).online);
    const exec = createExec();
    const started = await run(exec, "sleep 0.3");
    expect(exec.backgroundTasks("session-a")?.tasks).toEqual([
      expect.objectContaining({ taskId: started.id, description: expect.stringContaining("takode exec on cobalt") }),
    ]);
    expect(exec.backgroundTasks("session-a", { notifyingOnly: true })).toBeNull();
    await finished(exec, started.id);
    expect(exec.backgroundTasks("session-a")?.tasks).toEqual([]);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(notices).toEqual([]);
  });

  // `--notify-after` declares how long a command should take; the board's stall check waits for it
  // that long. takode exec records it with the job; takode run (a command on the session's own
  // machine, which Takode doesn't otherwise see) reports its start and end.
  it("counts commands started with --notify-after as expected to take that long", async () => {
    connectHost();
    await waitFor(() => manager.status(HOST_ID).online);
    let now = 1_000;
    const exec = createExec({ now: () => now });
    const started = await exec.start({
      sessionId: "session-a",
      sessionNum: 7,
      questId: null,
      host: "cobalt",
      command: "sleep 0.3",
      notifyAfterMs: 7_200_000,
    });
    expect(exec.backgroundTasks("session-a")?.tasks).toEqual([
      expect.objectContaining({ taskId: started.id, expectedMs: 7_200_000 }),
    ]);
    await finished(exec, started.id);

    const runId = exec.startLocalRun("session-a", "python bench.py", 7_200_000);
    expect(exec.backgroundTasks("session-a")?.tasks).toEqual([
      { taskId: runId, description: "takode run: python bench.py", startedAt: 1_000, expectedMs: 7_200_000 },
    ]);
    // It ends no session's turn, and only its session can end it.
    expect(exec.backgroundTasks("session-a", { notifyingOnly: true })).toBeNull();
    exec.endLocalRun("session-b", runId);
    expect(exec.backgroundTasks("session-a")?.tasks).toHaveLength(1);
    exec.endLocalRun("session-a", runId);
    expect(exec.backgroundTasks("session-a")?.tasks).toEqual([]);

    // A run whose caller died without saying so stops counting once its wait is over.
    exec.startLocalRun("session-a", "python bench.py", 7_200_000);
    now += 7_200_000;
    expect(exec.backgroundTasks("session-a")?.tasks).toEqual([]);
  });

  // A command dies with its caller, like a local one. A caller killed outright
  // (SIGKILL, a crashed agent) cannot stop it, so a command nobody asks about
  // for the caller-gone window is stopped and its outcome says why; one whose
  // caller keeps waiting runs on. Nobody is left to see that outcome, so the
  // session is told once (which timers go with it is covered in exec-caller-gone.test.ts).
  it("stops a command whose caller stopped asking about it and tells its session", async () => {
    connectHost();
    await waitFor(() => manager.status(HOST_ID).online);
    const cancelled: string[] = [];
    const timers = {
      listTimers: () => [timerOn("cobalt", "t1", Date.now()), timerOn("devbox", "t2", Date.now())],
      cancelTimer: async (_sessionId: string, timerId: string) => {
        cancelled.push(timerId);
        return true;
      },
    };
    const exec = createExec({ callerGoneMs: 300, callerCheckMs: 50, timers });
    const abandoned = await run(exec, "sleep 30");
    const waitedFor = await run(exec, "sleep 1.5; echo done");
    let waited = exec.get(waitedFor.id)!;
    // The caller's long polls, each shorter than the window, keep it alive.
    while (waited.status === "running") waited = (await exec.wait(waitedFor.id, 200))!;
    expect(waited).toMatchObject({ status: "exited", exitCode: 0 });
    expect(waited.callerGone).toBeUndefined();
    // Polled without waiting: a wait would count as its caller asking.
    await waitFor(() => exec.get(abandoned.id)?.status !== "running");
    const stopped = exec.get(abandoned.id)!;
    expect(stopped.callerGone).toBe(true);
    expect(describeExecOutcome(stopped)).toBe("stopped: its caller went away");
    await waitFor(() => notices.length === 1);
    expect(notices[0]).toMatchObject({ sessionId: "session-a" });
    expect(notices[0]!.text).toMatch(/^\[Command stopped\] x-1 on cobalt was stopped: nothing was waiting for it/);
    // The timer's check names neither the command's id nor a path it used, so it
    // may watch something else: kept, and named in the notice.
    expect(notices[0]!.text).toContain('Kept t1 "watch cobalt"');
    expect(cancelled).toEqual([]);
  });

  // Killing a command stops everything it started, not just its shell.
  // A server shutdown waits for requests it accepted, and a foreground caller's wait could hold it
  // 30 s. Released waits answer at once with the command still running; it carries on for the next server.
  it("answers waiting callers at once when the server shuts down, leaving the command running", async () => {
    connectHost();
    await waitFor(() => manager.status(HOST_ID).online);
    const exec = createExec();
    const started = await run(exec, "sleep 30");
    const waiting = exec.wait(started.id, 30_000);
    const before = performance.now();
    exec.releaseWaits();
    expect((await waiting)?.status).toBe("running");
    expect(performance.now() - before).toBeLessThan(1_000);
    exec.kill(started.id);
    await finished(exec, started.id);
  });

  // The reported leak: `timeout ... run.sh | tee` moved out of the shell's
  // process group, so killing the group ended only the shell. Here one pipeline
  // stage moves to a group of its own the way GNU timeout does, and another
  // child starts a session of its own the way setsid does.
  it("kills the command and the processes it started", async () => {
    connectHost();
    await waitFor(() => manager.status(HOST_ID).online);
    const exec = createExec();
    const leave = join(dir, "leave.pl");
    await writeFile(
      leave,
      'use POSIX (); my ($mode, $file) = @ARGV; if ($mode eq "group") { setpgrp(0, 0) } else { POSIX::setsid() }\n' +
        'open(my $fh, ">", $file) or die; print $fh $$; close $fh; sleep 60;\n',
    );
    const pidFile = (name: string) => join(dir, `${name}.pid`);
    const started = await run(
      exec,
      `sleep 30 & echo $! > ${pidFile("plain")}; perl ${leave} group ${pidFile("group")} | cat & ` +
        `perl ${leave} session ${pidFile("session")} & wait`,
    );
    let childPids: number[] = [];
    await waitFor(async () => {
      childPids = await Promise.all(
        ["plain", "group", "session"].map(async (name) =>
          Number(await readFile(pidFile(name), "utf-8").catch(() => "0")),
        ),
      );
      return childPids.every((pid) => pid > 0);
    });
    exec.kill(started.id);
    const job = await finished(exec, started.id);
    expect(job).toMatchObject({ status: "exited", signal: "SIGTERM" });
    await waitFor(() =>
      childPids.every((pid) => {
        try {
          process.kill(pid, 0);
          return false;
        } catch {
          return true;
        }
      }),
    );
  });

  // `--memory-limit` end to end: the command's workers pass its limit, the
  // node kills them all, and the outcome its session reads says why. The
  // machine-wide check reads nothing, so only the command's limit can act.
  it("kills a command over its memory limit and says so in its outcome", async () => {
    const MB = 2 ** 20;
    connectHost({ guardMemory: { readMemory: async () => null } });
    await waitFor(() => manager.status(HOST_ID).online);
    const exec = createExec();
    manager.onMemoryKill = (_host, procId, kill) => void exec.memoryKilled(procId, kill);
    const worker = `${JSON.stringify(process.execPath)} -e 'const b = Buffer.alloc(80e6, 1); setInterval(() => b[0]++, 1000)'`;
    const started = await run(exec, `${worker} & ${worker} & wait`, { memoryLimitBytes: 100 * MB });
    expect(started.memoryLimitBytes).toBe(100 * MB);
    const job = await finished(exec, started.id);
    expect(job).toMatchObject({ signal: "SIGKILL", memoryKill: { reason: "command_limit" } });
    expect(job.memoryKill!.bytes).toBeGreaterThan(100 * MB);
    expect(describeExecOutcome(job)).toMatch(/^killed for using \d+ MB, over its 100 MB memory limit \(.+\)$/);
  });

  // A node too old to enforce a limit (or without its memory guard) would run the command uncapped; it is refused.
  it("refuses a memory limit on a node that cannot enforce it", async () => {
    connectHost();
    await waitFor(() => manager.status(HOST_ID).online);
    const exec = createExec();
    await expect(run(exec, "true", { memoryLimitBytes: 2 ** 30 })).rejects.toMatchObject({ status: 409 });
    expect(exec.list()).toEqual([]);
  });

  // The user's off switch, unknown names and an offline host are refused before anything starts.
  it("refuses machines that are turned off, unknown or offline", async () => {
    const offline = createExec({ dropWaitMs: 0 });
    await expect(run(offline, "true")).rejects.toMatchObject({ status: 409, message: "Host cobalt is offline" });
    const disabled = createExec({ execDisabled: () => true });
    await expect(run(disabled, "true")).rejects.toMatchObject({ status: 403 });
    await expect(
      offline.start({
        sessionId: "s",
        sessionNum: null,
        questId: null,
        host: "nope",
        command: "true",
      }),
    ).rejects.toEqual(new HostExecError(404, "No machine named nope; machines: devbox, cobalt"));
    expect(offline.list()).toEqual([]);
  });

  // A restarted coordinator takes over a running command: it keeps running on
  // the host, its output continues in the same log and its end is recorded.
  // Timer checks: a short command run for its exit code and output, with no
  // job record (a check every few minutes would crowd out the audit trail),
  // stopped at its time limit, and an error instead of a throw when it cannot run.
  it("runs a timer check for its exit code and output without recording a job", async () => {
    connectHost();
    await waitFor(() => manager.status(HOST_ID).online);
    const exec = createExec();
    const result = await exec.check({ host: "cobalt", command: "echo 3/16 done; exit 1", timeoutMs: 10_000 });
    expect(result).toEqual({ exitCode: 1, output: "3/16 done\n" });
    const inFolder = await exec.check({ host: "cobalt", command: "pwd", cwd: dir, timeoutMs: 10_000 });
    expect(inFolder.output.trim()).toBe(dir);
    // A check is its session's own command: the session's Takode identity reaches it, so a check
    // that calls takode or quest is authenticated (a takode exec command gets none).
    const identity = await exec.check({
      host: "cobalt",
      command: 'echo "$COMPANION_SESSION_ID $COMPANION_AUTH_TOKEN ${TAKODE_EXEC_JOB:-no-job}"',
      timeoutMs: 10_000,
      env: { COMPANION_SESSION_ID: "session-7", COMPANION_AUTH_TOKEN: "token-7" },
    });
    expect(identity.output.trim()).toBe("session-7 token-7 no-job");
    expect(exec.list()).toEqual([]);
    expect(changed).toEqual([]);
  });

  it("stops a timer check at its time limit and reports machines it cannot run on", async () => {
    connectHost();
    await waitFor(() => manager.status(HOST_ID).online);
    const exec = createExec();
    const slow = await exec.check({ host: "cobalt", command: "echo started; sleep 30", timeoutMs: 300 });
    expect(slow.exitCode).toBeNull();
    expect(slow.error).toMatch(/its time limit/);
    expect(slow.output).toBe("started\n");

    const unknown = await exec.check({ host: "nowhere", command: "true", timeoutMs: 1_000 });
    expect(unknown).toMatchObject({ exitCode: null, error: expect.stringContaining("No machine named nowhere") });
    const off = await createExec({ execDisabled: () => true }).check({
      host: "cobalt",
      command: "true",
      timeoutMs: 1_000,
    });
    expect(off.error).toContain("turned off");
  });

  it("takes over a running command after a coordinator restart", async () => {
    connectHost();
    await waitFor(() => manager.status(HOST_ID).online);
    const first = createExec();
    const started = await run(first, "echo before; sleep 0.5; echo after");
    await waitFor(async () => (await first.readOutput(started.id))?.output === "before\n");

    manager = new HostLinkManager();
    const second = createExec();
    await second.restore();
    links.at(-1)!.drop();
    const job = await finished(second, started.id);
    expect(job).toMatchObject({ status: "exited", exitCode: 0 });
    expect((await second.readOutput(job.id))?.output).toBe("before\nafter\n");
    expect(notices).toEqual([]);
    // New ids continue after the restored ones.
    expect((await run(second, "true")).id).toBe("x-2");
  });

  // A command started with the retired --background flag has no caller: the
  // coordinator that takes it over lets it run to the end, however long, and
  // tells its session the outcome, as that flag promised.
  it("finishes a command started with the retired --background flag and tells its session", async () => {
    connectHost();
    await waitFor(() => manager.status(HOST_ID).online);
    const first = createExec();
    const started = await run(first, "echo legacy; sleep 0.6");
    // What an earlier coordinator saved for a background command.
    const path = join(dir, "jobs.json");
    const stored = JSON.parse(await readFile(path, "utf-8"));
    stored.jobs[0].background = true;
    await writeFile(path, JSON.stringify(stored));

    manager = new HostLinkManager();
    const second = createExec({ callerGoneMs: 100, callerCheckMs: 20 });
    await second.restore();
    links.at(-1)!.drop();
    expect(second.backgroundTasks("session-a", { notifyingOnly: true })?.tasks).toHaveLength(1);
    // Nobody asks about it, yet it is not stopped as abandoned.
    await waitFor(() => second.get(started.id)?.status !== "running");
    const job = second.get(started.id)!;
    expect(job).toMatchObject({ status: "exited", exitCode: 0 });
    expect(job).not.toHaveProperty("background");
    await waitFor(() => notices.length === 1);
    expect(notices[0]!.text).toContain(`${HOST_EXEC_MESSAGE_TAG} x-1 on cobalt: exit 0`);
    expect(notices[0]!.text).toContain("legacy");
  });
});
