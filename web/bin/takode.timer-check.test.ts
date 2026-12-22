import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";

// `takode timer create --check` and `--when`: the CLI forwards the check, machine and reminder
// time to the server and prints the first check's result, or that the check
// already passes and no timer was made. Runs the real CLI against a fake server.

let root: string;
let server: Server;
let port: number;
let bodies: Array<Record<string, unknown>>;
let firstExitCode: number;
let eventHolds: boolean;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "takode-timer-check-"));
  bodies = [];
  firstExitCode = 1;
  eventHolds = false;
  server = createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw || "{}");
    if (!req.url?.endsWith("/timers")) {
      res.end("{}");
      return;
    }
    bodies.push(body);
    if (body.when) {
      const steps = eventHolds
        ? [{ text: "q-12 is live", done: true }]
        : [
            { text: "q-12 landed", done: true },
            { text: "your next Restart Server", done: false },
          ];
      const waitsFor = [{ event: "live", target: "q-12", steps }];
      const timer = {
        id: "t5",
        title: body.title,
        type: "event",
        originalSpec: "live:q-12",
        nextFireAt: null,
        waitsFor,
      };
      res.end(JSON.stringify({ timer }));
      return;
    }
    res.end(
      JSON.stringify({
        timer: {
          id: "t4",
          title: body.title,
          type: "recurring",
          originalSpec: body.every,
          nextFireAt: Date.now() + 300_000,
          fireCount: 0,
          description: "",
          check: {
            command: body.check,
            host: body.host ?? "devbox",
            checksSinceWake: 0,
            lastResult: { at: Date.now(), exitCode: firstExitCode, output: firstExitCode ? "2/16 done\n" : "DONE\n" },
          },
        },
      }),
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  port = (server.address() as AddressInfo).port;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(root, { recursive: true, force: true });
});

async function takode(args: string[]) {
  const script = fileURLToPath(new URL("./takode.ts", import.meta.url));
  const child = spawn(process.execPath, [script, ...args, "--port", String(port)], {
    cwd: root,
    env: { ...process.env, COMPANION_SESSION_ID: "timer-check-fixture", COMPANION_AUTH_TOKEN: "fixture-token" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => (stdout += chunk));
  child.stderr.on("data", (chunk) => (stderr += chunk));
  const [code] = await once(child, "close");
  return { code, stdout, stderr };
}

const create = ["timer", "create", "Run done", "--every", "5m"];

it("sends the check, machine and reminder time and prints the first result", async () => {
  const result = await takode([...create, "--host", "cobalt", "--check", "grep -q DONE b.log", "--remind-after", "6h"]);
  expect(result.code, result.stderr).toBe(0);
  expect(bodies).toEqual([
    { title: "Run done", every: "5m", host: "cobalt", check: "grep -q DONE b.log", remindAfter: "6h" },
  ]);
  expect(result.stdout).toContain("Created timer t4");
  expect(result.stdout).toContain("wakes you when it exits 0");
  expect(result.stdout).toContain("First check: exit 1. Output:\n2/16 done");
});

it("says so when the check already passes", async () => {
  firstExitCode = 0;
  const result = await takode([...create, "--check", "grep DONE b.log"]);
  expect(result.code, result.stderr).toBe(0);
  expect(result.stdout).toContain("The check already passes on devbox, so no timer was created");
  expect(result.stdout).toContain("DONE");
  expect(result.stdout).not.toContain("Created timer");
});

it("sends events and says what is still missing, or that it already holds", async () => {
  const event = ["timer", "create", "Check it live", "--when", "live:q-12", "--when", "restart"];
  const waiting = await takode(event);
  expect(waiting.code, waiting.stderr).toBe(0);
  expect(bodies).toEqual([{ title: "Check it live", when: ["live:q-12", "restart"] }]);
  expect(waiting.stdout).toContain("Created timer t5");
  expect(waiting.stdout).toContain("waits for your next Restart Server");

  eventHolds = true;
  const held = await takode(event);
  expect(held.stdout).toContain("no timer was created: q-12 is live.");
  expect(held.stdout).not.toContain("Created timer");
});

it("rejects options without what they apply to, and the retired --wake-every, before calling the server", async () => {
  expect((await takode([...create, "--host", "cobalt"])).stderr).toContain("applies to a timer with a --check");
  expect((await takode([...create, "--remind-after", "6h"])).stderr).toContain("--check or --when");
  // Sessions that learned the old option are told what replaced it.
  expect((await takode([...create, "--check", "true", "--wake-every", "9"])).stderr).toContain("use --remind-after");
  expect(bodies).toEqual([]);
});
