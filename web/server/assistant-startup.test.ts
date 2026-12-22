import { homedir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import type { CliLauncher } from "./cli-launcher.js";
import type { WsBridge } from "./ws-bridge.js";
import { setLibrarySessionArchiver, setLibrarySessionCreator } from "./library-session-creator.js";
import { assistantBackendFor, retireScribes, startAssistant } from "./assistant-startup.js";
import { TopicStore } from "./topic-store.js";
import type { TopicService } from "./topic-service.js";
import { _resetForTest, updateSettings } from "./settings-manager.js";
import { getAssistantService, setAssistantService } from "./routes/assistant.js";
import { assistantUserInstructions } from "./assistant-registry.js";
import { buildAssistantInstructions } from "./assistant-brief.js";

/**
 * The assistant starts here, in this machine's home, at low reasoning effort on the backend Settings
 * name (by default the leaders'), with the first news it gets; the leaders' Scribes still running are archived at server start.
 * Runs under the test suite's disposable HOME, so the stores it loads are empty.
 */

afterEach(() => {
  setAssistantService(null);
  _resetForTest();
});

describe("startAssistant", () => {
  async function assistantBody() {
    const bodies: Array<{ body: Record<string, unknown>; internal: unknown }> = [];
    setLibrarySessionCreator(async (body, internal) => {
      bodies.push({ body, internal });
      return { sessionId: `assistant-${bodies.length}` };
    });
    const sessions = new Map<string, Record<string, unknown>>([
      ["leader", { sessionId: "leader", isOrchestrator: true, backendType: "codex", hostId: "laptop" }],
      ["gone", { sessionId: "gone", isOrchestrator: true, backendType: "codex", archived: true }],
    ]);
    const launcher = {
      getSession: (id: string) => sessions.get(id),
      getSessionNum: () => 7,
      listSessions: () => [...sessions.values()],
    } as unknown as CliLauncher;
    const wsBridge = {
      broadcastGlobal: vi.fn(),
      getSession: (id: string) => (id === "leader" ? { id, messageHistory: [], state: {} } : undefined),
      injectUserMessage: () => "sent",
    } as unknown as WsBridge;
    const threads = new TopicStore(`${homedir()}/assistant-startup-test-${Math.random().toString(36).slice(2)}`);
    await threads.load();
    const service = await startAssistant({
      serverId: `assistant-test-${Math.random().toString(36).slice(2)}`,
      wsBridge,
      launcher,
      topics: { store: threads } as unknown as TopicService,
      sessionName: () => "Leader",
    });
    // New instructions go at once, and start the assistant to hear them.
    service.store.setInstructions("Keep my list short.");
    await service.deliver();
    return bodies;
  }

  it("starts every process with the user's saved instructions, without archived leaders' ones", async () => {
    // The launcher puts them in the assistant's brief, where a compaction can't drop them.
    await assistantBody();
    const store = getAssistantService()!.store;
    store.setLeaderInstructions("leader", "Drafts to post are my turn.");
    store.setLeaderInstructions("gone", "Never shown.");
    const saved = assistantUserInstructions();
    expect(saved).toEqual({
      general: "Keep my list short.",
      leaders: [{ leaderNum: 7, text: "Drafts to post are my turn." }],
    });
    const instructions = buildAssistantInstructions({ assistantOrder: true, userInstructions: saved });
    expect(instructions).toMatch(
      /\n## User instructions\n[^]*all your work:\*\*\n\nKeep my list short\.\n\n\*\*For #7's items:\*\*\n\nDrafts to post are my turn\.\n$/,
    );
    expect(buildAssistantInstructions({ assistantOrder: true, userInstructions: { leaders: [] } })).not.toContain(
      "\n## User instructions",
    );
  });

  it("starts the assistant here at low effort on the leaders' backend, whatever machine they run on", async () => {
    const [created] = await assistantBody();
    expect(created!.internal).toEqual({ assistant: true });
    expect(created!.body).toMatchObject({
      backend: "codex",
      codexReasoningEffort: "low",
      cwd: homedir(),
      fixedName: "Assistant",
      permissionMode: "codex-full-access",
    });
    expect(created!.body).not.toHaveProperty("hostId");
  });

  it("runs on Claude when Settings name it", async () => {
    updateSettings({ assistantBackend: "claude" });
    const [created] = await assistantBody();
    expect(created!.body).toMatchObject({
      backend: "claude",
      claudeReasoningEffort: "low",
      permissionMode: "bypassPermissions",
    });
  });
});

describe("assistantBackendFor", () => {
  it("follows Settings, else the backend most active leaders use, else Claude", () => {
    // A user with only Codex set up must get a Codex assistant without touching Settings.
    const leader = (backendType: string, archived = false) => ({ isOrchestrator: true, backendType, archived });
    const worker = { backendType: "codex" };
    expect(assistantBackendFor("auto", [leader("codex"), leader("codex"), leader("claude-sdk")])).toBe("codex");
    expect(assistantBackendFor("auto", [leader("codex"), leader("claude-sdk", true), worker])).toBe("codex");
    expect(assistantBackendFor("auto", [leader("codex"), leader("claude-sdk")])).toBe("claude");
    expect(assistantBackendFor("auto", [leader("codex"), leader("antigravity")])).toBe("codex");
    expect(assistantBackendFor(undefined, [worker])).toBe("claude");
    expect(assistantBackendFor("claude", [leader("codex")])).toBe("claude");
  });
});

describe("retireScribes", () => {
  it("archives every leader's Scribe still running and a stray assistant, and nothing else", async () => {
    const archived: string[] = [];
    setLibrarySessionArchiver(async (sessionId) => {
      archived.push(sessionId);
    });
    const sessions = [
      { sessionId: "active-leader", isOrchestrator: true },
      { sessionId: "scribe-of-active", scribeFor: "active-leader" },
      { sessionId: "scribe-of-deleted", scribeFor: "deleted-leader" },
      { sessionId: "old-scribe", scribeFor: "active-leader", archived: true },
      { sessionId: "worker", herdedBy: "active-leader" },
      { sessionId: "assistant-1", assistant: true },
      // Left by a crash between starting the new assistant and retiring this one.
      { sessionId: "assistant-0", assistant: true },
    ];
    await retireScribes({ listSessions: () => sessions } as unknown as CliLauncher, "assistant-1");
    expect(archived).toEqual(["scribe-of-active", "scribe-of-deleted", "assistant-0"]);
  });
});
