import { backendLabel } from "../utils/backend-identity.js";
import type { SidebarSessionItem as SessionItemType } from "../utils/sidebar-session-item.js";
import type { SessionTaskEntry } from "../../server/session-types.js";
import { useRef, useLayoutEffect, useMemo, useEffect } from "react";
import { createPortal } from "react-dom";
import { useStore } from "../store.js";
import { SessionNumChip } from "./SessionNumChip.js";
import { SessionPathSummary } from "./SessionPathSummary.js";
import { HostBadge } from "./HostBadge.js";
import { SessionContextStats, SessionPayloadStats } from "./SessionPayloadStats.js";
import {
  deriveSessionStatus,
  SessionStatusDot,
  waitingStatusLabel,
  type SessionStatusDotProps,
} from "./SessionStatusDot.js";
import { getQuestJourneyPhase, getQuestJourneyPresentation } from "../../shared/quest-journey.js";
import { getQuestPhaseColorValue } from "../utils/quest-phase-theme.js";
import type { SessionViewModel } from "../utils/session-view-model.js";
import { resolveSessionNavigation } from "../utils/session-navigation-resolver.js";
import { formatContextWindowLabel } from "../utils/token-format.js";
import {
  projectedSessionAttentionStatus,
  type EffectiveSessionAttentionStatus,
} from "../utils/session-attention-status.js";
import { getQuestOwner } from "../../shared/quest-owner.js";
import { SESSION_ATTENTION_PROJECTION } from "../../shared/session-attention-projection.js";
import { getSyncedProjectionValue } from "../store-synced-projections.js";
import { resolveLeaderThreadTabsProjection } from "../utils/leader-thread-tabs-resolver.js";
import { isSessionThreadRoute, navigateToSessionThread, openQuestOverlayRouteAware } from "../utils/routing.js";
import { getQuestLeaderSessionId } from "../utils/quest-helpers.js";
import { normalizeThreadKey } from "../utils/thread-projection.js";
import type { SdkSessionInfo } from "../types.js";

interface SessionHoverCardProps {
  session: SessionItemType;
  sessionName: string | undefined;
  sessionPreview: string | undefined;
  taskHistory: SessionTaskEntry[] | undefined;
  /** The CLI's internal session ID, used for `claude --resume` */
  cliSessionId?: string;
  anchorRect: DOMRect;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  zIndexClassName?: string;
}

/** Format model name for display (e.g. "claude-sonnet-4-5-20250929" → "claude-sonnet-4-5") */
function formatModel(model: string): string {
  // Strip date suffixes like -20250929
  return model.replace(/-\d{8}$/, "");
}

function getConfiguredMaxContextLength(sessionVm: SessionViewModel | null): number | undefined {
  return sessionVm?.backendType === "codex"
    ? (sessionVm.codexMaxContextLength ?? undefined)
    : (sessionVm?.claudeMaxContextLength ?? undefined);
}

function normalizeQuestId(questId: string): string {
  return questId.toLowerCase();
}

/** Opens a quest's thread in its leader, like a Working on row; already there, it stays put. */
function openQuestThread(leaderSessionId: string, threadKey: string, sdkSessions: readonly SdkSessionInfo[]): void {
  const key = normalizeThreadKey(threadKey);
  if (isSessionThreadRoute(window.location.hash, leaderSessionId, key)) return;
  const sessionNum = sdkSessions.find((session) => session.sessionId === leaderSessionId)?.sessionNum;
  navigateToSessionThread(leaderSessionId, key, false, sessionNum ?? leaderSessionId);
}

function sessionHoverStatusLabel(visualStatus: ReturnType<typeof deriveSessionStatus>): string {
  switch (visualStatus) {
    case "archived":
      return "archived";
    case "permission":
      return "permission";
    case "disconnected":
      return "exited";
    case "running":
      return "running";
    case "compacting":
      return "compacting";
    case "completed_unread":
      return "unread";
    case "waiting":
      return "waiting";
    case "idle":
      return "idle";
  }
}

type SessionHoverAttentionStatus = {
  dotClassName: string;
  label: string;
};

function pluralize(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function getSessionHoverAttentionStatus(
  status: EffectiveSessionAttentionStatus | null,
): SessionHoverAttentionStatus | null {
  if (!status) return null;
  if (status.urgency === "needs-input") {
    return {
      dotClassName: "bg-amber-400",
      label: pluralize(status.count, "needs-input notification"),
    };
  }
  if (status.urgency === "review") {
    return {
      dotClassName: "bg-blue-500",
      label: pluralize(status.count, "unread conversation"),
    };
  }
  return {
    dotClassName: "border border-cc-muted/70 bg-cc-muted/45",
    label: pluralize(status.count, "muted needs-input notification"),
  };
}

export function SessionHoverCard({
  session: suppliedSession,
  sessionName,
  sessionPreview,
  taskHistory,
  cliSessionId,
  anchorRect,
  onMouseEnter,
  onMouseLeave,
  zIndexClassName = "z-50",
}: SessionHoverCardProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  const taskHistoryScrollRef = useRef<HTMLDivElement>(null);
  const resolvedNavigation = useStore((state) => resolveSessionNavigation(state, suppliedSession.id));
  const s = resolvedNavigation?.sidebarItem ?? suppliedSession;
  const resolvedSessionName = resolvedNavigation?.sidebarItem.name ?? sessionName;
  const resolvedSessionPreview = resolvedNavigation?.sidebarItem.lastMessagePreview ?? sessionPreview;
  const zoomLevel = useStore((st) => st.zoomLevel ?? 1);
  const quests = useStore((st) => st.quests) ?? [];
  const leaderTabsProjection = useStore((state) => {
    const resolution = resolveLeaderThreadTabsProjection(state, s.id);
    return resolution.projectionState === "accepted" ? resolution.value : null;
  });

  // For worker/reviewer sessions: find the leader that owns them.
  const sdkSessions = useStore((st) => st.sdkSessions);
  const attentionProjection = useStore((st) => getSyncedProjectionValue(st, SESSION_ATTENTION_PROJECTION, s.id));
  const projectedAttentionStatus = projectedSessionAttentionStatus(attentionProjection);
  const sessionVm = resolvedNavigation?.viewModel ?? null;
  const effectiveBackendType = sessionVm?.backendType ?? suppliedSession.backendType ?? s.backendType;
  const leaderSession = useMemo(() => {
    if (s.isOrchestrator || !s.herdedBy) return null;
    const leader = sdkSessions.find((sdk) => sdk.sessionId === s.herdedBy && !sdk.archived);
    return leader?.sessionId ?? s.herdedBy;
  }, [s.isOrchestrator, s.herdedBy, sdkSessions]);

  // Status info
  const timerCount = s.pendingTimerCount ?? 0;
  const needsInput = projectedAttentionStatus?.urgency === "needs-input";
  const activeTimerCount = needsInput ? 0 : timerCount;
  const waits = needsInput ? null : (s.waits ?? null);
  const statusDotProps: SessionStatusDotProps = {
    archived: s.archived,
    permCount: s.permCount,
    isConnected: s.isConnected,
    sdkState: s.sdkState,
    status: s.status,
    idleKilled: s.idleKilled,
    activeTimerCount,
    waits,
  };
  const visualStatus = deriveSessionStatus(statusDotProps);
  const statusLabel = sessionHoverStatusLabel(visualStatus);
  // The header stays short; the full wait description gets its own line.
  const waitingDetail = visualStatus === "waiting" ? waitingStatusLabel(activeTimerCount, waits) : null;
  const attentionStatus = s.archived
    ? null
    : getSessionHoverAttentionStatus(s.permCount > 0 ? null : projectedAttentionStatus);

  const shortId = s.id.slice(0, 8);
  const label = resolvedSessionName || s.model || shortId;
  const model = sessionVm?.model || s.model || "";
  const backendType = effectiveBackendType ?? "claude-sdk";
  const backendName = backendLabel(backendType);
  const backendToneClass =
    backendType === "codex" ? "text-blue-500" : backendType === "antigravity" ? "text-sky-500" : "text-[#D97757]";
  const createdAtLabel = s.createdAt > 0 ? new Date(s.createdAt).toLocaleString() : "Unknown";
  const taskEntries = (taskHistory ?? []).map((task) => ({
    ...task,
    title: task.title.trim(),
  }));
  const questTitlesById = useMemo(
    () => new Map(quests.map((quest) => [normalizeQuestId(quest.questId), quest.title.trim()])),
    [quests],
  );
  const leaderActiveQuestRows = useMemo(() => {
    if (!s.isOrchestrator || !leaderTabsProjection) return [];
    return leaderTabsProjection.tabs
      .filter((tab) => tab.active)
      .map((tab) => {
        const questId = tab.questId ?? tab.threadKey;
        const phase = tab.journey?.currentPhaseId ? getQuestJourneyPhase(tab.journey.currentPhaseId) : null;
        const presentation = phase ? null : getQuestJourneyPresentation(tab.boardStatus ?? undefined);
        const phaseColor = phase ? getQuestPhaseColorValue(phase.color) : undefined;
        return {
          questId,
          threadKey: tab.threadKey,
          title: questTitlesById.get(normalizeQuestId(questId)) ?? tab.title ?? questId,
          phaseLabel: phase?.label ?? presentation?.label ?? tab.boardStatus ?? "Active",
          phaseColor,
          phaseColorName: phase?.color.name ?? "",
        };
      });
  }, [leaderTabsProjection, questTitlesById, s.isOrchestrator]);
  const activeQuest = useMemo(() => {
    if (s.isOrchestrator) return null;
    if (sessionVm?.claimedQuestId && sessionVm.claimedQuestStatus === "in_progress") {
      const hydrated = quests.find(
        (quest) => normalizeQuestId(quest.questId) === normalizeQuestId(sessionVm.claimedQuestId!),
      );
      return (
        hydrated ?? {
          questId: sessionVm.claimedQuestId,
          title: sessionVm.claimedQuestTitle ?? sessionVm.claimedQuestId,
        }
      );
    }
    if (resolvedNavigation) return null;
    return (
      quests.find((quest) => {
        if (quest.status !== "in_progress") return false;
        const owner = getQuestOwner(quest);
        return owner?.kind === "takode" && owner.sessionId === s.id;
      }) ?? null
    );
  }, [
    quests,
    s.id,
    s.isOrchestrator,
    sessionVm?.claimedQuestId,
    sessionVm?.claimedQuestStatus,
    sessionVm?.claimedQuestTitle,
    resolvedNavigation,
  ]);
  const workerQuestLeaderId = activeQuest
    ? (("status" in activeQuest ? getQuestLeaderSessionId(activeQuest) : null) ?? leaderSession)
    : null;
  const showTaskHistory = !s.isOrchestrator && taskEntries.length > 0;

  // Current-build navigation stays fresh for selected and unselected sessions.
  const turns = sessionVm?.numTurns ?? 0;
  const contextPercent = sessionVm?.contextUsedPercent ?? 0;
  const configuredMaxContextLength = getConfiguredMaxContextLength(sessionVm);
  const backendReportedContextWindow = sessionVm?.backendReportedContextWindow;
  const contextWindow = sessionVm?.modelContextWindow ?? 0;
  const contextWindowTitle =
    configuredMaxContextLength &&
    backendReportedContextWindow &&
    backendReportedContextWindow === contextWindow &&
    backendReportedContextWindow < configuredMaxContextLength
      ? backendType === "codex"
        ? `Backend reported usable context window. Configured usable target is ${formatContextWindowLabel(configuredMaxContextLength)}.`
        : `Backend reported usable context window. Raw configured max context is ${formatContextWindowLabel(configuredMaxContextLength)}.`
      : configuredMaxContextLength
        ? backendType === "codex"
          ? "Configured usable context target."
          : "Configured max context window."
        : undefined;
  const isCodexSession = effectiveBackendType === "codex";
  const messageHistoryBytes = sessionVm?.messageHistoryBytes ?? 0;
  const codexRetainedPayloadBytes = sessionVm?.codexRetainedPayloadBytes ?? 0;

  const hasBranchDivergence = s.gitAhead > 0 || s.gitBehind > 0;
  const hasLineDiff = s.linesAdded > 0 || s.linesRemoved > 0;
  const hasSkippedDiffStats = !!s.diffStatsSkippedReason;

  // Position: right of sidebar, vertically aligned with the hovered item
  // The sidebar is 260px wide. Position card to the right of the anchor.
  const cardWidth = 425;
  const gap = 4;

  // Initial position — will be corrected by useLayoutEffect for viewport clamping
  const left = anchorRect.right + gap;
  const top = anchorRect.top;

  // Clamp to viewport after render
  useLayoutEffect(() => {
    if (!cardRef.current) return;
    const rect = cardRef.current.getBoundingClientRect();
    const el = cardRef.current;

    // Clamp horizontal: if overflows right, show to the left of the anchor
    if (rect.right > window.innerWidth - 8) {
      el.style.left = `${anchorRect.left - cardWidth - gap}px`;
    }
    // Clamp vertical
    if (rect.bottom > window.innerHeight - 8) {
      el.style.top = `${window.innerHeight - rect.height - 8}px`;
    }
    if (rect.top < 8) {
      el.style.top = "8px";
    }
  }, [anchorRect, cardWidth]);

  useEffect(() => {
    const container = taskHistoryScrollRef.current;
    if (!container || !showTaskHistory) return;
    container.scrollTop = container.scrollHeight;
  }, [taskHistory, s.id, showTaskHistory, taskEntries.length]);

  // Render via portal to escape sidebar wrapper's overflow:hidden clipping.
  // The sidebar wrapper uses overflow-hidden for collapse animation, which
  // clips fixed-position children. Portaling to document.body avoids this.
  return createPortal(
    <div
      ref={cardRef}
      className={`fixed ${zIndexClassName} pointer-events-auto hidden-on-touch`}
      style={{
        left,
        top,
        width: cardWidth,
        transform: `scale(${zoomLevel})`,
        transformOrigin: "top left",
      }}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      data-testid="session-hover-card"
    >
      <div className="bg-cc-card border border-cc-border rounded-xl shadow-xl overflow-hidden">
        {/* Header: Name + Status */}
        <div className="px-4 pt-3 pb-2">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 min-w-0">
              <span className="text-[14px] font-semibold text-cc-fg leading-snug break-words min-w-0">{label}</span>
              {s.sessionNum != null && (
                <span className="text-[10px] font-mono text-cc-muted/60 shrink-0">#{s.sessionNum}</span>
              )}
            </span>
            <span className="flex items-center gap-1.5 shrink-0">
              <SessionStatusDot className="mt-0" {...statusDotProps} />
              <span className="text-[11px] text-cc-muted">{statusLabel}</span>
            </span>
          </div>
          <div className="flex items-center gap-1.5 mt-0.5">
            <span className={`text-[11px] font-medium ${backendToneClass}`}>{backendName}</span>
            {model && (
              <>
                <span className="text-cc-muted/40 text-[10px]">&middot;</span>
                <span className="text-[11px] text-cc-muted">{formatModel(model)}</span>
              </>
            )}
            {s.hostId && (
              <>
                <span className="text-cc-muted/40 text-[10px]">&middot;</span>
                <HostBadge hostId={s.hostId} />
              </>
            )}
            {s.cronJobId && (
              <>
                <span className="text-cc-muted/40 text-[10px]">&middot;</span>
                <span className="text-[11px] text-violet-500 font-medium">Cron</span>
              </>
            )}
            {s.isOrchestrator && (
              <>
                <span className="text-cc-muted/40 text-[10px]">&middot;</span>
                <span className="text-[11px] text-amber-500 font-medium">Leader</span>
              </>
            )}
          </div>
          {waitingDetail && (
            <div
              data-testid="session-hover-waiting-status"
              className="mt-2 text-[11px] leading-snug text-emerald-500 break-words"
            >
              {waitingDetail}
            </div>
          )}
          {attentionStatus && (
            <div
              data-testid="session-hover-attention-status"
              className="mt-2 flex min-w-0 items-center gap-1.5 text-[11px] leading-tight text-cc-muted"
            >
              <span
                data-testid="session-hover-attention-status-dot"
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${attentionStatus.dotClassName}`}
                aria-hidden="true"
              />
              <span className="min-w-0 truncate">{attentionStatus.label}</span>
            </div>
          )}
          {s.cwd && (
            <SessionPathSummary
              cwd={s.cwd}
              repoRoot={s.repoRoot}
              isWorktree={s.isWorktree}
              testIdPrefix="session-hover-path"
            />
          )}
        </div>

        {leaderSession && (
          <div data-testid="session-hover-herded-by" className="px-4 py-2 border-t border-cc-border/50">
            <span className="text-[10px] uppercase tracking-wider text-cc-muted/60">Herded by</span>
            <div className="mt-1">
              <SessionNumChip
                sessionId={leaderSession}
                className="text-[11px] font-mono px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-400 hover:bg-amber-500/20 cursor-pointer transition-colors"
              />
            </div>
          </div>
        )}
        {s.isOrchestrator && leaderActiveQuestRows.length > 0 && (
          <div data-testid="session-hover-active-quests" className="px-4 py-2 border-t border-cc-border/50">
            <span className="text-[10px] uppercase tracking-wider text-cc-muted/60">Active quests</span>
            <div className="mt-1 space-y-0.5">
              {leaderActiveQuestRows.map((row) => {
                const phaseStyle = row.phaseColor ? { color: row.phaseColor } : undefined;
                return (
                  <button
                    type="button"
                    key={row.questId}
                    onClick={(event) => {
                      event.stopPropagation();
                      openQuestThread(s.id, row.threadKey, sdkSessions);
                      onMouseLeave();
                    }}
                    className="-mx-2 grid w-[calc(100%+1rem)] grid-cols-[minmax(0,1fr)_auto] items-center gap-2 cursor-pointer rounded-md px-2 py-0.5 text-left transition-colors hover:bg-cc-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-cc-primary/70"
                    title={`Open ${row.questId}'s thread`}
                    aria-label={`${row.phaseLabel}: ${row.title}`}
                    data-testid="session-hover-active-quest-row"
                    data-quest-id={row.questId}
                    data-phase-color={row.phaseColorName}
                    data-title-color="normal"
                  >
                    <span
                      className="min-w-0 truncate text-[12px] font-medium leading-snug text-cc-fg"
                      title={row.title}
                      data-testid="session-hover-active-quest-title"
                    >
                      {row.title}
                    </span>
                    <span
                      className="shrink-0 text-[10px] font-medium text-cc-muted/70"
                      style={phaseStyle}
                      data-testid="session-hover-active-quest-phase"
                    >
                      {row.phaseLabel}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
        {activeQuest && (
          <div data-testid="session-hover-active-quest" className="px-4 py-2 border-t border-cc-border/50">
            <span className="text-[10px] uppercase tracking-wider text-cc-muted/60">Active quest</span>
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                // A worker's quest thread lives in its leader; a quest no leader runs opens its details.
                if (workerQuestLeaderId) openQuestThread(workerQuestLeaderId, activeQuest.questId, sdkSessions);
                else openQuestOverlayRouteAware(activeQuest.questId);
                onMouseLeave();
              }}
              className="-mx-2 mt-1 flex w-[calc(100%+1rem)] min-w-0 items-center gap-2 cursor-pointer rounded-md px-2 py-0.5 text-left transition-colors hover:bg-cc-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-cc-primary/70"
              title={workerQuestLeaderId ? `Open ${activeQuest.questId}'s thread` : `Open ${activeQuest.questId}`}
              data-testid="session-hover-active-quest-open"
            >
              <span className="inline-flex shrink-0 items-center rounded-full border border-cc-primary/15 bg-cc-primary/10 px-2 py-0.5 text-[11px] font-medium text-cc-primary">
                {activeQuest.questId}
              </span>
              <span className="min-w-0 truncate text-[11px] text-cc-muted">{activeQuest.title}</span>
            </button>
          </div>
        )}

        {/* Task history + last message preview */}
        {showTaskHistory ? (
          <div className="px-4 py-2 border-t border-cc-border/50 space-y-1.5">
            <span className="text-[10px] uppercase tracking-wider text-cc-muted/60">Tasks</span>
            <div
              ref={taskHistoryScrollRef}
              data-testid="session-hover-task-history-scroll"
              className="max-h-40 overflow-y-auto pr-2 pb-1 space-y-1.5"
              style={{ scrollbarGutter: "stable both-edges" }}
            >
              {taskEntries.map((task, i) => (
                <div key={i} className="grid grid-cols-[1.75rem_minmax(0,1fr)] items-start gap-1.5">
                  <span className="text-[10px] tabular-nums text-right text-cc-muted/60 mt-px">{i + 1}.</span>
                  <span className="text-[12px] text-cc-fg leading-snug line-clamp-1">{task.title}</span>
                </div>
              ))}
            </div>
            {resolvedSessionPreview && (
              <div className="pt-1 border-t border-cc-border/30">
                <span className="text-[10px] uppercase tracking-wider text-cc-muted/60">Last message</span>
                <p className="text-[11px] text-cc-muted leading-relaxed line-clamp-2 italic mt-0.5">
                  {resolvedSessionPreview.length >= 80 ? `${resolvedSessionPreview}...` : resolvedSessionPreview}
                </p>
              </div>
            )}
          </div>
        ) : resolvedSessionPreview ? (
          <div className="px-4 py-2 border-t border-cc-border/50">
            {s.isOrchestrator && (
              <span className="text-[10px] uppercase tracking-wider text-cc-muted/60">Last message</span>
            )}
            <p
              className={`text-[12px] text-cc-muted leading-relaxed line-clamp-3 italic ${
                s.isOrchestrator ? "mt-0.5" : ""
              }`}
            >
              {resolvedSessionPreview.length >= 80 ? `${resolvedSessionPreview}...` : resolvedSessionPreview}
            </p>
          </div>
        ) : null}

        {/* Git section */}
        {(s.gitBranch || hasBranchDivergence || hasLineDiff) && (
          <div className="px-4 py-2 border-t border-cc-border/50">
            {s.gitBranch && (
              <div className="flex items-center gap-1.5 text-[12px] text-cc-muted leading-tight">
                {s.isWorktree ? (
                  <svg viewBox="0 0 16 16" fill="currentColor" className="w-3 h-3 shrink-0 opacity-50">
                    <path d="M5 3.25a.75.75 0 11-1.5 0 .75.75 0 011.5 0zm0 2.122a2.25 2.25 0 10-1.5 0v5.256a2.25 2.25 0 101.5 0V5.372zM4.25 12a.75.75 0 100 1.5.75.75 0 000-1.5zm7.5-9.5a.75.75 0 100 1.5.75.75 0 000-1.5zm-2.25.75a2.25 2.25 0 113 2.122V7A2.5 2.5 0 0110 9.5H6a1 1 0 000 2h4a2.5 2.5 0 012.5 2.5v.628a2.25 2.25 0 11-1.5 0V14a1 1 0 00-1-1H6a2.5 2.5 0 01-2.5-2.5V10a2.5 2.5 0 012.5-2.5h4a1 1 0 001-1V5.372a2.25 2.25 0 01-1.5-2.122z" />
                  </svg>
                ) : (
                  <svg viewBox="0 0 16 16" fill="currentColor" className="w-3 h-3 shrink-0 opacity-50">
                    <path d="M11.75 2.5a.75.75 0 100 1.5.75.75 0 000-1.5zm-2.116.862a2.25 2.25 0 10-.862.862A4.48 4.48 0 007.25 7.5h-1.5A2.25 2.25 0 003.5 9.75v.318a2.25 2.25 0 101.5 0V9.75a.75.75 0 01.75-.75h1.5a5.98 5.98 0 003.884-1.435A2.25 2.25 0 109.634 3.362zM4.25 12a.75.75 0 100 1.5.75.75 0 000-1.5z" />
                  </svg>
                )}
                <span className="break-all">{s.gitBranch}</span>
                {s.isWorktree && (
                  <span className="text-[9px] bg-cc-primary/10 text-cc-primary px-1 rounded shrink-0">wt</span>
                )}
              </div>
            )}
            {(hasBranchDivergence || hasLineDiff || hasSkippedDiffStats) && (
              <div className="flex items-center gap-2 mt-1 text-[11px] text-cc-muted">
                {hasBranchDivergence && (
                  <span className="flex items-center gap-1">
                    {s.gitAhead > 0 && <span className="text-green-500">{s.gitAhead}&#8593;</span>}
                    {s.gitBehind > 0 && <span className="text-cc-warning">{s.gitBehind}&#8595;</span>}
                  </span>
                )}
                {hasLineDiff && (
                  <span className="flex items-center gap-1">
                    <span className="text-green-500">+{s.linesAdded}</span>
                    <span className="text-red-400">-{s.linesRemoved}</span>
                  </span>
                )}
                {hasSkippedDiffStats && <span>{s.diffStatsSkippedReason}</span>}
              </div>
            )}
            {/* Worktree liveness status for archived worktree sessions */}
            {s.archived && s.isWorktree && s.worktreeExists !== undefined && (
              <div
                className={`flex items-center gap-1.5 mt-1 text-[11px] ${
                  s.worktreeCleanupStatus === "failed"
                    ? "text-red-400"
                    : s.worktreeCleanupStatus === "pending"
                      ? "text-amber-500"
                      : s.worktreeExists
                        ? s.worktreeDirty
                          ? "text-amber-500"
                          : "text-green-500"
                        : "text-cc-muted"
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                    s.worktreeCleanupStatus === "failed"
                      ? "bg-red-400"
                      : s.worktreeCleanupStatus === "pending"
                        ? "bg-amber-500"
                        : s.worktreeExists
                          ? s.worktreeDirty
                            ? "bg-amber-500"
                            : "bg-green-500"
                          : "bg-cc-muted/50"
                  }`}
                />
                {s.worktreeCleanupStatus === "pending"
                  ? "Worktree cleanup in progress"
                  : s.worktreeCleanupStatus === "failed"
                    ? s.worktreeCleanupError || "Worktree cleanup failed"
                    : s.worktreeExists
                      ? s.worktreeDirty
                        ? "Worktree preserved (uncommitted changes)"
                        : "Worktree preserved"
                      : "Worktree deleted"}
              </div>
            )}
          </div>
        )}

        {/* Stats row */}
        {(turns > 0 ||
          contextPercent > 0 ||
          messageHistoryBytes > 0 ||
          codexRetainedPayloadBytes > 0 ||
          contextWindow > 0 ||
          s.lastActivityAt) && (
          <div className="px-4 py-2 border-t border-cc-border/50 space-y-1.5">
            <SessionContextStats
              contextPercent={contextPercent}
              contextWindow={contextWindow}
              contextWindowTitle={contextWindowTitle}
              configuredContextWindow={configuredMaxContextLength}
              configuredContextWindowKind={isCodexSession ? "usable-target" : "raw-max"}
            />
            <SessionPayloadStats
              turns={turns}
              contextPercent={contextPercent}
              contextWindow={contextWindow}
              contextWindowTitle={contextWindowTitle}
              configuredContextWindow={configuredMaxContextLength}
              configuredContextWindowKind={isCodexSession ? "usable-target" : "raw-max"}
              historyBytes={messageHistoryBytes}
              codexRetainedPayloadBytes={codexRetainedPayloadBytes}
              isCodexSession={isCodexSession}
              lastActivityAt={s.lastActivityAt}
              showContextStats={false}
            />
          </div>
        )}

        {/* Session metadata */}
        <div className="px-4 py-2 border-t border-cc-border/50 space-y-1">
          <div className="flex items-center gap-1.5 text-[11px] text-cc-muted">
            <svg viewBox="0 0 16 16" fill="currentColor" className="w-3 h-3 shrink-0 opacity-50">
              <path d="M2 3.5A1.5 1.5 0 013.5 2h9A1.5 1.5 0 0114 3.5v9a1.5 1.5 0 01-1.5 1.5h-9A1.5 1.5 0 012 12.5v-9zM5.243 5.15a.5.5 0 00-.736.676l2.35 2.56-2.35 2.56a.5.5 0 00.736.676l2.5-2.722a.5.5 0 000-.676l-2.5-2.074zM8.5 11a.5.5 0 000 1h3a.5.5 0 000-1h-3z" />
            </svg>
            <span className="text-[10px] text-cc-muted/80 shrink-0">session</span>
            <span className="font-mono text-[10px] truncate" title={s.id}>
              {s.id}
            </span>
          </div>
          <div className="flex items-center gap-1.5 text-[11px] text-cc-muted">
            <svg viewBox="0 0 16 16" fill="currentColor" className="w-3 h-3 shrink-0 opacity-50">
              <path d="M2 3.5A1.5 1.5 0 013.5 2h9A1.5 1.5 0 0114 3.5v9a1.5 1.5 0 01-1.5 1.5h-9A1.5 1.5 0 012 12.5v-9zM5.243 5.15a.5.5 0 00-.736.676l2.35 2.56-2.35 2.56a.5.5 0 00.736.676l2.5-2.722a.5.5 0 000-.676l-2.5-2.074zM8.5 11a.5.5 0 000 1h3a.5.5 0 000-1h-3z" />
            </svg>
            <span className="text-[10px] text-cc-muted/80 shrink-0">cli</span>
            <span className="font-mono text-[10px] truncate" title={cliSessionId || "Not available yet"}>
              {cliSessionId || "Not available yet"}
            </span>
          </div>
          <div className="flex items-center gap-1.5 text-[11px] text-cc-muted">
            <svg viewBox="0 0 16 16" fill="currentColor" className="w-3 h-3 shrink-0 opacity-50">
              <path d="M3 2a1 1 0 00-1 1v10a1 1 0 001 1h10a1 1 0 001-1V3a1 1 0 00-1-1h-1V1h-1v1H5V1H4v1H3zm10 4H3v7h10V6z" />
            </svg>
            <span className="text-[10px] text-cc-muted/80 shrink-0">created</span>
            <span className="text-[10px] truncate" title={createdAtLabel}>
              {createdAtLabel}
            </span>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
