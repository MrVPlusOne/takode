import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";

// The takode and quest CLIs take their session identity only from the
// environment Takode gives session processes. They used to fall back to token
// files the server saved under ~/.companion/session-auth/, named after a
// session's working folder, searching from the current folder up to `/`. Any
// process under such a folder (a plain terminal, a login shell, anything under
// `/tmp` or the home folder) then acted as that session, archived ones included.

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A disposable home whose folder `project` has a token file in the format the server used to save. */
function homeWithLeftoverTokenFile(): { home: string; project: string; child: string } {
  const home = mkdtempSync(join(tmpdir(), "cli-session-identity-"));
  roots.push(home);
  const project = join(home, "project");
  const child = join(project, "packages", "app");
  mkdirSync(child, { recursive: true });
  const authDir = join(home, ".companion", "session-auth");
  mkdirSync(authDir, { recursive: true });
  const cwdHash = createHash("sha256").update(project).digest("hex").slice(0, 16);
  writeFileSync(
    join(authDir, `${cwdHash}-test-server-id.json`),
    JSON.stringify({ sessionId: "file-session", authToken: "file-token", port: 1, serverId: "test-server-id" }),
  );
  return { home, project, child };
}

/** A server that records the headers of every request and answers each with `[]`. */
async function recordingServer(): Promise<{ port: number; headers: IncomingHttpHeaders[]; close: () => void }> {
  const headers: IncomingHttpHeaders[] = [];
  const server = createServer((req, res) => {
    headers.push(req.headers);
    res.writeHead(200, { "content-type": "application/json" });
    res.end("[]");
  });
  server.listen(0);
  await once(server, "listening");
  return { port: (server.address() as AddressInfo).port, headers, close: () => server.close() };
}

async function runCli(
  script: "takode.ts" | "quest.ts",
  args: string[],
  env: Record<string, string | undefined>,
  cwd: string,
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  const child = spawn(process.execPath, [fileURLToPath(new URL(`./${script}`, import.meta.url)), ...args], {
    env,
    cwd,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk) => (stdout += String(chunk)));
  child.stderr?.on("data", (chunk) => (stderr += String(chunk)));
  const [code] = await once(child, "close");
  return { status: code as number | null, stdout, stderr };
}

/** Environment of a process that is not a Takode session process. */
function plainEnv(home: string, extra: Record<string, string> = {}): Record<string, string | undefined> {
  return {
    ...process.env,
    COMPANION_SESSION_ID: undefined,
    COMPANION_AUTH_TOKEN: undefined,
    COMPANION_PORT: undefined,
    COMPANION_SERVER_ID: undefined,
    TAKODE_API_PORT: undefined,
    TAKODE_ROLE: undefined,
    HOME: home,
    ...extra,
  };
}

describe("CLI session identity", () => {
  it("sends the session credentials from its environment", async () => {
    const { home, child } = homeWithLeftoverTokenFile();
    const server = await recordingServer();
    try {
      const result = await runCli(
        "takode.ts",
        ["list", "--json"],
        plainEnv(home, {
          COMPANION_SESSION_ID: "env-session",
          COMPANION_AUTH_TOKEN: "env-token",
          COMPANION_PORT: String(server.port),
        }),
        child,
      );

      expect(result.status).toBe(0);
      expect(server.headers.length).toBeGreaterThan(0);
      for (const headers of server.headers) {
        expect(headers["x-companion-session-id"]).toBe("env-session");
        expect(headers["x-companion-auth-token"]).toBe("env-token");
      }
    } finally {
      server.close();
    }
  });

  it.each([
    ["the session's folder", "project"],
    ["a folder below it", "child"],
  ] as const)("takode ignores a token file saved for %s", async (_label, where) => {
    const fixture = homeWithLeftoverTokenFile();
    const server = await recordingServer();
    try {
      await runCli(
        "takode.ts",
        ["list", "--port", String(server.port), "--json"],
        plainEnv(fixture.home),
        fixture[where],
      );

      // Whether `list` then succeeds or is refused, it must not have used the file's identity.
      for (const headers of server.headers) {
        expect(headers["x-companion-session-id"]).toBeUndefined();
        expect(headers["x-companion-auth-token"]).toBeUndefined();
      }
    } finally {
      server.close();
    }
  });

  it("quest ignores a token file saved for its folder", async () => {
    const { home, project } = homeWithLeftoverTokenFile();
    const server = await recordingServer();
    try {
      await runCli("quest.ts", ["list", "--json"], plainEnv(home, { COMPANION_PORT: String(server.port) }), project);

      expect(server.headers.length).toBeGreaterThan(0);
      for (const headers of server.headers) {
        expect(headers["x-companion-session-id"]).toBeUndefined();
        expect(headers["x-companion-auth-token"]).toBeUndefined();
      }
    } finally {
      server.close();
    }
  });
});
