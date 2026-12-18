import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";

// `takode spawn --message` hands the first message to the server inside the
// create request: the server delivers it once the worker exists, however long
// its worktree checkout takes, and the spawn command reports what happened to
// it, as `takode send` does. It no longer sends the message itself afterwards,
// which lost it whenever a slow create outlasted the command's connection.

type Delivery = {
  id: string;
  status: string;
  reason?: string;
  queuedAt: number;
  settledAt?: number;
  followUp: boolean;
};

function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    let body = "";
    req.on("data", (chunk) => {
      body += String(chunk);
    });
    req.on("end", () => resolve(body ? JSON.parse(body) : {}));
  });
}

/** Spawn one worker with a first message against a fake server whose delivery record moves through `deliveries`. */
async function spawnWithFirstMessage(deliveries: Delivery[]) {
  const createBodies: Record<string, unknown>[] = [];
  const otherPosts: string[] = [];
  let statusReads = 0;
  const server = createServer(async (req, res) => {
    const json = (body: unknown) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const url = req.url || "";
    if (url === "/api/takode/me") return json({ sessionId: "leader-a", isOrchestrator: true });
    if (url === "/api/sessions/leader-a") return json({ sessionId: "leader-a", sessionNum: 21, name: "Leader A" });
    if (url === "/api/sessions/create") {
      createBodies.push(await readJson(req));
      return json({
        sessionId: "worker-new",
        state: "starting",
        initialMessage: { delivery: "queued", messageDelivery: deliveries[0] },
      });
    }
    if (url === "/api/sessions/worker-new/info") {
      return json({ sessionId: "worker-new", sessionNum: 40, name: "New Worker", state: "running", cwd: "/repo" });
    }
    if (url === "/api/takode/messages/msg-1") {
      statusReads += 1;
      return json(deliveries[Math.min(statusReads, deliveries.length - 1)]);
    }
    if (url === "/api/takode/sessions") return json([]);
    if (req.method === "POST") otherPosts.push(url);
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not found" }));
  });
  server.listen(0);
  await once(server, "listening");
  const port = (server.address() as AddressInfo).port;

  const takodePath = fileURLToPath(new URL("./takode.ts", import.meta.url));
  const child = spawn(
    process.execPath,
    [takodePath, "spawn", "--port", String(port), "--cwd", "/repo", "--message", "Work on the dispatch"],
    {
      env: { ...process.env, COMPANION_SESSION_ID: "leader-a", COMPANION_AUTH_TOKEN: "auth-a" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let stdout = "";
  child.stdout?.on("data", (chunk) => {
    stdout += String(chunk);
  });
  const [status] = await once(child, "close");
  server.close();
  return { status, stdout, createBodies, otherPosts };
}

const pending: Delivery = {
  id: "msg-1",
  status: "pending",
  reason: "the session is starting",
  queuedAt: 1_000,
  followUp: true,
};

describe("takode spawn first message", () => {
  it("sends the message inside the create request and reports when the new worker gets it", async () => {
    const result = await spawnWithFirstMessage([pending, { ...pending, status: "delivered", settledAt: 4_000 }]);

    expect(result.status).toBe(0);
    expect(result.createBodies[0]?.initialMessage).toEqual({
      content: "Work on the dispatch",
      senderLabel: "#21 Leader A",
    });
    // No second request carries the message: the server already delivered it.
    expect(result.otherPosts).toEqual([]);
    expect(result.stdout).toContain("Spawned #40");
    expect(result.stdout).toContain("First message to #40 delivered after the session started (3s)");
  });

  it("fails visibly when the new worker never gets its first message", async () => {
    const result = await spawnWithFirstMessage([
      pending,
      { ...pending, status: "failed", reason: "relaunch failed: claude not found", settledAt: 5_000 },
    ]);

    expect(result.status).toBe(1);
    expect(result.stdout).toContain("Spawned #40");
    expect(result.stdout).toContain("First message to #40 NOT delivered: relaunch failed: claude not found");
    expect(result.stdout).toContain("message_delivery herd event");
  });
});
