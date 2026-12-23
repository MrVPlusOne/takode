import { afterEach, describe, expect, it, vi } from "vitest";
import { attachClaudeSdkAdapterLifecycle, flushHeldSdkMessages } from "./claude-sdk-adapter-lifecycle-controller.js";

function makeAdapterMock() {
  let onBrowserMessageCb: ((msg: any) => void) | undefined;
  let onSessionMetaCb: ((meta: any) => void) | undefined;
  let onDisconnectCb: (() => void) | undefined;
  let onInitErrorCb: ((error: string) => void) | undefined;
  let onBackgroundTasksChangedCb: ((cause?: "reported" | "process_ended") => void) | undefined;

  return {
    onBackgroundTasksChanged: vi.fn((cb: (cause?: "reported" | "process_ended") => void) => {
      onBackgroundTasksChangedCb = cb;
    }),
    emitBackgroundTasksChanged: (cause?: "reported" | "process_ended") => onBackgroundTasksChangedCb?.(cause),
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
    sendBrowserMessage: vi.fn(),
    drainPendingOutgoing: vi.fn((): any[] => []),
    disconnect: vi.fn(async () => {}),
    emitBrowserMessage: (msg: any) => onBrowserMessageCb?.(msg),
    emitSessionMeta: (meta: any) => onSessionMetaCb?.(meta),
    emitDisconnect: () => onDisconnectCb?.(),
    emitInitError: (error: string) => onInitErrorCb?.(error),
  };
}

function makeSession(overrides: Record<string, unknown> = {}) {
  return {
    id: "s1",
    backendType: "claude-sdk",
    state: {
      backend_type: "claude-sdk",
      cwd: "/repo",
      is_compacting: false,
      permissionMode: "default",
    },
    claudeSdkAdapter: null,
    pendingMessages: [],
    pendingPermissions: new Map(),
    messageHistory: [],
    cliInitReceived: false,
    cliResuming: false,
    cliResumingClearTimer: null,
    forceCompactPending: false,
    awaitingCompactSummary: false,
    compactedDuringTurn: false,
    lastCliMessageAt: null,
    consecutiveAdapterFailures: 0,
    lastAdapterFailureAt: null,
    queuedTurnStarts: 0,
    queuedTurnReasons: [],
    queuedTurnUserMessageIds: [],
    queuedTurnInterruptSources: [],
    browserSockets: new Set([{}]),
    ...overrides,
  } as any;
}

function makeDeps(session: any, launcherInfo: any = null) {
  return {
    getOrCreateSession: vi.fn(() => session),
    getLauncherSessionInfo: vi.fn(() => launcherInfo),
    onOrchestratorTurnEnd: vi.fn(),
    touchActivity: vi.fn(),
    clearOptimisticRunningTimer: vi.fn(),
    hasPendingForceCompact: vi.fn(() => false),
    broadcastToBrowsers: vi.fn(),
    handleSdkBrowserMessage: vi.fn(() => true),
    refreshGitInfoThenRecomputeDiff: vi.fn(),
    persistSession: vi.fn(),
    handleSdkPermissionRequest: vi.fn(),
    setCliSessionId: vi.fn(),
    markTurnInterrupted: vi.fn(),
    setGenerating: vi.fn(),
    requestCliRelaunch: vi.fn(),
    isCurrentSession: vi.fn(() => true),
    onSessionActivityStateChanged: vi.fn(),
    invalidateSessionNavigation: vi.fn(),
    maxAdapterRelaunchFailures: 3,
    adapterFailureResetWindowMs: 10_000,
    continueAfterRequestCut: vi.fn(),
    claudeUploadGuard: { continueTurn: vi.fn(), startFreshConversation: vi.fn() },
    claudeSessionEffort: vi.fn(() => null),
    claudeSafeguard: { setModel: vi.fn(), modelSwitched: vi.fn(), notice: vi.fn() },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("claude-sdk-adapter-lifecycle-controller", () => {
  it("sends browsers the whole session state with each turn's init, not only the backend's fields", () => {
    // Claude Code sends a system init at the start of every turn. Browsers replace their session
    // copy with a session_init, so forwarding only the backend's fields erased server-kept state:
    // after a comment started a turn, an expanded report showed collapsed again.
    const session = makeSession({
      state: {
        session_id: "s1",
        backend_type: "claude-sdk",
        cwd: "/repo",
        permissionMode: "bypassPermissions",
        expandedMessages: { "report-1": 5 },
        starredMessages: { u1: { messageId: "u1" } },
        leaderOpenThreadTabs: { version: 1, orderedOpenThreadKeys: ["q-1"], closedThreadTombstones: [], updatedAt: 1 },
      },
    });
    const deps = { ...makeDeps(session, { isOrchestrator: true }), handleSdkBrowserMessage: vi.fn(() => false) };
    const adapter = makeAdapterMock();
    attachClaudeSdkAdapterLifecycle("s1", adapter, deps);

    adapter.emitBrowserMessage({
      type: "session_init",
      session: { session_id: "cli-session", model: "claude-opus", cwd: "/elsewhere", permissionMode: "default" },
    });

    const sent = deps.broadcastToBrowsers.mock.calls.at(-1)?.[1];
    expect(sent.type).toBe("session_init");
    expect(sent.session).toMatchObject({
      session_id: "s1",
      model: "claude-opus",
      cwd: "/repo",
      permissionMode: "bypassPermissions",
      expandedMessages: { "report-1": 5 },
      starredMessages: { u1: { messageId: "u1" } },
      isOrchestrator: true,
    });
    // Server-only state stays out of browser payloads.
    expect(sent.session.leaderOpenThreadTabs).toBeUndefined();
  });

  it("republishes the session row when the current adapter's background jobs change", () => {
    // Sidebar and board rows name an idle session's background jobs, so a job
    // starting or ending must republish the row; a replaced adapter must not.
    const session = makeSession();
    const deps = makeDeps(session);
    const adapter1 = makeAdapterMock();
    attachClaudeSdkAdapterLifecycle("s1", adapter1, deps);
    adapter1.emitBackgroundTasksChanged();
    expect(deps.invalidateSessionNavigation).toHaveBeenCalledWith("s1");

    const adapter2 = makeAdapterMock();
    attachClaudeSdkAdapterLifecycle("s1", adapter2, deps);
    deps.invalidateSessionNavigation.mockClear();
    adapter1.emitBackgroundTasksChanged();
    expect(deps.invalidateSessionNavigation).not.toHaveBeenCalled();
    adapter2.emitBackgroundTasksChanged();
    expect(deps.invalidateSessionNavigation).toHaveBeenCalledTimes(1);
  });

  // A Claude process takes its sub-agents with it. The tasks it reports are
  // recorded, and the record learns when that process is gone: it ended, or a
  // new one started without taking it over (a taken-over one keeps them).
  it("passes reported background tasks on, and says when the process that ran them is gone", () => {
    const session = makeSession();
    const deps = {
      ...makeDeps(session),
      backgroundTasksReported: vi.fn(),
      backendProcessStarted: vi.fn(),
      backendProcessEnded: vi.fn(),
    };
    const tasks = [{ taskId: "a1", description: "Formalize batch", startedAt: 0, kind: "agent" }];

    attachClaudeSdkAdapterLifecycle("s1", { ...makeAdapterMock(), reattached: true }, deps);
    expect(deps.backendProcessStarted).not.toHaveBeenCalled();

    const adapter = { ...makeAdapterMock(), getBackgroundTasks: () => ({ tasks, changedAt: 1 }) };
    attachClaudeSdkAdapterLifecycle("s1", adapter, deps);
    expect(deps.backendProcessStarted).toHaveBeenCalledWith("s1");

    adapter.emitBackgroundTasksChanged("reported");
    expect(deps.backgroundTasksReported).toHaveBeenCalledWith("s1", tasks);
    // Ending with the process is not a report that the tasks finished.
    adapter.emitBackgroundTasksChanged("process_ended");
    expect(deps.backgroundTasksReported).toHaveBeenCalledTimes(1);
    adapter.emitDisconnect();
    expect(deps.backendProcessEnded).toHaveBeenCalledWith("s1");
  });

  // The idle limit stopped this session; telling it about its stopped
  // sub-agents queues input and clears that mark, so it is relaunched.
  it("tells the session about stopped background tasks before deciding whether to relaunch it", () => {
    const session = makeSession({ browserSockets: new Set() });
    const launcherInfo = { killedByIdleManager: true };
    const deps = {
      ...makeDeps(session, launcherInfo),
      backendProcessEnded: vi.fn(() => {
        launcherInfo.killedByIdleManager = false;
        session.pendingMessages.push(JSON.stringify({ type: "user_message", content: "stopped tasks" }));
      }),
    };
    const adapter = makeAdapterMock();
    attachClaudeSdkAdapterLifecycle("s1", adapter, deps);
    session.pendingMessages.length = 0;
    deps.requestCliRelaunch.mockClear();

    adapter.emitDisconnect();
    expect(deps.requestCliRelaunch).toHaveBeenCalledWith("s1");
  });

  it("ignores stale adapter callbacks after a replacement adapter attaches", () => {
    const session = makeSession();
    const deps = makeDeps(session);
    const adapter1 = makeAdapterMock();
    attachClaudeSdkAdapterLifecycle("s1", adapter1, deps);

    const adapter2 = makeAdapterMock();
    attachClaudeSdkAdapterLifecycle("s1", adapter2, deps);

    deps.broadcastToBrowsers.mockClear();
    deps.handleSdkBrowserMessage.mockClear();
    deps.requestCliRelaunch.mockClear();
    deps.setGenerating.mockClear();

    adapter1.emitBrowserMessage({ type: "assistant", message: { content: [] } });
    adapter1.emitDisconnect();
    adapter1.emitInitError("stale failure");
    adapter1.emitSessionMeta({ cliSessionId: "stale-cli-id", model: "stale-model" });

    expect(deps.handleSdkBrowserMessage).not.toHaveBeenCalled();
    expect(deps.requestCliRelaunch).not.toHaveBeenCalled();
    expect(deps.setGenerating).not.toHaveBeenCalled();
    expect(deps.broadcastToBrowsers).not.toHaveBeenCalled();
    expect(deps.setCliSessionId).not.toHaveBeenCalled();
    expect(session.state.model).toBeUndefined();
    expect(session.claudeSdkAdapter).toBe(adapter2);
  });

  it("does not let a stale replay timer flush through an old adapter after replacement", () => {
    vi.useFakeTimers();

    const session = makeSession({
      messageHistory: [{ type: "assistant", message: { id: "a1", content: [] } }],
      pendingMessages: [JSON.stringify({ type: "user", message: { role: "user", content: "queued" } })],
    });
    const deps = makeDeps(session, { cliSessionId: "resume-cli-id" });
    const adapter1 = makeAdapterMock();
    attachClaudeSdkAdapterLifecycle("s1", adapter1, deps);

    adapter1.emitBrowserMessage({ type: "status_change", status: "running" });
    expect(session.cliResuming).toBe(true);

    const adapter2 = makeAdapterMock();
    attachClaudeSdkAdapterLifecycle("s1", adapter2, deps);
    adapter1.sendBrowserMessage.mockClear();

    vi.advanceTimersByTime(2000);

    // The replacement adapter runs its own quiet period from attach, so the
    // queued input is delivered through it, never through the old adapter.
    expect(adapter1.sendBrowserMessage).not.toHaveBeenCalled();
    expect(session.claudeSdkAdapter).toBe(adapter2);
    expect(adapter2.sendBrowserMessage).toHaveBeenCalledWith({ type: "user_message", content: "queued" });
    expect(session.cliResuming).toBe(false);
  });

  // Input held while the session's host was offline goes to the backend still
  // running there once the host is back, but never while a resume replays.
  it("flushes messages held while the host was offline to the attached backend", () => {
    const held = JSON.stringify({ type: "user_message", content: "while away" });
    const session = makeSession();
    const deps = makeDeps(session);
    const adapter = makeAdapterMock();
    attachClaudeSdkAdapterLifecycle("s1", adapter, deps);
    adapter.sendBrowserMessage.mockClear();

    session.pendingMessages.push(held);
    session.cliResuming = true;
    flushHeldSdkMessages(session);
    expect(adapter.sendBrowserMessage).not.toHaveBeenCalled();

    session.cliResuming = false;
    flushHeldSdkMessages(session);
    expect(adapter.sendBrowserMessage).toHaveBeenCalledWith({ type: "user_message", content: "while away" });
    expect(session.pendingMessages).toEqual([]);
  });

  // A host that comes back restarted has lost the backend: its disconnect must
  // relaunch the session even with no browser open, so the held input arrives.
  it("relaunches a session holding input when its backend disconnects without a browser", () => {
    const session = makeSession({ browserSockets: new Set() });
    const deps = makeDeps(session);
    const adapter = makeAdapterMock();
    attachClaudeSdkAdapterLifecycle("s1", adapter, deps);
    deps.requestCliRelaunch.mockClear();

    session.pendingMessages.push(JSON.stringify({ type: "user_message", content: "while away" }));
    adapter.emitDisconnect();
    expect(deps.requestCliRelaunch).toHaveBeenCalledWith("s1");
    expect(session.pendingMessages).toHaveLength(1);
  });

  it("requests relaunch on init error for an active browser session", () => {
    const session = makeSession();
    const deps = makeDeps(session);
    const adapter = makeAdapterMock();

    attachClaudeSdkAdapterLifecycle("s1", adapter, deps);
    deps.broadcastToBrowsers.mockClear();
    deps.requestCliRelaunch.mockClear();

    adapter.emitInitError("Transport closed");

    expect(session.claudeSdkAdapter).toBeNull();
    expect(session.cliInitReceived).toBe(false);
    expect(session.consecutiveAdapterFailures).toBe(1);
    expect(session.lastAdapterFailureAt).not.toBeNull();
    expect(deps.markTurnInterrupted).toHaveBeenCalledWith(session, "system");
    expect(deps.setGenerating).toHaveBeenCalledWith(session, false, "sdk_init_error");
    expect(deps.requestCliRelaunch).toHaveBeenCalledWith("s1");
    expect(deps.broadcastToBrowsers).toHaveBeenCalledWith(
      session,
      expect.objectContaining({ type: "backend_disconnected" }),
    );
    expect(deps.broadcastToBrowsers).toHaveBeenCalledWith(
      session,
      expect.objectContaining({ type: "status_change", status: "idle" }),
    );
  });

  it("applies the same relaunch cap to init errors as disconnects", () => {
    const session = makeSession();
    const deps = makeDeps(session);

    for (let i = 0; i < 4; i++) {
      const adapter = makeAdapterMock();
      attachClaudeSdkAdapterLifecycle("s1", adapter, deps);
      adapter.emitInitError(`failure-${i + 1}`);
    }

    expect(deps.requestCliRelaunch).toHaveBeenCalledTimes(3);
    expect(deps.broadcastToBrowsers).toHaveBeenCalledWith(
      session,
      expect.objectContaining({
        type: "error",
        message: expect.stringContaining("Session stopped after 3 consecutive launch failures"),
      }),
    );
  });

  // A Claude process taken over after a server restart sends nothing until its
  // turn produces output, so the turn its history shows open must show as
  // running from the takeover, not only once more output arrives.
  it("marks a taken-over Claude process running when its history shows an open turn", () => {
    const openTurn = [
      { type: "user_message", content: "first", timestamp: 1 },
      { type: "result", data: {} },
      { type: "user_message", content: "second", timestamp: 2 },
    ];
    const reattached = makeSession({ messageHistory: openTurn, isGenerating: false });
    const reattachedDeps = makeDeps(reattached);
    attachClaudeSdkAdapterLifecycle("s1", { ...makeAdapterMock(), reattached: true }, reattachedDeps);
    expect(reattachedDeps.setGenerating).toHaveBeenCalledWith(reattached, true, "claude_reattach");
    expect(reattachedDeps.broadcastToBrowsers).toHaveBeenCalledWith(reattached, {
      type: "status_change",
      status: "running",
    });

    // A finished last turn stays idle.
    const finished = makeSession({ messageHistory: openTurn.slice(0, 2), isGenerating: false });
    const finishedDeps = makeDeps(finished);
    attachClaudeSdkAdapterLifecycle("s1", { ...makeAdapterMock(), reattached: true }, finishedDeps);
    expect(finishedDeps.setGenerating).not.toHaveBeenCalled();

    // A fresh (resumed) process restarts no turn: the restart interrupted it.
    const relaunched = makeSession({ messageHistory: openTurn, isGenerating: false });
    const relaunchedDeps = makeDeps(relaunched);
    attachClaudeSdkAdapterLifecycle("s1", makeAdapterMock(), relaunchedDeps);
    expect(relaunchedDeps.setGenerating).not.toHaveBeenCalled();
  });

  // Verifies that stale pendingPermissions are cleared when the SDK adapter
  // disconnects, preventing takode answer from resolving the wrong request_id
  // after a reconnect.
  it("clears pending permissions and broadcasts cancellation on adapter disconnect", () => {
    const session = makeSession();
    session.pendingPermissions.set("req-stale", {
      request_id: "req-stale",
      tool_name: "ExitPlanMode",
      input: { plan: "old plan" },
      tool_use_id: "tool-1",
      timestamp: 1000,
    });
    const deps = makeDeps(session);
    const adapter = makeAdapterMock();
    attachClaudeSdkAdapterLifecycle("s1", adapter, deps);

    adapter.emitDisconnect();

    expect(session.pendingPermissions.size).toBe(0);
    expect(deps.broadcastToBrowsers).toHaveBeenCalledWith(session, {
      type: "permission_cancelled",
      request_id: "req-stale",
    });
    expect(deps.persistSession).toHaveBeenCalledWith(session);
  });
});
