import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { getSessionAuthDir, getSessionAuthPath } from "../shared/session-auth.js";

type JsonObject = Record<string, unknown>;

/** Compute centralized auth path — must match getSessionAuthPath() in cli-launcher.ts */
function centralAuthPath(cwd: string, home: string, serverId = "test-server-id"): string {
  return getSessionAuthPath(cwd, serverId, home);
}

function readJson(req: IncomingMessage): Promise<JsonObject> {
  return new Promise((resolve) => {
    let body = "";
    req.on("data", (chunk) => {
      body += String(chunk);
    });
    req.on("end", () => {
      resolve(body ? (JSON.parse(body) as JsonObject) : {});
    });
  });
}

async function runTakode(
  args: string[],
  env: Record<string, string | undefined>,
  cwd = process.cwd(),
  stdin?: string,
): Promise<{
  status: number | null;
  stdout: string;
  stderr: string;
}> {
  const takodePath = fileURLToPath(new URL("./takode.ts", import.meta.url));
  const child = spawn(process.execPath, [takodePath, ...args], {
    env,
    cwd,
    stdio: ["pipe", "pipe", "pipe"],
  });

  if (stdin !== undefined) {
    child.stdin?.end(stdin);
  } else {
    child.stdin?.end();
  }

  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk) => {
    stdout += String(chunk);
  });
  child.stderr?.on("data", (chunk) => {
    stderr += String(chunk);
  });

  const [code] = await once(child, "close");
  return { status: code as number | null, stdout, stderr };
}

describe("takode send", () => {
  it("keeps the positional message form for short manual sends", async () => {
    const messageCalls: Array<{ id: string; body: JsonObject }> = [];
    const server = createServer(async (req, res) => {
      const method = req.method || "";
      const url = req.url || "";

      if (method === "GET" && url === "/api/takode/me") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ sessionId: "leader-send", isOrchestrator: true }));
        return;
      }
      if (method === "GET" && url === "/api/sessions/worker-send") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ sessionId: "worker-send", sessionNum: 7, name: "Worker Send", isGenerating: false }));
        return;
      }
      if (method === "GET" && url === "/api/sessions/leader-send/herd") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify([{ sessionId: "worker-send" }]));
        return;
      }
      if (method === "GET" && url === "/api/takode/sessions") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify([{ sessionId: "leader-send", sessionNum: 1, name: "Leader Send" }]));
        return;
      }
      if (method === "POST" && url === "/api/sessions/worker-send/message") {
        messageCalls.push({ id: "worker-send", body: await readJson(req) });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, sessionId: "worker-send" }));
        return;
      }

      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not found" }));
    });

    server.listen(0);
    await once(server, "listening");
    const port = (server.address() as AddressInfo).port;

    try {
      const result = await runTakode(["send", "worker-send", "Please", "add", "tests", "--port", String(port)], {
        ...process.env,
        COMPANION_SESSION_ID: "leader-send",
        COMPANION_AUTH_TOKEN: "auth-send",
      });

      expect(result.status).toBe(0);
      expect(messageCalls).toEqual([
        {
          id: "worker-send",
          body: {
            content: "Please add tests",
            agentSource: { sessionId: "leader-send", sessionLabel: "#1 Leader Send" },
            trackDelivery: true,
          },
        },
      ]);
    } finally {
      server.close();
    }
  });

  it("forwards user messages by ID, with or without a note, and rejects malformed IDs", async () => {
    // `--forward u3,u5` asks the server to insert those user messages; the IDs are not part of
    // the note, a forward needs no note, and an ID not shaped like a tag fails before sending.
    const messageCalls: JsonObject[] = [];
    const server = createServer(async (req, res) => {
      const url = req.url || "";
      const reply = (body: unknown) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (url === "/api/takode/me") return reply({ sessionId: "leader-send", isOrchestrator: true });
      if (url === "/api/sessions/worker-send") return reply({ sessionId: "worker-send", sessionNum: 7 });
      if (url === "/api/sessions/leader-send/herd") return reply([{ sessionId: "worker-send" }]);
      if (url === "/api/takode/sessions") return reply([]);
      if (url === "/api/sessions/worker-send/message") {
        messageCalls.push(await readJson(req));
        return reply({ ok: true, sessionId: "worker-send", delivery: "sent" });
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not found" }));
    });
    server.listen(0);
    await once(server, "listening");
    const port = String((server.address() as AddressInfo).port);
    const env = { ...process.env, COMPANION_SESSION_ID: "leader-send", COMPANION_AUTH_TOKEN: "auth-send" };

    try {
      const withNote = await runTakode(
        ["send", "worker-send", "Apply", "these", "--forward", "u3,u5", "--port", port],
        env,
      );
      expect(withNote.status).toBe(0);
      expect(withNote.stdout).toContain("forwarding u3, u5");
      const alone = await runTakode(["send", "worker-send", "--forward", "u3", "--port", port], env);
      expect(alone.status).toBe(0);
      expect(messageCalls.map(({ content, forwardUserMessageIds }) => ({ content, forwardUserMessageIds }))).toEqual([
        { content: "Apply these", forwardUserMessageIds: ["u3", "u5"] },
        { content: "", forwardUserMessageIds: ["u3"] },
      ]);

      const malformed = await runTakode(["send", "worker-send", "--forward", "3", "--port", port], env);
      expect(malformed.status).not.toBe(0);
      expect(malformed.stderr).toContain("--forward takes user message IDs");
      expect(messageCalls).toHaveLength(2);
    } finally {
      server.close();
    }
  });

  it("reads multiline shell-sensitive content from --stdin without mangling it", async () => {
    const messageCalls: Array<{ id: string; body: JsonObject }> = [];
    const server = createServer(async (req, res) => {
      const method = req.method || "";
      const url = req.url || "";

      if (method === "GET" && url === "/api/takode/me") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ sessionId: "leader-stdin", isOrchestrator: true }));
        return;
      }
      if (method === "GET" && url === "/api/sessions/worker-stdin") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({ sessionId: "worker-stdin", sessionNum: 9, name: "Worker Stdin", isGenerating: false }),
        );
        return;
      }
      if (method === "GET" && url === "/api/sessions/leader-stdin/herd") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify([{ sessionId: "worker-stdin" }]));
        return;
      }
      if (method === "GET" && url === "/api/takode/sessions") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify([{ sessionId: "leader-stdin", sessionNum: 2, name: "Leader Stdin" }]));
        return;
      }
      if (method === "POST" && url === "/api/sessions/worker-stdin/message") {
        messageCalls.push({ id: "worker-stdin", body: await readJson(req) });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, sessionId: "worker-stdin" }));
        return;
      }

      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not found" }));
    });

    server.listen(0);
    await once(server, "listening");
    const port = (server.address() as AddressInfo).port;
    const stdinMessage = "First line with $HOME\nSecond line with `code`\n";

    try {
      const result = await runTakode(
        ["send", "worker-stdin", "--stdin", "--port", String(port)],
        {
          ...process.env,
          COMPANION_SESSION_ID: "leader-stdin",
          COMPANION_AUTH_TOKEN: "auth-stdin",
        },
        process.cwd(),
        stdinMessage,
      );

      expect(result.status).toBe(0);
      expect(messageCalls).toEqual([
        {
          id: "worker-stdin",
          body: {
            content: stdinMessage,
            agentSource: { sessionId: "leader-stdin", sessionLabel: "#2 Leader Stdin" },
            trackDelivery: true,
          },
        },
      ]);
    } finally {
      server.close();
    }
  });

  it("sends to another leader without herding or --correction", async () => {
    // Peer leaders are never herded and are often mid-turn, so the CLI must
    // skip the herd check and busy guard; the server enforces leader-only access.
    const messageCalls: JsonObject[] = [];
    let herdChecked = false;
    const server = createServer(async (req, res) => {
      const method = req.method || "";
      const url = req.url || "";
      const json = (body: unknown) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };

      if (method === "GET" && url === "/api/takode/me") return json({ sessionId: "leader-a", isOrchestrator: true });
      if (method === "GET" && url === "/api/sessions/leader-b") {
        return json({ sessionId: "leader-b", sessionNum: 22, isOrchestrator: true, isGenerating: true });
      }
      if (method === "GET" && url === "/api/sessions/leader-a/herd") {
        herdChecked = true;
        return json([]);
      }
      if (method === "GET" && url === "/api/takode/sessions") {
        return json([{ sessionId: "leader-a", sessionNum: 21, name: "Leader A" }]);
      }
      if (method === "POST" && url === "/api/sessions/leader-b/message") {
        messageCalls.push(await readJson(req));
        return json({ ok: true, sessionId: "leader-b", delivery: "sent" });
      }

      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not found" }));
    });

    server.listen(0);
    await once(server, "listening");
    const port = (server.address() as AddressInfo).port;

    try {
      const result = await runTakode(
        ["send", "leader-b", "memory", "commands", "will", "fail", "--thread", "Q-12", "--port", String(port)],
        {
          ...process.env,
          COMPANION_SESSION_ID: "leader-a",
          COMPANION_AUTH_TOKEN: "auth-leader-a",
        },
      );

      expect(result.status).toBe(0);
      expect(herdChecked).toBe(false);
      expect(messageCalls).toEqual([
        {
          content: "memory commands will fail",
          agentSource: { sessionId: "leader-a", sessionLabel: "#21 Leader A" },
          threadKey: "q-12",
          trackDelivery: true,
        },
      ]);
    } finally {
      server.close();
    }
  });

  it("sends to a busy Scribe without --correction but still guards a busy worker", async () => {
    // A Scribe is woken for every change in its leader's work, so it is usually mid-turn; a leader's
    // message to it must go through. A busy worker still needs --correction.
    const messageCalls: string[] = [];
    const server = createServer(async (req, res) => {
      const method = req.method || "";
      const url = req.url || "";
      const json = (body: unknown) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };

      if (url === "/api/takode/me") return json({ sessionId: "leader-a", isOrchestrator: true });
      if (url === "/api/sessions/scribe-1") {
        return json({ sessionId: "scribe-1", sessionNum: 31, isGenerating: true, scribeFor: "leader-a" });
      }
      if (url === "/api/sessions/worker-1") return json({ sessionId: "worker-1", sessionNum: 32, isGenerating: true });
      if (url === "/api/sessions/leader-a/herd") return json([{ sessionId: "scribe-1" }, { sessionId: "worker-1" }]);
      if (url === "/api/takode/sessions") return json([{ sessionId: "leader-a", sessionNum: 21, name: "Leader A" }]);
      if (method === "POST" && url.endsWith("/message")) {
        messageCalls.push(url);
        return json({ ok: true, delivery: "sent" });
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not found" }));
    });

    server.listen(0);
    await once(server, "listening");
    const port = (server.address() as AddressInfo).port;
    const env = { ...process.env, COMPANION_SESSION_ID: "leader-a", COMPANION_AUTH_TOKEN: "auth-leader-a" };

    try {
      const toScribe = await runTakode(
        ["send", "scribe-1", "keep the two newest reports", "--port", String(port)],
        env,
      );
      expect(toScribe.status).toBe(0);
      const toWorker = await runTakode(["send", "worker-1", "another task", "--port", String(port)], env);
      expect(toWorker.status).not.toBe(0);
      expect(toWorker.stderr + toWorker.stdout).toContain("currently working");
      expect(messageCalls).toEqual(["/api/sessions/scribe-1/message"]);
    } finally {
      server.close();
    }
  });

  it("requires --thread for leader recipients and rejects it for workers", async () => {
    // A leader files every incoming message under one of its threads and only the
    // sender knows which, so a leader message without --thread fails before sending.
    // Workers have no threads, so naming one there is a mistake, as is a malformed value.
    const messageCalls: JsonObject[] = [];
    const server = createServer(async (req, res) => {
      const url = req.url || "";
      const json = (body: unknown) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (url === "/api/takode/me") return json({ sessionId: "leader-a", isOrchestrator: true });
      if (url === "/api/sessions/leader-b") {
        return json({ sessionId: "leader-b", sessionNum: 22, isOrchestrator: true });
      }
      if (url === "/api/sessions/worker-c") return json({ sessionId: "worker-c", sessionNum: 23 });
      if (url === "/api/sessions/leader-a/herd") return json([{ sessionId: "worker-c" }]);
      if (url === "/api/takode/sessions") return json([]);
      if (req.method === "POST") {
        messageCalls.push(await readJson(req));
        return json({ ok: true, delivery: "sent" });
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not found" }));
    });
    server.listen(0);
    await once(server, "listening");
    const port = (server.address() as AddressInfo).port;
    const env = { ...process.env, COMPANION_SESSION_ID: "leader-a", COMPANION_AUTH_TOKEN: "auth-leader-a" };

    try {
      const missing = await runTakode(["send", "leader-b", "hello", "--port", String(port)], env);
      expect(missing.status).toBe(1);
      expect(missing.stderr).toContain("Messages to a leader need --thread");

      const toWorker = await runTakode(["send", "worker-c", "hello", "--thread", "main", "--port", String(port)], env);
      expect(toWorker.status).toBe(1);
      expect(toWorker.stderr).toContain("--thread applies only to messages to a leader");

      const malformed = await runTakode(["send", "leader-b", "hello", "--thread", "q-x", "--port", String(port)], env);
      expect(malformed.status).toBe(1);
      expect(malformed.stderr).toContain("--thread must be main or a quest ID");

      expect(messageCalls).toEqual([]);
    } finally {
      server.close();
    }
  });

  it("sends --no-reply notes to workers, wherever the flag sits, and rejects it for leaders", async () => {
    // The flag takes no value: the word after it stays part of the message.
    const messageCalls: JsonObject[] = [];
    const server = createServer(async (req, res) => {
      const url = req.url || "";
      const json = (body: unknown) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (url === "/api/takode/me") return json({ sessionId: "leader-a", isOrchestrator: true });
      if (url === "/api/sessions/leader-b") {
        return json({ sessionId: "leader-b", sessionNum: 22, isOrchestrator: true });
      }
      if (url === "/api/sessions/worker-c") return json({ sessionId: "worker-c", sessionNum: 23 });
      if (url === "/api/sessions/leader-a/herd") return json([{ sessionId: "worker-c" }]);
      if (url === "/api/takode/sessions") return json([]);
      if (req.method === "POST") {
        messageCalls.push(await readJson(req));
        return json({ ok: true, delivery: "sent" });
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not found" }));
    });
    server.listen(0);
    await once(server, "listening");
    const port = (server.address() as AddressInfo).port;
    const env = { ...process.env, COMPANION_SESSION_ID: "leader-a", COMPANION_AUTH_TOKEN: "auth-leader-a" };

    try {
      const before = await runTakode(
        ["send", "worker-c", "--no-reply", "no need to report", "--port", String(port)],
        env,
      );
      expect(before.status).toBe(0);
      const after = await runTakode(["send", "worker-c", "FYI", "--no-reply", "--port", String(port)], env);
      expect(after.status).toBe(0);
      expect(messageCalls.map((call) => [call.content, call.noReply])).toEqual([
        ["no need to report", true],
        ["FYI", true],
      ]);

      const toLeader = await runTakode(
        ["send", "leader-b", "hello", "--thread", "main", "--no-reply", "--port", String(port)],
        env,
      );
      expect(toLeader.status).toBe(1);
      expect(toLeader.stderr).toContain("--no-reply applies only to messages to your workers");

      // A forwarded user message or a steering correction asks the worker to act.
      for (const extra of [["--forward", "u3"], ["--correction"]]) {
        const combined = await runTakode(
          ["send", "worker-c", "do this", "--no-reply", ...extra, "--port", String(port)],
          env,
        );
        expect(combined.status).toBe(1);
        expect(combined.stderr).toContain("--no-reply cannot be combined with --forward or --correction");
      }
      expect(messageCalls).toHaveLength(2);
    } finally {
      server.close();
    }
  });

  it("reports the thread the leader filed the message under, including a Main fallback", async () => {
    // The server answers with the thread it used; the sender must see when a named quest
    // did not exist (Main fallback) or is not on the receiver's board.
    let reply: JsonObject = {};
    const server = createServer(async (req, res) => {
      const url = req.url || "";
      const json = (body: unknown) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (url === "/api/takode/me") return json({ sessionId: "leader-a", isOrchestrator: true });
      if (url === "/api/sessions/leader-b") {
        return json({ sessionId: "leader-b", sessionNum: 22, isOrchestrator: true });
      }
      if (url === "/api/takode/sessions") return json([]);
      if (req.method === "POST") {
        await readJson(req);
        return json(reply);
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not found" }));
    });
    server.listen(0);
    await once(server, "listening");
    const port = (server.address() as AddressInfo).port;
    const env = { ...process.env, COMPANION_SESSION_ID: "leader-a", COMPANION_AUTH_TOKEN: "auth-leader-a" };
    const send = (thread: string) =>
      runTakode(["send", "leader-b", "hello", "--thread", thread, "--port", String(port)], env);

    try {
      reply = {
        ok: true,
        delivery: "sent",
        thread: { threadKey: "main", questNotFound: "q-999" },
      };
      const missing = await send("q-999");
      expect(missing.status).toBe(0);
      expect(missing.stdout).toContain("Thread: Main (q-999 does not exist, so the message went to Main)");

      reply = {
        ok: true,
        delivery: "sent",
        thread: { threadKey: "q-12", notOnRecipientBoard: true },
      };
      const offBoard = await send("q-12");
      expect(offBoard.stdout).toContain("Thread: q-12 -- not on the receiver's board");

      reply = { ok: true, delivery: "sent", thread: { threadKey: "q-12" } };
      const onBoard = await send("q-12");
      expect(onBoard.stdout).toMatch(/Thread: q-12\n/);

      // A thread handed off to a quest: the message went to the quest, and the sender learns why.
      reply = { ok: true, delivery: "sent", thread: { threadKey: "q-12", movedFrom: "t-17" } };
      const handedOff = await send("t-17");
      expect(handedOff.stdout).toContain("Thread: q-12 (t-17 is part of q-12 now)");
    } finally {
      server.close();
    }
  });

  it("fails clearly for archived target sessions before attempting delivery", async () => {
    let posted = false;
    const server = createServer(async (req, res) => {
      const method = req.method || "";
      const url = req.url || "";

      if (method === "GET" && url === "/api/takode/me") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ sessionId: "leader-archived", isOrchestrator: true }));
        return;
      }
      if (method === "GET" && url === "/api/sessions/reviewer-archived") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            sessionId: "reviewer-archived",
            sessionNum: 14,
            name: "Reviewer Archived",
            archived: true,
            isGenerating: false,
          }),
        );
        return;
      }
      if (method === "POST" && url === "/api/sessions/reviewer-archived/message") {
        posted = true;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not found" }));
    });

    server.listen(0);
    await once(server, "listening");
    const port = (server.address() as AddressInfo).port;

    try {
      const result = await runTakode(["send", "reviewer-archived", "ping", "--port", String(port)], {
        ...process.env,
        COMPANION_SESSION_ID: "leader-archived",
        COMPANION_AUTH_TOKEN: "auth-archived",
      });

      expect(result.status).toBe(1);
      expect(result.stderr).toContain("Cannot send to archived session #14 Reviewer Archived.");
      expect(posted).toBe(false);
    } finally {
      server.close();
    }
  });

  it("prints an explicit held diagnostic when the server pauses delivery", async () => {
    const server = createServer(async (req, res) => {
      const method = req.method || "";
      const url = req.url || "";

      if (method === "GET" && url === "/api/takode/me") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ sessionId: "leader-paused", isOrchestrator: true }));
        return;
      }
      if (method === "GET" && url === "/api/sessions/worker-paused") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ sessionId: "worker-paused", sessionNum: 17, name: "Paused Worker" }));
        return;
      }
      if (method === "GET" && url === "/api/sessions/leader-paused/herd") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify([{ sessionId: "worker-paused" }]));
        return;
      }
      if (method === "GET" && url === "/api/takode/sessions") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify([{ sessionId: "leader-paused", sessionNum: 3, name: "Leader Paused" }]));
        return;
      }
      if (method === "POST" && url === "/api/sessions/worker-paused/message") {
        await readJson(req);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            sessionId: "worker-paused",
            delivery: "paused_queued",
            paused: true,
            diagnostic: "Session is paused; message held until unpause (1 held).",
          }),
        );
        return;
      }

      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not found" }));
    });

    server.listen(0);
    await once(server, "listening");
    const port = (server.address() as AddressInfo).port;

    try {
      const result = await runTakode(["send", "worker-paused", "stop", "--port", String(port)], {
        ...process.env,
        COMPANION_SESSION_ID: "leader-paused",
        COMPANION_AUTH_TOKEN: "auth-paused",
      });

      expect(result.status).toBe(0);
      expect(result.stdout).toContain("Message held for paused session worker-paused");
      expect(result.stdout).toContain("Session is paused; message held until unpause (1 held).");
    } finally {
      server.close();
    }
  });
});

describe("takode pause controls", () => {
  it("calls pause and unpause session endpoints", async () => {
    const calls: string[] = [];
    const server = createServer(async (req, res) => {
      const method = req.method || "";
      const url = req.url || "";

      if (method === "GET" && url === "/api/takode/me") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ sessionId: "leader-control", isOrchestrator: true }));
        return;
      }
      if (method === "POST" && url === "/api/sessions/worker-control/pause") {
        calls.push("pause");
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, sessionId: "worker-control", queued: 0 }));
        return;
      }
      if (method === "POST" && url === "/api/sessions/worker-control/unpause") {
        calls.push("unpause");
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, sessionId: "worker-control", resumed: 2 }));
        return;
      }

      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not found" }));
    });

    server.listen(0);
    await once(server, "listening");
    const port = (server.address() as AddressInfo).port;
    const env = {
      ...process.env,
      COMPANION_SESSION_ID: "leader-control",
      COMPANION_AUTH_TOKEN: "auth-control",
    };

    try {
      const paused = await runTakode(["pause", "worker-control", "--port", String(port)], env);
      const unpaused = await runTakode(["unpause", "worker-control", "--port", String(port)], env);

      expect(paused.status).toBe(0);
      expect(paused.stdout).toContain("Paused other input sources for session worker-control (0 held inputs)");
      expect(unpaused.status).toBe(0);
      expect(unpaused.stdout).toContain(
        "Resumed other input sources for session worker-control (2 held inputs released)",
      );
      expect(calls).toEqual(["pause", "unpause"]);
    } finally {
      server.close();
    }
  });
});
