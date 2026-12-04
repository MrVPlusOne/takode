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
  getWorkerSlotLimit: vi.fn((backendType?: string) => (backendType === "codex" ? 5 : 8)),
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
import * as sessionNames from "./session-names.js";
import * as settingsManager from "./settings-manager.js";
import * as transcriptionEnhancer from "./transcription-enhancer.js";
import { containerManager } from "./container-manager.js";
import { getQuestJourneyProposalSignature, type QuestJourneyPhaseId } from "../shared/quest-journey.js";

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
    getBoardRowsForQuest: vi.fn(function (this: any, questId: string) {
      return Object.values(this._sessions).flatMap((session: any) =>
        [...(session.board?.values() ?? [])].filter((row: any) => row.questId === questId),
      );
    }),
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
    completeQueuedBoardRowsForQuest: vi.fn(function (this: any, questId: string) {
      const touched: string[] = [];
      const normalizedQuestId = questId.toLowerCase();
      for (const session of Object.values(this._sessions) as any[]) {
        const boardQuestId = [...session.board.keys()].find(
          (candidate: string) => candidate.toLowerCase() === normalizedQuestId,
        );
        if (!boardQuestId) continue;
        const row = session.board.get(boardQuestId);
        if (!row || (row.status || "").trim().toUpperCase() !== "QUEUED") continue;

        session.board.delete(boardQuestId);
        session.boardDispatchStates?.delete(boardQuestId);
        session.boardStallStates?.delete(boardQuestId);
        if (!session.completedBoard.has(boardQuestId)) {
          row.waitFor = undefined;
          row.waitForInput = undefined;
          row.completedAt = 1234;
          session.completedBoard.set(boardQuestId, row);
        }
        for (const dependent of session.board.values() as Iterable<any>) {
          if (!Array.isArray(dependent.waitFor)) continue;
          dependent.waitFor = dependent.waitFor.filter(
            (ref: string) => ref.toLowerCase() !== boardQuestId.toLowerCase(),
          );
          if (dependent.waitFor.length === 0) dependent.waitFor = undefined;
        }
        touched.push(session.id);
      }
      return touched;
    }),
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
  vi.spyOn(questStore, "getQuest").mockResolvedValue(null);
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

describe("Takode server-authoritative auth", () => {
  function authHeaders(sessionId: string, token: string): Record<string, string> {
    return {
      "x-companion-session-id": sessionId,
      "x-companion-auth-token": token,
      "Content-Type": "application/json",
    };
  }

  function setupTakodeSessions() {
    const sessions: Record<string, any> = {
      "orch-1": {
        sessionId: "orch-1",
        state: "running",
        cwd: "/repo",
        createdAt: Date.now(),
        isOrchestrator: true,
      },
      "worker-1": {
        sessionId: "worker-1",
        state: "running",
        cwd: "/repo/w1",
        createdAt: Date.now(),
        herdedBy: "orch-1",
      },
      "worker-2": {
        sessionId: "worker-2",
        state: "running",
        cwd: "/repo/w2",
        createdAt: Date.now(),
      },
    };
    launcher.getSession.mockImplementation((id: string) => sessions[id]);
    launcher.listSessions.mockReturnValue(Object.values(sessions));
    launcher.resolveSessionId.mockImplementation((id: string) => (sessions[id] ? id : null));
    launcher.verifySessionAuthToken.mockImplementation(
      (id: string, token: string) => id === "orch-1" && token === "tok-1",
    );
    bridge._sessions = Object.fromEntries(
      Object.keys(sessions).map((sessionId) => [
        sessionId,
        {
          id: sessionId,
          state: {},
          board: new Map(),
          completedBoard: new Map(),
          boardDispatchStates: new Map(),
          boardStallStates: new Map(),
          messageHistory: [],
          notifications: [],
          pendingPermissions: new Map(),
          taskHistory: [],
          keywords: [],
          lastReadAt: 0,
          attentionReason: null,
          isGenerating: false,
        },
      ]),
    );
    bridge.getSession.mockImplementation((sessionId: string) => bridge._sessions[sessionId] ?? null);
    return sessions;
  }

  it("blocks spoofed sender identity and accepts authenticated send", async () => {
    setupTakodeSessions();
    launcher.isAlive.mockReturnValue(true);

    const deniedByToken = await app.request("/api/sessions/worker-1/message", {
      method: "POST",
      headers: authHeaders("orch-1", "spoofed"),
      body: JSON.stringify({ content: "hi" }),
    });
    expect(deniedByToken.status).toBe(403);

    const deniedByBodySpoof = await app.request("/api/sessions/worker-1/message", {
      method: "POST",
      headers: authHeaders("orch-1", "tok-1"),
      body: JSON.stringify({
        content: "hi",
        agentSource: { sessionId: "worker-2" },
      }),
    });
    expect(deniedByBodySpoof.status).toBe(403);

    const allowed = await app.request("/api/sessions/worker-1/message", {
      method: "POST",
      headers: authHeaders("orch-1", "tok-1"),
      body: JSON.stringify({ content: "ship it" }),
    });
    expect(allowed.status).toBe(200);
    expect(bridge.injectUserMessage).toHaveBeenCalledWith(
      "worker-1",
      "ship it",
      { sessionId: "orch-1" },
      undefined,
      undefined,
      { autoPauseSourceKind: "manual" },
    );
  });

  it("lets leaders message other leaders while keeping workers reachable only by their own leader", async () => {
    // Leader-to-leader messages are allowed, but a non-leader cannot message a
    // leader and a leader still cannot message another leader's worker.
    const sessions = setupTakodeSessions();
    sessions["orch-2"] = {
      sessionId: "orch-2",
      state: "running",
      cwd: "/repo",
      createdAt: Date.now(),
      isOrchestrator: true,
    };
    bridge._sessions["orch-2"] = { ...bridge._sessions["orch-1"], id: "orch-2" };
    const tokens: Record<string, string> = { "orch-1": "tok-1", "orch-2": "tok-2", "worker-2": "tok-w2" };
    launcher.verifySessionAuthToken.mockImplementation((id: string, token: string) => tokens[id] === token);
    const send = (target: string, caller: string) =>
      app.request(`/api/sessions/${target}/message`, {
        method: "POST",
        headers: authHeaders(caller, tokens[caller]),
        body: JSON.stringify({ content: "heads up" }),
      });

    const peerLeader = await send("orch-1", "orch-2");
    expect(peerLeader.status).toBe(200);
    expect(bridge.injectUserMessage).toHaveBeenCalledWith(
      "orch-1",
      "heads up",
      { sessionId: "orch-2" },
      undefined,
      undefined,
      { autoPauseSourceKind: "manual" },
    );
    bridge.injectUserMessage.mockClear();

    const workerToLeader = await send("orch-1", "worker-2");
    expect(workerToLeader.status).toBe(403);
    expect(await workerToLeader.json()).toEqual({ error: "Only leader sessions can send messages to a leader" });

    const otherLeadersWorker = await send("worker-1", "orch-2");
    expect(otherLeadersWorker.status).toBe(403);
    expect(bridge.injectUserMessage).not.toHaveBeenCalled();
  });

  it("rejects archived takode message targets before routing", async () => {
    const sessions = setupTakodeSessions();
    sessions["worker-1"].archived = true;

    const res = await app.request("/api/sessions/worker-1/message", {
      method: "POST",
      headers: authHeaders("orch-1", "tok-1"),
      body: JSON.stringify({ content: "ship it" }),
    });

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "Cannot send to archived session" });
    expect(bridge.injectUserMessage).not.toHaveBeenCalled();
  });

  it("includes worker and reviewer session statuses in takode board responses", async () => {
    const sessions = setupTakodeSessions();
    sessions["worker-1"].sessionNum = 11;
    sessions["worker-1"].state = "running";
    sessions["reviewer-1"] = {
      sessionId: "reviewer-1",
      sessionNum: 12,
      state: "running",
      cwd: "/repo/r1",
      createdAt: Date.now(),
      herdedBy: "orch-1",
      reviewerOf: 11,
      archived: false,
    };
    sessions["worker-2"].sessionNum = 22;
    sessions["worker-2"].state = "exited";
    launcher.listSessions.mockReturnValue(Object.values(sessions));
    launcher.getSession.mockImplementation((id: string) => sessions[id]);
    launcher.getSessionNum.mockImplementation((id: string) => sessions[id]?.sessionNum);
    bridge.isBackendConnected.mockImplementation((id: string) => id === "worker-1" || id === "reviewer-1");
    bridge._sessions["orch-1"].board = new Map([
      ["q-1", { questId: "q-1", worker: "worker-1", workerNum: 11, status: "WORKING", createdAt: 1, updatedAt: 1 }],
      ["q-2", { questId: "q-2", worker: "worker-2", workerNum: 22, status: "PLANNING", createdAt: 2, updatedAt: 2 }],
    ]);

    const res = await app.request("/api/sessions/orch-1/board?resolve=true", {
      method: "GET",
      headers: authHeaders("orch-1", "tok-1"),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      board: [
        { questId: "q-1", worker: "worker-1", workerNum: 11, status: "WORKING" },
        { questId: "q-2", worker: "worker-2", workerNum: 22, status: "PLANNING" },
      ],
      queueWarnings: [],
      // orch-1 is a Claude leader, so it gets the Claude default.
      workerSlotUsage: { used: 1, limit: 8 },
      rowSessionStatuses: {
        "q-1": {
          worker: { sessionId: "worker-1", sessionNum: 11, status: "running" },
          reviewer: { sessionId: "reviewer-1", sessionNum: 12, status: "running" },
        },
        "q-2": {
          worker: { sessionId: "worker-2", sessionNum: 22, status: "disconnected" },
          reviewer: null,
        },
      },
    });
  });

  it("keeps active board row status ahead of completed duplicate history", async () => {
    const sessions = setupTakodeSessions();
    sessions["worker-1"].sessionNum = 2464;
    sessions["worker-1"].state = "running";
    sessions["worker-archived"] = {
      sessionId: "worker-archived",
      sessionNum: 2455,
      state: "exited",
      cwd: "/repo/old",
      createdAt: Date.now(),
      herdedBy: "orch-1",
      archived: true,
    };
    launcher.listSessions.mockReturnValue(Object.values(sessions));
    launcher.getSession.mockImplementation((id: string) => sessions[id]);
    launcher.getSessionNum.mockImplementation((id: string) => sessions[id]?.sessionNum);
    bridge.isBackendConnected.mockImplementation((id: string) => id === "worker-1");
    bridge._sessions["orch-1"].board = new Map([
      [
        "q-1799",
        { questId: "q-1799", worker: "worker-1", workerNum: 2464, status: "PLANNING", createdAt: 2, updatedAt: 2 },
      ],
    ]);
    bridge._sessions["orch-1"].completedBoard = new Map([
      [
        "q-1799",
        {
          questId: "q-1799",
          worker: "worker-archived",
          workerNum: 2455,
          status: "MEMORY",
          createdAt: 1,
          updatedAt: 1,
          completedAt: 1,
        },
      ],
    ]);

    const res = await app.request("/api/sessions/orch-1/board?resolve=true&include_completed=true", {
      method: "GET",
      headers: authHeaders("orch-1", "tok-1"),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      board: [{ questId: "q-1799", worker: "worker-1", workerNum: 2464 }],
      completedBoard: [{ questId: "q-1799", worker: "worker-archived", workerNum: 2455 }],
      rowSessionStatuses: {
        "q-1799": {
          worker: { sessionId: "worker-1", sessionNum: 2464, status: "running" },
        },
      },
    });
  });

  it("archives done queued rows before returning takode board state", async () => {
    setupTakodeSessions();
    vi.spyOn(questStore, "getQuest").mockImplementation(async (questId: string) =>
      questId === "q-1" ? ({ id: "q-1", title: "Already done", status: "done" } as any) : null,
    );
    bridge._sessions["orch-1"].board = new Map([
      ["q-1", { questId: "q-1", title: "Already done", status: "QUEUED", waitFor: ["#1765"] }],
      ["q-2", { questId: "q-2", title: "Still queued", status: "QUEUED", waitFor: ["q-1", "q-3"] }],
    ]);

    const res = await app.request("/api/sessions/orch-1/board?include_completed=true", {
      method: "GET",
      headers: authHeaders("orch-1", "tok-1"),
    });

    expect(res.status).toBe(200);
    expect(bridge.completeQueuedBoardRowsForQuest).toHaveBeenCalledWith("q-1");
    expect(await res.json()).toMatchObject({
      board: [{ questId: "q-2", status: "QUEUED", waitFor: ["q-3"] }],
      completedBoard: [{ questId: "q-1", status: "QUEUED" }],
    });
    expect(bridge._sessions["orch-1"].completedBoard.get("q-1").waitFor).toBeUndefined();
  });

  it("preserves completed board history while lazily cleaning a stale done queued duplicate", async () => {
    setupTakodeSessions();
    vi.spyOn(questStore, "getQuest").mockImplementation(async (questId: string) =>
      questId === "q-1" ? ({ id: "q-1", title: "Already done", status: "done" } as any) : null,
    );
    const existingCompletedRow = {
      questId: "q-1",
      title: "Original completed Journey",
      status: "MEMORY",
      createdAt: 10,
      updatedAt: 20,
      completedAt: 30,
      journey: {
        mode: "active",
        phaseIds: ["alignment", "work", "memory"],
        activePhaseIndex: 2,
        currentPhaseId: "memory",
      },
    };
    bridge._sessions["orch-1"].board = new Map([
      ["q-1", { questId: "q-1", title: "Stale duplicate", status: "QUEUED", waitFor: ["#1765"] }],
      ["q-2", { questId: "q-2", title: "Still queued", status: "QUEUED", waitFor: ["q-1", "q-3"] }],
    ]);
    bridge._sessions["orch-1"].completedBoard = new Map([["q-1", existingCompletedRow]]);
    bridge._sessions["orch-1"].boardDispatchStates = new Map([
      ["q-1", { signature: "queued:q-1", notificationId: null, warnedAt: null }],
    ]);
    bridge._sessions["orch-1"].boardStallStates = new Map([
      ["q-1", { signature: "stalled:q-1", stalledSince: 1, warnedAt: null }],
    ]);

    const res = await app.request("/api/sessions/orch-1/board?include_completed=true", {
      method: "GET",
      headers: authHeaders("orch-1", "tok-1"),
    });

    expect(res.status).toBe(200);
    expect(bridge.completeQueuedBoardRowsForQuest).toHaveBeenCalledWith("q-1");
    expect(await res.json()).toMatchObject({
      board: [{ questId: "q-2", status: "QUEUED", waitFor: ["q-3"] }],
      completedBoard: [{ questId: "q-1", title: "Original completed Journey", status: "MEMORY", completedAt: 30 }],
    });
    expect(bridge._sessions["orch-1"].completedBoard.get("q-1")).toBe(existingCompletedRow);
    expect(bridge._sessions["orch-1"].boardDispatchStates.has("q-1")).toBe(false);
    expect(bridge._sessions["orch-1"].boardStallStates.has("q-1")).toBe(false);
  });

  it("rejects queued board rows without an explicit wait-for reason", async () => {
    setupTakodeSessions();

    const res = await app.request("/api/sessions/orch-1/board", {
      method: "POST",
      headers: authHeaders("orch-1", "tok-1"),
      body: JSON.stringify({ questId: "q-9", status: "QUEUED" }),
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: expect.stringContaining("Queued rows require an explicit wait-for reason"),
    });
  });

  it("rejects queueing quests that are already done", async () => {
    setupTakodeSessions();
    vi.spyOn(questStore, "getQuest").mockResolvedValue({ id: "q-9", title: "Already done", status: "done" } as any);

    const res = await app.request("/api/sessions/orch-1/board", {
      method: "POST",
      headers: authHeaders("orch-1", "tok-1"),
      body: JSON.stringify({ questId: "q-9", status: "QUEUED", waitFor: ["q-1"] }),
    });

    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      error: "Cannot queue q-9: quest is already done.",
    });
    expect(bridge.completeQueuedBoardRowsForQuest).toHaveBeenCalledWith("q-9");
    expect(bridge._sessions["orch-1"].board.has("q-9")).toBe(false);
  });

  it("stores deduped wait-for-input links on active rows", async () => {
    setupTakodeSessions();
    bridge._sessions["orch-1"].notifications = [
      {
        id: "n-7",
        category: "needs-input",
        summary: "Need product answer",
        timestamp: 1000,
        messageId: null,
        done: false,
      },
      {
        id: "n-2",
        category: "needs-input",
        summary: "Need rollout answer",
        timestamp: 1001,
        messageId: null,
        done: false,
      },
    ];

    const res = await app.request("/api/sessions/orch-1/board", {
      method: "POST",
      headers: authHeaders("orch-1", "tok-1"),
      body: JSON.stringify({
        questId: "q-9",
        status: "WORKING",
        waitForInput: ["7", "n-2", "n-7"],
      }),
    });

    expect(res.status).toBe(200);
    // A Work row with blocking questions linked is in User Checkpoint (automatic User Checkpoints).
    expect(await res.json()).toMatchObject({
      board: [
        {
          questId: "q-9",
          status: "USER_CHECKPOINTING",
          waitForInput: ["n-2", "n-7"],
        },
      ],
    });
  });

  it("rejects wait-for-input links on queued rows", async () => {
    setupTakodeSessions();
    bridge._sessions["orch-1"].notifications = [
      { id: "n-3", category: "needs-input", summary: "Need answer", timestamp: 1000, messageId: null, done: false },
    ];

    const res = await app.request("/api/sessions/orch-1/board", {
      method: "POST",
      headers: authHeaders("orch-1", "tok-1"),
      body: JSON.stringify({
        questId: "q-9",
        status: "QUEUED",
        waitFor: ["q-1"],
        waitForInput: ["3"],
      }),
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: expect.stringContaining("wait-for-input is only valid on active board rows"),
    });
  });

  it("stores proposed Journey rows with approval holds and no active phase semantics", async () => {
    setupTakodeSessions();
    bridge._sessions["orch-1"].notifications = [
      { id: "n-3", category: "needs-input", summary: "Need approval", timestamp: 1000, messageId: null, done: false },
    ];

    const res = await app.request("/api/sessions/orch-1/board", {
      method: "POST",
      headers: authHeaders("orch-1", "tok-1"),
      body: JSON.stringify({
        questId: "q-9",
        journeyMode: "proposed",
        phases: ["work", "memory"],
        presetId: "v2-work",
        presentation: {
          summary: "Approve the proposed goal, constraints, and scheduling.",
        },
        waitForInput: ["3"],
      }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      board: [
        {
          questId: "q-9",
          status: "PROPOSED",
          waitForInput: ["n-3"],
          journey: {
            mode: "proposed",
            phaseIds: ["work", "memory"],
            presentation: {
              state: "presented",
              summary: "Approve the proposed goal, constraints, and scheduling.",
            },
          },
        },
      ],
      proposalReview: {
        questId: "q-9",
        summary: "Approve the proposed goal, constraints, and scheduling.",
      },
    });
    expect(bridge._sessions["orch-1"].board.get("q-9")?.journey).not.toHaveProperty("currentPhaseId");
  });

  it("rejects proposed Journey rows without a non-empty approval summary", async () => {
    setupTakodeSessions();

    const res = await app.request("/api/sessions/orch-1/board", {
      method: "POST",
      headers: authHeaders("orch-1", "tok-1"),
      body: JSON.stringify({
        questId: "q-9",
        journeyMode: "proposed",
        phases: ["work", "memory"],
        presentation: {
          summary: "   ",
        },
      }),
    });

    // Server-side validation protects non-CLI callers from creating a proposal card without the
    // full approval packet that leaders are no longer supposed to repeat as separate chat text.
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: expect.stringContaining("Proposed Journey rows require a non-empty summary"),
    });
  });

  it("lets a row in Work wait on a helper session next to its linked questions, and clears that wait", async () => {
    // A quest's worker may hand a machine-bound step to a helper session and wait on it
    // (`board set q-N --wait-for #N`), while a user question can still pause the same Work.
    // The helper must be a live session: the board refuses to wait on unknown or archived ones.
    const sessions = setupTakodeSessions();
    sessions["31"] = { sessionId: "31", sessionNum: 31, state: "running", cwd: "/repo/helper", createdAt: Date.now() };
    bridge._sessions["orch-1"].notifications = [
      { id: "n-1", category: "needs-input", summary: "Need answer", timestamp: 1000, messageId: null, done: false },
    ];
    bridge._sessions["orch-1"].board = new Map([
      ["q-9", { questId: "q-9", title: "Launch run", status: "WORKING", createdAt: 1, updatedAt: 1 }],
    ]);
    const post = (body: Record<string, unknown>) =>
      app.request("/api/sessions/orch-1/board", {
        method: "POST",
        headers: authHeaders("orch-1", "tok-1"),
        body: JSON.stringify({ questId: "q-9", ...body }),
      });

    const res = await post({ waitFor: ["#31"], waitForInput: ["1"] });
    expect(res.status).toBe(200);
    // Linking the question pauses Work in a User Checkpoint; the helper wait stays.
    expect((await res.json()).board[0]).toMatchObject({
      status: "USER_CHECKPOINTING",
      waitFor: ["#31"],
      waitForInput: ["n-1"],
    });

    // An empty list (CLI --clear-wait-for) ends the wait without touching the linked question.
    const cleared = await post({ waitFor: [] });
    const clearedRow = (await cleared.json()).board[0];
    expect(clearedRow.waitFor).toBeUndefined();
    expect(clearedRow.waitForInput).toEqual(["n-1"]);
  });

  it("rejects wait-for outside the queue and Work, and free-worker on a row in Work", async () => {
    const sessions = setupTakodeSessions();
    sessions["31"] = { sessionId: "31", sessionNum: 31, state: "running", cwd: "/repo/helper", createdAt: Date.now() };
    bridge._sessions["orch-1"].board = new Map([
      ["q-9", { questId: "q-9", title: "Close out", status: "MEMORY", createdAt: 1, updatedAt: 1 }],
      ["q-10", { questId: "q-10", title: "Launch run", status: "WORKING", createdAt: 1, updatedAt: 1 }],
    ]);
    const post = (questId: string, waitFor: string[]) =>
      app.request("/api/sessions/orch-1/board", {
        method: "POST",
        headers: authHeaders("orch-1", "tok-1"),
        body: JSON.stringify({ questId, waitFor }),
      });

    const memory = await post("q-9", ["#31"]);
    expect(memory.status).toBe(400);
    expect((await memory.json()).error).toContain("wait-for is only valid on QUEUED rows, or on a row in Work");

    // free-worker is a dispatch dependency; it says nothing about a running Work.
    const freeWorker = await post("q-10", ["free-worker"]);
    expect(freeWorker.status).toBe(400);
    expect((await freeWorker.json()).error).toContain("a row in Work waits on #N or q-N");
  });

  it("keeps removed wait-for-input notifications open as non-blocking questions when a row is updated", async () => {
    setupTakodeSessions();
    bridge._sessions["orch-1"].notifications = [
      { id: "n-1", category: "needs-input", summary: "Need answer one", timestamp: 1000, messageId: null, done: false },
      { id: "n-2", category: "needs-input", summary: "Need answer two", timestamp: 1001, messageId: null, done: false },
    ];
    bridge._sessions["orch-1"].notificationCounter = 2;
    bridge._sessions["orch-1"].board = new Map([
      [
        "q-9",
        {
          questId: "q-9",
          title: "Implement board lifecycle",
          status: "WORKING",
          waitForInput: ["n-1", "n-2"],
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    ]);

    const res = await app.request("/api/sessions/orch-1/board", {
      method: "POST",
      headers: authHeaders("orch-1", "tok-1"),
      body: JSON.stringify({
        questId: "q-9",
        waitForInput: ["2"],
      }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      board: [
        {
          questId: "q-9",
          waitForInput: ["n-2"],
          openQuestions: ["n-1"],
        },
      ],
    });
    // Dropping a link only stops the question blocking; the user can still answer it.
    expect(bridge._sessions["orch-1"].notifications).toMatchObject([
      { id: "n-1", done: false },
      { id: "n-2", done: false },
    ]);
  });

  it("includes row session statuses in live board_updated broadcasts after board mutations", async () => {
    const sessions = setupTakodeSessions();
    sessions["worker-1"].sessionNum = 11;
    sessions["worker-1"].state = "running";
    sessions["reviewer-1"] = {
      sessionId: "reviewer-1",
      sessionNum: 12,
      state: "running",
      cwd: "/repo/r1",
      createdAt: Date.now(),
      herdedBy: "orch-1",
      reviewerOf: 11,
      archived: false,
    };
    launcher.listSessions.mockReturnValue(Object.values(sessions));
    launcher.getSession.mockImplementation((id: string) => sessions[id]);
    launcher.getSessionNum.mockImplementation((id: string) => sessions[id]?.sessionNum);
    bridge.isBackendConnected.mockImplementation((id: string) => id === "worker-1" || id === "reviewer-1");

    const res = await app.request("/api/sessions/orch-1/board", {
      method: "POST",
      headers: authHeaders("orch-1", "tok-1"),
      body: JSON.stringify({
        questId: "q-9",
        title: "Implement board lifecycle",
        worker: "worker-1",
        workerNum: 11,
        status: "WORKING",
      }),
    });

    expect(res.status).toBe(200);
    expect(bridge.broadcastToSession).toHaveBeenCalledWith(
      "orch-1",
      expect.objectContaining({
        type: "board_updated",
        rowSessionStatuses: {
          "q-9": {
            worker: { sessionId: "worker-1", sessionNum: 11, status: "running" },
            reviewer: { sessionId: "reviewer-1", sessionNum: 12, status: "running" },
          },
        },
      }),
    );
  });

  it("drops queue dependencies when a queued row starts Work, so they never become a Work wait", async () => {
    setupTakodeSessions();
    bridge._sessions["orch-1"].notifications = [
      { id: "n-2", category: "needs-input", summary: "Need answer two", timestamp: 1001, messageId: null, done: false },
    ];
    bridge._sessions["orch-1"].board = new Map([
      [
        "q-9",
        {
          questId: "q-9",
          title: "Implement board lifecycle",
          status: "QUEUED",
          waitFor: ["q-1"],
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    ]);

    const res = await app.request("/api/sessions/orch-1/board", {
      method: "POST",
      headers: authHeaders("orch-1", "tok-1"),
      body: JSON.stringify({
        questId: "q-9",
        status: "WORKING",
        waitForInput: ["2"],
      }),
    });

    expect(res.status).toBe(200);
    // Linking a blocking question to a Work row moves it into User Checkpoint.
    expect(await res.json()).toMatchObject({
      board: [
        {
          questId: "q-9",
          status: "USER_CHECKPOINTING",
          waitForInput: ["n-2"],
        },
      ],
    });
    expect(bridge._sessions["orch-1"].board.get("q-9")?.waitFor).toBeUndefined();
  });

  it("resolves linked wait-for-input notifications when board rows are removed", async () => {
    setupTakodeSessions();
    bridge._sessions["orch-1"].notifications = [
      { id: "n-1", category: "needs-input", summary: "Need answer one", timestamp: 1000, messageId: null, done: false },
      { id: "n-2", category: "needs-input", summary: "Need answer two", timestamp: 1001, messageId: null, done: false },
    ];
    bridge._sessions["orch-1"].board = new Map([
      [
        "q-9",
        {
          questId: "q-9",
          title: "Implement board lifecycle",
          status: "WORKING",
          waitForInput: ["n-1", "n-2"],
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    ]);

    const res = await app.request("/api/sessions/orch-1/board/q-9", {
      method: "DELETE",
      headers: authHeaders("orch-1", "tok-1"),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      board: [],
      completedCount: 1,
    });
    expect(bridge._sessions["orch-1"].notifications.find((notification: any) => notification.id === "n-1")?.done).toBe(
      true,
    );
    expect(bridge._sessions["orch-1"].notifications.find((notification: any) => notification.id === "n-2")?.done).toBe(
      true,
    );
  });

  it("promotes a proposed Journey into active execution without redefining phases", async () => {
    setupTakodeSessions();
    bridge._sessions["orch-1"].notifications = [
      { id: "n-3", category: "needs-input", summary: "Approve?", timestamp: 1000, messageId: null, done: false },
    ];
    const proposedJourney = {
      presetId: "v2-work",
      mode: "proposed" as const,
      phaseIds: ["alignment", "work", "memory"] as QuestJourneyPhaseId[],
    };
    bridge._sessions["orch-1"].board = new Map([
      [
        "q-9",
        {
          questId: "q-9",
          title: "Implement board lifecycle",
          status: "PROPOSED",
          waitForInput: ["n-3"],
          createdAt: 1,
          updatedAt: 1,
          journey: {
            ...proposedJourney,
            phaseIds: [...proposedJourney.phaseIds],
            presentation: {
              state: "presented",
              signature: getQuestJourneyProposalSignature(proposedJourney),
              presentedAt: 1000,
            },
          },
        },
      ],
    ]);

    const res = await app.request("/api/sessions/orch-1/board", {
      method: "POST",
      headers: authHeaders("orch-1", "tok-1"),
      body: JSON.stringify({
        questId: "q-9",
        journeyMode: "active",
        clearWaitForInput: true,
      }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      board: [
        {
          questId: "q-9",
          status: "PLANNING",
          journey: {
            mode: "active",
            phaseIds: ["alignment", "work", "memory"],
            activePhaseIndex: 0,
            currentPhaseId: "alignment",
          },
        },
      ],
    });
    // Promotion consumes the approval question the proposal was held on.
    expect(bridge._sessions["orch-1"].notifications).toMatchObject([{ id: "n-3", done: true }]);
    expect(bridge._sessions["orch-1"].board.get("q-9")?.openQuestions).toBeUndefined();
  });

  it("presents a proposed Journey draft with a current approval signature", async () => {
    setupTakodeSessions();
    bridge._sessions["orch-1"].board = new Map([
      [
        "q-9",
        {
          questId: "q-9",
          title: "Implement board lifecycle",
          status: "PROPOSED",
          createdAt: 1,
          updatedAt: 1,
          journey: {
            presetId: "v2-work",
            mode: "proposed",
            phaseIds: ["alignment", "work", "memory"],
            phaseNotes: {
              "1": "Classify the noisy log source during Work.",
            },
          },
        },
      ],
    ]);

    const res = await app.request("/api/sessions/orch-1/board", {
      method: "POST",
      headers: authHeaders("orch-1", "tok-1"),
      body: JSON.stringify({
        questId: "q-9",
        presentProposal: true,
        presentation: {
          summary: "Proposed Journey for approval",
          scheduling: { intent: "dispatch-after-approval" },
        },
      }),
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      proposalReview: {
        questId: "q-9",
        title: "Implement board lifecycle",
        summary: "Proposed Journey for approval",
        scheduling: { intent: "dispatch-after-approval" },
        journey: {
          presentation: {
            state: "presented",
          },
        },
      },
      board: [
        {
          questId: "q-9",
          journey: {
            presentation: {
              state: "presented",
            },
          },
        },
      ],
    });
    const rowJourney = body.board[0].journey;
    expect(rowJourney.presentation.signature).toBe(getQuestJourneyProposalSignature(rowJourney));
  });

  it("promotes an unpresented proposed Journey after prose approval without a separate board-present step", async () => {
    setupTakodeSessions();
    bridge._sessions["orch-1"].board = new Map([
      [
        "q-9",
        {
          questId: "q-9",
          title: "Implement board lifecycle",
          status: "PROPOSED",
          createdAt: 1,
          updatedAt: 1,
          journey: {
            presetId: "v2-work",
            mode: "proposed",
            phaseIds: ["alignment", "work", "memory"],
          },
        },
      ],
    ]);

    const res = await app.request("/api/sessions/orch-1/board", {
      method: "POST",
      headers: authHeaders("orch-1", "tok-1"),
      body: JSON.stringify({
        questId: "q-9",
        journeyMode: "active",
      }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      board: [
        {
          questId: "q-9",
          status: "PLANNING",
          journey: {
            mode: "active",
            phaseIds: ["alignment", "work", "memory"],
            activePhaseIndex: 0,
            currentPhaseId: "alignment",
          },
        },
      ],
    });
    expect(bridge._sessions["orch-1"].board.get("q-9")).toMatchObject({
      status: "PLANNING",
      journey: { mode: "active", currentPhaseId: "alignment" },
    });
  });

  it("promotes the latest proposed Journey even when an older presentation is stale", async () => {
    setupTakodeSessions();
    const proposedJourney = {
      presetId: "v2-work",
      mode: "proposed" as const,
      phaseIds: ["alignment", "work", "memory"] as QuestJourneyPhaseId[],
    };
    bridge._sessions["orch-1"].board = new Map([
      [
        "q-9",
        {
          questId: "q-9",
          title: "Implement board lifecycle",
          status: "PROPOSED",
          createdAt: 1,
          updatedAt: 1,
          journey: {
            ...proposedJourney,
            phaseIds: [...proposedJourney.phaseIds],
            presentation: {
              state: "presented",
              signature: getQuestJourneyProposalSignature(proposedJourney),
              presentedAt: 1000,
            },
          },
        },
      ],
    ]);

    const noteRes = await app.request("/api/sessions/orch-1/board", {
      method: "POST",
      headers: authHeaders("orch-1", "tok-1"),
      body: JSON.stringify({
        questId: "q-9",
        phaseNoteEdits: [{ index: 1, note: "Implement the approved prose proposal" }],
      }),
    });

    expect(noteRes.status).toBe(200);
    expect(await noteRes.json()).toMatchObject({
      board: [
        {
          questId: "q-9",
          journey: {
            presentation: {
              state: "draft",
            },
          },
        },
      ],
    });

    const promoteRes = await app.request("/api/sessions/orch-1/board", {
      method: "POST",
      headers: authHeaders("orch-1", "tok-1"),
      body: JSON.stringify({
        questId: "q-9",
        journeyMode: "active",
      }),
    });

    expect(promoteRes.status).toBe(200);
    expect(await promoteRes.json()).toMatchObject({
      board: [
        {
          questId: "q-9",
          status: "PLANNING",
          journey: {
            mode: "active",
            phaseNotes: {
              "1": "Implement the approved prose proposal",
            },
          },
        },
      ],
    });
  });

  it("marks a presented proposal stale when the draft changes", async () => {
    setupTakodeSessions();
    const proposedJourney = {
      presetId: "v2-work",
      mode: "proposed" as const,
      phaseIds: ["alignment", "work", "memory"] as QuestJourneyPhaseId[],
    };
    bridge._sessions["orch-1"].board = new Map([
      [
        "q-9",
        {
          questId: "q-9",
          title: "Implement board lifecycle",
          status: "PROPOSED",
          createdAt: 1,
          updatedAt: 1,
          journey: {
            ...proposedJourney,
            phaseIds: [...proposedJourney.phaseIds],
            presentation: {
              state: "presented",
              signature: getQuestJourneyProposalSignature(proposedJourney),
              presentedAt: 1000,
            },
          },
        },
      ],
    ]);

    const noteRes = await app.request("/api/sessions/orch-1/board", {
      method: "POST",
      headers: authHeaders("orch-1", "tok-1"),
      body: JSON.stringify({
        questId: "q-9",
        phaseNoteEdits: [{ index: 1, note: "Implement the present route" }],
      }),
    });

    expect(noteRes.status).toBe(200);
    expect(await noteRes.json()).toMatchObject({
      board: [
        {
          questId: "q-9",
          journey: {
            presentation: {
              state: "draft",
            },
          },
        },
      ],
    });
    expect(bridge._sessions["orch-1"].board.get("q-9")).toMatchObject({
      status: "PROPOSED",
      journey: { mode: "proposed" },
    });
  });

  it("allows explicit force promotion for unpresented recovery scenarios", async () => {
    setupTakodeSessions();
    bridge._sessions["orch-1"].board = new Map([
      [
        "q-9",
        {
          questId: "q-9",
          title: "Implement board lifecycle",
          status: "PROPOSED",
          createdAt: 1,
          updatedAt: 1,
          journey: {
            presetId: "v2-work",
            mode: "proposed",
            phaseIds: ["alignment", "work", "memory"],
          },
        },
      ],
    ]);

    const res = await app.request("/api/sessions/orch-1/board", {
      method: "POST",
      headers: authHeaders("orch-1", "tok-1"),
      body: JSON.stringify({
        questId: "q-9",
        journeyMode: "active",
        forcePromoteUnpresented: true,
      }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      board: [
        {
          questId: "q-9",
          status: "PLANNING",
          journey: {
            mode: "active",
            currentPhaseId: "alignment",
          },
        },
      ],
    });
  });

  it("rejects promotion when no proposed Journey row exists", async () => {
    setupTakodeSessions();

    const res = await app.request("/api/sessions/orch-1/board", {
      method: "POST",
      headers: authHeaders("orch-1", "tok-1"),
      body: JSON.stringify({
        questId: "q-9",
        journeyMode: "active",
        clearWaitForInput: true,
      }),
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: expect.stringContaining("requires an existing proposed Journey row"),
    });
    expect(bridge._sessions["orch-1"].board.has("q-9")).toBe(false);
  });

  it("rejects promotion when the proposed Journey row has no phases", async () => {
    setupTakodeSessions();
    bridge._sessions["orch-1"].board = new Map([
      [
        "q-9",
        {
          questId: "q-9",
          title: "Implement board lifecycle",
          status: "PROPOSED",
          createdAt: 1,
          updatedAt: 1,
          journey: {
            presetId: "empty",
            mode: "proposed",
            phaseIds: [],
          },
        },
      ],
    ]);

    const res = await app.request("/api/sessions/orch-1/board", {
      method: "POST",
      headers: authHeaders("orch-1", "tok-1"),
      body: JSON.stringify({
        questId: "q-9",
        journeyMode: "active",
        clearWaitForInput: true,
      }),
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: expect.stringContaining("requires an existing proposed Journey row"),
    });
    expect(bridge._sessions["orch-1"].board.get("q-9")).toMatchObject({
      status: "PROPOSED",
      journey: {
        mode: "proposed",
        phaseIds: [],
      },
    });
  });

  it("rejects promotion from an existing non-proposed Journey row", async () => {
    setupTakodeSessions();
    bridge._sessions["orch-1"].board = new Map([
      [
        "q-9",
        {
          questId: "q-9",
          title: "Implement board lifecycle",
          status: "WORKING",
          createdAt: 1,
          updatedAt: 1,
          journey: {
            presetId: "v2-work",
            mode: "active",
            phaseIds: ["alignment", "work", "memory"],
            activePhaseIndex: 1,
          },
        },
      ],
    ]);

    const res = await app.request("/api/sessions/orch-1/board", {
      method: "POST",
      headers: authHeaders("orch-1", "tok-1"),
      body: JSON.stringify({
        questId: "q-9",
        journeyMode: "active",
        clearWaitForInput: true,
      }),
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: expect.stringContaining("requires an existing proposed Journey row"),
    });
    expect(bridge._sessions["orch-1"].board.get("q-9")).toMatchObject({
      status: "WORKING",
      journey: {
        mode: "active",
        activePhaseIndex: 1,
      },
    });
  });

  it("realigns a queued custom Journey phase when board set applies an explicit start status", async () => {
    setupTakodeSessions();
    bridge._sessions["orch-1"].board = new Map([
      [
        "q-9",
        {
          questId: "q-9",
          title: "Investigate board lifecycle",
          status: "QUEUED",
          createdAt: 1,
          updatedAt: 1,
          journey: {
            presetId: "v2-work",
            phaseIds: ["alignment", "work", "memory"],
            nextLeaderAction: "stale outcome review action",
          },
        },
      ],
    ]);

    const res = await app.request("/api/sessions/orch-1/board", {
      method: "POST",
      headers: authHeaders("orch-1", "tok-1"),
      body: JSON.stringify({ questId: "q-9", status: "PLANNING" }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      board: [
        {
          questId: "q-9",
          status: "PLANNING",
          journey: {
            presetId: "v2-work",
            phaseIds: ["alignment", "work", "memory"],
            currentPhaseId: "alignment",
            nextLeaderAction: expect.stringContaining("alignment leader brief"),
          },
        },
      ],
    });
  });

  it("rejects unknown planned phase IDs", async () => {
    setupTakodeSessions();

    const res = await app.request("/api/sessions/orch-1/board", {
      method: "POST",
      headers: authHeaders("orch-1", "tok-1"),
      body: JSON.stringify({ questId: "q-9", status: "WORKING", phases: ["planning", "human-verification"] }),
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: expect.stringContaining("human-verification"),
    });
  });

  it("rejects empty planned phase lists instead of falling back to the v2 default sequence", async () => {
    setupTakodeSessions();

    const res = await app.request("/api/sessions/orch-1/board", {
      method: "POST",
      headers: authHeaders("orch-1", "tok-1"),
      body: JSON.stringify({ questId: "q-9", status: "WORKING", phases: [" ", ""] }),
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: expect.stringContaining("at least one phase ID"),
    });
  });

  it("completes a zero-tracked-change Journey via standard advance from its final planned phase", async () => {
    setupTakodeSessions();
    bridge._sessions["orch-1"].board = new Map([
      [
        "q-9",
        {
          questId: "q-9",
          title: "Investigate board lifecycle",
          journey: {
            presetId: "v2-work",
            phaseIds: ["alignment", "work", "memory"],
            currentPhaseId: "memory",
            activePhaseIndex: 2,
          },
          status: "MEMORY",
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    ]);

    const res = await app.request("/api/sessions/orch-1/board/q-9/advance", {
      method: "POST",
      headers: authHeaders("orch-1", "tok-1"),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      removed: true,
      previousState: "MEMORY",
      board: [],
      completedCount: 1,
    });
  });

  it("fails closed when board advance sees a status/currentPhase mismatch on a custom Journey", async () => {
    setupTakodeSessions();
    bridge._sessions["orch-1"].board = new Map([
      [
        "q-9",
        {
          questId: "q-9",
          title: "Investigate board lifecycle",
          journey: {
            presetId: "v2-work",
            phaseIds: ["alignment", "work", "memory"],
            currentPhaseId: "memory",
            activePhaseIndex: 2,
            nextLeaderAction: "stale outcome review action",
          },
          status: "PLANNING",
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    ]);

    const res = await app.request("/api/sessions/orch-1/board/q-9/advance", {
      method: "POST",
      headers: authHeaders("orch-1", "tok-1"),
    });

    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      error: expect.stringContaining("disagrees with journey.currentPhaseId"),
    });
    expect(bridge._sessions["orch-1"].board.get("q-9")).toMatchObject({
      status: "PLANNING",
      journey: {
        currentPhaseId: "memory",
      },
    });
  });

  it("returns 404 for the removed advance-no-groom route", async () => {
    setupTakodeSessions();
    bridge._sessions["orch-1"].board = new Map([
      [
        "q-9",
        {
          questId: "q-9",
          title: "Implement board lifecycle",
          status: "WORKING",
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    ]);

    const res = await app.request("/api/sessions/orch-1/board/q-9/advance-no-groom", {
      method: "POST",
      headers: authHeaders("orch-1", "tok-1"),
    });

    expect(res.status).toBe(404);
  });

  it("rejects removed noCode markers on board updates", async () => {
    setupTakodeSessions();
    const res = await app.request("/api/sessions/orch-1/board", {
      method: "POST",
      headers: {
        ...authHeaders("orch-1", "tok-1"),
        "content-type": "application/json",
      },
      body: JSON.stringify({
        questId: "q-9",
        noCode: true,
      }),
    });

    const responseBody = await res.json();

    expect(res.status).toBe(400);
    expect(responseBody).toMatchObject({
      error: expect.stringContaining("Board no-code markers were removed"),
    });
    expect(responseBody.error).toContain("Work -> Memory");
  });
});
