import { vi } from "vitest";

const mockExecSync = vi.hoisted(() => vi.fn());
const mockExec = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ execSync: mockExecSync, exec: mockExec }));
vi.mock("node:crypto", () => ({ randomUUID: () => "test-uuid" }));

import { WsBridge, type SocketData } from "./ws-bridge.js";
import { createClaudeSdkTestBackend } from "./claude-sdk-test-helpers.js";
import { SessionStore } from "./session-store.js";
import { loadFullHistory, readSessionHistory } from "./session-history-reader.js";
import { HerdEventDispatcher, isSessionIdleRuntime, renderHerdEventBatch } from "./herd-event-dispatcher.js";
import {
  advanceBoardRow as advanceBoardRowController,
  advanceBoardRowNoGroom as advanceBoardRowNoGroomController,
  getBoard as getBoardController,
  getCompletedBoard as getCompletedBoardController,
  removeBoardRows as removeBoardRowsController,
  upsertBoardRow as upsertBoardRowController,
} from "./bridge/board-watchdog-controller.js";
import {
  cleanupBranchState as cleanupBranchStateIndex,
  updateBranchIndex as updateBranchIndexState,
} from "./bridge/branch-session-index.js";
import { routeBrowserMessage as routeBrowserMessageController } from "./bridge/adapter-browser-routing-controller.js";
import {
  getVsCodeSelectionState as getVsCodeSelectionStateController,
  getVsCodeWindowStates as getVsCodeWindowStatesController,
  pollVsCodeOpenFileCommands as pollVsCodeOpenFileCommandsController,
  requestVsCodeOpenFile as requestVsCodeOpenFileController,
  resolveVsCodeOpenFileResult as resolveVsCodeOpenFileResultController,
  updateVsCodeSelectionState as updateVsCodeSelectionStateController,
  upsertVsCodeWindowState as upsertVsCodeWindowStateController,
} from "./bridge/browser-transport-controller.js";
import {
  refreshGitInfoPublic as refreshGitInfoPublicController,
  setDiffBaseBranch as setDiffBaseBranchController,
} from "./bridge/session-git-state.js";
import { HISTORY_WINDOW_SECTION_TURN_COUNT, HISTORY_WINDOW_VISIBLE_SECTION_COUNT } from "../shared/history-window.js";
import { trafficStats } from "./traffic-stats.js";
import {
  applyInitialSessionState as applyInitialSessionStateController,
  addTaskEntry as addTaskEntryController,
  clearAttentionAndMarkRead as clearAttentionAndMarkReadController,
  getHerdDiagnostics as getHerdDiagnosticsController,
  markNotificationDone as markNotificationDoneController,
  setSessionClaimedQuest as setSessionClaimedQuestController,
} from "./bridge/session-registry-controller.js";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homedir, tmpdir } from "node:os";

function createMockSocket(data: SocketData) {
  return {
    data,
    send: vi.fn(),
    close: vi.fn(),
    readyState: 1,
  } as any;
}

function makeCliSocket(sessionId: string) {
  return createClaudeSdkTestBackend(sessionId);
}

function makeBrowserSocket(sessionId: string) {
  return createMockSocket({ kind: "browser", sessionId });
}

/** Flush all pending microtasks and setTimeout(0) callbacks so async sendHistorySync and deferred traffic stats complete. */
async function flushAsync() {
  // Flush microtasks (queueMicrotask in traffic stats)
  await Promise.resolve();
  // Flush setTimeout(0) (yieldToEventLoop in sendHistorySync)
  await new Promise((r) => setTimeout(r, 0));
  // One more microtask pass for any traffic stats queued after the yield
  await Promise.resolve();
}

function makeCodexAdapterMock() {
  let onBrowserMessageCb: ((msg: any) => void) | undefined;
  let onSessionMetaCb: ((meta: any) => void) | undefined;
  let onDisconnectCb: (() => void) | undefined;
  let onInitErrorCb: ((error: string) => void) | undefined;
  let onTurnStartFailedCb: ((msg: any) => void) | undefined;
  let onTurnStartedCb: ((turnId: string) => void) | undefined;
  let onTurnSteeredCb: ((turnId: string, pendingInputIds: string[]) => void) | undefined;
  let onTurnSteerFailedCb: ((pendingInputIds: string[]) => void) | undefined;
  let currentTurnId: string | null = null;
  const rollbackTurns = vi.fn(async (_numTurns: number) => {});

  return {
    onBrowserMessage: vi.fn((cb: (msg: any) => void) => {
      onBrowserMessageCb = cb;
    }),
    onSessionMeta: vi.fn((cb: (meta: any) => void) => {
      onSessionMetaCb = cb;
    }),
    onDisconnect: vi.fn((cb: () => void) => {
      onDisconnectCb = cb;
    }),
    onInitError: vi.fn((cb: (error: string) => void) => {
      onInitErrorCb = cb;
    }),
    onTurnStartFailed: vi.fn((cb: (msg: any) => void) => {
      onTurnStartFailedCb = cb;
    }),
    onTurnStarted: vi.fn((cb: (turnId: string) => void) => {
      onTurnStartedCb = cb;
    }),
    onTurnSteered: vi.fn((cb: (turnId: string, pendingInputIds: string[]) => void) => {
      onTurnSteeredCb = cb;
    }),
    onTurnSteerFailed: vi.fn((cb: (pendingInputIds: string[]) => void) => {
      onTurnSteerFailedCb = cb;
    }),
    sendBrowserMessage: vi.fn((_msg?: any) => true),
    rollbackTurns,
    isConnected: vi.fn(() => true),
    disconnect: vi.fn(async () => {}),
    getThreadId: vi.fn(() => "thread-ready"),
    getCurrentTurnId: vi.fn(() => currentTurnId),
    emitBrowserMessage: (msg: any) => onBrowserMessageCb?.(msg),
    emitSessionMeta: (meta: any) => onSessionMetaCb?.(meta),
    emitDisconnect: (turnId?: string | null) => {
      currentTurnId = turnId === undefined ? currentTurnId : turnId;
      onDisconnectCb?.();
    },
    emitInitError: (error: string) => onInitErrorCb?.(error),
    emitTurnStartFailed: (msg: any) => onTurnStartFailedCb?.(msg),
    emitTurnStarted: (turnId: string) => {
      currentTurnId = turnId;
      onTurnStartedCb?.(turnId);
    },
    emitTurnSteered: (turnId: string, pendingInputIds: string[]) => {
      onTurnSteeredCb?.(turnId, pendingInputIds);
    },
    emitTurnSteerFailed: (pendingInputIds: string[]) => {
      onTurnSteerFailedCb?.(pendingInputIds);
    },
  };
}

function emitCodexSessionReady(
  adapter: ReturnType<typeof makeCodexAdapterMock>,
  overrides: Record<string, unknown> = {},
) {
  adapter.emitSessionMeta({
    cliSessionId: "thread-ready",
    model: "gpt-5.3-codex",
    cwd: "/repo",
    ...overrides,
  });
}

function getPendingCodexTurn(session: { pendingCodexTurns?: unknown[] }) {
  return (session.pendingCodexTurns?.[0] ?? null) as any;
}

function getCodexStartPendingInputs(msg: any) {
  expect(msg?.type).toBe("codex_start_pending");
  expect(Array.isArray(msg?.inputs)).toBe(true);
  return msg.inputs as Array<{ content: string }>;
}

function getNotificationTestDeps(bridge: WsBridge) {
  return {
    isHerdedWorkerSession: (session: any) => !!(bridge as any).launcher?.getSession(session.id)?.herdedBy,
    broadcastToBrowsers: (session: any, msg: any) => bridge.broadcastToSession(session.id, msg),
    persistSession: (session: any) => bridge.persistSessionById(session.id),
    emitTakodeEvent: (sessionId: string, type: string, data: Record<string, unknown>) =>
      bridge.emitTakodeEvent(sessionId, type as any, data as any),
    scheduleNotification: () => undefined,
  };
}

function applyClaimedQuest(
  bridge: WsBridge,
  sessionId: string,
  quest: { id: string; title: string; status?: string } | null,
) {
  const session = bridge.getSession(sessionId);
  if (!session) return;
  setSessionClaimedQuestController(session, quest, {
    broadcastToBrowsers: (_session: any, msg: any) => bridge.broadcastToSession(sessionId, msg),
    persistSession: () => bridge.persistSessionById(sessionId),
    getLauncherSessionInfo: (targetSessionId: string) => (bridge as any).launcher?.getSession?.(targetSessionId),
    onSessionNamedByQuest: (targetSessionId: string, title: string) =>
      (bridge as any).onSessionNamedByQuest?.(targetSessionId, title),
  });
}

type TestBridge = WsBridge & {
  setStore(store: SessionStore): void;
  setRecorder(recorder: any): void;
  setTimerManager(timerManager: any): void;
  setImageStore(imageStore: any): void;
  setPushoverNotifier(notifier: any): void;
  setLauncher(launcher: any): void;
  setHerdEventDispatcher(dispatcher: any): void;
  onCLIRelaunchNeededCallback(cb: (sessionId: string) => void): void;
  onPermissionModeChangedCallback(cb: (sessionId: string, newMode: string) => void): void;
  onSessionRelaunchRequestedCallback(cb: (sessionId: string) => void): void;
  onUserMessageCallback(cb: any): void;
  onTurnCompletedCallback(cb: any): void;
  onAgentPausedCallback(cb: any): void;
  applyInitialSessionState(sessionId: string, options: any): void;
  markWorktree(
    sessionId: string,
    repoRoot: string,
    worktreeCwd: string,
    defaultBranch?: string,
    diffBaseBranch?: string,
  ): void;
  getTrafficStatsSnapshot(): any;
  resetTrafficStats(): void;
  setDiffBaseBranch(sessionId: string, branch: string): boolean;
  refreshGitInfoPublic(
    sessionId: string,
    options?: { broadcastUpdate?: boolean; notifyPoller?: boolean; force?: boolean },
  ): Promise<boolean>;
  onSessionArchived(sessionId: string): void;
  onSessionUnarchived(sessionId: string): void;
  getBoard(sessionId: string): any[];
  upsertBoardRow(sessionId: string, row: any): any[] | null;
  removeBoardRows(sessionId: string, questIds: string[]): any[] | null;
  advanceBoardRow(sessionId: string, questId: string): any;
  advanceBoardRowNoGroom(sessionId: string, questId: string): any;
  getCompletedBoard(sessionId: string): any[];
  getCompletedBoardCount(sessionId: string): number;
  getVsCodeSelectionState(): any;
  updateVsCodeSelectionState(nextState: any): boolean;
  getVsCodeWindowStates(): any[];
  upsertVsCodeWindowState(nextState: any): any;
  pollVsCodeOpenFileCommands(sourceId: string, limit?: number): any[];
  resolveVsCodeOpenFileResult(sourceId: string, commandId: string, result: { ok: boolean; error?: string }): boolean;
  requestVsCodeOpenFile(
    target: any,
    options?: { timeoutMs?: number },
  ): Promise<{ sourceId: string; commandId: string }>;
};

function attachBoardFacade(bridge: WsBridge): TestBridge {
  const anyBridge = bridge as any;
  anyBridge.setStore = (store: SessionStore) => {
    bridge.store = store;
  };
  anyBridge.setRecorder = (recorder: any) => {
    bridge.recorder = recorder;
  };
  anyBridge.setTimerManager = (timerManager: any) => {
    bridge.timerManager = timerManager;
  };
  anyBridge.setImageStore = (imageStore: any) => {
    bridge.imageStore = imageStore;
  };
  anyBridge.setPushoverNotifier = (notifier: any) => {
    bridge.pushoverNotifier = notifier;
  };
  anyBridge.setLauncher = (launcher: any) => {
    bridge.launcher = launcher;
  };
  anyBridge.setHerdEventDispatcher = (dispatcher: any) => {
    bridge.herdEventDispatcher = dispatcher;
  };
  anyBridge.onCLIRelaunchNeededCallback = (cb: (sessionId: string) => void) => {
    bridge.onCLIRelaunchNeeded = cb;
  };
  anyBridge.onPermissionModeChangedCallback = (cb: (sessionId: string, newMode: string) => void) => {
    bridge.onPermissionModeChanged = cb;
  };
  anyBridge.onSessionRelaunchRequestedCallback = (cb: (sessionId: string) => void) => {
    bridge.onSessionRelaunchRequested = cb;
  };
  anyBridge.onUserMessageCallback = (cb: any) => {
    bridge.onUserMessage = cb;
  };
  anyBridge.onTurnCompletedCallback = (cb: any) => {
    bridge.onTurnCompleted = cb;
  };
  anyBridge.onAgentPausedCallback = (cb: any) => {
    bridge.onAgentPaused = cb;
  };
  bridge.herdEventDispatcher = new HerdEventDispatcher(
    {
      subscribeTakodeEvents: () => () => {},
      injectUserMessage: () => "no_session",
      getSession: (sessionId: string) => bridge.getSession(sessionId) as any,
    },
    {
      getHerdedSessions: (orchId: string) => bridge.launcher?.getHerdedSessions?.(orchId) ?? [],
      getSession: (sessionId: string) => bridge.launcher?.getSession?.(sessionId),
    },
    {
      requestCliRelaunch: (sessionId: string) => bridge.onCLIRelaunchNeeded?.(sessionId),
      getSessionNum: (sessionId: string) => bridge.launcher?.getSessionNum?.(sessionId),
      getSessionName: (sessionId: string) => bridge.sessionNameGetter?.(sessionId),
      getSessions: () => anyBridge.sessions,
      getLeaderIdleDeps: () => anyBridge.getSessionRegistryDeps(),
    },
  );
  anyBridge.applyInitialSessionState = (sessionId: string, options: any) => {
    const session = bridge.getOrCreateSession(sessionId);
    applyInitialSessionStateController(session as any, options, {
      persistSession: (targetSession) => bridge.persistSessionById((targetSession as any).id),
      prefillSlashCommands: (targetSession) => anyBridge.prefillSlashCommands.call(anyBridge, targetSession),
    });
  };
  anyBridge.markWorktree = (
    sessionId: string,
    repoRoot: string,
    worktreeCwd: string,
    defaultBranch?: string,
    diffBaseBranch?: string,
  ) => {
    anyBridge.applyInitialSessionState(sessionId, {
      cwd: worktreeCwd,
      worktree: { repoRoot, defaultBranch, diffBaseBranch },
    });
  };
  anyBridge.getTrafficStatsSnapshot = () => trafficStats.snapshot();
  anyBridge.resetTrafficStats = () => {
    trafficStats.reset();
  };
  anyBridge.setDiffBaseBranch = (sessionId: string, branch: string) => {
    const session = bridge.getSession(sessionId);
    if (!session) return false;
    setDiffBaseBranchController(session as any, branch, anyBridge.getSessionGitStateDeps());
    return true;
  };
  anyBridge.refreshGitInfoPublic = async (
    sessionId: string,
    options: { broadcastUpdate?: boolean; notifyPoller?: boolean; force?: boolean } = {},
  ) => {
    const session = bridge.getSession(sessionId);
    if (!session) return false;
    await refreshGitInfoPublicController(session as any, anyBridge.getSessionGitStateDeps(), options);
    return true;
  };
  anyBridge.onSessionArchived = (sessionId: string) => {
    cleanupBranchStateIndex(sessionId, {
      branchToSessions: anyBridge.branchToSessions,
      sessionBranches: anyBridge.sessionBranches,
      lastCrossSessionRefreshAt: anyBridge.lastCrossSessionRefreshAt,
    });
  };
  anyBridge.onSessionUnarchived = (sessionId: string) => {
    const session = bridge.getSession(sessionId);
    if (!session) return;
    updateBranchIndexState(session, {
      isArchived: bridge.launcher?.getSession(session.id)?.archived === true,
      branchToSessions: anyBridge.branchToSessions,
      sessionBranches: anyBridge.sessionBranches,
    });
  };
  const workBoardStateDeps = {
    getBoardDispatchableSignature: (session: any, questId: string) =>
      anyBridge.getBoardDispatchableSignature(session.id, questId),
    markNotificationDone: (sessionId: string, notifId: string, done: boolean) => {
      const session = bridge.getSession(sessionId);
      if (!session) return false;
      return markNotificationDoneController(session, notifId, done, {
        broadcastToBrowsers: (_session: any, msg: any) => bridge.broadcastToSession(sessionId, msg),
        persistSession: () => bridge.persistSessionById(sessionId),
      });
    },
    broadcastBoard: (session: any, board: unknown[], completedBoard: unknown[]) =>
      bridge.broadcastToSession(session.id, { type: "board_updated", board, completedBoard } as any),
    persistSession: (session: any) => bridge.persistSessionById(session.id),
  };
  anyBridge.getBoard = (sessionId: string) =>
    bridge.getSession(sessionId) ? getBoardController(bridge.getSession(sessionId)!) : [];
  anyBridge.upsertBoardRow = (sessionId: string, row: any) =>
    bridge.getSession(sessionId)
      ? upsertBoardRowController(bridge.getSession(sessionId)!, row, workBoardStateDeps)
      : null;
  anyBridge.removeBoardRows = (sessionId: string, questIds: string[]) =>
    bridge.getSession(sessionId)
      ? removeBoardRowsController(bridge.getSession(sessionId)!, questIds, workBoardStateDeps)
      : null;
  anyBridge.advanceBoardRow = (sessionId: string, questId: string) =>
    bridge.getSession(sessionId)
      ? advanceBoardRowController(
          bridge.getSession(sessionId)!,
          questId,
          [
            "QUEUED",
            "PLANNING",
            "EXPLORING",
            "IMPLEMENTING",
            "CODE_REVIEWING",
            "MENTAL_SIMULATING",
            "EXECUTING",
            "OUTCOME_REVIEWING",
            "BOOKKEEPING",
            "PORTING",
          ],
          workBoardStateDeps,
        )
      : null;
  anyBridge.advanceBoardRowNoGroom = (sessionId: string, questId: string) =>
    bridge.getSession(sessionId)
      ? advanceBoardRowNoGroomController(bridge.getSession(sessionId)!, questId, workBoardStateDeps)
      : null;
  anyBridge.getCompletedBoard = (sessionId: string) =>
    bridge.getSession(sessionId) ? getCompletedBoardController(bridge.getSession(sessionId)!) : [];
  anyBridge.getCompletedBoardCount = (sessionId: string) => bridge.getSession(sessionId)?.completedBoard.size ?? 0;
  anyBridge.getVsCodeSelectionState = () => getVsCodeSelectionStateController(anyBridge.browserTransportState);
  anyBridge.updateVsCodeSelectionState = (nextState: any) =>
    updateVsCodeSelectionStateController(
      anyBridge.browserTransportState,
      nextState,
      anyBridge.getBrowserTransportDeps(),
    );
  anyBridge.getVsCodeWindowStates = () =>
    getVsCodeWindowStatesController(anyBridge.browserTransportState, anyBridge.getBrowserTransportDeps());
  anyBridge.upsertVsCodeWindowState = (nextState: any) =>
    upsertVsCodeWindowStateController(anyBridge.browserTransportState, nextState);
  anyBridge.pollVsCodeOpenFileCommands = (sourceId: string, limit = 1) =>
    pollVsCodeOpenFileCommandsController(anyBridge.browserTransportState, sourceId, limit);
  anyBridge.resolveVsCodeOpenFileResult = (
    sourceId: string,
    commandId: string,
    result: { ok: boolean; error?: string },
  ) => resolveVsCodeOpenFileResultController(anyBridge.browserTransportState, sourceId, commandId, result);
  anyBridge.requestVsCodeOpenFile = (target: any, options?: { timeoutMs?: number }) =>
    requestVsCodeOpenFileController(
      anyBridge.browserTransportState,
      target,
      anyBridge.getBrowserTransportDeps(),
      options,
    );
  anyBridge.routeBrowserMessage = (session: any, msg: any, ws?: any) =>
    routeBrowserMessageController(session, msg, ws, anyBridge.getBrowserRoutingDeps());
  return bridge as TestBridge;
}

function expectCodexStartPendingTurnLike(
  turn: any,
  expected: {
    firstContent?: string;
    firstContentContaining?: string;
    forbidNativeImageTransport?: boolean;
    status?: string;
    dispatchCount?: number;
    userContent?: string;
    turnId?: string | null;
    turnTarget?: string | null;
  } = {},
) {
  expect(turn).toBeTruthy();
  expect(turn.adapterMsg?.type).toBe("codex_start_pending");
  const inputs = getCodexStartPendingInputs(turn.adapterMsg);
  expect(inputs.length).toBeGreaterThan(0);
  if (expected.firstContent !== undefined) {
    expect(inputs[0]?.content).toBe(expected.firstContent);
  }
  if (expected.firstContentContaining !== undefined) {
    expect(inputs[0]?.content).toContain(expected.firstContentContaining);
  }
  if (expected.forbidNativeImageTransport) {
    expect((inputs[0] as any)?.local_images).toBeUndefined();
  }
  if (expected.status !== undefined) {
    expect(turn.status).toBe(expected.status);
  }
  if (expected.dispatchCount !== undefined) {
    expect(turn.dispatchCount).toBe(expected.dispatchCount);
  }
  if (expected.userContent !== undefined) {
    expect(turn.userContent).toBe(expected.userContent);
  }
  if ("turnId" in expected) {
    expect(turn.turnId).toBe(expected.turnId);
  }
  if ("turnTarget" in expected) {
    expect(turn.turnTarget).toBe(expected.turnTarget);
  }
}

function makeClaudeSdkAdapterMock() {
  let onBrowserMessageCb: ((msg: any) => void) | undefined;
  let onSessionMetaCb: ((meta: any) => void) | undefined;
  let onDisconnectCb: (() => void) | undefined;
  let onInitErrorCb: ((error: string) => void) | undefined;
  let onCompactRequestedCb: (() => void) | undefined;

  return {
    onBrowserMessage: vi.fn((cb: (msg: any) => void) => {
      onBrowserMessageCb = cb;
    }),
    onSessionMeta: vi.fn((cb: (meta: any) => void) => {
      onSessionMetaCb = cb;
    }),
    onDisconnect: vi.fn((cb: () => void) => {
      onDisconnectCb = cb;
    }),
    onInitError: vi.fn((cb: (error: string) => void) => {
      onInitErrorCb = cb;
    }),
    onCompactRequested: vi.fn((cb: () => void) => {
      onCompactRequestedCb = cb;
    }),
    sendBrowserMessage: vi.fn(),
    drainPendingOutgoing: vi.fn((): any[] => []),
    isConnected: vi.fn(() => true),
    disconnect: vi.fn(async () => {}),
    emitBrowserMessage: (msg: any) => onBrowserMessageCb?.(msg),
    emitSessionMeta: (meta: any) => onSessionMetaCb?.(meta),
    emitDisconnect: () => onDisconnectCb?.(),
    emitInitError: (error: string) => onInitErrorCb?.(error),
    emitCompactRequested: () => onCompactRequestedCb?.(),
  };
}

let bridge: TestBridge;
let tempDir: string;
let store: SessionStore;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "bridge-test-"));
  store = new SessionStore(tempDir);
  bridge = attachBoardFacade(new WsBridge());
  bridge.setStore(store);
  bridge.resetTrafficStats();
  mockExecSync.mockReset();
  mockExec.mockReset();
  // Default: mockExec delegates to mockExecSync so tests that set up
  // mockExecSync automatically work for async computeDiffStatsAsync too.
  mockExec.mockImplementation((cmd: string, opts: any, cb?: Function) => {
    const callback = typeof opts === "function" ? opts : cb;
    try {
      const result = mockExecSync(cmd);
      if (callback) callback(null, { stdout: result ?? "", stderr: "" });
    } catch (err) {
      if (callback) callback(err, { stdout: "", stderr: "" });
    }
  });
});

// localDateKey is a private static — access via `any` cast for testing.
// ─── Helper: build a system.init NDJSON string ────────────────────────────────

function makeInitMsg(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    type: "system",
    subtype: "init",
    session_id: "cli-123",
    model: "claude-sonnet-4-5-20250929",
    cwd: "/test",
    tools: ["Bash", "Read"],
    permissionMode: "default",
    claude_code_version: "1.0",
    mcp_servers: [],
    agents: [],
    slash_commands: [],
    skills: [],
    output_style: "normal",
    uuid: "uuid-1",
    apiKeySource: "env",
    ...overrides,
  });
}

describe("search-data-only archived session restore", () => {
  it("restoreFromDisk loads archived sessions with searchDataOnly=true and empty messageHistory", async () => {
    // Persist an archived session with history and search excerpts
    const sid = "archived-sdo-1";
    store.saveSync({
      id: sid,
      state: {
        session_id: sid,
        model: "claude-sonnet-4-5-20250929",
        cwd: "/test",
        tools: [],
        permissionMode: "default",
        claude_code_version: "1.0",
        mcp_servers: [],
        agents: [],
        slash_commands: [],
        skills: [],
        total_cost_usd: 0,
        num_turns: 2,
        context_used_percent: 10,
        is_compacting: false,
        git_branch: "main",
        is_worktree: false,
        is_containerized: false,
        repo_root: "/test",
        git_ahead: 0,
        git_behind: 0,
        total_lines_added: 0,
        total_lines_removed: 0,
      },
      messageHistory: [
        { type: "user_message", content: "hello world", timestamp: 1000, id: "m1" },
        {
          type: "assistant",
          message: {
            id: "a1",
            type: "message",
            role: "assistant",
            model: "claude-sonnet-4-5-20250929",
            content: [{ type: "text", text: "Hi there!" }],
            stop_reason: "end_turn",
            usage: { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
          },
          parent_tool_use_id: null,
          timestamp: 1500,
        },
        { type: "result", data: { type: "result", subtype: "success", uuid: "r1" } },
      ] as any,
      pendingMessages: [],
      pendingPermissions: [],
      archived: true,
      archivedAt: Date.now(),
      taskHistory: [{ title: "Test task", action: "new", timestamp: 1000, triggerMessageId: "m1" }],
      keywords: ["hello"],
      _searchExcerpts: [
        { type: "user_message", content: "hello world", timestamp: 1000, id: "m1" },
        { type: "assistant", content: "Hi there!", timestamp: 1500, id: "a1" },
      ],
    } as any);
    await store.flushAll();

    // Restore into a fresh bridge
    const restored = attachBoardFacade(new WsBridge());
    restored.setStore(store);
    await restored.restoreFromDisk();

    const session = restored.getSession(sid)!;
    expect(session).toBeDefined();
    // Should be search-data-only: empty history but excerpts present
    expect(session.searchDataOnly).toBe(true);
    expect(session.messageHistory).toHaveLength(0);
    expect(session.toolResults.size).toBe(0);
    expect(session.searchExcerpts).toHaveLength(2);
    expect(session.taskHistory).toHaveLength(1);
    expect(session.keywords).toEqual(["hello"]);
  });

  it("saving a restored search-data-only session through the bridge keeps its saved history", async () => {
    // Regression: after a restart, a bridge save of an archived session that was never opened (such as a
    // shared git status refresh) wrote its empty history placeholder over the saved history.
    const sid = "archived-sdo-save";
    const history = [
      { type: "user_message", content: "archived work", timestamp: 1000, id: "m1" },
      { type: "result", data: { type: "result", subtype: "success", uuid: "r1" } },
    ] as any[];
    store.saveSync({
      id: sid,
      state: { session_id: sid, cwd: "/test", git_ahead: 0, git_behind: 0 },
      messageHistory: history,
      pendingMessages: [],
      pendingPermissions: [],
    } as any);
    await store.flushAll();
    await store.setArchived(sid, true);

    // A restart: a new store and bridge restore the archived session without its history.
    const restartedStore = new SessionStore(tempDir);
    const restored = attachBoardFacade(new WsBridge());
    restored.setStore(restartedStore);
    await restored.restoreFromDisk();
    const session = restored.getSession(sid)!;
    expect(session.searchDataOnly).toBe(true);

    session.state.git_ahead = 2;
    restored.persistSessionById(sid);
    restored.persistSessionSync(sid);
    await restartedStore.flushAll();

    const reloaded = await new SessionStore(tempDir).load(sid);
    expect(reloaded!.messageHistory).toEqual(history);
    expect(reloaded!.state.git_ahead).toBe(2);
    expect(reloaded!.archived).toBe(true);
  });

  it("a search-data-only session whose history was loaded saves new work and keeps its archive fields", async () => {
    // Opening (browser subscribe) or unarchiving loads the history first; later saves then keep the old history,
    // add new messages, and keep the archived flag and search excerpts that bridge saves do not carry.
    const sid = "archived-sdo-opened";
    const history = [
      { type: "user_message", content: "archived work", timestamp: 1000, id: "m1" },
      { type: "result", data: { type: "result", subtype: "success", uuid: "r1" } },
    ] as any[];
    store.saveSync({
      id: sid,
      state: { session_id: sid, cwd: "/test" },
      messageHistory: history,
      pendingMessages: [],
      pendingPermissions: [],
    } as any);
    await store.flushAll();
    await store.setArchived(sid, true);

    const restartedStore = new SessionStore(tempDir);
    const restored = attachBoardFacade(new WsBridge());
    restored.setStore(restartedStore);
    await restored.restoreFromDisk();
    await loadFullHistory(restored, sid);
    const session = restored.getSession(sid)!;
    expect(session.searchDataOnly).toBe(false);
    const newMessage = { type: "user_message", content: "new work", timestamp: 2000, id: "m2" } as any;
    session.messageHistory.push(newMessage);
    restored.persistSessionSync(sid);
    await restartedStore.flushAll();

    const reloaded = await new SessionStore(tempDir).load(sid);
    expect(reloaded!.messageHistory).toEqual([...history, newMessage]);
    expect(reloaded!.archived).toBe(true);
    expect(reloaded!._searchExcerpts?.map((excerpt) => excerpt.id)).toEqual(["m1"]);
  });

  it("history readers (takode peek, scan, read) get a search-data-only session's saved history without loading it", async () => {
    // Regression: takode peek/scan/read showed 0 messages for archived sessions after a restart, because their
    // routes read the in-memory placeholder. Agents read many archived sessions, so the history is not kept.
    const sid = "archived-sdo-read";
    const history = [
      { type: "user_message", content: "archived question", timestamp: 1000, id: "m1" },
      { type: "result", data: { type: "result", subtype: "success", uuid: "r1" } },
    ] as any[];
    store.saveSync({
      id: sid,
      state: { session_id: sid, cwd: "/test" },
      messageHistory: history,
      toolResults: [["tool-1", { content: "full output", is_error: false, timestamp: 1 }]],
      pendingMessages: [],
      pendingPermissions: [],
    } as any);
    await store.flushAll();
    await store.setArchived(sid, true);

    const restored = attachBoardFacade(new WsBridge());
    restored.setStore(new SessionStore(tempDir));
    await restored.restoreFromDisk();

    const readable = await readSessionHistory(restored, sid);
    expect(readable!.messageHistory).toEqual(history);
    expect(readable!.toolResults.get("tool-1")?.content).toBe("full output");
    const session = restored.getSession(sid)!;
    expect(session.searchDataOnly).toBe(true);
    expect(session.messageHistory).toEqual([]);

    // A loaded session is read as it is in memory; an unknown one has no history.
    expect(await readSessionHistory(restored, "no-such-session")).toBeNull();
    session.searchDataOnly = false;
    expect(await readSessionHistory(restored, sid)).toBe(session);
  });

  // The saved history is damaged. Failing without being caught ended the whole server; now the browser is told,
  // is shown no history, nothing is saved, and opening the session again shows it once the file is whole.
  it("tells the browser when a session's history cannot be loaded, and loads it on a later open", async () => {
    const sid = "archived-damaged";
    const history = [
      { type: "user_message", content: "hello", timestamp: 1000, id: "m1" },
      { type: "result", data: { type: "result", subtype: "success", uuid: "r1" } },
    ];
    await store.saveImmediate({
      id: sid,
      state: { session_id: sid, backend_type: "claude-sdk", cwd: "/test" },
      messageHistory: history,
      pendingMessages: [],
      pendingPermissions: [],
      archived: true,
      _searchExcerpts: [{ type: "user_message", content: "hello", timestamp: 1000, id: "m1" }],
    } as any);
    const log = join(store.directory, `${sid}.history.jsonl`);
    const whole = readFileSync(log);
    writeFileSync(log, "");

    const restored = attachBoardFacade(new WsBridge());
    restored.setStore(store);
    await restored.restoreFromDisk();
    const session = restored.getSession(sid)!;
    const open = async () => {
      const browser = makeBrowserSocket(sid);
      restored.handleBrowserOpen(browser, sid);
      await restored.handleBrowserMessage(
        browser,
        JSON.stringify({
          type: "session_subscribe",
          last_seq: 0,
          history_window_section_turn_count: HISTORY_WINDOW_SECTION_TURN_COUNT,
          history_window_visible_section_count: HISTORY_WINDOW_VISIBLE_SECTION_COUNT,
        }),
      );
      return browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    };

    const refused = await open();
    expect(refused.find((message: any) => message.type === "error")?.message).toContain(
      "could not read this session's history",
    );
    expect(refused.find((message: any) => message.type === "history_window_sync")?.messages ?? []).toEqual([]);
    expect(session.searchDataOnly).toBe(true);
    await store.flushAll();
    expect(readFileSync(log, "utf-8")).toBe("");

    writeFileSync(log, whole);
    const shown = await open();
    expect(shown.find((message: any) => message.type === "history_window_sync")?.messages).toHaveLength(2);
    expect(session.messageHistory).toEqual(history);
  });

  it("lazy-loads full history on session_subscribe for search-data-only sessions", async () => {
    // Persist an archived session with a completed turn
    const sid = "archived-lazy-1";
    store.saveSync({
      id: sid,
      state: {
        session_id: sid,
        model: "claude-sonnet-4-5-20250929",
        cwd: "/test",
        tools: [],
        permissionMode: "default",
        claude_code_version: "1.0",
        mcp_servers: [],
        agents: [],
        slash_commands: [],
        skills: [],
        total_cost_usd: 0,
        num_turns: 1,
        context_used_percent: 5,
        is_compacting: false,
        git_branch: "main",
        is_worktree: false,
        is_containerized: false,
        repo_root: "/test",
        git_ahead: 0,
        git_behind: 0,
        total_lines_added: 0,
        total_lines_removed: 0,
      },
      messageHistory: [
        { type: "user_message", content: "test lazy load", timestamp: 1000, id: "m1" },
        {
          type: "assistant",
          message: {
            id: "a1",
            type: "message",
            role: "assistant",
            model: "claude-sonnet-4-5-20250929",
            content: [{ type: "text", text: "Lazy loaded response" }],
            stop_reason: "end_turn",
            usage: { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
          },
          parent_tool_use_id: null,
          timestamp: 1500,
        },
        { type: "result", data: { type: "result", subtype: "success", uuid: "r1" } },
      ] as any,
      pendingMessages: [],
      pendingPermissions: [],
      archived: true,
      archivedAt: Date.now(),
      _searchExcerpts: [
        { type: "user_message", content: "test lazy load", timestamp: 1000, id: "m1" },
        { type: "assistant", content: "Lazy loaded response", timestamp: 1500, id: "a1" },
      ],
    } as any);
    await store.flushAll();

    // Restore (search-data-only)
    const restored = attachBoardFacade(new WsBridge());
    restored.setStore(store);
    await restored.restoreFromDisk();

    const session = restored.getSession(sid)!;
    expect(session.searchDataOnly).toBe(true);
    expect(session.messageHistory).toHaveLength(0);

    // Connect browser and subscribe with the same history-window fields sent by
    // the frontend on a cold archived-session route open.
    const browser = makeBrowserSocket(sid);
    restored.handleBrowserOpen(browser, sid);
    browser.send.mockClear();
    await restored.handleBrowserMessage(
      browser,
      JSON.stringify({
        type: "session_subscribe",
        last_seq: 0,
        known_frozen_count: 0,
        history_window_section_turn_count: HISTORY_WINDOW_SECTION_TURN_COUNT,
        history_window_visible_section_count: HISTORY_WINDOW_VISIBLE_SECTION_COUNT,
      }),
    );

    // Session should now have full history loaded
    expect(session.searchDataOnly).toBe(false);
    expect(session.messageHistory.length).toBeGreaterThanOrEqual(3);

    // Browser should have received a bounded history window with the messages.
    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    const historySync = calls.find((c: any) => c.type === "history_window_sync");
    expect(historySync).toBeDefined();
    const allMessages = historySync.messages || [];
    expect(allMessages.length).toBeGreaterThanOrEqual(3);
    expect(allMessages.some((m: any) => m.type === "user_message" && m.content === "test lazy load")).toBe(true);
    expect(allMessages.some((m: any) => m.type === "assistant")).toBe(true);
    expect(calls.some((c: any) => c.type === "state_snapshot")).toBe(true);
  });

  it("refreshes leader-tab current quest state when restored leader and worker sessions finish lazy loading", async () => {
    // Restored archived sessions retain board and claim metadata while search-only. The two quests below
    // verify that leader rows and exact worker claims each become projection-authoritative after lazy load.
    const restoredLeaderId = "archived-current-leader";
    const restoredWorkerId = "archived-current-worker";
    const baseState = {
      model: "claude-sonnet-4-5-20250929",
      cwd: "/test",
      tools: [],
      permissionMode: "default",
      claude_code_version: "1.0",
      mcp_servers: [],
      agents: [],
      slash_commands: [],
      skills: [],
      total_cost_usd: 0,
      num_turns: 1,
      context_used_percent: 5,
      is_compacting: false,
      git_branch: "main",
      is_worktree: false,
      is_containerized: false,
      repo_root: "/test",
      git_ahead: 0,
      git_behind: 0,
      total_lines_added: 0,
      total_lines_removed: 0,
    };

    store.saveSync({
      id: restoredLeaderId,
      state: {
        ...baseState,
        session_id: restoredLeaderId,
        isOrchestrator: true,
      },
      messageHistory: [{ type: "user_message", content: "restored leader", timestamp: 1000, id: "leader-m1" }],
      pendingMessages: [],
      pendingPermissions: [],
      board: [
        {
          questId: "q-7001",
          title: "Restored leader-only run",
          status: "WORKING",
          createdAt: 100,
          updatedAt: 100,
        },
        {
          questId: "q-7002",
          title: "Older exact-claim run",
          status: "WORKING",
          worker: restoredWorkerId,
          workerNum: 2583,
          createdAt: 100,
          updatedAt: 100,
        },
      ],
      archived: true,
      archivedAt: Date.now(),
      _searchExcerpts: [{ type: "user_message", content: "restored leader", timestamp: 1000, id: "leader-m1" }],
    } as any);
    store.saveSync({
      id: restoredWorkerId,
      state: {
        ...baseState,
        session_id: restoredWorkerId,
        claimedQuestId: "q-7002",
        claimedQuestStatus: "in_progress",
        claimedQuestLeaderSessionId: restoredLeaderId,
      },
      messageHistory: [{ type: "user_message", content: "restored worker", timestamp: 1000, id: "worker-m1" }],
      pendingMessages: [],
      pendingPermissions: [],
      archived: true,
      archivedAt: Date.now(),
      _searchExcerpts: [{ type: "user_message", content: "restored worker", timestamp: 1000, id: "worker-m1" }],
    } as any);
    await store.flushAll();

    const restored = attachBoardFacade(new WsBridge());
    restored.setStore(store);
    await restored.restoreFromDisk();

    const restoredLeader = restored.getSession(restoredLeaderId)!;
    const restoredWorker = restored.getSession(restoredWorkerId)!;
    expect(restoredLeader.searchDataOnly).toBe(true);
    expect(restoredWorker.searchDataOnly).toBe(true);

    const observer = restored.getOrCreateSession("leader-observer");
    observer.state.isOrchestrator = true;
    observer.state.leaderOpenThreadTabs = {
      version: 1,
      orderedOpenThreadKeys: ["q-7001", "q-7002"],
      closedThreadTombstones: [],
      updatedAt: 10,
    };
    const competingLeader = restored.getOrCreateSession("leader-competing");
    competingLeader.state.isOrchestrator = true;
    competingLeader.board.set("q-7002", {
      questId: "q-7002",
      title: "Newer unclaimed run",
      status: "WORKING",
      worker: "other-worker",
      workerNum: 999,
      createdAt: 300,
      updatedAt: 300,
    });

    const observerBrowser = makeBrowserSocket(observer.id);
    restored.handleBrowserOpen(observerBrowser, observer.id);
    observerBrowser.send.mockClear();
    await restored.handleBrowserMessage(
      observerBrowser,
      JSON.stringify({
        type: "session_subscribe",
        last_seq: 0,
        history_window_section_turn_count: HISTORY_WINDOW_SECTION_TURN_COUNT,
        history_window_visible_section_count: HISTORY_WINDOW_VISIBLE_SECTION_COUNT,
        synced_projection_subscriptions: [{ projection: "leader-thread-tabs", key: observer.id }],
      }),
    );

    const projectionMessages = (type = "synced_projection_update") =>
      observerBrowser.send.mock.calls
        .map(([arg]: [string]) => JSON.parse(arg))
        .filter((message: any) => message.type === type && message.projection === "leader-thread-tabs");
    expect(projectionMessages("synced_projection_snapshot")).toEqual([
      expect.objectContaining({
        value: expect.objectContaining({
          tabs: [
            expect.objectContaining({ threadKey: "q-7001", sourceLeaderSessionId: null }),
            expect.objectContaining({
              threadKey: "q-7002",
              sourceLeaderSessionId: competingLeader.id,
              workerSessionId: "other-worker",
            }),
          ],
        }),
      }),
    ]);
    observerBrowser.send.mockClear();

    const projectionController = restored.getSyncedProjectionController();
    const invalidateSession = vi.spyOn(projectionController, "invalidateSession");
    const restoredLeaderBrowser = makeBrowserSocket(restoredLeaderId);
    restored.handleBrowserOpen(restoredLeaderBrowser, restoredLeaderId);
    invalidateSession.mockClear();
    await restored.handleBrowserMessage(
      restoredLeaderBrowser,
      JSON.stringify({
        type: "session_subscribe",
        last_seq: 0,
        history_window_section_turn_count: HISTORY_WINDOW_SECTION_TURN_COUNT,
        history_window_visible_section_count: HISTORY_WINDOW_VISIBLE_SECTION_COUNT,
        synced_projection_subscriptions: [{ projection: "leader-thread-tabs", key: restoredLeaderId }],
      }),
    );
    await projectionController.flushForTest();

    const restoredLeaderMessages = restoredLeaderBrowser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    expect(
      restoredLeaderMessages.filter((message: any) => message.type === "synced_projection_subscriptions_ack").at(-1),
    ).toMatchObject({
      all_accepted: true,
      complete: true,
    });
    expect(restoredLeaderMessages).toContainEqual(
      expect.objectContaining({
        type: "synced_projection_snapshot",
        projection: "leader-thread-tabs",
        key: restoredLeaderId,
      }),
    );
    expect(invalidateSession).toHaveBeenCalledWith(restoredLeader);
    expect(projectionMessages()).toEqual([
      expect.objectContaining({
        key: observer.id,
        patch: {
          t: {
            "q-7001": expect.objectContaining({
              threadKey: "q-7001",
              sourceLeaderSessionId: restoredLeaderId,
              title: "Restored leader-only run",
            }),
          },
        },
      }),
    ]);
    observerBrowser.send.mockClear();

    const restoredWorkerBrowser = makeBrowserSocket(restoredWorkerId);
    restored.handleBrowserOpen(restoredWorkerBrowser, restoredWorkerId);
    invalidateSession.mockClear();
    await restored.handleBrowserMessage(
      restoredWorkerBrowser,
      JSON.stringify({
        type: "session_subscribe",
        last_seq: 0,
        history_window_section_turn_count: HISTORY_WINDOW_SECTION_TURN_COUNT,
        history_window_visible_section_count: HISTORY_WINDOW_VISIBLE_SECTION_COUNT,
      }),
    );
    await projectionController.flushForTest();

    expect(invalidateSession).toHaveBeenCalledWith(restoredWorker);
    expect(projectionMessages()).toEqual([
      expect.objectContaining({
        key: observer.id,
        patch: {
          t: {
            "q-7002": expect.objectContaining({
              threadKey: "q-7002",
              sourceLeaderSessionId: restoredLeaderId,
              workerSessionId: restoredWorkerId,
              workerSessionNum: 2583,
              title: "Older exact-claim run",
            }),
          },
        },
      }),
    ]);
  });

  it("search docs use searchExcerpts from restored search-data-only sessions", async () => {
    // Verify that the bridge session has the right shape for search doc assembly
    const sid = "archived-search-1";
    store.saveSync({
      id: sid,
      state: {
        session_id: sid,
        model: "claude-sonnet-4-5-20250929",
        cwd: "/test",
        tools: [],
        permissionMode: "default",
        claude_code_version: "1.0",
        mcp_servers: [],
        agents: [],
        slash_commands: [],
        skills: [],
        total_cost_usd: 0,
        num_turns: 1,
        context_used_percent: 5,
        is_compacting: false,
        git_branch: "feature-branch",
        is_worktree: false,
        is_containerized: false,
        repo_root: "/test",
        git_ahead: 0,
        git_behind: 0,
        total_lines_added: 0,
        total_lines_removed: 0,
      },
      messageHistory: [
        { type: "user_message", content: "unique searchable content xyz123", timestamp: 1000, id: "m1" },
        { type: "result", data: { type: "result", subtype: "success", uuid: "r1" } },
      ] as any,
      pendingMessages: [],
      pendingPermissions: [],
      archived: true,
      archivedAt: Date.now(),
      _searchExcerpts: [
        { type: "user_message", content: "unique searchable content xyz123", timestamp: 1000, id: "m1" },
      ],
      taskHistory: [{ title: "Search test task", action: "new", timestamp: 1000, triggerMessageId: "m1" }],
      keywords: ["xyz123"],
    } as any);
    await store.flushAll();

    // Restore
    const restored = attachBoardFacade(new WsBridge());
    restored.setStore(store);
    await restored.restoreFromDisk();

    const session = restored.getSession(sid)!;

    // Simulate the search doc assembly that routes/sessions.ts does
    const { searchSessionDocuments } = await import("./session-search.js");
    const doc = {
      sessionId: sid,
      archived: true,
      createdAt: Date.now(),
      name: "",
      taskHistory: session.taskHistory,
      keywords: session.keywords,
      gitBranch: session.state.git_branch,
      cwd: session.state.cwd,
      repoRoot: session.state.repo_root,
      messageHistory: session.messageHistory, // empty for search-data-only
      searchExcerpts: session.searchExcerpts, // should be populated
    };

    const result = searchSessionDocuments([doc], { query: "xyz123" });
    expect(result.totalMatches).toBe(1);
    // Should match via excerpts (user_message) since messageHistory is empty
    expect(result.results[0].matchedField).toBe("keyword"); // keyword match scores higher (880) than excerpt (500)

    // Verify it also works via excerpt when searching for content not in keywords
    const result2 = searchSessionDocuments([doc], { query: "unique searchable" });
    expect(result2.totalMatches).toBe(1);
    expect(result2.results[0].matchedField).toBe("user_message");
    expect(result2.results[0].messageMatch?.snippet).toContain("unique searchable");
  });
});
