import { rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { HostCliHarness, waitFor } from "../server/test-fixtures/host-cli-harness.js";
import { handleExec } from "./takode-exec.js";

/**
 * `takode exec logs` through the real command, routes and node. A log is
 * usually saved to a file, so one that broke off must never look complete.
 */
describe("takode exec logs", () => {
  let harness: HostCliHarness;
  let id: string;
  let written: string;
  let errors: string[];
  // Up to 999999: macOS's seq prints a million as 1e+06, twice.
  const all = Array.from({ length: 999_999 }, (_, index) => `${index + 1}\n`).join("");
  /** Called with each piece the command writes. */
  let onWrite: (() => void) | null;

  beforeEach(async () => {
    harness = await HostCliHarness.start();
    const input = { sessionId: "session-a", sessionNum: 4, questId: null, host: "cobalt" };
    id = (await harness.exec.start({ ...input, command: "seq 1 999999" })).id;
    await waitFor(async () => (await harness.exec.wait(id, 500))?.status === "exited");
    process.exitCode = 0;
    written = "";
    errors = [];
    onWrite = null;
    vi.spyOn(process.stdout, "write").mockImplementation(((chunk: Uint8Array | string) => {
      written += Buffer.from(chunk as Uint8Array).toString();
      onWrite?.();
      return true;
    }) as never);
    vi.spyOn(console, "error").mockImplementation((line: string) => void errors.push(line));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    process.exitCode = 0;
    await harness.stop();
  });

  const logs = (...args: string[]) => handleExec(harness.base, ["logs", id, ...args]);

  it("prints the whole log or a part of it", async () => {
    await logs();
    expect(written === all).toBe(true);
    written = "";
    await logs("--lines", "10-11");
    expect(written).toBe("10\n11\n");
    expect(process.exitCode).toBe(0);
  });

  // Before, the answer simply ended when the file was gone, and the command exited 0 with part of
  // the log.
  it("fails when the rest of a log cannot be had", async () => {
    const { jobs } = JSON.parse(await readFile(join(harness.dir, "exec", "jobs.json"), "utf-8"));
    const kept = join(homedir(), ".companion", "exec-output", `${jobs[0].procId}.log`);
    onWrite = () => rmSync(kept, { force: true });
    await expect(logs()).rejects.toThrow(
      /^Only \d+ of 6888888 bytes of the log came; the rest is --bytes \d+-6888888: cobalt no longer has the output/,
    );
    expect(all.startsWith(written)).toBe(true);
  });

  // The server stops in the middle: the next one is asked for exactly the rest, once the machine
  // has connected to it.
  it("goes on with the next server after a restart", async () => {
    let restarted = false;
    harness.onRequest = async (path) => {
      if (!path.endsWith("/log") || restarted) return;
      restarted = true;
      const log = (await harness.exec.readLog(id))!;
      const start = (await log.stream[Symbol.asyncIterator]().next()).value;
      const broken = new ReadableStream({
        pull(controller) {
          if (written) controller.error(new Error("connection closed"));
          else controller.enqueue(start);
        },
      });
      const headers = { "x-takode-log-offset": "0", "x-takode-log-length": String(log.length) };
      harness.startServer();
      await harness.exec.restore();
      harness.drop();
      return new Response(broken, { headers });
    };
    await logs();
    expect(restarted).toBe(true);
    expect(written === all).toBe(true);
  }, 20_000);

  // Offline, both ends are better than nothing, but a script must see that they are not the log.
  it("shows the kept ends of a log on an offline machine and fails", async () => {
    await harness.stopNode();
    await logs();
    expect(written).toMatch(/^1\n2\n[^]*not shown[^]*\n999999\n$/);
    expect(errors.join()).toContain("is on cobalt, which is offline now; this is only the start and end of it");
    expect(process.exitCode).toBe(1);

    process.exitCode = 0;
    written = "";
    await logs("--tail", "2");
    expect(written).toBe("999998\n999999\n");
    expect(process.exitCode).toBe(0);
  });

  // The caller is killed while its command waits for the machine to come back: nothing may start.
  it("does not start a command whose caller was killed while it waited", async () => {
    harness.drop(); // the node is back in 50 ms
    const caller = new AbortController();
    const asked = fetch(`${harness.base}/takode/exec`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ host: "cobalt", command: "echo hello" }),
      signal: caller.signal,
    });
    setTimeout(() => caller.abort(), 20);
    await expect(asked).rejects.toThrow();
    await harness.online();
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(harness.exec.list().map((job) => job.id)).toEqual([id]);
  });

  // A command started while the server restarts reaches the next one, and only once.
  it("starts a command although the server was away when it was asked", async () => {
    let failures = 0;
    harness.onRequest = (path) => {
      if (path === "/api/takode/exec" && failures++ === 0) throw new TypeError("connection refused");
    };
    await handleExec(harness.base, ["--host", "cobalt", "--", "echo hello"]);
    expect(written).toBe("hello\n");
    expect(failures).toBe(2);
    expect(harness.exec.list()).toHaveLength(2);
  });
});
