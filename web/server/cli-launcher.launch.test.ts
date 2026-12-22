import { vi } from "vitest";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { homedir, hostname, tmpdir } from "node:os";

// ─── Hoisted mocks ──────────────────────────────────────────────────────────

// Mock randomUUID and randomBytes so session IDs and auth tokens are deterministic
vi.mock("node:crypto", async (importOriginal) => {
  const actual = (await importOriginal()) as any;
  return {
    ...actual,
    randomUUID: () => "test-session-id",
    randomBytes: (n: number) => ({ toString: () => "a".repeat(n * 2) }),
  };
});

// Mock child_process.exec to prevent actual git commands from running in tests
const mockExec = vi.hoisted(() =>
  vi.fn((_cmd: string, _opts: any, cb: any) => {
    if (_cmd.includes("git --no-optional-locks ls-files --error-unmatch --")) {
      const err = Object.assign(new Error("Command failed: git ls-files"), {
        code: 1,
        stderr: "error: pathspec '.claude/settings.json' did not match any file(s) known to git",
      });
      if (typeof _opts === "function") {
        _opts(err, "", "");
        return;
      }
      if (cb) cb(err, "", "");
      return;
    }
    // Simulate immediate success (exec callback signature: err, stdout, stderr)
    if (typeof _opts === "function") {
      _opts(null, "", "");
      return;
    }
    if (cb) cb(null, "", "");
  }),
);
vi.mock("node:child_process", async (importOriginal) => {
  const actual = (await importOriginal()) as any;
  return {
    ...actual,
    exec: mockExec,
  };
});

// Mock path-resolver for binary resolution
const mockResolveBinary = vi.hoisted(() => vi.fn((_name: string): string | null => "/usr/bin/claude"));
const mockGetEnrichedPath = vi.hoisted(() => vi.fn(() => "/usr/bin:/usr/local/bin"));
const mockCaptureUserShellPath = vi.hoisted(() => vi.fn(() => "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"));
const mockCaptureUserShellEnv = vi.hoisted(() => vi.fn((): Record<string, string> => ({})));
vi.mock("./path-resolver.js", () => ({
  resolveBinary: mockResolveBinary,
  getEnrichedPath: mockGetEnrichedPath,
  captureUserShellPath: mockCaptureUserShellPath,
  captureUserShellEnv: mockCaptureUserShellEnv,
}));

// Mock container-manager for container validation in relaunch
const mockIsContainerAlive = vi.hoisted(() => vi.fn((): "running" | "stopped" | "missing" => "running"));
const mockHasBinaryInContainer = vi.hoisted(() => vi.fn((): boolean => true));
const mockStartContainer = vi.hoisted(() => vi.fn());
vi.mock("./container-manager.js", () => ({
  containerManager: {
    isContainerAlive: mockIsContainerAlive,
    hasBinaryInContainer: mockHasBinaryInContainer,
    startContainer: mockStartContainer,
  },
}));

// Mock fs operations for worktree guardrails (CLAUDE.md in .claude dirs)
const mockMkdirSync = vi.hoisted(() => vi.fn());
const mockExistsSync = vi.hoisted(() => vi.fn((..._args: any[]) => false));
const mockReadFileSync = vi.hoisted(() => vi.fn((..._args: any[]) => ""));
const mockWriteFileSync = vi.hoisted(() => vi.fn());
const mockUnlinkSync = vi.hoisted(() => vi.fn());
const mockSymlinkSync = vi.hoisted(() => vi.fn());
const mockLstatSync = vi.hoisted(() =>
  vi.fn((_path?: string): any => {
    throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
  }),
);
const isMockedPath = vi.hoisted(() => (path: string): boolean => {
  return (
    path.includes(".claude") ||
    path.includes(".codex") ||
    path.includes(".agents") ||
    path.includes(".companion") ||
    path.startsWith("/tmp/worktrees/") ||
    path.startsWith("/tmp/main-repo")
  );
});

// Async mock functions for node:fs/promises — delegate to sync mocks so test
// setups (mockExistsSync.mockImplementation, mockReadFileSync.mockImplementation, etc.)
// and assertions (expect(mockSymlinkSync).toHaveBeenCalledWith, etc.) still work.
const mockMkdir = vi.hoisted(() =>
  vi.fn(async (...args: any[]) => {
    mockMkdirSync(...args);
  }),
);
const mockAccess = vi.hoisted(() =>
  vi.fn(async (...args: any[]) => {
    if (!mockExistsSync(args[0])) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
  }),
);
const mockReadFile = vi.hoisted(() => vi.fn(async (...args: any[]) => mockReadFileSync(...args)));
const mockCopyFile = vi.hoisted(() =>
  vi.fn(async (...args: any[]) => {
    // no-op for mocked paths
  }),
);
const mockCp = vi.hoisted(() =>
  vi.fn(async (..._args: any[]) => {
    // no-op for mocked paths
  }),
);
const mockRm = vi.hoisted(() =>
  vi.fn(async (..._args: any[]) => {
    // no-op for mocked paths
  }),
);
const mockReaddir = vi.hoisted(() => vi.fn(async (..._args: any[]): Promise<any[]> => []));
const mockStat = vi.hoisted(() =>
  vi.fn(async (..._args: any[]) => ({
    isFile: () => true,
    mtimeMs: 1,
  })),
);
const mockRealpath = vi.hoisted(() => vi.fn(async (...args: any[]) => args[0]));
const mockWriteFile = vi.hoisted(() =>
  vi.fn(async (...args: any[]) => {
    mockWriteFileSync(...args);
  }),
);
const mockUnlink = vi.hoisted(() =>
  vi.fn(async (...args: any[]) => {
    mockUnlinkSync(...args);
  }),
);
const mockSymlink = vi.hoisted(() =>
  vi.fn(async (...args: any[]) => {
    mockSymlinkSync(...args);
  }),
);
const mockLstat = vi.hoisted(() => vi.fn(async (...args: any[]) => mockLstatSync(...args)));

vi.mock("node:fs", async (importOriginal) => {
  const actual = (await importOriginal()) as any;
  return {
    ...actual,
    mkdirSync: (...args: any[]) => {
      if (typeof args[0] === "string" && isMockedPath(args[0])) {
        return mockMkdirSync(...args);
      }
      return actual.mkdirSync(...args);
    },
    existsSync: (...args: any[]) => {
      if (typeof args[0] === "string" && isMockedPath(args[0])) {
        return mockExistsSync(...args);
      }
      return actual.existsSync(...args);
    },
    readFileSync: (...args: any[]) => {
      if (typeof args[0] === "string" && isMockedPath(args[0])) {
        return mockReadFileSync(...args);
      }
      return actual.readFileSync(...args);
    },
    writeFileSync: (...args: any[]) => {
      if (typeof args[0] === "string" && isMockedPath(args[0])) {
        return mockWriteFileSync(...args);
      }
      return actual.writeFileSync(...args);
    },
    unlinkSync: (...args: any[]) => {
      if (typeof args[0] === "string" && isMockedPath(args[0])) {
        return mockUnlinkSync(...args);
      }
      return actual.unlinkSync(...args);
    },
    symlinkSync: (...args: any[]) => {
      if (typeof args[0] === "string" && isMockedPath(args[0])) {
        return mockSymlinkSync(...args);
      }
      return actual.symlinkSync(...args);
    },
    lstatSync: (...args: any[]) => {
      if (typeof args[0] === "string" && isMockedPath(args[0])) {
        return mockLstatSync(...args);
      }
      return actual.lstatSync(...args);
    },
  };
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = (await importOriginal()) as any;
  return {
    ...actual,
    mkdir: async (...args: any[]) => {
      if (typeof args[0] === "string" && isMockedPath(args[0])) {
        return mockMkdir(...args);
      }
      return actual.mkdir(...args);
    },
    access: async (...args: any[]) => {
      if (typeof args[0] === "string" && isMockedPath(args[0])) {
        return mockAccess(...args);
      }
      return actual.access(...args);
    },
    readFile: async (...args: any[]) => {
      if (typeof args[0] === "string" && isMockedPath(args[0])) {
        return mockReadFile(...args);
      }
      return actual.readFile(...args);
    },
    copyFile: async (...args: any[]) => {
      if (
        (typeof args[0] === "string" && isMockedPath(args[0])) ||
        (typeof args[1] === "string" && isMockedPath(args[1]))
      ) {
        return mockCopyFile(...args);
      }
      return actual.copyFile(...args);
    },
    cp: async (...args: any[]) => {
      if (
        (typeof args[0] === "string" && isMockedPath(args[0])) ||
        (typeof args[1] === "string" && isMockedPath(args[1]))
      ) {
        return mockCp(...args);
      }
      return actual.cp(...args);
    },
    rm: async (...args: any[]) => {
      if (typeof args[0] === "string" && isMockedPath(args[0])) {
        return mockRm(...args);
      }
      return actual.rm(...args);
    },
    readdir: async (...args: any[]) => {
      if (typeof args[0] === "string" && isMockedPath(args[0])) {
        return mockReaddir(...args);
      }
      return actual.readdir(...args);
    },
    stat: async (...args: any[]) => {
      if (typeof args[0] === "string" && isMockedPath(args[0])) {
        return mockStat(...args);
      }
      return actual.stat(...args);
    },
    writeFile: async (...args: any[]) => {
      if (typeof args[0] === "string" && isMockedPath(args[0])) {
        return mockWriteFile(...args);
      }
      return actual.writeFile(...args);
    },
    unlink: async (...args: any[]) => {
      if (typeof args[0] === "string" && isMockedPath(args[0])) {
        return mockUnlink(...args);
      }
      return actual.unlink(...args);
    },
    symlink: async (...args: any[]) => {
      // symlink(target, path) — route by target path
      if (typeof args[0] === "string" && isMockedPath(args[0])) {
        return mockSymlink(...args);
      }
      return actual.symlink(...args);
    },
    lstat: async (...args: any[]) => {
      if (typeof args[0] === "string" && isMockedPath(args[0])) {
        return mockLstat(...args);
      }
      return actual.lstat(...args);
    },
    realpath: async (...args: any[]) => {
      if (typeof args[0] === "string" && isMockedPath(args[0])) {
        return mockRealpath(...args);
      }
      return actual.realpath(...args);
    },
  };
});

// Claude sessions launch through the Agent SDK adapter; capture what the
// launcher hands it instead of starting a real Claude process.
const sdkAdapterLaunches = vi.hoisted(() => [] as Array<{ sessionId: string; options: any }>);
vi.mock("./claude-sdk-adapter.js", () => ({
  ClaudeSdkAdapter: class {
    started = Promise.resolve(true);
    constructor(sessionId: string, options: any) {
      sdkAdapterLaunches.push({ sessionId, options });
    }
  },
}));

// ─── Imports (after mocks) ───────────────────────────────────────────────────

import { SessionStore } from "./session-store.js";
import { configureMachineSettings } from "./remote-host/machine-settings.js";
import { CliLauncher, type LaunchOptions } from "./cli-launcher.js";
import { recordClaudeModelCatalog } from "./claude-model-catalog.js";
import { setAssistantHooks } from "./assistant-registry.js";
import { DEFAULT_ASSISTANT_CONTEXT_LIMIT_TOKENS } from "../shared/assistant-context-limit.js";
import { nonLeaderAutoCompactTokenLimitForUsableCapacity } from "./codex-context-launch-diagnostics.js";
import { HerdEventDispatcher } from "./herd-event-dispatcher.js";
import { createLauncherHerdChangeHandler } from "./herd-change-handler.js";
import type { TakodeEvent, TakodeHerdReassignedEventData } from "./session-types.js";

// ─── Bun.spawn mock ─────────────────────────────────────────────────────────

let exitResolve: (code: number) => void;

function createMockProc(pid = 12345) {
  let resolve: (code: number) => void;
  const exitedPromise = new Promise<number>((r) => {
    resolve = r;
  });
  exitResolve = resolve!;
  return {
    pid,
    kill: vi.fn(),
    exited: exitedPromise,
    stdout: null,
    stderr: null,
  };
}

function createMockCodexProc(pid = 12345) {
  let resolve: (code: number) => void;
  let exited = false;
  const exitedPromise = new Promise<number>((r) => {
    resolve = r;
  });
  const resolveExit = (code: number) => {
    if (exited) return;
    exited = true;
    resolve(code);
  };
  exitResolve = resolveExit;
  return {
    pid,
    kill: vi.fn((signal?: string) => {
      resolveExit(signal === "SIGKILL" ? 137 : 0);
    }),
    exited: exitedPromise,
    stdin: new WritableStream<Uint8Array>(),
    stdout: new ReadableStream<Uint8Array>(),
    stderr: new ReadableStream<Uint8Array>(),
  };
}

function createMaiWrapperFixture(options?: { envHost?: string; hostCodexHome?: string }) {
  const root = mkdtempSync(join(tmpdir(), "mai-wrapper-test-"));
  const envHost =
    options?.envHost ||
    hostname()
      .replace(/[^A-Za-z0-9._-]/g, "-")
      .replace(/^[._-]+/, "")
      .replace(/[._-]+$/, "")
      .slice(0, 64)
      .replace(/[._-]+$/, "") ||
    "host";
  const hostCodexHome = options?.hostCodexHome || "/Users/test/.codex/hosts/test-host";
  mkdirSync(join(root, ".run"), { recursive: true });
  writeFileSync(join(root, ".mai-agents-root"), "");
  writeFileSync(
    join(root, ".run", `.env-${envHost}`),
    [
      'LITELLM_API_KEY="sk-wrapper123"',
      'LITELLM_PROXY_URL="http://localhost:4000"',
      `CODEX_HOME="${hostCodexHome}"`,
      "",
    ].join("\n"),
  );
  const wrapperPath = join(root, "codex.sh");
  writeFileSync(wrapperPath, ["#!/usr/bin/env bash", "set -euo pipefail", 'echo "wrapper placeholder"', ""].join("\n"));
  chmodSync(wrapperPath, 0o755);
  return { root, wrapperPath };
}

function normalizeMaiHostname(input: string): string {
  let normalized = input.replace(/[^A-Za-z0-9._-]/g, "-");
  while (normalized.length > 0 && /^[._-]/.test(normalized)) normalized = normalized.slice(1);
  while (normalized.length > 0 && /[._-]$/.test(normalized)) normalized = normalized.slice(0, -1);
  if (normalized.length > 64) {
    normalized = normalized.slice(0, 64);
    while (normalized.length > 0 && /[._-]$/.test(normalized)) normalized = normalized.slice(0, -1);
  }
  return normalized || "host";
}

function getMaiWrapperSessionEnvPath(wrapperRoot: string, sessionId = "test-session-id") {
  const overlayHost = normalizeMaiHostname(`companion-codex-home-${sessionId}`);
  return join(wrapperRoot, ".run", `.env-${overlayHost}`);
}

function mockMaiWrapperBinary(wrapperPath: string, options: { codex?: string } = {}) {
  mockResolveBinary.mockImplementation((name: string): string | null =>
    name === wrapperPath ? wrapperPath : options.codex && name === "codex" ? options.codex : "/usr/bin/claude",
  );
  mockCaptureUserShellEnv.mockReturnValue({});
}

function codexConfigArgValue(cmdAndArgs: string[], key: string): string | undefined {
  const prefix = `${key}=`;
  for (let i = 0; i < cmdAndArgs.length - 1; i++) {
    if (cmdAndArgs[i] !== "-c") continue;
    const value = cmdAndArgs[i + 1];
    if (value.startsWith(prefix)) return value.slice(prefix.length);
  }
  return undefined;
}

const mockSpawn = vi.fn();
const bunGlobal = globalThis as typeof globalThis & { Bun?: any };
const hadBunGlobal = typeof bunGlobal.Bun !== "undefined";
const originalBunSpawn = hadBunGlobal ? bunGlobal.Bun!.spawn : undefined;
if (hadBunGlobal) {
  // In Bun runtime, globalThis.Bun is non-configurable; patch spawn directly.
  (bunGlobal.Bun as { spawn?: unknown }).spawn = mockSpawn;
} else {
  bunGlobal.Bun = { spawn: mockSpawn };
}

// ─── Test setup ──────────────────────────────────────────────────────────────

let tempDir: string;
let store: SessionStore;
let launcher: CliLauncher;

beforeEach(() => {
  vi.clearAllMocks();
  sdkAdapterLaunches.length = 0;
  // Re-apply default: lstatSync throws ENOENT (file doesn't exist), matching real behavior
  mockLstatSync.mockImplementation(() => {
    throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
  });
  delete process.env.COMPANION_CONTAINER_SDK_HOST;
  delete process.env.COMPANION_FORCE_BYPASS_IN_CONTAINER;
  tempDir = mkdtempSync(join(tmpdir(), "launcher-test-"));
  store = new SessionStore(tempDir);
  launcher = new CliLauncher(3456, { serverId: "test-server-id" });
  launcher.setStore(store);
  mockSpawn.mockReturnValue(createMockProc());
  mockResolveBinary.mockReturnValue("/usr/bin/claude");
  mockGetEnrichedPath.mockReturnValue("/usr/bin:/usr/local/bin");
  mockCaptureUserShellPath.mockReturnValue("/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin");
  mockCaptureUserShellEnv.mockReturnValue({});
  mockCopyFile.mockReset();
  mockReaddir.mockReset();
  mockStat.mockReset();
  mockReaddir.mockResolvedValue([]);
  mockStat.mockResolvedValue({
    isFile: () => true,
    mtimeMs: 1,
  });
});

afterEach(() => {
  configureMachineSettings(null);
  rmSync(tempDir, { recursive: true, force: true });
});

afterAll(() => {
  if (hadBunGlobal) {
    (bunGlobal.Bun as { spawn?: unknown }).spawn = originalBunSpawn;
  } else {
    delete bunGlobal.Bun;
  }
});

// ─── launch ──────────────────────────────────────────────────────────────────

describe("launch", () => {
  it("creates a session with a UUID and a connected Claude SDK adapter", async () => {
    const info = await launcher.launch({ cwd: "/tmp/project" });

    expect(info.sessionId).toBe("test-session-id");
    expect(info.backendType).toBe("claude-sdk");
    // The SDK adapter owns the Claude process, so the session is connected once it exists.
    expect(info.state).toBe("connected");
    expect(sdkAdapterLaunches).toHaveLength(1);
    expect(info.cwd).toBe("/tmp/project");
    expect(info.createdAt).toBeGreaterThan(0);
  });

  it("injects server-issued auth env vars into launched sessions", async () => {
    await launcher.launch({ cwd: "/tmp/project" });

    const { options } = sdkAdapterLaunches[0]!;
    expect(options.env.COMPANION_SERVER_ID).toBe("test-server-id");
    expect(options.env.COMPANION_SERVER_SLUG).toBe("local");
    expect(options.env.COMPANION_MEMORY_SPACE_SLUG).toBe("Takode");
    expect(options.env.COMPANION_SESSION_ID).toBe("test-session-id");
    expect(options.env.COMPANION_SESSION_NUMBER).toBeDefined();
    expect(typeof options.env.COMPANION_AUTH_TOKEN).toBe("string");
    expect(options.env.COMPANION_AUTH_TOKEN.length).toBeGreaterThan(0);
    expect(launcher.verifySessionAuthToken("test-session-id", options.env.COMPANION_AUTH_TOKEN)).toBe(true);
    // Commands Takode runs for the session (its timers' checks) carry this same identity.
    const identity = launcher.getSessionIdentityEnv("test-session-id")!;
    for (const [name, value] of Object.entries(identity)) expect(options.env[name]).toBe(value);
    expect(identity.COMPANION_AUTH_TOKEN).toBe(options.env.COMPANION_AUTH_TOKEN);
  });

  it("can launch hidden delegate children without consuming a public session number", async () => {
    const info = await launcher.launch({
      cwd: "/tmp/project",
      hidden: true,
      parentSessionId: "parent-session",
      publicSessionNumber: false,
    });

    const { options } = sdkAdapterLaunches[0]!;
    expect(info.sessionId).toBe("test-session-id");
    expect(info.hidden).toBe(true);
    expect(info.parentSessionId).toBe("parent-session");
    expect(info.publicSessionNumber).toBe(false);
    expect(info.sessionNum).toBeUndefined();
    expect(launcher.getSessionNum("test-session-id")).toBeUndefined();
    expect(launcher.resolveSessionId("0")).toBeNull();
    expect(options.env.COMPANION_SESSION_ID).toBe("test-session-id");
    expect(options.env.COMPANION_SESSION_NUMBER).toBe("");
    expect(typeof options.env.COMPANION_AUTH_TOKEN).toBe("string");
  });

  it("keeps stale memory env vars from overriding the launcher default", async () => {
    const info = await launcher.launch({
      cwd: "/tmp/project",
      env: { COMPANION_MEMORY_SPACE_SLUG: "StaleProfileSpace" },
    });

    const { options } = sdkAdapterLaunches[0]!;
    expect(info.memorySessionSpaceSlug).toBe("Takode");
    expect(options.env.COMPANION_MEMORY_SPACE_SLUG).toBe("Takode");
  });

  it("persists and injects an explicit memory session-space slug", async () => {
    const info = await launcher.launch({ cwd: "/tmp/project", memorySessionSpaceSlug: "Other" });

    const { options } = sdkAdapterLaunches[0]!;
    expect(info.memorySessionSpaceSlug).toBe("Other");
    expect(options.env.COMPANION_MEMORY_SPACE_SLUG).toBe("Other");
  });

  // spawnCodex is async (prepareCodexHome uses async fs), so wait for the
  // actual spawn call instead of a fixed delay to avoid timing flakes.
  const waitForSpawnCalls = async (count: number) => {
    const deadline = Date.now() + 2000;
    while (mockSpawn.mock.calls.length < count) {
      if (Date.now() > deadline) {
        throw new Error(`Timed out waiting for ${count} spawn calls`);
      }
      await new Promise<void>((r) => setTimeout(r, 10));
    }
  };
  const launchCodex = async (overrides: LaunchOptions = {}, spawnCalls = 1) => {
    const info = await launcher.launch({
      backendType: "codex",
      cwd: "/tmp/project",
      codexSandbox: "workspace-write",
      ...overrides,
    });
    await waitForSpawnCalls(spawnCalls);
    return info;
  };
  const mockExistingPaths = (...paths: string[]) => {
    const existing = new Set(paths);
    mockExistsSync.mockImplementation((path: string) => existing.has(path));
  };
  const mockDirent = (name: string, options: { symlink?: boolean; directory?: boolean } = {}) => ({
    name,
    isSymbolicLink: () => options.symlink ?? false,
    isDirectory: () => options.directory ?? true,
  });

  it("makes direct managed Codex launches explicit through the fallback authority", async () => {
    mockResolveBinary.mockReturnValue("/opt/fake/codex");
    mockSpawn.mockReturnValueOnce(createMockCodexProc());

    const info = await launchCodex();

    expect(info.model).toBe("gpt-5.6-sol");
    expect(info.modelAuthority).toMatchObject({
      model: "gpt-5.6-sol",
      source: "managed_fallback",
    });
    expect(mockSpawn.mock.calls[0]?.[0]).toEqual(expect.arrayContaining(["model=gpt-5.6-sol"]));
  });

  it("does not save the session token to a file", async () => {
    // Saved token files let any process under the session's folder act as it,
    // even after archiving. The token reaches the session only through its env.
    mockResolveBinary.mockReturnValue("/opt/fake/codex");
    mockSpawn.mockReturnValueOnce(createMockCodexProc());
    const info = await launchCodex({ codexSandbox: undefined });

    await new Promise<void>((r) => setTimeout(r, 50));
    const token = launcher.getSessionAuthToken(info.sessionId);
    expect(token).toBeTruthy();
    const writesWithToken = mockWriteFile.mock.calls.filter((call) => String(call[1]).includes(token!));
    expect(writesWithToken).toEqual([]);
  });

  it("passes the model to Claude when provided", async () => {
    await launcher.launch({ model: "claude-opus-4-20250514", cwd: "/tmp" });

    expect(sdkAdapterLaunches[0]!.options.model).toBe("claude-opus-4-20250514");
  });

  it("passes the catalog's spelling of a Claude model ID", async () => {
    // Through Copilot, Claude Code counts a 200K window for "claude-fable-5-2"
    // but Copilot's 1M for the catalog's "claude-fable-5.2", so a leader
    // spawning with the dashed spelling must still get the full window.
    recordClaudeModelCatalog([{ value: "fable", resolvedModel: "claude-fable-5.2" }]);
    await launcher.launch({ model: "claude-fable-5-2", cwd: "/tmp" });

    expect(sdkAdapterLaunches[0]!.options.model).toBe("claude-fable-5.2");
  });

  it("passes Claude reasoning effort and 1M context beta when provided", async () => {
    await launcher.launch({
      cwd: "/tmp",
      claudeReasoningEffort: "max",
      claudeMaxContextLength: 1_000_000,
    });

    const { options } = sdkAdapterLaunches[0]!;
    expect(options.reasoningEffort).toBe("max");
    expect(options.betas).toEqual(["context-1m-2025-08-07"]);
  });

  it("gives a Claude assistant the assistant context limit as its auto-compact window", async () => {
    // The assistant keeps running; the limit (256K by default, in Settings) bounds what its turns cost.
    await launcher.launch({ cwd: "/tmp", assistant: true });
    await launcher.launch({ cwd: "/tmp" });
    expect(sdkAdapterLaunches[0]!.options.autoCompactWindow).toBe(DEFAULT_ASSISTANT_CONTEXT_LIMIT_TOKENS);
    expect(sdkAdapterLaunches[1]!.options.autoCompactWindow).toBeUndefined();
  });

  it("gives a Claude assistant only the built-in tools its job uses", async () => {
    // Tool definitions and the skill list are about half of what a session starts with. ToolSearch must
    // stay: without it, every tool of the user's MCP servers loads at once.
    await launcher.launch({ cwd: "/tmp", assistant: true });
    await launcher.launch({ cwd: "/tmp" });
    expect(sdkAdapterLaunches[0]!.options.tools).toEqual(["Bash", "Read", "ToolSearch"]);
    expect(sdkAdapterLaunches[1]!.options.tools).toBeUndefined();
  });

  it("launches the assistant with the user's instructions for it as saved now", async () => {
    // Read at every launch, so a restart is enough to pass on changed ones.
    let general = "Keep my list short.";
    setAssistantHooks({
      isAssistant: () => true,
      turnEnded: () => {},
      userInstructions: () => ({ general, leaders: [] }),
    });
    try {
      const extraInstructions = launcher.getAssistantInstructions();
      const { sessionId } = await launcher.launch({ cwd: "/tmp", assistant: true, extraInstructions });
      expect(sdkAdapterLaunches[0]!.options.instructions).toContain("Keep my list short.");
      general = "Drafts are never my move.";
      await launcher.relaunch(sessionId);
      expect(sdkAdapterLaunches[1]!.options.instructions).toContain("Drafts are never my move.");
      expect(sdkAdapterLaunches[1]!.options.instructions).not.toContain("Keep my list short.");
    } finally {
      setAssistantHooks({ isAssistant: () => false, turnEnded: () => {} });
    }
  });

  it("passes the permission mode to Claude when provided", async () => {
    await launcher.launch({ permissionMode: "bypassPermissions", cwd: "/tmp" });

    expect(sdkAdapterLaunches[0]!.options.permissionMode).toBe("bypassPermissions");
  });

  it("passes allowed tools to Claude", async () => {
    await launcher.launch({
      allowedTools: ["Read", "Write", "Bash"],
      cwd: "/tmp",
    });

    expect(sdkAdapterLaunches[0]!.options.allowedTools).toEqual(["Read", "Write", "Bash"]);
  });

  it("passes a configured binary command name through to the SDK", async () => {
    // The SDK resolves the executable itself; the launcher must not rewrite it.
    await launcher.launch({ claudeBinary: "claude-dev", cwd: "/tmp" });

    expect(sdkAdapterLaunches[0]!.options.claudeBinary).toBe("claude-dev");
  });

  it("passes a configured absolute binary path through to the SDK", async () => {
    await launcher.launch({
      claudeBinary: "/opt/bin/claude",
      cwd: "/tmp",
    });

    expect(sdkAdapterLaunches[0]!.options.claudeBinary).toBe("/opt/bin/claude");
  });

  // Without an explicit binary, a session on this machine runs this machine's
  // Claude setting. A session on a remote host never gets it: the host resolves
  // \`claude\` from its own settings.
  it("uses this machine's Claude setting for local sessions only", async () => {
    configureMachineSettings({
      machineSettings: (hostId) => ({
        claudeBinary: hostId === "local" ? "/opt/local-claude" : "/remote/claude",
        codexBinary: "",
      }),
    });
    await launcher.launch({ cwd: "/tmp" });
    expect(sdkAdapterLaunches[0]!.options.claudeBinary).toBe("/opt/local-claude");
  });

  it("stores container metadata when containerId provided", async () => {
    const info = await launcher.launch({
      cwd: "/tmp/project",
      containerId: "abc123def456",
      containerName: "companion-session-1",
      containerImage: "ubuntu:22.04",
    });

    expect(info.containerId).toBe("abc123def456");
    expect(info.containerName).toBe("companion-session-1");
    expect(info.containerImage).toBe("ubuntu:22.04");
  });

  it("does not hand CLAUDECODE to Claude (CLI nesting guard)", async () => {
    await launcher.launch({ cwd: "/tmp" });

    // The SDK adapter also strips an inherited CLAUDECODE; see claude-sdk-adapter-env.test.ts.
    expect(sdkAdapterLaunches[0]!.options.env.CLAUDECODE).toBeUndefined();
  });

  it("merges custom env variables", async () => {
    await launcher.launch({
      cwd: "/tmp",
      env: { MY_VAR: "hello" },
    });

    const { options } = sdkAdapterLaunches[0]!;
    expect(options.env.MY_VAR).toBe("hello");
    expect(options.env.CLAUDECODE).toBeUndefined();
  });

  it("enables Codex web search when codexInternetAccess=true", async () => {
    // Use a fake path where no sibling `node` exists, so the spawn uses
    // the codex binary directly (the explicit-node path is tested separately).
    const cwd = "/tmp/project-web-on";
    mockResolveBinary.mockReturnValue("/opt/fake/codex");
    mockSpawn.mockReturnValueOnce(createMockCodexProc());

    await launcher.launch({
      backendType: "codex",
      cwd,
      codexInternetAccess: true,
      codexSandbox: "danger-full-access",
    });
    await waitForSpawnCalls(1);

    const matchingCall = mockSpawn.mock.calls.find(([, options]) => options.cwd === cwd);
    expect(matchingCall).toBeDefined();
    const [cmdAndArgs, options] = matchingCall!;
    expect(cmdAndArgs[0]).toBe("/opt/fake/codex");
    expect(cmdAndArgs).toContain("app-server");
    expect(cmdAndArgs).toContain("-c");
    expect(cmdAndArgs.join(" ")).toContain("web_search=live");
    const sandboxIdx = cmdAndArgs.indexOf("-s");
    expect(sandboxIdx).toBeGreaterThan(-1);
    expect(cmdAndArgs[sandboxIdx + 1]).toBe("danger-full-access");
    expect(options.cwd).toBe(cwd);
  });

  it("disables Codex web search when codexInternetAccess=false", async () => {
    const cwd = "/tmp/project-web-off";
    mockResolveBinary.mockReturnValue("/opt/fake/codex");
    mockSpawn.mockReturnValueOnce(createMockCodexProc());

    await launcher.launch({
      backendType: "codex",
      cwd,
      codexInternetAccess: false,
      codexSandbox: "workspace-write",
    });
    await waitForSpawnCalls(1);

    const matchingCall = mockSpawn.mock.calls.find(([, options]) => options.cwd === cwd);
    expect(matchingCall).toBeDefined();
    const [cmdAndArgs] = matchingCall!;
    expect(cmdAndArgs).toContain("app-server");
    expect(cmdAndArgs).toContain("-c");
    expect(cmdAndArgs.join(" ")).toContain("web_search=disabled");
  });

  it("maps bypassPermissions to Codex no-ask full-access launch flags", async () => {
    mockResolveBinary.mockReturnValue("/opt/fake/codex");
    mockSpawn.mockReturnValueOnce(createMockCodexProc());

    await launcher.launch({
      backendType: "codex",
      cwd: "/tmp/project",
      permissionMode: "bypassPermissions",
      codexInternetAccess: false,
    });
    await waitForSpawnCalls(1);

    const [cmdAndArgs] = mockSpawn.mock.calls[0];
    const approvalIdx = cmdAndArgs.indexOf("-a");
    const sandboxIdx = cmdAndArgs.indexOf("-s");
    expect(approvalIdx).toBeGreaterThan(-1);
    expect(cmdAndArgs[approvalIdx + 1]).toBe("never");
    expect(sandboxIdx).toBeGreaterThan(-1);
    expect(cmdAndArgs[sandboxIdx + 1]).toBe("danger-full-access");
  });

  it.each([
    ["codex-default", "on-request", "workspace-write"],
    ["codex-auto-review", "on-request", "workspace-write"],
    ["codex-full-access", "never", "danger-full-access"],
  ])("maps %s to Codex launch flags", async (permissionMode, expectedApproval, expectedSandbox) => {
    mockResolveBinary.mockReturnValue("/opt/fake/codex");
    mockSpawn.mockReturnValueOnce(createMockCodexProc());

    await launcher.launch({
      backendType: "codex",
      cwd: "/tmp/project",
      permissionMode,
      codexInternetAccess: false,
    });
    await waitForSpawnCalls(1);

    const [cmdAndArgs] = mockSpawn.mock.calls[0];
    const approvalIdx = cmdAndArgs.indexOf("-a");
    const sandboxIdx = cmdAndArgs.indexOf("-s");
    expect(approvalIdx).toBeGreaterThan(-1);
    expect(cmdAndArgs[approvalIdx + 1]).toBe(expectedApproval);
    expect(sandboxIdx).toBeGreaterThan(-1);
    expect(cmdAndArgs[sandboxIdx + 1]).toBe(expectedSandbox);
    if (permissionMode === "codex-auto-review") {
      expect(cmdAndArgs).toContain("approvals_reviewer=auto_review");
    }
  });

  it("omits Codex approval and sandbox launch flags for config.toml custom mode", async () => {
    mockResolveBinary.mockReturnValue("/opt/fake/codex");
    mockSpawn.mockReturnValueOnce(createMockCodexProc());

    await launcher.launch({
      backendType: "codex",
      cwd: "/tmp/project",
      permissionMode: "codex-custom",
      codexInternetAccess: false,
    });
    await waitForSpawnCalls(1);

    const [cmdAndArgs] = mockSpawn.mock.calls[0];
    expect(cmdAndArgs).toContain("app-server");
    expect(cmdAndArgs).not.toContain("-a");
    expect(cmdAndArgs).not.toContain("-s");
  });

  it("uses -a never for codex plan mode when askPermission is false", async () => {
    mockResolveBinary.mockReturnValue("/opt/fake/codex");
    mockSpawn.mockReturnValueOnce(createMockCodexProc());

    await launcher.launch({
      backendType: "codex",
      cwd: "/tmp/project",
      permissionMode: "plan",
      askPermission: false,
      codexInternetAccess: false,
      codexSandbox: "workspace-write",
    });
    await waitForSpawnCalls(1);

    const [cmdAndArgs] = mockSpawn.mock.calls[0];
    const approvalIdx = cmdAndArgs.indexOf("-a");
    const sandboxIdx = cmdAndArgs.indexOf("-s");
    expect(approvalIdx).toBeGreaterThan(-1);
    expect(cmdAndArgs[approvalIdx + 1]).toBe("never");
    expect(sandboxIdx).toBeGreaterThan(-1);
    expect(cmdAndArgs[sandboxIdx + 1]).toBe("workspace-write");
  });

  it("maps non-bypass modes to Codex untrusted launch policy", async () => {
    mockResolveBinary.mockReturnValue("/opt/fake/codex");
    mockSpawn.mockReturnValueOnce(createMockCodexProc());

    await launcher.launch({
      backendType: "codex",
      cwd: "/tmp/project",
      permissionMode: "suggest",
      codexInternetAccess: false,
    });
    await waitForSpawnCalls(1);

    const [cmdAndArgs] = mockSpawn.mock.calls[0];
    const approvalIdx = cmdAndArgs.indexOf("-a");
    const sandboxIdx = cmdAndArgs.indexOf("-s");
    expect(approvalIdx).toBeGreaterThan(-1);
    expect(cmdAndArgs[approvalIdx + 1]).toBe("untrusted");
    expect(sandboxIdx).toBeGreaterThan(-1);
    expect(cmdAndArgs[sandboxIdx + 1]).toBe("workspace-write");
  });

  it("passes Codex reasoning effort via config flag when provided", async () => {
    mockResolveBinary.mockReturnValue("/opt/fake/codex");
    mockSpawn.mockReturnValueOnce(createMockCodexProc());

    await launcher.launch({
      backendType: "codex",
      cwd: "/tmp/project",
      codexReasoningEffort: "high",
      codexSandbox: "workspace-write",
    });
    await waitForSpawnCalls(1);

    const [cmdAndArgs] = mockSpawn.mock.calls[0];
    expect(cmdAndArgs).toContain("app-server");
    expect(cmdAndArgs).toContain("-c");
    expect(cmdAndArgs).toContain("model_reasoning_effort=high");
  });

  it("logs session stderr with the human session number when available", async () => {
    // The production log viewer should show #N labels for session stream output instead of raw UUIDs.
    const stderrSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    let stderrController: ReadableStreamDefaultController<Uint8Array> | null = null;
    mockSpawn.mockReturnValueOnce({
      pid: 33333,
      kill: vi.fn(),
      exited: new Promise<number>(() => {}),
      stdin: new WritableStream<Uint8Array>(),
      stdout: new ReadableStream<Uint8Array>(),
      stderr: new ReadableStream<Uint8Array>({
        start(controller) {
          stderrController = controller;
        },
      }),
    });

    await launchCodex();
    const sessionNum = launcher.getSessionNum("test-session-id");

    expect(stderrController).not.toBeNull();
    stderrController!.enqueue(new TextEncoder().encode("token expired\n"));
    stderrController!.close();
    await new Promise<void>((resolve) => setTimeout(resolve, 20));

    expect(stderrSpy).toHaveBeenCalledWith(`[session:#${sessionNum}:stderr] token expired`);
    stderrSpy.mockRestore();
  });

  it("uses a cached native Codex artifact when the resolved binary is a bootstrap wrapper", async () => {
    const fixtureRoot = mkdtempSync(join(tmpdir(), "codex-bootstrap-test-"));
    const wrapperPath = join(fixtureRoot, "codex-wrapper");
    const cacheRoot = join(fixtureRoot, "dotslash-cache");
    const artifactDir = join(cacheRoot, "aa", "bb");
    const artifactPath = join(artifactDir, "codex");
    const { mkdirSync: realMkdirSync, writeFileSync: realWriteFileSync } = require("node:fs");
    const originalDotslashCache = process.env.DOTSLASH_CACHE;

    realWriteFileSync(
      wrapperPath,
      ["#!/usr/bin/env python3", 'CACHE_DIR = os.path.expanduser("~/.cache/codex")', ""].join("\n"),
      "utf-8",
    );
    realMkdirSync(artifactDir, { recursive: true });
    realWriteFileSync(artifactPath, "#!/bin/sh\n", "utf-8");

    process.env.DOTSLASH_CACHE = cacheRoot;
    mockResolveBinary.mockReturnValue(wrapperPath);
    mockSpawn.mockReturnValueOnce(createMockCodexProc());

    try {
      await launcher.launch({
        backendType: "codex",
        cwd: "/tmp/project",
        codexSandbox: "workspace-write",
      });
      await waitForSpawnCalls(1);

      const [cmdAndArgs, options] = mockSpawn.mock.calls[0];
      expect(cmdAndArgs[0]).toBe(artifactPath);
      expect(options.env.DOTSLASH_CACHE).toBe(cacheRoot);
    } finally {
      if (originalDotslashCache === undefined) {
        delete process.env.DOTSLASH_CACHE;
      } else {
        process.env.DOTSLASH_CACHE = originalDotslashCache;
      }
      rmSync(fixtureRoot, { recursive: true, force: true });
    }
  });

  it("disables Codex native image generation for mai-litellm session configs", async () => {
    mockResolveBinary.mockReturnValue("/opt/fake/codex");
    mockSpawn.mockReturnValueOnce(createMockCodexProc());

    const customHome = mkdtempSync(join(tmpdir(), "codex-home-test-"));
    const sessionHome = join(customHome, "test-session-id");
    const configPath = join(sessionHome, "config.toml");
    const {
      mkdirSync: realMkdirSync,
      writeFileSync: realWriteFileSync,
      readFileSync: realReadFileSync,
    } = require("node:fs");
    realMkdirSync(sessionHome, { recursive: true });
    realWriteFileSync(
      configPath,
      ['model_provider = "mai-litellm"', "", "[features]", "image_generation = true", ""].join("\n"),
      "utf-8",
    );

    try {
      await launcher.launch({
        backendType: "codex",
        cwd: "/tmp/project",
        codexSandbox: "workspace-write",
        codexHome: customHome,
      });
      await waitForSpawnCalls(1);

      const updatedConfig = realReadFileSync(configPath, "utf-8");
      expect(updatedConfig).toContain("[features]");
      expect(updatedConfig).toContain("multi_agent = true");
      expect(updatedConfig).toContain("image_generation = false");
      expect(updatedConfig).not.toContain("image_generation = true");
    } finally {
      rmSync(customHome, { recursive: true, force: true });
    }
  });

  it("keeps Codex native image generation enabled for non-MAI providers", async () => {
    mockResolveBinary.mockReturnValue("/opt/fake/codex");
    mockSpawn.mockReturnValueOnce(createMockCodexProc());

    const customHome = mkdtempSync(join(tmpdir(), "codex-home-test-"));
    const sessionHome = join(customHome, "test-session-id");
    const configPath = join(sessionHome, "config.toml");
    const {
      mkdirSync: realMkdirSync,
      writeFileSync: realWriteFileSync,
      readFileSync: realReadFileSync,
    } = require("node:fs");
    realMkdirSync(sessionHome, { recursive: true });
    realWriteFileSync(configPath, ['model_provider = "openai"', ""].join("\n"), "utf-8");

    try {
      await launcher.launch({
        backendType: "codex",
        cwd: "/tmp/project",
        codexSandbox: "workspace-write",
        codexHome: customHome,
      });
      await waitForSpawnCalls(1);

      const updatedConfig = realReadFileSync(configPath, "utf-8");
      expect(updatedConfig).toContain("[features]");
      expect(updatedConfig).toContain("multi_agent = true");
      expect(updatedConfig).not.toContain("image_generation = false");
    } finally {
      rmSync(customHome, { recursive: true, force: true });
    }
  });

  it("launches a Codex assistant within the assistant context limit", async () => {
    // The limit becomes the assistant's usable context, so Codex compacts before passing it.
    mockResolveBinary.mockReturnValue("/opt/fake/codex");
    const customHome = mkdtempSync(join(tmpdir(), "codex-home-test-"));
    const { readFileSync: realReadFileSync } = require("node:fs");
    try {
      mockSpawn.mockReturnValueOnce(createMockCodexProc());
      await launchCodex({ codexHome: customHome, assistant: true });
      const config = realReadFileSync(join(customHome, "test-session-id", "config.toml"), "utf-8");
      const limit = nonLeaderAutoCompactTokenLimitForUsableCapacity(DEFAULT_ASSISTANT_CONTEXT_LIMIT_TOKENS);
      expect(config).toContain(`model_auto_compact_token_limit = ${limit}`);
    } finally {
      rmSync(customHome, { recursive: true, force: true });
    }
  });

  it("applies the derived context guard only to Codex leaders", async () => {
    mockResolveBinary.mockReturnValue("/opt/fake/codex");
    const customHome = mkdtempSync(join(tmpdir(), "codex-home-test-"));
    const sessionHome = join(customHome, "test-session-id");
    const configPath = join(sessionHome, "config.toml");
    const { readFileSync: realReadFileSync } = require("node:fs");

    try {
      mockSpawn.mockReturnValueOnce(createMockCodexProc());
      const workerInfo = await launcher.launch({
        backendType: "codex",
        cwd: "/tmp/project",
        codexSandbox: "workspace-write",
        codexHome: customHome,
      });
      await waitForSpawnCalls(1);

      let config = realReadFileSync(configPath, "utf-8");
      expect(config).not.toContain("model_context_window = 1444445");
      expect(config).not.toContain("model_auto_compact_token_limit = 1300000");

      (launcher.getSession(workerInfo.sessionId) as any).isOrchestrator = true;
      (launcher.getSession(workerInfo.sessionId) as any).codexLeaderCompactionMode = "recycle";
      configureMachineSettings({ machineSettings: () => ({ claudeBinary: "", codexBinary: "/opt/fake/codex" }) });
      mockSpawn.mockReturnValueOnce(createMockCodexProc(12346));
      const relaunch = await launcher.relaunch(workerInfo.sessionId);
      expect(relaunch.ok).toBe(true);
      await waitForSpawnCalls(2);

      config = realReadFileSync(configPath, "utf-8");
      expect(config).toContain("model_context_window = 1444445");
      expect(config).toContain("model_auto_compact_token_limit = 1300000");
    } finally {
      rmSync(customHome, { recursive: true, force: true });
    }
  });

  it("preserves the latest leader recycle budget when a model-only relaunch would derive a smaller catalog budget", async () => {
    mockResolveBinary.mockReturnValue("/opt/fake/codex");
    const customHome = mkdtempSync(join(tmpdir(), "codex-home-test-"));
    const sessionHome = join(customHome, "test-session-id");
    const configPath = join(sessionHome, "config.toml");
    const catalogPath = join(sessionHome, "takode-leader-model-catalog.json");
    const {
      mkdirSync: realMkdirSync,
      writeFileSync: realWriteFileSync,
      readFileSync: realReadFileSync,
    } = require("node:fs");

    try {
      realMkdirSync(sessionHome, { recursive: true });
      realWriteFileSync(
        configPath,
        ['model_provider = "mai-litellm"', 'model = "gpt-5.6-sol"', ""].join("\n"),
        "utf-8",
      );
      realWriteFileSync(
        join(sessionHome, "models_cache.json"),
        JSON.stringify({
          models: [
            {
              slug: "gpt-5.6-sol",
              base_instructions: "Built-in prompt",
              context_window: 372000,
              max_context_window: 372000,
              effective_context_window_percent: 95,
              use_responses_lite: true,
            },
          ],
        }),
        "utf-8",
      );

      mockSpawn.mockReturnValueOnce(createMockCodexProc());
      const workerInfo = await launcher.launch({
        backendType: "codex",
        cwd: "/tmp/project",
        codexSandbox: "workspace-write",
        codexHome: customHome,
        model: "gpt-5.6-sol",
      });
      await waitForSpawnCalls(1);

      const session = launcher.getSession(workerInfo.sessionId) as any;
      session.isOrchestrator = true;
      session.codexLeaderCompactionMode = "recycle";
      session.codexLeaderRecycleThresholdTokens = 328400;
      session.codexLeaderRecycleLineage = {
        recycleEvents: [
          {
            trigger: "threshold",
            tokenUsage: {
              contextTokensUsed: 554916,
              modelContextWindow: 545000,
            },
          },
        ],
      };
      configureMachineSettings({ machineSettings: () => ({ claudeBinary: "", codexBinary: "/opt/fake/codex" }) });

      mockSpawn.mockReturnValueOnce(createMockCodexProc(12346));
      const relaunch = await launcher.relaunch(workerInfo.sessionId);
      expect(relaunch.ok).toBe(true);
      await waitForSpawnCalls(2);

      const [cmdAndArgs] = mockSpawn.mock.calls[1]!;
      const config = realReadFileSync(configPath, "utf-8");
      expect(config).toContain("model_catalog_json = " + JSON.stringify(catalogPath));
      expect(config).toContain("model_context_window = 3027778");
      expect(config).toContain("model_auto_compact_token_limit = 2725000");
      expect(codexConfigArgValue(cmdAndArgs, "model_context_window")).toBe("3027778");
      expect(codexConfigArgValue(cmdAndArgs, "model_auto_compact_token_limit")).toBe("2725000");
    } finally {
      rmSync(customHome, { recursive: true, force: true });
    }
  });

  it("preserves non-leader context settings while retaining multi-agent catalog authority", async () => {
    mockResolveBinary.mockReturnValue("/opt/fake/codex");
    mockSpawn.mockReturnValueOnce(createMockCodexProc());

    const customHome = mkdtempSync(join(tmpdir(), "codex-home-test-"));
    const sessionHome = join(customHome, "test-session-id");
    const configPath = join(sessionHome, "config.toml");
    const catalogPath = join(sessionHome, "takode-model-catalog.json");
    const {
      mkdirSync: realMkdirSync,
      writeFileSync: realWriteFileSync,
      readFileSync: realReadFileSync,
    } = require("node:fs");

    realMkdirSync(sessionHome, { recursive: true });
    realWriteFileSync(
      configPath,
      [
        'model = "gpt-5.5"',
        `model_catalog_json = ${JSON.stringify(catalogPath)}`,
        "model_context_window = 600000",
        "model_auto_compact_token_limit = 510000",
        'model_auto_compact_token_limit_scope = "total"',
        "",
      ].join("\n"),
      "utf-8",
    );

    try {
      await launchCodex({
        codexHome: customHome,
        codexNonLeaderAutoCompactThresholdPercent: 90,
      });

      const config = realReadFileSync(configPath, "utf-8");
      expect(config).toContain(`model_catalog_json = ${JSON.stringify(catalogPath)}`);
      expect(config).toContain("multi_agent_v2 = false");
      expect(config).toContain("model_context_window = 600000");
      expect(config).toContain("model_auto_compact_token_limit = 510000");
      expect(config).toContain('model_auto_compact_token_limit_scope = "total"');
    } finally {
      rmSync(customHome, { recursive: true, force: true });
    }
  });

  it("relaunches MAI-wrapper-backed Codex leaders with the session-local CODEX_HOME", async () => {
    const customHome = mkdtempSync(join(tmpdir(), "codex-home-test-"));
    const sessionHome = join(customHome, "test-session-id");
    const configPath = join(sessionHome, "config.toml");
    const shimDir = join(sessionHome, ".mai-wrapper-bin");
    const { readFileSync: realReadFileSync } = require("node:fs");
    const { root, wrapperPath } = createMaiWrapperFixture();

    try {
      mockMaiWrapperBinary(wrapperPath, { codex: "/opt/fake/codex" });

      mockSpawn.mockReturnValueOnce(createMockCodexProc());
      const workerInfo = await launchCodex({
        codexBinary: wrapperPath,
        codexHome: customHome,
      });

      let [cmdAndArgs] = mockSpawn.mock.calls[0]!;
      expect(cmdAndArgs[0]).toBe(wrapperPath);

      (launcher.getSession(workerInfo.sessionId) as any).isOrchestrator = true;
      (launcher.getSession(workerInfo.sessionId) as any).codexLeaderCompactionMode = "recycle";
      configureMachineSettings({ machineSettings: () => ({ claudeBinary: "", codexBinary: wrapperPath }) });
      mockSpawn.mockReturnValueOnce(createMockCodexProc(12346));
      const relaunch = await launcher.relaunch(workerInfo.sessionId);
      expect(relaunch.ok).toBe(true);
      await waitForSpawnCalls(2);

      [cmdAndArgs] = mockSpawn.mock.calls[1]!;
      const [, options] = mockSpawn.mock.calls[1]!;
      expect(cmdAndArgs[0]).toBe(wrapperPath);
      expect(options.env.CODEX_HOME).toBe(sessionHome);
      expect(options.env.PATH.split(":")[0]).toBe(shimDir);

      const wrapperEnv = realReadFileSync(getMaiWrapperSessionEnvPath(root), "utf-8");
      expect(wrapperEnv).toContain('LITELLM_PROXY_URL="http://localhost:4000"');
      expect(wrapperEnv).toContain(`CODEX_HOME='${sessionHome}'`);

      const config = realReadFileSync(configPath, "utf-8");
      expect(config).toContain("model_context_window = 1444445");
      expect(config).toContain("model_auto_compact_token_limit = 1300000");
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(customHome, { recursive: true, force: true });
    }
  });

  it("launches MAI-wrapper-backed Codex leaders directly with the session-local CODEX_HOME", async () => {
    const customHome = mkdtempSync(join(tmpdir(), "codex-home-test-"));
    const sessionHome = join(customHome, "test-session-id");
    const configPath = join(sessionHome, "config.toml");
    const shimDir = join(sessionHome, ".mai-wrapper-bin");
    const { readFileSync: realReadFileSync } = require("node:fs");
    const { root, wrapperPath } = createMaiWrapperFixture();

    try {
      mockMaiWrapperBinary(wrapperPath);
      mockSpawn.mockReturnValueOnce(createMockCodexProc());

      await launchCodex({
        codexBinary: wrapperPath,
        codexHome: customHome,
        codexLeaderCompactionMode: "recycle",
        env: {
          TAKODE_ROLE: "orchestrator",
          TAKODE_API_PORT: "3457",
        },
      });

      const [cmdAndArgs, options] = mockSpawn.mock.calls[0]!;
      expect(cmdAndArgs[0]).toBe(wrapperPath);
      expect(options.env.CODEX_HOME).toBe(sessionHome);
      expect(options.env.PATH.split(":")[0]).toBe(shimDir);

      const wrapperEnv = realReadFileSync(getMaiWrapperSessionEnvPath(root), "utf-8");
      expect(wrapperEnv).toContain('LITELLM_API_KEY="sk-wrapper123"');
      expect(wrapperEnv).toContain(`CODEX_HOME='${sessionHome}'`);

      const config = realReadFileSync(configPath, "utf-8");
      expect(config).toContain("model_context_window = 1444445");
      expect(config).toContain("model_auto_compact_token_limit = 1300000");
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(customHome, { recursive: true, force: true });
    }
  });

  it("writes a session-local model catalog override for MAI-wrapper-backed Codex leaders", async () => {
    const customHome = mkdtempSync(join(tmpdir(), "codex-home-test-"));
    const hostCodexHome = mkdtempSync(join(tmpdir(), "codex-host-home-test-"));
    const sessionHome = join(customHome, "test-session-id");
    const configPath = join(sessionHome, "config.toml");
    const catalogPath = join(sessionHome, "takode-leader-model-catalog.json");
    const { root, wrapperPath } = createMaiWrapperFixture({ hostCodexHome });
    const { readFileSync: realReadFileSync } = require("node:fs");

    try {
      writeFileSync(
        join(hostCodexHome, "config.toml"),
        ['model = "gpt-5.5"', "model_context_window = 344445", "model_auto_compact_token_limit = 750000", ""].join(
          "\n",
        ),
      );
      writeFileSync(
        join(hostCodexHome, "models_cache.json"),
        JSON.stringify(
          {
            models: [
              {
                slug: "gpt-5.5",
                base_instructions: "Built-in prompt",
                context_window: 272000,
                max_context_window: 272000,
                auto_compact_token_limit: null,
                effective_context_window_percent: 95,
              },
              { slug: "gpt-5.6-sol", base_instructions: "Built-in prompt" },
              {
                slug: "gpt-5.4",
                base_instructions: "Built-in prompt",
                context_window: 272000,
                max_context_window: 1000000,
                auto_compact_token_limit: null,
                effective_context_window_percent: 95,
              },
            ],
          },
          null,
          2,
        ),
      );

      mockMaiWrapperBinary(wrapperPath);
      mockSpawn.mockReturnValueOnce(createMockCodexProc());

      await launchCodex({
        codexBinary: wrapperPath,
        codexHome: customHome,
        codexLeaderCompactionMode: "recycle",
        env: {
          TAKODE_ROLE: "orchestrator",
        },
      });

      const config = realReadFileSync(configPath, "utf-8");
      expect(config).toContain(`model_catalog_json = ${JSON.stringify(catalogPath)}`);

      const catalog = JSON.parse(realReadFileSync(catalogPath, "utf-8"));
      // The managed launch model is explicit, so a stale host config model is
      // preserved as catalog history but cannot become the effective winner.
      const overridden = catalog.models.find((entry: any) => entry.slug === "gpt-5.6-sol");
      expect(overridden.context_window).toBe(1_679_012);
      expect(overridden.max_context_window).toBe(1_679_012);
      expect(overridden.auto_compact_token_limit).toBe(1_511_110);

      const staleHostModel = catalog.models.find((entry: any) => entry.slug === "gpt-5.5");
      expect(staleHostModel.context_window).toBe(272000);
      expect(staleHostModel.auto_compact_token_limit).toBeNull();

      const untouched = catalog.models.find((entry: any) => entry.slug === "gpt-5.4");
      expect(untouched.context_window).toBe(272000);
      expect(untouched.max_context_window).toBe(1000000);
      expect(untouched.auto_compact_token_limit).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(customHome, { recursive: true, force: true });
      rmSync(hostCodexHome, { recursive: true, force: true });
    }
  });

  it("passes derived leader guard config as final Codex overrides for MAI wrapper launches", async () => {
    const customHome = mkdtempSync(join(tmpdir(), "codex-home-test-"));
    const hostCodexHome = mkdtempSync(join(tmpdir(), "codex-host-home-test-"));
    const sessionHome = join(customHome, "test-session-id");
    const configPath = join(sessionHome, "config.toml");
    const catalogPath = join(sessionHome, "takode-leader-model-catalog.json");
    const { root, wrapperPath } = createMaiWrapperFixture({ hostCodexHome });
    const { readFileSync: realReadFileSync } = require("node:fs");

    try {
      writeFileSync(
        join(hostCodexHome, "config.toml"),
        ['model = "gpt-5.5"', "model_context_window = 600000", "model_auto_compact_token_limit = 500000", ""].join(
          "\n",
        ),
      );
      // The account catalog knows the launched model, so its catalog entry carries the guard.
      writeFileSync(
        join(hostCodexHome, "models_cache.json"),
        JSON.stringify({ models: [{ slug: "gpt-5.6-sol", base_instructions: "Built-in prompt" }] }),
      );

      mockMaiWrapperBinary(wrapperPath);
      mockSpawn.mockReturnValueOnce(createMockCodexProc());

      await launchCodex({
        codexBinary: wrapperPath,
        codexHome: customHome,
        codexLeaderCompactionMode: "recycle",
        env: {
          TAKODE_ROLE: "orchestrator",
        },
      });

      const [cmdAndArgs] = mockSpawn.mock.calls[0]!;
      expect(cmdAndArgs[0]).toBe(wrapperPath);

      const config = realReadFileSync(configPath, "utf-8");
      expect(config).toContain(`model_catalog_json = ${JSON.stringify(catalogPath)}`);
      expect(config).toContain("model_context_window = 3027778");
      expect(config).toContain("model_auto_compact_token_limit = 2725000");

      // The MAI wrapper may rewrite config.toml from host ~/.codex after
      // Takode prepares the session home. Final -c args keep Takode's leader
      // guard authoritative for the launched Codex process.
      expect(codexConfigArgValue(cmdAndArgs, "model_catalog_json")).toBe(JSON.stringify(catalogPath));
      expect(codexConfigArgValue(cmdAndArgs, "model_context_window")).toBe("3027778");
      expect(codexConfigArgValue(cmdAndArgs, "model_auto_compact_token_limit")).toBe("2725000");
      expect(cmdAndArgs.indexOf("model_auto_compact_token_limit=2725000")).toBeLessThan(
        cmdAndArgs.indexOf("app-server"),
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(customHome, { recursive: true, force: true });
      rmSync(hostCodexHome, { recursive: true, force: true });
    }
  });

  it("falls back to the legacy Codex model cache when the wrapper host home has no source catalog", async () => {
    const customHome = mkdtempSync(join(tmpdir(), "codex-home-test-"));
    const hostCodexHome = mkdtempSync(join(tmpdir(), "codex-host-home-test-"));
    const sessionHome = join(customHome, "test-session-id");
    const configPath = join(sessionHome, "config.toml");
    const catalogPath = join(sessionHome, "takode-leader-model-catalog.json");
    const { root, wrapperPath } = createMaiWrapperFixture({ hostCodexHome });
    const { readFileSync: realReadFileSync } = require("node:fs");
    const legacyCachePath = join(homedir(), ".codex", "models_cache.json");

    try {
      writeFileSync(join(hostCodexHome, "config.toml"), ['model = "gpt-5.5"', ""].join("\n"));
      mockExistsSync.mockImplementation((path: string) => path === legacyCachePath);
      mockReadFileSync.mockImplementation((path: string) => {
        if (path === legacyCachePath) {
          return JSON.stringify(
            {
              models: [
                {
                  slug: "gpt-5.5",
                  base_instructions: "Built-in prompt",
                  display_name: "GPT-5.5",
                  description: "Newest model",
                  effective_context_window_percent: 95,
                  context_window: 272000,
                  max_context_window: 272000,
                  auto_compact_token_limit: null,
                  visibility: "list",
                },
                { slug: "gpt-5.6-sol", base_instructions: "Built-in prompt" },
              ],
            },
            null,
            2,
          );
        }
        return "";
      });

      mockMaiWrapperBinary(wrapperPath);
      mockSpawn.mockReturnValueOnce(createMockCodexProc());

      await launcher.launch({
        backendType: "codex",
        cwd: "/tmp/project",
        codexSandbox: "workspace-write",
        codexBinary: wrapperPath,
        codexHome: customHome,
        codexLeaderCompactionMode: "recycle",
        env: {
          TAKODE_ROLE: "orchestrator",
        },
      });
      await waitForSpawnCalls(1);

      const config = realReadFileSync(configPath, "utf-8");
      expect(config).toContain(`model_catalog_json = ${JSON.stringify(catalogPath)}`);

      const catalog = JSON.parse(realReadFileSync(catalogPath, "utf-8"));
      expect(catalog.models.find((entry: any) => entry.slug === "gpt-5.5")).toMatchObject({
        display_name: "GPT-5.5",
        description: "Newest model",
        effective_context_window_percent: 95,
        context_window: 272000,
        max_context_window: 272000,
        auto_compact_token_limit: null,
        visibility: "list",
      });
      expect(catalog.models.find((entry: any) => entry.slug === "gpt-5.6-sol")).toMatchObject({
        context_window: 1_444_445,
        max_context_window: 1_444_445,
        auto_compact_token_limit: 1_300_000,
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(customHome, { recursive: true, force: true });
      rmSync(hostCodexHome, { recursive: true, force: true });
    }
  });

  it("does not inject legacy Codex auth for MAI-wrapper sessions when the wrapper host home has no auth.json", async () => {
    const customHome = mkdtempSync(join(tmpdir(), "codex-home-test-"));
    const hostCodexHome = mkdtempSync(join(tmpdir(), "codex-host-home-test-"));
    const sessionHome = join(customHome, "test-session-id");
    const legacyAuthPath = join(homedir(), ".codex", "auth.json");
    const sessionAuthPath = join(sessionHome, "auth.json");
    const { root, wrapperPath } = createMaiWrapperFixture({ hostCodexHome });

    try {
      writeFileSync(join(hostCodexHome, "config.toml"), ['model = "gpt-5.5"', ""].join("\n"));
      mkdirSync(sessionHome, { recursive: true });
      symlinkSync(legacyAuthPath, sessionAuthPath);

      mockExistsSync.mockImplementation((path: string) => {
        if (path === legacyAuthPath) return true;
        return false;
      });

      mockMaiWrapperBinary(wrapperPath);
      mockSpawn.mockReturnValueOnce(createMockCodexProc());

      await launcher.launch({
        backendType: "codex",
        cwd: "/tmp/project",
        codexSandbox: "workspace-write",
        codexBinary: wrapperPath,
        codexHome: customHome,
        env: {
          TAKODE_ROLE: "orchestrator",
        },
      });
      await waitForSpawnCalls(1);

      expect(mockSymlink).not.toHaveBeenCalledWith(legacyAuthPath, sessionAuthPath);
      expect(existsSync(sessionAuthPath)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(customHome, { recursive: true, force: true });
      rmSync(hostCodexHome, { recursive: true, force: true });
    }
  });

  it("links MAI-wrapper session auth to the wrapper host auth when present", async () => {
    const customHome = mkdtempSync(join(tmpdir(), "codex-home-test-"));
    const hostCodexHome = mkdtempSync(join(tmpdir(), "codex-host-home-test-"));
    const sessionHome = join(customHome, "test-session-id");
    const hostAuthPath = join(hostCodexHome, "auth.json");
    const sessionAuthPath = join(sessionHome, "auth.json");
    const { root, wrapperPath } = createMaiWrapperFixture({ hostCodexHome });

    try {
      writeFileSync(hostAuthPath, '{"tokens":{"id_token":"wrapper-host"}}\n', "utf-8");
      writeFileSync(join(hostCodexHome, "config.toml"), ['model = "gpt-5.5"', ""].join("\n"));

      mockMaiWrapperBinary(wrapperPath);
      mockSpawn.mockReturnValueOnce(createMockCodexProc());

      await launcher.launch({
        backendType: "codex",
        cwd: "/tmp/project",
        codexSandbox: "workspace-write",
        codexBinary: wrapperPath,
        codexHome: customHome,
        env: {
          TAKODE_ROLE: "orchestrator",
        },
      });
      await waitForSpawnCalls(1);

      expect(lstatSync(sessionAuthPath).isSymbolicLink()).toBe(true);
      expect(readlinkSync(sessionAuthPath)).toBe(hostAuthPath);
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(customHome, { recursive: true, force: true });
      rmSync(hostCodexHome, { recursive: true, force: true });
    }
  });

  it("launches MAI-wrapper-backed Codex workers with the session-local CODEX_HOME overlay", async () => {
    // Worker launches also need the hostname shim, otherwise codex.sh can
    // source the normal host env and write session config into the host home.
    const customHome = mkdtempSync(join(tmpdir(), "codex-home-test-"));
    const sessionHome = join(customHome, "test-session-id");
    const shimDir = join(sessionHome, ".mai-wrapper-bin");
    const { readFileSync: realReadFileSync } = require("node:fs");
    const { root, wrapperPath } = createMaiWrapperFixture();

    try {
      mockMaiWrapperBinary(wrapperPath);
      mockSpawn.mockReturnValueOnce(createMockCodexProc());

      await launcher.launch({
        backendType: "codex",
        cwd: "/tmp/project",
        codexSandbox: "workspace-write",
        codexBinary: wrapperPath,
        codexHome: customHome,
      });
      await waitForSpawnCalls(1);

      const [cmdAndArgs, options] = mockSpawn.mock.calls[0]!;
      expect(cmdAndArgs[0]).toBe(wrapperPath);
      expect(options.env.CODEX_HOME).toBe(sessionHome);
      expect(options.env.PATH.split(":")[0]).toBe(shimDir);

      const wrapperEnv = realReadFileSync(getMaiWrapperSessionEnvPath(root), "utf-8");
      expect(wrapperEnv).toContain('LITELLM_PROXY_URL="http://localhost:4000"');
      expect(wrapperEnv).toContain(`CODEX_HOME='${sessionHome}'`);
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(customHome, { recursive: true, force: true });
    }
  });

  it("bootstraps MAI-wrapper-backed Codex session homes from the wrapper CODEX_HOME", async () => {
    mockResolveBinary.mockReturnValue("/tmp/unused");
    mockSpawn.mockReturnValueOnce(createMockCodexProc());

    const customHome = mkdtempSync(join(tmpdir(), "codex-home-test-"));
    const hostCodexHome = "/Users/test/.codex/hosts/test-host";
    const sessionHome = join(customHome, "test-session-id");
    const { root, wrapperPath } = createMaiWrapperFixture({ hostCodexHome });

    try {
      mockMaiWrapperBinary(wrapperPath);
      mockExistingPaths(
        hostCodexHome,
        join(hostCodexHome, "skills"),
        join(hostCodexHome, "vendor_imports"),
        join(hostCodexHome, "prompts"),
        join(hostCodexHome, "rules"),
      );

      await launcher.launch({
        backendType: "codex",
        cwd: "/tmp/project",
        codexSandbox: "workspace-write",
        codexBinary: wrapperPath,
        codexHome: customHome,
      });
      await waitForSpawnCalls(1);

      expect(mockCp).toHaveBeenCalledWith(join(hostCodexHome, "vendor_imports"), join(sessionHome, "vendor_imports"), {
        recursive: true,
      });
      expect(mockCp).not.toHaveBeenCalledWith(join(homedir(), ".codex", "skills"), join(sessionHome, "skills"), {
        recursive: true,
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(customHome, { recursive: true, force: true });
    }
  });

  it("scrubs session-scoped developer instructions from seeded Codex config", async () => {
    // Host configs can already be contaminated; seeding a session home must
    // preserve reusable settings without carrying stale Takode guardrails.
    const customHome = mkdtempSync(join(tmpdir(), "codex-home-test-"));
    const hostCodexHome = mkdtempSync(join(tmpdir(), "codex-host-home-test-"));
    const sessionHome = join(customHome, "test-session-id");
    const configPath = join(sessionHome, "config.toml");
    const { root, wrapperPath } = createMaiWrapperFixture({ hostCodexHome });
    const { readFileSync: realReadFileSync } = require("node:fs");

    try {
      writeFileSync(
        join(hostCodexHome, "config.toml"),
        [
          'model = "gpt-5.5"',
          'developer_instructions = """',
          "old Takode session guardrails",
          '"""',
          'approval_policy = "on-request"',
          "",
          "[features]",
          "other_feature = true",
          "",
        ].join("\n"),
      );

      mockMaiWrapperBinary(wrapperPath);
      mockSpawn.mockReturnValueOnce(createMockCodexProc());

      await launcher.launch({
        backendType: "codex",
        cwd: "/tmp/project",
        codexSandbox: "workspace-write",
        codexBinary: wrapperPath,
        codexHome: customHome,
      });
      await waitForSpawnCalls(1);

      const config = realReadFileSync(configPath, "utf-8");
      expect(config).toContain('model = "gpt-5.5"');
      expect(config).toContain('approval_policy = "on-request"');
      expect(config).toContain("[features]");
      expect(config).toContain("other_feature = true");
      expect(config).toContain("multi_agent = true");
      expect(config).not.toContain("developer_instructions");
      expect(config).not.toContain("old Takode session guardrails");
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(customHome, { recursive: true, force: true });
      rmSync(hostCodexHome, { recursive: true, force: true });
    }
  });

  it("migrates legacy-only Codex skills into the official agents skill home", async () => {
    // Validates .agents is the active Codex skill source, with ~/.codex/skills
    // used only to preserve slugs that have not been migrated yet.
    mockResolveBinary.mockReturnValue("/opt/fake/codex");
    mockSpawn.mockReturnValueOnce(createMockCodexProc());

    const agentsSkills = join(homedir(), ".agents", "skills");
    const legacyHome = join(homedir(), ".codex");
    const legacySkills = join(legacyHome, "skills");
    const sessionSkills = join(homedir(), ".companion", "codex-home", "test-session-id", "skills");
    const legacyReview = join(legacySkills, "review");
    const legacyOnly = join(legacySkills, "legacy-only");

    mockExistingPaths(agentsSkills, legacyHome, legacySkills, join(agentsSkills, "review"));
    mockReaddir.mockImplementation(async (path: string, options?: { withFileTypes?: boolean }) => {
      if (path === agentsSkills && options?.withFileTypes) {
        return [mockDirent("review")];
      }
      if (path === legacySkills && options?.withFileTypes) {
        return [mockDirent("review"), mockDirent("legacy-only")];
      }
      return [];
    });

    await launchCodex();

    expect(mockRm).toHaveBeenCalledWith(sessionSkills, { recursive: true, force: true });
    expect(mockCp).not.toHaveBeenCalledWith(legacyReview, join(agentsSkills, "review"), { recursive: true });
    expect(mockCp).toHaveBeenCalledWith(legacyOnly, join(agentsSkills, "legacy-only"), { recursive: true });
    expect(mockCp).not.toHaveBeenCalledWith(legacyOnly, join(sessionSkills, "legacy-only"), { recursive: true });
  });

  it("migrates MAI-wrapper-backed legacy skills without mutating existing agents system skills", async () => {
    const customHome = mkdtempSync(join(tmpdir(), "codex-home-test-"));
    const hostCodexHome = mkdtempSync(join(tmpdir(), "codex-host-home-test-"));
    const sharedSkills = mkdtempSync(join(tmpdir(), "codex-shared-skills-test-"));
    const sessionHome = join(customHome, "test-session-id");
    const sessionSkills = join(sessionHome, "skills");
    const agentsSkills = join(homedir(), ".agents", "skills");
    const { root, wrapperPath } = createMaiWrapperFixture({ hostCodexHome });

    try {
      mkdirSync(join(sharedSkills, ".system"), { recursive: true });
      writeFileSync(join(sharedSkills, ".system", "README.txt"), "shared skill\n");
      mkdirSync(join(sharedSkills, ".system", "imagegen"), { recursive: true });
      writeFileSync(join(sharedSkills, ".system", "imagegen", "SKILL.md"), "shared imagegen skill\n");
      mkdirSync(join(sharedSkills, "quest"), { recursive: true });
      writeFileSync(join(sharedSkills, "quest", "SKILL.md"), "shared quest skill\n");
      symlinkSync(sharedSkills, join(hostCodexHome, "skills"));

      mkdirSync(join(sessionSkills, ".system", "imagegen"), { recursive: true });
      writeFileSync(join(sessionSkills, ".system", "imagegen", "SKILL.md"), "stale copied skill\n");
      mockExistingPaths(join(agentsSkills, ".system"));

      mockMaiWrapperBinary(wrapperPath);
      mockSpawn.mockReturnValueOnce(createMockCodexProc());

      await launcher.launch({
        backendType: "codex",
        cwd: "/tmp/project",
        codexSandbox: "workspace-write",
        codexBinary: wrapperPath,
        codexHome: customHome,
      });
      await waitForSpawnCalls(1);

      const resolvedSharedSkills = realpathSync(sharedSkills);
      expect(existsSync(sessionSkills)).toBe(false);
      expect(mockCp).toHaveBeenCalledWith(
        join(resolvedSharedSkills, "quest", "SKILL.md"),
        join(agentsSkills, "quest", "SKILL.md"),
        { recursive: true },
      );
      expect(mockRm).not.toHaveBeenCalledWith(join(agentsSkills, ".system"), { recursive: true, force: true });
      expect(mockCp).not.toHaveBeenCalledWith(
        join(resolvedSharedSkills, ".system", "README.txt"),
        join(agentsSkills, ".system", "README.txt"),
        { recursive: true },
      );
      expect(mockCp).not.toHaveBeenCalledWith(
        join(resolvedSharedSkills, ".system", "imagegen"),
        join(agentsSkills, ".system", "imagegen"),
        { recursive: true },
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(customHome, { recursive: true, force: true });
      rmSync(hostCodexHome, { recursive: true, force: true });
      rmSync(sharedSkills, { recursive: true, force: true });
    }
  });

  it("applies the derived context guard to containerized Codex leaders only", async () => {
    const customHome = mkdtempSync(join(tmpdir(), "codex-container-home-test-"));

    try {
      mockSpawn.mockReturnValueOnce(createMockCodexProc());
      const workerInfo = await launcher.launch({
        backendType: "codex",
        cwd: "/tmp/project",
        codexSandbox: "workspace-write",
        codexHome: customHome,
        containerId: "abc123def456",
        containerName: "companion-session-1",
        containerImage: "ubuntu:22.04",
      });
      await waitForSpawnCalls(1);

      let [cmdAndArgs] = mockSpawn.mock.calls[0]!;
      expect(cmdAndArgs).toContain("docker");
      expect(cmdAndArgs).toContain("exec");
      expect(cmdAndArgs).toContain("CODEX_HOME=/root/.codex");
      let bashIndex = cmdAndArgs.indexOf("-lc");
      expect(bashIndex).toBeGreaterThan(-1);
      let innerScript = cmdAndArgs[bashIndex + 1];
      expect(innerScript).not.toContain("model_context_window = 1444445");
      expect(innerScript).not.toContain("model_auto_compact_token_limit = 1300000");

      (launcher.getSession(workerInfo.sessionId) as any).isOrchestrator = true;
      (launcher.getSession(workerInfo.sessionId) as any).codexLeaderCompactionMode = "recycle";
      configureMachineSettings({ machineSettings: () => ({ claudeBinary: "", codexBinary: "codex" }) });
      mockSpawn.mockReturnValueOnce(createMockCodexProc(12346));
      const relaunch = await launcher.relaunch(workerInfo.sessionId);
      expect(relaunch.ok).toBe(true);
      await waitForSpawnCalls(2);

      [cmdAndArgs] = mockSpawn.mock.calls[1]!;
      expect(cmdAndArgs).toContain("CODEX_HOME=/root/.codex");
      bashIndex = cmdAndArgs.indexOf("-lc");
      expect(bashIndex).toBeGreaterThan(-1);
      innerScript = cmdAndArgs[bashIndex + 1];
      expect(innerScript).toContain("cat > \"/root/.codex/config.toml\" <<'__COMPANION_CODEX_CONFIG__'");
      expect(innerScript).toContain("model_context_window = 1444445");
      expect(innerScript).toContain("model_auto_compact_token_limit = 1300000");
      expect(innerScript).toContain(
        "exec 'codex' '-c' 'features.memories=false' '-c' 'memories.generate_memories=false' '-c' 'memories.use_memories=false' '--disable' 'multi_agent_v2' '-c' 'web_search=disabled' '-c' 'model=gpt-5.6-sol' '-a'",
      );
    } finally {
      rmSync(customHome, { recursive: true, force: true });
    }
  });

  it("records Codex leader recycle lineage across fresh-thread swaps", async () => {
    mockResolveBinary.mockReturnValue("/opt/fake/codex");
    mockSpawn.mockReturnValueOnce(createMockCodexProc());

    const info = await launchCodex();

    const session = launcher.getSession(info.sessionId)!;
    session.isOrchestrator = true;
    session.codexLeaderCompactionMode = "recycle";
    launcher.setCLISessionId(info.sessionId, "thread-a");

    const prepared = launcher.prepareCodexLeaderRecycle(info.sessionId, {
      trigger: "threshold",
      tokenUsage: {
        contextTokensUsed: 270_000,
        contextUsedPercent: 27,
      },
    });

    expect(prepared.ok).toBe(true);
    expect(session.codexLeaderRecyclePending).toEqual(
      expect.objectContaining({
        eventIndex: 0,
        trigger: "threshold",
      }),
    );
    expect(session.codexLeaderRecycleLineage?.cliSessionIds).toEqual(["thread-a"]);
    expect(session.codexLeaderRecycleLineage?.recycleEvents).toEqual([
      expect.objectContaining({
        trigger: "threshold",
        previousCliSessionId: "thread-a",
        tokenUsage: expect.objectContaining({
          contextTokensUsed: 270_000,
          contextUsedPercent: 27,
        }),
      }),
    ]);

    launcher.setCLISessionId(info.sessionId, "thread-b");
    expect(session.codexLeaderRecycleLineage?.cliSessionIds).toEqual(["thread-a", "thread-b"]);
    expect(session.codexLeaderRecycleLineage?.recycleEvents[0]?.nextCliSessionId).toBe("thread-b");

    launcher.completeCodexLeaderRecycle(info.sessionId);
    expect(session.codexLeaderRecyclePending).toBeNull();
  });
});
