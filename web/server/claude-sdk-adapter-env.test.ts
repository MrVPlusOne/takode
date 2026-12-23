import { afterEach, describe, expect, it, vi } from "vitest";

const mockGetEnrichedPath = vi.hoisted(() => vi.fn(() => "/usr/bin:/usr/local/bin"));
vi.mock("./path-resolver.js", () => ({
  getEnrichedPath: mockGetEnrichedPath,
}));

const sdkMocks = vi.hoisted(() => ({
  applyFlagSettings: vi.fn(async (_settings: unknown) => {}),
  // Claude's effective settings; none by default, as for a session on the Anthropic API.
  getSettings: vi.fn(async (): Promise<unknown> => ({ effective: {} })),
  setMcpServers: vi.fn(async (_servers: unknown) => ({ added: [], removed: [], errors: {} })),
  // Records each query the adapter starts: its prompt input and options.
  query: vi.fn((_params: { prompt: AsyncIterable<unknown>; options: Record<string, any> }) => ({
    close: vi.fn(),
    applyFlagSettings: sdkMocks.applyFlagSettings,
    getSettings: sdkMocks.getSettings,
    setMcpServers: sdkMocks.setMcpServers,
    [Symbol.asyncIterator]: () => ({ next: () => new Promise<never>(() => {}) }),
  })),
}));

vi.mock("@anthropic-ai/claude-agent-sdk", () => ({ query: sdkMocks.query }));

/** Start an adapter and return the options of the query it started. */
async function launchOptions(options: Partial<ConstructorParameters<typeof ClaudeSdkAdapter>[1]> = {}) {
  const before = sdkMocks.query.mock.calls.length;
  const adapter = new ClaudeSdkAdapter("sdk-session", { cwd: process.cwd(), ...options });
  await vi.waitFor(() => expect(sdkMocks.query.mock.calls.length).toBeGreaterThan(before));
  const params = sdkMocks.query.mock.calls.at(-1)![0];
  return { adapter, options: params.options, prompt: params.prompt };
}

import { ClaudeSdkAdapter } from "./claude-sdk-adapter.js";
import { claudeLongSleepHook } from "./bridge/bash-sleep-policy.js";
import { claudeEmptySlackThreadHook } from "./slack-thread-read-hint.js";

describe("ClaudeSdkAdapter launch env", () => {
  const originalGitEditor = process.env.GIT_EDITOR;
  const originalGitSequenceEditor = process.env.GIT_SEQUENCE_EDITOR;

  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    delete process.env.CLAUDECODE;
    if (originalGitEditor === undefined) {
      delete process.env.GIT_EDITOR;
    } else {
      process.env.GIT_EDITOR = originalGitEditor;
    }
    if (originalGitSequenceEditor === undefined) {
      delete process.env.GIT_SEQUENCE_EDITOR;
    } else {
      process.env.GIT_SEQUENCE_EDITOR = originalGitSequenceEditor;
    }
  });

  it("enforces noninteractive Git editors in the SDK query env", async () => {
    // The SDK adapter builds the query env itself, so launcher-level spawn
    // assertions do not cover the subprocess environment used by Claude SDK.
    process.env.GIT_EDITOR = "code --wait";
    process.env.GIT_SEQUENCE_EDITOR = "vim";

    const { options } = await launchOptions({
      env: {
        COMPANION_SERVER_ID: "test-server-id",
        GIT_EDITOR: "nano",
        GIT_SEQUENCE_EDITOR: "emacs",
        EDITOR: "code --wait",
        VISUAL: "code --wait",
      },
    });

    expect(options.env.GIT_EDITOR).toBe("true");
    expect(options.env.GIT_SEQUENCE_EDITOR).toBe("true");
    expect(options.env.EDITOR).toBe("code --wait");
    expect(options.env.VISUAL).toBe("code --wait");
  });

  it("passes reasoning effort and betas into the SDK query options", async () => {
    const { options } = await launchOptions({ reasoningEffort: "max", betas: ["context-1m-2025-08-07"] });

    expect(options.effort).toBe("max");
    expect(options.betas).toEqual(["context-1m-2025-08-07"]);
  });

  it("keeps Claude Code's own system prompt and appends Takode's instructions", async () => {
    // query() starts from an empty system prompt unless given the preset;
    // without it, Claude would lose its tool and coding instructions. The
    // prompt is not recorded: a recorded one would keep a relaunched session
    // on the instructions of its first launch.
    const { options } = await launchOptions({ instructions: "Takode session #5" });
    expect(options.systemPrompt).toEqual({
      type: "preset",
      preset: "claude_code",
      snapshot: false,
      append: "Takode session #5",
    });

    const { options: bare } = await launchOptions();
    expect(bare.systemPrompt).toEqual({ type: "preset", preset: "claude_code", snapshot: false });
  });

  it("loads user, project and local settings and the session's plugins", async () => {
    // Project settings carry CLAUDE.md loading and project permission rules.
    const { options } = await launchOptions({ pluginDirs: ["/plugins/takode"] });

    expect(options.settingSources).toEqual(["user", "project", "local"]);
    expect(options.plugins).toEqual([{ type: "local", path: "/plugins/takode" }]);
  });

  it("turns off Claude's commit and PR attribution through the flag-settings overlay", async () => {
    // Claude Code's own instructions ask for "Co-Authored-By: Claude" and
    // "Generated with Claude Code" lines; Takode sessions add none. The overlay
    // merges with a launcher's own --settings (the Copilot launcher keeps its
    // credentials there), which the `settings` option would replace.
    const { options } = await launchOptions({ claudeBinary: "claude-copilot" });
    expect(sdkMocks.applyFlagSettings).toHaveBeenCalledWith({ attribution: { commit: "", pr: "" } });
    expect(options).not.toHaveProperty("settings");
  });

  it("gives Claude an auto-compact window through its environment variable", async () => {
    // Scribes keep running with a context limit. Claude Code reads the window once at start, from
    // CLAUDE_CODE_AUTO_COMPACT_WINDOW or --settings: a later applyFlagSettings does not move it.
    const { options } = await launchOptions({
      autoCompactWindow: 256_000,
      env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "1" },
    });
    expect(options.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBe("256000");
    expect(options).not.toHaveProperty("settings");

    const { options: unset } = await launchOptions();
    expect(unset.env).not.toHaveProperty("CLAUDE_CODE_AUTO_COMPACT_WINDOW");
  });

  it("uses a configured Claude binary and a host spawn hook, else the SDK's bundled Claude", async () => {
    const spawnProcess = vi.fn();
    const { options } = await launchOptions({ claudeBinary: "claude", spawnProcess });
    expect(options.pathToClaudeCodeExecutable).toBe("claude");
    expect(options.spawnClaudeCodeProcess).toBe(spawnProcess);

    const { options: defaults } = await launchOptions();
    expect(defaults).not.toHaveProperty("pathToClaudeCodeExecutable");
    expect(defaults).not.toHaveProperty("spawnClaudeCodeProcess");
  });

  it("delivers prompts on Claude's input stream in order, including ones sent before start", async () => {
    const { adapter, prompt } = await launchOptions();
    adapter.sendBrowserMessage({ type: "user_message", content: "first" });
    adapter.sendBrowserMessage({ type: "user_message", content: "second" });

    const input = prompt[Symbol.asyncIterator]();
    const texts = [(await input.next()).value, (await input.next()).value].map(
      (msg: any) => msg.message.content[0].text,
    );
    expect(texts).toEqual(["first", "second"]);
    expect(adapter.hasTurnInFlight()).toBe(true);

    // Disconnecting ends Claude's input so the SDK closes its stdin.
    await adapter.disconnect();
    expect((await input.next()).done).toBe(true);
  });

  it("does not count a resumed process's report on lost background tasks as a turn's end", async () => {
    // Claude 2.1.311, resumed after its process ended with background tasks running, first records
    // them as stopped and reports that as a result without asking the model anything. It came after
    // the first prompt was handed over, so it ended that prompt's turn and leaders heard "done".
    const { adapter } = await launchOptions();
    const results: any[] = [];
    adapter.onBrowserMessage((msg) => msg.type === "result" && results.push(msg));
    adapter.sendBrowserMessage({ type: "user_message", content: "continue" });
    const bookkeeping = {
      type: "result",
      subtype: "success",
      is_error: false,
      num_turns: 0,
      duration_api_ms: 0,
      result: "",
      origin: { kind: "task-notification" },
    };
    (adapter as any).handleSdkMessage(bookkeeping);
    expect(results).toEqual([]);
    expect(adapter.hasTurnInFlight()).toBe(true);

    // A task that ends while Claude is idle does start a turn, which counts.
    (adapter as any).handleSdkMessage({ ...bookkeeping, num_turns: 1, result: "The build passed." });
    expect(results).toHaveLength(1);
    await adapter.disconnect();
  });

  it("says on each result how many prompts Claude still runs as turns of their own", async () => {
    // A prompt sent while Claude runs a turn is either folded into that turn or run as its own
    // turn afterwards. Claude lists the prompts each turn consumed (by the uuid each prompt
    // carries), so the bridge knows whether another result follows. Before, every queued prompt
    // was taken as folded in, and a leader was reminded to answer a message it was about to answer.
    const { adapter, prompt } = await launchOptions();
    const results: any[] = [];
    adapter.onBrowserMessage((msg) => results.push(msg));
    adapter.sendBrowserMessage({ type: "user_message", content: "first" });
    adapter.sendBrowserMessage({ type: "user_message", content: "second" });
    const input = prompt[Symbol.asyncIterator]();
    const [first, second] = [(await input.next()).value, (await input.next()).value].map((msg: any) => msg.uuid);
    expect(first).not.toBe(second);

    (adapter as any).handleSdkMessage({ type: "result", user_message_uuids: [first] });
    expect(results.at(-1).prompts_waiting).toBe(1);
    expect(adapter.hasTurnInFlight()).toBe(true);
    (adapter as any).handleSdkMessage({ type: "result", user_message_uuids: [second] });
    expect(results.at(-1).prompts_waiting).toBe(0);
    expect(adapter.hasTurnInFlight()).toBe(false);

    // A Claude that doesn't say: nothing is assumed to be waiting.
    adapter.sendBrowserMessage({ type: "user_message", content: "third" });
    (adapter as any).handleSdkMessage({ type: "result" });
    expect(results.at(-1)).not.toHaveProperty("prompts_waiting");
    expect(adapter.hasTurnInFlight()).toBe(false);
    await adapter.disconnect();
  });

  it("lets Claude retry model requests longest inside a turn unless a value is configured", async () => {
    // Longer in-turn retries let most network outages end without a hidden
    // continue prompt; an explicit session or server setting must still win.
    const launchEnv = async (env?: Record<string, string>) => (await launchOptions(env ? { env } : {})).options.env;
    const original = process.env.CLAUDE_CODE_MAX_RETRIES;
    try {
      delete process.env.CLAUDE_CODE_MAX_RETRIES;
      expect((await launchEnv()).CLAUDE_CODE_MAX_RETRIES).toBe("15");
      expect((await launchEnv({ CLAUDE_CODE_MAX_RETRIES: "7" })).CLAUDE_CODE_MAX_RETRIES).toBe("7");
      process.env.CLAUDE_CODE_MAX_RETRIES = "4";
      expect((await launchEnv()).CLAUDE_CODE_MAX_RETRIES).toBe("4");
    } finally {
      if (original === undefined) delete process.env.CLAUDE_CODE_MAX_RETRIES;
      else process.env.CLAUDE_CODE_MAX_RETRIES = original;
    }
  });

  it("lets Bash calls ask for timeouts up to a day unless a value is configured", async () => {
    // Claude Code caps a Bash call's timeout at 10 minutes (2 hours in the
    // background) by default, so a long `takode exec` could not be waited for;
    // an explicit session or server setting must still win.
    const launchEnv = async (env?: Record<string, string>) => (await launchOptions(env ? { env } : {})).options.env;
    const original = process.env.BASH_MAX_TIMEOUT_MS;
    try {
      delete process.env.BASH_MAX_TIMEOUT_MS;
      expect((await launchEnv()).BASH_MAX_TIMEOUT_MS).toBe("86400000");
      expect((await launchEnv({ BASH_MAX_TIMEOUT_MS: "900000" })).BASH_MAX_TIMEOUT_MS).toBe("900000");
      process.env.BASH_MAX_TIMEOUT_MS = "1200000";
      expect((await launchEnv()).BASH_MAX_TIMEOUT_MS).toBe("1200000");
    } finally {
      if (original === undefined) delete process.env.BASH_MAX_TIMEOUT_MS;
      else process.env.BASH_MAX_TIMEOUT_MS = original;
    }
  });

  it("turns Claude Code's own auto memory off for every session, whatever is configured", async () => {
    // Saved there, a user's preference reaches only Claude sessions in the same repository; Takode
    // memory is the one place for it. An env profile or a resumed conversation must not bring it back.
    const launches = [{}, { env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "0" } }, { cliSessionId: "resumed" }];
    for (const launch of launches) {
      expect((await launchOptions(launch)).options.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY).toBe("1");
    }
  });

  it("does not hand a parent Claude Code session's variables or login to Claude", async () => {
    // A server started inside Claude Desktop inherits its host-auth markers;
    // passed on, they make Claude wait for a login the host never supplies
    // ("Not logged in"). CLAUDECODE would also trip Claude's nesting guard.
    const parent = {
      CLAUDECODE: "1",
      CLAUDE_CODE_ENTRYPOINT: "claude-desktop-3p",
      CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: "1",
      CLAUDE_CODE_HOST_AUTH_ENV_VAR: "ANTHROPIC_AUTH_TOKEN",
      ANTHROPIC_AUTH_TOKEN: "desktop-host-token",
      CLAUDE_CODE_SESSION_ID: "parent-session",
      ANTHROPIC_BASE_URL: "https://proxy.example",
    };
    const saved = Object.fromEntries(Object.keys(parent).map((key) => [key, process.env[key]]));
    Object.assign(process.env, parent);
    try {
      const { options } = await launchOptions();
      for (const key of Object.keys(parent).filter((key) => key !== "ANTHROPIC_BASE_URL")) {
        expect(options.env[key], key).toBeUndefined();
      }
      expect(options.env.ANTHROPIC_BASE_URL).toBe("https://proxy.example");
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it("guards the session's long sleeps with a hook, which works in every permission mode", async () => {
    // A hook rather than an interrupt: interrupting the turn would cancel every running sub-agent.
    const { options } = await launchOptions({ permissionMode: "bypassPermissions" });
    expect(options.hooks.PreToolUse).toContain(claudeLongSleepHook);
  });

  it("adds a note to empty Slack thread reads with a hook", async () => {
    const { options } = await launchOptions({});
    expect(options.hooks.PostToolUse).toContain(claudeEmptySlackThreadHook);
  });

  it("passes allowed tools into the SDK query options", async () => {
    const { options } = await launchOptions({ allowedTools: ["Read", "Bash"] });

    expect(options.allowedTools).toEqual(["Read", "Bash"]);
  });

  it("limits the built-in tools only when asked", async () => {
    const limited = await launchOptions({ tools: ["Read", "Bash"] });
    expect(limited.options.tools).toEqual(["Read", "Bash"]);
    const { options } = await launchOptions({});
    expect(options).not.toHaveProperty("tools");
  });

  it("resumes at the Revert point so Claude truncates its context", async () => {
    // The CLI receives --resume-session-at for the chosen assistant message.
    const { options } = await launchOptions({ cliSessionId: "cli-session-1", resumeSessionAt: "assistant-uuid-7" });

    expect(options.resume).toBe("cli-session-1");
    expect(options.resumeSessionAt).toBe("assistant-uuid-7");
  });

  it("does not set a Revert point on an ordinary resume or a new session", async () => {
    const { options } = await launchOptions({ cliSessionId: "cli-session-1" });
    expect(options.resume).toBe("cli-session-1");
    expect(options).not.toHaveProperty("resumeSessionAt");

    // A Revert point without a session to resume is meaningless.
    const { options: fresh } = await launchOptions({ resumeSessionAt: "assistant-uuid-7" });
    expect(fresh).not.toHaveProperty("resume");
    expect(fresh).not.toHaveProperty("resumeSessionAt");
  });

  it("reports the connection only when its asynchronous startup connects", async () => {
    // The bridge attaches the adapter before startup finishes, so a browser can
    // get a snapshot saying disconnected in between; it relies on this callback
    // to announce the real connection afterwards.
    const adapter = new ClaudeSdkAdapter("sdk-session", { cwd: process.cwd() });
    const connectedWhenCalled: boolean[] = [];
    adapter.onConnect(() => connectedWhenCalled.push(adapter.isConnected()));
    expect(adapter.isConnected()).toBe(false);
    expect(connectedWhenCalled).toEqual([]);

    await vi.waitFor(() => expect(connectedWhenCalled).toEqual([true]));
  });

  it("gives a Claude on GitHub Copilot the web search tool and nothing to others", async () => {
    // Copilot rejects Claude's own WebSearch; the adapter learns the provider from Claude's settings.
    const copilotSettings = { effective: { env: { ANTHROPIC_BASE_URL: "https://api.githubcopilot.com" } } };
    // The server's own environment also counts, so keep the test runner's out of it.
    vi.stubEnv("ANTHROPIC_BASE_URL", "");
    sdkMocks.getSettings.mockResolvedValue(copilotSettings);
    try {
      const { options } = await launchOptions();
      expect(options.hooks.PreToolUse[0].matcher).toBe("WebSearch");
      await vi.waitFor(() =>
        expect(sdkMocks.setMcpServers).toHaveBeenCalledWith({
          "takode-web": expect.objectContaining({ type: "stdio" }),
        }),
      );
    } finally {
      sdkMocks.getSettings.mockResolvedValue({ effective: {} });
    }

    sdkMocks.setMcpServers.mockClear();
    const settingsReads = sdkMocks.getSettings.mock.calls.length;
    await launchOptions();
    await vi.waitFor(() => expect(sdkMocks.getSettings.mock.calls.length).toBeGreaterThan(settingsReads));
    expect(sdkMocks.setMcpServers).not.toHaveBeenCalled();
  });
});
