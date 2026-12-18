import type { ComposerDraft, AnnotationEditorState } from "./types.js";
import type { VoiceEditProposal } from "./components/composer-voice-types.js";
import type { PRStatusResponse, CreateSessionOpts, CreationProgressEvent, QuestSummary } from "./api.js";
import type { BoardRowData } from "./components/BoardTable.js";
import type { SearchMatch, SessionSearchCategory, SessionSearchState } from "./store-session-search.js";
import type { ReplyContext } from "../shared/reply-context.js";
import type { LeaderThreadStatus } from "../shared/thread-status-marker.js";
import type { NotificationSoundSetId } from "./utils/notification-sound-sets.js";
import type {
  BoardRowSessionStatus,
  ChatMessage,
  HistoryWindowState,
  LeaderProjectionSnapshot,
  McpServerDetail,
  PendingCodexInput,
  PendingUserUpload,
  PermissionRequest,
  QuestAutocompleteCandidate,
  QuestTitlePreview,
  QuestmasterTask,
  SdkSessionInfo,
  SessionTaskEntry,
  SessionState,
  ActiveTurnRoute,
  ActiveCodexReasoningPreview,
  TaskItem,
  ToolResultPreview,
  ThreadWindowState,
  LeaderThreadResponseProjection,
  VsCodeSelectionState,
} from "./types.js";

/**
 * Where a message jump lands instead of the message itself. "quest-completion": the thread's
 * Quest complete card, which is not a message. The message (the last one before the quest
 * completed) still loads the right part of the thread, and the jump lands on it when the
 * card is not shown.
 */
export type MessageJumpLanding = "quest-completion";

export type LeaderWorkboardView = "active" | "completed" | "other";

/**
 * Restart Server progress in the tab that requested it: the old server checks
 * and builds the replacement ("preparing"), the server is down or starting
 * ("restarting"), then the new build is ready and the tab reloads ("reloading").
 */
export type ServerRestartPhase = "preparing" | "restarting" | "reloading";

export interface PendingSession {
  id: string;
  backend: "claude" | "codex" | "claude-sdk" | "antigravity";
  createOpts: CreateSessionOpts;
  progress: CreationProgressEvent[];
  error: string | null;
  status: "creating" | "error" | "succeeded";
  realSessionId: string | null;
  cwd: string | null;
  groupKey?: string | null;
  treeGroupId?: string | null;
  recentDirsKey?: string | null;
  createdAt: number;
}

export interface AppState {
  sessions: Map<string, SessionState>;
  sdkSessions: SdkSessionInfo[];
  currentSessionId: string | null;
  messages: Map<string, ChatMessage[]>;
  messageFrozenCounts: Map<string, number>;
  messageFrozenHashes: Map<string, string>;
  messageFrozenRevisions: Map<string, number>;
  historyLoading: Map<string, boolean>;
  historyDelivered: Set<string>;
  historyWindows: Map<string, HistoryWindowState>;
  threadWindows: Map<string, Map<string, ThreadWindowState>>;
  threadWindowMessages: Map<string, Map<string, ChatMessage[]>>;
  threadWindowResponseStates: Map<string, Map<string, LeaderThreadResponseProjection | null>>;
  /**
   * Leader threads' current statuses (Thread Waiting/Ready), by session and thread key: each
   * thread's window brings it and live updates change it; null when the thread has none.
   */
  threadStatuses: Map<string, Map<string, LeaderThreadStatus | null>>;
  threadWindowRefreshRevisions: Map<string, number>;
  threadWindowAppliedRevisions: Map<string, Map<string, number>>;
  pendingThreadWindowRequests: Map<string, string>;
  leaderProjections: Map<string, LeaderProjectionSnapshot>;
  setLeaderProjection: (sessionId: string, projection: LeaderProjectionSnapshot | null) => void;
  syncedProjectionValues: Map<string, unknown>;
  syncedProjectionVersions: Map<string, import("../shared/synced-projection.js").SyncedProjectionVersion>;
  /** Entry IDs with accepted projection authority, including values that may be nullish. */
  syncedProjectionKeys: Set<string>;
  syncedProjectionOrderings: Map<string, import("./store-synced-projections.js").SyncedProjectionOrderingState>;
  applySyncedProjectionSnapshot: (
    snapshot: unknown,
    options?: import("./store-synced-projections.js").SyncedProjectionSnapshotApplyOptions,
  ) => import("./store-synced-projections.js").SyncedProjectionApplyResult;
  applySyncedProjectionSnapshots: (
    snapshots: readonly unknown[],
    options?: import("./store-synced-projections.js").SyncedProjectionSnapshotApplyOptions,
  ) => void;
  applySyncedProjectionUpdate: (
    update: unknown,
    options?: import("./store-synced-projections.js").SyncedProjectionUpdateApplyOptions,
  ) => import("./store-synced-projections.js").SyncedProjectionApplyResult;
  clearSyncedProjectionKey: (projection: string, key: string) => void;
  clearSyncedProjectionsForKey: (key: string) => void;
  reconcileSyncedProjectionAuthority: (
    subscriptions: readonly import("../shared/synced-projection.js").SyncedProjectionSubscription[],
    options?: import("./store-synced-projections.js").SyncedProjectionAuthorityReconcileOptions,
  ) => void;
  codexReasoningPreviews: Map<string, Map<string, ActiveCodexReasoningPreview>>;
  streamingStartedAt: Map<string, number>;
  streamingOutputTokens: Map<string, number>;
  streamingPausedDuration: Map<string, number>;
  streamingPauseStartedAt: Map<string, number>;
  pendingPermissions: Map<string, Map<string, PermissionRequest>>;
  connectionStatus: Map<string, "connecting" | "connected" | "disconnected">;
  cliConnected: Map<string, boolean>;
  cliEverConnected: Map<string, boolean>;
  cliDisconnectReason: Map<string, "idle_limit" | "broken" | "recovery_suppressed" | null>;
  sessionStatus: Map<string, "idle" | "running" | "compacting" | "reverting" | null>;
  activeTurnRoutes: Map<string, ActiveTurnRoute | null>;
  sessionStuck: Map<string, boolean>;
  previousPermissionMode: Map<string, string>;
  askPermission: Map<string, boolean>;
  sessionTasks: Map<string, TaskItem[]>;
  sessionTimers: Map<string, import("./types.js").SessionTimer[]>;
  setSessionTimers: (sessionId: string, timers: import("./types.js").SessionTimer[]) => void;
  sessionNotifications: Map<string, import("./types.js").SessionNotification[]>;
  setSessionNotifications: (sessionId: string, notifications: import("./types.js").SessionNotification[]) => void;
  sessionAttentionRecords: Map<string, import("./types.js").SessionAttentionRecord[]>;
  setSessionAttentionRecords: (sessionId: string, records: import("./types.js").SessionAttentionRecord[]) => void;
  changedFiles: Map<string, Set<string>>;
  diffFileStats: Map<string, Map<string, { additions: number; deletions: number }>>;
  recentlyRenamed: Set<string>;
  sessionTaskHistory: Map<string, SessionTaskEntry[]>;
  pendingCodexInputs: Map<string, PendingCodexInput[]>;
  sessionKeywords: Map<string, string[]>;
  sessionSearch: Map<string, SessionSearchState>;
  scrollToTurnId: Map<string, string | null>;
  scrollToMessageId: Map<string, string | null>;
  /** The side feed a session's pending jump is for (`secondary-feed.ts`); absent: the main feed. */
  scrollToMessageFeed: Map<string, string>;
  /**
   * Where the latest jump to a message lands instead of that message. It outlives the jump, so
   * later requests for the same message (the route's own scroll, a deep link waiting for
   * history) land there too; a jump to another message ends it.
   */
  scrollToMessageLanding: Map<string, { messageId: string; landing: MessageJumpLanding }>;
  expandAllInTurn: Map<string, string | null>;
  pendingScrollToMessageIndex: Map<string, number>;
  pendingScrollToMessageId: Map<string, string>;
  bottomAlignNextUserMessage: Set<string>;
  activeTaskTurnId: Map<string, string | null>;
  sessionTaskPreview: Map<string, { text: string; updatedAt: number }>;
  prStatus: Map<string, PRStatusResponse>;
  mcpServers: Map<string, McpServerDetail[]>;
  toolProgress: Map<
    string,
    Map<string, { toolName: string; elapsedSeconds: number; output?: string; outputTruncated?: boolean }>
  >;
  toolResults: Map<string, Map<string, ToolResultPreview>>;
  sessionBoards: Map<string, BoardRowData[]>;
  setSessionBoard: (sessionId: string, board: BoardRowData[]) => void;
  sessionBoardRowStatuses: Map<string, Record<string, BoardRowSessionStatus>>;
  setSessionBoardRowStatuses: (sessionId: string, statuses: Record<string, BoardRowSessionStatus>) => void;
  sessionCompletedBoards: Map<string, BoardRowData[]>;
  setSessionCompletedBoard: (sessionId: string, board: BoardRowData[]) => void;
  leaderWorkboardViews: Map<string, LeaderWorkboardView>;
  setLeaderWorkboardView: (sessionId: string, view: LeaderWorkboardView | null) => void;
  backgroundAgentNotifs: Map<string, Map<string, { status: string; outputFile?: string; summary?: string }>>;
  setBackgroundAgentNotif: (
    sessionId: string,
    toolUseId: string,
    notif: { status: string; outputFile?: string; summary?: string },
  ) => void;
  toolStartTimestamps: Map<string, Map<string, number>>;
  sessionAttention: Map<string, "action" | "error" | "review" | null>;
  treeGroups: import("./types.js").TreeGroup[];
  treeAssignments: Map<string, string>;
  treeNodeOrder: Map<string, string[]>;
  collapsedTreeGroups: Set<string>;
  collapsedTreeNodes: Set<string>;
  expandedHerdNodes: Set<string>;
  questDetails: Map<string, QuestmasterTask>;
  questDetailEtags: Map<string, string>;
  /** Minimal server-authored exact quest records for retained/open tabs. Null means the requested quest was absent. */
  questTitlePreviews: Map<string, QuestTitlePreview | null>;
  quests: QuestmasterTask[];
  questAutocompleteCandidates: QuestAutocompleteCandidate[];
  questAutocompleteEtag: string | null;
  questAutocompleteLoaded: boolean;
  questAutocompleteLoading: boolean;
  questSummary: QuestSummary | null;
  questSummaryEtag: string | null;
  questsLoadedFull: boolean;
  questsLoading: boolean;
  setQuests: (quests: QuestmasterTask[]) => void;
  upsertQuestDetail: (updated: QuestmasterTask, opts?: { etag?: string | null }) => void;
  removeQuestDetail: (questId: string) => void;
  upsertQuestTitlePreview: (preview: QuestTitlePreview) => void;
  hydrateQuestTitles: (questIds: string[], opts?: { force?: boolean }) => Promise<void>;
  replaceQuest: (updated: QuestmasterTask) => void;
  refreshQuests: (opts?: { background?: boolean; force?: boolean }) => Promise<void>;
  refreshQuestSummary: (opts?: { force?: boolean }) => Promise<void>;
  refreshQuestAutocompleteCandidates: (opts?: { force?: boolean; background?: boolean }) => Promise<void>;
  invalidateQuestAutocompleteCandidates: () => void;
  pendingSessions: Map<string, PendingSession>;
  addPendingSession: (session: PendingSession) => void;
  updatePendingSession: (id: string, updates: Partial<PendingSession>) => void;
  addPendingProgress: (id: string, step: CreationProgressEvent) => void;
  removePendingSession: (id: string) => void;
  serverName: string;
  setServerName: (name: string) => void;
  serverReachable: boolean;
  setServerReachable: (reachable: boolean) => void;
  /** Progress of a Restart Server request made from this tab; null when none is running. */
  serverRestartPhase: ServerRestartPhase | null;
  setServerRestartPhase: (phase: ServerRestartPhase | null) => void;
  colorTheme: "light" | "dark" | "system";
  darkMode: boolean;
  zoomLevel: number;
  notificationSound: boolean;
  /** Which alert sound set this device plays; per device so people sharing a room can tell alerts apart. */
  notificationSoundSet: NotificationSoundSetId;
  notificationDesktop: boolean;
  showUsageBars: boolean;
  compactToolActivity: boolean;
  chatMessageLineHeight: number;
  sendKeyScheme: import("../shared/send-key-scheme.js").SendKeyScheme;
  /** Development diagnostics (Settings > Diagnostics), saved in the server's settings; all off by default. */
  diagnostics: import("../shared/diagnostics-settings.js").DiagnosticsSettings;
  shortcutSettings: import("./shortcuts.js").ShortcutSettings;
  sidebarOpen: boolean;
  /** Desktop: whether the sessions panel stays open beside the chat; unlocked, it folds to its top row and drops down on hover. A local preference. */
  sidebarLocked: boolean;
  sessionInfoOpenSessionId: string | null;
  codexSubagentInspector: { sessionId: string; scopeTurnId?: string; selectedChildId?: string } | null;
  reorderMode: boolean;
  sessionSortMode: "created" | "activity";
  setSessionSortMode: (mode: "created" | "activity") => void;
  /** Sidebar layout: sessions grouped by Session Space, or one list by the user's recent interaction. */
  sidebarViewMode: "spaces" | "recent" | "threads";
  /** Saves the choice on the server, which keeps one view for every browser. */
  setSidebarViewMode: (mode: "spaces" | "recent" | "threads") => void;
  /**
   * The assistant order of the Needs attention lists (Settings > Notifications); loaded from the
   * server's settings and kept current by its broadcasts. Off until known.
   */
  assistantOrderEnabled: boolean;
  /** Painted landscape behind the conversation, or Off; loaded from the server's settings. */
  scenicBackground: import("../shared/scenic-background.js").ScenicBackground;
  /** Saves the choice on the server, which keeps one background for every browser. */
  setScenicBackground: (background: import("../shared/scenic-background.js").ScenicBackground) => void;
  /** When chat inputs get the typing feel; loaded from the server's settings. */
  typingEffect: import("../shared/typing-effect.js").TypingEffect;
  /** Saves the choice on the server, for every browser. */
  setTypingEffect: (effect: import("../shared/typing-effect.js").TypingEffect) => void;
  /** What each typed key throws in the light and the dark theme; loaded from the server's settings. */
  typingThrows: import("../shared/typing-effect.js").TypingThrows;
  /** Saves the throw for one theme on the server, for every browser. */
  setTypingThrow: (
    theme: keyof import("../shared/typing-effect.js").TypingThrows,
    choice: import("../shared/typing-effect.js").TypingThrow,
  ) => void;
  /** Portrait pools collapsed in the leader portrait picker; loaded from the server's settings. */
  leaderProfileCollapsedPools: import("../shared/leader-profile-portraits.js").LeaderProfilePoolId[];
  /** Collapses or expands one pool and saves the choice on the server, so every device shows the same. */
  setLeaderProfilePoolCollapsed: (
    poolId: import("../shared/leader-profile-portraits.js").LeaderProfilePoolId,
    collapsed: boolean,
  ) => void;
  taskPanelOpen: boolean;
  searchPreviewSessionId: string | null;
  newSessionModalState: {
    groupKey?: string;
    cwd?: string;
    hostId?: string;
    treeGroupId?: string;
    newSessionDefaultsKey?: string;
  } | null;
  questOverlayId: string | null;
  questOverlaySearchHighlight: string | null;
  questOverlayFeedbackTarget: import("./utils/quest-link-target.js").QuestFeedbackTargetRequest | null;
  /** Round a `quest:q-N:round:K` link asked Quest Detail to show. */
  questOverlayRoundTarget: import("./utils/quest-link-target.js").QuestRoundTargetRequest | null;
  questmasterSearchQuery: string;
  questmasterSelectedTags: string[];
  questmasterCompactSort: import("./api.js").QuestmasterCompactSort | null;
  setQuestmasterSearchQuery: (query: string) => void;
  setQuestmasterSelectedTags: (tags: string[]) => void;
  setQuestmasterCompactSort: (sort: import("./api.js").QuestmasterCompactSort) => void;
  activeTab: "chat" | "diff";
  /** The session and thread whose diff chip opened the diff view, resolved live by resolveDiffTarget. */
  /** The chip that opened the diff view, and the quest diff section it asked for. */
  diffViewSource: { sessionId: string; threadKey: string; section?: "commits" | "changes" } | null;
  diffPanelSelectedFile: Map<string, string>;
  vscodeSelectionContext: VsCodeSelectionState | null;
  dismissedVsCodeSelectionKey: string | null;
  setColorTheme: (theme: "light" | "dark" | "system") => void;
  setDarkMode: (v: boolean) => void;
  toggleDarkMode: () => void;
  setZoomLevel: (v: number) => void;
  setNotificationSound: (v: boolean) => void;
  toggleNotificationSound: () => void;
  setNotificationSoundSet: (id: NotificationSoundSetId) => void;
  setNotificationDesktop: (v: boolean) => void;
  toggleNotificationDesktop: () => void;
  setShowUsageBars: (v: boolean) => void;
  toggleShowUsageBars: () => void;
  setCompactToolActivity: (v: boolean) => void;
  toggleCompactToolActivity: () => void;
  setChatMessageLineHeight: (lineHeight: number) => void;
  /** Apply the scheme locally and persist it server-side; reverts if the save fails. */
  setSendKeyScheme: (scheme: import("../shared/send-key-scheme.js").SendKeyScheme) => void;
  /** Apply diagnostics settings locally and persist them server-side; reverts if the save fails. */
  setDiagnostics: (diagnostics: import("../shared/diagnostics-settings.js").DiagnosticsSettings) => void;
  /** Remind me later's custom unit, the user's last choice, saved in the server's settings. */
  remindLaterUnit: import("../shared/remind-later-unit.js").RemindLaterUnit;
  setRemindLaterUnit: (unit: import("../shared/remind-later-unit.js").RemindLaterUnit) => void;
  setShortcutsEnabled: (enabled: boolean) => void;
  setTypeToCompose: (typeToCompose: boolean) => void;
  setOpenInSideModifier: (modifier: import("../shared/shortcut-settings.js").OpenInSideModifier) => void;
  setShortcutPreset: (preset: import("./shortcuts.js").ShortcutPresetId) => void;
  setShortcutOverride: (
    actionId: import("./shortcuts.js").ShortcutActionId,
    binding: string | null | undefined,
  ) => void;
  resetShortcutOverrides: () => void;
  setSidebarOpen: (v: boolean) => void;
  setSidebarLocked: (v: boolean) => void;
  setSessionInfoOpenSessionId: (sessionId: string | null) => void;
  openCodexSubagentInspector: (sessionId: string, options?: { scopeTurnId?: string; selectedChildId?: string }) => void;
  selectCodexSubagentInspectorChild: (childId: string | null) => void;
  closeCodexSubagentInspector: () => void;
  setReorderMode: (v: boolean) => void;
  setTaskPanelOpen: (open: boolean) => void;
  setSearchPreviewSessionId: (sessionId: string | null) => void;
  openNewSessionModal: (opts?: {
    groupKey?: string;
    cwd?: string;
    hostId?: string;
    treeGroupId?: string;
    newSessionDefaultsKey?: string;
  }) => void;
  closeNewSessionModal: () => void;
  openQuestOverlay: (questId: string, searchHighlight?: string, feedbackIndex?: number, round?: number) => void;
  closeQuestOverlay: () => void;
  setVsCodeSelectionContext: (context: VsCodeSelectionState | null) => void;
  dismissVsCodeSelection: (key: string | null) => void;
  newSession: () => void;
  setCurrentSession: (id: string | null) => void;
  addSession: (session: SessionState) => void;
  updateSession: (sessionId: string, updates: Partial<SessionState>) => void;
  updateSdkSession: (sessionId: string, updates: Partial<SdkSessionInfo>) => void;
  removeSession: (sessionId: string) => void;
  /** Drop a session's held conversation data, keeping its list, notification and attention state. */
  releaseSessionConversation: (sessionId: string) => void;
  setSdkSessions: (sessions: SdkSessionInfo[]) => void;
  appendMessage: (sessionId: string, msg: ChatMessage) => void;
  setMessages: (
    sessionId: string,
    msgs: ChatMessage[],
    options?: { frozenCount?: number; frozenHash?: string },
  ) => void;
  setHistoryLoading: (sessionId: string, loading: boolean) => void;
  markHistoryDelivered: (sessionId: string) => void;
  setHistoryWindow: (sessionId: string, window: HistoryWindowState | null) => void;
  setThreadWindow: (
    sessionId: string,
    threadKey: string,
    window: ThreadWindowState | null,
    messages?: ChatMessage[],
    responseState?: LeaderThreadResponseProjection | null,
  ) => void;
  setPendingThreadWindowRequest: (sessionId: string, threadKey: string | null) => void;
  setThreadStatus: (sessionId: string, threadKey: string, status: LeaderThreadStatus | null) => void;
  /** Every thread window this session's feeds hold may be out of date: each open feed asks for its window again. */
  markThreadWindowsStale: (sessionId: string) => void;
  setPendingCodexInputs: (sessionId: string, inputs: PendingCodexInput[]) => void;
  updateMessage: (sessionId: string, msgId: string, updates: Partial<ChatMessage>) => void;
  attachCodexSubagentToolResults: (
    sessionId: string,
    ownership: NonNullable<NonNullable<ChatMessage["metadata"]>["codexSubagent"]>,
    previews: readonly ToolResultPreview[],
  ) => void;
  updateLastAssistantMessage: (sessionId: string, updater: (msg: ChatMessage) => ChatMessage) => void;
  commitMessagesAsFrozen: (sessionId: string) => void;
  setCodexReasoningPreviews: (sessionId: string, previews: readonly ActiveCodexReasoningPreview[]) => void;
  setStreamingStats: (sessionId: string, stats: { startedAt?: number; outputTokens?: number } | null) => void;
  clearStreamingState: (sessionId: string) => void;
  resetSessionForAuthoritativeHistory: (
    sessionId: string,
    options?: { preserveToolStateIds?: Iterable<string> },
  ) => void;
  addPermission: (sessionId: string, perm: PermissionRequest) => void;
  removePermission: (sessionId: string, requestId: string) => void;
  clearPermissions: (sessionId: string) => void;
  pauseStreamingTimer: (sessionId: string) => void;
  resumeStreamingTimer: (sessionId: string) => void;
  addTask: (sessionId: string, task: TaskItem) => void;
  setTasks: (sessionId: string, tasks: TaskItem[]) => void;
  updateTask: (sessionId: string, taskId: string, updates: Partial<TaskItem>) => void;
  addChangedFile: (sessionId: string, filePath: string) => void;
  clearChangedFiles: (sessionId: string) => void;
  setDiffFileStats: (sessionId: string, stats: Map<string, { additions: number; deletions: number }>) => void;
  markRecentlyRenamed: (sessionId: string) => void;
  clearRecentlyRenamed: (sessionId: string) => void;
  setSessionTaskPreview: (sessionId: string, text: string | null) => void;
  setSessionTaskHistory: (sessionId: string, tasks: SessionTaskEntry[]) => void;
  setSessionKeywords: (sessionId: string, keywords: string[]) => void;
  requestScrollToTurn: (sessionId: string, turnId: string) => void;
  clearScrollToTurn: (sessionId: string) => void;
  /** Jump to a message: in the side feed named by `feedKey` (a side pane), else in the main feed. */
  requestScrollToMessage: (sessionId: string, messageId: string, feedKey?: string | null) => void;
  /** Make jumps to `messageId` land on `landing`; call after requesting the jump. */
  setScrollToMessageLanding: (sessionId: string, messageId: string, landing: MessageJumpLanding) => void;
  clearScrollToMessage: (sessionId: string) => void;
  setExpandAllInTurn: (sessionId: string, messageId: string) => void;
  clearExpandAllInTurn: (sessionId: string) => void;
  setPendingScrollToMessageIndex: (sessionId: string, messageIndex: number) => void;
  clearPendingScrollToMessageIndex: (sessionId: string) => void;
  setPendingScrollToMessageId: (sessionId: string, messageId: string) => void;
  clearPendingScrollToMessageId: (sessionId: string) => void;
  openSessionSearch: (sessionId: string) => void;
  closeSessionSearch: (sessionId: string) => void;
  setSessionSearchQuery: (sessionId: string, query: string) => void;
  setSessionSearchResults: (sessionId: string, matches: SearchMatch[]) => void;
  setSessionSearchMode: (sessionId: string, mode: "strict" | "fuzzy") => void;
  setSessionSearchCategory: (sessionId: string, category: SessionSearchCategory) => void;
  navigateSessionSearch: (sessionId: string, direction: "next" | "prev") => void;
  requestBottomAlignOnNextUserMessage: (sessionId: string) => void;
  clearBottomAlignOnNextUserMessage: (sessionId: string) => void;
  setActiveTaskTurnId: (sessionId: string, turnId: string | null) => void;
  setPRStatus: (sessionId: string, status: PRStatusResponse) => void;
  setMcpServers: (sessionId: string, servers: McpServerDetail[]) => void;
  setToolProgress: (
    sessionId: string,
    toolUseId: string,
    data: { toolName: string; elapsedSeconds: number; outputDelta?: string },
  ) => void;
  clearToolProgress: (sessionId: string, toolUseId?: string) => void;
  setToolResult: (sessionId: string, toolUseId: string, preview: ToolResultPreview) => void;
  setToolStartTimestamps: (sessionId: string, timestamps: Record<string, number>) => void;
  setTreeGroups: (
    groups: import("./types.js").TreeGroup[],
    assignments: Record<string, string>,
    nodeOrder: Record<string, string[]>,
  ) => void;
  toggleTreeGroupCollapse: (groupId: string) => void;
  toggleTreeNodeCollapse: (sessionId: string) => void;
  toggleHerdNodeExpand: (sessionId: string) => void;
  setPreviousPermissionMode: (sessionId: string, mode: string) => void;
  setAskPermission: (sessionId: string, value: boolean) => void;
  setConnectionStatus: (sessionId: string, status: "connecting" | "connected" | "disconnected") => void;
  setCliConnected: (sessionId: string, connected: boolean) => void;
  setCliEverConnected: (sessionId: string) => void;
  setCliDisconnectReason: (sessionId: string, reason: "idle_limit" | "broken" | "recovery_suppressed" | null) => void;
  setSessionStatus: (sessionId: string, status: "idle" | "running" | "compacting" | "reverting" | null) => void;
  setActiveTurnRoute: (sessionId: string, route: ActiveTurnRoute | null | undefined) => void;
  setSessionStuck: (sessionId: string, stuck: boolean) => void;
  feedScrollPosition: Map<
    string,
    {
      scrollTop: number;
      scrollHeight: number;
      isAtBottom: boolean;
      anchorMessageId?: string | null;
      anchorTurnId?: string | null;
      anchorOffsetTop?: number;
      lastSeenContentBottom?: number | null;
      /** When the position was left (local clock); see `FeedViewportPosition.savedAt`. */
      savedAt?: number;
    }
  >;
  setFeedScrollPosition: (
    sessionId: string,
    pos: {
      scrollTop: number;
      scrollHeight: number;
      isAtBottom: boolean;
      anchorMessageId?: string | null;
      anchorTurnId?: string | null;
      anchorOffsetTop?: number;
      lastSeenContentBottom?: number | null;
      /** When the position was left (local clock); see `FeedViewportPosition.savedAt`. */
      savedAt?: number;
    },
  ) => void;
  annotationEditor: AnnotationEditorState | null;
  setAnnotationEditor: (editor: AnnotationEditorState | null) => void;
  annotationHover: { sessionId: string; annotationId: string; owner: string } | null;
  setAnnotationHover: (hover: AppState["annotationHover"]) => void;
  composerDrafts: Map<string, ComposerDraft>;
  setComposerDraft: (sessionId: string, draft: ComposerDraft) => void;
  clearComposerDraft: (sessionId: string) => void;
  /**
   * Starts a draft over with `draft` (none: empty), here and for every browser, replacing what the
   * server holds even when this tab has not loaded that draft yet.
   */
  replaceComposerDraft: (sessionId: string, draft: ComposerDraft | null) => void;
  /** Voice edits finished after their composer went away, shown as proposals when it is back. */
  recoveredVoiceEdits: Map<string, VoiceEditProposal>;
  setRecoveredVoiceEdit: (sessionId: string, proposal: VoiceEditProposal | null) => void;
  /** Unsubmitted needs-input answers by session, then notification ID (see store-needs-input-drafts.ts). */
  needsInputDrafts: Map<string, Map<string, Record<string, string>>>;
  setNeedsInputDraftAnswer: (sessionId: string, notificationId: string, questionKey: string, value: string) => void;
  clearNeedsInputDraft: (sessionId: string, notificationId: string) => void;
  /** Drops this session's drafts whose notification is no longer open on the server. */
  retainNeedsInputDrafts: (sessionId: string, openNotificationIds: ReadonlySet<string>) => void;
  /** Applies another browser's needs-input draft change (null clears) without syncing it back. */
  applySyncedNeedsInputDraft: (
    sessionId: string,
    notificationId: string,
    answers: Record<string, string> | null,
  ) => void;
  /** Applies another browser's composer draft (null clears), keeping this tab's unfinished image uploads. */
  applySyncedComposerDraft: (
    sessionId: string,
    draft: import("../shared/session-drafts.js").SyncedComposerDraft | null,
  ) => void;
  pendingUserUploads: Map<string, PendingUserUpload[]>;
  pendingUserUploadRestorations: Map<string, Map<string, PendingUserUpload>>;
  addPendingUserUpload: (sessionId: string, upload: PendingUserUpload) => void;
  updatePendingUserUpload: (
    sessionId: string,
    uploadId: string,
    updater: (upload: PendingUserUpload) => PendingUserUpload,
  ) => void;
  removePendingUserUpload: (sessionId: string, uploadId: string) => void;
  consumePendingUserUpload: (sessionId: string, uploadId: string) => PendingUserUpload | null;
  takePendingUserUploadRestoration: (sessionId: string, uploadId: string) => PendingUserUpload | null;
  replyContexts: Map<string, ReplyContext>;
  setReplyContext: (sessionId: string, context: ReplyContext | null) => void;
  focusComposerTrigger: number;
  /** The composer the last focus request is for, by its draft key; null: the main composer on screen. */
  focusComposerTarget: string | null;
  /**
   * A composer to focus once it appears, by its draft key: a request made while navigating to it (a
   * new thread from the sessions panel opens a leader's Home, whose composer mounts after).
   */
  focusComposerPending: string | null;
  /**
   * Asks a composer to take focus: the one with this draft key, or the main one on screen.
   * `whenShown` also focuses that composer when it appears, if it isn't on screen yet.
   */
  focusComposer: (draftKey?: string, options?: { whenShown?: boolean }) => void;
  turnActivityOverrides: Map<string, Map<string, boolean>>;
  autoExpandedTurnIds: Map<string, Set<string>>;
  toggleTurnActivity: (sessionId: string, turnId: string, defaultExpanded: boolean) => void;
  focusTurn: (sessionId: string, targetTurnId: string) => void;
  keepTurnExpanded: (sessionId: string, turnId: string) => void;
  keepTurnAutoExpanded: (sessionId: string, turnId: string) => void;
  clearAutoExpandedTurns: (sessionId: string) => void;
  setActiveTab: (tab: "chat" | "diff") => void;
  openDiffView: (sessionId: string, threadKey: string, section?: "commits" | "changes") => void;
  setDiffPanelSelectedFile: (sessionId: string, filePath: string | null) => void;
  terminalOpen: boolean;
  terminalCwd: string | null;
  terminalSessionId: string | null;
  /** Registered remote host the terminal runs on; null for this server's machine. */
  terminalHostId: string | null;
  terminalId: string | null;
  setTerminalOpen: (open: boolean) => void;
  setTerminalCwd: (cwd: string | null) => void;
  setTerminalSessionId: (sessionId: string | null) => void;
  setTerminalId: (id: string | null) => void;
  /** Open the terminal in `cwd`; `hostId` picks the machine (null for this server's), defaulting to the session's. */
  openTerminal: (cwd: string, sessionId?: string | null, hostId?: string | null) => void;
  closeTerminal: () => void;
  reset: () => void;
}
