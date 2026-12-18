import { Hono } from "hono";
import { API_PROXY_RELAYS_ENCODING_HEADER } from "../../shared/host-protocol.js";
import { compressApiJson } from "../browser-response-compression.js";
import { HOST_HOP_TIMING_METRIC } from "../latency-log.js";
import { insecureCoordinatorUrlProblem, startApiProxy } from "./host-agent.js";

describe("insecureCoordinatorUrlProblem", () => {
  // The host token and all session traffic cross this link, so plain http is
  // only accepted on this machine (or a local tunnel) unless explicitly allowed.
  it("accepts https and loopback http and refuses other plain http unless allowed", () => {
    expect(insecureCoordinatorUrlProblem("https://takode.example.com", false)).toBeNull();
    expect(insecureCoordinatorUrlProblem("http://127.0.0.1:3456", false)).toBeNull();
    expect(insecureCoordinatorUrlProblem("http://localhost:3456", false)).toBeNull();
    expect(insecureCoordinatorUrlProblem("http://10.0.0.5:3456", false)).toContain("not encrypted");
    expect(insecureCoordinatorUrlProblem("http://10.0.0.5:3456", true)).toBeNull();
    expect(insecureCoordinatorUrlProblem("ftp://host", true)).toContain("must start with https:// or http://");
    expect(insecureCoordinatorUrlProblem("not a url", false)).toContain("Not a valid coordinator URL");
  });
});

describe("startApiProxy", () => {
  /** A loopback port nothing listens on yet. */
  function freePort(): number {
    const probe = Bun.serve({ port: 0, fetch: () => new Response() });
    const port = probe.port!;
    probe.stop(true);
    return port;
  }

  // Sessions on a host keep running while the coordinator restarts, so their
  // CLI calls wait for it instead of failing: a request is held while the host
  // link is down, sent again while the coordinator's port refuses connections,
  // and delivered exactly once when the coordinator is back.
  it("holds a request while the coordinator is away and delivers it once when it returns", async () => {
    const port = freePort();
    let connected = false;
    const proxy = startApiProxy({
      coordinatorUrl: `http://127.0.0.1:${port}`,
      port: 0,
      coordinatorConnected: () => connected,
      waitMs: 10_000,
    });
    const received: string[] = [];
    let coordinator: ReturnType<typeof Bun.serve> | null = null;
    try {
      const pending = fetch(`http://127.0.0.1:${proxy.port}/api/quests`, { method: "POST", body: "write once" });
      await Bun.sleep(300);
      // The link is back but the coordinator's port still refuses connections.
      connected = true;
      await Bun.sleep(300);
      coordinator = Bun.serve({
        port,
        fetch: async (request) => {
          received.push(await request.text());
          return new Response("ok");
        },
      });
      const response = await pending;
      expect(await response.text()).toBe("ok");
      expect(received).toEqual(["write once"]);
      expect(response.headers.get("server-timing")).toContain(HOST_HOP_TIMING_METRIC);
    } finally {
      coordinator?.stop(true);
      proxy.stop();
    }
  });

  // A coordinator that stays away does not hold the request forever. The
  // answer is a JSON error, which agent CLIs print as the reason; a plain-text
  // body left them showing only the status text "Bad Gateway".
  it("fails the request after the wait", async () => {
    const proxy = startApiProxy({
      coordinatorUrl: `http://127.0.0.1:${freePort()}`,
      port: 0,
      coordinatorConnected: () => true,
      waitMs: 300,
    });
    try {
      const response = await fetch(`http://127.0.0.1:${proxy.port}/api/quests`);
      expect(response.status).toBe(502);
      expect(((await response.json()) as { error: string }).error).toContain("is unreachable");
    } finally {
      proxy.stop();
    }
  });

  // The agent CLI decides how long to wait: a spawn waits for a create whose
  // worktree checkout takes minutes, so the proxy has no timeout of its own
  // (Bun's fetch would give up after 5 minutes) and stops forwarding only when
  // the CLI gives up.
  it("waits as long as the agent CLI does and stops when it gives up", async () => {
    let forwarded!: Request;
    const coordinator = Bun.serve({
      port: 0,
      fetch(request) {
        forwarded = request;
        return new Promise<Response>(() => {});
      },
    });
    const proxy = startApiProxy({ coordinatorUrl: `http://127.0.0.1:${coordinator.port}`, port: 0 });
    const cli = new AbortController();
    try {
      const answer = fetch(`http://127.0.0.1:${proxy.port}/api/sessions/create`, {
        method: "POST",
        signal: cli.signal,
      }).catch((error: Error) => error);
      await vi.waitFor(() => expect(forwarded).toBeDefined());
      expect(forwarded.signal.aborted).toBe(false);

      cli.abort();
      await answer;
      await vi.waitFor(() => expect(forwarded.signal.aborted).toBe(true));
    } finally {
      coordinator.stop(true);
      proxy.stop();
    }
  });

  // Large answers, such as the quest list, cross a slow host link gzipped: the
  // proxy says it relays encoded bodies, the coordinator's real compression
  // middleware compresses for it, and the agent CLI's own fetch decodes the
  // untouched body. Before, the proxy's fetch decoded the body but kept
  // Content-Encoding and Content-Length, which would have corrupted the CLI's read.
  it("relays a gzipped coordinator answer that the agent CLI reads intact", async () => {
    const large = { quests: Array.from({ length: 500 }, (_, index) => ({ id: `q-${index}`, title: "same title" })) };
    const app = new Hono();
    let sawMarker = false;
    app.use("/api/*", async (c, next) => {
      sawMarker = c.req.header(API_PROXY_RELAYS_ENCODING_HEADER) === "1";
      await next();
    });
    app.use("/api/*", compressApiJson);
    app.get("/api/quests/_list", (c) => c.json(large));
    const coordinator = Bun.serve({ port: 0, fetch: app.fetch });
    const proxy = startApiProxy({ coordinatorUrl: `http://127.0.0.1:${coordinator.port}`, port: 0 });
    try {
      const response = await fetch(`http://127.0.0.1:${proxy.port}/api/quests/_list`);
      expect(sawMarker).toBe(true);
      expect(response.headers.get("content-encoding")).toBe("gzip");
      expect(Number(response.headers.get("content-length"))).toBeLessThan(JSON.stringify(large).length / 5);
      expect(await response.json()).toEqual(large);
    } finally {
      proxy.stop();
      coordinator.stop(true);
    }
  });
});
