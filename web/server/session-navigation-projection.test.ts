import { describe, expect, it } from "vitest";
import { isSessionNavigationProjectionValue } from "../shared/session-navigation-projection.js";
import type { Session } from "./bridge/ws-bridge-session.js";
import type { SdkSessionInfo } from "./session-info.js";
import { buildSessionNavigationProjectionValue } from "./session-navigation-projection.js";

function makeSession(): Session {
  return {
    id: "worker-1",
    backendType: "codex",
    pendingPermissions: new Map([["human", { request_id: "human", tool_name: "Bash", input: {} }]]),
    isGenerating: true,
    lastUserMessage: "Inspect the synchronized navigation projection",
    state: {
      backend_type: "codex",
      model: "gpt-5.6",
      cwd: "/repo/worktree",
      permissionMode: "codex-default",
      treeGroupId: "project",
      memorySessionSpaceSlug: "Takode",
      repo_root: "/repo",
      is_worktree: true,
      is_containerized: false,
      cronJobId: "cron-1",
      cronJobName: "Nightly",
      pause: { pausedAt: 10, queuedMessages: [{ id: "held" }] },
      claimedQuestId: "q-1",
      claimedQuestTitle: "Migrate navigation",
      claimedQuestStatus: "in_progress",
      claimedQuestVerificationInboxUnread: false,
      claimedQuestLeaderSessionId: "leader-1",
      git_branch: "worker",
      git_default_branch: "origin/main",
      diff_base_branch: "main",
      git_ahead: 2,
      git_behind: 1,
      total_lines_added: 12,
      total_lines_removed: 3,
      diff_stats_skipped_reason: null,
      git_status_refreshed_at: 30,
      git_status_refresh_error: null,
      user_turn_count: 4,
      agent_turn_count: 3,
      num_turns: 4,
      context_used_percent: 25,
      codex_token_details: {
        contextTokensUsed: 100_000,
        inputTokens: 1,
        outputTokens: 2,
        cachedInputTokens: 3,
        reasoningOutputTokens: 4,
        modelContextWindow: 400_000,
      },
      codex_max_context_length: 500_000,
      codex_leader_recycle_threshold_tokens: 350_000,
      message_history_bytes: 1_024,
      codex_retained_payload_bytes: 2_048,
      codex_reasoning_effort: "high",
      codex_effective_reasoning_effort: "medium",
      codex_effective_reasoning_effort_reported: true,
    } as Session["state"],
  } as unknown as Session;
}

describe("session navigation projection", () => {
  it("derives one normalized bounded summary from bridge and launcher authorities", () => {
    const session = makeSession();
    const value = buildSessionNavigationProjectionValue(session, {
      getSession: () => session,
      getLauncherSessionInfo: () => ({
        sessionId: session.id,
        state: "connected",
        cwd: session.state.cwd,
        createdAt: 5,
        sessionNum: 42,
        backendType: "codex",
        isOrchestrator: true,
        codexLeaderCompactionMode: "recycle",
        isAssistant: false,
        herdedBy: "leader-1",
        reviewerOf: 7,
        lastActivityAt: 40,
        lastUserMessageAt: 999,
        killedByIdleManager: true,
      }),
      getSessionName: () => "Projection worker",
      getPendingTimerCount: () => 2,
      getWaits: () => [
        { kind: "job", description: "Run full gate", startedAt: 10 },
        { kind: "job", description: "AI council", startedAt: 11, councilId: "ac-1", threadKey: "t-7" },
        { kind: "queue", resource: "agent-browser", position: 2 },
      ],
      getBackendConnected: () => true,
      getSessionStatus: () => "running",
      getLastActivityAt: () => 40,
      // The projection deliberately uses the history-derived human timestamp,
      // not potentially polluted legacy launcher metadata.
      getLastUserMessageAt: () => 20,
      getLastMessagePreviewAt: () => 30,
      authorizeSubscription: () => true,
    });

    expect(value).toMatchObject({
      name: "Projection worker",
      model: "gpt-5.6",
      cwd: "/repo/worktree",
      backendType: "codex",
      permissionMode: "codex-default",
      askPermission: true,
      sessionNum: 42,
      createdAt: 5,
      treeGroupId: "project",
      memorySessionSpaceSlug: "Takode",
      repoRoot: "/repo",
      isWorktree: true,
      isContainerized: false,
      isAssistant: false,
      isOrchestrator: true,
      herdedBy: "leader-1",
      reviewerOf: 7,
      cronJobId: "cron-1",
      cronJobName: "Nightly",
      state: "running",
      status: "running",
      cliConnected: true,
      killedByIdleManager: true,
      pendingPermissionCount: 1,
      pendingTimerCount: 2,
      waits: [
        { kind: "job", description: "Run full gate", startedAt: 10 },
        { kind: "job", description: "AI council", startedAt: 11, councilId: "ac-1", threadKey: "t-7" },
        { kind: "queue", resource: "agent-browser", position: 2 },
      ],
      paused: true,
      pausedInputQueueCount: 1,
      lastActivityAt: 40,
      lastUserMessageAt: 20,
      lastMessagePreviewAt: 30,
      claimedQuestId: "q-1",
      claimedQuestTitle: "Migrate navigation",
      claimedQuestStatus: "in_progress",
      claimedQuestVerificationInboxUnread: false,
      claimedQuestLeaderSessionId: "leader-1",
      gitBranch: "worker",
      gitDefaultBranch: "origin/main",
      diffBaseBranch: "main",
      gitAhead: 2,
      gitBehind: 1,
      totalLinesAdded: 12,
      totalLinesRemoved: 3,
      lastMessagePreview: "Inspect the synchronized navigation projection",
      userTurnCount: 4,
      agentTurnCount: 3,
      contextUsedPercent: 25,
      contextTokensUsed: 100_000,
      modelContextWindow: 400_000,
      codexMaxContextLength: 500_000,
      codexLeaderRecycleThresholdTokens: 350_000,
      messageHistoryBytes: 1_024,
      codexRetainedPayloadBytes: 2_048,
      codexReasoningEffort: "high",
      codexEffectiveReasoningEffort: "medium",
      codexEffectiveReasoningEffortReported: true,
    });
    expect(isSessionNavigationProjectionValue(value)).toBe(true);
  });

  it("preserves explicit ask-permission authority before falling back to the selected mode", () => {
    const session = makeSession();
    session.state.askPermission = false;
    const launcherInfo: SdkSessionInfo = {
      sessionId: session.id,
      state: "connected" as const,
      cwd: session.state.cwd,
      createdAt: 5,
      backendType: "codex" as const,
      askPermission: true,
    };
    const deps = {
      getSession: () => session,
      getLauncherSessionInfo: () => launcherInfo,
      getSessionName: () => undefined,
      getPendingTimerCount: () => 0,
      getWaits: () => [],
      getBackendConnected: () => true,
      getSessionStatus: () => "idle" as const,
      getLastActivityAt: () => undefined,
      getLastUserMessageAt: () => undefined,
      getLastMessagePreviewAt: () => undefined,
      authorizeSubscription: () => true,
    };

    expect(buildSessionNavigationProjectionValue(session, deps).askPermission).toBe(false);

    delete session.state.askPermission;
    launcherInfo.askPermission = false;
    expect(buildSessionNavigationProjectionValue(session, deps).askPermission).toBe(false);

    delete launcherInfo.askPermission;
    session.state.permissionMode = "codex-full-access";
    expect(buildSessionNavigationProjectionValue(session, deps).askPermission).toBe(false);
  });

  it("reports when the session last asked for the user, except for herded workers", () => {
    // lastAttentionAt feeds the sidebar's recent-interaction order: the newest needs-input or
    // review (unread result) notification counts even after it was answered or read, while other
    // categories do not. Herded workers address their leader, so they never report one.
    const session = makeSession();
    (session as { notifications: unknown[] }).notifications = [
      { id: "n-1", category: "needs-input", summary: "Pick one", timestamp: 300, done: true },
      { id: "n-2", category: "review", summary: "Done", timestamp: 500, done: false },
      { id: "n-3", category: "waiting", summary: "Waiting", timestamp: 900, done: false },
    ];
    let launcherInfo: SdkSessionInfo = {
      sessionId: session.id,
      state: "connected",
      cwd: session.state.cwd,
      createdAt: 5,
      backendType: "codex",
    };
    const deps = {
      getSession: () => session,
      getLauncherSessionInfo: () => launcherInfo,
      getSessionName: () => undefined,
      getPendingTimerCount: () => 0,
      getWaits: () => [],
      getBackendConnected: () => true,
      getSessionStatus: () => "idle" as const,
      getLastActivityAt: () => undefined,
      getLastUserMessageAt: () => undefined,
      getLastMessagePreviewAt: () => undefined,
      authorizeSubscription: () => true,
    };

    expect(buildSessionNavigationProjectionValue(session, deps).lastAttentionAt).toBe(500);

    launcherInfo = { ...launcherInfo, herdedBy: "leader-1" };
    expect(buildSessionNavigationProjectionValue(session, deps).lastAttentionAt).toBeNull();
  });

  it("uses the recycle budget only for Codex leaders that are actually in recycle mode", () => {
    // A compact-mode leader can retain an older recycle threshold in persisted
    // metadata. That stale value must not replace the provider runtime window.
    const session = makeSession();
    session.state.codex_leader_compaction_mode = "compact";
    const launcherInfo: SdkSessionInfo = {
      sessionId: session.id,
      state: "connected",
      cwd: session.state.cwd,
      createdAt: 5,
      backendType: "codex",
      isOrchestrator: true,
      codexLeaderCompactionMode: "compact",
      codexLeaderRecycleThresholdTokens: 350_000,
    };
    const deps = {
      getSession: () => session,
      getLauncherSessionInfo: () => launcherInfo,
      getSessionName: () => undefined,
      getPendingTimerCount: () => 0,
      getWaits: () => [],
      getBackendConnected: () => true,
      getSessionStatus: () => "idle" as const,
      getLastActivityAt: () => undefined,
      getLastUserMessageAt: () => undefined,
      getLastMessagePreviewAt: () => undefined,
      authorizeSubscription: () => true,
    };

    expect(buildSessionNavigationProjectionValue(session, deps).codexLeaderRecycleThresholdTokens).toBeNull();

    session.state.codex_leader_compaction_mode = "recycle";
    launcherInfo.codexLeaderCompactionMode = "recycle";
    expect(buildSessionNavigationProjectionValue(session, deps).codexLeaderRecycleThresholdTokens).toBe(350_000);

    session.state.isOrchestrator = false;
    launcherInfo.isOrchestrator = false;
    expect(buildSessionNavigationProjectionValue(session, deps).codexLeaderRecycleThresholdTokens).toBeNull();
  });

  it("truncates text/path inputs and normalizes invalid numeric sources", () => {
    const session = makeSession();
    session.state.model = "m".repeat(2_000);
    session.state.cwd = "/".repeat(6_000);
    session.state.git_ahead = -2;
    session.state.context_used_percent = Number.NaN;
    session.lastUserMessage = "p".repeat(200);
    const value = buildSessionNavigationProjectionValue(session, {
      getSession: () => session,
      getLauncherSessionInfo: () => undefined,
      getSessionName: () => "n".repeat(2_000),
      getPendingTimerCount: () => -3,
      getWaits: () => [],
      getBackendConnected: () => false,
      getSessionStatus: () => null,
      getLastActivityAt: () => undefined,
      getLastUserMessageAt: () => undefined,
      getLastMessagePreviewAt: () => Number.NaN,
      authorizeSubscription: () => true,
    });

    expect(value.name).toHaveLength(1_024);
    expect(value.model).toHaveLength(1_024);
    expect(value.cwd).toHaveLength(4_096);
    expect(value.lastMessagePreview).toHaveLength(80);
    expect(value.gitAhead).toBe(0);
    expect(value.pendingTimerCount).toBe(0);
    expect(value.lastMessagePreviewAt).toBeNull();
    expect(value.contextUsedPercent).toBe(0);
    expect(isSessionNavigationProjectionValue(value)).toBe(true);
  });

  it("keeps session #0's number", () => {
    // Installs created before numbering began at 1 have a session #0; dropping it
    // left that session's leader column empty and its links as "#?".
    const session = makeSession();
    const value = buildSessionNavigationProjectionValue(session, {
      getSession: () => session,
      getLauncherSessionInfo: () => ({
        sessionId: session.id,
        state: "connected",
        cwd: session.state.cwd,
        createdAt: 5,
        sessionNum: 0,
        reviewerOf: 0,
      }),
      getSessionName: () => undefined,
      getPendingTimerCount: () => 0,
      getWaits: () => [],
      getBackendConnected: () => false,
      getSessionStatus: () => null,
      getLastActivityAt: () => undefined,
      getLastUserMessageAt: () => undefined,
      getLastMessagePreviewAt: () => undefined,
      authorizeSubscription: () => true,
    });

    expect(value.sessionNum).toBe(0);
    expect(value.reviewerOf).toBe(0);
    expect(isSessionNavigationProjectionValue(value)).toBe(true);
  });
});
