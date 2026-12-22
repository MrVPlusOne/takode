import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";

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

vi.mock("node:crypto", async (importOriginal) => {
  const actual = (await importOriginal()) as any;
  return {
    ...actual,
    randomUUID: () => "test-session-id",
    randomBytes: (n: number) => ({ toString: () => "a".repeat(n * 2) }),
  };
});

const mockResolveBinary = vi.hoisted(() => vi.fn((_name: string): string | null => "/opt/fake/codex"));
const mockGetEnrichedPath = vi.hoisted(() => vi.fn(() => "/usr/bin:/usr/local/bin"));
const mockCaptureUserShellEnv = vi.hoisted(() => vi.fn((): Record<string, string> => ({})));
vi.mock("./path-resolver.js", () => ({
  resolveBinary: mockResolveBinary,
  getEnrichedPath: mockGetEnrichedPath,
  captureUserShellEnv: mockCaptureUserShellEnv,
}));

const mockLegacyCodexHome = vi.hoisted(() => vi.fn(() => "/tmp/nonexistent-codex-home"));
vi.mock("./codex-home.js", async (importOriginal) => {
  const actual = (await importOriginal()) as any;
  return {
    ...actual,
    getLegacyCodexHome: mockLegacyCodexHome,
  };
});

const mockCodexInitErrorCallbacks = vi.hoisted(() => [] as Array<(error: string) => void>);
const mockCodexAdapterOptions = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock("./codex-adapter.js", () => ({
  CodexAdapter: class {
    constructor(_proc: unknown, _sessionId: string, options: Record<string, unknown>) {
      mockCodexAdapterOptions.push(options);
    }

    onInitError(cb: (error: string) => void) {
      mockCodexInitErrorCallbacks.push(cb);
    }
  },
}));

import { SessionStore } from "./session-store.js";
import { CliLauncher, type LaunchOptions } from "./cli-launcher.js";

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
  return {
    pid,
    kill: vi.fn((signal?: string) => {
      resolveExit(signal === "SIGKILL" ? 137 : 0);
    }),
    exited: exitedPromise,
    stdin: new WritableStream<Uint8Array>(),
    stdout: null,
    stderr: null,
  };
}

async function waitForSpawnCalls(count: number) {
  const deadline = Date.now() + 2000;
  while (mockSpawn.mock.calls.length < count) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${count} Codex spawn calls`);
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
}

function dockerExecEnvValue(args: string[], key: string): string | undefined {
  for (let i = 0; i < args.length - 1; i++) {
    if (args[i] !== "-e") continue;
    const [name, ...valueParts] = args[i + 1].split("=");
    if (name === key) return valueParts.join("=");
  }
  return undefined;
}

const mockSpawn = vi.fn();
const bunGlobal = globalThis as typeof globalThis & { Bun?: any };
const hadBunGlobal = typeof bunGlobal.Bun !== "undefined";
const originalBunSpawn = hadBunGlobal ? bunGlobal.Bun!.spawn : undefined;
if (hadBunGlobal) {
  (bunGlobal.Bun as { spawn?: unknown }).spawn = mockSpawn;
} else {
  bunGlobal.Bun = { spawn: mockSpawn };
}

let tempDir: string;
let store: SessionStore;
let launcher: CliLauncher;

beforeEach(() => {
  vi.clearAllMocks();
  sdkAdapterLaunches.length = 0;
  mockCodexInitErrorCallbacks.length = 0;
  mockCodexAdapterOptions.length = 0;
  tempDir = mkdtempSync(join(tmpdir(), "launcher-codex-env-test-"));
  store = new SessionStore(tempDir);
  launcher = new CliLauncher(3456, { serverId: "test-server-id" });
  launcher.setStore(store);
  mockResolveBinary.mockReturnValue("/opt/fake/codex");
  mockGetEnrichedPath.mockReturnValue("/usr/bin:/usr/local/bin");
  mockCaptureUserShellEnv.mockReturnValue({});
  mockLegacyCodexHome.mockReturnValue(join(tempDir, "missing-legacy-codex-home"));
  mockSpawn.mockImplementation(() => createMockCodexProc());
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

afterAll(() => {
  if (hadBunGlobal) {
    (bunGlobal.Bun as { spawn?: unknown }).spawn = originalBunSpawn;
  } else {
    delete bunGlobal.Bun;
  }
});

it("passes Codex service tier through to adapter options", async () => {
  await launcher.launch({
    backendType: "codex",
    cwd: "/tmp/project",
    codexServiceTier: "priority",
    codexSandbox: "workspace-write",
  });
  await waitForSpawnCalls(1);

  expect(mockCodexAdapterOptions[0]).toMatchObject({
    serviceTier: "priority",
  });
});

it("passes derived Codex reasoning summary mode through to adapter options", async () => {
  const customHome = mkdtempSync(join(tempDir, "codex-home-"));
  const sessionHome = join(customHome, "test-session-id");
  mkdirSync(sessionHome, { recursive: true });
  writeFileSync(join(sessionHome, "config.toml"), 'model = "gpt-5.6-sol"\n', "utf-8");
  writeFileSync(
    join(sessionHome, "models_cache.json"),
    JSON.stringify({ models: [{ slug: "gpt-5.6-sol", supports_reasoning_summaries: true }] }),
    "utf-8",
  );

  await launcher.launch({
    backendType: "codex",
    cwd: "/tmp/project",
    codexSandbox: "workspace-write",
    codexHome: customHome,
    model: "gpt-5.6-sol",
  });
  await waitForSpawnCalls(1);

  expect(mockCodexAdapterOptions[0]).toMatchObject({
    reasoningSummary: "auto",
  });
});

describe("Codex launch env", () => {
  it.each<[string, LaunchOptions]>([
    ["worker", { codexMultiAgentVersion: "v2" }],
    ["reviewer", { codexMultiAgentVersion: "v1" }],
    ["leader", { isOrchestrator: true }],
    [
      "hidden delegate",
      {
        isOrchestrator: true,
        hidden: true,
        publicSessionNumber: false,
        parentSessionId: "parent-session",
        env: {
          TAKODE_ROLE: "orchestrator",
          TAKODE_DELEGATE_ROLE: "child",
          TAKODE_DELEGATE_ID: "del_memory_policy",
          TAKODE_DELEGATE_PARENT_SESSION_ID: "parent-session",
        },
      },
    ],
  ])("disables built-in memory on %s launch and relaunch without changing saved memory policy or data", async (_role, roleOptions) => {
    // Every managed role uses the real launcher. Existing homes may explicitly
    // enable memory; process overrides must win without rewriting user policy.
    const legacyHome = join(tempDir, "standalone");
    const customHome = join(tempDir, "managed");
    const sessionHome = join(customHome, "test-session-id");
    const enabledConfig = "[features]\nmemories = true\n[memories]\ngenerate_memories = true\nuse_memories = true\n";
    mkdirSync(legacyHome, { recursive: true });
    mkdirSync(join(sessionHome, "memories"), { recursive: true });
    writeFileSync(join(legacyHome, "config.toml"), enabledConfig);
    writeFileSync(join(sessionHome, "config.toml"), enabledConfig);
    const memoryPath = join(sessionHome, "memories", "MEMORY.md");
    const databasePath = join(sessionHome, "memories_1.sqlite");
    writeFileSync(memoryPath, "retained native memory\n");
    writeFileSync(databasePath, "retained database bytes\n");
    mockLegacyCodexHome.mockReturnValue(legacyHome);

    const session = await launcher.launch({
      backendType: "codex",
      cwd: tempDir,
      codexHome: customHome,
      permissionMode: "codex-custom",
      ...roleOptions,
    });
    await waitForSpawnCalls(1);
    expect(await launcher.relaunch(session.sessionId)).toEqual({ ok: true });
    await waitForSpawnCalls(2);

    const codexCommands = mockSpawn.mock.calls
      .map(([args]) => args)
      .filter((args): args is string[] => Array.isArray(args) && args.includes("app-server"));
    expect(codexCommands).toHaveLength(2);
    for (const args of codexCommands) {
      for (const key of ["features.memories", "memories.generate_memories", "memories.use_memories"]) {
        const index = args.indexOf(`${key}=false`);
        expect(index).toBeGreaterThan(0);
        expect(args[index - 1]).toBe("-c");
        expect(args.filter((arg: string) => arg.startsWith(`${key}=`))).toEqual([`${key}=false`]);
      }
      expect(args).not.toContain("-a");
      expect(args).not.toContain("-s");
    }
    expect(readFileSync(join(legacyHome, "config.toml"), "utf-8")).toBe(enabledConfig);
    const savedConfig = Bun.TOML.parse(readFileSync(join(sessionHome, "config.toml"), "utf-8"));
    expect(savedConfig).toMatchObject({
      features: { memories: true, multi_agent: true },
      memories: { generate_memories: true, use_memories: true },
    });
    if (roleOptions.isOrchestrator) expect(savedConfig).toHaveProperty("mcp_servers.takode_delegate");
    expect(readFileSync(memoryPath, "utf-8")).toBe("retained native memory\n");
    expect(readFileSync(databasePath, "utf-8")).toBe("retained database bytes\n");
  });

  it("enables Codex native multi-agent support in per-session config", async () => {
    const customHome = mkdtempSync(join(tempDir, "codex-home-test-"));
    const sessionHome = join(customHome, "test-session-id");
    const configPath = join(sessionHome, "config.toml");

    await launcher.launch({
      backendType: "codex",
      cwd: "/tmp/project",
      codexSandbox: "workspace-write",
      codexHome: customHome,
    });
    await waitForSpawnCalls(1);

    const updatedConfig = readFileSync(configPath, "utf-8");
    expect(updatedConfig).toContain("[features]");
    expect(updatedConfig).toContain("multi_agent = true");
    expect(updatedConfig).toContain("[shell_environment_policy]");
    expect(updatedConfig).toContain('"HOME"');
    expect(updatedConfig).toContain('"PATH"');
  });

  it("enforces noninteractive Git editors for host Codex and shell commands", async () => {
    // Codex filters child shell environment through config.toml, so process env
    // and shell_environment_policy both need the Git-specific editor keys.
    const customHome = mkdtempSync(join(tempDir, "codex-home-test-"));
    const sessionHome = join(customHome, "test-session-id");
    const configPath = join(sessionHome, "config.toml");

    await launcher.launch({
      backendType: "codex",
      cwd: "/tmp/project",
      codexSandbox: "workspace-write",
      codexHome: customHome,
      env: {
        GIT_EDITOR: "code --wait",
        GIT_SEQUENCE_EDITOR: "vim",
        EDITOR: "code --wait",
        VISUAL: "code --wait",
      },
    });
    await waitForSpawnCalls(1);

    const [, options] = mockSpawn.mock.calls[0];
    expect(options.env.GIT_EDITOR).toBe("true");
    expect(options.env.GIT_SEQUENCE_EDITOR).toBe("true");
    expect(options.env.EDITOR).toBe("code --wait");
    expect(options.env.VISUAL).toBe("code --wait");

    const updatedConfig = readFileSync(configPath, "utf-8");
    expect(updatedConfig).toContain('"GIT_EDITOR"');
    expect(updatedConfig).toContain('"GIT_SEQUENCE_EDITOR"');
  });

  it.each([
    [undefined, "codex_cli_rs"],
    ["codex_exec", "codex_exec"],
  ])("identifies Codex requests with the Codex CLI's product token (profile value %s)", async (profile, expected) => {
    // Copilot refuses rollout models (GPT-6.3 Astra) unless the User-Agent starts
    // with a Codex CLI token, which the app-server would otherwise take from
    // Takode's client name. An env profile's own value still wins.
    await launcher.launch({
      backendType: "codex",
      cwd: "/tmp/project",
      codexSandbox: "workspace-write",
      ...(profile ? { env: { CODEX_INTERNAL_ORIGINATOR_OVERRIDE: profile } } : {}),
    });
    await waitForSpawnCalls(1);
    expect(mockSpawn.mock.calls[0][1].env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE).toBe(expected);
  });

  it("passes noninteractive Git editors into containerized Codex sessions and generated config", async () => {
    // Container Codex can generate config.toml inside the docker exec script;
    // that generated config must preserve the shell-command Git editor policy.
    const customHome = mkdtempSync(join(tempDir, "codex-container-home-test-"));
    // The account catalog knows the model, so the session catalog gets its entry.
    mkdirSync(join(customHome, "test-session-id"), { recursive: true });
    writeFileSync(
      join(customHome, "test-session-id", "models_cache.json"),
      JSON.stringify({ models: [{ slug: "gpt-test-container", base_instructions: "Built-in prompt" }] }),
      "utf-8",
    );

    await launcher.launch({
      backendType: "codex",
      cwd: "/tmp/project",
      codexSandbox: "workspace-write",
      codexHome: customHome,
      model: "gpt-test-container",
      codexMultiAgentVersion: "v2",
      codexLeaderRecycleThresholdTokens: 260_000,
      containerId: "abc123def456",
      containerName: "companion-session-1",
      containerImage: "ubuntu:22.04",
      env: {
        GIT_EDITOR: "code --wait",
        GIT_SEQUENCE_EDITOR: "vim",
        EDITOR: "code --wait",
      },
    });
    await waitForSpawnCalls(1);

    const [cmdAndArgs] = mockSpawn.mock.calls[0];
    expect(dockerExecEnvValue(cmdAndArgs, "GIT_EDITOR")).toBe("true");
    expect(dockerExecEnvValue(cmdAndArgs, "GIT_SEQUENCE_EDITOR")).toBe("true");
    expect(dockerExecEnvValue(cmdAndArgs, "EDITOR")).toBe("code --wait");
    // Containers also send the Codex CLI's User-Agent token (see the host test above).
    expect(dockerExecEnvValue(cmdAndArgs, "CODEX_INTERNAL_ORIGINATOR_OVERRIDE")).toBe("codex_cli_rs");

    const bashIndex = cmdAndArgs.indexOf("-lc");
    expect(bashIndex).toBeGreaterThan(-1);
    const innerScript = cmdAndArgs[bashIndex + 1];
    expect(innerScript).toContain('"GIT_EDITOR"');
    expect(innerScript).toContain('"GIT_SEQUENCE_EDITOR"');
    // Container launches need both the explicit feature override and a container-local
    // model catalog so host paths or provider metadata cannot silently choose V1.
    expect(innerScript).toContain("'--enable' 'multi_agent_v2'");
    expect(innerScript).toContain("multi_agent_v2 = true");
    expect(innerScript).toContain('"multi_agent_version": "v2"');
    expect(innerScript).toContain("/root/.codex/takode-model-catalog.json");
    // Docker runs the same process policy, even with a separately materialized config.
    for (const key of ["features.memories", "memories.generate_memories", "memories.use_memories"]) {
      expect(innerScript).toContain(`'-c' '${key}=false'`);
    }
  });

  // A session keeps its own Codex home but must get what plain Codex gets from
  // ~/.codex: current settings at every launch, plugins, hooks, the user's own
  // developer instructions, and the provider key variable for login.
  it("carries the user's Codex settings, plugins, hooks, instructions and provider key into each launch", async () => {
    const legacyHome = join(tempDir, "standalone");
    const customHome = join(tempDir, "managed");
    const sessionHome = join(customHome, "test-session-id");
    const userConfig = (docsCommand: string) =>
      [
        'model_provider = "corp"',
        'developer_instructions = "Prefer pnpm."',
        "",
        "[model_providers.corp]",
        'env_key = "CORP_CODEX_KEY"',
        "",
        "[mcp_servers.docs]",
        `command = "${docsCommand}"`,
        "",
      ].join("\n");
    mkdirSync(join(legacyHome, "plugins", "cache"), { recursive: true });
    writeFileSync(join(legacyHome, "hooks.json"), "{}\n");
    writeFileSync(join(legacyHome, "config.toml"), userConfig("docs-v1"));
    mockLegacyCodexHome.mockReturnValue(legacyHome);
    vi.stubEnv("CORP_CODEX_KEY", "corp-secret");

    try {
      const session = await launcher.launch({ backendType: "codex", cwd: tempDir, codexHome: customHome });
      await waitForSpawnCalls(1);

      const [, options] = mockSpawn.mock.calls[0];
      expect(options.env.CORP_CODEX_KEY).toBe("corp-secret");
      expect(readlinkSync(join(sessionHome, "plugins"))).toBe(join(legacyHome, "plugins"));
      expect(readlinkSync(join(sessionHome, "hooks.json"))).toBe(join(legacyHome, "hooks.json"));
      const firstConfig = readFileSync(join(sessionHome, "config.toml"), "utf-8");
      expect(firstConfig).toContain('command = "docs-v1"');
      // Takode's instructions replace the config key; the user's are added to them instead.
      expect(firstConfig).not.toContain("developer_instructions");
      const adapterInstructions = String(mockCodexAdapterOptions[0]?.instructions);
      expect(adapterInstructions).toContain("## The user's own Codex developer instructions\n");
      expect(adapterInstructions.endsWith("Prefer pnpm.")).toBe(true);
      expect(launcher.getSession(session.sessionId)?.injectedSystemPrompt).not.toContain("Prefer pnpm.");

      // An edit to ~/.codex after the session was created reaches its relaunch.
      writeFileSync(join(legacyHome, "config.toml"), userConfig("docs-v2"));
      expect(await launcher.relaunch(session.sessionId)).toEqual({ ok: true });
      await waitForSpawnCalls(2);
      expect(readFileSync(join(sessionHome, "config.toml"), "utf-8")).toContain('command = "docs-v2"');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("passes explicit OPENAI_API_KEY through host Codex env when no session auth.json is available", async () => {
    const customHome = mkdtempSync(join(tempDir, "codex-home-"));
    const sessionHome = join(customHome, "test-session-id");
    const configPath = join(sessionHome, "config.toml");

    await launcher.launch({
      backendType: "codex",
      cwd: "/tmp/project",
      codexSandbox: "workspace-write",
      codexHome: customHome,
      env: { OPENAI_API_KEY: "sk-test" },
    });
    await waitForSpawnCalls(1);

    const updatedConfig = readFileSync(configPath, "utf-8");
    expect(updatedConfig).toContain("[shell_environment_policy]");
    expect(updatedConfig).not.toContain("companion-openai-env");
    const [, options] = mockSpawn.mock.calls[0];
    expect(options.env.OPENAI_API_KEY).toBe("sk-test");
  });

  it("preserves explicit OPENAI_API_KEY while linking session auth.json to the shared source", async () => {
    const legacyHome = join(tempDir, "legacy-codex-home");
    const customHome = mkdtempSync(join(tempDir, "codex-home-"));
    const sessionHome = join(customHome, "test-session-id");
    const legacyAuth = join(legacyHome, "auth.json");
    const sessionAuth = join(sessionHome, "auth.json");
    mkdirSync(legacyHome, { recursive: true });
    writeFileSync(legacyAuth, '{"tokens":{"id_token":"legacy"}}\n', "utf-8");
    mockLegacyCodexHome.mockReturnValue(legacyHome);

    await launcher.launch({
      backendType: "codex",
      cwd: "/tmp/project",
      codexSandbox: "workspace-write",
      codexHome: customHome,
      env: { OPENAI_API_KEY: "sk-test" },
    });
    await waitForSpawnCalls(1);

    expect(lstatSync(sessionAuth).isSymbolicLink()).toBe(true);
    expect(readlinkSync(sessionAuth)).toBe(legacyAuth);
    expect(readFileSync(sessionAuth, "utf-8")).toBe('{"tokens":{"id_token":"legacy"}}\n');
    const [, options] = mockSpawn.mock.calls[0];
    expect(options.env.OPENAI_API_KEY).toBe("sk-test");
  });

  it("preserves cliSessionId after transient Codex init transport closes", async () => {
    const session = await launcher.launch({
      backendType: "codex",
      cwd: "/tmp/project",
      codexSandbox: "workspace-write",
      env: { OPENAI_API_KEY: "sk-test" },
    });
    await waitForSpawnCalls(1);
    session.cliSessionId = "thread-existing";

    mockCodexInitErrorCallbacks[0]?.("Codex initialization failed: Transport closed");

    expect(session.cliSessionId).toBe("thread-existing");
    expect(session.state).toBe("exited");
  });

  it("gives a relaunched Codex conversation what changed in its instructions, until it has it", async () => {
    // As after a Restart Server with new instructions: the conversation still follows the old ones.
    const launchOptions = {
      backendType: "codex" as const,
      cwd: "/tmp/project",
      codexSandbox: "workspace-write" as const,
    };
    const session = await launcher.launch({ ...launchOptions, env: { OPENAI_API_KEY: "sk-test" } });
    await waitForSpawnCalls(1);
    expect(mockCodexAdapterOptions[0]?.instructionChange).toBeUndefined();
    session.cliSessionId = "thread-existing";
    session.injectedSystemPrompt = `${session.injectedSystemPrompt}\nA rule since dropped.`;

    expect(await launcher.relaunch(session.sessionId)).toEqual({ ok: true });
    await waitForSpawnCalls(2);
    const change = mockCodexAdapterOptions[1]?.instructionChange as { note: string; added: () => void };
    expect(change.note).toContain("-A rule since dropped.");
    expect(session.injectedSystemPrompt).not.toContain("A rule since dropped.");
    change.added();

    expect(await launcher.relaunch(session.sessionId)).toEqual({ ok: true });
    await waitForSpawnCalls(3);
    expect(mockCodexAdapterOptions[2]?.instructionChange).toBeUndefined();
  });

  it("relaunches with the preserved Codex thread after a transient init transport close", async () => {
    const session = await launcher.launch({
      backendType: "codex",
      cwd: "/tmp/project",
      codexSandbox: "workspace-write",
      env: { OPENAI_API_KEY: "sk-test" },
    });
    await waitForSpawnCalls(1);
    session.cliSessionId = "thread-existing";

    mockCodexInitErrorCallbacks[0]?.("Codex initialization failed: Transport closed");
    await launcher.relaunch(session.sessionId);
    await waitForSpawnCalls(2);

    expect(mockCodexAdapterOptions[1]?.threadId).toBe("thread-existing");
  });
});
