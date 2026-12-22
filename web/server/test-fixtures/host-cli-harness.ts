import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { Hono } from "hono";
import { HTTP_IDLE_TIMEOUT_SECONDS, requestForApp } from "../http-idle-timeout.js";
import { HostAgent } from "../remote-host/host-agent.js";
import { HostExec } from "../remote-host/host-exec.js";
import { HostLinkManager } from "../remote-host/host-link-manager.js";
import type { RouteContext } from "../routes/context.js";
import { createHostExecRoutes } from "../routes/host-exec.js";
import { createHostFilesRoutes } from "../routes/host-files.js";
import { FakeHostLink } from "./fake-host-link.js";

const HOST_ID = "host-1";

/**
 * A server and one other machine, `cobalt`, in one process, for running the
 * `takode exec` and `takode cp` commands against the real routes over HTTP. A
 * real node answers over an in-memory link. Both machines are this one; the
 * other machine's files are in a folder of its own.
 */
export class HostCliHarness {
  readonly links: FakeHostLink[] = [];
  /** Turn commands and copies on the machine off, as in Settings. */
  disabled = false;
  /** Sees every request before the server does; a thrown error or a response takes its place. */
  onRequest: ((path: string, init?: RequestInit) => void | Response | Promise<void | Response>) | null = null;
  /** Called when a request was answered, before the command sees the answer. */
  onAnswer: ((path: string) => void) | null = null;
  exec!: HostExec;
  private manager!: HostLinkManager;
  private agent!: HostAgent;
  private app!: Hono;
  private readonly http = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: HTTP_IDLE_TIMEOUT_SECONDS,
    fetch: (request, server) => this.app.fetch(requestForApp(request, server)),
  });
  private readonly saved = {
    temporary: process.env.TMPDIR,
    id: process.env.COMPANION_SESSION_ID,
    token: process.env.COMPANION_AUTH_TOKEN,
  };

  private constructor(
    /** This machine's folder for the test, with an empty folder `here`. */
    readonly dir: string,
    /** The other machine's folder, in its home, with an empty folder `data`. */
    readonly home: string,
  ) {}

  get base(): string {
    return `http://127.0.0.1:${this.http.port}/api`;
  }

  /** `home` as named on the command line. */
  get remote(): string {
    return `cobalt:${basename(this.home)}`;
  }

  static async start(): Promise<HostCliHarness> {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "host-cli-")));
    const harness = new HostCliHarness(dir, await realpath(await mkdtemp(join(homedir(), "host-cli-"))));
    await mkdir(join(harness.home, "data"));
    await mkdir(join(dir, "here"));
    // Of its own, so tests see only their own temporary files.
    await mkdir(join(dir, "tmp"));
    process.env.TMPDIR = join(dir, "tmp");
    process.env.COMPANION_SESSION_ID = "session-a";
    process.env.COMPANION_AUTH_TOKEN = "token";
    harness.startServer();
    harness.startNode();
    await harness.online();
    const send = fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const answer = await harness.onRequest?.(new URL(url).pathname, init);
      if (answer) return answer;
      const response = await send(url, init);
      harness.onAnswer?.(new URL(url).pathname);
      return response;
    });
    return harness;
  }

  /** A fresh server, as after a restart when one was running: it takes over what the last one saved. */
  startServer(): void {
    this.manager = new HostLinkManager();
    this.exec = new HostExec({
      links: this.manager,
      resolveHost: async (name) => (name === "cobalt" ? { id: HOST_ID, name } : null),
      machineNames: async () => ["cobalt"],
      execDisabled: () => this.disabled,
      notify: () => {},
      dir: join(this.dir, "exec"),
    });
    const ctx = {
      authenticateTakodeCaller: () => ({ callerId: "session-a", caller: { isOrchestrator: false } }),
      launcher: { getSessionNum: () => 4 },
      wsBridge: { getSession: () => null },
      options: { hostExec: this.exec },
    } as unknown as RouteContext;
    this.app = new Hono().route("/api", createHostExecRoutes(ctx)).route("/api", createHostFilesRoutes(ctx));
  }

  startNode(reconnectDelayMs = 50): void {
    this.agent = new HostAgent({
      coordinatorUrl: "http://coordinator.test",
      token: "token",
      apiProxyPort: 45_678,
      reconnectDelayMs,
      hostOperations: false,
      log: () => {},
      connect: () => {
        const link = new FakeHostLink(this.manager, HOST_ID);
        this.links.push(link);
        return link.agentSide;
      },
    });
    this.agent.start();
  }

  /** Cut the link; the node connects again by itself. */
  drop(): void {
    this.links.at(-1)!.drop();
  }

  async stopNode(): Promise<void> {
    await this.agent.stop();
    await waitFor(() => !this.manager.status(HOST_ID).online);
  }

  online(): Promise<void> {
    return waitFor(() => this.manager.status(HOST_ID).online);
  }

  async stop(): Promise<void> {
    vi.unstubAllGlobals();
    await this.http.stop(true);
    await this.agent.stop();
    for (const [name, value] of [
      ["TMPDIR", this.saved.temporary],
      ["COMPANION_SESSION_ID", this.saved.id],
      ["COMPANION_AUTH_TOKEN", this.saved.token],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.removeAllListeners(signal);
    await rm(this.dir, { recursive: true, force: true });
    await rm(this.home, { recursive: true, force: true });
  }
}

export async function waitFor(condition: () => boolean | Promise<boolean>, timeoutMs = 8_000): Promise<void> {
  const started = Date.now();
  while (!(await condition())) {
    if (Date.now() - started > timeoutMs) throw new Error("Timed out waiting for condition");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
