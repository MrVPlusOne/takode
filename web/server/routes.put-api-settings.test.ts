import { vi, describe, it, expect, beforeEach } from "vitest";
import { LEADER_PROFILE_POOLS, LEADER_PROFILE_PORTRAITS } from "../shared/leader-profile-portraits.js";

// Mock env-manager and git-utils modules before any imports
vi.mock("./env-manager.js", () => ({
  listEnvs: vi.fn(() => Promise.resolve([])),
  getEnv: vi.fn(() => Promise.resolve(null)),
  getEffectiveImage: vi.fn(() => Promise.resolve(null)),
  createEnv: vi.fn(() => Promise.resolve(undefined)),
  updateEnv: vi.fn(() => Promise.resolve(undefined)),
  deleteEnv: vi.fn(() => Promise.resolve(undefined)),
}));

vi.mock("node:child_process", () => {
  const execSyncMock = vi.fn((_cmd?: string) => "" as any);
  // exec mock: callback-based, delegates to execSync for consistent test behavior.
  // Attaches stdout/stderr to the error object so promisify(exec) can find them,
  // matching Node's custom exec promisify behavior.
  const execMock = vi.fn((...args: any[]) => {
    const cmd = args[0] as string;
    const callback = typeof args[1] === "function" ? args[1] : args[2];
    try {
      const result = execSyncMock(cmd);
      if (callback) callback(null, { stdout: result ?? "", stderr: "" });
    } catch (err) {
      const e = err as any;
      if (e.stdout === undefined) e.stdout = "";
      if (e.stderr === undefined) e.stderr = "";
      if (callback) callback(err, { stdout: e.stdout ?? "", stderr: e.stderr ?? "" });
    }
  });
  return { execSync: execSyncMock, exec: execMock };
});

const mockResolveBinary = vi.hoisted(() => vi.fn((_name: string) => null as string | null));
const mockExpandTilde = vi.hoisted(() => vi.fn((p: string) => p)); // pass-through by default
const mockCaptureUserShellEnv = vi.hoisted(() => vi.fn((_varNames: string[]) => ({}) as Record<string, string>));
vi.mock("./path-resolver.js", () => ({
  resolveBinary: mockResolveBinary,
  expandTilde: mockExpandTilde,
  captureUserShellEnv: mockCaptureUserShellEnv,
}));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    existsSync: vi.fn(() => true),
    readFileSync: vi.fn(() => ""),
  };
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    readFile: vi.fn((...args: Parameters<typeof actual.readFile>) => actual.readFile(...args)),
    stat: vi.fn((...args: Parameters<typeof actual.stat>) => actual.stat(...args)),
    access: vi.fn(async () => {}), // default: file exists (no throw)
  };
});

vi.mock("./git-utils.js", () => ({
  getRepoInfo: vi.fn(() => null),
  getRepoInfoAsync: vi.fn(async () => null),
  listBranches: vi.fn(() => []),
  listBranchesAsync: vi.fn(async () => []),
  listWorktrees: vi.fn(() => []),
  listWorktreesAsync: vi.fn(async () => []),
  ensureWorktree: vi.fn(),
  ensureWorktreeAsync: vi.fn(),
  gitFetch: vi.fn(() => ({ success: true, output: "" })),
  gitFetchAsync: vi.fn(async () => ({ success: true, output: "" })),
  gitPull: vi.fn(() => ({ success: true, output: "" })),
  gitPullAsync: vi.fn(async () => ({ success: true, output: "" })),
  checkoutBranch: vi.fn(),
  checkoutBranchAsync: vi.fn(async () => {}),
  removeWorktree: vi.fn(),
  removeWorktreeAsync: vi.fn(async () => ({ removed: true })),
  isWorktreeDirty: vi.fn(() => false),
  isWorktreeDirtyAsync: vi.fn(async () => false),
  archiveBranchAsync: vi.fn(async () => true),
  resolveDefaultBranch: vi.fn(() => "main"),
  getBranchStatus: vi.fn(() => ({ ahead: 0, behind: 0 })),
  deleteArchivedRefAsync: vi.fn(async () => {}),
}));

vi.mock("./session-names.js", () => ({
  getName: vi.fn(() => undefined),
  setName: vi.fn(),
  getAllNames: vi.fn(() => ({})),
  removeName: vi.fn(),
  getNextLeaderNumber: vi.fn(() => 1),
  _resetForTest: vi.fn(),
}));

vi.mock("./settings-manager.js", () => ({
  QUESTMASTER_COMPACT_SORT_COLUMNS: ["quest", "title", "owner", "leader", "status", "verify", "feedback", "updated"],
  DEFAULT_QUESTMASTER_COMPACT_SORT: { column: "updated", direction: "desc" },
  getSettings: vi.fn(() => ({
    serverName: "",
    serverId: "",
    serverSlug: "prod",
    pushoverUserKey: "",
    pushoverApiToken: "",
    pushoverDelaySeconds: 30,
    pushoverEnabled: true,
    pushoverEventFilters: {
      needsInput: true,
      review: true,
      notifyMe: true,
      error: true,
      urgent: true,
      overdueTodos: true,
    },
    pushoverBaseUrl: "",
    maxKeepAlive: 0,
    heavyRepoModeEnabled: false,
    namerConfig: { backend: "claude" },
    autoNamerEnabled: true,
    transcriptionConfig: {
      apiKey: "",
      baseUrl: "https://api.openai.com/v1",
      enhancementEnabled: true,
      enhancementModel: "gpt-5-mini",
    },
    editorConfig: { editor: "none" },
    sleepInhibitorDurationMinutes: 5,
    questmasterCompactSort: { column: "updated", direction: "desc" },
    codexLeaderContextWindowOverrideTokens: 1_000_000,
    codexLeaderRecycleThresholdTokens: 260_000,
    codexLeaderCompactionMode: "recycle",
    updatedAt: 0,
  })),
  updateSettings: vi.fn((patch) => ({
    serverName: "",
    serverId: "",
    serverSlug: "prod",
    pushoverUserKey: patch.pushoverUserKey ?? "",
    pushoverApiToken: patch.pushoverApiToken ?? "",
    pushoverDelaySeconds: patch.pushoverDelaySeconds ?? 30,
    pushoverEnabled: patch.pushoverEnabled ?? true,
    pushoverEventFilters: patch.pushoverEventFilters ?? {
      needsInput: true,
      review: true,
      notifyMe: true,
      error: true,
      overdueTodos: true,
    },
    pushoverBaseUrl: patch.pushoverBaseUrl ?? "",
    maxKeepAlive: patch.maxKeepAlive ?? 0,
    heavyRepoModeEnabled: patch.heavyRepoModeEnabled ?? false,
    namerConfig: patch.namerConfig ?? { backend: "claude" },
    autoNamerEnabled: patch.autoNamerEnabled ?? true,
    transcriptionConfig: patch.transcriptionConfig ?? {
      apiKey: "",
      baseUrl: "https://api.openai.com/v1",
      enhancementEnabled: true,
      enhancementModel: "gpt-5-mini",
    },
    editorConfig: patch.editorConfig ?? { editor: "none" },
    sleepInhibitorDurationMinutes: patch.sleepInhibitorDurationMinutes ?? 5,
    questmasterCompactSort: patch.questmasterCompactSort ?? { column: "updated", direction: "desc" },
    codexLeaderContextWindowOverrideTokens: patch.codexLeaderContextWindowOverrideTokens ?? 1_000_000,
    codexLeaderRecycleThresholdTokens: patch.codexLeaderRecycleThresholdTokens ?? 260_000,
    codexLeaderCompactionMode: patch.codexLeaderCompactionMode ?? "recycle",
    leaderProfilePools: patch.leaderProfilePools ?? { tako: true, shmi: true, animals: false },
    updatedAt: Date.now(),
  })),
  getServerName: vi.fn(() => ""),
  setServerName: vi.fn(),
  getServerId: vi.fn(() => "test-server-id"),
  getClaudeUserDefaultModel: vi.fn(async () => ""),
}));

const mockGetUsageLimits = vi.hoisted(() => vi.fn());
vi.mock("./usage-limits.js", () => ({
  getUsageLimits: mockGetUsageLimits,
}));

import { Hono } from "hono";
import { execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { access, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { buildOrchestratorSystemPrompt, createRoutes } from "./routes.js";
import { _resetModelCache } from "./routes/system.js";
import { setTopicService } from "./routes/topics.js";
import type { TopicService } from "./topic-service.js";
import { trafficStats } from "./traffic-stats.js";
import { _resetServerLoggerForTest, createLogger, initServerLogger } from "./server-logger.js";
import * as serverLoggerModule from "./server-logger.js";
import * as envManager from "./env-manager.js";
import * as gitUtils from "./git-utils.js";
import * as questStore from "./quest-store.js";
import * as sessionNames from "./session-names.js";
import * as settingsManager from "./settings-manager.js";
import * as transcriptionEnhancer from "./transcription-enhancer.js";
import { containerManager } from "./container-manager.js";

// ─── Mock factories ──────────────────────────────────────────────────────────

function createMockLauncher() {
  return {
    launch: vi.fn(() => ({
      sessionId: "session-1",
      state: "starting",
      cwd: "/test",
      createdAt: Date.now(),
    })),
    kill: vi.fn(async () => true),
    isAlive: vi.fn(() => true),
    relaunch: vi.fn(async () => ({ ok: true })),
    relaunchWithResumeAt: vi.fn(async () => ({ ok: true })),
    listSessions: vi.fn(() => []),
    getSession: vi.fn(),
    setArchived: vi.fn(),
    setWorktreeCleanupState: vi.fn(),
    updateWorktree: vi.fn(),
    removeSession: vi.fn(),
    getOrchestratorGuardrails: vi.fn(() => "# Takode — Cross-Session Orchestration\n..."),
    getPort: vi.fn(() => 3456),
    verifySessionAuthToken: vi.fn(() => true),
    herdSessions: vi.fn(() => ({ herded: [], notFound: [], conflicts: [], reassigned: [], leaders: [] })),
    unherdSession: vi.fn(() => false),
    getHerdedSessions: vi.fn(() => []),
    // resolveSessionId: pass-through for exact UUIDs (used by resolveId helper in routes)
    resolveSessionId: vi.fn((id: string) => id),
    getSessionNum: vi.fn(() => undefined),
  } as any;
}

function createMockBridge() {
  return {
    _sessions: {} as Record<string, any>,
    _vscodeSelectionState: null as any,
    _vscodeWindows: [] as any[],
    closeSession: vi.fn(),
    getSession: vi.fn(function (this: any, sessionId: string) {
      if (sessionId in this._sessions) return this._sessions[sessionId];
      const stateEntries = this.getAllSessions();
      const stateEntry = Array.isArray(stateEntries)
        ? stateEntries.find((entry: any) => entry?.session_id === sessionId || entry?.sessionId === sessionId)
        : null;
      const messageHistory = this.getMessageHistory(sessionId) ?? [];
      if (!stateEntry && messageHistory.length === 0) {
        return null;
      }
      return {
        id: sessionId,
        state: stateEntry?.state ?? stateEntry ?? {},
        messageHistory,
        notifications: [],
        pendingPermissions: new Map(),
        taskHistory: [],
        keywords: [],
        lastReadAt: 0,
        attentionReason: null,
        isGenerating: false,
      };
    }),
    getOrCreateSession: vi.fn(),
    getAllSessions: vi.fn(() => []),
    refreshWorktreeGitStateForSnapshot: vi.fn(async () => null),
    getLastUserMessage: vi.fn(() => undefined),
    isBackendConnected: vi.fn(() => false),
    markWorktree: vi.fn(),
    applyInitialSessionState: vi.fn(),
    setDiffBaseBranch: vi.fn(() => true),
    refreshGitInfoPublic: vi.fn(async () => true),
    onSessionArchived: vi.fn(),
    onSessionUnarchived: vi.fn(),
    persistSessionById: vi.fn(),
    broadcastToSession: vi.fn(),
    broadcastGlobal: vi.fn(),
    getVsCodeSelectionState: vi.fn(function (this: any) {
      return this._vscodeSelectionState;
    }),
    updateVsCodeSelectionState: vi.fn(function (this: any, state: any) {
      this._vscodeSelectionState = state;
      return true;
    }),
    getVsCodeWindowStates: vi.fn(function (this: any) {
      return this._vscodeWindows;
    }),
    upsertVsCodeWindowState: vi.fn(function (this: any, state: any) {
      const next = {
        ...state,
        workspaceRoots: [...(state.workspaceRoots ?? [])],
        lastSeenAt: 9999,
      };
      this._vscodeWindows = [...this._vscodeWindows.filter((window: any) => window.sourceId !== state.sourceId), next];
      return next;
    }),
    pollVsCodeOpenFileCommands: vi.fn(() => []),
    resolveVsCodeOpenFileResult: vi.fn(() => true),
    requestVsCodeOpenFile: vi.fn(async () => ({ sourceId: "window-a", commandId: "cmd-1" })),
    addTaskEntry: vi.fn(),
    updateQuestTaskEntries: vi.fn(),
    removeBoardRowFromAll: vi.fn(),
    prepareSessionForRevert: vi.fn(
      (sessionId: string, truncateIdx: number, options?: { clearCodexState?: boolean }) => {
        const session = bridge.getOrCreateSession.mock.results.at(-1)?.value;
        if (!session) return null;
        session.messageHistory = session.messageHistory.slice(0, truncateIdx);
        session.frozenCount = Math.min(session.frozenCount ?? 0, session.messageHistory.length);
        session.assistantAccumulator?.clear?.();
        session.pendingMessages = [];
        session.lastOutboundUserNdjson = null;
        session.userMessageIdsThisTurn = [];
        session.queuedTurnStarts = 0;
        session.queuedTurnReasons = [];
        session.queuedTurnUserMessageIds = [];
        session.queuedTurnInterruptSources = [];
        session.interruptedDuringTurn = false;
        session.interruptSourceDuringTurn = null;
        session.isGenerating = false;
        session.generationStartedAt = null;
        session.disconnectWasGenerating = false;
        session.seamlessReconnect = false;
        session.toolStartTimes?.clear?.();
        session.toolProgressOutput?.clear?.();
        session.dropReplayHistoryAfterRevert = session.backendType === "claude" || session.backendType === "claude-sdk";
        session.pendingPermissions?.clear?.();
        session.eventBuffer = [];
        session.awaitingCompactSummary = false;
        session.claudeCompactBoundarySeen = false;
        session.compactedDuringTurn = false;
        session.forceCompactPending = false;
        if (session.state) session.state.is_compacting = false;
        if (options?.clearCodexState) {
          session.pendingCodexTurns = [];
          session.pendingCodexInputs = [];
          session.pendingCodexRollback = null;
          session.pendingCodexRollbackError = null;
          if (session.optimisticRunningTimer) session.optimisticRunningTimer = null;
          bridge.broadcastToSession(sessionId, { type: "codex_pending_inputs", inputs: [] });
        }
        bridge.broadcastToSession(sessionId, { type: "permissions_cleared" });
        return session;
      },
    ),
    beginCodexRollback: vi.fn(
      (sessionId: string, plan: { numTurns: number; truncateIdx: number; clearCodexState: boolean }) => {
        const session = bridge.getOrCreateSession.mock.results.at(-1)?.value;
        const adapter = session?.codexAdapter;
        if (adapter?.isConnected?.() && adapter.rollbackTurns) {
          return {
            promise: adapter.rollbackTurns(plan.numTurns).then(() => {
              const reverted = bridge.prepareSessionForRevert(sessionId, plan.truncateIdx, {
                clearCodexState: plan.clearCodexState,
              });
              bridge.persistSessionSync(sessionId);
              bridge.broadcastToSession(sessionId, { type: "message_history", messages: reverted.messageHistory });
              bridge.broadcastToSession(sessionId, { type: "status_change", status: "idle" });
            }),
            requiresRelaunch: false,
          };
        }
        return { promise: Promise.resolve(), requiresRelaunch: true };
      },
    ),
    persistSessionSync: vi.fn(),
    getMessageHistory: vi.fn(() => []),
    getToolResult: vi.fn(() => null),
    injectUserMessage: vi.fn(() => "sent" as const),
    emitTakodeEvent: vi.fn(),
    subscribeTakodeEvents: vi.fn(() => () => {}),
    routeExternalPermissionResponse: vi.fn(),
    routeExternalInterrupt: vi.fn(async () => {}),
    routeBrowserMessage: vi.fn(function (this: any, session: any, msg: any) {
      if (msg?.type === "permission_response") {
        return this.routeExternalPermissionResponse(
          session,
          {
            type: "permission_response",
            request_id: msg.request_id,
            behavior: msg.behavior,
            ...(msg.updated_input ? { updated_input: msg.updated_input } : {}),
            ...(msg.message ? { message: msg.message } : {}),
          },
          msg.actorSessionId,
        );
      }
      if (msg?.type === "interrupt") {
        return this.routeExternalInterrupt(session, msg.interruptSource);
      }
      return undefined;
    }),
    getTrafficStatsSnapshot: vi.fn(() => ({
      windowStartedAt: 1000,
      capturedAt: 2000,
      totals: { messages: 1, payloadBytes: 10, wireBytes: 10 },
      buckets: [],
      sessions: {},
      historySyncBreakdown: {
        totals: {
          requests: 0,
          frozenDeltaBytes: 0,
          hotMessagesBytes: 0,
          frozenDeltaMessages: 0,
          hotMessagesCount: 0,
        },
        sessions: {},
      },
      toolResultFetches: {
        totals: { requests: 0, repeatedRequests: 0, payloadBytes: 0, errorRequests: 0 },
        sessions: {},
        topRepeated: [],
      },
    })),
    resetTrafficStats: vi.fn(),
  } as any;
}

function ensureBridgeSession(
  bridge: ReturnType<typeof createMockBridge>,
  sessionId: string,
  overrides: Record<string, unknown> = {},
) {
  return (bridge._sessions[sessionId] = {
    id: sessionId,
    state: {},
    browserSockets: new Set(),
    messageHistory: [],
    notifications: [],
    pendingPermissions: new Map(),
    taskHistory: [],
    keywords: [],
    lastReadAt: 0,
    attentionReason: null,
    isGenerating: false,
    ...overrides,
  });
}

function createMockStore() {
  return {
    setArchived: vi.fn(async () => true),
    flushAll: vi.fn(async () => {}),
  } as any;
}

function createMockRecorder() {
  return {
    getRecordingsDir: vi.fn(() => "/tmp/companion-recordings"),
    isGloballyEnabled: vi.fn(() => true),
    getMaxLines: vi.fn(() => 500000),
    isRecording: vi.fn(() => true),
    getRecordingStatus: vi.fn(() => ({ filePath: "/tmp/companion-recordings/session-1.jsonl" })),
    enableForSession: vi.fn(),
    disableForSession: vi.fn(),
    listRecordings: vi.fn(async () => []),
  } as any;
}

function createMockTimerManager() {
  return {
    createTimer: vi.fn(),
    listTimers: vi.fn(() => []),
    cancelTimer: vi.fn(async () => true),
    cancelAllTimers: vi.fn(async () => {}),
  } as any;
}

function createMockTracker() {
  return {
    addMapping: vi.fn(),
    getBySession: vi.fn(() => null),
    removeBySession: vi.fn(),
    isWorktreeInUse: vi.fn(() => false),
  } as any;
}

// ─── Test setup ──────────────────────────────────────────────────────────────

let app: Hono;
let launcher: ReturnType<typeof createMockLauncher>;
let bridge: ReturnType<typeof createMockBridge>;
let sessionStore: ReturnType<typeof createMockStore>;
let tracker: ReturnType<typeof createMockTracker>;
let recorder: ReturnType<typeof createMockRecorder>;
let timerManager: ReturnType<typeof createMockTimerManager>;

beforeEach(() => {
  vi.clearAllMocks();
  trafficStats.reset();
  _resetServerLoggerForTest();
  // Reset the LiteLLM model cache so each test starts clean.
  _resetModelCache();
  // Stub global fetch to prevent LiteLLM proxy calls in tests.
  // Model endpoint tests exercise the fallback path (models_cache.json).
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new Error("no proxy in tests"))),
  );
  launcher = createMockLauncher();
  bridge = createMockBridge();
  sessionStore = createMockStore();
  tracker = createMockTracker();
  recorder = createMockRecorder();
  timerManager = createMockTimerManager();
  app = new Hono();
  const terminalManager = { getInfo: () => null, spawn: () => "", kill: () => {} } as any;
  app.route(
    "/api",
    createRoutes(
      launcher,
      bridge,
      sessionStore,
      tracker,
      terminalManager,
      undefined,
      recorder,
      undefined,
      timerManager,
    ),
  );

  // Default no-op mocks for container workspace isolation (called during container session creation)
  vi.spyOn(containerManager, "copyWorkspaceToContainer").mockResolvedValue(undefined);
  vi.spyOn(containerManager, "reseedGitAuth").mockImplementation(() => {});
});

// ─── Sessions ────────────────────────────────────────────────────────────────

// ─── SSE Session Creation Streaming ──────────────────────────────────────────
/** Parse an SSE response body into an array of {event, data} objects */
async function parseSSE(res: Response): Promise<{ event: string; data: string }[]> {
  const text = await res.text();
  const events: { event: string; data: string }[] = [];
  // SSE frames are separated by double newlines
  for (const block of text.split("\n\n")) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    let event = "message";
    let data = "";
    for (const line of trimmed.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data = line.slice(5).trim();
    }
    if (data) events.push({ event, data });
  }
  return events;
}

describe("PUT /api/settings", () => {
  it("updates pushover settings", async () => {
    vi.mocked(settingsManager.updateSettings).mockReturnValue({
      serverName: "",
      serverId: "",
      serverSlug: "prod",
      pushoverUserKey: "u123",
      pushoverApiToken: "t456",
      pushoverDelaySeconds: 60,
      pushoverEnabled: true,
      pushoverEventFilters: {
        needsInput: true,
        review: true,
        notifyMe: true,
        error: true,
        urgent: true,
        overdueTodos: true,
      },
      pushoverBaseUrl: "",
      maxKeepAlive: 0,
      heavyRepoModeEnabled: false,
      namerConfig: { backend: "claude" },
      autoNamerEnabled: true,
      transcriptionConfig: {
        apiKey: "",
        baseUrl: "https://api.openai.com/v1",
        enhancementEnabled: true,
        enhancementModel: "gpt-5-mini",
      },
      editorConfig: { editor: "none" },
      sleepInhibitorDurationMinutes: 5,
      codexLeaderContextWindowOverrideTokens: 1_000_000,
      codexLeaderRecycleThresholdTokens: 260_000,
      updatedAt: 456,
    });

    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pushoverUserKey: "u123", pushoverApiToken: "t456", pushoverDelaySeconds: 60 }),
    });

    expect(res.status).toBe(200);
    expect(settingsManager.updateSettings).toHaveBeenCalledWith({
      pushoverUserKey: "u123",
      pushoverApiToken: "t456",
      pushoverDelaySeconds: 60,
      pushoverEnabled: undefined,
      pushoverEventFilters: undefined,
      pushoverBaseUrl: undefined,
      maxKeepAlive: undefined,
      heavyRepoModeEnabled: undefined,
      namerConfig: undefined,
      autoNamerEnabled: undefined,
      transcriptionConfig: undefined,
      editorConfig: undefined,
      sleepInhibitorDurationMinutes: undefined,
      questmasterCompactSort: undefined,
      codexLeaderContextWindowOverrideTokens: undefined,
      codexLeaderRecycleThresholdTokens: undefined,
    });
    const json = await res.json();
    expect(json).toMatchObject({
      serverName: "",
      serverId: "test-server-id",
      serverSlug: "prod",
      pushoverConfigured: true,
      pushoverEnabled: true,
      pushoverEventFilters: {
        needsInput: true,
        review: true,
        notifyMe: true,
        error: true,
        urgent: true,
        overdueTodos: true,
      },
      pushoverDelaySeconds: 60,
      pushoverBaseUrl: "",
      maxKeepAlive: 0,
      heavyRepoModeEnabled: false,
      namerConfig: { backend: "claude" },
      autoNamerEnabled: true,
      transcriptionConfig: {
        apiKey: "",
        baseUrl: "https://api.openai.com/v1",
        enhancementEnabled: true,
        enhancementModel: "gpt-5-mini",
      },
      editorConfig: { editor: "none" },
      sleepInhibitorDurationMinutes: 5,
      questmasterCompactSort: { column: "updated", direction: "desc" },
      codexLeaderContextWindowOverrideTokens: 1_000_000,
      codexLeaderRecycleThresholdTokens: 260_000,
      codexLeaderRecycleThresholdTokensByModel: {},
    });
    expect(json.leaderProfilePools).toEqual({ tako: false, shmi: false, animals: true });
    expect(json.leaderProfileCollapsedPools).toEqual(["tako", "shmi"]);
    expect(json.leaderProfilePoolOptions).toEqual(LEADER_PROFILE_POOLS);
    expect(json.leaderProfilePortraits).toEqual(LEADER_PROFILE_PORTRAITS);
  });

  it("updates pushover event filters", async () => {
    vi.mocked(settingsManager.updateSettings).mockReturnValue({
      serverName: "",
      serverId: "",
      serverSlug: "prod",
      pushoverUserKey: "",
      pushoverApiToken: "",
      pushoverDelaySeconds: 30,
      pushoverEnabled: true,
      pushoverEventFilters: {
        needsInput: true,
        review: false,
        notifyMe: true,
        error: true,
        urgent: true,
        overdueTodos: true,
      },
      pushoverBaseUrl: "",
      maxKeepAlive: 0,
      heavyRepoModeEnabled: false,
      namerConfig: { backend: "claude" },
      autoNamerEnabled: true,
      transcriptionConfig: {
        apiKey: "",
        baseUrl: "https://api.openai.com/v1",
        enhancementEnabled: true,
        enhancementModel: "gpt-5-mini",
      },
      editorConfig: { editor: "none" },
      sleepInhibitorDurationMinutes: 5,
      codexLeaderContextWindowOverrideTokens: 1_000_000,
      codexLeaderRecycleThresholdTokens: 260_000,
      updatedAt: 456,
    });

    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pushoverEventFilters: { review: false } }),
    });

    expect(res.status).toBe(200);
    expect(settingsManager.updateSettings).toHaveBeenCalledWith({
      pushoverUserKey: undefined,
      pushoverApiToken: undefined,
      pushoverDelaySeconds: undefined,
      pushoverEnabled: undefined,
      pushoverEventFilters: {
        needsInput: true,
        review: false,
        notifyMe: true,
        error: true,
        urgent: true,
        overdueTodos: true,
      },
      pushoverBaseUrl: undefined,
      maxKeepAlive: undefined,
      heavyRepoModeEnabled: undefined,
      namerConfig: undefined,
      autoNamerEnabled: undefined,
      transcriptionConfig: undefined,
      editorConfig: undefined,
      sleepInhibitorDurationMinutes: undefined,
      questmasterCompactSort: undefined,
      codexLeaderContextWindowOverrideTokens: undefined,
      codexLeaderRecycleThresholdTokens: undefined,
      herdLeaderFirstEnabled: undefined,
    });
  });

  it("updates leader profile pool settings", async () => {
    vi.mocked(settingsManager.updateSettings).mockReturnValue({
      ...settingsManager.getSettings(),
      leaderProfilePools: { tako: false, shmi: true, animals: false },
      updatedAt: Date.now(),
    });

    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ leaderProfilePools: { tako: false, shmi: true, animals: false } }),
    });

    expect(res.status).toBe(200);
    expect(settingsManager.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        leaderProfilePools: { tako: false, shmi: true, animals: false },
        // A portrait-set choice in Settings also answers the one-time Animals offer.
        leaderProfileAnimalsOfferDone: true,
      }),
    );
    const json = await res.json();
    expect(json.leaderProfilePools).toEqual({ tako: false, shmi: true, animals: false });
  });

  it("saves collapsed portrait picker groups and rejects unknown pools", async () => {
    vi.mocked(settingsManager.updateSettings).mockReturnValue({
      ...settingsManager.getSettings(),
      leaderProfileCollapsedPools: ["shmi"],
      updatedAt: Date.now(),
    });

    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ leaderProfileCollapsedPools: ["shmi"] }),
    });
    expect(res.status).toBe(200);
    expect(settingsManager.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ leaderProfileCollapsedPools: ["shmi"] }),
    );
    expect((await res.json()).leaderProfileCollapsedPools).toEqual(["shmi"]);

    const bad = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ leaderProfileCollapsedPools: ["dogs"] }),
    });
    expect(bad.status).toBe(400);
    expect((await bad.json()).error).toBe("Unknown leader profile pool: dogs");
  });

  it("trims pushover keys", async () => {
    vi.mocked(settingsManager.updateSettings).mockReturnValue({
      serverName: "",
      serverId: "",
      serverSlug: "prod",
      pushoverUserKey: "trimmed",
      pushoverApiToken: "",
      pushoverDelaySeconds: 30,
      pushoverEnabled: true,
      pushoverEventFilters: {
        needsInput: true,
        review: true,
        notifyMe: true,
        error: true,
        urgent: true,
        overdueTodos: true,
      },
      pushoverBaseUrl: "",
      maxKeepAlive: 0,
      heavyRepoModeEnabled: false,
      namerConfig: { backend: "claude" },
      autoNamerEnabled: true,
      transcriptionConfig: {
        apiKey: "",
        baseUrl: "https://api.openai.com/v1",
        enhancementEnabled: true,
        enhancementModel: "gpt-5-mini",
      },
      editorConfig: { editor: "none" },
      sleepInhibitorDurationMinutes: 5,
      codexLeaderContextWindowOverrideTokens: 1_000_000,
      codexLeaderRecycleThresholdTokens: 260_000,
      updatedAt: 789,
    });

    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pushoverUserKey: "  trimmed  " }),
    });

    expect(res.status).toBe(200);
    expect(settingsManager.updateSettings).toHaveBeenCalledWith({
      pushoverUserKey: "trimmed",
      pushoverApiToken: undefined,
      pushoverDelaySeconds: undefined,
      pushoverEnabled: undefined,
      pushoverEventFilters: undefined,
      pushoverBaseUrl: undefined,
      maxKeepAlive: undefined,
      heavyRepoModeEnabled: undefined,
      namerConfig: undefined,
      autoNamerEnabled: undefined,
      transcriptionConfig: undefined,
      editorConfig: undefined,
      sleepInhibitorDurationMinutes: undefined,
      questmasterCompactSort: undefined,
      codexLeaderContextWindowOverrideTokens: undefined,
      codexLeaderRecycleThresholdTokens: undefined,
    });
  });

  it("persists serverName via setServerName when provided", async () => {
    vi.mocked(settingsManager.updateSettings).mockReturnValue({
      serverName: "My Backend",
      serverId: "",
      serverSlug: "prod",
      pushoverUserKey: "",
      pushoverApiToken: "",
      pushoverDelaySeconds: 30,
      pushoverEnabled: true,
      pushoverEventFilters: {
        needsInput: true,
        review: true,
        notifyMe: true,
        error: true,
        urgent: true,
        overdueTodos: true,
      },
      pushoverBaseUrl: "",
      maxKeepAlive: 0,
      heavyRepoModeEnabled: false,
      namerConfig: { backend: "claude" },
      autoNamerEnabled: true,
      transcriptionConfig: {
        apiKey: "",
        baseUrl: "https://api.openai.com/v1",
        enhancementEnabled: true,
        enhancementModel: "gpt-5-mini",
      },
      editorConfig: { editor: "none" },
      sleepInhibitorDurationMinutes: 5,
      codexLeaderContextWindowOverrideTokens: 1_000_000,
      codexLeaderRecycleThresholdTokens: 260_000,
      updatedAt: Date.now(),
    });
    vi.mocked(settingsManager.getServerName).mockReturnValue("My Backend");

    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ serverName: "My Backend" }),
    });

    expect(res.status).toBe(200);
    expect(settingsManager.setServerName).toHaveBeenCalledWith("My Backend");
    const json = await res.json();
    expect(json.serverName).toBe("My Backend");

    vi.mocked(settingsManager.getServerName).mockReturnValue("");
  });

  it("returns 400 for non-string serverName", async () => {
    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ serverName: 123 }),
    });

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json).toEqual({ error: "serverName must be a string" });
  });

  it("persists serverSlug via settings update", async () => {
    vi.mocked(settingsManager.updateSettings).mockReturnValue({
      ...settingsManager.getSettings(),
      serverSlug: "dev",
    });

    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ serverSlug: "Dev" }),
    });

    expect(res.status).toBe(200);
    expect(settingsManager.updateSettings).toHaveBeenCalledWith(expect.objectContaining({ serverSlug: "dev" }));
    const json = await res.json();
    expect(json.serverSlug).toBe("dev");
  });

  it("returns 400 for invalid serverSlug", async () => {
    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ serverSlug: "bad slug" }),
    });

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toContain("serverSlug must use");
  });

  it("saves the server time zone under its canonical IANA name and reports the zone in effect", async () => {
    // The zone applies at the next server start, so the response also carries the zone this process uses now.
    vi.mocked(settingsManager.updateSettings).mockReturnValue({
      ...settingsManager.getSettings(),
      serverTimeZone: "America/Los_Angeles",
    });

    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ serverTimeZone: " america/los_angeles " }),
    });

    expect(res.status).toBe(200);
    expect(settingsManager.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ serverTimeZone: "America/Los_Angeles" }),
    );
    const json = await res.json();
    expect(json.serverTimeZone).toBe("America/Los_Angeles");
    expect(json.serverTimeZoneInEffect).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  });

  it("clears the server time zone with an empty value", async () => {
    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ serverTimeZone: "" }),
    });

    expect(res.status).toBe(200);
    expect(settingsManager.updateSettings).toHaveBeenCalledWith(expect.objectContaining({ serverTimeZone: "" }));
  });

  it("saves whether restarts update the server checkout, and rejects non-booleans", async () => {
    vi.mocked(settingsManager.updateSettings).mockReturnValue({
      ...settingsManager.getSettings(),
      restartUpdatesCheckout: false,
    });

    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ restartUpdatesCheckout: false }),
    });
    expect(res.status).toBe(200);
    expect(settingsManager.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ restartUpdatesCheckout: false }),
    );
    expect((await res.json()).restartUpdatesCheckout).toBe(false);

    vi.mocked(settingsManager.updateSettings).mockClear();
    const invalid = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ restartUpdatesCheckout: "off" }),
    });
    expect(invalid.status).toBe(400);
    expect((await invalid.json()).error).toBe("restartUpdatesCheckout must be a boolean");
    expect(settingsManager.updateSettings).not.toHaveBeenCalled();
  });

  it("saves diagnostics settings, which stay off unless turned on, and rejects non-objects", async () => {
    // Diagnostics are opt-in developer recordings: only an explicit true turns one on.
    vi.mocked(settingsManager.updateSettings).mockReturnValue({
      ...settingsManager.getSettings(),
      diagnostics: { inputTrace: true, uiLog: false },
    });
    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ diagnostics: { inputTrace: true, unknown: true } }),
    });
    expect(res.status).toBe(200);
    expect(settingsManager.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ diagnostics: { inputTrace: true, uiLog: false } }),
    );
    expect((await res.json()).diagnostics).toEqual({ inputTrace: true, uiLog: false });

    vi.mocked(settingsManager.updateSettings).mockClear();
    const invalid = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ diagnostics: true }),
    });
    expect(invalid.status).toBe(400);
    expect((await invalid.json()).error).toBe("diagnostics must be an object");
    expect(settingsManager.updateSettings).not.toHaveBeenCalled();
  });

  it("returns 400 for a server time zone that is not an IANA zone", async () => {
    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ serverTimeZone: "Pacific Standard Time" }),
    });

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toContain('"Pacific Standard Time" is not a time zone');
    expect(settingsManager.updateSettings).not.toHaveBeenCalled();
  });

  it("returns 400 for non-string pushoverUserKey", async () => {
    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pushoverUserKey: 123 }),
    });

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json).toEqual({ error: "pushoverUserKey must be a string" });
  });

  it("returns 400 for invalid pushoverDelaySeconds", async () => {
    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pushoverDelaySeconds: 2 }),
    });

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json).toEqual({ error: "pushoverDelaySeconds must be a number between 5 and 300" });
  });

  it.each(["review", "notifyMe"])("returns 400 for invalid pushoverEventFilters.%s", async (key) => {
    // Invalid values must be rejected rather than silently enabling an event.
    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pushoverEventFilters: { [key]: "nope" } }),
    });

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json).toEqual({ error: `pushoverEventFilters.${key} must be a boolean` });
  });

  it.each([
    { notifyMe: false },
    { notifyMe: true },
    { review: true },
  ])("merges the event filter patch %j without resetting other saved filters", async (patch) => {
    // A partial save of another event must retain an explicit Notify Me opt-out.
    const current = settingsManager.getSettings();
    const filters = {
      needsInput: false,
      review: false,
      notifyMe: false,
      error: true,
      urgent: true,
      overdueTodos: true,
    };
    await vi.mocked(settingsManager.getSettings).withImplementation(
      () => ({ ...current, pushoverEventFilters: filters }),
      async () => {
        const res = await app.request("/api/settings", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ pushoverEventFilters: patch }),
        });
        expect(res.status).toBe(200);
        expect(settingsManager.updateSettings).toHaveBeenCalledWith(
          expect.objectContaining({ pushoverEventFilters: { ...filters, ...patch } }),
        );
      },
    );
  });

  it("returns 400 when no settings fields are provided", async () => {
    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json).toEqual({ error: "At least one settings field is required" });
  });

  it("ignores unknown fields like openrouterApiKey", async () => {
    // OpenRouter fields were removed — they should not cause errors but are ignored
    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ openrouterApiKey: "some-key", pushoverEnabled: false }),
    });

    expect(res.status).toBe(200);
    expect(settingsManager.updateSettings).toHaveBeenCalledWith({
      pushoverUserKey: undefined,
      pushoverApiToken: undefined,
      pushoverDelaySeconds: undefined,
      pushoverEnabled: false,
      pushoverBaseUrl: undefined,
      maxKeepAlive: undefined,
      heavyRepoModeEnabled: undefined,
      namerConfig: undefined,
      autoNamerEnabled: undefined,
      transcriptionConfig: undefined,
      editorConfig: undefined,
      sleepInhibitorDurationMinutes: undefined,
      questmasterCompactSort: undefined,
      codexLeaderContextWindowOverrideTokens: undefined,
      codexLeaderRecycleThresholdTokens: undefined,
    });
  });

  // Claude/Codex binaries are per-machine settings now (PUT /api/hosts/:id/settings);
  // the server settings route no longer accepts them.
  it("rejects the retired claudeBinary setting", async () => {
    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ claudeBinary: "/usr/local/bin/claude" }),
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "At least one settings field is required" });
    expect(settingsManager.updateSettings).not.toHaveBeenCalled();
  });

  it("rejects the retired codexBinary setting", async () => {
    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ codexBinary: "/opt/codex" }),
    });

    expect(res.status).toBe(400);
    expect(settingsManager.updateSettings).not.toHaveBeenCalled();
  });

  it("returns 400 for negative maxKeepAlive", async () => {
    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ maxKeepAlive: -1 }),
    });

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json).toEqual({ error: "maxKeepAlive must be a non-negative integer" });
  });

  it("returns 400 for non-integer maxKeepAlive", async () => {
    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ maxKeepAlive: 3.5 }),
    });

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json).toEqual({ error: "maxKeepAlive must be a non-negative integer" });
  });

  it("returns 400 for non-boolean heavyRepoModeEnabled", async () => {
    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ heavyRepoModeEnabled: "true" }),
    });

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json).toEqual({ error: "heavyRepoModeEnabled must be a boolean" });
  });

  it("updates maxKeepAlive setting", async () => {
    vi.mocked(settingsManager.updateSettings).mockReturnValue({
      serverName: "",
      serverId: "",
      serverSlug: "prod",
      pushoverUserKey: "",
      pushoverApiToken: "",
      pushoverDelaySeconds: 30,
      pushoverEnabled: true,
      pushoverBaseUrl: "",
      maxKeepAlive: 5,
      heavyRepoModeEnabled: false,
      namerConfig: { backend: "claude" },
      autoNamerEnabled: true,
      transcriptionConfig: {
        apiKey: "",
        baseUrl: "https://api.openai.com/v1",
        enhancementEnabled: true,
        enhancementModel: "gpt-5-mini",
      },
      editorConfig: { editor: "none" },
      sleepInhibitorDurationMinutes: 5,
      codexLeaderContextWindowOverrideTokens: 1_000_000,
      codexLeaderRecycleThresholdTokens: 260_000,
      updatedAt: Date.now(),
    });

    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ maxKeepAlive: 5 }),
    });

    expect(res.status).toBe(200);
    expect(settingsManager.updateSettings).toHaveBeenCalledWith(expect.objectContaining({ maxKeepAlive: 5 }));
    const json = await res.json();
    expect(json.maxKeepAlive).toBe(5);
  });

  it("updates heavyRepoModeEnabled setting", async () => {
    vi.mocked(settingsManager.updateSettings).mockReturnValue({
      serverName: "",
      serverId: "",
      serverSlug: "prod",
      pushoverUserKey: "",
      pushoverApiToken: "",
      pushoverDelaySeconds: 30,
      pushoverEnabled: true,
      pushoverBaseUrl: "",
      maxKeepAlive: 0,
      heavyRepoModeEnabled: true,
      namerConfig: { backend: "claude" },
      autoNamerEnabled: true,
      transcriptionConfig: {
        apiKey: "",
        baseUrl: "https://api.openai.com/v1",
        enhancementEnabled: true,
        enhancementModel: "gpt-5-mini",
      },
      editorConfig: { editor: "none" },
      sleepInhibitorDurationMinutes: 5,
      codexLeaderContextWindowOverrideTokens: 1_000_000,
      codexLeaderRecycleThresholdTokens: 260_000,
      updatedAt: Date.now(),
    });

    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ heavyRepoModeEnabled: true }),
    });

    expect(res.status).toBe(200);
    expect(settingsManager.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ heavyRepoModeEnabled: true }),
    );
    const json = await res.json();
    expect(json.heavyRepoModeEnabled).toBe(true);
  });

  it("updates chat message line-height setting", async () => {
    vi.mocked(settingsManager.updateSettings).mockReturnValue({
      ...settingsManager.getSettings(),
      chatMessageLineHeight: 1.36,
      updatedAt: Date.now(),
    });

    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chatMessageLineHeight: 1.36 }),
    });

    expect(res.status).toBe(200);
    expect(settingsManager.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ chatMessageLineHeight: 1.36 }),
    );
    const json = await res.json();
    expect(json.chatMessageLineHeight).toBe(1.36);
  });

  it("returns 400 for invalid chat message line-height setting", async () => {
    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chatMessageLineHeight: 2 }),
    });

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json).toEqual({ error: "chatMessageLineHeight must be a number between 1.3 and 1.7" });
  });

  it("saves the scenic background and returns it", async () => {
    // The Settings picker saves the style through the normal settings route, and the response
    // carries the saved value so every browser reads the same background.
    vi.mocked(settingsManager.updateSettings).mockReturnValue({
      ...settingsManager.getSettings(),
      scenicBackground: "ink",
      updatedAt: Date.now(),
    });

    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scenicBackground: "ink" }),
    });

    expect(res.status).toBe(200);
    expect(settingsManager.updateSettings).toHaveBeenCalledWith(expect.objectContaining({ scenicBackground: "ink" }));
    const json = await res.json();
    expect(json.scenicBackground).toBe("ink");
  });

  it("saves the typing effect, and refuses an unknown one", async () => {
    // The Settings row saves through the normal settings route; a value no build knows is refused
    // rather than stored.
    vi.mocked(settingsManager.updateSettings).mockReturnValue({
      ...settingsManager.getSettings(),
      typingEffect: "always",
      updatedAt: Date.now(),
    });
    const put = (typingEffect: unknown) =>
      app.request("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ typingEffect }),
      });

    const res = await put("always");
    expect(res.status).toBe(200);
    expect(settingsManager.updateSettings).toHaveBeenCalledWith(expect.objectContaining({ typingEffect: "always" }));
    expect((await res.json()).typingEffect).toBe("always");

    const bad = await put("sometimes");
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: 'typingEffect must be "off", "scenic" or "always"' });
  });

  it("saves the throw for each theme, and refuses an unknown one", async () => {
    vi.mocked(settingsManager.updateSettings).mockReturnValue({
      ...settingsManager.getSettings(),
      typingThrows: { light: "leaf", dark: "glints" },
      updatedAt: Date.now(),
    });
    const put = (typingThrows: unknown) =>
      app.request("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ typingThrows }),
      });

    const res = await put({ light: "leaf", dark: "glints" });
    expect(res.status).toBe(200);
    expect(settingsManager.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ typingThrows: { light: "leaf", dark: "glints" } }),
    );
    expect((await res.json()).typingThrows).toEqual({ light: "leaf", dark: "glints" });

    const bad = await put({ light: "petals", dark: "sparks" });
    expect(bad.status).toBe(400);
  });

  it("returns 400 for an unknown scenic background", async () => {
    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scenicBackground: "sakura" }),
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'scenicBackground must be "off", "meadow", "seaside" or "ink"' });
  });

  it("updates Questmaster compact sort setting", async () => {
    vi.mocked(settingsManager.updateSettings).mockReturnValue({
      ...settingsManager.getSettings(),
      questmasterCompactSort: { column: "feedback", direction: "desc" },
      updatedAt: Date.now(),
    });

    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ questmasterCompactSort: { column: "feedback", direction: "desc" } }),
    });

    expect(res.status).toBe(200);
    expect(settingsManager.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ questmasterCompactSort: { column: "feedback", direction: "desc" } }),
    );
    const json = await res.json();
    expect(json.questmasterCompactSort).toEqual({ column: "feedback", direction: "desc" });
  });

  it("returns 400 for invalid Questmaster compact sort", async () => {
    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ questmasterCompactSort: { column: "bogus", direction: "desc" } }),
    });

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json).toEqual({ error: "questmasterCompactSort.column is invalid" });
  });

  it("preserves custom transcription vocabulary when saving settings", async () => {
    vi.mocked(settingsManager.getSettings).mockReturnValue({
      serverName: "",
      serverId: "",
      serverSlug: "prod",
      pushoverUserKey: "",
      pushoverApiToken: "",
      pushoverDelaySeconds: 30,
      pushoverEnabled: true,
      pushoverBaseUrl: "",
      maxKeepAlive: 0,
      heavyRepoModeEnabled: false,
      namerConfig: { backend: "claude" },
      autoNamerEnabled: true,
      transcriptionConfig: {
        apiKey: "persisted-transcription-secret",
        baseUrl: "https://api.openai.com/v1",
        enhancementEnabled: true,
        enhancementModel: "gpt-5-mini",
        customVocabulary: "Takode, WsBridge",
      },
      editorConfig: { editor: "none" },
      sleepInhibitorDurationMinutes: 5,
      codexLeaderContextWindowOverrideTokens: 1_000_000,
      codexLeaderRecycleThresholdTokens: 260_000,
      updatedAt: 123,
    });
    vi.mocked(settingsManager.updateSettings).mockReturnValue({
      serverName: "",
      serverId: "",
      serverSlug: "prod",
      pushoverUserKey: "",
      pushoverApiToken: "",
      pushoverDelaySeconds: 30,
      pushoverEnabled: true,
      pushoverBaseUrl: "",
      maxKeepAlive: 0,
      heavyRepoModeEnabled: false,
      namerConfig: { backend: "claude" },
      autoNamerEnabled: true,
      transcriptionConfig: {
        apiKey: "persisted-transcription-secret",
        baseUrl: "https://api.openai.com/v1",
        enhancementEnabled: false,
        enhancementModel: "gpt-4.1-mini",
        customVocabulary: "Takode, WsBridge, Questmaster",
      },
      editorConfig: { editor: "none" },
      sleepInhibitorDurationMinutes: 5,
      codexLeaderContextWindowOverrideTokens: 1_000_000,
      codexLeaderRecycleThresholdTokens: 260_000,
      updatedAt: 456,
    });

    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        transcriptionConfig: {
          apiKey: "***",
          baseUrl: "https://api.openai.com/v1",
          enhancementEnabled: false,
          enhancementModel: "gpt-4.1-mini",
          customVocabulary: "Takode, WsBridge, Questmaster",
          enhancementInstructions: "  Always translate into English.\n",
        },
      }),
    });

    expect(res.status).toBe(200);
    expect(settingsManager.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        transcriptionConfig: expect.objectContaining({
          apiKey: "persisted-transcription-secret",
          baseUrl: "https://api.openai.com/v1",
          enhancementEnabled: false,
          enhancementModel: "gpt-4.1-mini",
          customVocabulary: "Takode, WsBridge, Questmaster",
          enhancementInstructions: "Always translate into English.",
          sttLanguageHints: [],
        }),
      }),
    );

    const json = await res.json();
    expect(json.transcriptionConfig).toEqual({
      apiKey: "***",
      baseUrl: "https://api.openai.com/v1",
      enhancementEnabled: false,
      enhancementModel: "gpt-4.1-mini",
      customVocabulary: "Takode, WsBridge, Questmaster",
    });
    expect(JSON.stringify(json)).not.toContain("persisted-transcription-secret");
  });

  it("updates per-model Codex leader recycle thresholds", async () => {
    vi.mocked(settingsManager.updateSettings).mockReturnValue({
      serverName: "",
      serverId: "",
      serverSlug: "prod",
      pushoverUserKey: "",
      pushoverApiToken: "",
      pushoverDelaySeconds: 30,
      pushoverEnabled: true,
      pushoverBaseUrl: "",
      maxKeepAlive: 0,
      heavyRepoModeEnabled: false,
      namerConfig: { backend: "claude" },
      autoNamerEnabled: true,
      transcriptionConfig: {
        apiKey: "",
        baseUrl: "https://api.openai.com/v1",
        enhancementEnabled: true,
        enhancementModel: "gpt-5-mini",
      },
      editorConfig: { editor: "none" },
      sleepInhibitorDurationMinutes: 5,
      codexLeaderContextWindowOverrideTokens: 1_000_000,
      codexLeaderRecycleThresholdTokens: 260_000,
      codexLeaderRecycleThresholdTokensByModel: {
        "gpt-5.4": 430_000,
        "gpt-5.5": 320_000,
      },
      updatedAt: 456,
    });

    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        codexLeaderRecycleThresholdTokens: 260_000,
        codexLeaderRecycleThresholdTokensByModel: {
          " gpt-5.4 ": 430_000,
          "gpt-5.5": 320_000,
        },
      }),
    });

    expect(res.status).toBe(200);
    expect(settingsManager.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        codexLeaderRecycleThresholdTokens: 260_000,
        codexLeaderRecycleThresholdTokensByModel: {
          "gpt-5.4": 430_000,
          "gpt-5.5": 320_000,
        },
      }),
    );

    const json = await res.json();
    expect(json.codexLeaderRecycleThresholdTokensByModel).toEqual({
      "gpt-5.4": 430_000,
      "gpt-5.5": 320_000,
    });
  });

  it("updates Codex leader compaction mode", async () => {
    vi.mocked(settingsManager.updateSettings).mockReturnValue({
      ...settingsManager.getSettings(),
      codexLeaderCompactionMode: "compact",
    });

    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ codexLeaderCompactionMode: "compact" }),
    });

    expect(res.status).toBe(200);
    expect(settingsManager.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ codexLeaderCompactionMode: "compact" }),
    );
    expect(await res.json()).toEqual(expect.objectContaining({ codexLeaderCompactionMode: "compact" }));
  });

  it("rejects invalid Codex leader compaction mode", async () => {
    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ codexLeaderCompactionMode: "provider" }),
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'codexLeaderCompactionMode must be "recycle" or "compact"' });
  });

  it("updates the non-leader Codex auto-compact threshold percent", async () => {
    vi.mocked(settingsManager.updateSettings).mockReturnValue({
      serverName: "",
      serverId: "",
      serverSlug: "prod",
      pushoverUserKey: "",
      pushoverApiToken: "",
      pushoverDelaySeconds: 30,
      pushoverEnabled: true,
      pushoverBaseUrl: "",
      maxKeepAlive: 0,
      heavyRepoModeEnabled: false,
      namerConfig: { backend: "claude" },
      autoNamerEnabled: true,
      transcriptionConfig: {
        apiKey: "",
        baseUrl: "https://api.openai.com/v1",
        enhancementEnabled: true,
        enhancementModel: "gpt-5-mini",
      },
      editorConfig: { editor: "none" },
      sleepInhibitorDurationMinutes: 5,
      codexLeaderContextWindowOverrideTokens: 1_000_000,
      codexNonLeaderAutoCompactThresholdPercent: 88,
      codexLeaderRecycleThresholdTokens: 260_000,
      updatedAt: 456,
    });

    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        codexNonLeaderAutoCompactThresholdPercent: 88,
      }),
    });

    expect(res.status).toBe(200);
    expect(settingsManager.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        codexNonLeaderAutoCompactThresholdPercent: 88,
      }),
    );

    const json = await res.json();
    expect(json.codexNonLeaderAutoCompactThresholdPercent).toBe(88);
  });

  it("rejects invalid per-model Codex leader recycle thresholds", async () => {
    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        codexLeaderRecycleThresholdTokensByModel: {
          "gpt-5.4": "430000",
        },
      }),
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "codexLeaderRecycleThresholdTokensByModel.gpt-5.4 must be a positive integer",
    });
  });

  it("changes one backend's worker-slot limit and keeps the other's saved value", async () => {
    // The mocked saved settings carry no limits, so Claude keeps its default of 8.
    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workerSlotLimits: { codex: 6 } }),
    });

    expect(res.status).toBe(200);
    expect(settingsManager.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        workerSlotLimits: { claude: 8, codex: 6, antigravity: 8 },
      }),
    );
  });

  it("accepts a worker-slot limit for Antigravity leaders", async () => {
    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workerSlotLimits: { antigravity: 3 } }),
    });

    expect(res.status).toBe(200);
    expect(settingsManager.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        workerSlotLimits: { claude: 8, codex: 5, antigravity: 3 },
      }),
    );
  });

  it("rejects worker-slot limits that are not whole numbers in range or name an unknown backend", async () => {
    for (const workerSlotLimits of [{ claude: 0 }, { codex: 2.5 }, { claude: 51 }, { gemini: 4 }, 7]) {
      const res = await app.request("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workerSlotLimits }),
      });
      expect(res.status).toBe(400);
    }
    expect(settingsManager.updateSettings).not.toHaveBeenCalled();
  });

  it("saves which backend Scribes run on and rejects unknown ones", async () => {
    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scribeBackend: "codex" }),
    });
    expect(res.status).toBe(200);
    expect(settingsManager.updateSettings).toHaveBeenCalledWith(expect.objectContaining({ scribeBackend: "codex" }));
    const bad = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scribeBackend: "gemini" }),
    });
    expect(bad.status).toBe(400);
  });

  it("saves the Scribe context limit, restarts running Scribes when it changes, and rejects one out of range", async () => {
    // Scribes keep running instead of being replaced; this limit is what bounds their cost. Backends
    // read it only at start, so a change restarts the running Scribes; the same value does not.
    const restartScribes = vi.fn(async () => {});
    setTopicService({ restartScribes } as unknown as TopicService);
    const update = vi.mocked(settingsManager.updateSettings);
    const saved = update.getMockImplementation()!;
    update.mockImplementationOnce((patch) => ({
      ...saved(patch),
      scribeContextLimitTokens: patch.scribeContextLimitTokens,
    }));
    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scribeContextLimitTokens: 128_000 }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ scribeContextLimitTokens: 128_000 });
    expect(restartScribes).toHaveBeenCalledTimes(1);

    // The mocked saved settings hold the default, so saving the default again changes nothing.
    update.mockImplementationOnce((patch) => ({ ...saved(patch), scribeContextLimitTokens: 256_000 }));
    const same = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scribeContextLimitTokens: 256_000 }),
    });
    expect(same.status).toBe(200);
    expect(restartScribes).toHaveBeenCalledTimes(1);
    setTopicService(null);

    for (const scribeContextLimitTokens of [50_000, 2_000_000, 256_000.5, "256K"]) {
      const bad = await app.request("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scribeContextLimitTokens }),
      });
      expect(bad.status).toBe(400);
    }
  });

  it("changes one follow-up reminder setting and keeps the others", async () => {
    // The mocked saved settings have no reminder settings, so the rest stay at their defaults.
    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ needsInputReminders: { quietStartHour: 22 } }),
    });

    expect(res.status).toBe(200);
    expect(settingsManager.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        needsInputReminders: {
          enabled: true,
          inactivityMinutes: 120,
          quietStartHour: 22,
          quietEndHour: 9,
          dailyMax: 3,
        },
      }),
    );
  });

  it("rejects follow-up reminder settings outside their limits", async () => {
    for (const needsInputReminders of [
      { enabled: "yes" },
      { inactivityMinutes: 10 },
      { quietEndHour: 24 },
      { dailyMax: 1.5 },
      [],
    ]) {
      const res = await app.request("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ needsInputReminders }),
      });
      expect(res.status).toBe(400);
    }
    expect(settingsManager.updateSettings).not.toHaveBeenCalled();
  });

  it("rejects invalid non-leader Codex auto-compact threshold percent", async () => {
    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        codexNonLeaderAutoCompactThresholdPercent: 101,
      }),
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "codexNonLeaderAutoCompactThresholdPercent must be an integer between 1 and 100",
    });
  });

  it("updates editorConfig setting", async () => {
    vi.mocked(settingsManager.updateSettings).mockReturnValue({
      serverName: "",
      serverId: "",
      serverSlug: "prod",
      pushoverUserKey: "",
      pushoverApiToken: "",
      pushoverDelaySeconds: 30,
      pushoverEnabled: true,
      pushoverBaseUrl: "",
      maxKeepAlive: 0,
      heavyRepoModeEnabled: false,
      namerConfig: { backend: "claude" },
      autoNamerEnabled: true,
      transcriptionConfig: {
        apiKey: "",
        baseUrl: "https://api.openai.com/v1",
        enhancementEnabled: true,
        enhancementModel: "gpt-5-mini",
      },
      editorConfig: { editor: "cursor" },
      sleepInhibitorDurationMinutes: 5,
      codexLeaderContextWindowOverrideTokens: 1_000_000,
      codexLeaderRecycleThresholdTokens: 260_000,
      updatedAt: Date.now(),
    });

    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ editorConfig: { editor: "cursor" } }),
    });

    expect(res.status).toBe(200);
    expect(settingsManager.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ editorConfig: { editor: "cursor" } }),
    );
    const json = await res.json();
    expect(json.editorConfig).toEqual({ editor: "cursor" });
  });

  it("preserves stored masked API keys without returning plaintext", async () => {
    vi.mocked(settingsManager.getSettings).mockReturnValue({
      serverName: "",
      serverId: "",
      serverSlug: "prod",
      pushoverUserKey: "",
      pushoverApiToken: "",
      pushoverDelaySeconds: 30,
      pushoverEnabled: true,
      pushoverBaseUrl: "",
      maxKeepAlive: 0,
      heavyRepoModeEnabled: false,
      namerConfig: {
        backend: "openai",
        apiKey: "persisted-namer-secret",
        baseUrl: "https://api.openai.com/v1",
        model: "gpt-4o-mini",
      },
      autoNamerEnabled: true,
      transcriptionConfig: {
        apiKey: "persisted-transcription-secret",
        baseUrl: "https://api.openai.com/v1",
        enhancementEnabled: false,
        enhancementModel: "gpt-4.1-mini",
      },
      editorConfig: { editor: "none" },
      sleepInhibitorDurationMinutes: 5,
      codexLeaderContextWindowOverrideTokens: 1_000_000,
      codexLeaderRecycleThresholdTokens: 260_000,
      updatedAt: 123,
    });
    vi.mocked(settingsManager.updateSettings).mockReturnValue({
      serverName: "",
      serverId: "",
      serverSlug: "prod",
      pushoverUserKey: "",
      pushoverApiToken: "",
      pushoverDelaySeconds: 30,
      pushoverEnabled: true,
      pushoverBaseUrl: "",
      maxKeepAlive: 0,
      heavyRepoModeEnabled: false,
      namerConfig: {
        backend: "openai",
        apiKey: "persisted-namer-secret",
        baseUrl: "https://api.openai.com/v1",
        model: "gpt-4o-mini",
      },
      autoNamerEnabled: true,
      transcriptionConfig: {
        apiKey: "persisted-transcription-secret",
        baseUrl: "https://api.openai.com/v1",
        enhancementEnabled: false,
        enhancementModel: "gpt-4.1-mini",
      },
      editorConfig: { editor: "none" },
      sleepInhibitorDurationMinutes: 5,
      codexLeaderContextWindowOverrideTokens: 1_000_000,
      codexLeaderRecycleThresholdTokens: 260_000,
      updatedAt: 456,
    });

    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        namerConfig: {
          backend: "openai",
          apiKey: "***",
          baseUrl: "https://api.openai.com/v1",
          model: "gpt-4o-mini",
        },
        transcriptionConfig: {
          apiKey: "***",
          baseUrl: "https://api.openai.com/v1",
          enhancementEnabled: false,
          enhancementModel: "gpt-4.1-mini",
        },
      }),
    });

    expect(res.status).toBe(200);
    expect(settingsManager.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        namerConfig: {
          backend: "openai",
          apiKey: "persisted-namer-secret",
          baseUrl: "https://api.openai.com/v1",
          model: "gpt-4o-mini",
        },
        transcriptionConfig: expect.objectContaining({
          apiKey: "persisted-transcription-secret",
          baseUrl: "https://api.openai.com/v1",
          enhancementEnabled: false,
          enhancementModel: "gpt-4.1-mini",
          customVocabulary: "",
          sttLanguageHints: [],
        }),
      }),
    );

    const json = await res.json();
    expect(json.namerConfig.apiKey).toBe("***");
    expect(json.transcriptionConfig.apiKey).toBe("***");
    expect(JSON.stringify(json)).not.toContain("persisted-namer-secret");
    expect(JSON.stringify(json)).not.toContain("persisted-transcription-secret");
  });

  it("returns 400 for invalid editorConfig.editor", async () => {
    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ editorConfig: { editor: "vim" } }),
    });

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json).toEqual({ error: 'editorConfig.editor must be "vscode-local", "vscode-remote", "cursor", or "none"' });
  });
});
