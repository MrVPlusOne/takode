import { useState, useEffect, useCallback, useRef, useMemo, type CSSProperties } from "react";
import { hasUnreadSessionAttention } from "../utils/session-attention-status.js";
import {
  hydrateChatDisplaySettingsFromServer,
  hydrateShortcutSettingsFromServer,
  useStore,
  type PendingSession,
} from "../store.js";
import { api } from "../api.js";
import { normalizeSendKeyScheme } from "../../shared/send-key-scheme.js";
import { normalizeTypingEffect, normalizeTypingThrows } from "../../shared/typing-effect.js";
import { parseDiagnosticsSettings } from "../../shared/diagnostics-settings.js";
import { normalizeRemindLaterUnit } from "../../shared/remind-later-unit.js";
import { normalizeLeaderProfileCollapsedPools } from "../../shared/leader-profile-portraits.js";
import { normalizeSidebarViewMode } from "../../shared/sidebar-view-mode.js";
import { normalizeScenicBackground } from "../../shared/scenic-background.js";
import { connectionDelivering, connectSession, syncedProjectionsLive } from "../ws.js";
import { navigateToSession, navigateToSessionThread, secondaryPageFromHash } from "../utils/routing.js";
import { openSecondaryPage, toggleSecondaryPage } from "../utils/secondary-view.js";
import { cancelPendingCreation } from "../utils/pending-creation.js";
import { getTreeGroupNewSessionDefaultsKey } from "../utils/new-session-defaults.js";
import { bootstrapServerId, scopedGetItem } from "../utils/scoped-storage.js";
import { useRememberedFold } from "../utils/remembered-folds.js";
import { SidebarViewSwitch, useCompactWhenCrowded } from "./SidebarViewSwitch.js";
import { ThreadsCountButton } from "./AttentionCount.js";
import { SessionItem } from "./SessionItem.js";
import { ArchivedSessionSection, type CommonSessionItemProps } from "./ArchivedSessionSection.js";
import { useStableCallbacks } from "../hooks/useStableCallbacks.js";
import { AssistantPlace, useAssistantStatusUpdates } from "./AssistantPlace.js";
import { SessionContextMenu } from "./SessionContextMenu.js";
import { useSessionActions } from "../hooks/useSessionActions.js";
import { SessionHoverCard } from "./SessionHoverCard.js";
import { SidebarBuildLabel } from "./SidebarBuildLabel.js";
import { SidebarGlossaryLink } from "../glossary/SidebarGlossaryLink.js";
import { SidebarGlobalSearch } from "./SidebarGlobalSearch.js";
import { SidebarTitleRow } from "./SidebarTitleRow.js";
import { SidebarLockToggle } from "./SidebarFold.js";
import { useDesktopShellLayout } from "../hooks/useDesktopShellLayout.js";
import { QuietModeButton } from "./QuietMode.js";
import { SidebarUsageBar } from "./SidebarUsageBar.js";
import { RecentNewSessionMenuButton, RecentSessionList, RecentSpacesStatus } from "./RecentSessionList.js";
import { SidebarThreadsMode, ThreadsModeNewButton, useThreadsModeData } from "./sidebar-threads/SidebarThreadsMode.js";
import { Spinner } from "./LoadingIndicators.js";
import type { SdkSessionInfo } from "../types.js";
import {
  beginActiveSessionListRequest,
  hydrateSessionList,
  isActiveSessionListBeingRead,
  refreshTreeGroups as hydrateTreeGroups,
  SIDEBAR_SESSION_POLL_INTERVAL_MS,
  SIDEBAR_SESSION_STALE_REFRESH_MS,
} from "../session-list-hydration.js";
import { noteSessionListRead } from "../list-freshness.js";
import { liveRequest } from "../utils/live-request.js";
import { buildSidebarVisibleSessions } from "../utils/sidebar-visible-sessions.js";
import { resolveSessionNavigation } from "../utils/session-navigation-resolver.js";
import { buildReviewerByParent } from "../utils/reviewer-by-parent.js";
import { openTerminalForCurrentSession, terminalButtonTitle } from "../utils/terminal-window.js";
import { requestAutoSessionGitStatusRefreshes } from "../utils/session-git-status-auto-refresh.js";
import type { SidebarSessionItem } from "../utils/sidebar-session-item.js";
import {
  buildHerdGroupBadgeThemes,
  getHerdGroupLeaderId,
  type HerdGroupBadgeTheme,
} from "../utils/herd-group-theme.js";
import { getShortcutTitle } from "../shortcuts.js";
import { useArchivedSessionPaging } from "../hooks/useArchivedSessionPaging.js";
import { TodoDueBadge } from "./TodoDueBadge.js";

/**
 * The sessions panel. `titleRow` is off while the desktop panel is unlocked and dropped down
 * below its folded top row, which then shows the logo and navigation instead.
 */
export function Sidebar({
  onOpenUniversalSearch,
  titleRow = true,
}: {
  onOpenUniversalSearch?: () => void;
  titleRow?: boolean;
} = {}) {
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");
  // Folded by default; opened, it stays open across reloads (and loads its first page then).
  const [archivedFolded, toggleArchivedFold] = useRememberedFold("sidebar:archived", true);
  const showArchived = !archivedFolded;
  const [contextMenu, setContextMenu] = useState<{ sessionId: string; x: number; y: number } | null>(null);
  const [hoveredSession, setHoveredSession] = useState<{ sessionId: string; rect: DOMRect } | null>(null);
  const [hash, setHash] = useState(() => (typeof window !== "undefined" ? window.location.hash : ""));
  const editInputRef = useRef<HTMLInputElement>(null);
  const sdkSessions = useStore((s) => s.sdkSessions);
  const currentSessionId = useStore((s) => s.currentSessionId);
  const setCurrentSession = useStore((s) => s.setCurrentSession);
  const recentlyRenamed = useStore((s) => s.recentlyRenamed);
  const clearRecentlyRenamed = useStore((s) => s.clearRecentlyRenamed);
  const sessionTaskHistory = useStore((s) => s.sessionTaskHistory);
  const sessionAttention = useStore((s) => s.sessionAttention);
  const sessionNotifications = useStore((s) => s.sessionNotifications);
  const sidebarViewMode = useStore((s) => s.sidebarViewMode);
  const viewRowRef = useRef<HTMLDivElement>(null);
  const viewSwitchCompact = useCompactWhenCrowded(viewRowRef);
  const setSidebarViewMode = useStore((s) => s.setSidebarViewMode);
  const threadsView = sidebarViewMode === "threads";
  const treeGroups = useStore((s) => s.treeGroups);
  const treeAssignments = useStore((s) => s.treeAssignments);
  const expandedHerdNodes = useStore((s) => s.expandedHerdNodes);
  const treeNodeOrder = useStore((s) => s.treeNodeOrder);
  const pendingSessions = useStore((s) => s.pendingSessions);
  const serverName = useStore((s) => s.serverName);
  const setServerName = useStore((s) => s.setServerName);
  const shortcutSettings = useStore((s) => s.shortcutSettings);
  const sessionScrollerRef = useRef<HTMLDivElement>(null);
  const {
    archivedSessionPage,
    autoLoadUnsupported: archivedAutoLoadUnsupported,
    loadArchivedSessionsPage,
    loadMoreSentinelRef: archivedLoadMoreSentinelRef,
  } = useArchivedSessionPaging({ showArchived, scrollerRef: sessionScrollerRef });
  const secondaryPage = secondaryPageFromHash(hash);
  const isSettingsPage = secondaryPage === "settings";
  const isTerminalPage = secondaryPage === "terminal";
  const isScheduledPage = secondaryPage === "scheduled";
  const isQuestmasterPage = secondaryPage === "questmaster";
  const isMemoryPage = secondaryPage === "memory";
  const isDesktopLayout = useDesktopShellLayout();
  useAssistantStatusUpdates();
  const shortcutPlatform = typeof navigator === "undefined" ? undefined : navigator.platform;

  const refreshTreeGroups = useCallback(async () => {
    await hydrateTreeGroups();
  }, []);

  const refreshSessionListNow = useCallback(
    async (refreshArchivedPage = false) => {
      try {
        const requestSequence = beginActiveSessionListRequest();
        const list = await api.listSessions({ includeArchived: false });
        hydrateSessionList(list, { preserveMissingArchived: true, activeSnapshotRequestSequence: requestSequence });
        if (refreshArchivedPage) await loadArchivedSessionsPage({ reset: true });
      } catch (err) {
        console.warn("[sidebar] session refresh failed:", err);
      }
    },
    [loadArchivedSessionsPage],
  );

  const sessionActions = useSessionActions(refreshSessionListNow, showArchived || archivedSessionPage.loaded);
  const {
    handleUnarchiveSession,
    handleDeleteSession,
    archiveConfirmation,
    confirmArchive,
    confirmArchiveHerdMembers,
    cancelArchive,
  } = sessionActions;

  // Refresh sidebar session snapshots. The fixed 5s poll is existing behavior;
  // focus/pageshow only adds a stale-gated one-shot for mobile/background restores.
  useEffect(() => {
    let active = true;
    let refreshInFlight: Promise<void> | null = null;
    let lastRefreshStartedAt = 0;
    /** On a slow connection a read takes seconds: the next poll leaves it a few times that long for the rest. */
    let nextPollAt = 0;
    // ETag of the list last hydrated here. While the session socket delivers every
    // listed session's projections it keeps those fields current, so the poll asks
    // for the rest only: an unchanged rest costs a 304, a changed one comes without them.
    let listEtag: string | null = null;

    function refreshSessionList(force: boolean) {
      const now = Date.now();
      if (!force && now - lastRefreshStartedAt < SIDEBAR_SESSION_STALE_REFRESH_MS) {
        return refreshInFlight ?? Promise.resolve();
      }
      if (refreshInFlight) return refreshInFlight;
      lastRefreshStartedAt = now;
      refreshInFlight = (async () => {
        try {
          const requestSequence = beginActiveSessionListRequest();
          const live = syncedProjectionsLive();
          const changed = await liveRequest((signal) =>
            api.pollActiveSessions(live ? listEtag : null, { socketProjections: live, signal }),
          );
          if (active && changed) {
            listEtag = changed.etag;
            hydrateSessionList(changed.sessions, {
              preserveMissingArchived: true,
              activeSnapshotRequestSequence: requestSequence,
            });
          }
          noteSessionListRead(now, { full: !live });
          nextPollAt = Date.now() + 4 * (Date.now() - now);
        } catch (e) {
          console.warn("[sidebar] session poll failed:", e);
        } finally {
          refreshInFlight = null;
        }
      })();
      return refreshInFlight;
    }

    function refreshIfVisibleAndStale() {
      if (document.visibilityState === "hidden") return;
      refreshSessionList(false);
    }

    // What changed while the page was away shows now, not at the next poll; a read from before was dropped.
    // After a longer absence the whole list is read elsewhere (`installActiveSessionMetadataRefreshListeners`).
    function refreshOnReturn() {
      if (document.visibilityState === "hidden") return;
      setTimeout(() => {
        if (isActiveSessionListBeingRead()) return;
        void (refreshInFlight ?? Promise.resolve()).then(() => {
          if (active) return refreshSessionList(true);
        });
      });
    }

    // While the socket still brings the current state, a poll would only slow it down.
    const interval = setInterval(() => {
      if (Date.now() >= nextPollAt && !connectionDelivering()) void refreshSessionList(true);
    }, SIDEBAR_SESSION_POLL_INTERVAL_MS);
    window.addEventListener("focus", refreshIfVisibleAndStale);
    window.addEventListener("pageshow", refreshIfVisibleAndStale);
    document.addEventListener("visibilitychange", refreshOnReturn);
    return () => {
      active = false;
      clearInterval(interval);
      window.removeEventListener("focus", refreshIfVisibleAndStale);
      window.removeEventListener("pageshow", refreshIfVisibleAndStale);
      document.removeEventListener("visibilitychange", refreshOnReturn);
    };
  }, []);

  // Hydrate tree groups on mount so sidebar renders correct grouping immediately.
  // After this initial fetch, WebSocket tree_groups_update keeps groups in sync.
  useEffect(() => {
    refreshTreeGroups()
      .then((tgs) => {
        return tgs;
      })
      .catch((e) => {
        console.warn("[sidebar] tree group hydration failed:", e);
      });
  }, [refreshTreeGroups]);

  useEffect(() => {
    api
      .getSettings()
      .then((s) => {
        if (s.serverName) setServerName(s.serverName);
        if (s.serverId) {
          const migrated = bootstrapServerId(s.serverId);
          if (migrated) {
            // First visit to this server — re-read store state from now-scoped keys
            const store = useStore.getState();
            const sessionId = scopedGetItem("cc-current-session");
            store.setCurrentSession(sessionId);
          }
        }
        hydrateShortcutSettingsFromServer(s).catch((err) => {
          console.warn("[sidebar] shortcut settings hydration failed:", err);
        });
        hydrateChatDisplaySettingsFromServer(s);
        useStore.setState({
          sendKeyScheme: normalizeSendKeyScheme(s.sendKeyScheme),
          diagnostics: parseDiagnosticsSettings(s.diagnostics),
          sidebarViewMode: normalizeSidebarViewMode(s.sidebarViewMode),
          scenicBackground: normalizeScenicBackground(s.scenicBackground),
          assistantOrderEnabled: s.assistantOrderEnabled === true,
          typingEffect: normalizeTypingEffect(s.typingEffect),
          typingThrows: normalizeTypingThrows(s.typingThrows),
          leaderProfileCollapsedPools: normalizeLeaderProfileCollapsedPools(s.leaderProfileCollapsedPools),
          remindLaterUnit: normalizeRemindLaterUnit(s.remindLaterUnit),
        });
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    const onHashChange = () => setHash(window.location.hash);
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  function handleSelectSession(sessionId: string) {
    setContextMenu(null);
    api.markSessionRead?.(sessionId, { mode: "session-view" }).catch(() => {});
    // Navigate to session hash — App.tsx hash effect handles setCurrentSession + connectSession
    navigateToSession(sessionId);
    if (!isDesktopLayout) {
      useStore.getState().setSidebarOpen(false);
    }
  }

  /** Tree view variant: assigns new session to the tree group after creation. */
  function handleCreateSessionInTreeGroup(treeGroupId: string) {
    const normalizedTreeGroupId = treeGroupId.trim();
    if (!normalizedTreeGroupId) return;

    useStore.getState().openNewSessionModal({
      treeGroupId: normalizedTreeGroupId,
      newSessionDefaultsKey: getTreeGroupNewSessionDefaultsKey(normalizedTreeGroupId),
    });

    if (!isDesktopLayout) {
      useStore.getState().setSidebarOpen(false);
    }
  }

  useEffect(() => {
    if (editingSessionId && editInputRef.current) {
      editInputRef.current.focus();
      editInputRef.current.select();
    }
  }, [editingSessionId]);

  function confirmRename() {
    if (editingSessionId && editingName.trim()) {
      api.renameSession(editingSessionId, editingName.trim()).catch(() => {});
    }
    setEditingSessionId(null);
    setEditingName("");
  }

  function cancelRename() {
    setEditingSessionId(null);
    setEditingName("");
  }

  function handleStartRename(id: string, currentName: string) {
    setEditingSessionId(id);
    setEditingName(currentName);
  }

  function handleContextMenu(e: React.MouseEvent, sessionId: string) {
    setContextMenu({ sessionId, x: e.clientX, y: e.clientY });
  }

  const hoverIntentRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  function handleHoverStart(sessionId: string, rect: DOMRect) {
    if (hoverIntentRef.current) clearTimeout(hoverIntentRef.current);
    setHoveredSession({ sessionId, rect });
  }

  function handleHoverEnd() {
    hoverIntentRef.current = setTimeout(() => {
      setHoveredSession(null);
    }, 100);
  }

  function handleHoverCardEnter() {
    if (hoverIntentRef.current) clearTimeout(hoverIntentRef.current);
  }

  function handleHoverCardLeave() {
    setHoveredSession(null);
  }

  async function handleRetryWorktreeCleanup(e: React.MouseEvent, sessionId: string) {
    e.stopPropagation();
    let shouldRefreshImmediately = true;
    try {
      const result = await api.retryWorktreeCleanup(sessionId);
      if (result.candidate) {
        useStore.getState().updateSdkSession(result.candidate.sessionId, {
          worktreeExists: result.candidate.exists,
          worktreeCleanupStatus: result.candidate.cleanupStatus ?? undefined,
          worktreeCleanupError: result.candidate.cleanupError ?? undefined,
          worktreeCleanupStartedAt: result.candidate.cleanupStartedAt ?? undefined,
          worktreeCleanupFinishedAt: result.candidate.cleanupFinishedAt ?? undefined,
        });
        shouldRefreshImmediately = false;
      }
    } catch (error) {
      window.alert(error instanceof Error ? error.message : "Failed to retry worktree cleanup");
      return;
    }
    if (shouldRefreshImmediately) void refreshSessionListNow(true);
    window.setTimeout(() => void refreshSessionListNow(true), 1500);
  }

  useEffect(() => {
    if (showArchived && !archivedSessionPage.loaded && !archivedSessionPage.loading)
      void loadArchivedSessionsPage({ reset: true });
  }, [archivedSessionPage.loaded, archivedSessionPage.loading, loadArchivedSessionsPage, showArchived]);

  const {
    allSessionList,
    activeSessions,
    activeReviewers,
    cronSessions,
    archivedSessions,
    orderedVisibleSessionIds,
    treeViewGroups,
    recentNodes,
    sessionSetAttention,
  } = useMemo(
    () =>
      buildSidebarVisibleSessions({
        sdkSessions,
        treeGroups,
        treeAssignments,
        treeNodeOrder,
        expandedHerdNodes,
        sessionAttention,
      }),
    [sdkSessions, treeGroups, treeAssignments, treeNodeOrder, sessionAttention, expandedHerdNodes],
  );

  const threadsData = useThreadsModeData(recentNodes, threadsView);

  useEffect(() => {
    const sessionById = new Map(allSessionList.map((session) => [session.id, session] as const));
    const visibleWorkerSessions = orderedVisibleSessionIds
      .map((sessionId) => sessionById.get(sessionId))
      .filter((session) => session && session.herdedBy && session.id !== currentSessionId);
    requestAutoSessionGitStatusRefreshes(visibleWorkerSessions, { requireStale: true });
  }, [allSessionList, currentSessionId, orderedVisibleSessionIds]);

  // Map: parentSessionNum -> reviewer SessionItem (for inline badge on parent row).
  // Includes archived reviewers so historical review trajectories stay inspectable
  // from their parent without becoming standalone sidebar clutter.
  const reviewerByParent = useMemo(() => buildReviewerByParent(allSessionList), [allSessionList]);
  const visibleArchivedSessions = useMemo(() => {
    const archivedById = new Map(archivedSessions.map((session) => [session.id, session] as const));
    return archivedSessionPage.ids
      .map((sessionId) => archivedById.get(sessionId))
      .filter((session): session is SidebarSessionItem => !!session);
  }, [archivedSessionPage.ids, archivedSessions]);
  const [cronFolded, toggleCronFold] = useRememberedFold("sidebar:scheduled");
  const showCronSessions = !cronFolded;
  const highlightedSidebarSessionId = currentSessionId;
  const highlightedSidebarSelector = highlightedSidebarSessionId
    ? `button[data-session-id='${highlightedSidebarSessionId}'][data-active-session='true']`
    : null;

  useEffect(() => {
    if (!highlightedSidebarSessionId || !highlightedSidebarSelector) return;
    const scroller = sessionScrollerRef.current;
    if (!scroller) return;
    const highlightedRow = scroller.querySelector<HTMLElement>(highlightedSidebarSelector);
    if (!highlightedRow) return;
    highlightedRow.scrollIntoView({ block: "nearest" });
  }, [highlightedSidebarSessionId, highlightedSidebarSelector]);

  const hasNoActiveSessionRows =
    treeViewGroups.every((group) => group.nodes.length === 0) &&
    activeSessions.length === 0 &&
    cronSessions.length === 0 &&
    pendingSessions.size === 0;

  const herdHoverHighlights = useMemo(() => new Map<string, "leader" | "worker">(), []);
  const herdGroupBadgeThemes = useMemo(() => {
    const leaderThemes = buildHerdGroupBadgeThemes(allSessionList);
    const sessionThemes = new Map<string, HerdGroupBadgeTheme>();

    for (const session of allSessionList) {
      const leaderId = getHerdGroupLeaderId(session);
      if (!leaderId) continue;
      const theme = leaderThemes.get(leaderId);
      if (theme) sessionThemes.set(session.id, theme);
    }

    return sessionThemes;
  }, [allSessionList]);

  // Stable handler identities let memoized session rows skip re-rendering when the list
  // re-renders for another session's update.
  const sessionItemHandlers = useStableCallbacks({
    onSelect: handleSelectSession,
    onUnarchive: handleUnarchiveSession,
    onRetryWorktreeCleanup: handleRetryWorktreeCleanup,
    onDelete: handleDeleteSession,
    onClearRecentlyRenamed: clearRecentlyRenamed,
    onContextMenu: handleContextMenu,
    onHoverStart: handleHoverStart,
    onHoverEnd: handleHoverEnd,
    onConfirmRename: confirmRename,
    onCancelRename: cancelRename,
    onConfirmArchive: confirmArchive,
    onConfirmArchiveHerdMembers: confirmArchiveHerdMembers,
    onCancelArchive: cancelArchive,
  });
  const sessionItemProps: CommonSessionItemProps = {
    ...sessionItemHandlers,
    editingSessionId,
    editingName,
    setEditingName,
    editInputRef,
    archiveConfirmation,
  };

  // Shared by the three views: Topics mode puts them in its Other sessions group.
  const pendingList = pendingSessions.size > 0 && (
    <div className="space-y-2 sm:space-y-0.5 mb-1">
      {Array.from(pendingSessions.values())
        .sort((a, b) => b.createdAt - a.createdAt)
        .map((ps) => (
          <PendingSessionItem
            key={ps.id}
            pending={ps}
            isActive={currentSessionId === ps.id}
            onSelect={() => {
              navigateToSession(ps.id);
            }}
            onCancel={() => cancelPendingCreation(ps.id)}
          />
        ))}
    </div>
  );
  const cronSection = cronSessions.length > 0 && (
    <div className="mt-2 pt-2 border-t border-cc-border">
      <button
        data-testid="sidebar-cron-fold"
        onClick={toggleCronFold}
        className="w-full px-3 py-1.5 text-[11px] font-medium text-violet-400 uppercase tracking-wider flex items-center gap-1.5 hover:text-violet-300 transition-colors cursor-pointer"
      >
        <svg
          viewBox="0 0 16 16"
          fill="currentColor"
          className={`w-3 h-3 transition-transform ${showCronSessions ? "rotate-90" : ""}`}
        >
          <path d="M6 4l4 4-4 4" />
        </svg>
        <svg viewBox="0 0 16 16" fill="currentColor" className="w-3 h-3 opacity-60">
          <path d="M8 2a6 6 0 100 12A6 6 0 008 2zM0 8a8 8 0 1116 0A8 8 0 010 8zm9-3a1 1 0 10-2 0v3a1 1 0 00.293.707l2 2a1 1 0 001.414-1.414L9 7.586V5z" />
        </svg>
        Scheduled Runs ({cronSessions.length})
      </button>
      {showCronSessions && (
        <div className="space-y-2 sm:space-y-0.5 mt-1">
          {cronSessions.map((s) => (
            <SessionItem
              key={s.id}
              session={s}
              isActive={currentSessionId === s.id}
              sessionName={s.name ?? undefined}
              permCount={s.permCount}
              attention={sessionSetAttention.get(s.id) ?? null}
              hasUnread={hasUnreadSessionAttention(sessionSetAttention.get(s.id))}
              isRecentlyRenamed={recentlyRenamed.has(s.id)}
              herdGroupBadgeTheme={herdGroupBadgeThemes.get(s.id)}
              herdHoverHighlight={herdHoverHighlights.get(s.id)}
              reviewerSession={s.sessionNum != null ? reviewerByParent.get(s.sessionNum) : undefined}
              useStatusBar
              {...sessionItemProps}
            />
          ))}
        </div>
      )}
    </div>
  );
  const archivedSection = (
    <ArchivedSessionSection
      showArchived={showArchived}
      hasNoActiveSessionRows={hasNoActiveSessionRows}
      loaded={archivedSessionPage.loaded}
      loading={archivedSessionPage.loading}
      error={archivedSessionPage.error}
      hasMore={archivedSessionPage.hasMore}
      total={archivedSessionPage.total}
      archivedSessions={visibleArchivedSessions}
      autoLoadUnsupported={archivedAutoLoadUnsupported}
      loadMoreSentinelRef={archivedLoadMoreSentinelRef}
      currentSessionId={currentSessionId}
      recentlyRenamed={recentlyRenamed}
      herdGroupBadgeThemes={herdGroupBadgeThemes}
      herdHoverHighlights={herdHoverHighlights}
      reviewerByParent={reviewerByParent}
      sessionItemProps={sessionItemProps}
      onToggle={toggleArchivedFold}
      onLoadMore={() => void loadArchivedSessionsPage()}
    />
  );

  return (
    <aside className="w-full sm:w-[var(--split-w,260px)] h-full flex flex-col bg-cc-sidebar border-r border-cc-border">
      {isDesktopLayout ? (
        <div className={`px-4 pb-3 border-b border-cc-border/60 ${titleRow ? "pt-4" : "pt-3"}`}>
          {titleRow && (
            <div className="mb-4">
              <SidebarTitleRow />
            </div>
          )}
          <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1">
              <SidebarGlobalSearch onOpenUniversalSearch={onOpenUniversalSearch} closePanelOnOpen={false} />
            </div>
            <SidebarLockToggle />
          </div>
        </div>
      ) : (
        // On the phone logo, search and close share one row, so the list gets the height.
        <div className="px-4 py-3 border-b border-cc-border/60">
          <SidebarTitleRow
            search={<SidebarGlobalSearch onOpenUniversalSearch={onOpenUniversalSearch} closePanelOnOpen tall />}
          />
        </div>
      )}

      <div
        ref={sessionScrollerRef}
        data-testid="sidebar-session-scroller"
        className={`flex-1 px-2 pb-2 overflow-x-hidden ${
          // The Threads view's groups scroll on their own, so the panel itself doesn't.
          threadsView ? "flex min-h-0 flex-col overflow-y-hidden" : "overflow-y-auto"
        }`}
        style={{ touchAction: "pan-y", overscrollBehaviorX: "none" }}
      >
        {allSessionList.length > 0 && (
          <div ref={viewRowRef} className="px-2 pt-2 pb-1.5 flex shrink-0 items-center gap-1">
            <SidebarViewSwitch mode={sidebarViewMode} compact={viewSwitchCompact} onSwitch={setSidebarViewMode} />
            {/* What waits on the user, whose Threads list drops over this panel's list. */}
            <ThreadsCountButton place="view-row" />
            {/* Not in the phone's Threads view: it counts sessions, not threads, and was never pressed there. */}
            {(isDesktopLayout || !threadsView) && (
              <RecentSpacesStatus spaces={treeViewGroups} hideUnread={threadsView} />
            )}
            {!threadsView && (
              <RecentNewSessionMenuButton spaces={treeViewGroups} onCreateSession={handleCreateSessionInTreeGroup} />
            )}
            {threadsView && (
              <ThreadsModeNewButton
                leaders={threadsData.leaders.map((leader) => leader.node)}
                spaces={treeViewGroups}
                onCreateSession={handleCreateSessionInTreeGroup}
                onOpened={() => {
                  if (!isDesktopLayout) useStore.getState().setSidebarOpen(false);
                }}
              />
            )}
          </div>
        )}

        {treeViewGroups.length === 0 &&
        activeSessions.length === 0 &&
        cronSessions.length === 0 &&
        archivedSessionPage.loaded &&
        (archivedSessionPage.total ?? 0) === 0 ? (
          <p className="px-3 py-8 text-xs text-cc-muted text-center leading-relaxed">No sessions yet.</p>
        ) : (
          <>
            {threadsView ? (
              <SidebarThreadsMode
                data={threadsData}
                currentSessionId={currentSessionId}
                sessionRowProps={sessionItemProps}
                onOpened={() => {
                  setContextMenu(null);
                  if (!isDesktopLayout) useStore.getState().setSidebarOpen(false);
                }}
                pendingSessions={pendingList}
                otherSessions={(others) => (
                  <>
                    <RecentSessionList
                      nodes={others}
                      currentSessionId={currentSessionId}
                      recentlyRenamed={recentlyRenamed}
                      sessionAttention={sessionSetAttention}
                      herdGroupBadgeThemes={herdGroupBadgeThemes}
                      rowProps={sessionItemProps}
                    />
                    {cronSection}
                    {archivedSection}
                  </>
                )}
              />
            ) : (
              <>
                {pendingList}
                <RecentSessionList
                  nodes={recentNodes}
                  currentSessionId={currentSessionId}
                  recentlyRenamed={recentlyRenamed}
                  sessionAttention={sessionSetAttention}
                  herdGroupBadgeThemes={herdGroupBadgeThemes}
                  rowProps={sessionItemProps}
                />
                {cronSection}
                {archivedSection}
              </>
            )}
          </>
        )}
      </div>

      <div className="px-3 py-2 border-t border-cc-border space-y-1.5">
        {/* The Threads view keeps it under its leaders instead. */}
        {!threadsView && <AssistantPlace current={currentSessionId} onOpen={handleSelectSession} />}
        <SidebarUsageBar />
        <div className="flex items-center justify-around">
          <button
            data-testid="sidebar-terminal-button"
            title={terminalButtonTitle(
              getShortcutTitle("Terminal", shortcutSettings, "open_terminal", shortcutPlatform),
            )}
            onClick={(event) => {
              openTerminalForCurrentSession(event);
              if (!isDesktopLayout) {
                useStore.getState().setSidebarOpen(false);
              }
            }}
            className={`p-2 rounded-lg transition-colors cursor-pointer ${
              isTerminalPage ? "bg-cc-active text-cc-fg" : "text-cc-muted hover:text-cc-fg hover:bg-cc-hover"
            }`}
          >
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" className="w-4 h-4">
              <rect x="1.5" y="2.5" width="13" height="11" rx="2" />
              <path d="M4.5 7l2.5 2-2.5 2" strokeLinecap="round" strokeLinejoin="round" />
              <path d="M9 11h3" strokeLinecap="round" />
            </svg>
          </button>
          <button
            data-testid="sidebar-todos-button"
            title="To-dos & Timers"
            aria-label="To-dos & Timers"
            onClick={() => {
              toggleSecondaryPage("scheduled");
              if (!isDesktopLayout) {
                useStore.getState().setSidebarOpen(false);
              }
            }}
            className={`p-2 rounded-lg transition-colors cursor-pointer ${
              isScheduledPage ? "bg-cc-active text-cc-fg" : "text-cc-muted hover:text-cc-fg hover:bg-cc-hover"
            }`}
          >
            <span className="relative flex">
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                className="w-4 h-4"
                aria-hidden="true"
              >
                <rect x="3" y="3" width="18" height="18" rx="4" />
                <path d="m7 8 1.5 1.5L11 7" strokeLinecap="round" strokeLinejoin="round" />
                <path d="M7 14h4" strokeLinecap="round" />
                <circle cx="16" cy="15" r="3" />
                <path d="M16 13.5V15l1 1" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <TodoDueBadge />
            </span>
          </button>
          <button
            data-testid="sidebar-memory-button"
            title="Memory"
            onClick={() => {
              toggleSecondaryPage("memory");
              if (!isDesktopLayout) {
                useStore.getState().setSidebarOpen(false);
              }
            }}
            className={`p-2 rounded-lg transition-colors cursor-pointer ${
              isMemoryPage ? "bg-cc-active text-cc-fg" : "text-cc-muted hover:text-cc-fg hover:bg-cc-hover"
            }`}
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="w-4 h-4"
              data-testid="memory-nav-icon"
            >
              <path d="M12 5a3 3 0 1 0-6 .1 4 4 0 0 0-2.5 5.8 4 4 0 0 0 .5 6.6A4 4 0 1 0 12 18Z" />
              <path d="M12 5a3 3 0 1 1 6 .1 4 4 0 0 1 2.5 5.8 4 4 0 0 1-.5 6.6A4 4 0 1 1 12 18Z" />
              <path d="M15 13a4.5 4.5 0 0 1-3-4 4.5 4.5 0 0 1-3 4" />
            </svg>
          </button>
          <button
            data-testid="sidebar-quests-button"
            title="Quests"
            onClick={() => {
              toggleSecondaryPage("questmaster");
              if (!isDesktopLayout) {
                useStore.getState().setSidebarOpen(false);
              }
            }}
            className={`p-2 rounded-lg transition-colors cursor-pointer ${
              isQuestmasterPage ? "bg-cc-active text-cc-fg" : "text-cc-muted hover:text-cc-fg hover:bg-cc-hover"
            }`}
          >
            <svg viewBox="0 0 16 16" fill="currentColor" className="w-4 h-4">
              <path d="M2.5 2a.5.5 0 00-.5.5v11a.5.5 0 00.5.5h11a.5.5 0 00.5-.5v-11a.5.5 0 00-.5-.5h-11zM1 2.5A1.5 1.5 0 012.5 1h11A1.5 1.5 0 0115 2.5v11a1.5 1.5 0 01-1.5 1.5h-11A1.5 1.5 0 011 13.5v-11zM4 5.75a.75.75 0 01.75-.75h6.5a.75.75 0 010 1.5h-6.5A.75.75 0 014 5.75zM4.75 8a.75.75 0 000 1.5h4.5a.75.75 0 000-1.5h-4.5zM4 11.25a.75.75 0 01.75-.75h2.5a.75.75 0 010 1.5h-2.5a.75.75 0 01-.75-.75z" />
            </svg>
          </button>
          <QuietModeButton />
          <button
            data-testid="sidebar-settings-button"
            title="Settings"
            onClick={() => {
              toggleSecondaryPage("settings");
              if (!isDesktopLayout) {
                useStore.getState().setSidebarOpen(false);
              }
            }}
            className={`p-2 rounded-lg transition-colors cursor-pointer ${
              isSettingsPage ? "bg-cc-active text-cc-fg" : "text-cc-muted hover:text-cc-fg hover:bg-cc-hover"
            }`}
          >
            <svg viewBox="0 0 20 20" fill="currentColor" className="w-4 h-4">
              <path
                fillRule="evenodd"
                d="M11.49 3.17c-.38-1.56-2.6-1.56-2.98 0a1.53 1.53 0 01-2.29.95c-1.35-.8-2.92.77-2.12 2.12.54.9.07 2.04-.95 2.29-1.56.38-1.56 2.6 0 2.98 1.02.25 1.49 1.39.95 2.29-.8 1.35.77 2.92 2.12 2.12.9-.54 2.04-.07 2.29.95.38 1.56 2.6 1.56 2.98 0 .25-1.02 1.39-1.49 2.29-.95 1.35.8 2.92-.77 2.12-2.12-.54-.9-.07-2.04.95-2.29 1.56-.38 1.56-2.6 0-2.98-1.02-.25-1.49-1.39-.95-2.29.8-1.35-.77-2.92-2.12-2.12-.9.54-2.04.07-2.29-.95zM10 13a3 3 0 100-6 3 3 0 000 6z"
                clipRule="evenodd"
              />
            </svg>
          </button>
        </div>
        <div className="flex items-center justify-center">
          <SidebarGlossaryLink closePanel={!isDesktopLayout} />
          <span className="text-[10px] text-cc-muted" aria-hidden="true">
            ·
          </span>
          <span className="min-w-0">
            <SidebarBuildLabel
              buildTime={__BUILD_TIME__}
              onOpenChangelog={() => {
                if (!isDesktopLayout) {
                  useStore.getState().setSidebarOpen(false);
                }
              }}
            />
          </span>
        </div>
      </div>
      <SessionContextMenu
        target={contextMenu}
        onClose={() => setContextMenu(null)}
        onRename={handleStartRename}
        actions={sessionActions}
      />
      {hoveredSession &&
        (() => {
          const s = allSessionList.find((item) => item.id === hoveredSession.sessionId);
          if (!s) return null;
          return (
            <SessionHoverCard
              session={s}
              sessionName={s.name ?? undefined}
              sessionPreview={s.lastMessagePreview || undefined}
              taskHistory={sessionTaskHistory.get(hoveredSession.sessionId)}
              anchorRect={hoveredSession.rect}
              onMouseEnter={handleHoverCardEnter}
              onMouseLeave={handleHoverCardLeave}
            />
          );
        })()}
    </aside>
  );
}

// ─── Pending Session Chip ────────────────────────────────────────────────────

function PendingSessionItem({
  pending,
  isActive,
  onSelect,
  onCancel,
}: {
  pending: PendingSession;
  isActive: boolean;
  onSelect: () => void;
  onCancel: () => void;
}) {
  const label = pending.createOpts.fixedName || pending.cwd?.split("/").pop() || "New session";
  const logoSrc = pending.backend === "codex" ? "/logo-codex.svg" : "/logo.png";
  const hasError = pending.status === "error";
  const isCreating = pending.status === "creating";

  // Accent color based on backend (matching SessionItem pattern)
  const accentColor = pending.backend === "codex" ? "border-blue-500" : "border-[#c47a4e]";

  return (
    <div
      onClick={onSelect}
      className={`group relative flex items-center gap-2.5 px-3 py-2 mx-1 rounded-lg cursor-pointer transition-colors border-l-2 ${accentColor} ${
        isActive ? "bg-cc-active" : "hover:bg-cc-hover"
      }`}
    >
      {/* Status indicator */}
      <div className="w-4 h-4 shrink-0 flex items-center justify-center">
        {isCreating && <Spinner className="w-3.5 h-3.5 text-cc-primary" />}
        {hasError && (
          <div className="w-3 h-3 rounded-full bg-cc-error/20 flex items-center justify-center">
            <div className="w-1.5 h-1.5 rounded-full bg-cc-error" />
          </div>
        )}
        {pending.status === "succeeded" && (
          <svg viewBox="0 0 16 16" fill="none" className="w-3.5 h-3.5 text-cc-success">
            <path
              d="M13.25 4.75L6 12 2.75 8.75"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        )}
      </div>

      {/* Name and subtitle */}
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-1.5">
          <img src={logoSrc} alt="" className="w-3 h-3 opacity-60" />
          <span className="text-xs font-medium text-cc-fg truncate">{label}</span>
        </div>
        <span className={`text-[10px] leading-tight truncate block ${hasError ? "text-cc-error" : "text-cc-muted"}`}>
          {hasError ? "Creation failed" : isCreating ? "Creating session..." : "Ready"}
        </span>
      </div>

      {/* Cancel/delete button (visible on hover) */}
      <button
        data-testid="sidebar-pending-cancel"
        onClick={(e) => {
          e.stopPropagation();
          onCancel();
        }}
        className="opacity-0 group-hover:opacity-100 p-0.5 text-cc-muted hover:text-cc-error transition-all cursor-pointer"
        title={hasError ? "Dismiss" : "Cancel creation"}
      >
        <svg viewBox="0 0 16 16" fill="none" className="w-3.5 h-3.5">
          <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
      </button>
    </div>
  );
}
