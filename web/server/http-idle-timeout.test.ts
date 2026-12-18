import { HTTP_IDLE_TIMEOUT_SECONDS, keepConnectionOpen, requestForApp } from "./http-idle-timeout.js";
import { COMPANION_CLIENT_IP_HEADER, isLoopbackAddress } from "./routes/auth.js";
import { MAX_WAIT_SECONDS } from "./routes/host-exec.js";

/**
 * The regression: the coordinator's HTTP servers kept Bun's 10 s idle timeout,
 * which cut `takode exec`'s long polls, so every foreground run longer than
 * about two minutes failed. Each long poll must end before the connection may
 * be closed for idleness, with room for a slow answer; Bun refuses values
 * above 255.
 */
describe("HTTP idle timeout", () => {
  it("outlasts the longest takode exec long poll and stays within Bun's limit", () => {
    expect(HTTP_IDLE_TIMEOUT_SECONDS).toBeGreaterThanOrEqual(MAX_WAIT_SECONDS * 2);
    expect(HTTP_IDLE_TIMEOUT_SECONDS).toBeLessThanOrEqual(255);
  });
});

/**
 * A session create can take minutes while a worktree is checked out. Bun closes
 * a connection that sends nothing for longer than the idle timeout, so the
 * `takode spawn` waiting for the answer failed while the session was still
 * being created. A route that calls keepConnectionOpen answers however long it
 * takes; other requests keep the idle timeout. Runs against a real Bun server
 * with a 1 s idle timeout standing in for 255 s; Bun closes idle connections
 * on a sweep about every 4 s, so the handler outlasts that.
 */
describe("keepConnectionOpen", () => {
  it("lets a slow request outlast the idle timeout that closes other slow requests", { timeout: 15_000 }, async () => {
    const server = Bun.serve({
      port: 0,
      idleTimeout: 1,
      async fetch(received, bunServer) {
        const request = requestForApp(received, bunServer);
        if (new URL(request.url).pathname === "/kept") keepConnectionOpen(request);
        await Bun.sleep(6_000);
        return new Response("created");
      },
    });
    try {
      const [kept, plain] = await Promise.allSettled([
        fetch(`http://127.0.0.1:${server.port}/kept`).then((response) => response.text()),
        fetch(`http://127.0.0.1:${server.port}/plain`).then((response) => response.text()),
      ]);
      expect(kept).toEqual({ status: "fulfilled", value: "created" });
      expect(plain.status).toBe("rejected");
    } finally {
      server.stop(true);
    }
  });

  it("tags the app's request with the client IP, dropping a forged one", async () => {
    const server = Bun.serve({
      port: 0,
      fetch(received, bunServer) {
        const request = requestForApp(received, bunServer);
        return new Response(request.headers.get(COMPANION_CLIENT_IP_HEADER));
      },
    });
    try {
      const response = await fetch(`http://127.0.0.1:${server.port}/`, {
        headers: { [COMPANION_CLIENT_IP_HEADER]: "203.0.113.9" },
      });
      expect(isLoopbackAddress(await response.text())).toBe(true);
    } finally {
      server.stop(true);
    }
  });
});
