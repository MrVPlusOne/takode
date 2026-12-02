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

  beforeEach(() => {
    injected = [];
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
  });

  it("refuses a run without a limit or with a malformed one", async () => {
    expect((await runCli(["--", "true"])).code).toBe(1);
    const malformed = await runCli(["--notify-after", "soon", "--", "true"]);
    expect(malformed.code).toBe(1);
    expect(malformed.stderr).toContain("--notify-after");
  });
});
