import { useFeedLoadTiming } from "../hooks/use-feed-load-timing.js";
import { useEffect, useLayoutEffect, useRef, useMemo, useState, useCallback, memo, type ReactNode } from "react";
import { useStore } from "../store.js";
import { EVENT_HEADER_RE, HERD_CHIP_BASE, HERD_CHIP_INTERACTIVE } from "../utils/herd-event-parser.js";
import { ToolBlock, getPreview, getToolIcon, getToolLabel, ToolIcon, formatDuration } from "./ToolBlock.js";
import { MarkdownContent } from "./MarkdownContent.js";
import { ElapsedTimer, FeedStatusPill } from "./MessageFeedStatus.js";
import { FeedFooter } from "./MessageFeedEntries.js";
import { TurnEntries } from "./MessageFeedTurns.js";
import { MessageTimeLabelContext, MessageTimeLabelStore } from "./message-time-labels.js";
import { useScrollActivity } from "./message-feed-scroll-activity.js";
import { MessageFeedTopControls } from "./MessageFeedTopControls.js";
import type { FeedViewportPosition } from "../utils/thread-viewport.js";
import {
  CodexTerminalInspector,
  LiveCodexTerminalStub,
  LiveDurationBadge,
  collectCodexTerminalEntries,
  collectLiveSubagentEntries,
  getCodexTerminalRevealAt,
  getLiveSubagentRevealAt,
  type CodexTerminalEntry,
  type LiveSubagentEntry,
} from "./MessageFeedLiveActivity.js";
import {
  DEFAULT_VISIBLE_SECTION_COUNT,
  FEED_SECTION_TURN_COUNT,
  findActiveTaskTurnIdForScroll,
  findSectionWindowStartIndexForTarget,
  type TurnOffsetIndex,
} from "./message-feed-sections.js";
import {
  EMPTY_MESSAGES,
  escapeSelectorValue,
  EMPTY_PENDING_CODEX_INPUTS,
  formatElapsed,
  buildMinuteBoundaryLabelMap,
  getApprovalBatchFeedBlockId,
  getFooterFeedBlockId,
  getMessageFeedBlockId,
  getSubagentFeedBlockId,
  getToolGroupFeedBlockId,
  getTurnFeedBlockId,
  appendTimedMessagesFromEntries,
  isTimedChatMessage,
  newestContentKey,
} from "./message-feed-utils.js";
import { isSubagentToolName } from "../types.js";
import { isAllThreadsKey, isMainThreadKey, normalizeThreadKey } from "../utils/thread-projection.js";
import { isQuestThreadKey } from "../../shared/thread-routing.js";
import { routeLeavesFeed } from "../utils/routing.js";
import { useMessageFeedPending } from "./use-message-feed-pending.js";
import type { SessionAttentionRecord } from "../types.js";
import { PawTrailAvatar, PawCounterContext, PawTrailProvider, HidePawContext } from "./PawTrail.js";
import { isTouchDevice } from "../utils/mobile.js";
import { sendToSession } from "../ws.js";
import { canAutoCollapseReadyThread, useCollapsePolicy } from "../hooks/use-collapse-policy.js";
import { useLatestTurnFinalFold } from "./turn-final-fold.js";
import { LEADER_MENU_ROWS, useTextSelection } from "../hooks/useTextSelection.js";
import { SelectionContextMenu } from "./SelectionContextMenu.js";
import { getHistoryWindowTurnCount } from "../../shared/history-window.js";
import { buildFeedWindowModel } from "../utils/feed-render-model.js";
import { useFeedMessageModel } from "../hooks/use-feed-message-model.js";
import { useMarkSharedResultsRead } from "../hooks/use-shared-result-read.js";
import { FeedNotificationProvider } from "./FeedNotificationContext.js";
import {
  hasMissingSelectedThreadWindowContext,
  shouldShowSelectedThreadWindowLoading,
} from "./message-feed-selected-window.js";
import { useSelectedThreadWindowRefresh } from "./message-feed-selected-thread-refresh.js";
import {
  getSavedViewportRestoreKey,
  useIdempotentState,
  useExactViewportRestore,
  useFeedPlace,
  useViewportBoundaryNavigation,
  useUserViewportNavigationIntent,
} from "./message-feed-viewport-state.js";
import { useMessageFeedSectionWindowLoaders } from "./message-feed-section-window-loaders.js";
import { useMessageFeedBoundedConversation, useMessageFeedFollowState } from "./message-feed-bounded-conversation.js";
import type { UserNavigationTarget } from "./message-feed-user-navigation.js";
import { useMessageFeedUserNavigationTargets, useUserMessageNavigation } from "./message-feed-user-navigation-hook.js";
import { findTurnShowingMessage, useJumpTargetLookup } from "./message-feed-scroll-target.js";
import { useThreadWindowRequester } from "./message-feed-thread-window-request.js";
import { useViewportAnchorWindowRequest } from "./message-feed-anchor-window-request.js";
import { flashMessageFeedTarget } from "./message-feed-target-highlight.js";
import {
  getInitialThreadWindowTarget,
  getRouteMessageTargetForThread,
  getSavedViewportTargetMessageId,
} from "./message-feed-route-target.js";
import { planMessageFeedJump, scrollMessageFeedTargetIntoView } from "./message-feed-target-scroll.js";
import { useMessageFeedManualScrollHandlers } from "./message-feed-manual-scroll.js";
import { useJumpTargetPin } from "./message-feed-jump-target-pin.js";
import { KeepReadingPlace } from "./message-feed-reading-place.js";
import { useOfferWayBack } from "./feed-way-back.js";
import * as viewportAnchor from "./message-feed-viewport-anchor.js";
import { markHistoryReceiveRenderCommitted } from "../utils/frontend-perf-recorder.js";
import {
  LatestContentPill,
  MessageFeedNavigationControls,
  SectionBoundaryControl,
} from "./MessageFeedNavigationControls.js";
import { resolveThreadResponses } from "./thread-response-presentation.js";
import { feedScrollStyle, useFeedPinnedTop } from "./feed-pinned-top.js";
import { MovedMessagesProvider } from "./MovedMessage.js";
import { TurnLinePlace } from "./TurnLine.js";
import { AnswerReferencesContext, useAllThreadsAnswerReferences } from "./answer-references.js";
import { MessageFeedCenteredState } from "./MessageFeedCenteredState.js";
import { useCodexSafeFeedModel } from "../hooks/use-codex-safe-feed-model.js";
import { useMessageFeedStatusContentBottomSync, useMessageFeedStatusLayout } from "./use-message-feed-status-layout.js";
import { MessageFeedDayPill } from "./MessageFeedDayPill.js";
import { ScreenPreview } from "./ScreenPreview.js";
import { autoSelectedSessionId } from "./WaitingWorkerPreview.js";
import { cancelLatestLanding, useLatestLandingAboveStatus } from "./message-feed-latest-landing.js";
import { MessageFeedEndSlack } from "./MessageFeedEndSlack.js";
import { useMessageFeedViewportPersistence } from "./use-message-feed-viewport-persistence.js";
import { noteViewportDeliberateActivity } from "../utils/viewport-handoff-client.js";
import { noteUiScroll } from "../utils/ui-log-sink.js";
import { isHeldForTyping } from "../utils/keep-typing-in-view.js";
import {
  isUserBoundaryEntry,
  type FeedEntry,
  type SubagentBatch,
  type SubagentGroup,
  type ToolMsgGroup,
  type Turn,
  type TurnStats,
} from "../hooks/use-feed-model.js";

export { ElapsedTimer };
export {
  buildFeedSections,
  findActiveTaskTurnIdForScroll,
  findSectionWindowStartIndexForTarget,
  findVisibleSectionEndIndex,
  findVisibleSectionStartIndex,
} from "./message-feed-sections.js";
const LIVE_ACTIVITY_RAIL_DWELL_MS = 5_000;
const EMPTY_ATTENTION_RECORDS: SessionAttentionRecord[] = [];
const SECTION_WINDOW_TRIGGER_PX = 96;
/** Sub-pixel slack for "at the real bottom"; the trailing spacer puts the physical bottom well below it. */
const FOLLOW_RESUME_TOLERANCE_PX = 2;

export function MessageFeed({
  sessionId,
  threadKey = "main",
  projectThreadRoutes = true,
  sectionTurnCount = FEED_SECTION_TURN_COUNT,
  latestIndicatorMode = "overlay",
  onLatestIndicatorVisibleChange,
  onJumpToLatestReady,
  onSelectThread,
  additionalAttentionRecords = EMPTY_ATTENTION_RECORDS,
  showCodexSubagentControl = true,
  markSharedResultsRead = false,
  unreadAboveIndicator,
  questChips,
}: {
  sessionId: string;
  threadKey?: string;
  projectThreadRoutes?: boolean;
  sectionTurnCount?: number;
  latestIndicatorMode?: "overlay" | "external";
  onLatestIndicatorVisibleChange?: (visible: boolean) => void;
  onJumpToLatestReady?: ((scrollToLatest: (() => void) | null) => void) | undefined;
  onSelectThread?: (threadKey: string) => void;
  additionalAttentionRecords?: ReadonlyArray<SessionAttentionRecord>;
  showCodexSubagentControl?: boolean;
  /** Mark other threads' Ready results read when this quest tab shows their message. */
  markSharedResultsRead?: boolean;
  /** Says how many unread messages wait above; it takes the day pill's place while shown. */
  unreadAboveIndicator?: ReactNode;
  /** A leader's quest thread: its quest's state as chips floating at the feed's top (`QuestThreadFeedChips`). */
  questChips?: ReactNode;
}) {
  const allMessages = useStore((s) => s.messages.get(sessionId) ?? EMPTY_MESSAGES);
  const historyLoading = useStore((s) => s.historyLoading.get(sessionId) ?? false);
  const normalizedThreadKey = useMemo(() => normalizeThreadKey(threadKey || "main"), [threadKey]);
  const isLeaderSession = useStore(
    (s) =>
      s.sessions?.get(sessionId)?.isOrchestrator === true ||
      s.sdkSessions?.some((sdk) => sdk.sessionId === sessionId && sdk.isOrchestrator === true) === true,
  );
  const threadResponseState = useStore((s) => s.threadWindowResponseStates?.get(sessionId)?.get(normalizedThreadKey));
  const herdingLeaderSessionId = useStore((s) => s.sdkSessions?.find((sdk) => sdk.sessionId === sessionId)?.herdedBy);
  const userNavigationSourceSessionId = herdingLeaderSessionId ?? sessionId;
  const selectedFeedWindowEnabled = isLeaderSession && !isAllThreadsKey(normalizedThreadKey);
  const collapseLeaderThreadActivity =
    isLeaderSession && !isMainThreadKey(normalizedThreadKey) && !isAllThreadsKey(normalizedThreadKey);
  const {
    secondary,
    feedKey,
    ownsLeaderPlace,
    viewportKey,
    feedEntry,
    readSaved: readSavedPosition,
  } = useFeedPlace(sessionId, threadKey, normalizedThreadKey, isLeaderSession);
  const {
    feedEndScrollSlack,
    feedEndSlackProps,
    reserveTargetScrollSpace,
    centeredFeedStatusClearancePx,
    floatingStatusHeight,
    floatingStatusBottomRoom,
    mobileNavBottomOffsetPx,
    setFloatingStatusHeight,
    setFloatingStatusRunwayHeight,
    handleThreadStatusLayoutContributionChange,
    visibleThreadStatuses,
    footerThreadStatuses,
    workerPreviewTarget,
    runningCouncils,
    threadStatusLayoutKey,
  } = useMessageFeedStatusLayout(sessionId, normalizedThreadKey);
  const screenWorker = workerPreviewTarget?.sessions.some((s) => s.status === "running")
    ? autoSelectedSessionId(workerPreviewTarget.sessions)
    : null;
  const savedScrollPos = readSavedPosition();
  const savedViewportRestoreKey = getSavedViewportRestoreKey(viewportKey, savedScrollPos);
  const selectedFeedWindow = useStore((s) => s.threadWindows?.get(sessionId)?.get(normalizedThreadKey) ?? null);
  const selectedFeedWindowMessages = useStore(
    (s) => s.threadWindowMessages?.get(sessionId)?.get(normalizedThreadKey) ?? EMPTY_MESSAGES,
  );
  const threadWindowRefreshRevision = useStore((s) => s.threadWindowRefreshRevisions?.get(sessionId) ?? 0);
  const selectedThreadWindowRevision = useStore(
    (s) => s.threadWindowAppliedRevisions?.get(sessionId)?.get(normalizedThreadKey) ?? 0,
  );
  const selectedThreadWindowNeedsRefresh =
    selectedFeedWindowEnabled &&
    selectedFeedWindow !== null &&
    selectedThreadWindowRevision < threadWindowRefreshRevision;
  // A jump names the feed it is for: the main feed, or one side pane. Route targets and turn jumps
  // are the main feed's.
  const jumpIsHere = useStore((s) => (s.scrollToMessageFeed?.get(sessionId) ?? null) === feedKey);
  const scrollToMessageId = useStore((s) => (jumpIsHere ? s.scrollToMessageId.get(sessionId) : undefined));
  const scrollLanding = useStore((s) => (jumpIsHere ? s.scrollToMessageLanding?.get(sessionId) : undefined));
  const scrollToTurnId = useStore((s) => (secondary ? undefined : s.scrollToTurnId.get(sessionId)));
  const pendingScrollToMessageId = useStore((s) =>
    secondary ? undefined : s.pendingScrollToMessageId?.get(sessionId),
  );
  const routeScrollToMessageId = secondary ? null : getRouteMessageTargetForThread(normalizedThreadKey);
  const savedViewportTargetMessageId = getSavedViewportTargetMessageId(savedScrollPos);
  const [messageTimeLabels] = useState(() => new MessageTimeLabelStore());
  const [pendingInitialThreadWindowKey, setPendingInitialThreadWindowKey] = useState<string | null>(null);
  const connectionStatus = useStore((s) => s.connectionStatus?.get(sessionId) ?? "disconnected");
  const feedMessageModel = useFeedMessageModel({
    leaderSessionId: sessionId,
    threadKey,
    projectThreadRoutes,
    allMessages,
    historyLoading,
    selectedFeedWindow,
    selectedFeedWindowEnabled,
    selectedFeedWindowMessages,
    threadResponseState,
    additionalAttentionRecords,
  });
  const { messages, visibleToolUseIds, hasFilteredNativeChildMessages, needsInputAnchorMessageIds } = feedMessageModel;
  // Attention rows are drawn from notifications, not the conversation: alone they would show a
  // question card without the messages around it, so they don't count as loaded conversation.
  const conversationMessageCount = feedMessageModel.visibleBaseMessages.length;
  useMarkSharedResultsRead(sessionId, threadKey, feedMessageModel, markSharedResultsRead);
  const { pendingUserUploads, pendingCodexInputs } = useMessageFeedPending(sessionId, normalizedThreadKey);
  const frozenCount = useStore((s) => s.messageFrozenCounts.get(sessionId) ?? 0);
  const frozenRevision = useStore((s) => s.messageFrozenRevisions.get(sessionId) ?? 0);
  const historyWindow = useStore((s) => s.historyWindows.get(sessionId) ?? null);
  const leaderProjection = useStore((s) => s.leaderProjections?.get(sessionId) ?? null);
  const starredMessages = useStore((s) => s.sessions.get(sessionId)?.starredMessages);
  const isCodexSession = useStore((s) => s.sessions.get(sessionId)?.backend_type === "codex");

  const toolProgress = useStore((s) => s.toolProgress.get(sessionId));
  const toolResults = useStore((s) => s.toolResults.get(sessionId));
  const toolStartTimestamps = useStore((s) => s.toolStartTimestamps.get(sessionId));
  const backgroundAgentNotifs = useStore((s) => s.backgroundAgentNotifs.get(sessionId));
  const currentSessionStatus = useStore((s) => s.sessionStatus.get(sessionId) ?? null);
  const activeTurnRoute = useStore((s) => s.activeTurnRoutes?.get(sessionId) ?? null);
  const shouldBottomAlignNextUserMessage = useStore((s) => s.bottomAlignNextUserMessage.has(sessionId));
  const pawCounter = useRef<import("./PawTrail.js").PawCounterState>({ next: 0, cache: new Map() });
  const containerRef = useRef<HTMLDivElement>(null);
  const textSelection = useTextSelection(containerRef, undefined, isLeaderSession ? LEADER_MENU_ROWS : undefined);
  const contentRootRef = useRef<HTMLDivElement>(null);
  const feedEndScrollSlackRef = useRef(feedEndScrollSlack);
  feedEndScrollSlackRef.current = feedEndScrollSlack;
  const bottomRoomRef = useRef(floatingStatusBottomRoom);
  bottomRoomRef.current = floatingStatusBottomRoom;
  // Reads only the ref, so callbacks may keep an earlier render's copy.
  const bottomAlignedTop = (container: HTMLElement, bottom: number) =>
    viewportAnchor.getBottomAlignedScrollTop(container, bottom, bottomRoomRef.current);
  const { autoFollowEnabledRef, followRevision, setAutoFollowEnabled } = useMessageFeedFollowState(
    savedScrollPos ? savedScrollPos.isAtBottom : true,
  );
  const isNearBottom = useRef(savedScrollPos ? savedScrollPos.isAtBottom : true);
  const lastScrollTopRef = useRef(savedScrollPos?.scrollTop ?? 0);
  const programmaticScrollTargetRef = useRef<number | null>(null);
  const bottomAlignMessageIdRef = useRef<string | null>(null);
  const autoFollowRafRef = useRef<number | null>(null);
  const didTrackContentRef = useRef(false);
  const lastSeenContentBottomRef = useRef<number | null>(null);
  const lastObservedContentBottomRef = useRef<number | null>(null);
  const suppressLatestPillOnRestoreRef = useRef(false);
  /** The newest message the last time the end of the feed counted as seen (`newestContentKey`). */
  const seenNewestContentRef = useRef<string | null>(null);
  const [showScrollButton, setShowScrollButton] = useIdempotentState(false);
  const [showLatestPill, setShowLatestPill] = useIdempotentState(false);
  const scrollActivity = useScrollActivity();
  const [sectionWindowStart, setSectionWindowStart] = useState<number | null>(null);
  const [pendingSectionLoadDirection, setPendingSectionLoadDirection] = useState<"older" | "newer" | null>(null);
  const [selectedCodexTerminalId, setSelectedCodexTerminalId] = useState<string | null>(null);
  const [dismissedSubagentChips, setDismissedSubagentChips] = useState<Map<string, string>>(new Map());
  const [liveActivityRailVersion, setLiveActivityRailVersion] = useState(0);
  const [navigatorStarredOnly, setNavigatorStarredOnly] = useState(false);
  // The scroll-settle timer must not outlive the feed: it would set state after unmount (and, in tests,
  // after jsdom teardown).
  const isTouch = useMemo(() => isTouchDevice(), []);
  const taskTurnOffsetsRef = useRef<TurnOffsetIndex[]>([]);
  const restoredViewportRef = useRef<{ key: string; container: HTMLDivElement | null } | null>(null);
  const restoredViewportScopeRef = useRef(`${sessionId}:${normalizedThreadKey}`);
  const overlayViewportRef = useRef<HTMLDivElement>(null);
  const lastViewportAnchorRef = useRef<{
    viewportKey: string;
    signature: string;
    wasAutoFollowing: boolean;
    anchor: viewportAnchor.FeedViewportAnchor | null;
  } | null>(null);
  const pendingSectionLoadKeyRef = useRef<string | null>(null);
  const notedDeliberateMessageTargetRef = useRef<string | null>(null);
  const readCurrentRestoreKey = useCallback(
    () => getSavedViewportRestoreKey(viewportKey, readSavedPosition()),
    [readSavedPosition, viewportKey],
  );
  const [exactRestoreRef, cancelExactRestore] = useExactViewportRestore(
    restoredViewportRef,
    containerRef,
    readCurrentRestoreKey,
  );
  const { pinJumpTarget, releaseJumpTarget, isJumpTargetHeld } = useJumpTargetPin({
    containerRef,
    contentRootRef,
    lastScrollTopRef,
    programmaticScrollTargetRef,
    reserveScrollSpace: reserveTargetScrollSpace,
    scopeKey: `${sessionId}:${normalizedThreadKey}`,
  });
  // Unfolding something in the feed grows it downwards from there, also at the bottom the feed follows.
  const holdPlaceOf = useCallback(
    (element: HTMLElement) => {
      const feed = containerRef.current;
      if (!feed) return;
      setAutoFollowEnabled(false);
      pinJumpTarget(element, element.getBoundingClientRect().top - feed.getBoundingClientRect().top);
    },
    [pinJumpTarget, setAutoFollowEnabled],
  );
  const latestLandingRef = useRef(false);
  const cancelRestoreAndJumpPin = useCallback(() => {
    cancelExactRestore();
    releaseJumpTarget();
    cancelLatestLanding(latestLandingRef);
  }, [cancelExactRestore, releaseJumpTarget]);
  const handleUserNavigationIntent = useUserViewportNavigationIntent(
    cancelRestoreAndJumpPin,
    sessionId,
    normalizedThreadKey,
    !secondary,
  );

  useLayoutEffect(() => {
    markHistoryReceiveRenderCommitted(sessionId);
  }, [allMessages, historyLoading, historyWindow, leaderProjection, selectedFeedWindow, sessionId]);

  useLayoutEffect(() => {
    const scope = `${sessionId}:${normalizedThreadKey}`;
    if (restoredViewportScopeRef.current === scope) return;
    restoredViewportScopeRef.current = scope;
    restoredViewportRef.current = null;
    lastViewportAnchorRef.current = null;
    jumpLookup.clear();
    viewportAnchorWindow.clear();
    exactRestoreRef.current = null;
  }, [normalizedThreadKey, sessionId]);

  const codexTerminalEntries = useMemo(
    () => (isCodexSession ? collectCodexTerminalEntries(messages, toolResults, toolProgress, toolStartTimestamps) : []),
    [isCodexSession, messages, toolProgress, toolResults, toolStartTimestamps],
  );
  const { turns } = useCodexSafeFeedModel({
    messages,
    // The canonical frozen count is indexed against the unfiltered store. Once
    // native-child rows are removed, that prefix no longer aligns with the
    // projected array and can split adjacent live root activity across cache
    // boundaries. Rebuild the bounded root projection instead.
    frozenCount: hasFilteredNativeChildMessages ? 0 : frozenCount,
    isCodexSession,
    leaderMode: collapseLeaderThreadActivity,
    // All Threads shows the history window, which clips a leading turn the same way.
    leadingTurnId: selectedFeedWindowEnabled
      ? selectedFeedWindow?.leading_turn_id
      : isLeaderSession
        ? historyWindow?.leading_turn_id
        : undefined,
    leaderSessionMode: isLeaderSession && isCodexSession,
    peerLeaderTurns: isLeaderSession,
    frozenRevision,
    sessionNotifications: feedMessageModel.displayNotifications,
    userBoundarySourceSessionId: herdingLeaderSessionId ?? null,
    perf: { sessionId, threadKey: normalizedThreadKey },
  });
  const userNavigationTargets = useMessageFeedUserNavigationTargets({
    allMessages,
    herdingLeaderSessionId,
    isLeaderSession,
    normalizedThreadKey,
    sessionId,
    starredMessages,
    threadWindowRefreshRevision,
    turns,
    userNavigationSourceSessionId,
  });
  const activeUserNavigationTargets = useMemo(
    () => (navigatorStarredOnly ? userNavigationTargets.filter((target) => target.starred) : userNavigationTargets),
    [navigatorStarredOnly, userNavigationTargets],
  );
  const activeLiveSubagentEntries = useMemo(
    () =>
      collectLiveSubagentEntries(
        turns,
        currentSessionStatus,
        toolResults,
        toolProgress,
        toolStartTimestamps,
        backgroundAgentNotifs,
      ),
    [backgroundAgentNotifs, currentSessionStatus, toolProgress, toolResults, toolStartTimestamps, turns],
  );
  const activeCodexTerminalEntries = useMemo(
    () => (currentSessionStatus === "running" ? codexTerminalEntries.filter((entry) => entry.result == null) : []),
    [codexTerminalEntries, currentSessionStatus],
  );
  const visibleLiveSubagentEntries = useMemo(() => {
    const now = Date.now();
    return activeLiveSubagentEntries.filter(
      (entry) =>
        getLiveSubagentRevealAt(entry, now) <= now &&
        dismissedSubagentChips.get(entry.taskToolUseId) !== entry.freshnessToken,
    );
  }, [activeLiveSubagentEntries, dismissedSubagentChips, liveActivityRailVersion]);
  const visibleCodexTerminalRailEntries = useMemo(() => {
    const now = Date.now();
    return activeCodexTerminalEntries.filter((entry) => getCodexTerminalRevealAt(entry, now) <= now);
  }, [activeCodexTerminalEntries, liveActivityRailVersion]);
  const activeCodexTerminalIds = useMemo(
    () => new Set(activeCodexTerminalEntries.map((entry) => entry.toolUseId)),
    [activeCodexTerminalEntries],
  );
  const selectedCodexTerminal = useMemo(
    () => codexTerminalEntries.find((entry) => entry.toolUseId === selectedCodexTerminalId) ?? null,
    [codexTerminalEntries, selectedCodexTerminalId],
  );
  const latestMessage = messages[messages.length - 1] ?? null;
  useEffect(() => {
    if (!selectedCodexTerminalId) return;
    if (codexTerminalEntries.some((entry) => entry.toolUseId === selectedCodexTerminalId)) return;
    setSelectedCodexTerminalId(null);
  }, [codexTerminalEntries, selectedCodexTerminalId]);

  useEffect(() => {
    if (activeCodexTerminalEntries.length === 0 && activeLiveSubagentEntries.length === 0) return;
    const now = Date.now();
    const pendingRevealTimes = [
      ...activeCodexTerminalEntries.map((entry) => getCodexTerminalRevealAt(entry, now)),
      ...activeLiveSubagentEntries.map((entry) => getLiveSubagentRevealAt(entry, now)),
    ].filter((revealAt) => revealAt > now);
    if (pendingRevealTimes.length === 0) return;
    const nextRevealAt = Math.min(...pendingRevealTimes);
    const timeout = setTimeout(() => {
      setLiveActivityRailVersion((version) => version + 1);
    }, nextRevealAt - now);
    return () => clearTimeout(timeout);
  }, [activeCodexTerminalEntries, activeLiveSubagentEntries]);

  const findVisibleTurnAnchor = useCallback(viewportAnchor.findVisibleTurnAnchorInContainer, []);
  const findVisibleFeedAnchor = useCallback(viewportAnchor.findVisibleFeedAnchorInContainer, []);

  // `reason` names the move in the UI log (`noteUiScroll`).
  const markProgrammaticScroll = useCallback((top: number, reason = "feed-scroll") => {
    programmaticScrollTargetRef.current = top;
    noteUiScroll(containerRef.current, reason);
  }, []);

  const setContainerScrollTop = useCallback(
    (top: number, reason: string) => {
      const container = containerRef.current;
      if (!container) return;
      markProgrammaticScroll(top, reason);
      container.scrollTop = top;
      lastScrollTopRef.current = top;
    },
    [markProgrammaticScroll],
  );

  const scrollContainerTo = useCallback(
    (top: number, behavior: ScrollBehavior, reason: string) => {
      const container = containerRef.current;
      if (!container) return;
      markProgrammaticScroll(top, reason);
      container.scrollTo({ top, behavior });
      if (behavior !== "smooth") {
        lastScrollTopRef.current = top;
      }
    },
    [markProgrammaticScroll],
  );

  const getFeedBlockBottom = useCallback(
    (container: HTMLDivElement, element: HTMLElement, scale?: number) =>
      viewportAnchor.getFeedElementScrollOffset(container, element, "bottom", scale),
    [],
  );

  const getRealContentBottom = useCallback(
    () =>
      viewportAnchor.getRealContentBottom(containerRef.current, contentRootRef.current, feedEndScrollSlackRef.current),
    [],
  );

  useMessageFeedViewportPersistence({
    autoFollowEnabledRef,
    containerRef,
    exactRestoreRef,
    findVisibleFeedAnchor,
    getRealContentBottom,
    isLeaderSession: ownsLeaderPlace,
    respondsToSessionSnapshots: !secondary,
    isNearBottom,
    lastSeenContentBottomRef,
    normalizedThreadKey,
    pendingScrollToMessageId,
    scrollToMessageId,
    sessionId,
    viewportKey,
  });

  const feedWindowModel = useMemo(
    () =>
      buildFeedWindowModel({
        turns,
        sectionTurnCount,
        sectionWindowStart,
        selectedFeedWindowEnabled,
        historyWindow,
        selectedFeedWindow,
        historyLoading,
        messageCount: conversationMessageCount,
      }),
    [
      conversationMessageCount,
      historyLoading,
      historyWindow,
      sectionTurnCount,
      sectionWindowStart,
      selectedFeedWindow,
      selectedFeedWindowEnabled,
      turns,
    ],
  );
  const {
    sections,
    activeHistoryWindow,
    activeThreadWindow,
    isWindowedFeed,
    totalSections,
    latestVisibleSectionStartIndex,
    visibleSectionStartIndex,
    visibleSections,
    visibleWindowSignature,
    visibleTurns,
    showConversationLoading,
    previousSectionStartIndex,
    nextSectionStartIndex,
    hasOlderSections,
    hasNewerSections,
  } = feedWindowModel;
  const threadResponsePresentation = resolveThreadResponses(
    visibleSections,
    threadResponseState,
    normalizedThreadKey,
    isLeaderSession,
    feedMessageModel.messagesAvailableForDerivation,
  );
  const allThreadsAnswers = useAllThreadsAnswerReferences(
    isLeaderSession && isAllThreadsKey(normalizedThreadKey),
    feedMessageModel.messagesAvailableForDerivation,
    activeHistoryWindow?.answered_messages,
  );
  const latestThreadResponseUpdatedAt = Math.max(
    0,
    ...(threadResponsePresentation?.currentResponses
      .filter((item) => item.response.coveredUserMessageIds.length > 0)
      .map((item) => item.response.updatedAt) ?? []),
  );
  const responseStateHasTrackedWork =
    threadResponseState != null &&
    (threadResponseState.pendingMessageCount > 0 || threadResponseState.currentAnswers.length > 0);
  const readyCollapseSettled = canAutoCollapseReadyThread({
    activeTurnThreadKey: activeTurnRoute?.threadKey,
    currentThreadKey: normalizedThreadKey,
    sessionStatus: currentSessionStatus,
  });
  const validatedReadyCollapse = readyCollapseSettled && threadResponsePresentation?.ready === true;
  // Main owns Ready collapse too; All Threads remains aggregate and leaderMode stays quest-only.
  const fallbackReadyCollapse =
    readyCollapseSettled && isLeaderSession && !isAllThreadsKey(normalizedThreadKey) && !responseStateHasTrackedWork;
  const isLoadingOlderSection = pendingSectionLoadDirection === "older";
  const isLoadingNewerSection = pendingSectionLoadDirection === "newer";
  const missingSelectedWindowHasContext = hasMissingSelectedThreadWindowContext({
    selectedFeedWindowEnabled,
    hasActiveThreadWindow: Boolean(activeThreadWindow),
    historyLoading,
    messageCount: allMessages.length,
    frozenCount,
    historyWindowTotalTurns: historyWindow?.total_turns ?? 0,
    leaderProjectionSourceHistoryLength: leaderProjection?.sourceHistoryLength ?? 0,
  });
  // All Threads mixes threads, and one thread's final message must not fold another's commentary.
  const finalFold = useLatestTurnFinalFold(
    isLeaderSession && !isAllThreadsKey(normalizedThreadKey) ? normalizedThreadKey : null,
    visibleTurns,
    threadResponsePresentation,
    needsInputAnchorMessageIds,
    visibleThreadStatuses,
  );
  const { turnStates, toggleTurn } = useCollapsePolicy({
    autoCollapseReadyAfter: validatedReadyCollapse ? latestThreadResponseUpdatedAt : null,
    autoCollapseReadyThreadKey: validatedReadyCollapse || fallbackReadyCollapse ? normalizedThreadKey : null,
    finalFold,
    sessionId,
    turns: visibleTurns,
  });
  const turnStatesRef = useRef(turnStates);
  turnStatesRef.current = turnStates;
  const collapseLayoutSignature = useMemo(
    () => turnStates.map((state) => `${state.overrideKey}:${state.isActivityExpanded ? "1" : "0"}`).join("|"),
    [turnStates],
  );
  const needsInputAnchorSignature = [...needsInputAnchorMessageIds].sort().join(",");
  const viewportLayoutSignature = `${visibleWindowSignature}::${collapseLayoutSignature}::${threadResponsePresentation?.layoutSignature ?? "no-responses"}::${needsInputAnchorSignature}`;

  const markSectionLoadPending = useCallback((direction: "older" | "newer", key: string) => {
    if (pendingSectionLoadKeyRef.current === key) return false;
    pendingSectionLoadKeyRef.current = key;
    setPendingSectionLoadDirection(direction);
    return true;
  }, []);

  const { requestHistoryWindow, noteWindowRequest } = useMessageFeedBoundedConversation({
    activeHistoryWindow,
    activeThreadWindow,
    connectionStatus,
    normalizedThreadKey,
    selectedFeedWindowEnabled,
    sessionId,
    autoFollowEnabledRef,
    followRevision,
    secondary,
  });

  const requestThreadWindow = useThreadWindowRequester({
    activeThreadWindow,
    normalizedThreadKey,
    sectionTurnCount,
    sessionId,
    secondary,
    onWindowRequest: noteWindowRequest,
    setPendingInitialThreadWindowKey,
  });
  const jumpLookup = useJumpTargetLookup({
    targetMessageId: scrollToMessageId,
    sessionId,
    threadKey: normalizedThreadKey,
    secondary,
    threadWindowed: selectedFeedWindowEnabled,
    threadWindow: activeThreadWindow,
    historyWindow: activeHistoryWindow,
    historyLoading,
    leavesFeed: !secondary && routeLeavesFeed(sessionId, normalizedThreadKey),
    targetLoaded: !!scrollToMessageId && !!findTurnShowingMessage(turns, scrollToMessageId),
    connected: connectionStatus === "connected",
    sectionTurnCount,
    requestThreadWindow,
    requestHistoryWindow,
  });

  useSelectedThreadWindowRefresh({
    activeThreadWindow,
    connectionStatus,
    normalizedThreadKey,
    requestThreadWindow,
    selectedFeedWindowEnabled,
    selectedThreadWindowNeedsRefresh,
    threadWindowRefreshRevision,
    sessionId,
    targetMessageId: getInitialThreadWindowTarget(
      scrollToMessageId,
      pendingScrollToMessageId,
      routeScrollToMessageId,
      savedViewportTargetMessageId,
    ),
  });

  useEffect(() => {
    if (selectedFeedWindowEnabled && !activeThreadWindow) return;
    setPendingInitialThreadWindowKey((current) => (current === normalizedThreadKey ? null : current));
  }, [activeThreadWindow, normalizedThreadKey, selectedFeedWindowEnabled]);

  useEffect(() => {
    pendingSectionLoadKeyRef.current = null;
    setPendingSectionLoadDirection(null);
  }, [activeHistoryWindow, activeThreadWindow, sectionWindowStart]);
  useEffect(() => {
    if (isWindowedFeed) {
      setSectionWindowStart(null);
      return;
    }
    setSectionWindowStart((current) => {
      if (current == null) return null;
      if (sections.length === 0) return null;
      const normalizedCurrent = Math.min(current, sections.length - 1);
      const next = findSectionWindowStartIndexForTarget(sections, normalizedCurrent, DEFAULT_VISIBLE_SECTION_COUNT);
      return next === latestVisibleSectionStartIndex ? null : next;
    });
  }, [isWindowedFeed, latestVisibleSectionStartIndex, sections]);

  const getSectionWindowStartForTurnId = useCallback(
    (turnId: string): number | null => {
      const targetSectionIndex = sections.findIndex((section) => section.turns.some((turn) => turn.id === turnId));
      if (targetSectionIndex < 0) return null;
      const nextStartIndex = findSectionWindowStartIndexForTarget(
        sections,
        targetSectionIndex,
        DEFAULT_VISIBLE_SECTION_COUNT,
      );
      return nextStartIndex === latestVisibleSectionStartIndex ? null : nextStartIndex;
    },
    [latestVisibleSectionStartIndex, sections],
  );

  const restoreSavedScrollPosition = useCallback(
    (pos: FeedViewportPosition) => {
      const el = containerRef.current;
      if (!el) return false;
      const nextTop =
        el.scrollHeight === pos.scrollHeight
          ? pos.scrollTop
          : pos.scrollHeight > 0
            ? pos.scrollTop * (el.scrollHeight / pos.scrollHeight)
            : null;
      if (nextTop == null || !Number.isFinite(nextTop)) return false;
      markProgrammaticScroll(nextTop, "restore-saved-position");
      el.scrollTop = nextTop;
      lastScrollTopRef.current = el.scrollTop;
      return true;
    },
    [markProgrammaticScroll],
  );

  const restoreFeedAnchor = useCallback(
    (anchor: viewportAnchor.FeedViewportAnchor, reason = "restore-saved-position") => {
      const container = containerRef.current;
      if (!container) return false;

      const restoreSelector = (selector: string) => {
        const target = container.querySelector<HTMLElement>(selector);
        if (!target) return false;
        const containerRect = container.getBoundingClientRect();
        const targetRect = target.getBoundingClientRect();
        const scale = viewportAnchor.getFeedViewportScale(container, containerRect);
        const nextTop = container.scrollTop + (targetRect.top - containerRect.top - anchor.offsetTop) / scale;
        markProgrammaticScroll(nextTop, reason);
        container.scrollTop = nextTop;
        lastScrollTopRef.current = container.scrollTop;
        return true;
      };

      if (anchor.messageId && restoreSelector(`[data-message-id="${escapeSelectorValue(anchor.messageId)}"]`)) {
        return true;
      }

      if (anchor.turnId && restoreSelector(`[data-turn-id="${escapeSelectorValue(anchor.turnId)}"]`)) {
        return true;
      }

      return false;
    },
    [markProgrammaticScroll],
  );

  const restoreSavedViewportAnchor = useCallback(
    (pos: FeedViewportPosition) => {
      // A message's host turn may start much earlier. Only turn-only saved
      // positions may restore by turn; missing messages need their own lookup.
      return restoreFeedAnchor({
        messageId: pos.anchorMessageId ?? null,
        turnId: pos.anchorMessageId ? null : (pos.anchorTurnId ?? null),
        offsetTop: pos.anchorOffsetTop ?? 0,
      });
    },
    [restoreFeedAnchor],
  );

  const restoreTurnAnchor = useCallback(
    (turnId: string, offsetTop = 0) => restoreFeedAnchor({ messageId: null, turnId, offsetTop }),
    [restoreFeedAnchor],
  );

  const snapshotViewportAnchor = useCallback(
    (container: HTMLDivElement) => {
      lastViewportAnchorRef.current = {
        viewportKey,
        signature: viewportLayoutSignature,
        wasAutoFollowing: autoFollowEnabledRef.current,
        anchor: findVisibleFeedAnchor(container),
      };
    },
    [findVisibleFeedAnchor, viewportKey, viewportLayoutSignature],
  );

  const moveSectionWindow = useCallback(
    (nextStartIndex: number | null) => {
      const el = containerRef.current;
      const anchor = el ? findVisibleTurnAnchor(el) : null;
      setSectionWindowStart(nextStartIndex);
      requestAnimationFrame(() => {
        if (anchor?.turnId) {
          restoreTurnAnchor(anchor.turnId, anchor.offsetTop ?? 0);
        }
      });
    },
    [findVisibleTurnAnchor, restoreTurnAnchor],
  );

  const ensureSectionForTurnVisible = useCallback(
    (turnId: string): boolean => {
      const nextStartIndex = getSectionWindowStartForTurnId(turnId);
      if (nextStartIndex === sectionWindowStart) return false;
      if (nextStartIndex == null && visibleSectionStartIndex === latestVisibleSectionStartIndex) return false;
      moveSectionWindow(nextStartIndex);
      return true;
    },
    [
      getSectionWindowStartForTurnId,
      moveSectionWindow,
      sectionWindowStart,
      latestVisibleSectionStartIndex,
      visibleSectionStartIndex,
    ],
  );

  const scrollToFeedBlock = useCallback(
    (blockId: string, turnId: string) => {
      handleUserNavigationIntent();
      const sectionChanged = ensureSectionForTurnVisible(turnId);
      const scheduleScroll = () => {
        requestAnimationFrame(() => {
          const contentRoot = contentRootRef.current;
          const target = contentRoot?.querySelector<HTMLElement>(
            `[data-feed-block-id="${escapeSelectorValue(blockId)}"]`,
          );
          if (target) {
            noteUiScroll(containerRef.current, "jump-to-block");
            target.scrollIntoView({ behavior: "smooth", block: "start" });
            flashMessageFeedTarget(target);
          }
        });
      };
      if (sectionChanged) {
        requestAnimationFrame(scheduleScroll);
        return;
      }
      scheduleScroll();
    },
    [ensureSectionForTurnVisible, handleUserNavigationIntent],
  );

  const viewportAnchorWindow = useViewportAnchorWindowRequest({
    normalizedThreadKey,
    selectedFeedWindowEnabled,
    activeThreadWindow,
    activeHistoryWindow,
    sectionTurnCount,
    requestThreadWindow,
    requestHistoryWindow,
  });

  const { handleLoadNewerSection, handleLoadOlderSection, explicitSectionLoad } = useMessageFeedSectionWindowLoaders({
    activeThreadWindow,
    activeHistoryWindow,
    setAutoFollowEnabled,
    latestVisibleSectionStartIndex,
    markPending: markSectionLoadPending,
    moveSectionWindow,
    nextSectionStartIndex,
    normalizedThreadKey,
    pendingRequestKeyRef: pendingSectionLoadKeyRef,
    previousSectionStartIndex,
    requestHistoryWindow,
    requestThreadWindow,
    setShowScrollButton,
    onUserNavigationIntent: handleUserNavigationIntent,
  });

  const triggerSectionLoadNearBoundary = useCallback(
    (direction: "older" | "newer") => {
      // The full window around a jump's target is already on its way.
      if (pendingSectionLoadKeyRef.current || activeThreadWindow?.partial) return;
      if (direction === "older") {
        if (!hasOlderSections) return;
        handleLoadOlderSection();
        return;
      }
      if (!hasNewerSections) return;
      handleLoadNewerSection();
    },
    [activeThreadWindow?.partial, handleLoadNewerSection, handleLoadOlderSection, hasNewerSections, hasOlderSections],
  );

  /** Asks the server for the newest window when this one has newer sections; true when it did. */
  const requestLatestWindow = useCallback(() => {
    if (!hasNewerSections) return false;
    if (activeThreadWindow) {
      requestThreadWindow(-1);
      return true;
    }
    if (!activeHistoryWindow) return false;
    const { turn_count, section_turn_count, visible_section_count } = activeHistoryWindow;
    const turnCount = turn_count || getHistoryWindowTurnCount(visible_section_count, section_turn_count);
    requestHistoryWindow(-1, turnCount, section_turn_count, visible_section_count);
    return true;
  }, [activeHistoryWindow, activeThreadWindow, hasNewerSections, requestHistoryWindow, requestThreadWindow]);

  const scrollToBottom = useCallback(
    (behavior: ScrollBehavior = "smooth") => {
      setAutoFollowEnabled(true);
      isNearBottom.current = true;
      // Window replacement must follow this destination, not the previous reading anchor.
      if (containerRef.current) snapshotViewportAnchor(containerRef.current);
      if (requestLatestWindow()) return;
      const performScroll = () => {
        const container = containerRef.current;
        if (!container) return;
        const realContentBottom = getRealContentBottom() ?? container.scrollHeight;
        scrollContainerTo(bottomAlignedTop(container, realContentBottom), behavior, "scroll-to-bottom");
        isNearBottom.current = true;
        lastSeenContentBottomRef.current = realContentBottom;
        lastObservedContentBottomRef.current = lastSeenContentBottomRef.current;
        setShowScrollButton(false);
        setShowLatestPill(false);
      };
      if (sectionWindowStart == null || totalSections <= DEFAULT_VISIBLE_SECTION_COUNT) {
        performScroll();
        return;
      }
      setSectionWindowStart(null);
      requestAnimationFrame(performScroll);
    },
    [
      getRealContentBottom,
      requestLatestWindow,
      scrollContainerTo,
      snapshotViewportAnchor,
      setAutoFollowEnabled,
      sectionWindowStart,
      totalSections,
    ],
  );

  useOfferWayBack({
    sessionId,
    threadKey: normalizedThreadKey,
    containerRef,
    followingRef: autoFollowEnabledRef,
    onUserNavigationIntent: handleUserNavigationIntent,
    scrollToLatest: () => scrollToBottom("auto"),
  });

  const [handleScrollToBottomClick, handleScrollToTopClick] = useViewportBoundaryNavigation({
    cancelPendingRestore: handleUserNavigationIntent,
    containerRef,
    scrollToBottom,
  });

  const {
    handleScrollToPreviousUserMessageClick,
    handleScrollToNextUserMessageClick,
    handleSelectUserNavigationTarget,
  } = useUserMessageNavigation({
    containerRef,
    contentRootRef,
    userNavigationTargets: activeUserNavigationTargets,
    activeHistoryWindow,
    activeThreadWindow,
    normalizedThreadKey,
    visibleWindowSignature,
    setAutoFollowEnabled,
    markSectionLoadPending,
    requestThreadWindow,
    requestHistoryWindow,
    ensureSectionForTurnVisible,
    scrollToFeedBlock,
    scrollToBottom,
    onUserNavigationIntent: handleUserNavigationIntent,
  });

  const navFabButtonClassName = isTouch
    ? "h-10 w-10 rounded-full bg-cc-card border border-cc-border shadow-lg flex items-center justify-center text-cc-muted hover:text-cc-fg hover:bg-cc-hover transition-all cursor-pointer"
    : "h-8 w-8 rounded-full bg-cc-card border border-cc-border shadow-lg flex items-center justify-center text-cc-muted hover:text-cc-fg hover:bg-cc-hover transition-all cursor-pointer";
  const navFabStackClassName = isTouch ? "gap-2" : "gap-4";
  const resetVisibleSectionsToLatest = useCallback(
    (behavior: ScrollBehavior = "auto") => {
      if (hasNewerSections && (activeThreadWindow || activeHistoryWindow)) {
        setAutoFollowEnabled(true);
        requestLatestWindow();
        return;
      }
      if (sectionWindowStart == null || totalSections <= DEFAULT_VISIBLE_SECTION_COUNT) return;
      setAutoFollowEnabled(true);
      setSectionWindowStart(null);
      requestAnimationFrame(() => {
        const container = containerRef.current;
        if (!container) return;
        const realContentBottom = getRealContentBottom() ?? container.scrollHeight;
        scrollContainerTo(bottomAlignedTop(container, realContentBottom), behavior, "show-latest");
      });
    },
    [
      activeThreadWindow,
      getRealContentBottom,
      hasNewerSections,
      activeHistoryWindow,
      requestLatestWindow,
      scrollContainerTo,
      setAutoFollowEnabled,
      sectionWindowStart,
      totalSections,
    ],
  );

  const newestContentRef = useRef("");
  newestContentRef.current = newestContentKey(messages);
  const markContentSeen = useCallback((realContentBottom: number | null) => {
    lastSeenContentBottomRef.current = realContentBottom;
    seenNewestContentRef.current = newestContentRef.current;
  }, []);
  const flushAutoFollow = useCallback(() => {
    const container = containerRef.current;
    if (!container) return;
    if (!autoFollowEnabledRef.current || isHeldForTyping(container)) return;

    if (sectionWindowStart != null && totalSections > DEFAULT_VISIBLE_SECTION_COUNT) {
      setSectionWindowStart(null);
      requestAnimationFrame(() => {
        if (autoFollowEnabledRef.current) {
          if (autoFollowRafRef.current != null) return;
          autoFollowRafRef.current = requestAnimationFrame(() => {
            autoFollowRafRef.current = null;
            flushAutoFollow();
          });
        }
      });
      return;
    }

    // A following reader stays at the content's end, whichever block changed. Scroll anchoring is
    // off while following, so content that renders late above the view (a report or quest card
    // filling in, an earlier turn folding) would otherwise push the newest messages out of view.
    const realContentBottom = getRealContentBottom() ?? container.scrollHeight;
    const bottomAlignMessageId = bottomAlignMessageIdRef.current;
    const bottomAlignTarget = bottomAlignMessageId
      ? contentRootRef.current?.querySelector<HTMLElement>(
          `[data-message-id="${escapeSelectorValue(bottomAlignMessageId)}"]`,
        )
      : null;
    const targetBottom = bottomAlignTarget ? getFeedBlockBottom(container, bottomAlignTarget) : realContentBottom;

    const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
    const targetTop = bottomAlignedTop(container, targetBottom);
    const currentTop = Math.max(0, Math.min(maxScrollTop, container.scrollTop));
    const nextTargetTop = Math.max(currentTop, targetTop);
    if (Math.abs(container.scrollTop - nextTargetTop) > 1) {
      setContainerScrollTop(nextTargetTop, "follow-latest");
    }
    isNearBottom.current = realContentBottom - nextTargetTop - container.clientHeight < 120;
    markContentSeen(realContentBottom);
    lastObservedContentBottomRef.current = lastSeenContentBottomRef.current;
    setShowScrollButton(false);
    setShowLatestPill(false);
    if (bottomAlignMessageId) {
      bottomAlignMessageIdRef.current = null;
    }
  }, [
    getFeedBlockBottom,
    getRealContentBottom,
    markContentSeen,
    sectionWindowStart,
    setContainerScrollTop,
    totalSections,
  ]);

  const scheduleAutoFollowFlush = useCallback(() => {
    if (autoFollowRafRef.current != null) return;
    autoFollowRafRef.current = requestAnimationFrame(() => {
      autoFollowRafRef.current = null;
      flushAutoFollow();
    });
  }, [flushAutoFollow]);

  const updateLatestPillForContentBottom = useCallback(
    (realContentBottom: number | null) => {
      if (!didTrackContentRef.current) {
        didTrackContentRef.current = true;
        markContentSeen(realContentBottom);
        setShowLatestPill(false);
        return;
      }
      if (autoFollowEnabledRef.current) {
        markContentSeen(realContentBottom);
        setShowLatestPill(false);
        return;
      }
      if (hasNewerSections) {
        setShowLatestPill(true);
        return;
      }
      if (suppressLatestPillOnRestoreRef.current) {
        suppressLatestPillOnRestoreRef.current = false;
        markContentSeen(realContentBottom);
        lastObservedContentBottomRef.current = realContentBottom;
        setShowLatestPill(false);
        return;
      }
      if (realContentBottom == null) {
        setShowLatestPill(false);
        return;
      }
      const container = containerRef.current;
      const hasContentBelowViewport = container
        ? realContentBottom > container.scrollTop + container.clientHeight + 8
        : false;
      if (!hasContentBelowViewport) {
        markContentSeen(realContentBottom);
        setShowLatestPill(false);
        return;
      }
      const baseline = lastSeenContentBottomRef.current;
      if (baseline == null) {
        markContentSeen(realContentBottom);
        setShowLatestPill(false);
        return;
      }
      if (newestContentRef.current === seenNewestContentRef.current) {
        // Messages already there grew: a report or an image above finished loading, or something unfolded.
        markContentSeen(realContentBottom);
        setShowLatestPill(false);
        return;
      }
      setShowLatestPill(realContentBottom > baseline + 8);
    },
    [hasNewerSections, markContentSeen],
  );
  useMessageFeedStatusContentBottomSync(
    threadStatusLayoutKey,
    getRealContentBottom,
    lastObservedContentBottomRef,
    lastSeenContentBottomRef,
    setShowLatestPill,
  );

  function handleScroll() {
    const el = containerRef.current;
    if (!el) return;
    const currentScrollTop = el.scrollTop;
    const realContentBottom = getRealContentBottom() ?? el.scrollHeight;
    const distanceFromBottom = realContentBottom - currentScrollTop - el.clientHeight;
    const nearBottom = distanceFromBottom < 120;
    const nearOlderBoundary = currentScrollTop <= SECTION_WINDOW_TRIGGER_PX;
    const nearNewerBoundary = distanceFromBottom <= SECTION_WINDOW_TRIGGER_PX;
    // The browser clamps a scroll past either end of the content: the position it lands on is still Takode's.
    const programmaticTop =
      programmaticScrollTargetRef.current == null
        ? null
        : Math.max(0, Math.min(programmaticScrollTargetRef.current, el.scrollHeight - el.clientHeight));
    const isProgrammaticScroll = programmaticTop != null && Math.abs(currentScrollTop - programmaticTop) <= 2;
    // A correction owns only the next scroll event, not a later return to the same coordinate.
    programmaticScrollTargetRef.current = null;
    const scrollingUp = currentScrollTop < lastScrollTopRef.current - 4;
    const scrollingDown = currentScrollTop > lastScrollTopRef.current + 4;
    if (!isProgrammaticScroll) {
      if (scrollingUp || scrollingDown) handleKeyboardScroll();
      // Only reaching the real bottom resumes following. A position just above it is still
      // reading: slow scrolls arrive in steps too small to count as scrolling up, and the
      // per-second updates of a waiting worker's preview would otherwise pull the view down.
      // An upward step still at the real bottom (the browser's own when content shrinks) keeps it on.
      const atRealBottom = distanceFromBottom <= FOLLOW_RESUME_TOLERANCE_PX && !hasNewerSections;
      // A held jump target is a reading place: the reader lets go of it before moving, so this move is
      // the browser's (scroll anchoring for content rendering above, a clamp), not a return to the bottom.
      // So is one held at the field being typed in above the keyboard.
      if (!isJumpTargetHeld() && !isHeldForTyping(el))
        setAutoFollowEnabled(atRealBottom && (!scrollingUp || autoFollowEnabledRef.current));
    }
    isNearBottom.current = nearBottom;
    if (autoFollowEnabledRef.current && nearBottom && !hasNewerSections) {
      markContentSeen(realContentBottom);
      lastObservedContentBottomRef.current = lastSeenContentBottomRef.current;
      setShowLatestPill(false);
      resetVisibleSectionsToLatest("auto");
    } else if (!isProgrammaticScroll && scrollingUp && nearOlderBoundary) {
      triggerSectionLoadNearBoundary("older");
    } else if (!isProgrammaticScroll && scrollingDown && nearNewerBoundary) {
      triggerSectionLoadNearBoundary("newer");
    }
    const shouldShow = !nearBottom || !autoFollowEnabledRef.current;
    setShowScrollButton((prev) => (prev === shouldShow ? prev : shouldShow));
    // The jump buttons that show while scrolling would cover an answer's microphone and Reply.
    if (isHeldForTyping(el)) scrollActivity.markIdle();
    else scrollActivity.markScrolling();
    lastScrollTopRef.current = currentScrollTop;
    snapshotViewportAnchor(el);
  }

  const { handleKeyboardScroll, handlePointerDown, handleTouchMove, handleWheel } = useMessageFeedManualScrollHandlers({
    boundaryTriggerPx: SECTION_WINDOW_TRIGGER_PX,
    containerRef,
    getRealContentBottom,
    onUserNavigationIntent: handleUserNavigationIntent,
    triggerSectionLoadNearBoundary,
  });

  const markLatestContentSeen = useCallback(() => {
    lastSeenContentBottomRef.current = getRealContentBottom();
    suppressLatestPillOnRestoreRef.current = true;
  }, [getRealContentBottom]);
  const requestLatestLanding = useLatestLandingAboveStatus({
    landingRef: latestLandingRef,
    containerRef,
    contentReady:
      messages.length > 0 && !hasNewerSections && (selectedFeedWindowEnabled ? !!activeThreadWindow : !historyLoading),
    layoutKey: `${viewportLayoutSignature}:${threadStatusLayoutKey}`,
    getRealContentBottom,
    setScrollTop: setContainerScrollTop,
    setAutoFollowEnabled,
    isNearBottomRef: isNearBottom,
    setShowScrollButton,
    onLanded: markLatestContentSeen,
    pin: pinJumpTarget,
  });

  useLayoutEffect(() => {
    if (showConversationLoading) return;
    const pos = readSavedPosition();
    const restoreKey = getSavedViewportRestoreKey(viewportKey, pos);
    const restoredViewport = restoredViewportRef.current;
    const container = containerRef.current;
    if (restoredViewport?.key === restoreKey && restoredViewport.container === container) return;
    if (scrollToMessageId || pendingScrollToMessageId || routeScrollToMessageId || scrollToTurnId) {
      cancelExactRestore();
      restoredViewportRef.current = { key: restoreKey, container };
      return;
    }
    if (
      messages.length === 0 &&
      !activeThreadWindow &&
      !activeHistoryWindow &&
      (pos?.anchorMessageId || pos?.anchorTurnId)
    )
      return;
    const desiredSectionWindowStart =
      !isWindowedFeed && pos?.anchorTurnId ? getSectionWindowStartForTurnId(pos.anchorTurnId) : null;
    if (!isWindowedFeed && desiredSectionWindowStart !== sectionWindowStart) {
      setSectionWindowStart(desiredSectionWindowStart);
      return;
    }
    if (pos && !pos.isAtBottom && (pos.anchorMessageId || pos.anchorTurnId)) {
      if (selectedFeedWindowEnabled && !activeThreadWindow) return;
      if (!selectedFeedWindowEnabled && !activeHistoryWindow && historyLoading) return;
      const pendingExactRestore = { restoreKey, position: pos };
      exactRestoreRef.current = pendingExactRestore;
      lastViewportAnchorRef.current = null;
      if (restoreSavedViewportAnchor(pos)) {
        viewportAnchorWindow.clear();
        setAutoFollowEnabled(false);
        isNearBottom.current = false;
        setShowScrollButton(true);
        viewportAnchor.schedulePostLayoutViewportAnchorRestore({
          container: containerRef,
          position: pos,
          restore: restoreSavedViewportAnchor,
          isActive: () => exactRestoreRef.current === pendingExactRestore,
          onSettled: () => {
            if (exactRestoreRef.current === pendingExactRestore) exactRestoreRef.current = null;
          },
        });
      } else if (viewportAnchorWindow.request(pos, restoreKey)) {
        return;
      } else {
        exactRestoreRef.current = null;
        scrollToBottom("auto");
      }
    } else if (pos && !pos.isAtBottom) {
      // Coordinates alone do not identify a reading position in a bounded
      // window: an equally tall replacement can contain entirely different rows.
      if (!isWindowedFeed && restoreSavedScrollPosition(pos)) {
        setAutoFollowEnabled(false);
        isNearBottom.current = false;
        setShowScrollButton(true);
      } else {
        scrollToBottom("auto");
      }
    } else {
      scrollToBottom("auto");
      // Opening at the latest (an older place, or one never shown) lands above any worker activity.
      if (!pos) requestLatestLanding();
    }
    restoredViewportRef.current = { key: restoreKey, container: containerRef.current };
  }, [
    activeHistoryWindow,
    activeThreadWindow,
    cancelExactRestore,
    feedEntry,
    getSectionWindowStartForTurnId,
    hasNewerSections,
    historyLoading,
    isLeaderSession,
    isWindowedFeed,
    messages.length,
    normalizedThreadKey,
    pendingScrollToMessageId,
    routeScrollToMessageId,
    scrollToMessageId,
    scrollToTurnId,
    restoreSavedScrollPosition,
    restoreSavedViewportAnchor,
    requestLatestLanding,
    viewportAnchorWindow,
    savedViewportRestoreKey,
    scrollToBottom,
    sectionWindowStart,
    selectedFeedWindowEnabled,
    selectedThreadWindowRevision,
    sessionId,
    setAutoFollowEnabled,
    showConversationLoading,
    viewportKey,
  ]);

  useEffect(() => {
    if (showConversationLoading) return;
    didTrackContentRef.current = savedScrollPos?.lastSeenContentBottom != null;
    lastSeenContentBottomRef.current = savedScrollPos?.lastSeenContentBottom ?? null;
    lastObservedContentBottomRef.current = savedScrollPos?.lastSeenContentBottom ?? null;
    suppressLatestPillOnRestoreRef.current = savedScrollPos?.lastSeenContentBottom != null;
    setShowLatestPill(false);
  }, [savedScrollPos?.lastSeenContentBottom, sessionId, showConversationLoading, viewportKey]);

  useEffect(() => {
    if (showConversationLoading) return;
    updateLatestPillForContentBottom(getRealContentBottom());
  }, [getRealContentBottom, messages.length, showConversationLoading, toolProgress, updateLatestPillForContentBottom]);

  useEffect(() => {
    onLatestIndicatorVisibleChange?.(showLatestPill);
  }, [onLatestIndicatorVisibleChange, showLatestPill]);

  useEffect(() => {
    onJumpToLatestReady?.(handleScrollToBottomClick);
    return () => onJumpToLatestReady?.(null);
  }, [onJumpToLatestReady, handleScrollToBottomClick]);

  useLayoutEffect(() => {
    if (!shouldBottomAlignNextUserMessage) return;
    // A send while reading older content (often a comment on it) leaves the reader there.
    if (!autoFollowEnabledRef.current) {
      useStore.getState().clearBottomAlignOnNextUserMessage(sessionId);
      return;
    }
    if (!latestMessage || latestMessage.role !== "user") return;

    const alignLatestUserMessage = () => {
      const container = containerRef.current;
      if (!container) return;
      const target = container.querySelector<HTMLElement>(
        `[data-message-id="${escapeSelectorValue(latestMessage.id)}"]`,
      );
      if (!target) return;
      const messageBottom = getFeedBlockBottom(container, target);
      const targetTop = bottomAlignedTop(container, messageBottom);
      setAutoFollowEnabled(true);
      isNearBottom.current = true;
      setContainerScrollTop(targetTop, "align-sent-message");
      // A local Send replaces the older-reading intent before continuity runs.
      snapshotViewportAnchor(container);
      lastSeenContentBottomRef.current = getRealContentBottom();
      lastObservedContentBottomRef.current = lastSeenContentBottomRef.current;
      setShowScrollButton(false);
      setShowLatestPill(false);
      bottomAlignMessageIdRef.current = latestMessage.id;
      useStore.getState().clearBottomAlignOnNextUserMessage(sessionId);
    };

    if (sectionWindowStart != null && totalSections > DEFAULT_VISIBLE_SECTION_COUNT) {
      setSectionWindowStart(null);
      requestAnimationFrame(alignLatestUserMessage);
      return;
    }
    alignLatestUserMessage();
  }, [
    autoFollowEnabledRef,
    getFeedBlockBottom,
    getRealContentBottom,
    latestMessage,
    sectionWindowStart,
    sessionId,
    setContainerScrollTop,
    setAutoFollowEnabled,
    shouldBottomAlignNextUserMessage,
    snapshotViewportAnchor,
    totalSections,
  ]);

  useEffect(() => {
    if (showConversationLoading) return;
    if (!toolProgress || toolProgress.size === 0) return;
    scheduleAutoFollowFlush();
  }, [scheduleAutoFollowFlush, showConversationLoading, toolProgress]);

  useEffect(() => {
    if (showConversationLoading) return;
    const container = containerRef.current;
    const contentRoot = contentRootRef.current;
    if (!container || !contentRoot) return;

    lastObservedContentBottomRef.current = getRealContentBottom();

    const mutationObserver =
      typeof MutationObserver === "undefined" ? null : new MutationObserver(() => scheduleAutoFollowFlush());

    mutationObserver?.observe(contentRoot, {
      childList: true,
      subtree: true,
      characterData: true,
    });

    const resizeObserver =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => {
            const realContentBottom = getRealContentBottom();
            if (realContentBottom == null || realContentBottom === lastObservedContentBottomRef.current) return;
            lastObservedContentBottomRef.current = realContentBottom;
            if (!autoFollowEnabledRef.current) {
              updateLatestPillForContentBottom(realContentBottom);
            }
            scheduleAutoFollowFlush();
          });

    resizeObserver?.observe(contentRoot);

    return () => {
      mutationObserver?.disconnect();
      resizeObserver?.disconnect();
      if (autoFollowRafRef.current != null) {
        cancelAnimationFrame(autoFollowRafRef.current);
        autoFollowRafRef.current = null;
      }
    };
  }, [getRealContentBottom, scheduleAutoFollowFlush, showConversationLoading, updateLatestPillForContentBottom]);

  // The floating status's room can appear or grow after the feed reached its bottom (its first activity).
  const followedBottomRoomRef = useRef(floatingStatusBottomRoom);
  useEffect(() => {
    if (followedBottomRoomRef.current === floatingStatusBottomRoom) return;
    followedBottomRoomRef.current = floatingStatusBottomRoom;
    if (!showConversationLoading && autoFollowEnabledRef.current) scheduleAutoFollowFlush();
  }, [autoFollowEnabledRef, floatingStatusBottomRoom, scheduleAutoFollowFlush, showConversationLoading]);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const previous = lastViewportAnchorRef.current;
    if (previous && previous.viewportKey === viewportKey && previous.signature !== viewportLayoutSignature) {
      if (previous.wasAutoFollowing && isHeldForTyping(container)) {
        // The reader types in the feed: new content must not pull the field out of view.
      } else if (previous.wasAutoFollowing) {
        const realContentBottom = getRealContentBottom() ?? container.scrollHeight;
        setContainerScrollTop(bottomAlignedTop(container, realContentBottom), "keep-at-bottom");
        isNearBottom.current = true;
        lastSeenContentBottomRef.current = realContentBottom;
        lastObservedContentBottomRef.current = lastSeenContentBottomRef.current;
        setShowScrollButton(false);
        setShowLatestPill(false);
      } else if (previous.anchor && restoreFeedAnchor(previous.anchor, "keep-reading-position")) {
        setAutoFollowEnabled(false);
        isNearBottom.current = false;
        setShowScrollButton(true);
      }
    }
    snapshotViewportAnchor(container);
  }, [
    getRealContentBottom,
    restoreFeedAnchor,
    setContainerScrollTop,
    snapshotViewportAnchor,
    setAutoFollowEnabled,
    viewportKey,
    viewportLayoutSignature,
  ]);

  const clearScrollToTurn = useStore((s) => s.clearScrollToTurn);
  useEffect(() => {
    if (!scrollToTurnId) return;
    handleUserNavigationIntent();
    clearScrollToTurn(sessionId);
    setAutoFollowEnabled(false);
    const overrideKey = turnStatesRef.current.find((s) => s.turnId === scrollToTurnId)?.overrideKey ?? scrollToTurnId;
    if (useStore.getState().turnActivityOverrides.get(sessionId)?.get(overrideKey) !== true) {
      useStore.getState().keepTurnExpanded(sessionId, overrideKey);
    }
    const sectionChanged = ensureSectionForTurnVisible(scrollToTurnId);
    const scheduleScroll = () => {
      requestAnimationFrame(() => {
        const el = containerRef.current;
        if (!el) return;
        const target = el.querySelector(`[data-turn-id="${escapeSelectorValue(scrollToTurnId)}"]`);
        if (target) {
          noteUiScroll(el, "jump-to-turn");
          target.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      });
    };
    if (sectionChanged) {
      requestAnimationFrame(scheduleScroll);
      return;
    }
    scheduleScroll();
  }, [
    clearScrollToTurn,
    ensureSectionForTurnVisible,
    handleUserNavigationIntent,
    scrollToTurnId,
    sessionId,
    setAutoFollowEnabled,
  ]);

  const clearScrollToMessage = useStore((s) => s.clearScrollToMessage);
  const clearPendingScrollToMessageId = useStore((s) => s.clearPendingScrollToMessageId);
  const clearExpandAllInTurn = useStore((s) => s.clearExpandAllInTurn);
  useEffect(() => {
    if (!scrollToMessageId) {
      notedDeliberateMessageTargetRef.current = null;
      return;
    }
    if (!secondary && routeLeavesFeed(sessionId, normalizedThreadKey)) return; // the feed the route opens takes it
    if (!secondary && notedDeliberateMessageTargetRef.current !== scrollToMessageId) {
      notedDeliberateMessageTargetRef.current = scrollToMessageId;
      noteViewportDeliberateActivity(sessionId, normalizedThreadKey);
    }
    cancelExactRestore();
    setAutoFollowEnabled(false);

    const targetTurn = findTurnShowingMessage(turns, scrollToMessageId);
    if (!targetTurn) {
      if (jumpLookup.lookUp(scrollToMessageId) === "waiting") return;
      clearScrollToMessage(sessionId);
      clearPendingScrollToMessageId(sessionId);
      const lastTurn = turns[turns.length - 1];
      if (lastTurn) {
        const lastState = turnStatesRef.current.find((s) => s.turnId === lastTurn.id);
        // A Ready result named from another thread lands on the collapsed latest turn.
        if (!(lastState?.readyCollapsed || lastState?.finalFold) || lastState.isActivityExpanded)
          useStore.getState().focusTurn(sessionId, lastState?.overrideKey ?? lastTurn.id);
        ensureSectionForTurnVisible(lastTurn.id);
        requestAnimationFrame(() => {
          noteUiScroll(containerRef.current, "show-ready-result");
          containerRef.current?.lastElementChild?.scrollIntoView({ behavior: "smooth", block: "end" });
          clearExpandAllInTurn(sessionId);
        });
      }
      return;
    }
    jumpLookup.clear();

    const targetState = turnStatesRef.current.find((s) => s.turnId === targetTurn.id);
    const jump = planMessageFeedJump(containerRef.current, targetState, scrollToMessageId, scrollLanding, targetTurn);
    if (!jump.keepCollapsed) useStore.getState().focusTurn(sessionId, targetState?.overrideKey ?? targetTurn.id);
    const sectionChanged = ensureSectionForTurnVisible(targetTurn.id);

    let scrollAttempts = 0;
    let scrollFrame = 0;
    const scheduleScroll = () => {
      scrollFrame = requestAnimationFrame(() => {
        const el = containerRef.current;
        if (!el) return;
        const targetElement = jump.find(el);
        if (targetElement) {
          scrollMessageFeedTargetIntoView({
            container: el,
            target: targetElement,
            targetMessageId: targetElement.dataset.messageId ?? scrollToMessageId,
            targetTurnId: targetTurn.id,
            offsetTop: typeof scrollLanding?.landing === "object" ? scrollLanding.landing.offsetTop : undefined,
            sessionId,
            threadKey: normalizedThreadKey,
            viewportKey,
            isLeaderSession: ownsLeaderPlace,
            lastSeenContentBottom: lastSeenContentBottomRef.current,
            getRealContentBottom,
            markProgrammaticScroll,
            setShowScrollButton,
            setAutoFollowEnabled,
            setFeedScrollPosition: useStore.getState().setFeedScrollPosition,
            reserveTargetScrollSpace,
            refs: { lastScrollTop: lastScrollTopRef, isNearBottom },
          });
          pinJumpTarget(targetElement);
          clearScrollToMessage(sessionId);
          clearPendingScrollToMessageId(sessionId);
          clearExpandAllInTurn(sessionId);
        } else if (scrollAttempts < 5) {
          scrollAttempts += 1;
          scheduleScroll();
        } else {
          clearScrollToMessage(sessionId);
          clearPendingScrollToMessageId(sessionId);
          clearExpandAllInTurn(sessionId);
        }
      });
    };
    if (sectionChanged) scrollFrame = requestAnimationFrame(scheduleScroll);
    else scheduleScroll();
    return () => cancelAnimationFrame(scrollFrame);
  }, [
    cancelExactRestore,
    clearExpandAllInTurn,
    clearPendingScrollToMessageId,
    clearScrollToMessage,
    ensureSectionForTurnVisible,
    getRealContentBottom,
    isLeaderSession,
    jumpLookup.clear,
    jumpLookup.lookUp,
    markProgrammaticScroll,
    normalizedThreadKey,
    pinJumpTarget,
    reserveTargetScrollSpace,
    scrollLanding,
    scrollToMessageId,
    sessionId,
    setShowScrollButton,
    setAutoFollowEnabled,
    turns,
    viewportKey,
  ]);

  const taskHistory = useStore((s) => s.sessionTaskHistory.get(sessionId));
  const setActiveTaskTurnId = useStore((s) => s.setActiveTaskTurnId);
  const taskTriggerIds = useMemo(
    () => new Set((taskHistory || []).map((task) => task.triggerMessageId)),
    [taskHistory],
  );
  const firstTaskTurnId = taskHistory?.[0]?.triggerMessageId ?? null;

  const rebuildTaskTurnOffsets = useCallback(() => {
    const el = containerRef.current;
    if (!el || taskTriggerIds.size === 0) {
      taskTurnOffsetsRef.current = [];
      return;
    }
    const nextOffsets: TurnOffsetIndex[] = [];
    const scale = viewportAnchor.getFeedViewportScale(el);
    const targets = el.querySelectorAll<HTMLElement>("[data-turn-id]");
    for (const target of targets) {
      const turnId = target.dataset.turnId;
      if (!turnId || !taskTriggerIds.has(turnId)) continue;
      nextOffsets.push({ turnId, offsetTop: viewportAnchor.getFeedElementScrollOffset(el, target, "top", scale) });
    }
    taskTurnOffsetsRef.current = nextOffsets;
  }, [taskTriggerIds]);

  useLayoutEffect(() => {
    rebuildTaskTurnOffsets();
    if (containerRef.current) {
      setActiveTaskTurnId(
        sessionId,
        findActiveTaskTurnIdForScroll(taskTurnOffsetsRef.current, containerRef.current.scrollTop, firstTaskTurnId),
      );
    }

    const el = containerRef.current;
    if (!el || taskTriggerIds.size === 0 || typeof ResizeObserver === "undefined") {
      return;
    }

    let rafId = 0;
    const scheduleRebuild = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rebuildTaskTurnOffsets();
        setActiveTaskTurnId(
          sessionId,
          findActiveTaskTurnIdForScroll(taskTurnOffsetsRef.current, el.scrollTop, firstTaskTurnId),
        );
      });
    };

    const observer = new ResizeObserver(() => {
      scheduleRebuild();
    });
    const targets = el.querySelectorAll<HTMLElement>("[data-turn-id]");
    targets.forEach((target) => observer.observe(target));

    return () => {
      observer.disconnect();
      cancelAnimationFrame(rafId);
    };
  }, [firstTaskTurnId, rebuildTaskTurnOffsets, sessionId, setActiveTaskTurnId, taskTriggerIds, visibleTurns]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !taskHistory || taskHistory.length === 0) return;

    let rafId = 0;
    const recalc = () => {
      const activeTurnId = findActiveTaskTurnIdForScroll(taskTurnOffsetsRef.current, el.scrollTop, firstTaskTurnId);
      setActiveTaskTurnId(sessionId, activeTurnId);
    };

    const onScroll = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(recalc);
    };

    recalc();
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(rafId);
    };
  }, [firstTaskTurnId, sessionId, setActiveTaskTurnId, taskHistory, visibleTurns]);

  const showSelectedWindowLoading = shouldShowSelectedThreadWindowLoading({
    messageCount: conversationMessageCount,
    pendingUserUploadCount: pendingUserUploads.length,
    pendingCodexInputCount: pendingCodexInputs.length,
    selectedFeedWindowEnabled,
    hasActiveThreadWindow: Boolean(activeThreadWindow),
    missingSelectedWindowHasContext,
    pendingInitialThreadWindowKey,
    normalizedThreadKey,
  });

  const feedLoading = showConversationLoading || showSelectedWindowLoading || jumpLookup.waiting;

  useFeedLoadTiming(sessionId, normalizedThreadKey, feedLoading);

  const pinnedTop = useFeedPinnedTop(containerRef, contentRootRef, viewportLayoutSignature);
  const [topRoom, setTopRoom] = useState(0);
  const feedTopControls = (
    <MessageFeedTopControls
      sessionId={sessionId}
      belowPinnedStrip={pinnedTop.belowPinnedStrip}
      threadKey={threadKey}
      live={{
        terminals: visibleCodexTerminalRailEntries,
        subagents: visibleLiveSubagentEntries,
        onSelectTerminal: setSelectedCodexTerminalId,
        onSelectSubagent: (taskToolUseId, turnId) => scrollToFeedBlock(getSubagentFeedBlockId(taskToolUseId), turnId),
        onDismissSubagent: (taskToolUseId, freshnessToken) =>
          setDismissedSubagentChips((prev) => new Map(prev).set(taskToolUseId, freshnessToken)),
      }}
      showCodexSubagents={showCodexSubagentControl}
      questChips={questChips}
      onTopRoomChange={setTopRoom}
      screenPreview={
        screenWorker ? (
          <ScreenPreview key={screenWorker} sessionId={screenWorker} />
        ) : isCodexSession && currentSessionStatus === "running" ? (
          <ScreenPreview
            key={sessionId}
            sessionId={sessionId}
            threadKey={isLeaderSession ? normalizedThreadKey : undefined}
          />
        ) : null
      }
      dayPill={
        unreadAboveIndicator ?? (
          <MessageFeedDayPill
            containerRef={containerRef}
            contentRootRef={contentRootRef}
            layoutSignature={viewportLayoutSignature}
          />
        )
      }
    />
  );
  if (feedLoading) {
    return (
      <MessageFeedCenteredState
        variant={jumpLookup.waiting ? "jump-loading" : "loading"}
        topControls={feedTopControls}
        clearancePx={centeredFeedStatusClearancePx}
        sessionId={sessionId}
        threadKey={threadKey}
        onSelectThread={onSelectThread}
        onVisibleHeightChange={setFloatingStatusHeight}
      />
    );
  }

  if (messages.length === 0 && pendingUserUploads.length === 0 && pendingCodexInputs.length === 0) {
    return (
      <MessageFeedCenteredState
        variant="empty"
        questId={isLeaderSession && isQuestThreadKey(normalizedThreadKey) ? normalizedThreadKey : undefined}
        topControls={feedTopControls}
        clearancePx={centeredFeedStatusClearancePx}
        sessionId={sessionId}
        threadKey={threadKey}
        onSelectThread={onSelectThread}
        onVisibleHeightChange={setFloatingStatusHeight}
      />
    );
  }

  return (
    <TurnLinePlace messages={hasNewerSections ? EMPTY_MESSAGES : messages} isLeader={isLeaderSession}>
      <div data-ui-conversation="" className="flex-1 min-h-0 flex flex-col overflow-hidden">
        <div
          ref={overlayViewportRef}
          data-testid="message-feed-overlay"
          data-chat-feed-width-source="true"
          className="relative flex-1 min-h-0 overflow-hidden"
          style={pinnedTop.style}
        >
          <div
            ref={containerRef}
            onScroll={handleScroll}
            onWheel={handleWheel}
            onTouchMove={handleTouchMove}
            onPointerDown={handlePointerDown}
            data-testid="message-feed-scroll-container"
            data-feed-session-id={sessionId}
            data-feed-thread-key={normalizedThreadKey}
            data-feed-key={feedKey ?? undefined}
            data-feed-has-newer={hasNewerSections ? "true" : undefined}
            // A named container: message times move into the left margin when the feed is wide enough.
            // A stable gutter: a slide deck sizes itself to this width, which a scrollbar must not change.
            className="@container/feed message-feed-scroll-surface mobile-scroll-stable-surface h-full overflow-y-auto overflow-x-hidden px-2 sm:px-4 py-4 sm:py-6 [scrollbar-gutter:stable]"
            // Quest chips float at the top: the feed starts below them, so its first line stays clear.
            style={feedScrollStyle(topRoom, autoFollowEnabledRef.current, floatingStatusBottomRoom)}
          >
            <FeedNotificationProvider sessionId={sessionId} notifications={feedMessageModel.displayNotifications}>
              <PawTrailProvider scopeKey={`${sessionId}:${normalizedThreadKey}`} showNewestPaw={!hasNewerSections}>
                <PawCounterContext.Provider value={pawCounter}>
                  <div
                    ref={contentRootRef}
                    className="max-w-3xl mx-auto space-y-3 sm:space-y-5"
                    data-feed-content-root="true"
                  >
                    <KeepReadingPlace
                      sessionId={sessionId}
                      containerRef={containerRef}
                      followingRef={autoFollowEnabledRef}
                      turnStatesRef={turnStatesRef}
                      hold={pinJumpTarget}
                    />
                    {hasOlderSections && (
                      <SectionBoundaryControl
                        direction="older"
                        loading={isLoadingOlderSection}
                        onLoad={explicitSectionLoad.older}
                      />
                    )}
                    <MessageTimeLabelContext.Provider value={messageTimeLabels}>
                      <AnswerReferencesContext.Provider value={allThreadsAnswers}>
                        <MovedMessagesProvider
                          messages={messages}
                          sessionId={sessionId}
                          currentThreadKey={threadKey}
                          holdPlace={holdPlaceOf}
                        >
                          <TurnEntries
                            sections={visibleSections}
                            sessionId={sessionId}
                            currentThreadKey={threadKey}
                            leaderSession={isLeaderSession}
                            showInlineMessageTiming={!isLeaderSession}
                            isCodexSession={isCodexSession}
                            activeCodexTerminalIds={activeCodexTerminalIds}
                            onOpenCodexTerminal={setSelectedCodexTerminalId}
                            onSelectThread={onSelectThread}
                            turnStates={turnStates}
                            toggleTurn={toggleTurn}
                            userBoundarySourceSessionId={herdingLeaderSessionId ?? null}
                            questLinkSurface="chat-feed"
                            threadResponsePresentation={threadResponsePresentation}
                            needsInputAnchorMessageIds={needsInputAnchorMessageIds}
                            visibleThreadStatuses={visibleThreadStatuses}
                            footerThreadStatuses={footerThreadStatuses}
                            workerPreviewTarget={workerPreviewTarget}
                            runningCouncils={runningCouncils}
                            onThreadStatusLayoutContributionChange={handleThreadStatusLayoutContributionChange}
                            hasOlderSections={hasOlderSections}
                            hasNewerSections={hasNewerSections}
                            newerSectionControl={
                              hasNewerSections && (
                                <SectionBoundaryControl
                                  direction="newer"
                                  loading={isLoadingNewerSection}
                                  onLoad={explicitSectionLoad.newer}
                                />
                              )
                            }
                            pendingUploads={pendingUserUploads}
                            pendingCodexInputs={isCodexSession ? pendingCodexInputs : EMPTY_PENDING_CODEX_INPUTS}
                          />
                        </MovedMessagesProvider>
                      </AnswerReferencesContext.Provider>
                    </MessageTimeLabelContext.Provider>
                    <FeedFooter sessionId={sessionId} visibleToolUseIds={visibleToolUseIds} />
                    <MessageFeedEndSlack {...feedEndSlackProps} />
                  </div>
                </PawCounterContext.Provider>
              </PawTrailProvider>
            </FeedNotificationProvider>
          </div>

          <FeedStatusPill
            sessionId={sessionId}
            onVisibleHeightChange={setFloatingStatusHeight}
            onRunwayHeightChange={setFloatingStatusRunwayHeight}
            currentThreadKey={threadKey}
            onSelectThread={onSelectThread}
          />

          {feedTopControls}

          {isCodexSession && selectedCodexTerminal && (
            <CodexTerminalInspector
              sessionId={sessionId}
              terminal={selectedCodexTerminal}
              onClose={() => setSelectedCodexTerminalId(null)}
              viewportRef={overlayViewportRef}
            />
          )}

          {showLatestPill && latestIndicatorMode !== "external" && (
            <LatestContentPill latestSectionBelow={hasNewerSections} onClick={handleScrollToBottomClick} />
          )}

          <MessageFeedNavigationControls
            showScrollButton={showScrollButton}
            navFabStackClassName={navFabStackClassName}
            scrollActivity={scrollActivity}
            isTouch={isTouch}
            mobileNavBottomOffsetPx={mobileNavBottomOffsetPx}
            navFabButtonClassName={navFabButtonClassName}
            sessionId={sessionId}
            normalizedThreadKey={normalizedThreadKey}
            isLeaderSession={isLeaderSession}
            useServerSearch={!herdingLeaderSessionId}
            containerRef={containerRef}
            contentRootRef={contentRootRef}
            userNavigationTargets={userNavigationTargets}
            visibleWindowSignature={visibleWindowSignature}
            navigatorStarredOnly={navigatorStarredOnly}
            onNavigatorStarredOnlyChange={setNavigatorStarredOnly}
            onScrollToTop={handleScrollToTopClick}
            onPreviousUserMessage={handleScrollToPreviousUserMessageClick}
            onNextUserMessage={handleScrollToNextUserMessageClick}
            onSelectUserNavigationTarget={handleSelectUserNavigationTarget}
            onScrollToBottom={handleScrollToBottomClick}
          />

          {/* Floating context menu for text selection within assistant messages */}
          <SelectionContextMenu selection={textSelection} sessionId={sessionId} onClose={textSelection.dismiss} />
        </div>
      </div>
    </TurnLinePlace>
  );
}
