import { vi } from "vitest";

const mockExecSync = vi.hoisted(() => vi.fn());
const mockExec = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ execSync: mockExecSync, exec: mockExec }));
vi.mock("node:crypto", () => ({ randomUUID: () => "test-uuid" }));

import { WsBridge, type SocketData } from "./ws-bridge.js";
import { createClaudeSdkTestBackend } from "./claude-sdk-test-helpers.js";
import { GIT_STATUS_AUTO_REFRESH_STALE_MS } from "../shared/git-status-freshness.js";
import { SessionStore } from "./session-store.js";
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
  refreshGitInfo as refreshGitInfoController,
  refreshGitInfoPublic as refreshGitInfoPublicController,
  setDiffBaseBranch as setDiffBaseBranchController,
} from "./bridge/session-git-state.js";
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

describe("Diff stats computation", () => {
  it("computeDiffStats: uses merge-base anchor for worktree branch refs", async () => {
    bridge.markWorktree("s1", "/repo", "/tmp/wt", "main");
    const session = bridge.getSession("s1")!;
    session.state.cwd = "/tmp/wt";
    (session as any).claudeSdkAdapter = { isConnected: () => true, sendBrowserMessage: vi.fn(() => true) };

    mockExecSync.mockImplementation((cmd: string) => {
      if (cmd.includes("--abbrev-ref HEAD")) return "feat-wt-1234\n";
      if (cmd.includes("rev-parse HEAD")) return "head-sha-1\n";
      if (cmd.includes("--git-dir")) return "/repo/.git/worktrees/feat-wt-1234\n";
      if (cmd.includes("--git-common-dir")) return "/repo/.git\n";
      if (cmd.includes("--left-right --count")) return "0\t2\n";
      if (cmd.includes("merge-base jiayi HEAD")) return "wt-anchor-sha\n";
      if (cmd.includes("diff --numstat wt-anchor-sha")) return "7\t2\tsrc/file.ts\n";
      return "";
    });

    bridge.setDiffBaseBranch("s1", "jiayi");

    await vi.waitFor(() => {
      expect(session.state.total_lines_added).toBe(7);
      expect(session.state.total_lines_removed).toBe(2);
    });
  });

  it("computeDiffStats: compares directly to selected commit SHA in worktree mode", async () => {
    bridge.markWorktree("s1", "/repo", "/tmp/wt", "main");
    const session = bridge.getSession("s1")!;
    session.state.cwd = "/tmp/wt";
    session.state.diff_base_branch = "abcdef1234567";
    session.diffStatsDirty = true;
    (session as any).claudeSdkAdapter = { isConnected: () => true, sendBrowserMessage: vi.fn(() => true) };

    mockExecSync.mockImplementation((cmd: string) => {
      if (cmd.includes("diff --numstat abcdef1234567")) return "9\t4\tsrc/file.ts\n";
      if (cmd.includes("merge-base --is-ancestor")) return "";
      if (cmd.includes("merge-base abcdef1234567 HEAD")) throw new Error("should not use merge-base for commit refs");
      return "";
    });

    bridge.recomputeDiffIfDirty(session);

    await vi.waitFor(() => {
      expect(session.state.total_lines_added).toBe(9);
      expect(session.state.total_lines_removed).toBe(4);
    });
  });

  it("computeDiffStats: uses diff_base_start_sha for worktree sessions", async () => {
    mockExecSync.mockImplementation((cmd: string) => {
      if (cmd.includes("diff --numstat base-start-sha")) return "4\t1\tsrc/app.ts\n2\t0\tsrc/util.ts\n";
      if (cmd.includes("merge-base")) throw new Error("should not call merge-base for anchored worktree diff");
      return "";
    });

    bridge.markWorktree("s1", "/repo", "/tmp/wt", "jiayi");
    const session = bridge.getSession("s1")!;
    session.state.cwd = "/tmp/wt";
    session.state.diff_base_start_sha = "base-start-sha";
    session.state.git_ahead = 2;
    session.diffStatsDirty = true;
    (session as any).claudeSdkAdapter = { isConnected: () => true, sendBrowserMessage: vi.fn(() => true) };

    bridge.recomputeDiffIfDirty(session);

    await vi.waitFor(() => {
      expect(session.state.total_lines_added).toBe(6);
      expect(session.state.total_lines_removed).toBe(1);
    });
  });

  it("re-anchors worktree diff base to merge-base after base ref changes", async () => {
    mockExecSync.mockImplementation((cmd: string) => {
      if (cmd.includes("--abbrev-ref HEAD")) return "feat/rebased\n";
      if (cmd.includes("rev-parse HEAD")) return "new-head-sha\n";
      if (cmd.includes("--git-dir")) return "/repo/.git/worktrees/feat-rebased\n";
      if (cmd.includes("--git-common-dir")) return "/repo/.git\n";
      if (cmd.includes("--left-right --count")) return "0\t1\n";
      if (cmd.includes("merge-base jiayi HEAD")) return "rebased-anchor-sha\n";
      if (cmd.includes("diff --numstat rebased-anchor-sha")) return "3\t1\tsrc/rebased.ts\n";
      return "";
    });

    bridge.markWorktree("s1", "/repo", "/tmp/wt", "jiayi");
    const session = bridge.getSession("s1")!;
    session.state.cwd = "/tmp/wt";
    session.state.git_head_sha = "old-head-sha";
    session.state.diff_base_start_sha = "old-anchor-sha";
    session.diffStatsDirty = true;
    (session as any).claudeSdkAdapter = { isConnected: () => true, sendBrowserMessage: vi.fn(() => true) };

    bridge.setDiffBaseBranch("s1", "jiayi");

    await vi.waitFor(() => {
      expect(session.state.diff_base_start_sha).toBe("rebased-anchor-sha");
      expect(session.state.total_lines_added).toBe(3);
      expect(session.state.total_lines_removed).toBe(1);
    });
  });

  it("computeDiffStats: parses git diff --numstat output correctly", async () => {
    // Set up a session with diff_base_branch and tracked files
    mockExecSync.mockImplementation((cmd: string) => {
      if (cmd.includes("merge-base")) return "abc123\n";
      if (cmd.includes("diff --numstat")) return "10\t3\tfile1.ts\n5\t2\tfile2.ts\n-\t-\timage.png\n";
      return "";
    });

    bridge.markWorktree("s1", "/repo", "/tmp/wt", "main");
    const session = bridge.getSession("s1")!;

    // Set cwd so computeDiffStats can run
    session.state.cwd = "/tmp/wt";
    // Ensure the session has a CLI socket so recomputeDiffIfDirty doesn't skip
    (session as any).claudeSdkAdapter = { isConnected: () => true, sendBrowserMessage: vi.fn(() => true) };

    // Use setDiffBaseBranch which triggers computeDiff
    mockExecSync.mockImplementation((cmd: string) => {
      if (cmd.includes("--abbrev-ref HEAD")) return "feat-wt-1234\n";
      if (cmd.includes("--git-dir")) return "/repo/.git/worktrees/feat-wt-1234\n";
      if (cmd.includes("--git-common-dir")) return "/repo/.git\n";
      if (cmd.includes("--left-right --count")) return "0\t2\n";
      if (cmd.includes("merge-base")) return "abc123\n";
      if (cmd.includes("diff --numstat")) return "10\t3\tfile1.ts\n5\t2\tfile2.ts\n-\t-\timage.png\n";
      return "";
    });

    bridge.setDiffBaseBranch("s1", "develop");

    // Async diff computation needs a tick to resolve
    await vi.waitFor(() => {
      expect(session.state.total_lines_added).toBe(15);
      expect(session.state.total_lines_removed).toBe(5);
    });
  });

  it("computeDiffStats: handles empty diff gracefully", () => {
    mockExecSync.mockImplementation((cmd: string) => {
      if (cmd.includes("--abbrev-ref HEAD")) return "main\n";
      if (cmd.includes("--git-dir")) return ".git\n";
      if (cmd.includes("--show-toplevel")) return "/repo\n";
      if (cmd.includes("--left-right --count")) return "0\t0\n";
      if (cmd.includes("merge-base")) return "abc123\n";
      if (cmd.includes("diff --numstat")) return "\n";
      return "";
    });

    bridge.markWorktree("s1", "/repo", "/tmp/wt", "main");
    const session = bridge.getSession("s1")!;
    session.state.cwd = "/tmp/wt";

    bridge.setDiffBaseBranch("s1", "main");

    expect(session.state.total_lines_added).toBe(0);
    expect(session.state.total_lines_removed).toBe(0);
  });

  it("computeDiffStats: uses merge-base for non-worktree sessions with non-default-main bases", async () => {
    // Non-worktree default-main line stats are skipped, but explicit non-main
    // bases should still diff against merge-base rather than the raw branch ref.
    const mergeBaseCalls: string[] = [];
    const diffCalls: string[] = [];
    mockExecSync.mockImplementation((cmd: string) => {
      if (cmd.includes("diff --numstat")) {
        diffCalls.push(cmd);
        // Only return stats when diffing against the merge-base SHA (not raw branch ref)
        if (cmd.includes("abc999def")) return "5\t2\tchanged.ts\n";
        // If the raw branch ref slips through, return inflated stats (the bug)
        return "100\t50\tremote-changes.ts\n5\t2\tchanged.ts\n";
      }
      if (cmd.includes("merge-base")) {
        mergeBaseCalls.push(cmd);
        return "abc999def\n";
      }
      return "";
    });

    const session = bridge.getOrCreateSession("s1");
    session.state.cwd = "/repo";
    session.state.diff_base_branch = "origin/feature-base";
    session.state.is_worktree = false;
    session.diffStatsDirty = true;
    (session as any).claudeSdkAdapter = { isConnected: () => true, sendBrowserMessage: vi.fn(() => true) };

    bridge.recomputeDiffIfDirty(session);

    await vi.waitFor(() => {
      expect(session.state.total_lines_added).toBe(5);
      expect(session.state.total_lines_removed).toBe(2);
    });

    // Verify merge-base was called with the branch ref
    expect(mergeBaseCalls).toHaveLength(1);
    expect(mergeBaseCalls[0]).toContain("origin/feature-base");
    // Verify diff was called with the merge-base SHA, not the raw branch ref
    expect(diffCalls).toHaveLength(1);
    expect(diffCalls[0]).toContain("abc999def");
    expect(diffCalls[0]).not.toContain("origin/feature-base");
  });

  it("recomputeDiffIfDirty: skips when flag is clean, recomputes when dirty", async () => {
    // Session with diff base set up so computeDiffStatsAsync can run
    mockExecSync.mockImplementation((cmd: string) => {
      if (cmd.includes("--abbrev-ref HEAD")) return "main-wt-1\n";
      if (cmd.includes("--git-dir")) return "/repo/.git/worktrees/main-wt-1\n";
      if (cmd.includes("--git-common-dir")) return "/repo/.git\n";
      if (cmd.includes("--show-toplevel")) return "/repo\n";
      if (cmd.includes("--left-right --count")) return "0\t1\n";
      if (cmd.includes("merge-base")) return "abc123\n";
      if (cmd.includes("diff --numstat")) return "10\t3\tfile.ts\n";
      return "";
    });

    bridge.markWorktree("s1", "/repo", "/tmp/wt", "main");
    const session = bridge.getSession("s1")!;
    session.state.cwd = "/tmp/wt";
    session.state.git_ahead = 1;
    // Ensure the session has a CLI socket so refreshGitInfo/recomputeDiffIfDirty don't skip
    (session as any).claudeSdkAdapter = { isConnected: () => true, sendBrowserMessage: vi.fn(() => true) };
    const browserWs = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(browserWs, "s1");

    // Dirty by default — recompute should run
    expect(session.diffStatsDirty).toBe(true);
    bridge.recomputeDiffIfDirty(session);
    await vi.waitFor(() => {
      expect(session.state.total_lines_added).toBe(10);
      expect(session.state.total_lines_removed).toBe(3);
    });
    // Flag cleared after successful computation
    expect(session.diffStatsDirty).toBe(false);

    // Change mock — but flag is clean, so recompute should be skipped
    mockExecSync.mockImplementation((cmd: string) => {
      if (cmd.includes("merge-base")) return "abc123\n";
      if (cmd.includes("diff --numstat")) return "99\t88\tfile.ts\n";
      return "";
    });

    bridge.recomputeDiffIfDirty(session);
    // Give it a tick — values should NOT change since flag is clean
    await new Promise((r) => setTimeout(r, 50));
    expect(session.state.total_lines_added).toBe(10); // unchanged

    // Mark dirty again — recompute should pick up new values
    session.diffStatsDirty = true;
    bridge.recomputeDiffIfDirty(session);
    await vi.waitFor(() => {
      expect(session.state.total_lines_added).toBe(99);
      expect(session.state.total_lines_removed).toBe(88);
    });
    expect(session.diffStatsDirty).toBe(false);
  });

  it("recomputes dirty diff stats when CLI reconnects after browser-open skip", async () => {
    mockExecSync.mockImplementation((cmd: string) => {
      if (cmd.includes("--abbrev-ref HEAD")) return "feat/reconnect\n";
      if (cmd.includes("--git-dir")) return ".git\n";
      if (cmd.includes("--show-toplevel")) return "/repo\n";
      if (cmd.includes("--left-right --count")) return "0\t3\n";
      if (cmd.includes("merge-base")) return "abc123\n";
      if (cmd.includes("diff --numstat")) return "6\t2\tsrc/app.ts\n";
      return "";
    });

    const session = bridge.getOrCreateSession("s1");
    session.state.cwd = "/repo";
    session.state.diff_base_branch = "feature-base";
    session.state.total_lines_added = 0;
    session.state.total_lines_removed = 0;
    session.diffStatsDirty = true;

    const browser = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(browser, "s1");

    // No backend yet, so the browser-open recompute path is skipped.
    expect(session.state.total_lines_added).toBe(0);
    expect(session.diffStatsDirty).toBe(true);

    const cli = makeCliSocket("s1");
    cli.attach(bridge);

    await vi.waitFor(() => {
      expect(session.state.total_lines_added).toBe(6);
      expect(session.state.total_lines_removed).toBe(2);
    });
    expect(session.diffStatsDirty).toBe(false);
  });

  it("recomputes diff stats on browser open for disconnected worktree sessions", async () => {
    mockExecSync.mockImplementation((cmd: string) => {
      if (cmd.includes("--abbrev-ref HEAD")) return "jiayi-wt-1\n";
      if (cmd.includes("--git-dir")) return "/repo/.git/worktrees/jiayi-wt-1\n";
      if (cmd.includes("--show-toplevel")) return "/repo\n";
      if (cmd.includes("rev-parse HEAD")) return "new-head-sha\n";
      if (cmd.includes("--left-right --count")) return "0\t0\n";
      if (cmd.includes("merge-base")) return "new-head-sha\n";
      if (cmd.includes("diff --numstat")) return "\n";
      return "";
    });

    bridge.markWorktree("s1", "/repo", "/tmp/wt", "jiayi");
    const session = bridge.getSession("s1")!;
    session.state.cwd = "/tmp/wt";
    session.state.diff_base_start_sha = "old-anchor-sha";
    session.state.git_head_sha = "old-head-sha";
    session.diffStatsDirty = true;

    const browser = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(browser, "s1");

    await vi.waitFor(() => {
      expect(session.state.diff_base_start_sha).toBe("new-head-sha");
      expect(session.state.total_lines_added).toBe(0);
      expect(session.state.total_lines_removed).toBe(0);
    });
    expect(session.diffStatsDirty).toBe(false);
  });

  it("refreshWorktreeGitStateForSnapshot forces a clean diff recompute after external reset", async () => {
    mockExecSync.mockImplementation((cmd: string) => {
      if (cmd.includes("--abbrev-ref HEAD")) return "jiayi-wt-1\n";
      if (cmd.includes("--git-dir")) return "/repo/.git/worktrees/jiayi-wt-1\n";
      if (cmd.includes("--show-toplevel")) return "/repo\n";
      if (cmd.includes("rev-parse HEAD")) return "same-head-sha\n";
      if (cmd.includes("--left-right --count")) return "0\t0\n";
      if (cmd.includes("merge-base")) return "same-head-sha\n";
      if (cmd.includes("diff --numstat")) return "\n";
      return "";
    });

    bridge.markWorktree("s1", "/repo", "/tmp/wt", "jiayi");
    const session = bridge.getSession("s1")!;
    session.state.cwd = "/tmp/wt";
    session.state.git_head_sha = "same-head-sha";
    session.state.diff_base_start_sha = "same-head-sha";
    session.state.total_lines_added = 777;
    session.state.total_lines_removed = 55;
    session.diffStatsDirty = false;

    const browser = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(browser, "s1");
    (browser.send as any).mockClear();

    await bridge.refreshWorktreeGitStateForSnapshot("s1", { broadcastUpdate: true });

    expect(session.state.total_lines_added).toBe(0);
    expect(session.state.total_lines_removed).toBe(0);
    expect(session.diffStatsDirty).toBe(false);
    expect(
      (browser.send as any).mock.calls.some(([raw]: [string]) => {
        const msg = JSON.parse(raw);
        return (
          msg.type === "session_update" &&
          msg.session?.total_lines_added === 0 &&
          msg.session?.total_lines_removed === 0
        );
      }),
    ).toBe(true);
  });

  it("refreshWorktreeGitStateForSnapshot clears worktree diff totals when the session is not ahead", async () => {
    mockExecSync.mockImplementation((cmd: string) => {
      if (cmd.includes("--abbrev-ref HEAD")) return "jiayi-wt-1\n";
      if (cmd.includes("--git-dir")) return "/repo/.git/worktrees/jiayi-wt-1\n";
      if (cmd.includes("--show-toplevel")) return "/repo\n";
      if (cmd.includes("rev-parse HEAD")) return "same-head-sha\n";
      if (cmd.includes("--left-right --count")) return "2\t0\n";
      if (cmd.includes("merge-base")) return "same-head-sha\n";
      if (cmd.includes("diff --numstat")) return "37\t2\ttracked.py\n6\t0\tother.py\n";
      return "";
    });

    bridge.markWorktree("s1", "/repo", "/tmp/wt", "jiayi");
    const session = bridge.getSession("s1")!;
    session.state.cwd = "/tmp/wt";
    session.state.git_head_sha = "same-head-sha";
    session.state.diff_base_start_sha = "same-head-sha";
    session.state.total_lines_added = 43;
    session.state.total_lines_removed = 2;
    session.diffStatsDirty = false;
    session.browserSockets.add(makeBrowserSocket("s1"));

    await bridge.refreshWorktreeGitStateForSnapshot("s1", { broadcastUpdate: true });

    expect(session.state.git_ahead).toBe(0);
    expect(session.state.git_behind).toBe(2);
    expect(session.state.total_lines_added).toBe(0);
    expect(session.state.total_lines_removed).toBe(0);
  });

  it("refreshWorktreeGitStateForSnapshot skips git work when the worktree fingerprint is unchanged", async () => {
    const worktreeCwd = join(tempDir, "wt");
    const worktreeGitDir = join(tempDir, "repo.git", "worktrees", "wt-1");
    mkdirSync(worktreeCwd, { recursive: true });
    mkdirSync(worktreeGitDir, { recursive: true });
    writeFileSync(join(worktreeCwd, ".git"), `gitdir: ${worktreeGitDir}\n`);
    writeFileSync(join(worktreeGitDir, "HEAD"), "ref: refs/heads/jiayi-wt-1\n");
    writeFileSync(join(worktreeGitDir, "index"), "index");

    mockExecSync.mockImplementation((cmd: string) => {
      if (cmd.includes("--abbrev-ref HEAD")) return "jiayi-wt-1\n";
      if (cmd.includes("--git-dir")) return `${worktreeGitDir}\n`;
      if (cmd.includes("--git-common-dir")) return `${join(tempDir, "repo.git")}\n`;
      if (cmd.includes("rev-parse HEAD")) return "same-head-sha\n";
      if (cmd.includes("--left-right --count")) return "0\t1\n";
      if (cmd.includes("merge-base")) return "same-head-sha\n";
      if (cmd.includes("diff --numstat")) return "10\t3\tfile.ts\n";
      return "";
    });

    bridge.markWorktree("s1", join(tempDir, "repo"), worktreeCwd, "jiayi");
    const session = bridge.getSession("s1")!;
    session.state.cwd = worktreeCwd;
    session.browserSockets.add(makeBrowserSocket("s1"));

    await bridge.refreshWorktreeGitStateForSnapshot("s1");
    expect(session.state.total_lines_added).toBe(10);
    expect(session.state.total_lines_removed).toBe(3);
    session.state.git_status_refreshed_at = Date.now();

    mockExecSync.mockClear();
    await bridge.refreshWorktreeGitStateForSnapshot("s1");

    expect(mockExecSync).not.toHaveBeenCalled();
    expect(session.state.total_lines_added).toBe(10);
    expect(session.state.total_lines_removed).toBe(3);
  });

  it("refreshWorktreeGitStateForSnapshot rechecks stale worktree git status even when the fingerprint is unchanged", async () => {
    const worktreeCwd = join(tempDir, "wt");
    const worktreeGitDir = join(tempDir, "repo.git", "worktrees", "wt-1");
    mkdirSync(worktreeCwd, { recursive: true });
    mkdirSync(worktreeGitDir, { recursive: true });
    writeFileSync(join(worktreeCwd, ".git"), `gitdir: ${worktreeGitDir}\n`);
    writeFileSync(join(worktreeGitDir, "HEAD"), "ref: refs/heads/jiayi-wt-1\n");
    writeFileSync(join(worktreeGitDir, "index"), "index");

    let ahead = 1;
    mockExecSync.mockImplementation((cmd: string) => {
      if (cmd.includes("--abbrev-ref HEAD")) return "jiayi-wt-1\n";
      if (cmd.includes("--git-dir")) return `${worktreeGitDir}\n`;
      if (cmd.includes("--git-common-dir")) return `${join(tempDir, "repo.git")}\n`;
      if (cmd.includes("rev-parse HEAD")) return "same-head-sha\n";
      if (cmd.includes("--left-right --count")) return `0\t${ahead}\n`;
      if (cmd.includes("merge-base")) return "same-head-sha\n";
      if (cmd.includes("diff --numstat")) return "10\t3\tfile.ts\n";
      return "";
    });

    bridge.markWorktree("s1", join(tempDir, "repo"), worktreeCwd, "jiayi");
    const session = bridge.getSession("s1")!;
    session.state.cwd = worktreeCwd;
    session.browserSockets.add(makeBrowserSocket("s1"));

    await bridge.refreshWorktreeGitStateForSnapshot("s1");
    expect(session.state.git_ahead).toBe(1);
    expect(session.state.total_lines_added).toBe(10);

    ahead = 0;
    session.state.git_status_refreshed_at = Date.now() - GIT_STATUS_AUTO_REFRESH_STALE_MS - 1;
    mockExecSync.mockClear();
    await bridge.refreshWorktreeGitStateForSnapshot("s1");

    expect(session.state.git_ahead).toBe(0);
    expect(session.state.total_lines_added).toBe(0);
    expect(session.state.total_lines_removed).toBe(0);
    expect(
      mockExecSync.mock.calls.some((call: unknown[]) => String(call[0]).includes("rev-list --left-right --count")),
    ).toBe(true);
  });

  it("refreshGitInfoPublic reports an error when forced diff-stat recomputation fails", async () => {
    mockExecSync.mockImplementation((cmd: string) => {
      if (cmd.includes("--abbrev-ref HEAD")) return "jiayi-wt-1\n";
      if (cmd.includes("--git-dir")) return "/repo/.git/worktrees/jiayi-wt-1\n";
      if (cmd.includes("--git-common-dir")) return "/repo/.git\n";
      if (cmd.includes("rev-parse HEAD")) return "same-head-sha\n";
      if (cmd.includes("--left-right --count")) return "0\t1\n";
      if (cmd.includes("merge-base jiayi HEAD")) return "base-sha\n";
      if (cmd.includes("diff --numstat base-sha")) throw new Error("diff timed out");
      return "";
    });

    bridge.markWorktree("s1", "/repo", "/tmp/wt", "jiayi");
    const session = bridge.getSession("s1")!;
    session.state.cwd = "/tmp/wt";
    session.state.total_lines_added = 25;
    session.state.total_lines_removed = 4;
    session.state.git_status_refreshed_at = 1234;
    session.state.git_status_refresh_error = null;

    const result = await refreshGitInfoPublicController(session as any, (bridge as any).getSessionGitStateDeps(), {
      broadcastUpdate: true,
      force: true,
    });

    expect(result.ok).toBe(false);
    expect(result.diffStatsRefreshed).toBe(false);
    expect(result.error).toBe("Unable to refresh diff stats");
    expect(session.diffStatsDirty).toBe(true);
    expect(session.state.total_lines_added).toBe(25);
    expect(session.state.total_lines_removed).toBe(4);
    expect(session.state.git_status_refreshed_at).toBe(1234);
    expect(session.state.git_status_refresh_error).toBe("Unable to refresh diff stats");
  });

  it("skips non-worktree default-main diff stats by default", async () => {
    // Standard git refresh should still keep cheap metadata current, but it must
    // not launch an unbounded line-stat diff against default-main anchors.
    mockExecSync.mockImplementation((cmd: string) => {
      if (cmd.includes("diff --numstat") || cmd.includes("merge-base")) {
        throw new Error(`unexpected expensive diff command: ${cmd}`);
      }
      return "";
    });

    const session = bridge.getOrCreateSession("s1");
    session.state.cwd = "/repo";
    session.state.is_worktree = false;
    session.state.git_branch = "feature";
    session.state.git_default_branch = "origin/master";
    session.state.diff_base_branch = "origin/master";
    session.state.total_lines_added = 999;
    session.state.total_lines_removed = 111;
    session.diffStatsDirty = true;

    const result = await refreshGitInfoPublicController(
      session as any,
      {
        refreshGitInfo: vi.fn(async (targetSession: any) => {
          targetSession.state.git_status_refreshed_at = 4444;
          targetSession.state.git_status_refresh_error = null;
        }),
        broadcastSessionUpdate: vi.fn(),
        broadcastDiffTotals: vi.fn(),
        persistSession: vi.fn(),
      },
      { broadcastUpdate: true, force: true },
    );

    expect(result.ok).toBe(true);
    expect(session.diffStatsDirty).toBe(false);
    expect(session.state.total_lines_added).toBe(0);
    expect(session.state.total_lines_removed).toBe(0);
    expect(mockExecSync).not.toHaveBeenCalled();
  });

  it("preserves worktree diff stats while skipping non-worktree default-main diffs", async () => {
    // Worktrees compare against their bounded creation/base anchor, so the
    // non-worktree default-main skip must not suppress useful local line totals.
    mockExecSync.mockImplementation((cmd: string) => {
      if (cmd.includes("diff --numstat base-sha")) return "14\t5\tsrc/app.ts\n";
      if (cmd.includes("diff --numstat")) throw new Error(`unexpected diff base: ${cmd}`);
      return "";
    });

    const session = bridge.getOrCreateSession("s1");
    session.state.cwd = "/repo-worktree";
    session.state.is_worktree = true;
    session.state.git_branch = "feature-wt";
    session.state.git_default_branch = "main";
    session.state.diff_base_branch = "main";
    session.state.diff_base_start_sha = "base-sha";
    session.state.git_head_sha = "head-sha";
    session.state.git_ahead = 2;
    session.diffStatsDirty = true;

    const result = await refreshGitInfoPublicController(
      session as any,
      {
        refreshGitInfo: vi.fn(async (targetSession: any) => {
          targetSession.state.git_status_refreshed_at = 5555;
          targetSession.state.git_status_refresh_error = null;
        }),
        broadcastSessionUpdate: vi.fn(),
        broadcastDiffTotals: vi.fn(),
        persistSession: vi.fn(),
      },
      { broadcastUpdate: true, force: true },
    );

    expect(result.ok).toBe(true);
    expect(session.diffStatsDirty).toBe(false);
    expect(session.state.total_lines_added).toBe(14);
    expect(session.state.total_lines_removed).toBe(5);
    expect(mockExecSync.mock.calls.some((call: unknown[]) => String(call[0]).includes("diff --numstat base-sha"))).toBe(
      true,
    );
  });

  it("skips worktree diff stats when branch divergence exceeds the budget", async () => {
    // Large branch divergence is cheap to detect from ahead/behind counts and
    // should avoid launching `git diff --numstat` entirely.
    const commands: string[] = [];
    mockExecSync.mockImplementation((cmd: string) => {
      commands.push(cmd);
      if (cmd.includes("diff --numstat")) throw new Error("diff should be budget-skipped");
      if (cmd.includes("status --porcelain")) throw new Error("dirty precheck should not run after divergence skip");
      return "";
    });

    const session = bridge.getOrCreateSession("s1");
    session.state.cwd = "/repo-worktree";
    session.state.is_worktree = true;
    session.state.git_branch = "feature-wt";
    session.state.diff_base_branch = "main";
    session.state.diff_base_start_sha = "base-sha";
    session.state.git_head_sha = "head-sha";
    session.state.git_ahead = 83;
    session.state.git_behind = 0;
    session.state.total_lines_added = 99;
    session.state.total_lines_removed = 12;

    const result = await refreshGitInfoPublicController(
      session as any,
      {
        refreshGitInfo: vi.fn(async (targetSession: any) => {
          targetSession.state.git_status_refreshed_at = 5555;
          targetSession.state.git_status_refresh_error = null;
        }),
        broadcastSessionUpdate: vi.fn(),
        broadcastDiffTotals: vi.fn(),
        persistSession: vi.fn(),
      },
      { broadcastUpdate: true, force: true },
    );

    expect(result.ok).toBe(true);
    expect(session.state.total_lines_added).toBe(0);
    expect(session.state.total_lines_removed).toBe(0);
    expect(session.state.diff_stats_skipped_reason).toBe("Diff stats skipped: branch is 83 commits from base");
    expect(commands.some((cmd) => cmd.includes("diff --numstat"))).toBe(false);
  });

  it("skips worktree diff stats when tracked dirty entries exceed the budget", async () => {
    // The tracked-status precheck is intentionally cheaper than numstat and
    // stops pathological dirty worktrees before line stats are requested.
    const statusLines = Array.from({ length: 501 }, (_, i) => ` M file-${i}.ts`).join("\n");
    const commands: string[] = [];
    mockExecSync.mockImplementation((cmd: string) => {
      commands.push(cmd);
      if (cmd.includes("status --porcelain")) return `${statusLines}\n`;
      if (cmd.includes("diff --numstat")) throw new Error("diff should be dirty-budget-skipped");
      return "";
    });

    const session = bridge.getOrCreateSession("s1");
    session.state.cwd = "/repo-worktree";
    session.state.is_worktree = true;
    session.state.diff_base_branch = "main";
    session.state.diff_base_start_sha = "base-sha";
    session.state.git_head_sha = "head-sha";
    session.state.git_ahead = 1;
    session.state.git_behind = 0;

    const result = await refreshGitInfoPublicController(
      session as any,
      {
        refreshGitInfo: vi.fn(async (targetSession: any) => {
          targetSession.state.git_status_refreshed_at = 6666;
          targetSession.state.git_status_refresh_error = null;
        }),
        broadcastSessionUpdate: vi.fn(),
        broadcastDiffTotals: vi.fn(),
        persistSession: vi.fn(),
      },
      { broadcastUpdate: true, force: true },
    );

    expect(result.ok).toBe(true);
    expect(session.state.diff_stats_skipped_reason).toBe("Diff stats skipped: 501 dirty tracked paths exceeds budget");
    expect(commands.some((cmd) => cmd.includes("diff --numstat"))).toBe(false);
  });

  it("reuses cached diff stats when stable worktree inputs are unchanged", async () => {
    const commands: string[] = [];
    mockExecSync.mockImplementation((cmd: string) => {
      commands.push(cmd);
      if (cmd.includes("status --porcelain")) return "";
      if (cmd.includes("diff --numstat base-sha")) return "10\t3\tfile.ts\n";
      return "";
    });

    const session = bridge.getOrCreateSession("s1");
    session.state.cwd = "/repo-worktree";
    session.state.is_worktree = true;
    session.state.diff_base_branch = "main";
    session.state.diff_base_start_sha = "base-sha";
    session.state.git_head_sha = "head-sha";
    session.state.git_ahead = 1;
    session.state.git_behind = 0;
    const deps = {
      refreshGitInfo: vi.fn(async (targetSession: any) => {
        targetSession.state.git_status_refreshed_at = Date.now();
        targetSession.state.git_status_refresh_error = null;
      }),
      broadcastSessionUpdate: vi.fn(),
      broadcastDiffTotals: vi.fn(),
      persistSession: vi.fn(),
    };

    await refreshGitInfoPublicController(session as any, deps, { broadcastUpdate: true, force: true });
    await refreshGitInfoPublicController(session as any, deps, { broadcastUpdate: true, force: true });

    expect(session.state.total_lines_added).toBe(10);
    expect(session.state.total_lines_removed).toBe(3);
    expect(commands.filter((cmd) => cmd.includes("diff --numstat"))).toHaveLength(1);
    expect(commands.filter((cmd) => cmd.includes("status --porcelain"))).toHaveLength(2);
  });

  it("does not reuse cached diff stats after tracked working-tree changes", async () => {
    // A tracked edit can leave HEAD/base and the gitdir HEAD/index fingerprint
    // unchanged. Forced refresh must run the cheap status invalidation before
    // accepting cached line totals, otherwise API/sidebar stats can stay stale.
    let refreshCount = 0;
    const commands: string[] = [];
    mockExecSync.mockImplementation((cmd: string) => {
      commands.push(cmd);
      if (cmd.includes("status --porcelain")) {
        return refreshCount === 1 ? "" : " M src/app.ts\n";
      }
      if (cmd.includes("diff --numstat base-sha")) {
        return refreshCount === 1 ? "10\t3\tsrc/app.ts\n" : "12\t4\tsrc/app.ts\n";
      }
      return "";
    });

    const session = bridge.getOrCreateSession("s1");
    session.state.cwd = "/repo-worktree";
    session.state.is_worktree = true;
    session.state.diff_base_branch = "main";
    session.state.diff_base_start_sha = "base-sha";
    session.state.git_head_sha = "head-sha";
    session.state.git_ahead = 1;
    session.state.git_behind = 0;
    const deps = {
      refreshGitInfo: vi.fn(async (targetSession: any) => {
        refreshCount += 1;
        targetSession.state.git_status_refreshed_at = Date.now();
        targetSession.state.git_status_refresh_error = null;
      }),
      broadcastSessionUpdate: vi.fn(),
      broadcastDiffTotals: vi.fn(),
      persistSession: vi.fn(),
    };

    await refreshGitInfoPublicController(session as any, deps, { broadcastUpdate: true, force: true });
    expect(session.state.total_lines_added).toBe(10);

    await refreshGitInfoPublicController(session as any, deps, { broadcastUpdate: true, force: true });

    expect(session.state.total_lines_added).toBe(12);
    expect(session.state.total_lines_removed).toBe(4);
    expect(commands.filter((cmd) => cmd.includes("status --porcelain"))).toHaveLength(2);
    expect(commands.filter((cmd) => cmd.includes("diff --numstat"))).toHaveLength(2);
  });

  it("does not cache dirty diff stats for later clean worktree refreshes", async () => {
    // Dirty worktree results are content-sensitive. If cached under only
    // HEAD/base metadata, they can be incorrectly reused after the edit is
    // reverted and the worktree becomes clean without any ref movement.
    let refreshCount = 0;
    const commands: string[] = [];
    mockExecSync.mockImplementation((cmd: string) => {
      commands.push(cmd);
      if (cmd.includes("status --porcelain")) {
        return refreshCount === 1 ? " M src/app.ts\n" : "";
      }
      if (cmd.includes("diff --numstat base-sha")) {
        return refreshCount === 1 ? "12\t4\tsrc/app.ts\n" : "\n";
      }
      return "";
    });

    const session = bridge.getOrCreateSession("s1");
    session.state.cwd = "/repo-worktree";
    session.state.is_worktree = true;
    session.state.diff_base_branch = "main";
    session.state.diff_base_start_sha = "base-sha";
    session.state.git_head_sha = "head-sha";
    session.state.git_ahead = 1;
    session.state.git_behind = 0;
    const deps = {
      refreshGitInfo: vi.fn(async (targetSession: any) => {
        refreshCount += 1;
        targetSession.state.git_status_refreshed_at = Date.now();
        targetSession.state.git_status_refresh_error = null;
      }),
      broadcastSessionUpdate: vi.fn(),
      broadcastDiffTotals: vi.fn(),
      persistSession: vi.fn(),
    };

    await refreshGitInfoPublicController(session as any, deps, { broadcastUpdate: true, force: true });
    expect(session.state.total_lines_added).toBe(12);

    await refreshGitInfoPublicController(session as any, deps, { broadcastUpdate: true, force: true });

    expect(session.state.total_lines_added).toBe(0);
    expect(session.state.total_lines_removed).toBe(0);
    expect(commands.filter((cmd) => cmd.includes("status --porcelain"))).toHaveLength(2);
    expect(commands.filter((cmd) => cmd.includes("diff --numstat"))).toHaveLength(2);
  });

  it("coalesces concurrent identical diff-stat numstat computations", async () => {
    // Live feedback #9 showed many identical high-CPU `git diff --numstat`
    // children for the same repo/base. Equivalent concurrent refreshes should
    // share the one in-flight numstat process and apply its totals everywhere.
    const diffCallbacks: Array<(err: Error | null, result: { stdout: string; stderr: string }) => void> = [];
    const commands: string[] = [];
    mockExec.mockImplementation((cmd: string, opts: any, cb?: Function) => {
      commands.push(cmd);
      const callback = typeof opts === "function" ? opts : cb;
      if (cmd.includes("diff --numstat base-sha")) {
        if (callback) diffCallbacks.push(callback);
        return;
      }
      if (cmd.includes("merge-base")) {
        callback?.(null, { stdout: "base-sha\n", stderr: "" });
        return;
      }
      callback?.(null, { stdout: "", stderr: "" });
    });

    const s1 = bridge.getOrCreateSession("s1");
    const s2 = bridge.getOrCreateSession("s2");
    for (const session of [s1, s2]) {
      session.state.cwd = "/Users/yuege/code/openai";
      session.state.is_worktree = false;
      session.state.git_head_sha = "head-sha";
      session.state.diff_base_branch = "3a60b84ae71902ae654d06b46def2d99a6218689";
    }
    const makeDeps = () => ({
      refreshGitInfo: vi.fn(async (targetSession: any) => {
        targetSession.state.git_status_refreshed_at = Date.now();
        targetSession.state.git_status_refresh_error = null;
      }),
      broadcastSessionUpdate: vi.fn(),
      broadcastDiffTotals: vi.fn(),
      persistSession: vi.fn(),
    });

    const first = refreshGitInfoPublicController(s1 as any, makeDeps(), { broadcastUpdate: true, force: true });
    const second = refreshGitInfoPublicController(s2 as any, makeDeps(), { broadcastUpdate: true, force: true });

    await vi.waitFor(() => expect(diffCallbacks).toHaveLength(1));
    diffCallbacks[0]!(null, { stdout: "42\t7\tservices/hermes.ts\n", stderr: "" });
    await Promise.all([first, second]);

    expect(commands.filter((cmd) => cmd.includes("diff --numstat base-sha"))).toHaveLength(1);
    expect(s1.state.total_lines_added).toBe(42);
    expect(s1.state.total_lines_removed).toBe(7);
    expect(s2.state.total_lines_added).toBe(42);
    expect(s2.state.total_lines_removed).toBe(7);
  });

  it("does not coalesce dirty worktree numstat results with only matching dirty counts", async () => {
    // Dirty worktree numstat results are content-sensitive. Two refreshes can
    // both see one dirty path while the dirty content changes between their
    // status prechecks, so they must not share one in-flight numstat result.
    const diffCallbacks: Array<(err: Error | null, result: { stdout: string; stderr: string }) => void> = [];
    const commands: string[] = [];
    mockExec.mockImplementation((cmd: string, opts: any, cb?: Function) => {
      commands.push(cmd);
      const callback = typeof opts === "function" ? opts : cb;
      if (cmd.includes("status --porcelain")) {
        callback?.(null, { stdout: " M src/app.ts\n", stderr: "" });
        return;
      }
      if (cmd.includes("diff --numstat base-sha")) {
        if (callback) diffCallbacks.push(callback);
        return;
      }
      callback?.(null, { stdout: "", stderr: "" });
    });

    const session = bridge.getOrCreateSession("s1");
    session.state.cwd = "/repo-worktree";
    session.state.is_worktree = true;
    session.state.diff_base_branch = "main";
    session.state.diff_base_start_sha = "base-sha";
    session.state.git_head_sha = "head-sha";
    session.state.git_ahead = 1;
    session.state.git_behind = 0;
    const makeDeps = () => ({
      refreshGitInfo: vi.fn(async (targetSession: any) => {
        targetSession.state.git_status_refreshed_at = Date.now();
        targetSession.state.git_status_refresh_error = null;
      }),
      broadcastSessionUpdate: vi.fn(),
      broadcastDiffTotals: vi.fn(),
      persistSession: vi.fn(),
    });

    const first = refreshGitInfoPublicController(session as any, makeDeps(), { broadcastUpdate: true, force: true });
    const second = refreshGitInfoPublicController(session as any, makeDeps(), { broadcastUpdate: true, force: true });

    await vi.waitFor(() => expect(diffCallbacks).toHaveLength(2));
    diffCallbacks[0]!(null, { stdout: "10\t3\tsrc/app.ts\n", stderr: "" });
    diffCallbacks[1]!(null, { stdout: "12\t4\tsrc/app.ts\n", stderr: "" });
    await Promise.all([first, second]);

    expect(commands.filter((cmd) => cmd.includes("status --porcelain"))).toHaveLength(2);
    expect(commands.filter((cmd) => cmd.includes("diff --numstat base-sha"))).toHaveLength(2);
    expect(session.state.total_lines_added).toBe(12);
    expect(session.state.total_lines_removed).toBe(4);
  });

  it("snapshot refresh skips unopened worktree git probes before metadata fan-out", async () => {
    const commands: string[] = [];
    mockExecSync.mockImplementation((cmd: string) => {
      commands.push(cmd);
      throw new Error(`unopened snapshot refresh should not run git command: ${cmd}`);
    });

    bridge.markWorktree("s1", "/repo", "/tmp/wt", "jiayi");
    const session = bridge.getSession("s1")!;
    session.state.cwd = "/tmp/wt";

    await bridge.refreshWorktreeGitStateForSnapshot("s1", { broadcastUpdate: true });

    expect(session.state.diff_stats_skipped_reason).toBe("Diff stats skipped: worktree is not open");
    expect(session.state.total_lines_added).toBe(0);
    expect(session.diffStatsDirty).toBe(true);
    expect(commands).toHaveLength(0);
  });

  it("dedupes non-worktree ahead-behind refreshes and shares the result", async () => {
    // Equivalent non-worktree sessions in the same repo/base/HEAD context should
    // wait on one rev-list computation and all receive that shared count.
    const revListCallbacks: Array<(err: Error | null, result: { stdout: string; stderr: string }) => void> = [];
    const commands: string[] = [];
    mockExec.mockImplementation((cmd: string, opts: any, cb?: Function) => {
      commands.push(cmd);
      const callback = typeof opts === "function" ? opts : cb;
      if (cmd.includes("rev-list --left-right --count")) {
        if (callback) revListCallbacks.push(callback);
        return;
      }
      if (cmd.includes("--abbrev-ref HEAD")) callback?.(null, { stdout: "feature\n", stderr: "" });
      else if (cmd.includes("rev-parse HEAD")) callback?.(null, { stdout: "same-head-sha\n", stderr: "" });
      else if (cmd.includes("--git-dir")) callback?.(null, { stdout: ".git\n", stderr: "" });
      else if (cmd.includes("--show-toplevel")) callback?.(null, { stdout: "/repo\n", stderr: "" });
      else if (cmd.includes("@{upstream}")) callback?.(null, { stdout: "origin/main\n", stderr: "" });
      else callback?.(null, { stdout: "", stderr: "" });
    });

    const s1 = bridge.getOrCreateSession("s1");
    const s2 = bridge.getOrCreateSession("s2");
    s1.state.cwd = "/repo";
    s2.state.cwd = "/repo";
    const sessions = new Map([
      ["s1", s1],
      ["s2", s2],
    ]);
    const broadcastSessionUpdate = vi.fn();
    const deps = {
      ...gitRefreshDeps(sessions),
      broadcastSessionUpdate,
      broadcastGitUpdate: vi.fn((session: typeof s1) => {
        broadcastSessionUpdate(session, {
          git_ahead: session.state.git_ahead,
          git_behind: session.state.git_behind,
        });
      }),
    };

    const first = refreshGitInfoController(s1 as any, deps as any, { broadcastUpdate: true, force: true });
    const second = refreshGitInfoController(s2 as any, deps as any, { broadcastUpdate: true, force: true });

    await vi.waitFor(() => expect(revListCallbacks).toHaveLength(1));
    revListCallbacks[0]!(null, { stdout: "7\t11\n", stderr: "" });
    await Promise.all([first, second]);

    expect(commands.filter((cmd) => cmd.includes("rev-list --left-right --count"))).toHaveLength(1);
    expect(s1.state.git_ahead).toBe(11);
    expect(s1.state.git_behind).toBe(7);
    expect(s2.state.git_ahead).toBe(11);
    expect(s2.state.git_behind).toBe(7);
    expect(deps.nonWorktreeAheadBehindRefreshes.size).toBe(0);
  });

  it("shares a non-worktree ahead-behind result with live sessions only, not archived ones", async () => {
    // The shared result used to be saved into every archived session on the same checkout, on every refresh:
    // wasted work, and the save that wiped archived histories loaded with search data only.
    mockExec.mockImplementation((cmd: string, opts: any, cb?: Function) => {
      const callback = typeof opts === "function" ? opts : cb;
      if (cmd.includes("rev-list --left-right --count")) callback?.(null, { stdout: "2\t5\n", stderr: "" });
      else if (cmd.includes("--abbrev-ref HEAD")) callback?.(null, { stdout: "feature\n", stderr: "" });
      else if (cmd.includes("rev-parse HEAD")) callback?.(null, { stdout: "same-head-sha\n", stderr: "" });
      else if (cmd.includes("--git-dir")) callback?.(null, { stdout: ".git\n", stderr: "" });
      else if (cmd.includes("--show-toplevel")) callback?.(null, { stdout: "/repo\n", stderr: "" });
      else if (cmd.includes("@{upstream}")) callback?.(null, { stdout: "origin/main\n", stderr: "" });
      else callback?.(null, { stdout: "", stderr: "" });
    });
    const [source, live, archived] = ["source", "live", "archived"].map((id) => {
      const session = bridge.getOrCreateSession(id);
      session.state.cwd = "/repo";
      return session;
    });
    // Give the other two sessions the same shared key a refresh of the source records.
    await refreshGitInfoController(live as any, gitRefreshDeps(new Map([["live", live]])) as any, { force: true });
    archived.state = { ...archived.state, ...live.state, git_ahead: 0, git_behind: 0 };
    live.state.git_ahead = 0;
    const deps = gitRefreshDeps(
      new Map([
        ["source", source],
        ["live", live],
        ["archived", archived],
      ]),
    );
    deps.isArchived = (sessionId: string) => sessionId === "archived";

    await refreshGitInfoController(source as any, deps as any, { broadcastUpdate: true, force: true });

    expect(live.state.git_ahead).toBe(5);
    expect(archived.state.git_ahead).toBe(0);
    expect(deps.persistSession).toHaveBeenCalledWith(live);
    expect(deps.persistSession).not.toHaveBeenCalledWith(archived);
  });

  it("coalesces same-base non-worktree refresh fan-out across metadata and numstat probes", async () => {
    // Feedback #22 showed a restarted server spawning duplicate same-base
    // `diff --numstat` alongside adjacent `merge-base` and `rev-list` work.
    // Equivalent non-worktree refreshes should share those expensive probes.
    const revListCallbacks: Array<(err: Error | null, result: { stdout: string; stderr: string }) => void> = [];
    const mergeBaseCallbacks: Array<(err: Error | null, result: { stdout: string; stderr: string }) => void> = [];
    const diffCallbacks: Array<(err: Error | null, result: { stdout: string; stderr: string }) => void> = [];
    const commands: string[] = [];
    mockExec.mockImplementation((cmd: string, opts: any, cb?: Function) => {
      commands.push(cmd);
      const callback = typeof opts === "function" ? opts : cb;
      if (cmd.includes("rev-list --left-right --count")) {
        if (callback) revListCallbacks.push(callback);
        return;
      }
      if (cmd.includes("merge-base 3a60b84ae71902ae654d06b46def2d99a6218689 HEAD")) {
        if (callback) mergeBaseCallbacks.push(callback);
        return;
      }
      if (cmd.includes("diff --numstat base-sha")) {
        if (callback) diffCallbacks.push(callback);
        return;
      }
      if (cmd.includes("@{upstream}")) callback?.(null, { stdout: "origin/main\n", stderr: "" });
      else if (cmd.includes("--abbrev-ref HEAD")) callback?.(null, { stdout: "feature\n", stderr: "" });
      else if (cmd.includes("rev-parse HEAD")) callback?.(null, { stdout: "same-head-sha\n", stderr: "" });
      else if (cmd.includes("--git-dir")) callback?.(null, { stdout: ".git\n", stderr: "" });
      else if (cmd.includes("--show-toplevel")) callback?.(null, { stdout: "/Users/yuege/code/openai\n", stderr: "" });
      else callback?.(null, { stdout: "", stderr: "" });
    });

    const s1 = bridge.getOrCreateSession("s1");
    const s2 = bridge.getOrCreateSession("s2");
    for (const session of [s1, s2]) {
      session.state.cwd = "/Users/yuege/code/openai";
      session.state.is_worktree = false;
      session.state.diff_base_branch = "3a60b84ae71902ae654d06b46def2d99a6218689";
      session.state.diff_base_branch_explicit = true;
      session.diffStatsDirty = true;
    }
    const sessions = new Map([
      ["s1", s1],
      ["s2", s2],
    ]);
    const gitDeps = gitRefreshDeps(sessions);
    const deps = {
      refreshGitInfo: (targetSession: any, options: any) =>
        refreshGitInfoController(targetSession, gitDeps as any, options),
      broadcastSessionUpdate: vi.fn(),
      broadcastDiffTotals: vi.fn(),
      persistSession: vi.fn(),
    };

    const first = refreshGitInfoPublicController(s1 as any, deps, { broadcastUpdate: true, force: true });
    const second = refreshGitInfoPublicController(s2 as any, deps, { broadcastUpdate: true, force: true });

    await vi.waitFor(() => expect(revListCallbacks).toHaveLength(1));
    revListCallbacks[0]!(null, { stdout: "0\t2\n", stderr: "" });
    await vi.waitFor(() => expect(mergeBaseCallbacks).toHaveLength(1));
    mergeBaseCallbacks[0]!(null, { stdout: "base-sha\n", stderr: "" });
    await vi.waitFor(() => expect(diffCallbacks).toHaveLength(1));
    diffCallbacks[0]!(null, { stdout: "42\t7\tservices/hermes.ts\n", stderr: "" });
    await Promise.all([first, second]);

    expect(commands.filter((cmd) => cmd.includes("rev-list --left-right --count"))).toHaveLength(1);
    expect(
      commands.filter((cmd) => cmd.includes("merge-base 3a60b84ae71902ae654d06b46def2d99a6218689 HEAD")),
    ).toHaveLength(1);
    expect(commands.filter((cmd) => cmd.includes("diff --numstat base-sha"))).toHaveLength(1);
    expect(s1.state.total_lines_added).toBe(42);
    expect(s2.state.total_lines_added).toBe(42);
  });

  it("does not coalesce same-base merge-base refreshes across different HEAD identities", async () => {
    // `merge-base <ref> HEAD` depends on HEAD. Same cwd/ref refreshes with
    // different known HEAD SHAs must not share one in-flight merge-base result.
    const mergeBaseCallbacks: Array<(err: Error | null, result: { stdout: string; stderr: string }) => void> = [];
    const commands: string[] = [];
    mockExec.mockImplementation((cmd: string, opts: any, cb?: Function) => {
      commands.push(cmd);
      const callback = typeof opts === "function" ? opts : cb;
      if (cmd.includes("merge-base shared-base HEAD")) {
        if (callback) mergeBaseCallbacks.push(callback);
        return;
      }
      if (cmd.includes("diff --numstat base-for-head-a")) {
        callback?.(null, { stdout: "1\t0\ta.ts\n", stderr: "" });
        return;
      }
      if (cmd.includes("diff --numstat base-for-head-b")) {
        callback?.(null, { stdout: "2\t0\tb.ts\n", stderr: "" });
        return;
      }
      callback?.(null, { stdout: "", stderr: "" });
    });

    const s1 = bridge.getOrCreateSession("s1");
    const s2 = bridge.getOrCreateSession("s2");
    s1.state.cwd = "/repo";
    s2.state.cwd = "/repo";
    s1.state.is_worktree = false;
    s2.state.is_worktree = false;
    s1.state.diff_base_branch = "shared-base";
    s2.state.diff_base_branch = "shared-base";
    s1.state.git_head_sha = "head-a";
    s2.state.git_head_sha = "head-b";
    const deps = {
      refreshGitInfo: vi.fn(async (targetSession: any) => {
        targetSession.state.git_status_refreshed_at = Date.now();
        targetSession.state.git_status_refresh_error = null;
      }),
      broadcastSessionUpdate: vi.fn(),
      broadcastDiffTotals: vi.fn(),
      persistSession: vi.fn(),
    };

    const first = refreshGitInfoPublicController(s1 as any, deps, { broadcastUpdate: true, force: true });
    const second = refreshGitInfoPublicController(s2 as any, deps, { broadcastUpdate: true, force: true });

    await vi.waitFor(() => expect(mergeBaseCallbacks).toHaveLength(2));
    mergeBaseCallbacks[0]!(null, { stdout: "base-for-head-a\n", stderr: "" });
    mergeBaseCallbacks[1]!(null, { stdout: "base-for-head-b\n", stderr: "" });
    await Promise.all([first, second]);

    expect(commands.filter((cmd) => cmd.includes("merge-base shared-base HEAD"))).toHaveLength(2);
    expect(commands.filter((cmd) => cmd.includes("diff --numstat base-for-head-a"))).toHaveLength(1);
    expect(commands.filter((cmd) => cmd.includes("diff --numstat base-for-head-b"))).toHaveLength(1);
    expect(s1.state.total_lines_added).toBe(1);
    expect(s2.state.total_lines_added).toBe(2);
  });

  it("refreshWorktreeGitStateForSnapshot preserves stale totals when required diff recompute fails", async () => {
    const worktreeCwd = join(tempDir, "wt");
    const worktreeGitDir = join(tempDir, "repo.git", "worktrees", "wt-1");
    mkdirSync(worktreeCwd, { recursive: true });
    mkdirSync(worktreeGitDir, { recursive: true });
    writeFileSync(join(worktreeCwd, ".git"), `gitdir: ${worktreeGitDir}\n`);
    writeFileSync(join(worktreeGitDir, "HEAD"), "ref: refs/heads/jiayi-wt-1\n");
    writeFileSync(join(worktreeGitDir, "index"), "index");

    mockExecSync.mockImplementation((cmd: string) => {
      if (cmd.includes("--abbrev-ref HEAD")) return "jiayi-wt-1\n";
      if (cmd.includes("--git-dir")) return `${worktreeGitDir}\n`;
      if (cmd.includes("--git-common-dir")) return `${join(tempDir, "repo.git")}\n`;
      if (cmd.includes("rev-parse HEAD")) return "same-head-sha\n";
      if (cmd.includes("--left-right --count")) return "0\t1\n";
      if (cmd.includes("merge-base")) return "same-head-sha\n";
      if (cmd.includes("diff --numstat")) throw new Error("diff timed out");
      return "";
    });

    bridge.markWorktree("s1", join(tempDir, "repo"), worktreeCwd, "jiayi");
    const session = bridge.getSession("s1")!;
    session.state.cwd = worktreeCwd;
    session.state.git_status_refreshed_at = 1234;
    session.state.total_lines_added = 25;
    session.state.total_lines_removed = 4;
    session.diffStatsDirty = true;
    session.browserSockets.add(makeBrowserSocket("s1"));

    await bridge.refreshWorktreeGitStateForSnapshot("s1", { broadcastUpdate: true });

    expect(session.diffStatsDirty).toBe(true);
    expect(session.state.total_lines_added).toBe(25);
    expect(session.state.total_lines_removed).toBe(4);
    expect(session.state.git_status_refreshed_at).toBe(1234);
    expect(session.state.git_status_refresh_error).toBe("Unable to refresh diff stats");
  });

  it("refreshWorktreeGitStateForSnapshot coalesces concurrent refreshes for the same session", async () => {
    const worktreeCwd = join(tempDir, "wt");
    const worktreeGitDir = join(tempDir, "repo.git", "worktrees", "wt-1");
    mkdirSync(worktreeCwd, { recursive: true });
    mkdirSync(worktreeGitDir, { recursive: true });
    writeFileSync(join(worktreeCwd, ".git"), `gitdir: ${worktreeGitDir}\n`);
    writeFileSync(join(worktreeGitDir, "HEAD"), "ref: refs/heads/jiayi-wt-1\n");
    writeFileSync(join(worktreeGitDir, "index"), "index");

    const diffCallbacks: Array<(err: Error | null, result: { stdout: string; stderr: string }) => void> = [];
    const commands: string[] = [];
    mockExec.mockImplementation((cmd: string, opts: any, cb?: Function) => {
      commands.push(cmd);
      const callback = typeof opts === "function" ? opts : cb;
      if (cmd.includes("diff --numstat")) {
        if (callback) diffCallbacks.push(callback);
        return;
      }
      let stdout = "";
      if (cmd.includes("--abbrev-ref HEAD")) stdout = "jiayi-wt-1\n";
      else if (cmd.includes("--git-dir")) stdout = `${worktreeGitDir}\n`;
      else if (cmd.includes("--git-common-dir")) stdout = `${join(tempDir, "repo.git")}\n`;
      else if (cmd.includes("rev-parse HEAD")) stdout = "same-head-sha\n";
      else if (cmd.includes("--left-right --count")) stdout = "0\t1\n";
      else if (cmd.includes("merge-base")) stdout = "same-head-sha\n";
      callback?.(null, { stdout, stderr: "" });
    });

    bridge.markWorktree("s1", join(tempDir, "repo"), worktreeCwd, "jiayi");
    const session = bridge.getSession("s1")!;
    session.state.cwd = worktreeCwd;
    session.browserSockets.add(makeBrowserSocket("s1"));

    const first = bridge.refreshWorktreeGitStateForSnapshot("s1");
    const second = bridge.refreshWorktreeGitStateForSnapshot("s1");

    await vi.waitFor(() => expect(diffCallbacks).toHaveLength(1));
    diffCallbacks[0]!(null, { stdout: "10\t3\tfile.ts\n", stderr: "" });
    await Promise.all([first, second]);

    expect(commands.filter((cmd) => cmd.includes("diff --numstat"))).toHaveLength(1);
    expect(session.state.total_lines_added).toBe(10);
    expect(session.state.total_lines_removed).toBe(3);
  });

  it("non-read-only tool marks diffStatsDirty; read-only tool does not", () => {
    mockExecSync.mockImplementation((cmd: string) => {
      if (cmd.includes("for-each-ref")) return "";
      if (cmd.includes("symbolic-ref")) return "";
      if (cmd.includes("branch --list")) return "  main\n";
      return "";
    });

    const cli = makeCliSocket("s1");
    cli.attach(bridge);
    cli.message(makeInitMsg({ cwd: "/repo" }));

    const session = bridge.getSession("s1")!;
    // Clear dirty flag from initialization
    session.diffStatsDirty = false;

    // Read-only tool (e.g. Read) should NOT mark dirty
    cli.message(
      JSON.stringify({
        type: "assistant",
        message: {
          id: "msg-read",
          type: "message",
          role: "assistant",
          model: "claude",
          content: [
            {
              type: "tool_use",
              id: "tool-read",
              name: "Read",
              input: { file_path: "/repo/file.ts" },
            },
          ],
          stop_reason: "tool_use",
          usage: { input_tokens: 100, output_tokens: 50, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
        },
        parent_tool_use_id: null,
        uuid: "u-read",
        session_id: "s1",
      }),
    );
    expect(session.diffStatsDirty).toBe(false);

    // Non-read-only tool (Edit) should mark dirty and track the file
    cli.message(
      JSON.stringify({
        type: "assistant",
        message: {
          id: "msg-edit",
          type: "message",
          role: "assistant",
          model: "claude",
          content: [
            {
              type: "tool_use",
              id: "tool-edit",
              name: "Edit",
              input: { file_path: "/repo/file.ts", old_string: "a", new_string: "b" },
            },
          ],
          stop_reason: "tool_use",
          usage: { input_tokens: 100, output_tokens: 50, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
        },
        parent_tool_use_id: null,
        uuid: "u-edit",
        session_id: "s1",
      }),
    );
    expect(session.diffStatsDirty).toBe(true);

    // Bash tool (not in READ_ONLY_TOOLS) should also mark dirty
    session.diffStatsDirty = false;
    cli.message(
      JSON.stringify({
        type: "assistant",
        message: {
          id: "msg-bash",
          type: "message",
          role: "assistant",
          model: "claude",
          content: [
            {
              type: "tool_use",
              id: "tool-bash",
              name: "Bash",
              input: { command: "echo hello" },
            },
          ],
          stop_reason: "tool_use",
          usage: { input_tokens: 100, output_tokens: 50, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
        },
        parent_tool_use_id: null,
        uuid: "u-bash",
        session_id: "s1",
      }),
    );
    expect(session.diffStatsDirty).toBe(true);
  });

  it("resolveGitInfo: uses diff_base_branch directly for ahead/behind (no @{upstream} fallback)", async () => {
    // Session with diff_base_branch pre-set — resolveGitInfo should use it directly
    bridge.markWorktree("s1", "/repo", "/tmp/wt", "jiayi");
    const session = bridge.getSession("s1")!;
    session.state.cwd = "/tmp/wt";

    mockExecSync.mockImplementation((cmd: string) => {
      if (cmd.includes("--abbrev-ref HEAD")) return "jiayi-wt-1234\n";
      if (cmd.includes("--git-dir")) return "/repo/.git/worktrees/jiayi-wt-1234\n";
      if (cmd.includes("--git-common-dir")) return "/repo/.git\n";
      // Verify the ref used is "jiayi" (from diff_base_branch), not "@{upstream}"
      if (cmd.includes("--left-right --count") && cmd.includes("jiayi...HEAD")) return "2\t3\n";
      if (cmd.includes("--left-right --count")) throw new Error("wrong ref used");
      return "";
    });

    const cli = makeCliSocket("s1");
    cli.attach(bridge);
    cli.message(makeInitMsg({ cwd: "/tmp/wt" }));

    // resolveGitInfo is async (fire-and-forget) — wait for it to complete
    await vi.waitFor(() => {
      expect(session.state.git_ahead).toBe(3);
      expect(session.state.git_behind).toBe(2);
      expect(session.state.diff_base_branch).toBe("jiayi");
    });
  });
});

/** Git refresh deps over the given sessions, with every side effect mocked. */
function gitRefreshDeps(sessions: Map<string, unknown>) {
  return {
    gitSessionKeys: [
      "git_branch",
      "git_default_branch",
      "diff_base_branch",
      "git_head_sha",
      "diff_base_start_sha",
      "is_worktree",
      "is_containerized",
      "repo_root",
      "git_ahead",
      "git_behind",
      "total_lines_added",
      "total_lines_removed",
    ],
    sessions,
    nonWorktreeAheadBehindRefreshes: new Map(),
    isArchived: (_sessionId: string) => false,
    broadcastSessionUpdate: vi.fn(),
    broadcastGitUpdate: vi.fn(),
    broadcastDiffTotals: vi.fn(),
    persistSession: vi.fn(),
    notifyPoller: vi.fn(),
    updateBranchIndex: vi.fn(),
    invalidateSessionsSharingBranch: vi.fn(),
  };
}
