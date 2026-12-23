/**
 * Tests for the generation lifecycle's queued turn handling (q-307).
 *
 * Validates that:
 * - On "result" reason: next queued turn is promoted (existing behavior)
 * - On recovery reasons: ALL queued turns are drained (not promoted)
 * - On other reasons: queued turns are left alone (no drain, no promote)
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  setGenerating,
  markRunningFromUserDispatch,
  markTurnInterrupted,
  runStuckSessionWatchdogSweep,
  RECOVERY_REASONS,
  type GenerationLifecycleSession,
  type GenerationLifecycleDeps,
  type StuckWatchdogSession,
  type StuckWatchdogDeps,
} from "./generation-lifecycle.js";
import { deriveActiveTurnRoute } from "./browser-transport-controller.js";
import { currentPicture, observeScreen, watchScreen } from "./screen-preview.js";
import type { SessionNotification } from "../session-types.js";

// ─── Helpers ───────────────────────────────────────────────────────────────────

function makeSession(overrides: Partial<GenerationLifecycleSession> = {}): GenerationLifecycleSession {
  return {
    id: "test-session",
    isGenerating: false,
    generationStartedAt: null,
    stuckNotifiedAt: null,
    questStatusAtTurnStart: null,
    messageCountAtTurnStart: 0,
    interruptedDuringTurn: false,
    interruptSourceDuringTurn: null,
    compactedDuringTurn: false,
    provisionalStuckRecovery: null,
    userMessageIdsThisTurn: [],
    activeTurnRoute: null,
    queuedTurnStarts: 0,
    queuedTurnReasons: [],
    queuedTurnUserMessageIds: [],
    queuedTurnInterruptSources: [],
    queuedTurnActiveRoutes: [],
    optimisticRunningTimer: null,
    state: {},
    messageHistory: [],
    ...overrides,
  };
}

function makeDeps(
  overrides: Partial<GenerationLifecycleDeps<GenerationLifecycleSession>> = {},
): GenerationLifecycleDeps<GenerationLifecycleSession> {
  const sessions = new Map<string, GenerationLifecycleSession>();
  return {
    sessions,
    userMessageRunningTimeoutMs: 30_000,
    broadcastStatus: vi.fn(),
    persistSession: vi.fn(),
    onSessionActivityStateChanged: vi.fn(),
    emitTakodeEvent: vi.fn(),
    buildTurnToolSummary: vi.fn().mockReturnValue({}),
    ...overrides,
  };
}

function makeStuckWatchdogSession(overrides: Partial<StuckWatchdogSession> = {}): StuckWatchdogSession {
  const base = makeSession();
  return {
    ...base,
    backendType: "codex",
    pendingCodexInputs: [],
    codexAdapter: null,
    toolStartTimes: new Map(),
    lastCliMessageAt: 0,
    lastToolProgressAt: 0,
    state: {
      cwd: "/repo",
      backend_state: "connected",
    },
    ...overrides,
  };
}

function makeStuckWatchdogDeps(
  overrides: Partial<StuckWatchdogDeps<StuckWatchdogSession>> = {},
): StuckWatchdogDeps<StuckWatchdogSession> {
  return {
    stuckPendingDeliveryMs: 60_000,
    stuckThresholdMs: 120_000,
    autoRecoverMs: 300_000,
    autoRecoverOrchestratorMs: 120_000,
    requestCodexAutoRecovery: vi.fn(),
    broadcastMessage: vi.fn(),
    backendConnected: vi.fn(() => false),
    markTurnInterrupted: vi.fn(),
    setGenerating: vi.fn(),
    ...overrides,
  };
}

/** Helper: put the session into generating state with N queued turns. */
function setupWithQueuedTurns(
  session: GenerationLifecycleSession,
  deps: GenerationLifecycleDeps<GenerationLifecycleSession>,
  queueCount: number,
): void {
  // Start the first (current) generation
  deps.sessions.set(session.id, session);
  setGenerating(deps, session, true, "initial");

  // Queue additional turns
  for (let i = 0; i < queueCount; i++) {
    markRunningFromUserDispatch(deps, session, `queued_msg_${i}`);
  }
  expect(session.isGenerating).toBe(true);
  expect(session.queuedTurnStarts).toBe(queueCount);
}

// ─── Tests ────────────────────────────────────────────────────────────────────

it.each(["result", "cli_disconnect", "interrupt"])("clears the visible screen on %s", (reason) => {
  // A stopped/crashed worker cannot send a final close-tab notification.
  // Readers of the leader thread must still lose the picture immediately.
  const session = makeSession();
  const deps = makeDeps();
  const changed = vi.fn();
  const stop = watchScreen(session, changed);
  setGenerating(deps, session, true, "start");
  observeScreen(
    session,
    [
      { type: "tool_use", id: "open", name: "mcp:node_repl:js", input: {} },
      {
        type: "tool_result",
        tool_use_id: "open",
        content: JSON.stringify({
          _meta: { "codex/toolSurface": { kind: "browserUse", screenshot: { url: "data:image/jpeg;base64,YWJj" } } },
        }),
      },
    ],
    "main",
    Date.now(),
  );
  expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ id: "open" }));
  setGenerating(deps, session, false, reason);
  expect(changed).toHaveBeenLastCalledWith(null);
  expect(currentPicture(session)).toBeNull();
  stop();
});

describe("recent ask streamed response lifecycle", () => {
  it("clears ephemeral streamed-response boundaries at turn start and end", () => {
    const session = makeSession({ recentAskVisibleResponseThreads: new Set(["q-1"]) });
    const deps = makeDeps();
    deps.sessions.set(session.id, session);

    setGenerating(deps, session, true, "start");
    expect(session.recentAskVisibleResponseThreads).toEqual(new Set());
    session.recentAskVisibleResponseThreads?.add("main");
    setGenerating(deps, session, false, "result");
    expect(session.recentAskVisibleResponseThreads).toEqual(new Set());
  });
});

describe("setGenerating(false) — queued turn handling", () => {
  let session: GenerationLifecycleSession;
  let deps: GenerationLifecycleDeps<GenerationLifecycleSession>;

  beforeEach(() => {
    session = makeSession();
    deps = makeDeps();
    deps.sessions.set(session.id, session);
  });

  it("promotes next queued turn on 'result' reason", () => {
    setupWithQueuedTurns(session, deps, 2);

    // End current turn with "result" — should promote next queued turn
    setGenerating(deps, session, false, "result");

    // Session should be generating again (promoted turn)
    expect(session.isGenerating).toBe(true);
    // One queued turn was consumed, one remains
    expect(session.queuedTurnStarts).toBe(1);
  });

  it("preserves a queued Codex quest-thread active route through promotion", () => {
    const statusRoutes: unknown[] = [];
    deps = makeDeps({
      isHerdedWorker: vi.fn(() => true),
      broadcastStatus: vi.fn((targetSession, status) => {
        statusRoutes.push({
          status,
          activeTurnRoute: deriveActiveTurnRoute(targetSession as any),
        });
      }),
    });
    deps.sessions.set(session.id, session);

    markRunningFromUserDispatch(deps, session, "user_message");
    markRunningFromUserDispatch(deps, session, "user_message", null, undefined, {
      threadKey: "q-968",
      questId: "q-968",
    });

    expect(session.queuedTurnStarts).toBe(1);
    expect(session.queuedTurnActiveRoutes).toEqual([{ threadKey: "q-968", questId: "q-968" }]);

    setGenerating(deps, session, false, "result");

    expect(statusRoutes).toEqual([
      { status: "running", activeTurnRoute: { threadKey: "main" } },
      { status: "running", activeTurnRoute: { threadKey: "q-968", questId: "q-968" } },
    ]);
    expect(session.activeTurnRoute).toEqual({ threadKey: "q-968", questId: "q-968" });
    expect(session.userMessageIdsThisTurn).toEqual([]);
  });

  it("preserves retained Codex reasoning rows across turn boundaries and clears only same-thread user activity", () => {
    deps = makeDeps({ isHerdedWorker: vi.fn(() => true) });
    deps.sessions.set(session.id, session);
    session.codexReasoningPreviews = {
      main: { text: "Main reasoning", updatedAt: 1, threadKey: "main" },
      "q-968": { text: "Quest reasoning", updatedAt: 2, threadKey: "q-968", questId: "q-968" },
    };
    session.activeCodexReasoningPreview = { text: "Main reasoning", updatedAt: 1, threadKey: "main" };

    markRunningFromUserDispatch(deps, session, "user_message", null, undefined, { threadKey: "main" });

    expect(session.activeCodexReasoningPreview).toBeNull();
    expect(session.codexReasoningPreviews).toEqual({
      "q-968": { text: "Quest reasoning", updatedAt: 2, threadKey: "q-968", questId: "q-968" },
    });
    session.activeCodexReasoningPreview = { text: "Current reasoning", updatedAt: 3, threadKey: "main" };
    session.codexReasoningPreviews.main = session.activeCodexReasoningPreview;
    markRunningFromUserDispatch(deps, session, "queued_message", null, undefined, {
      threadKey: "q-968",
      questId: "q-968",
    });

    setGenerating(deps, session, false, "result");

    expect(session.activeCodexReasoningPreview).toBeNull();
    expect(session.activeTurnRoute).toEqual({ threadKey: "q-968", questId: "q-968" });
    expect(session.codexReasoningPreviews).toEqual({
      main: { text: "Current reasoning", updatedAt: 3, threadKey: "main" },
    });
  });

  it("keeps leader thread statuses when a new generation starts", () => {
    const broadcastSessionUpdate = vi.fn();
    session.state.leaderThreadStatuses = {
      "q-941": {
        kind: "waiting",
        label: "Thread Waiting",
        threadKey: "q-941",
        questId: "q-941",
        summary: "waiting on review",
        messageId: "a1",
        timestamp: 10,
        updatedAt: 10,
      },
    };
    deps = makeDeps({ broadcastSessionUpdate });
    deps.sessions.set(session.id, session);

    setGenerating(deps, session, true, "initial");

    expect(session.state.leaderThreadStatuses).toEqual({
      "q-941": expect.objectContaining({ kind: "waiting", threadKey: "q-941" }),
    });
    expect(broadcastSessionUpdate).not.toHaveBeenCalled();
  });

  it("keeps leader thread statuses when a queued turn is promoted", () => {
    const broadcastSessionUpdate = vi.fn();
    setupWithQueuedTurns(session, deps, 1);
    session.state.leaderThreadStatuses = {
      main: {
        kind: "ready",
        label: "Thread Ready",
        threadKey: "main",
        summary: "ready for review",
        messageId: "a1",
        timestamp: 10,
        updatedAt: 10,
      },
    };
    deps.broadcastSessionUpdate = broadcastSessionUpdate;

    setGenerating(deps, session, false, "result");

    expect(session.isGenerating).toBe(true);
    expect(session.state.leaderThreadStatuses).toEqual({
      main: expect.objectContaining({ kind: "ready", threadKey: "main" }),
    });
    expect(broadcastSessionUpdate).not.toHaveBeenCalled();
  });

  it("drains ALL queued turns on 'stuck_auto_recovery' reason", () => {
    setupWithQueuedTurns(session, deps, 3);

    setGenerating(deps, session, false, "stuck_auto_recovery");

    // Session should be idle — no promotion, all drained
    expect(session.isGenerating).toBe(false);
    expect(session.queuedTurnStarts).toBe(0);
    expect(session.queuedTurnReasons).toEqual([]);
  });

  it("drains ALL queued turns on 'system_init_reset' reason", () => {
    setupWithQueuedTurns(session, deps, 2);

    setGenerating(deps, session, false, "system_init_reset");

    expect(session.isGenerating).toBe(false);
    expect(session.queuedTurnStarts).toBe(0);
  });

  it("drains ALL queued turns on 'cli_disconnect' reason", () => {
    setupWithQueuedTurns(session, deps, 1);

    setGenerating(deps, session, false, "cli_disconnect");

    expect(session.isGenerating).toBe(false);
    expect(session.queuedTurnStarts).toBe(0);
  });

  it("drains ALL queued turns on 'user_message_timeout' reason", () => {
    setupWithQueuedTurns(session, deps, 2);

    setGenerating(deps, session, false, "user_message_timeout");

    expect(session.isGenerating).toBe(false);
    expect(session.queuedTurnStarts).toBe(0);
  });

  it("preserves queued lifecycle entries when live Codex recovery retries before drain", () => {
    const recoverPendingCodexTurnBeforeQueueDrain = vi.fn(() => true);
    deps = makeDeps({ recoverPendingCodexTurnBeforeQueueDrain });
    deps.sessions.set(session.id, session);
    setupWithQueuedTurns(session, deps, 2);

    setGenerating(deps, session, false, "user_message_timeout");

    expect(recoverPendingCodexTurnBeforeQueueDrain).toHaveBeenCalledWith(session, "user_message_timeout");
    expect(session.isGenerating).toBe(false);
    expect(session.queuedTurnStarts).toBe(2);
    expect(session.queuedTurnReasons).toEqual(["queued_msg_0", "queued_msg_1"]);
  });

  it("leaves queued turns alone on non-recovery, non-result reason", () => {
    // For reasons like "interrupt" that don't indicate a dead CLI,
    // queued turns should remain for the CLI to process later.
    setupWithQueuedTurns(session, deps, 2);

    setGenerating(deps, session, false, "some_other_reason");

    expect(session.isGenerating).toBe(false);
    // Queued turns should be untouched
    expect(session.queuedTurnStarts).toBe(2);
  });

  it("handles drain with no queued turns gracefully", () => {
    // Start generating with no queued turns
    setGenerating(deps, session, true, "initial");

    // Should not throw
    setGenerating(deps, session, false, "stuck_auto_recovery");

    expect(session.isGenerating).toBe(false);
    expect(session.queuedTurnStarts).toBe(0);
  });

  it("runs the end-of-generation hook after turn teardown completes", () => {
    // WsBridge now hangs history-byte recompute and Codex image-stage cleanup
    // off the shared lifecycle hook instead of a local wrapper method.
    const onGenerationStopped = vi.fn();
    deps = makeDeps({ onGenerationStopped });
    deps.sessions.set(session.id, session);

    setGenerating(deps, session, true, "initial");
    setGenerating(deps, session, false, "result");

    expect(onGenerationStopped).toHaveBeenCalledWith(session, "result");
  });

  it("suppresses external turn_end for Codex retry-boundary cleanup while preserving local teardown", () => {
    const onGenerationStopped = vi.fn();
    const onOrchestratorTurnEnd = vi.fn();
    const recordGenerationEnded = vi.fn();
    deps = makeDeps({
      onGenerationStopped,
      onOrchestratorTurnEnd,
      recordGenerationEnded,
      buildTurnToolSummary: vi.fn(() => ({ msgRange: { from: 0, to: 4 }, tools: { Bash: 1 } })),
    });
    deps.sessions.set(session.id, session);

    markRunningFromUserDispatch(deps, session, "leader_message", null, 0, {
      threadKey: "q-1659",
      questId: "q-1659",
    });
    session.compactedDuringTurn = true;

    setGenerating(deps, session, false, "codex_retry_pending_turn_restart");

    const turnEndCalls = vi.mocked(deps.emitTakodeEvent).mock.calls.filter(([, eventType]) => eventType === "turn_end");
    expect(turnEndCalls).toHaveLength(0);
    expect(onOrchestratorTurnEnd).not.toHaveBeenCalled();
    expect(recordGenerationEnded).toHaveBeenCalledWith(session, "codex_retry_pending_turn_restart", expect.any(Number));
    expect(onGenerationStopped).toHaveBeenCalledWith(session, "codex_retry_pending_turn_restart");
    expect(session.isGenerating).toBe(false);
    expect(session.generationStartedAt).toBeNull();
    expect(session.activeTurnRoute).toBeNull();
    expect(session.compactedDuringTurn).toBe(false);
    expect(session.userMessageIdsThisTurn).toEqual([0]);
  });

  it.each([
    ["codex_provider_result_retry", "proof-gated provider result retry cleanup"],
    ["codex_steer_no_active_turn", "provider-confirmed inactive turn handoff"],
    ["codex_init_error", "transient init failure cleanup"],
    ["codex_recovery_suppressed", "exhausted init recovery cleanup"],
    ["codex_interrupted_turn_continuation", "separately owned interrupted-turn continuation"],
  ])("suppresses external turn_end for %s while preserving local teardown", (reason, _label) => {
    const onGenerationStopped = vi.fn();
    const onOrchestratorTurnEnd = vi.fn();
    const recordGenerationEnded = vi.fn();
    deps = makeDeps({
      onGenerationStopped,
      onOrchestratorTurnEnd,
      recordGenerationEnded,
      buildTurnToolSummary: vi.fn(() => ({})),
    });
    deps.sessions.set(session.id, session);

    markRunningFromUserDispatch(deps, session, "leader_message", null, 0, {
      threadKey: "q-1718",
      questId: "q-1718",
    });

    setGenerating(deps, session, false, reason);

    const turnEndCalls = vi.mocked(deps.emitTakodeEvent).mock.calls.filter(([, eventType]) => eventType === "turn_end");
    expect(turnEndCalls).toHaveLength(0);
    expect(onOrchestratorTurnEnd).not.toHaveBeenCalled();
    expect(recordGenerationEnded).toHaveBeenCalledWith(session, reason, expect.any(Number));
    expect(onGenerationStopped).toHaveBeenCalledWith(session, reason);
    expect(session.isGenerating).toBe(false);
    expect(session.generationStartedAt).toBeNull();
    expect(session.activeTurnRoute).toBeNull();
  });

  it("preserves normal result turn_end events with activity metadata", () => {
    deps = makeDeps({
      buildTurnToolSummary: vi.fn(() => ({
        msgRange: { from: 2, to: 30 },
        tools: { Bash: 7, view_image: 4 },
        resultPreview: "Alignment read-in ready",
      })),
    });
    deps.sessions.set(session.id, session);

    markRunningFromUserDispatch(deps, session, "leader_message", null, 0, {
      threadKey: "q-1717",
      questId: "q-1717",
    });
    setGenerating(deps, session, false, "result");

    expect(deps.emitTakodeEvent).toHaveBeenLastCalledWith(
      session.id,
      "turn_end",
      expect.objectContaining({
        reason: "result",
        msgRange: { from: 2, to: 30 },
        tools: { Bash: 7, view_image: 4 },
        resultPreview: "Alignment read-in ready",
        turn_source: "unknown",
        threadKey: "q-1717",
        questId: "q-1717",
      }),
    );
  });

  it("names the Work note a turn handed its quest to Memory with, in that turn's event only", () => {
    // Workers often left the note's number out of their final message; the hand-off already knows it.
    session.workNoteHandedOff = { questId: "q-42", index: 3 };
    for (const expected of [{ questId: "q-42", phaseNote: { phaseId: "work", index: 3 } }, undefined]) {
      markRunningFromUserDispatch(deps, session, "leader_message", null, 0);
      setGenerating(deps, session, false, "result");
      const data = vi.mocked(deps.emitTakodeEvent).mock.lastCall![2];
      expect(data.phaseNote).toEqual(expected?.phaseNote);
      expect(data.questId).toEqual(expected?.questId);
    }
  });

  it("adds the quiet decision to turn_end using the finished turn's data and start time", () => {
    // The resolver sees the same turn data the leader would get, so its overrides
    // (failed, asked, changed quest, ...) judge the actual turn.
    const resolveQuietTurn = vi.fn(() => ({ quiet: { summary: "nothing new" } }));
    deps = makeDeps({ resolveQuietTurn, buildTurnToolSummary: vi.fn(() => ({ msgRange: { from: 1, to: 4 } })) });
    deps.sessions.set(session.id, session);

    markRunningFromUserDispatch(deps, session, "timer", null, 0);
    const startedAt = session.generationStartedAt;
    setGenerating(deps, session, false, "result");

    expect(resolveQuietTurn).toHaveBeenCalledWith(
      session,
      expect.objectContaining({ reason: "result", msgRange: { from: 1, to: 4 } }),
      startedAt,
    );
    expect(deps.emitTakodeEvent).toHaveBeenLastCalledWith(
      session.id,
      "turn_end",
      expect.objectContaining({ reason: "result", quiet: { summary: "nothing new" } }),
    );
  });

  it("labels a same-route decision pause and only the first later leader response turn as resumed", () => {
    const route = { threadKey: "q-2011", questId: "q-2011" };
    const notification: SessionNotification = {
      id: "n-1",
      category: "needs-input",
      timestamp: 1_200,
      messageId: "assistant-anchor",
      threadKey: "q-2011",
      questId: "q-2011",
      done: true,
    };
    const waitingSession = makeSession({
      isGenerating: true,
      generationStartedAt: 1_000,
      activeTurnRoute: route,
      notifications: [notification],
      messageHistory: [{ type: "assistant", timestamp: 1_100, message: { id: "assistant-anchor" } }],
    });
    const waitingDeps = makeDeps();
    waitingDeps.sessions.set(waitingSession.id, waitingSession);

    setGenerating(waitingDeps, waitingSession, false, "result");

    expect(waitingDeps.emitTakodeEvent).toHaveBeenLastCalledWith(
      waitingSession.id,
      "turn_end",
      expect.objectContaining({ awaiting_decision: true, threadKey: "q-2011", questId: "q-2011" }),
    );
    expect(vi.mocked(waitingDeps.emitTakodeEvent).mock.calls.at(-1)?.[2]).not.toHaveProperty("resumed_after_decision");
    expect(notification.herdDecisionWaitReportedAt).toEqual(expect.any(Number));

    const resumedSession = makeSession({
      isGenerating: true,
      generationStartedAt: 2_000,
      activeTurnRoute: route,
      notifications: [notification],
      userMessageIdsThisTurn: [1],
      messageHistory: [
        { type: "assistant", timestamp: 1_100, message: { id: "assistant-anchor" } },
        {
          type: "user_message",
          timestamp: 2_100,
          content: "yes",
          agentSource: { sessionId: "leader-session", sessionLabel: "#2220" },
          threadKey: "q-2011",
          questId: "q-2011",
        },
      ],
    });
    const resumedDeps = makeDeps();
    resumedDeps.sessions.set(resumedSession.id, resumedSession);

    setGenerating(resumedDeps, resumedSession, false, "result");

    expect(resumedDeps.emitTakodeEvent).toHaveBeenLastCalledWith(
      resumedSession.id,
      "turn_end",
      expect.objectContaining({ resumed_after_decision: true, threadKey: "q-2011", questId: "q-2011" }),
    );
    expect(vi.mocked(resumedDeps.emitTakodeEvent).mock.calls.at(-1)?.[2]).not.toHaveProperty("awaiting_decision");
    expect(notification.herdDecisionResumeReportedAt).toEqual(expect.any(Number));

    const laterSession = makeSession({
      isGenerating: true,
      generationStartedAt: 3_000,
      activeTurnRoute: route,
      notifications: [notification],
      userMessageIdsThisTurn: [2],
      messageHistory: [
        resumedSession.messageHistory[0],
        resumedSession.messageHistory[1],
        {
          type: "user_message",
          timestamp: 3_100,
          content: "continue",
          agentSource: { sessionId: "leader-session", sessionLabel: "#2220" },
          threadKey: "q-2011",
          questId: "q-2011",
        },
      ],
    });
    const laterDeps = makeDeps();
    laterDeps.sessions.set(laterSession.id, laterSession);

    setGenerating(laterDeps, laterSession, false, "result");

    expect(vi.mocked(laterDeps.emitTakodeEvent).mock.calls.at(-1)?.[2]).not.toHaveProperty("resumed_after_decision");
  });

  it("marks only the exact notification resumed when a route has multiple decision waits", () => {
    const route = { threadKey: "q-2011", questId: "q-2011" };
    const first: SessionNotification = {
      id: "n-1",
      category: "needs-input",
      timestamp: 1_200,
      messageId: "assistant-1",
      threadKey: "q-2011",
      questId: "q-2011",
      done: true,
      herdDecisionWaitReportedAt: 1_500,
    };
    const second: SessionNotification = {
      id: "n-2",
      category: "needs-input",
      timestamp: 1_300,
      messageId: "assistant-2",
      threadKey: "q-2011",
      questId: "q-2011",
      done: false,
      herdDecisionWaitReportedAt: 1_600,
    };
    const session = makeSession({
      isGenerating: true,
      generationStartedAt: 2_000,
      activeTurnRoute: route,
      notifications: [first, second],
      userMessageIdsThisTurn: [2],
      messageHistory: [
        { type: "assistant", timestamp: 1_100, message: { id: "assistant-1" } },
        { type: "assistant", timestamp: 1_200, message: { id: "assistant-2" } },
        {
          type: "user_message",
          timestamp: 2_100,
          content: "yes to the first question",
          replyContext: { notificationId: "n-1" },
          agentSource: { sessionId: "leader-session" },
          threadKey: "q-2011",
          questId: "q-2011",
        },
      ],
    });
    const deps = makeDeps();
    deps.sessions.set(session.id, session);

    setGenerating(deps, session, false, "result");

    expect(vi.mocked(deps.emitTakodeEvent).mock.calls.at(-1)?.[2]).toEqual(
      expect.objectContaining({ resumed_after_decision: true }),
    );
    expect(first.herdDecisionResumeReportedAt).toEqual(expect.any(Number));
    expect(second.herdDecisionResumeReportedAt).toBeUndefined();
  });

  it("does not infer which decision resumed from an ambiguous plain same-route continuation", () => {
    const route = { threadKey: "q-2011", questId: "q-2011" };
    const notifications: SessionNotification[] = [
      {
        id: "n-1",
        category: "needs-input",
        timestamp: 1_200,
        messageId: "assistant-1",
        threadKey: "q-2011",
        questId: "q-2011",
        done: true,
        herdDecisionWaitReportedAt: 1_500,
      },
      {
        id: "n-2",
        category: "needs-input",
        timestamp: 1_300,
        messageId: "assistant-2",
        threadKey: "q-2011",
        questId: "q-2011",
        done: true,
        herdDecisionWaitReportedAt: 1_600,
      },
    ];
    const session = makeSession({
      isGenerating: true,
      generationStartedAt: 2_000,
      activeTurnRoute: route,
      notifications,
      userMessageIdsThisTurn: [2],
      messageHistory: [
        { type: "assistant", timestamp: 1_100, message: { id: "assistant-1" } },
        { type: "assistant", timestamp: 1_200, message: { id: "assistant-2" } },
        {
          type: "user_message",
          timestamp: 2_100,
          content: "continue",
          agentSource: { sessionId: "leader-session" },
          threadKey: "q-2011",
          questId: "q-2011",
        },
      ],
    });
    const deps = makeDeps();
    deps.sessions.set(session.id, session);

    setGenerating(deps, session, false, "result");

    expect(vi.mocked(deps.emitTakodeEvent).mock.calls.at(-1)?.[2]).not.toHaveProperty("resumed_after_decision");
    expect(notifications.every((notification) => notification.herdDecisionResumeReportedAt === undefined)).toBe(true);
  });

  it("does not label a turn waiting when its same-route response is already queued", () => {
    const route = { threadKey: "q-2011", questId: "q-2011" };
    const session = makeSession({
      isGenerating: true,
      generationStartedAt: 1_000,
      activeTurnRoute: route,
      notifications: [
        {
          id: "n-1",
          category: "needs-input",
          timestamp: 1_200,
          messageId: "assistant-anchor",
          threadKey: "q-2011",
          questId: "q-2011",
        },
      ],
      queuedTurnStarts: 1,
      queuedTurnReasons: ["user_message"],
      queuedTurnUserMessageIds: [[1]],
      queuedTurnInterruptSources: ["leader"],
      queuedTurnActiveRoutes: [route],
      messageHistory: [
        { type: "assistant", timestamp: 1_100, message: { id: "assistant-anchor" } },
        {
          type: "user_message",
          timestamp: 1_300,
          content: "yes",
          replyContext: { notificationId: "n-1" },
          agentSource: { sessionId: "leader-session" },
          threadKey: "q-2011",
          questId: "q-2011",
        },
      ],
    });
    const deps = makeDeps();
    deps.sessions.set(session.id, session);

    setGenerating(deps, session, false, "result");

    expect(vi.mocked(deps.emitTakodeEvent).mock.calls.at(-1)?.[2]).not.toHaveProperty("awaiting_decision");
  });

  it("keeps an unanswered sibling waiting when one exact decision response is queued", () => {
    const route = { threadKey: "q-2011", questId: "q-2011" };
    const first: SessionNotification = {
      id: "n-1",
      category: "needs-input",
      timestamp: 1_200,
      messageId: "assistant-1",
      threadKey: "q-2011",
      questId: "q-2011",
      done: true,
    };
    const second: SessionNotification = {
      id: "n-2",
      category: "needs-input",
      timestamp: 1_300,
      messageId: "assistant-2",
      threadKey: "q-2011",
      questId: "q-2011",
      done: false,
    };
    const session = makeSession({
      isGenerating: true,
      generationStartedAt: 1_000,
      activeTurnRoute: route,
      notifications: [first, second],
      queuedTurnStarts: 1,
      queuedTurnReasons: ["user_message"],
      queuedTurnUserMessageIds: [[2]],
      queuedTurnInterruptSources: ["leader"],
      queuedTurnActiveRoutes: [route],
      messageHistory: [
        { type: "assistant", timestamp: 1_100, message: { id: "assistant-1" } },
        { type: "assistant", timestamp: 1_200, message: { id: "assistant-2" } },
        {
          type: "user_message",
          timestamp: 1_400,
          content: "yes to the first question",
          replyContext: { notificationId: "n-1" },
          agentSource: { sessionId: "leader-session" },
          threadKey: "q-2011",
          questId: "q-2011",
        },
      ],
    });
    const deps = makeDeps();
    deps.sessions.set(session.id, session);

    setGenerating(deps, session, false, "result");

    const turnEnd = vi.mocked(deps.emitTakodeEvent).mock.calls.findLast((call) => call[1] === "turn_end")?.[2];
    expect(turnEnd).toEqual(expect.objectContaining({ awaiting_decision: true }));
    expect(first.herdDecisionWaitReportedAt).toBeUndefined();
    expect(second.herdDecisionWaitReportedAt).toEqual(expect.any(Number));
  });

  it("keeps multiple current waits visible when a plain queued continuation is ambiguous", () => {
    const route = { threadKey: "q-2011", questId: "q-2011" };
    const notifications: SessionNotification[] = [
      {
        id: "n-1",
        category: "needs-input",
        timestamp: 1_200,
        messageId: "assistant-1",
        threadKey: "q-2011",
        questId: "q-2011",
        done: true,
      },
      {
        id: "n-2",
        category: "needs-input",
        timestamp: 1_300,
        messageId: "assistant-2",
        threadKey: "q-2011",
        questId: "q-2011",
        done: true,
      },
    ];
    const session = makeSession({
      isGenerating: true,
      generationStartedAt: 1_000,
      activeTurnRoute: route,
      notifications,
      queuedTurnStarts: 1,
      queuedTurnReasons: ["user_message"],
      queuedTurnUserMessageIds: [[2]],
      queuedTurnInterruptSources: ["leader"],
      queuedTurnActiveRoutes: [route],
      messageHistory: [
        { type: "assistant", timestamp: 1_100, message: { id: "assistant-1" } },
        { type: "assistant", timestamp: 1_200, message: { id: "assistant-2" } },
        {
          type: "user_message",
          timestamp: 1_400,
          content: "continue",
          agentSource: { sessionId: "leader-session" },
          threadKey: "q-2011",
          questId: "q-2011",
        },
      ],
    });
    const deps = makeDeps();
    deps.sessions.set(session.id, session);

    setGenerating(deps, session, false, "result");

    const turnEnd = vi.mocked(deps.emitTakodeEvent).mock.calls.findLast((call) => call[1] === "turn_end")?.[2];
    expect(turnEnd).toEqual(expect.objectContaining({ awaiting_decision: true }));
    expect(notifications.every((notification) => typeof notification.herdDecisionWaitReportedAt === "number")).toBe(
      true,
    );
  });

  it("does not label automatic turns as decision resumptions", () => {
    const notification = {
      id: "n-1",
      category: "needs-input",
      timestamp: 1_200,
      messageId: "assistant-anchor",
      threadKey: "q-2011",
      questId: "q-2011",
      herdDecisionWaitReportedAt: 1_500,
    };
    const session = makeSession({
      isGenerating: true,
      generationStartedAt: 2_000,
      activeTurnRoute: { threadKey: "q-2011", questId: "q-2011" },
      notifications: [notification],
      userMessageIdsThisTurn: [1],
      messageHistory: [
        { type: "assistant", timestamp: 1_100, message: { id: "assistant-anchor" } },
        {
          type: "user_message",
          timestamp: 2_100,
          content: "timer tick",
          agentSource: { sessionId: "timer:resume-check" },
          threadKey: "q-2011",
          questId: "q-2011",
        },
      ],
    });
    const deps = makeDeps();
    deps.sessions.set(session.id, session);

    setGenerating(deps, session, false, "result");

    const data = vi.mocked(deps.emitTakodeEvent).mock.calls.at(-1)?.[2];
    expect(data).not.toHaveProperty("awaiting_decision");
    expect(data).not.toHaveProperty("resumed_after_decision");
  });

  it("preserves explicit leader interrupt source when later system cleanup ends the turn", () => {
    setGenerating(deps, session, true, "initial");

    // A human/leader interrupt can be followed by disconnect cleanup before
    // the turn_end event is emitted. The explicit source should win.
    markTurnInterrupted(session, "leader");
    markTurnInterrupted(session, "system");
    setGenerating(deps, session, false, "cli_disconnect");

    expect(deps.emitTakodeEvent).toHaveBeenLastCalledWith(
      session.id,
      "turn_end",
      expect.objectContaining({ interrupted: true, interrupt_source: "leader" }),
    );
  });

  it("emits active quest-thread route metadata on turn_end before clearing turn state", () => {
    markRunningFromUserDispatch(deps, session, "user_message", null, 2, {
      threadKey: "q-941",
      questId: "q-941",
    });

    setGenerating(deps, session, false, "result");

    expect(deps.emitTakodeEvent).toHaveBeenLastCalledWith(
      session.id,
      "turn_end",
      expect.objectContaining({
        threadKey: "q-941",
        questId: "q-941",
      }),
    );
    expect(session.activeTurnRoute).toBeNull();
  });

  it("emits system interrupt source when no explicit human source was recorded", () => {
    setGenerating(deps, session, true, "initial");

    // Recovery-only interruptions should continue to surface as system so herd
    // summaries can distinguish them from human redirects.
    markTurnInterrupted(session, "system");
    setGenerating(deps, session, false, "cli_disconnect");

    expect(deps.emitTakodeEvent).toHaveBeenLastCalledWith(
      session.id,
      "turn_end",
      expect.objectContaining({ interrupted: true, interrupt_source: "system" }),
    );
  });

  it("emits restart-prep origin metadata without changing user interrupt semantics", () => {
    setGenerating(deps, session, true, "initial");

    session.restartPrepInterruptOrigin = "restart_prep";
    session.restartPrepInterruptOperationId = "prep-1";
    markTurnInterrupted(session, "user");
    setGenerating(deps, session, false, "interrupt");

    expect(deps.emitTakodeEvent).toHaveBeenLastCalledWith(
      session.id,
      "turn_end",
      expect.objectContaining({
        interrupted: true,
        interrupt_source: "user",
        interrupt_origin: "restart_prep",
        restart_prep_operation_id: "prep-1",
      }),
    );
    expect(session.restartPrepInterruptOrigin).toBeNull();
    expect(session.restartPrepInterruptOperationId).toBeNull();
  });
});

describe("runStuckSessionWatchdogSweep", () => {
  it("does not warn or recover stale pending Codex inputs for launcher-archived sessions", () => {
    // Archived sessions can keep old pendingCodexInputs for history/debugging,
    // but they are not recoverable live delivery work and should not log every sweep.
    const session = makeStuckWatchdogSession({
      pendingCodexInputs: [{ timestamp: 1 }],
    });
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const requestCodexAutoRecovery = vi.fn();

    runStuckSessionWatchdogSweep(
      [session],
      120_000,
      makeStuckWatchdogDeps({
        requestCodexAutoRecovery,
        getLauncherSessionInfo: vi.fn(() => ({ archived: true })),
      }),
    );

    expect(warnSpy).not.toHaveBeenCalled();
    expect(requestCodexAutoRecovery).not.toHaveBeenCalled();
  });

  it("pokes stale connected-adapter pending delivery without relaunching", () => {
    const session = makeStuckWatchdogSession({
      pendingCodexInputs: [{ timestamp: 1 }],
      codexAdapter: { isConnected: () => true },
    });
    const pokeStaleCodexPendingDelivery = vi.fn(() => true);
    const requestCodexAutoRecovery = vi.fn();

    runStuckSessionWatchdogSweep(
      [session],
      120_000,
      makeStuckWatchdogDeps({
        requestCodexAutoRecovery,
        pokeStaleCodexPendingDelivery,
        getLauncherSessionInfo: vi.fn(() => ({})),
      }),
    );

    expect(pokeStaleCodexPendingDelivery).toHaveBeenCalledWith(session, "stuck_pending_delivery_connected_watchdog");
    expect(requestCodexAutoRecovery).not.toHaveBeenCalled();
  });

  it("does not poke connected-adapter pending delivery while the session is generating", () => {
    const session = makeStuckWatchdogSession({
      isGenerating: true,
      generationStartedAt: 1,
      pendingCodexInputs: [{ timestamp: 1 }],
      codexAdapter: { isConnected: () => true },
    });
    const pokeStaleCodexPendingDelivery = vi.fn(() => true);

    runStuckSessionWatchdogSweep(
      [session],
      120_000,
      makeStuckWatchdogDeps({
        pokeStaleCodexPendingDelivery,
        getLauncherSessionInfo: vi.fn(() => ({})),
      }),
    );

    expect(pokeStaleCodexPendingDelivery).not.toHaveBeenCalled();
  });

  it("keeps a silent connected Codex worker turn running without reporting it", () => {
    // Codex sends nothing while the model writes a tool call: a worker writing a ~4,000-token
    // file in one command was silent for over two minutes in a healthy turn, and each such
    // stretch used to reach its leader as an interrupted turn_end. The turn keeps running,
    // nothing ends it, and only the window before it would count as stuck is recorded.
    const now = 600_000;
    const session = makeStuckWatchdogSession({
      isGenerating: true,
      generationStartedAt: 1,
      lastCliMessageAt: now - 130_000,
      lastToolProgressAt: 0,
      codexAdapter: { isConnected: () => true },
    });
    const deps = makeStuckWatchdogDeps({
      backendConnected: vi.fn(() => true),
      getRecoverableActiveCodexTurnId: vi.fn(() => "turn-active"),
      getLauncherSessionInfo: vi.fn(() => ({})),
    });

    runStuckSessionWatchdogSweep([session], now, deps);

    expect(deps.markTurnInterrupted).not.toHaveBeenCalled();
    expect(deps.setGenerating).not.toHaveBeenCalled();
    expect(session.isGenerating).toBe(true);
    expect(session.provisionalStuckRecovery).toMatchObject({
      turnId: "turn-active",
      terminalAfter: now + 300_000,
    });

    // The tool call lands and the turn goes on: the window is dropped, and a later silent
    // write starts a fresh one instead of ending the turn.
    session.lastCliMessageAt = now + 10_000;
    runStuckSessionWatchdogSweep([session], now + 30_000, deps);
    expect(session.provisionalStuckRecovery).toBeNull();
    runStuckSessionWatchdogSweep([session], now + 150_000, deps);
    expect(session.provisionalStuckRecovery).toMatchObject({ terminalAfter: now + 450_000 });
    expect(deps.markTurnInterrupted).not.toHaveBeenCalled();
    expect(deps.setGenerating).not.toHaveBeenCalled();
  });

  it("keeps quiet native compaction out of the stuck-recovery watchdog", () => {
    // Provider compaction may be silent for minutes; timers are not failure proof.
    const session = makeStuckWatchdogSession({
      isGenerating: true,
      generationStartedAt: 1,
      lastCliMessageAt: 0,
      lastToolProgressAt: 0,
      state: { cwd: "/repo", backend_state: "connected", is_compacting: true },
    });
    const deps = makeStuckWatchdogDeps({ getLauncherSessionInfo: () => ({ isOrchestrator: true }) });
    runStuckSessionWatchdogSweep([session], 600_000, deps);
    expect(deps.requestCodexAutoRecovery).not.toHaveBeenCalled();
    expect(deps.setGenerating).not.toHaveBeenCalled();
    expect(deps.markTurnInterrupted).not.toHaveBeenCalled();
  });

  it("leaves a Claude turn that is waiting for the network to its own resume", () => {
    // While offline (or across laptop sleep) a waiting turn is quiet on purpose.
    // Ending it here would report a failed turn and lose the automatic resume.
    const session = makeStuckWatchdogSession({
      backendType: "claude-sdk",
      isGenerating: true,
      generationStartedAt: 1,
      lastCliMessageAt: 0,
      lastToolProgressAt: 0,
      state: { cwd: "/repo", backend_state: "connected", claude_network_wait: { since: 1 } },
    });
    const deps = makeStuckWatchdogDeps();
    runStuckSessionWatchdogSweep([session], 3_600_000, deps);
    expect(deps.setGenerating).not.toHaveBeenCalled();
    expect(deps.markTurnInterrupted).not.toHaveBeenCalled();
  });

  it("restarts a connected Claude backend that gave no output for the whole stuck turn", () => {
    // After a server restart, a session can be handed a process that no longer answers:
    // every turn on it ran 5 minutes without a single message and was cut off, and the
    // next turn stalled the same way. Silence from the very start of a turn means the
    // process is unusable, so besides ending the turn the backend starts afresh.
    const silent = makeStuckWatchdogSession({
      id: "silent",
      backendType: "claude-sdk",
      isGenerating: true,
      generationStartedAt: 100_000,
      lastCliMessageAt: 50_000, // last heard from in an earlier turn
    });
    // A turn that produced output and then went quiet is slow, not dead: its process stays.
    const slow = makeStuckWatchdogSession({
      id: "slow",
      backendType: "claude-sdk",
      isGenerating: true,
      generationStartedAt: 100_000,
      lastCliMessageAt: 110_000,
    });
    const restartBackend = vi.fn();
    const recordServerEvent = vi.fn();
    const deps = makeStuckWatchdogDeps({
      backendConnected: vi.fn(() => true),
      getLauncherSessionInfo: vi.fn(() => ({})),
      restartBackend,
      recordServerEvent,
    });

    runStuckSessionWatchdogSweep([silent, slow], 100_000 + 300_001, deps);

    expect(deps.setGenerating).toHaveBeenCalledWith(silent, false, "stuck_auto_recovery");
    expect(deps.setGenerating).toHaveBeenCalledWith(slow, false, "stuck_auto_recovery");
    expect(restartBackend).toHaveBeenCalledTimes(1);
    expect(restartBackend).toHaveBeenCalledWith(silent);
    expect(recordServerEvent).toHaveBeenCalledWith(
      silent,
      "stuck_auto_recovered",
      expect.objectContaining({ restartedSilentBackend: true }),
    );
  });

  it("does not restart a Claude backend that is disconnected (it relaunches on its own)", () => {
    const session = makeStuckWatchdogSession({
      backendType: "claude-sdk",
      isGenerating: true,
      generationStartedAt: 100_000,
      lastCliMessageAt: 0,
    });
    const restartBackend = vi.fn();
    const deps = makeStuckWatchdogDeps({ getLauncherSessionInfo: vi.fn(() => ({})), restartBackend });
    runStuckSessionWatchdogSweep([session], 100_000 + 300_001, deps);
    expect(deps.setGenerating).toHaveBeenCalledWith(session, false, "stuck_auto_recovery");
    expect(restartBackend).not.toHaveBeenCalled();
  });

  it("ends a connected Codex worker turn that stays silent through the whole recovery window", () => {
    const session = makeStuckWatchdogSession({
      isGenerating: true,
      generationStartedAt: 1,
      lastCliMessageAt: 0,
      lastToolProgressAt: 0,
      codexAdapter: { isConnected: () => true },
      provisionalStuckRecovery: {
        turnId: "turn-active",
        notifiedAt: 600_000,
        terminalAfter: 900_000,
      },
    });
    const deps = makeStuckWatchdogDeps({
      backendConnected: vi.fn(() => true),
      getRecoverableActiveCodexTurnId: vi.fn(() => "turn-active"),
      getLauncherSessionInfo: vi.fn(() => ({})),
    });

    runStuckSessionWatchdogSweep([session], 900_001, deps);

    expect(deps.markTurnInterrupted).toHaveBeenCalledWith(session, "system");
    expect(deps.setGenerating).toHaveBeenCalledWith(session, false, "stuck_auto_recovery");
    expect(deps.broadcastMessage).toHaveBeenCalledWith(session, { type: "status_change", status: "idle" });
    expect(deps.broadcastMessage).toHaveBeenCalledWith(session, { type: "session_unstuck" });
  });
});

describe("RECOVERY_REASONS", () => {
  it("contains all expected recovery reasons", () => {
    expect(RECOVERY_REASONS.has("stuck_auto_recovery")).toBe(true);
    expect(RECOVERY_REASONS.has("system_init_reset")).toBe(true);
    expect(RECOVERY_REASONS.has("cli_disconnect")).toBe(true);
    expect(RECOVERY_REASONS.has("user_message_timeout")).toBe(true);
  });

  it("does not include 'result'", () => {
    // "result" is the normal end-of-turn reason — it should promote, not drain
    expect(RECOVERY_REASONS.has("result")).toBe(false);
  });
});
