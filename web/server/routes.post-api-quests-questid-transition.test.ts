import { vi, describe, it, expect, beforeEach } from "vitest";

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
  const execFileMock = vi.fn((...args: any[]) => {
    const callback = typeof args[args.length - 1] === "function" ? args[args.length - 1] : undefined;
    if (callback) callback(null, { stdout: "", stderr: "" });
  });
  return { execSync: execSyncMock, exec: execMock, execFile: execFileMock };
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
  getSettings: vi.fn(() => ({
    serverName: "",
    serverId: "",
    pushoverUserKey: "",
    pushoverApiToken: "",
    pushoverDelaySeconds: 30,
    pushoverEnabled: true,
    pushoverEventFilters: { needsInput: true, review: true, error: true },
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
    updatedAt: 0,
  })),
  updateSettings: vi.fn((patch) => ({
    serverName: "",
    serverId: "",
    pushoverUserKey: patch.pushoverUserKey ?? "",
    pushoverApiToken: patch.pushoverApiToken ?? "",
    pushoverDelaySeconds: patch.pushoverDelaySeconds ?? 30,
    pushoverEnabled: patch.pushoverEnabled ?? true,
    pushoverEventFilters: patch.pushoverEventFilters ?? { needsInput: true, review: true, error: true },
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
import { trafficStats } from "./traffic-stats.js";
import { _resetServerLoggerForTest, createLogger, initServerLogger } from "./server-logger.js";
import * as serverLoggerModule from "./server-logger.js";
import * as envManager from "./env-manager.js";
import * as gitUtils from "./git-utils.js";
import * as questStore from "./quest-store.js";
import { configureMachines } from "./remote-host/machines.js";
import { QUEST_LEADER_RECOVERY_WARNING_HEADER } from "./quest-recovery.js";
import { QUEST_TLDR_WARNING_HEADER } from "./quest-tldr.js";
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
    completeDoneBoardRowsForQuest: vi.fn(),
    completeQueuedBoardRowsForQuest: vi.fn(),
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

describe("POST /api/quests/:questId/transition", () => {
  it("clears claimed quest from the pre-transition active owner when moved to done", async () => {
    ensureBridgeSession(bridge, "session-1", {
      state: { claimedQuestId: "q-1", claimedQuestTitle: "Quest", claimedQuestStatus: "done" },
    });
    vi.spyOn(questStore, "getQuest").mockResolvedValueOnce({
      id: "q-1-v2",
      questId: "q-1",
      title: "Quest",
      status: "done",
      sessionId: "session-1",
      createdAt: Date.now(),
      claimedAt: Date.now(),
      description: "Ready",
      verificationItems: [{ text: "verify", checked: false }],
    } as any);
    vi.spyOn(questStore, "transitionQuest").mockResolvedValueOnce({
      id: "q-1-v3",
      questId: "q-1",
      title: "Quest",
      status: "done",
      createdAt: Date.now(),
      description: "Ready",
      verificationItems: [{ text: "verify", checked: true }],
      completedAt: Date.now(),
      previousOwnerSessionIds: ["session-1"],
    } as any);

    const res = await app.request("/api/quests/q-1/transition", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "done", debrief: "Final outcome.", debriefTldr: "Final TLDR." }),
    });

    expect(res.status).toBe(200);
    expect(questStore.transitionQuest).toHaveBeenCalledWith(
      "q-1",
      expect.objectContaining({ status: "done", debrief: "Final outcome.", debriefTldr: "Final TLDR." }),
    );
    expect(bridge._sessions["session-1"].state).toMatchObject({
      claimedQuestId: undefined,
      claimedQuestTitle: undefined,
      claimedQuestStatus: undefined,
    });
    expect(bridge.completeDoneBoardRowsForQuest).toHaveBeenCalledWith("q-1", { cancelled: false });
  });

  // A debrief is stamped with the machine of the session that wrote it; a
  // machine in the request body is ignored, and a browser write gets none.
  it("stamps a session-written debrief with the caller's machine", async () => {
    configureMachines({
      local: () => ({ name: "laptop", platform: "darwin", user: null, home: null }),
      hostName: () => null,
      hostDetails: () => null,
      sessionHostId: (sessionId) => (sessionId === "worker-1" ? null : undefined),
    });
    try {
      launcher.getSession.mockImplementation((sessionId: string) => ({ sessionId, isOrchestrator: false }));
      const current = {
        id: "q-1-v2",
        questId: "q-1",
        title: "Quest",
        status: "in_progress",
        createdAt: Date.now(),
        claimedAt: Date.now(),
        description: "Ready",
        sessionId: "worker-1",
      } as any;
      vi.spyOn(questStore, "getQuest").mockResolvedValue(current);
      const transitionSpy = vi
        .spyOn(questStore, "transitionQuest")
        .mockResolvedValue({ ...current, status: "done", verificationItems: [], completedAt: Date.now() });
      const body = JSON.stringify({ status: "done", debrief: "Final.", debriefTldr: "TLDR.", debriefMachine: "fake" });

      const res = await app.request("/api/quests/q-1/transition", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-companion-session-id": "worker-1",
          "x-companion-auth-token": "tok",
        },
        body,
      });
      expect(res.status).toBe(200);
      expect(transitionSpy.mock.calls[0][1]).toMatchObject({ debrief: "Final.", debriefMachine: "laptop" });

      await app.request("/api/quests/q-1/transition", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
      });
      expect(transitionSpy.mock.calls[1][1]).not.toHaveProperty("debriefMachine");
    } finally {
      configureMachines(null);
      vi.mocked(questStore.getQuest).mockReset();
    }
  });

  it("broadcasts claimed quest to the target active session for in_progress transitions", async () => {
    ensureBridgeSession(bridge, "session-2");
    vi.spyOn(questStore, "getQuest").mockResolvedValueOnce({
      id: "q-1-v1",
      questId: "q-1",
      title: "Quest",
      status: "refined",
      createdAt: Date.now(),
      description: "Ready",
    } as any);
    vi.spyOn(questStore, "transitionQuest").mockResolvedValueOnce({
      id: "q-1-v2",
      questId: "q-1",
      title: "Quest",
      status: "in_progress",
      createdAt: Date.now(),
      claimedAt: Date.now(),
      description: "Ready",
      sessionId: "session-2",
    } as any);

    const res = await app.request("/api/quests/q-1/transition", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "in_progress", sessionId: "session-2", description: "Ready" }),
    });

    expect(res.status).toBe(200);
    expect(bridge._sessions["session-2"].state).toMatchObject({
      claimedQuestId: "q-1",
      claimedQuestTitle: "Quest",
      claimedQuestStatus: "in_progress",
    });
  });

  it("rejects authenticated status changes from sessions that are neither leader nor owner", async () => {
    launcher.getSession.mockImplementation((sessionId: string) => ({
      sessionId,
      isOrchestrator: false,
    }));
    vi.spyOn(questStore, "getQuest").mockResolvedValueOnce({
      id: "q-1-v2",
      questId: "q-1",
      title: "Quest",
      status: "in_progress",
      createdAt: Date.now(),
      claimedAt: Date.now(),
      description: "Ready",
      sessionId: "worker-1",
      leaderSessionId: "leader-1",
    } as any);
    const transitionSpy = vi.spyOn(questStore, "transitionQuest");

    const res = await app.request("/api/quests/q-1/transition", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-companion-session-id": "worker-2",
        "x-companion-auth-token": "tok",
      },
      body: JSON.stringify({ status: "done", debrief: "Final outcome.", debriefTldr: "Final TLDR." }),
    });

    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({
      error: expect.stringContaining("neither the quest leader nor the current worker/owner"),
    });
    expect(transitionSpy).not.toHaveBeenCalled();
  });

  it("allows forced status changes with an explicit reason", async () => {
    launcher.getSession.mockImplementation((sessionId: string) => ({
      sessionId,
      isOrchestrator: false,
    }));
    vi.spyOn(questStore, "getQuest").mockResolvedValueOnce({
      id: "q-1-v2",
      questId: "q-1",
      title: "Quest",
      status: "in_progress",
      createdAt: Date.now(),
      claimedAt: Date.now(),
      description: "Ready",
      sessionId: "worker-2",
      leaderSessionId: "leader-1",
      previousOwnerSessionIds: ["worker-1"],
    } as any);
    vi.spyOn(questStore, "transitionQuest").mockResolvedValueOnce({
      id: "q-1-v3",
      questId: "q-1",
      title: "Quest",
      status: "done",
      createdAt: Date.now(),
      description: "Ready",
      verificationItems: [],
      completedAt: Date.now(),
      previousOwnerSessionIds: ["worker-1"],
    } as any);

    const res = await app.request("/api/quests/q-1/transition", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-companion-session-id": "worker-1",
        "x-companion-auth-token": "tok",
      },
      body: JSON.stringify({
        status: "done",
        debrief: "Final outcome.",
        debriefTldr: "Final TLDR.",
        force: true,
        reason: "leader approved recovery",
      }),
    });

    expect(res.status).toBe(200);
    expect(questStore.transitionQuest).toHaveBeenCalledWith(
      "q-1",
      expect.objectContaining({ status: "done", debrief: "Final outcome.", debriefTldr: "Final TLDR." }),
    );
  });

  it.each([
    { label: "missing", workerSession: undefined, expectedWorkerState: { known: false } },
    {
      label: "archived",
      workerSession: { sessionId: "worker-1", archived: true },
      expectedWorkerState: { known: true, archived: true },
    },
  ])("allows owning-leader forced completion recovery for $label workers", async ({
    workerSession,
    expectedWorkerState,
  }) => {
    launcher.listSessions.mockReturnValue([{ sessionId: "leader-1", isOrchestrator: true }]);
    launcher.getSession.mockImplementation((sessionId: string) => {
      if (sessionId === "leader-1") return { sessionId, isOrchestrator: true };
      if (sessionId === "worker-1") return workerSession;
      return undefined;
    });
    bridge._sessions["leader-1"] = {
      id: "leader-1",
      board: new Map([
        [
          "q-1",
          {
            questId: "q-1",
            title: "Quest",
            worker: "worker-1",
            status: "MEMORY",
            journey: { phaseIds: ["alignment", "work", "memory"], activePhaseIndex: 2 },
            createdAt: Date.now(),
            updatedAt: Date.now(),
          },
        ],
      ]),
    };
    vi.spyOn(questStore, "getQuest").mockResolvedValueOnce({
      id: "q-1-v2",
      questId: "q-1",
      title: "Quest",
      status: "in_progress",
      createdAt: Date.now(),
      claimedAt: Date.now(),
      description: "Ready",
      sessionId: "worker-1",
      leaderSessionId: "leader-1",
    } as any);
    vi.spyOn(questStore, "completeQuest").mockResolvedValueOnce({
      id: "q-1-v3",
      questId: "q-1",
      title: "Quest",
      status: "done",
      createdAt: Date.now(),
      description: "Ready",
      verificationItems: [],
      completedAt: Date.now(),
      previousOwnerSessionIds: ["worker-1"],
      leaderSessionId: "leader-1",
    } as any);

    const res = await app.request("/api/quests/q-1/complete", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-companion-session-id": "leader-1",
        "x-companion-auth-token": "tok",
      },
      body: JSON.stringify({
        verificationItems: [],
        force: true,
        reason: "worker unavailable after accepted Memory",
        debrief: "Final outcome.",
        debriefTldr: "Final TLDR.",
        commitShas: ["abc1234"],
      }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get(QUEST_LEADER_RECOVERY_WARNING_HEADER)).toContain("Leader recovery used by leader-1");
    expect(questStore.completeQuest).toHaveBeenCalledWith(
      "q-1",
      [],
      expect.objectContaining({
        commitShas: ["abc1234"],
        debrief: "Final outcome.",
        debriefTldr: "Final TLDR.",
        recoveryEvent: expect.objectContaining({
          operation: "leader_complete",
          actorSessionId: "leader-1",
          reason: "worker unavailable after accepted Memory",
          previousOwnerSessionId: "worker-1",
          previousLeaderSessionId: "leader-1",
          workerState: expect.objectContaining(expectedWorkerState),
          boardRows: [expect.objectContaining({ leaderSessionId: "leader-1", status: "MEMORY" })],
          bypassedChecks: expect.arrayContaining([
            "v2 Memory completion guard and worker git/worktree checks were bypassed by owning-leader force",
          ]),
        }),
      }),
    );
    expect(bridge.completeDoneBoardRowsForQuest).toHaveBeenCalledWith("q-1", { cancelled: false });
  });

  // Forcing completion skips the Memory guards, but not the user's open question: work that went ahead
  // of an unanswered question never completes before the answer.
  it("refuses owning-leader forced completion while work went ahead of an open question", async () => {
    launcher.listSessions.mockReturnValue([{ sessionId: "leader-1", isOrchestrator: true }]);
    launcher.getSession.mockImplementation((sessionId: string) =>
      sessionId === "leader-1" ? { sessionId, isOrchestrator: true } : undefined,
    );
    bridge._sessions["leader-1"] = {
      id: "leader-1",
      board: new Map([
        [
          "q-1",
          {
            questId: "q-1",
            worker: "worker-1",
            status: "MEMORY",
            journey: { phaseIds: ["work", "memory"], activePhaseIndex: 1 },
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      ]),
      notifications: [
        {
          id: "n-3",
          category: "needs-input",
          summary: "Layout A or B?",
          questId: "q-1",
          timestamp: 1,
          messageId: null,
          done: false,
          proceedAt: 2,
          proceededAt: 3,
        },
      ],
    };
    vi.spyOn(questStore, "getQuest").mockResolvedValueOnce({
      id: "q-1-v2",
      questId: "q-1",
      title: "Quest",
      status: "in_progress",
      createdAt: Date.now(),
      claimedAt: Date.now(),
      description: "Ready",
      sessionId: "worker-1",
      leaderSessionId: "leader-1",
    } as any);
    const completeSpy = vi.spyOn(questStore, "completeQuest");

    const res = await app.request("/api/quests/q-1/complete", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-companion-session-id": "leader-1",
        "x-companion-auth-token": "tok",
      },
      body: JSON.stringify({
        verificationItems: [],
        force: true,
        reason: "worker unavailable",
        debrief: "Final outcome.",
        debriefTldr: "Final TLDR.",
      }),
    });

    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain("Layout A or B?");
    expect(completeSpy).not.toHaveBeenCalled();
  });

  it("rejects non-leader forced completion recovery before mutation", async () => {
    launcher.getSession.mockImplementation((sessionId: string) => ({
      sessionId,
      isOrchestrator: false,
    }));
    vi.spyOn(questStore, "getQuest").mockResolvedValueOnce({
      id: "q-1-v2",
      questId: "q-1",
      title: "Quest",
      status: "in_progress",
      createdAt: Date.now(),
      claimedAt: Date.now(),
      description: "Ready",
      sessionId: "worker-1",
      leaderSessionId: "leader-1",
    } as any);
    const completeSpy = vi.spyOn(questStore, "completeQuest");

    const res = await app.request("/api/quests/q-1/complete", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-companion-session-id": "worker-2",
        "x-companion-auth-token": "tok",
      },
      body: JSON.stringify({ verificationItems: [], force: true, reason: "take over" }),
    });

    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({
      error: "Leader recovery requires the authenticated owning leader.",
    });
    expect(completeSpy).not.toHaveBeenCalled();
  });

  it("warns authenticated agents when final debrief TLDR includes likely raw commit bookkeeping", async () => {
    launcher.getSession.mockImplementation((sessionId: string) => ({
      sessionId,
      isOrchestrator: false,
    }));
    vi.spyOn(questStore, "getQuest").mockResolvedValueOnce({
      id: "q-1-v2",
      questId: "q-1",
      title: "Quest",
      status: "in_progress",
      createdAt: Date.now(),
      claimedAt: Date.now(),
      description: "Ready",
      sessionId: "worker-1",
    } as any);
    vi.spyOn(questStore, "transitionQuest").mockResolvedValueOnce({
      id: "q-1-v3",
      questId: "q-1",
      title: "Quest",
      status: "done",
      createdAt: Date.now(),
      description: "Ready",
      verificationItems: [],
      completedAt: Date.now(),
      debrief: "Final outcome.",
      debriefTldr: "Synced commit 5f72a9c to the main repo.",
    } as any);

    const res = await app.request("/api/quests/q-1/transition", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-companion-session-id": "worker-1",
        "x-companion-auth-token": "tok",
      },
      body: JSON.stringify({
        status: "done",
        debrief: "Final outcome.",
        debriefTldr: "Synced commit 5f72a9c to the main repo.",
      }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get(QUEST_TLDR_WARNING_HEADER)).toContain(
      "quest debrief TLDR appears to include raw commit/hash bookkeeping",
    );
  });

  it("allows the recorded leader to change worker-owned quest status", async () => {
    launcher.getSession.mockImplementation((sessionId: string) => ({
      sessionId,
      isOrchestrator: sessionId === "leader-1",
    }));
    vi.spyOn(questStore, "getQuest").mockResolvedValueOnce({
      id: "q-1-v2",
      questId: "q-1",
      title: "Quest",
      status: "in_progress",
      createdAt: Date.now(),
      claimedAt: Date.now(),
      description: "Ready",
      sessionId: "worker-1",
      leaderSessionId: "leader-1",
    } as any);
    vi.spyOn(questStore, "transitionQuest").mockResolvedValueOnce({
      id: "q-1-v3",
      questId: "q-1",
      title: "Quest",
      status: "refined",
      createdAt: Date.now(),
      description: "Ready",
      previousOwnerSessionIds: ["worker-1"],
    } as any);

    const res = await app.request("/api/quests/q-1/transition", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-companion-session-id": "leader-1",
        "x-companion-auth-token": "tok",
      },
      body: JSON.stringify({ status: "refined", description: "Ready" }),
    });

    expect(res.status).toBe(200);
  });

  // A round still in Memory or waiting in Landing is unfinished: reopening then lost its Memory's
  // debrief, or let its landing complete the quest and close the new round before work began.
  // Takode refuses the new round until that board row moves on; with no such row it opens.
  it.each([
    { status: "MEMORY", expected: 409, message: "is still in Memory" },
    { status: "LANDING", expected: 409, message: "is still waiting in Landing" },
    { status: null, expected: 200, message: null },
  ])("handles a new round while the board row is $status", async ({ status, expected, message }) => {
    launcher.listSessions.mockReturnValue([{ sessionId: "leader-1", isOrchestrator: true }]);
    launcher.getSession.mockImplementation((sessionId: string) => ({
      sessionId,
      isOrchestrator: sessionId === "leader-1",
    }));
    if (status) {
      bridge._sessions["leader-1"] = {
        id: "leader-1",
        board: new Map([
          [
            "q-1",
            {
              questId: "q-1",
              title: "Quest",
              worker: "worker-1",
              status,
              journey: { phaseIds: ["work", "memory", "landing"], activePhaseIndex: status === "MEMORY" ? 1 : 2 },
              createdAt: Date.now(),
              updatedAt: Date.now(),
            },
          ],
        ]),
      };
    }
    vi.spyOn(questStore, "getQuest").mockResolvedValueOnce({
      id: "q-1-v2",
      questId: "q-1",
      title: "Quest",
      status: "in_progress",
      createdAt: Date.now(),
      claimedAt: Date.now(),
      description: "Ready",
      sessionId: "worker-1",
      leaderSessionId: "leader-1",
    } as any);
    const transition = vi.spyOn(questStore, "transitionQuest").mockResolvedValueOnce({
      id: "q-1-v3",
      questId: "q-1",
      title: "Quest",
      status: "refined",
      createdAt: Date.now(),
      description: "Ready",
    } as any);

    const res = await app.request("/api/quests/q-1/transition", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-companion-session-id": "leader-1",
        "x-companion-auth-token": "tok",
      },
      body: JSON.stringify({ status: "refined", openRound: { title: "Next step" } }),
    });

    expect(res.status).toBe(expected);
    if (message) {
      const body = await res.json();
      expect(body.error).toContain(message);
      expect(body.error).toContain("quest create --follow-up-of q-1");
      expect(transition).not.toHaveBeenCalled();
    } else {
      expect(transition).toHaveBeenCalledWith("q-1", expect.objectContaining({ openRound: { title: "Next step" } }));
    }
  });

  it("rejects stale previous owner authority after an in-progress reassignment", async () => {
    launcher.getSession.mockImplementation((sessionId: string) => ({
      sessionId,
      isOrchestrator: sessionId === "stale-leader",
      herdedBy: sessionId === "worker-1" ? "stale-leader" : sessionId === "worker-2" ? "current-leader" : undefined,
    }));
    const reassignedQuest = {
      id: "q-1-v2",
      questId: "q-1",
      title: "Quest",
      status: "in_progress",
      createdAt: Date.now(),
      claimedAt: Date.now(),
      description: "Ready",
      sessionId: "worker-2",
      leaderSessionId: "recorded-leader",
      previousOwnerSessionIds: ["worker-1"],
    } as any;
    const transitionSpy = vi.spyOn(questStore, "transitionQuest");

    for (const callerSessionId of ["worker-1", "stale-leader"]) {
      vi.spyOn(questStore, "getQuest").mockResolvedValueOnce(reassignedQuest);
      const res = await app.request("/api/quests/q-1/transition", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-companion-session-id": callerSessionId,
          "x-companion-auth-token": "tok",
        },
        body: JSON.stringify({ status: "done", debrief: "Final outcome.", debriefTldr: "Final TLDR." }),
      });

      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({
        error: expect.stringContaining("neither the quest leader nor the current worker/owner"),
      });
    }

    expect(transitionSpy).not.toHaveBeenCalled();
  });

  it("allows current reassigned owner, recorded leader, and current owner leader", async () => {
    launcher.getSession.mockImplementation((sessionId: string) => ({
      sessionId,
      isOrchestrator: sessionId === "recorded-leader" || sessionId === "current-leader",
      herdedBy: sessionId === "worker-1" ? "stale-leader" : sessionId === "worker-2" ? "current-leader" : undefined,
    }));
    const reassignedQuest = {
      id: "q-1-v2",
      questId: "q-1",
      title: "Quest",
      status: "in_progress",
      createdAt: Date.now(),
      claimedAt: Date.now(),
      description: "Ready",
      sessionId: "worker-2",
      leaderSessionId: "recorded-leader",
      previousOwnerSessionIds: ["worker-1"],
    } as any;

    for (const callerSessionId of ["worker-2", "recorded-leader", "current-leader"]) {
      vi.spyOn(questStore, "getQuest").mockResolvedValueOnce(reassignedQuest);
      vi.spyOn(questStore, "transitionQuest").mockResolvedValueOnce({
        ...reassignedQuest,
        id: `q-1-${callerSessionId}`,
        status: "refined",
        sessionId: undefined,
        previousOwnerSessionIds: ["worker-1", "worker-2"],
      });

      const res = await app.request("/api/quests/q-1/transition", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-companion-session-id": callerSessionId,
          "x-companion-auth-token": "tok",
        },
        body: JSON.stringify({ status: "refined", description: "Ready" }),
      });

      expect(res.status).toBe(200);
    }
  });

  it("preserves previous owner fallback when no active owner remains for review", async () => {
    launcher.getSession.mockImplementation((sessionId: string) => ({
      sessionId,
      isOrchestrator: false,
    }));
    vi.spyOn(questStore, "getQuest").mockResolvedValueOnce({
      id: "q-1-v2",
      questId: "q-1",
      title: "Quest",
      status: "done",
      createdAt: Date.now(),
      completedAt: Date.now(),
      description: "Ready",
      previousOwnerSessionIds: ["worker-1"],
      verificationItems: [{ text: "verify", checked: false }],
    } as any);
    vi.spyOn(questStore, "transitionQuest").mockResolvedValueOnce({
      id: "q-1-v3",
      questId: "q-1",
      title: "Quest",
      status: "refined",
      createdAt: Date.now(),
      description: "Ready",
      previousOwnerSessionIds: ["worker-1"],
    } as any);

    const res = await app.request("/api/quests/q-1/transition", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-companion-session-id": "worker-1",
        "x-companion-auth-token": "tok",
      },
      body: JSON.stringify({ status: "refined", description: "Needs rework" }),
    });

    expect(res.status).toBe(200);
  });

  it("applies the wrong-session guard to complete, done, and cancel status endpoints", async () => {
    launcher.getSession.mockImplementation((sessionId: string) => ({
      sessionId,
      isOrchestrator: false,
    }));
    const ownedQuest = {
      id: "q-1-v2",
      questId: "q-1",
      title: "Quest",
      status: "in_progress",
      createdAt: Date.now(),
      claimedAt: Date.now(),
      description: "Ready",
      sessionId: "worker-1",
      leaderSessionId: "leader-1",
    } as any;
    const completeSpy = vi.spyOn(questStore, "completeQuest");
    const transitionSpy = vi.spyOn(questStore, "transitionQuest");
    const cancelSpy = vi.spyOn(questStore, "cancelQuest");

    const cases = [
      {
        path: "/api/quests/q-1/complete",
        body: { verificationItems: [{ text: "verify", checked: false }] },
      },
      {
        path: "/api/quests/q-1/done",
        body: { notes: "closing" },
      },
      {
        path: "/api/quests/q-1/cancel",
        body: { notes: "superseded" },
      },
    ];

    for (const statusCase of cases) {
      vi.spyOn(questStore, "getQuest").mockResolvedValueOnce(ownedQuest);
      const res = await app.request(statusCase.path, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-companion-session-id": "worker-2",
          "x-companion-auth-token": "tok",
        },
        body: JSON.stringify(statusCase.body),
      });

      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({
        error: expect.stringContaining("neither the quest leader nor the current worker/owner"),
      });
    }

    expect(completeSpy).not.toHaveBeenCalled();
    expect(transitionSpy).not.toHaveBeenCalled();
    expect(cancelSpy).not.toHaveBeenCalled();
  });
});
