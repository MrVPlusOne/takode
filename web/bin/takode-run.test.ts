import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import { createHostExecRoutes } from "../server/routes/host-exec.js";
import { validateCompanionAuth } from "../server/routes/auth.js";

/**
 * `takode run` end to end: the real CLI process against the real overrun
 * route on a local port. A command still running past its notify-after limit
 * wakes the session, again when its run time doubles, and keeps running; the
 * exit code is the command's. A command that ends in time sends nothing.
 */
describe("takode run", () => {
  let server: ReturnType<typeof Bun.serve>;
  let injected: Array<{ sessionId: string; text: string }>;
  let runs: Array<{ event: string; sessionId: string; command?: string; expectedMs?: number; id: string }>;

  beforeEach(() => {
    injected = [];
    runs = [];
    // Records what the CLI reports about the run; the real HostExec bookkeeping has its own tests.
    const hostExec = {
      startLocalRun: (sessionId: string, command: string, expectedMs: number) => {
        runs.push({ event: "start", sessionId, command, expectedMs, id: "run-1" });
        return "run-1";
      },
      endLocalRun: (sessionId: string, id: string) => runs.push({ event: "end", sessionId, id }),
    };
    const launcher = {
      getSession: (sessionId: string) => ({ sessionId }),
      getSessionNum: () => undefined,
      verifySessionAuthToken: (sessionId: string, token: string) => token === `token-${sessionId}`,
    };
    const app = new Hono();
    app.get("/api/takode/me", (c) => c.json({ sessionId: "worker", isOrchestrator: false }));
    app.route(
      "/api",
      createHostExecRoutes({
        launcher,
        wsBridge: {
          injectUserMessage: (sessionId: string, text: string) => (injected.push({ sessionId, text }), "sent"),
        },
        authenticateTakodeCaller: (c: any) => validateCompanionAuth(c, launcher as any, (id) => id, { required: true }),
        options: { hostExec },
      } as any),
    );
    server = Bun.serve({ port: 0, fetch: app.fetch });
  });

  afterEach(() => {
    server.stop(true);
  });

  async function runCli(args: string[]) {
    const takodePath = fileURLToPath(new URL("./takode.ts", import.meta.url));
    const child = spawn(process.execPath, [takodePath, "run", "--port", String(server.port), ...args], {
      env: { ...process.env, COMPANION_SESSION_ID: "worker", COMPANION_AUTH_TOKEN: "token-worker" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += String(chunk)));
    child.stderr.on("data", (chunk) => (stderr += String(chunk)));
    const [code] = await once(child, "close");
    return { code: code as number, stdout, stderr };
  }

  it("wakes the session at the limit and when the run time doubles, and keeps the command running", async () => {
    const result = await runCli(["--notify-after", "1s", "--", "sleep 2.6; echo finished; exit 4"]);
    expect(result).toMatchObject({ code: 4, stdout: "finished\n" });
    // Notices at 1s and 2s; the command ended before the third, at 4s.
    expect(injected.map((notice) => notice.sessionId)).toEqual(["worker", "worker"]);
    expect(injected[0]!.text).toContain("has taken 1s, past its 1s notify-after limit");
    expect(injected[0]!.text).toContain("$ sleep 2.6; echo finished; exit 4");
    expect(injected[1]!.text).toContain("has taken 2s");
  }, 15_000);

  it("sends nothing for a command that ends before its limit", async () => {
    const result = await runCli(["--notify-after", "5s", "--", "echo", "quick"]);
    expect(result).toMatchObject({ code: 0, stdout: "quick\n" });
    expect(injected).toEqual([]);
    // While it ran, it was one of the session's background jobs expected to take 5s, so the work
    // board waits for it instead of reporting the session as stalled.
    expect(runs).toEqual([
      { event: "start", sessionId: "worker", command: "echo quick", expectedMs: 5_000, id: "run-1" },
      { event: "end", sessionId: "worker", id: "run-1" },
    ]);
  });

  it("refuses a run without a limit or with a malformed one", async () => {
    expect((await runCli(["--", "true"])).code).toBe(1);
    const malformed = await runCli(["--notify-after", "soon", "--", "true"]);
    expect(malformed.code).toBe(1);
    expect(malformed.stderr).toContain("--notify-after");
  });
});
