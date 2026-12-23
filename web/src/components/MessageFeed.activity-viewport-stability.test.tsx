// @vitest-environment jsdom

const mockScrollTo = vi.fn();
const mediaState = { touchDevice: false };
const mockSendToSession = vi.hoisted(() => vi.fn(() => true));
const typingState = vi.hoisted(() => ({ held: false }));

vi.mock("../utils/keep-typing-in-view.js", () => ({ isHeldForTyping: () => typingState.held }));

beforeAll(() => {
  Element.prototype.scrollTo = mockScrollTo;
  Element.prototype.scrollIntoView = vi.fn();
  // Frames run at once. No frame stays pending, so the stub returns no id: code that clears its
  // pending-frame id inside the callback must not keep a stale id that blocks its next frame.
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    callback(0);
    return undefined;
  });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query === "(hover: none) and (pointer: coarse)" ? mediaState.touchDevice : false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
});

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { BrowserIncomingMessage, ChatMessage } from "../types.js";
import { LEADER_THREAD_TABS_PROJECTION } from "../../shared/leader-thread-tabs-projection.js";
import type { LeaderThreadStatus } from "../../shared/thread-status-marker.js";
import { syncedProjectionEntryId } from "../../shared/synced-projection.js";
import { buildThreadWindowSync } from "../../shared/thread-window.js";
import { createLeaderThreadTabsProjectionValue } from "../test-fixtures/leader-thread-tabs-projection.js";
import { threadStatusesState } from "../test-fixtures/thread-statuses.js";
import { normalizeHistoryMessageToChatMessages } from "../utils/history-message-normalization.js";

vi.mock("react-markdown", () => ({
  default: ({ children }: { children: string }) => <div data-testid="markdown">{children}</div>,
}));

vi.mock("remark-gfm", () => ({
  default: {},
}));

vi.mock("../ws.js", () => ({
  sendToSession: mockSendToSession,
}));

vi.mock("../api.js", () => ({
  api: {
    searchSessionMessages: vi.fn().mockResolvedValue({ results: [], hasMore: false, nextOffset: null }),
    getSessionActivityPreview: vi.fn().mockResolvedValue({
      lines: [{ historyIndex: 7, kind: "tool", toolName: "Bash", text: "Run focused tests", timestamp: 1 }],
      lastActivityAt: 1,
    }),
    // The preview also asks for the helpers the worker runs inside itself; it runs none here.
    getSessionHelpers: vi.fn().mockResolvedValue({ sessionId: "worker", helpers: [] }),
  },
}));

const mockStoreValues: Record<string, unknown> = {};
const mockSetActiveTaskTurnId = vi.fn();

vi.mock("../store.js", () => {
  const useStore: any = (selector: (state: Record<string, unknown>) => unknown) => {
    const state = {
      messages: mockStoreValues.messages ?? new Map(),
      composerDrafts: mockStoreValues.composerDrafts ?? new Map(),
      messageFrozenCounts: new Map(),
      messageFrozenRevisions: new Map(),
      historyLoading: new Map(),
      historyWindows: new Map(),
      streamingStartedAt: mockStoreValues.streamingStartedAt ?? new Map(),
      streamingOutputTokens: new Map(),
      streamingPausedDuration: new Map(),
      streamingPauseStartedAt: new Map(),
      sessionStatus: mockStoreValues.sessionStatus ?? new Map(),
      sessionBoards: mockStoreValues.sessionBoards ?? new Map(),
      sessionBoardRowStatuses: mockStoreValues.sessionBoardRowStatuses ?? new Map(),
      activeTurnRoutes: mockStoreValues.activeTurnRoutes ?? new Map(),
      sessionStuck: new Map(),
      sessions: mockStoreValues.sessions ?? new Map(),
      connectionStatus: mockStoreValues.connectionStatus ?? new Map(),
      cliConnected: mockStoreValues.cliConnected ?? new Map(),
      cliEverConnected: mockStoreValues.cliEverConnected ?? new Map(),
      cliDisconnectReason: mockStoreValues.cliDisconnectReason ?? new Map(),
      serverReachable: true,
      toolProgress: new Map(),
      toolResults: new Map(),
      toolStartTimestamps: new Map(),
      sdkSessions: mockStoreValues.sdkSessions ?? [],
      // The worker preview's chip reads its session's unread state.
      sessionAttention: new Map(),
      feedScrollPosition: mockStoreValues.feedScrollPosition ?? new Map(),
      turnActivityOverrides: new Map(),
      autoExpandedTurnIds: new Map(),
      toggleTurnActivity: vi.fn(),
      scrollToTurnId: new Map(),
      clearScrollToTurn: vi.fn(),
      scrollToMessageId: mockStoreValues.scrollToMessageId ?? new Map(),
      pendingScrollToMessageId: new Map(),
      clearScrollToMessage: (sessionId: string) =>
        (mockStoreValues.scrollToMessageId as Map<string, string> | undefined)?.delete(sessionId),
      clearPendingScrollToMessageId: vi.fn(),
      expandAllInTurn: new Map(),
      clearExpandAllInTurn: vi.fn(),
      bottomAlignNextUserMessage: new Set(),
      sessionTaskHistory: new Map(),
      pendingUserUploads: new Map(),
      pendingCodexInputs: new Map(),
      activeTaskTurnId: new Map(),
      setActiveTaskTurnId: mockSetActiveTaskTurnId,
      backgroundAgentNotifs: new Map(),
      sessionNotifications: mockStoreValues.sessionNotifications ?? new Map(),
      sessionTimers: mockStoreValues.sessionTimers ?? new Map(),
      sessionSearch: new Map(),
      threadWindows: mockStoreValues.threadWindows ?? new Map(),
      threadWindowMessages: mockStoreValues.threadWindowMessages ?? new Map(),
      threadWindowRefreshRevisions: new Map(),
      threadWindowAppliedRevisions: new Map(),
      syncedProjectionValues: mockStoreValues.syncedProjectionValues ?? new Map(),
      threadStatuses: mockStoreValues.threadStatuses ?? new Map(),
      syncedProjectionKeys: mockStoreValues.syncedProjectionKeys ?? new Set(),
    };
    return selector(state);
  };
  useStore.getState = () => ({
    feedScrollPosition: mockStoreValues.feedScrollPosition ?? new Map(),
    setFeedScrollPosition: vi.fn(),
    turnActivityOverrides: new Map(),
    autoExpandedTurnIds: new Map(),
    toggleTurnActivity: vi.fn(),
    focusTurn: vi.fn(),
    keepTurnExpanded: vi.fn(),
    clearBottomAlignOnNextUserMessage: vi.fn(),
    clearScrollToMessage: vi.fn(),
    clearPendingScrollToMessageId: vi.fn(),
    clearPendingScrollToMessageIndex: vi.fn(),
    clearExpandAllInTurn: vi.fn(),
    setComposerDraft: vi.fn(),
    removePendingUserUpload: vi.fn(),
    updatePendingUserUpload: vi.fn(),
    focusComposer: vi.fn(),
  });
  return {
    useStore,
    getSessionSearchState: () => ({
      query: "",
      isOpen: false,
      mode: "strict",
      category: "all",
      matches: [],
      currentMatchIndex: -1,
    }),
    sessionSearchMessageMatchesCategory: () => true,
  };
});

import {
  persistLeaderViewportPosition,
  readLeaderViewportPosition,
  requestThreadViewportSnapshot,
} from "../utils/thread-viewport.js";
import { MessageFeed } from "./MessageFeed.js";
import { ComposerFeedLayout } from "./ComposerFeedLayout.js";
import { ComposerMinimizer } from "./ComposerMinimizer.js";
import { measureThreadStatusLayoutContribution } from "./MessageFeedThreadStatus.js";

beforeEach(() => {
  mockScrollTo.mockClear();
  mockSetActiveTaskTurnId.mockClear();
  mockSendToSession.mockClear();
  mediaState.touchDevice = false;
  localStorage.clear();
  localStorage.setItem("cc-server-id", "test-server");
  mockStoreValues.messages = new Map();
  mockStoreValues.feedScrollPosition = new Map();
  mockStoreValues.sessions = new Map();
  mockStoreValues.sdkSessions = [];
  mockStoreValues.threadWindows = new Map();
  mockStoreValues.threadWindowMessages = new Map();
  mockStoreValues.streamingStartedAt = new Map();
  mockStoreValues.sessionStatus = new Map();
  mockStoreValues.sessionBoards = new Map();
  mockStoreValues.sessionBoardRowStatuses = new Map();
  mockStoreValues.activeTurnRoutes = new Map();
  mockStoreValues.sessionNotifications = new Map();
  mockStoreValues.sessionTimers = new Map();
  mockStoreValues.connectionStatus = new Map();
  mockStoreValues.cliConnected = new Map();
  mockStoreValues.cliEverConnected = new Map();
  mockStoreValues.cliDisconnectReason = new Map();
  mockStoreValues.syncedProjectionValues = new Map();
  mockStoreValues.syncedProjectionKeys = new Set();
  mockStoreValues.threadStatuses = new Map();
  mockStoreValues.scrollToMessageId = new Map();
});

function buildProducerViewportWindows() {
  const history: BrowserIncomingMessage[] = [];
  for (let ordinal = 1; ordinal <= 4; ordinal += 1) {
    for (const threadKey of ["main", "q-4091"] as const) {
      const route = {
        threadKey,
        ...(threadKey === "main" ? {} : { questId: threadKey }),
        threadRefs: [
          {
            threadKey,
            ...(threadKey === "main" ? {} : { questId: threadKey }),
            source: "explicit" as const,
          },
        ],
      };
      history.push(
        {
          type: "user_message",
          id: `${threadKey}-user-${ordinal}`,
          content: `${threadKey} request ${ordinal}`,
          timestamp: ordinal * 10,
          ...route,
        },
        {
          type: "assistant",
          message: {
            id: `${threadKey}-assistant-${ordinal}`,
            type: "message",
            role: "assistant",
            model: "claude",
            content: [{ type: "text", text: `${threadKey} answer ${ordinal}` }],
            stop_reason: "end_turn",
            usage: {
              input_tokens: 1,
              output_tokens: 1,
              cache_creation_input_tokens: 0,
              cache_read_input_tokens: 0,
            },
          },
          parent_tool_use_id: null,
          timestamp: ordinal * 10 + 1,
          ...route,
        },
      );
    }
  }

  return new Map(
    (["main", "q-4091"] as const).map((threadKey) => {
      const sync = buildThreadWindowSync({
        messageHistory: history,
        threadKey,
        fromItem: 0,
        itemCount: 10,
        sectionItemCount: 10,
        visibleItemCount: 3,
      });
      return [
        threadKey,
        {
          window: sync.window,
          messages: sync.entries.flatMap((entry) =>
            normalizeHistoryMessageToChatMessages(entry.message, entry.history_index),
          ),
        },
      ];
    }),
  );
}

function installControlledResizeObserver() {
  const original = globalThis.ResizeObserver;
  const observers = new Set<{ callback: ResizeObserverCallback; targets: Set<Element> }>();

  class ControlledResizeObserver implements ResizeObserver {
    readonly record: { callback: ResizeObserverCallback; targets: Set<Element> };

    constructor(callback: ResizeObserverCallback) {
      this.record = { callback, targets: new Set() };
      observers.add(this.record);
    }

    observe(target: Element) {
      this.record.targets.add(target);
    }
    unobserve(target: Element) {
      this.record.targets.delete(target);
    }
    disconnect() {
      this.record.targets.clear();
      observers.delete(this.record);
    }
  }

  Object.defineProperty(globalThis, "ResizeObserver", {
    configurable: true,
    writable: true,
    value: ControlledResizeObserver,
  });
  return {
    triggerElement(target: Element) {
      let count = 0;
      for (const observer of observers) {
        if (!observer.targets.has(target)) continue;
        observer.callback([], observer as unknown as ResizeObserver);
        count += 1;
      }
      return count;
    },
    restore() {
      if (original) {
        Object.defineProperty(globalThis, "ResizeObserver", {
          configurable: true,
          writable: true,
          value: original,
        });
      } else {
        delete (globalThis as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
      }
    },
  };
}

function setProducerActivity(sessionId: string, threadKey: string, active: boolean) {
  mockStoreValues.sessionStatus = active ? new Map([[sessionId, "running"]]) : new Map();
  mockStoreValues.streamingStartedAt = active ? new Map([[sessionId, Date.now() - 5_000]]) : new Map();
  mockStoreValues.activeTurnRoutes = new Map([
    [sessionId, { threadKey, questId: threadKey === "main" ? undefined : threadKey }],
  ]);
}

function setProducerWindow(sessionId: string, threadKey: "main" | "q-4091") {
  const selected = buildProducerViewportWindows().get(threadKey)!;
  mockStoreValues.threadWindows = new Map([[sessionId, new Map([[threadKey, selected.window]])]]);
  mockStoreValues.threadWindowMessages = new Map([[sessionId, new Map([[threadKey, selected.messages]])]]);
  return selected;
}

function setConnectedLeaderSession(sessionId: string, overrides: Record<string, unknown> = {}) {
  mockStoreValues.sessions = new Map([
    [
      sessionId,
      {
        session_id: sessionId,
        backend_type: "codex",
        backend_state: "connected",
        isOrchestrator: true,
        ...overrides,
      },
    ],
  ]);
  mockStoreValues.connectionStatus = new Map([[sessionId, "connected"]]);
  mockStoreValues.cliConnected = new Map([[sessionId, true]]);
  mockStoreValues.cliEverConnected = new Map([[sessionId, true]]);
  mockStoreValues.cliDisconnectReason = new Map([[sessionId, null]]);
}

function stackedStatusSessionState() {
  return {
    codex_turn_recovery: {
      recoveryId: "recovery-owner",
      originalOwnerId: "recovery-owner",
      originalProviderTurnId: "turn-original",
      originalHistoryIndex: 7,
      continuationOwnerId: null,
      threadKey: "main",
      status: "recovering",
      reason: "adapter_disconnect",
      attempt: 0,
      maxAttempts: 1,
      createdAt: 100,
      updatedAt: 110,
    },
    codex_provider_retry: {
      family: "model_backend_stream_error",
      ownerId: "input-1",
      attempt: 4,
      maxAttempts: null,
      startedAt: 100,
    },
  };
}

function setProducerThreadStatus(sessionId: string, status: LeaderThreadStatus | null) {
  const entryId = syncedProjectionEntryId(LEADER_THREAD_TABS_PROJECTION, sessionId);
  const statusKey = status?.threadKey ?? "main";
  mockStoreValues.syncedProjectionValues = new Map([
    [
      entryId,
      createLeaderThreadTabsProjectionValue({
        tabs: [],
        mainAttention: { needsInput: false, mutedNeedsInput: false, reviewUnread: false, updatedAt: 0, changedAt: 0 },
        threadStatuses: status ? { [statusKey]: status } : {},
        activePhaseSummary: [],
      }),
    ],
  ]);
  mockStoreValues.syncedProjectionKeys = new Set([entryId]);
  // The feed takes a thread's status from what its window and live updates left in the store.
  mockStoreValues.threadStatuses = threadStatusesState(sessionId, status ? { [statusKey]: status } : {});
}

function makeThreadStatus(
  threadKey: "main" | "q-4091",
  messageId: string,
  overrides: Partial<LeaderThreadStatus> = {},
): LeaderThreadStatus {
  return {
    kind: "waiting",
    label: "Thread Waiting",
    threadKey,
    summary: "status geometry under validation",
    messageId,
    timestamp: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    ...overrides,
  };
}

function setWaitingWorker(sessionId: string, threadKey: "q-4091", turnStartedAt: number) {
  mockStoreValues.sessionBoards = new Map([
    [sessionId, [{ questId: threadKey, worker: "worker-preview-session", workerNum: 3042, updatedAt: 1 }]],
  ]);
  mockStoreValues.sessionBoardRowStatuses = new Map([
    [
      sessionId,
      {
        [threadKey]: {
          worker: {
            sessionId: "worker-preview-session",
            sessionNum: 3042,
            status: "running",
            generationStartedAt: turnStartedAt,
          },
        },
      },
    ],
  ]);
}

function setNeedsInputNotification(sessionId: string) {
  mockStoreValues.sessionNotifications = new Map([
    [
      sessionId,
      [
        {
          id: "needs-input-visible",
          category: "needs-input",
          summary: "Choose the next step",
          timestamp: Date.now(),
          messageId: "main-assistant-4",
          done: false,
        },
      ],
    ],
  ]);
}

function installActivityViewportGeometry(messages: ChatMessage[], clientHeight: number, initialScrollTop: number) {
  const positions = new Map(messages.map((message, index) => [message.id, 100 + index * 120]));
  const lastMessageId = messages.at(-1)!.id;
  let lastMessageHeight = 80;
  let scrollTop = initialScrollTop;
  const descriptors = {
    scrollHeight: Object.getOwnPropertyDescriptor(HTMLDivElement.prototype, "scrollHeight"),
    clientHeight: Object.getOwnPropertyDescriptor(HTMLDivElement.prototype, "clientHeight"),
    scrollTop: Object.getOwnPropertyDescriptor(HTMLDivElement.prototype, "scrollTop"),
  };
  const originalRect = HTMLElement.prototype.getBoundingClientRect;
  const originalGetComputedStyle = globalThis.getComputedStyle;
  const rowHeight = 27;
  const rowGap = 6;
  let currentThreadStatusHeight: number | ((footer: Element) => number) = rowHeight;
  const messageContentBottom = () => Math.max(...positions.values()) + lastMessageHeight;
  const threadStatusFooterHeight = () => {
    const footer = document.querySelector('[data-testid="turn-thread-status-footer"]');
    if (!footer) return 0;
    return typeof currentThreadStatusHeight === "function"
      ? currentThreadStatusHeight(footer)
      : currentThreadStatusHeight;
  };
  const contentBottom = () => messageContentBottom() + threadStatusFooterHeight();
  const renderedSlack = () => {
    const spacer = document.querySelector<HTMLElement>("[data-feed-end-slack]");
    return Number.parseFloat(spacer?.style.height ?? "") || 12;
  };
  const clamp = (value: number) => Math.max(0, Math.min(value, contentBottom() + renderedSlack() - clientHeight));
  const directStatusRowCount = (element: HTMLElement) =>
    [...element.children].filter((child) => child instanceof HTMLDivElement || child instanceof HTMLButtonElement)
      .length;

  Object.defineProperties(HTMLDivElement.prototype, {
    scrollHeight: {
      configurable: true,
      get() {
        return this.classList.contains("overflow-y-auto") ? contentBottom() + renderedSlack() : 0;
      },
    },
    clientHeight: {
      configurable: true,
      get() {
        return this.classList.contains("overflow-y-auto") ? clientHeight : 0;
      },
    },
    scrollTop: {
      configurable: true,
      get() {
        if (!this.classList.contains("overflow-y-auto")) return 0;
        // Browser engines synchronously clamp an out-of-range scrollTop when a
        // trailing spacer shrinks. Model that layout behavior on every read.
        scrollTop = clamp(scrollTop);
        return scrollTop;
      },
      set(value) {
        if (this.classList.contains("overflow-y-auto")) scrollTop = clamp(value as number);
      },
    },
  });
  HTMLElement.prototype.getBoundingClientRect = function () {
    // Any geometry read can force browser layout and clamp an out-of-range
    // scrollTop before React's later layout effects add compensation.
    scrollTop = clamp(scrollTop);
    if (this.dataset.testid === "feed-status-pill-left") {
      const rows = directStatusRowCount(this);
      const height = rows === 0 ? 0 : rows * rowHeight + (rows - 1) * rowGap;
      return DOMRect.fromRect({ width: 220, height });
    }
    if (this.dataset.testid === "feed-status-pill-right") {
      return DOMRect.fromRect({ width: 220, height: directStatusRowCount(this) > 0 ? rowHeight : 0 });
    }
    if (this.dataset.feedActivityRow === "true") {
      return DOMRect.fromRect({ width: 180, height: rowHeight });
    }
    if (this.dataset.feedActivityReservation === "true") {
      return DOMRect.fromRect({ height: Number.parseFloat(this.style.height) || 0 });
    }
    if (this.dataset.turnId) {
      const height = Math.max(1, threadStatusFooterHeight());
      return DOMRect.fromRect({ y: contentBottom() - height - scrollTop, width: 600, height });
    }
    if (this.dataset.testid === "turn-thread-status-footer") {
      return DOMRect.fromRect({ width: 420, height: threadStatusFooterHeight() });
    }
    const absoluteTop = this.dataset.messageId ? positions.get(this.dataset.messageId) : undefined;
    if (absoluteTop != null) {
      const height = this.dataset.messageId === lastMessageId ? lastMessageHeight : 80;
      return DOMRect.fromRect({ y: absoluteTop - scrollTop, width: 600, height });
    }
    if (this instanceof HTMLDivElement && this.classList.contains("overflow-y-auto")) {
      return DOMRect.fromRect({ width: 600, height: clientHeight });
    }
    return originalRect.call(this);
  };
  Object.defineProperty(globalThis, "getComputedStyle", {
    configurable: true,
    writable: true,
    value: (element: Element, pseudoElt?: string | null) => {
      const style = originalGetComputedStyle(element, pseudoElt);
      if ((element as HTMLElement).dataset.testid !== "feed-status-pill-left") return style;
      return new Proxy(style, {
        get(target, property, receiver) {
          if (property === "rowGap") return `${rowGap}px`;
          return Reflect.get(target, property, receiver);
        },
      });
    },
  });
  mockScrollTo.mockImplementation(function (this: HTMLDivElement, options: ScrollToOptions) {
    if (this.classList.contains("overflow-y-auto")) this.scrollTop = options.top ?? 0;
  });

  return {
    get contentBottom() {
      return contentBottom();
    },
    get scrollTop() {
      return clamp(scrollTop);
    },
    get scrollHeight() {
      return contentBottom() + renderedSlack();
    },
    get slack() {
      return renderedSlack();
    },
    get threadStatusFooterHeight() {
      return threadStatusFooterHeight();
    },
    growLastMessage(delta: number) {
      lastMessageHeight += delta;
    },
    /** An earlier message grows: every message after it moves down by `delta`. */
    growMessage(messageId: string, delta: number) {
      const top = positions.get(messageId)!;
      for (const [id, position] of positions) if (position > top) positions.set(id, position + delta);
    },
    setScrollTop(value: number) {
      scrollTop = clamp(value);
    },
    /** A fixed height, or one that follows what the rendered footer shows. */
    setThreadStatusFooterHeight(value: number | ((footer: Element) => number)) {
      currentThreadStatusHeight = value;
    },
    setPhysicalBottom() {
      scrollTop = contentBottom() + renderedSlack() - clientHeight;
    },
    setRealContentBottom() {
      scrollTop = contentBottom() - clientHeight;
    },
    restore() {
      HTMLElement.prototype.getBoundingClientRect = originalRect;
      Object.defineProperty(globalThis, "getComputedStyle", {
        configurable: true,
        writable: true,
        value: originalGetComputedStyle,
      });
      for (const [key, descriptor] of Object.entries(descriptors)) {
        if (descriptor) Object.defineProperty(HTMLDivElement.prototype, key, descriptor);
        else delete (HTMLDivElement.prototype as unknown as Record<string, unknown>)[key];
      }
      mockScrollTo.mockImplementation(() => undefined);
    },
  };
}

describe("thread status layout contribution measurement", () => {
  it("includes the effective gap from the previous sibling", () => {
    const parent = document.createElement("div");
    const previous = document.createElement("div");
    const footer = document.createElement("div");
    parent.append(previous, footer);
    vi.spyOn(previous, "getBoundingClientRect").mockReturnValue(DOMRect.fromRect({ y: 100, height: 20 }));
    vi.spyOn(footer, "getBoundingClientRect").mockReturnValue(DOMRect.fromRect({ y: 128, height: 24 }));

    expect(measureThreadStatusLayoutContribution(footer)).toBe(32);
  });

  it("falls back to border-box height plus computed margins", () => {
    const footer = document.createElement("div");
    footer.style.marginTop = "8px";
    footer.style.marginBottom = "4px";
    vi.spyOn(footer, "getBoundingClientRect").mockReturnValue(DOMRect.fromRect({ height: 24 }));

    expect(measureThreadStatusLayoutContribution(footer)).toBe(36);
  });
});

describe("MessageFeed activity viewport stability", () => {
  it.each([
    { threadKey: "main" as const, readingTop: 580, anchorIndex: 4, label: "manual near-bottom Main" },
    { threadKey: "q-4091" as const, readingTop: 340, anchorIndex: 2, label: "scrolled-away quest" },
  ])("keeps the exact $label anchor stable across repeated activity and idle changes", async ({
    threadKey,
    readingTop,
    anchorIndex,
  }) => {
    // The selected windows come from the production server builder and history normalizer.
    // Manual positions are not auto-following, so status-only transitions must preserve both
    // the stable message identity and its exact viewport offset.
    const sid = `activity-anchor-${threadKey}`;
    const selected = setProducerWindow(sid, threadKey);
    const anchor = selected.messages[anchorIndex]!;
    setConnectedLeaderSession(sid);
    setProducerActivity(sid, threadKey, true);
    persistLeaderViewportPosition(sid, threadKey, {
      scrollTop: readingTop,
      scrollHeight: 1_052,
      isAtBottom: false,
      anchorMessageId: anchor.id,
      anchorTurnId: anchor.id,
      anchorOffsetTop: 0,
      lastSeenContentBottom: 1_020,
    });
    const resize = installControlledResizeObserver();
    const geometry = installActivityViewportGeometry(selected.messages, 400, readingTop);

    try {
      const view = render(<MessageFeed sessionId={sid} threadKey={threadKey} />);
      await waitFor(() => expect(screen.getByText("Active here")).toBeTruthy());
      const anchorElement = document.querySelector<HTMLElement>(`[data-message-id="${anchor.id}"]`)!;
      for (const active of [false, true, false, true]) {
        setProducerActivity(sid, threadKey, active);
        view.rerender(<MessageFeed sessionId={sid} threadKey={threadKey} />);
        await waitFor(() => expect(Boolean(screen.queryByText("Active here"))).toBe(active));
        expect(geometry.scrollTop).toBe(readingTop);
        expect(anchorElement.getBoundingClientRect().top).toBe(0);
        requestThreadViewportSnapshot(sid);
        expect(readLeaderViewportPosition(sid, threadKey)?.anchorMessageId).toBe(anchor.id);
      }
    } finally {
      geometry.restore();
      resize.restore();
    }
  });

  it.each([
    { label: "the activity row by itself", stacked: false, needsInput: false },
    { label: "stacked recovery and retry rows", stacked: true, needsInput: true },
  ])("keeps a physical-bottom viewport stable with $label", async ({ stacked, needsInput }) => {
    // This models native scrollTop clamping: without a retained activity slot, idle would
    // shrink the trailing spacer by one row (and one real flex gap in the stacked case).
    const sid = `activity-physical-bottom-${stacked ? "stacked" : "single"}`;
    const selected = setProducerWindow(sid, "main");
    const last = selected.messages.at(-1)!;
    setConnectedLeaderSession(sid, stacked ? stackedStatusSessionState() : {});
    if (needsInput) setNeedsInputNotification(sid);
    setProducerActivity(sid, "main", true);
    const resize = installControlledResizeObserver();
    const geometry = installActivityViewportGeometry(selected.messages, 400, 0);

    try {
      const view = render(<MessageFeed sessionId={sid} threadKey="main" />);
      await waitFor(() => expect(screen.getByText("Active here")).toBeTruthy());
      if (stacked) {
        expect(screen.getByTestId("codex-turn-recovery-chip")).toBeTruthy();
        expect(screen.getByTestId("codex-provider-retry-chip")).toBeTruthy();
      }
      if (needsInput)
        expect(screen.getByRole("button", { name: /next item that needs attention in this session/ })).toBeTruthy();
      await waitFor(() => expect(geometry.slack).toBeGreaterThan(12));
      geometry.setPhysicalBottom();
      const scrollContainer = screen.getByTestId("message-feed-scroll-container");
      fireEvent.scroll(scrollContainer);
      const lastElement = document.querySelector<HTMLElement>(`[data-message-id="${last.id}"]`)!;
      const baseline = {
        scrollHeight: geometry.scrollHeight,
        scrollTop: geometry.scrollTop,
        anchorOffset: lastElement.getBoundingClientRect().top,
        slack: geometry.slack,
      };

      for (const active of [false, true, false, true]) {
        setProducerActivity(sid, "main", active);
        view.rerender(<MessageFeed sessionId={sid} threadKey="main" />);
        await waitFor(() => expect(Boolean(screen.queryByText("Active here"))).toBe(active));
        expect(geometry.scrollHeight).toBe(baseline.scrollHeight);
        expect(geometry.scrollTop).toBe(baseline.scrollTop);
        expect(lastElement.getBoundingClientRect().top).toBe(baseline.anchorOffset);
        expect(geometry.slack).toBe(baseline.slack);
      }
    } finally {
      geometry.restore();
      resize.restore();
    }
  });

  it("keeps activity changes neutral while late content settlement follows the real bottom", async () => {
    // A content-root ResizeObserver is the downstream path that can amplify a native clamp.
    // Growing the final producer-shaped message is intentional follow-latest movement; hiding
    // activity in the same settlement must not add another status-height delta.
    const sid = "activity-late-settlement";
    const selected = setProducerWindow(sid, "main");
    setConnectedLeaderSession(sid, stackedStatusSessionState());
    setProducerActivity(sid, "main", true);
    const resize = installControlledResizeObserver();
    const geometry = installActivityViewportGeometry(selected.messages, 400, 0);

    try {
      const view = render(<MessageFeed sessionId={sid} threadKey="main" />);
      await waitFor(() => expect(screen.getByText("Active here")).toBeTruthy());
      // At the feed's bottom the last row ends above the floating status stacks, which take the
      // whole runway here (no composer overlay).
      const room = Number(
        document.querySelector<HTMLElement>("[data-feed-end-slack]")!.dataset.feedOverlayRunwayHeight,
      );
      expect(room).toBeGreaterThan(0);
      geometry.setScrollTop(geometry.contentBottom + room - 400);
      const scrollContainer = screen.getByTestId("message-feed-scroll-container");
      fireEvent.scroll(scrollContainer);
      const baselineSlack = geometry.slack;
      const baselineTop = geometry.scrollTop;

      geometry.growLastMessage(48);
      setProducerActivity(sid, "main", false);
      view.rerender(<MessageFeed sessionId={sid} threadKey="main" />);
      await waitFor(() => expect(screen.queryByText("Active here")).toBeNull());
      expect(geometry.slack).toBe(baselineSlack);

      const contentRoot = document.querySelector<HTMLElement>("[data-feed-end-slack]")!.parentElement!;
      await act(async () => {
        expect(resize.triggerElement(contentRoot)).toBeGreaterThan(0);
      });

      expect(geometry.scrollTop).toBe(baselineTop + 48);
      expect(geometry.contentBottom + room - geometry.scrollTop - scrollContainer.clientHeight).toBe(0);
      expect(geometry.slack).toBe(baselineSlack);
    } finally {
      geometry.restore();
      resize.restore();
    }
  });

  it("turns the browser's scroll anchoring off only while the feed follows its bottom", async () => {
    // Opening the side column narrows the feed, so its text reflows. Chrome's scroll anchoring then
    // moved a feed at its bottom, and that scroll, read as the reader leaving the bottom, ended
    // following about 70 px above it. A reader scrolled up keeps anchoring, which holds their place.
    const sid = "follow-scroll-anchoring";
    const selected = setProducerWindow(sid, "main");
    setConnectedLeaderSession(sid);
    const resize = installControlledResizeObserver();
    const geometry = installActivityViewportGeometry(selected.messages, 400, 0);

    try {
      render(<MessageFeed sessionId={sid} threadKey="main" />);
      const container = screen.getByTestId("message-feed-scroll-container");
      geometry.setRealContentBottom();
      fireEvent.scroll(container);
      await waitFor(() => expect(container.style.overflowAnchor).toBe("none"));

      fireEvent.wheel(container, { deltaY: -300 });
      geometry.setScrollTop(geometry.scrollTop - 300);
      fireEvent.scroll(container);
      await waitFor(() => expect(container.style.overflowAnchor).toBe(""));
    } finally {
      geometry.restore();
      resize.restore();
    }
  });

  it("keeps a jump to the last message a reading place while the browser scrolls the feed", async () => {
    // Next opened a finished quest thread at its last answer. Centering the answer asked for more
    // than the content's end, so the browser stopped there; then content rendering above made
    // Chrome's scroll anchoring scroll the feed, still at its end. Both scroll events read as the
    // reader reaching the bottom: following started, anchoring went off, and the view drifted down
    // in steps while the thread finished loading.
    const sid = "jump-last-message-reading-place";
    const selected = setProducerWindow(sid, "main");
    setConnectedLeaderSession(sid);
    const resize = installControlledResizeObserver();
    const geometry = installActivityViewportGeometry(selected.messages, 400, 0);

    try {
      const view = render(<MessageFeed sessionId={sid} threadKey="main" />);
      const container = screen.getByTestId("message-feed-scroll-container");
      mockStoreValues.scrollToMessageId = new Map([[sid, selected.messages.at(-1)!.id]]);
      view.rerender(<MessageFeed sessionId={sid} threadKey="main" />);
      await waitFor(() => expect(container.style.overflowAnchor).toBe(""));
      expect(geometry.scrollTop).toBe(geometry.scrollHeight - 400);

      fireEvent.scroll(container);
      await act(async () => {});
      expect(container.style.overflowAnchor).toBe("");

      geometry.growMessage(selected.messages[0]!.id, 120);
      geometry.setScrollTop(geometry.scrollTop + 120);
      fireEvent.scroll(container);
      await act(async () => {});
      expect(container.style.overflowAnchor).toBe("");
    } finally {
      geometry.restore();
      resize.restore();
    }
  });

  it("keeps a restored reading place a reading place when the browser stops it at the content's end", async () => {
    // Takode's own scroll can land short of its target when the content ends sooner; the browser's
    // scroll event then reports where it stopped. That is still Takode's scroll, not the reader
    // scrolling to the bottom, so it must not start following.
    const sid = "restore-clamped-reading-place";
    const selected = setProducerWindow(sid, "main");
    const last = selected.messages.at(-1)!;
    setConnectedLeaderSession(sid);
    persistLeaderViewportPosition(sid, "main", {
      scrollTop: 5_000,
      scrollHeight: 6_000,
      isAtBottom: false,
      anchorMessageId: last.id,
      anchorTurnId: last.id,
      anchorOffsetTop: 0,
      lastSeenContentBottom: 1_020,
    });
    const resize = installControlledResizeObserver();
    const geometry = installActivityViewportGeometry(selected.messages, 400, 0);

    try {
      render(<MessageFeed sessionId={sid} threadKey="main" />);
      const container = screen.getByTestId("message-feed-scroll-container");
      await waitFor(() => expect(geometry.scrollTop).toBe(geometry.scrollHeight - 400));
      expect(container.style.overflowAnchor).toBe("");

      fireEvent.scroll(container);
      await act(async () => {});
      expect(container.style.overflowAnchor).toBe("");
    } finally {
      geometry.restore();
      resize.restore();
    }
  });

  it("keeps a following feed at its newest content when an earlier message renders late", async () => {
    // Scroll anchoring is off while the feed follows, so the follow flush alone keeps the newest
    // content in view. Content that renders late above the view (a report or quest card filling
    // in after its fetch) changes an earlier block; the flush used to align that block's bottom,
    // which sits above the view, so it never moved and the newest messages were pushed out of
    // view: a thread opened at its latest crept up to an older message by itself.
    const sid = "follow-late-render-above";
    const selected = setProducerWindow(sid, "main");
    setConnectedLeaderSession(sid);
    const resize = installControlledResizeObserver();
    const geometry = installActivityViewportGeometry(selected.messages, 400, 0);

    try {
      render(<MessageFeed sessionId={sid} threadKey="main" />);
      const container = screen.getByTestId("message-feed-scroll-container");
      const endSlack = document.querySelector<HTMLElement>("[data-feed-end-slack]")!;
      geometry.setRealContentBottom();
      fireEvent.scroll(container);
      await waitFor(() => expect(container.style.overflowAnchor).toBe("none"));
      const gapBefore = geometry.contentBottom - geometry.scrollTop;

      const earlier = document.querySelector<HTMLElement>(`[data-message-id="${selected.messages[1]!.id}"]`)!;
      expect(earlier.closest("[data-feed-block-id]")).toBeTruthy();
      geometry.growMessage(selected.messages[1]!.id, 300);
      await act(async () => {
        earlier.appendChild(document.createElement("div"));
        // Let the MutationObserver record the change before the content root's resize arrives.
        await Promise.resolve();
        expect(resize.triggerElement(endSlack.parentElement!)).toBeGreaterThan(0);
      });

      expect(geometry.contentBottom - geometry.scrollTop).toBe(gapBefore);
    } finally {
      geometry.restore();
      resize.restore();
    }
  });

  it("does not follow new content while an answer in the feed is typed above the phone's keyboard", async () => {
    // A reader who was at the bottom answers a question card there. New messages must not scroll the
    // answer box away under their typing; following resumes once the keyboard is gone.
    const sid = "follow-held-for-typing";
    const selected = setProducerWindow(sid, "main");
    setConnectedLeaderSession(sid);
    const resize = installControlledResizeObserver();
    const geometry = installActivityViewportGeometry(selected.messages, 400, 0);

    try {
      render(<MessageFeed sessionId={sid} threadKey="main" />);
      const container = screen.getByTestId("message-feed-scroll-container");
      const contentRoot = document.querySelector<HTMLElement>("[data-feed-end-slack]")!.parentElement!;
      geometry.setRealContentBottom();
      fireEvent.scroll(container);
      await waitFor(() => expect(container.style.overflowAnchor).toBe("none"));
      const gapBefore = geometry.contentBottom - geometry.scrollTop;
      const placeBefore = geometry.scrollTop;

      typingState.held = true;
      geometry.growMessage(selected.messages.at(-1)!.id, 300);
      await act(async () => {
        resize.triggerElement(contentRoot);
      });
      fireEvent.scroll(container);
      expect(geometry.scrollTop).toBe(placeBefore);

      typingState.held = false;
      geometry.growMessage(selected.messages.at(-1)!.id, 20);
      await act(async () => {
        resize.triggerElement(contentRoot);
      });
      expect(geometry.contentBottom - geometry.scrollTop).toBe(gapBefore);
    } finally {
      typingState.held = false;
      geometry.restore();
      resize.restore();
    }
  });

  it("leaves room for the floating activity pill at the bottom when it first appears", async () => {
    // A leader's "Active in q-N" pill floats over the feed's bottom edge. A feed following at its
    // bottom must move up by the pill's room when the pill first appears, so the last row (here
    // the thread status) ends above the pill instead of under it.
    const sid = "activity-pill-room";
    const selected = setProducerWindow(sid, "main");
    const last = selected.messages.at(-1)!;
    setConnectedLeaderSession(sid);
    setProducerThreadStatus(sid, makeThreadStatus("main", last.id));
    setProducerActivity(sid, "main", false);
    const resize = installControlledResizeObserver();
    const geometry = installActivityViewportGeometry(selected.messages, 400, 0);

    try {
      const view = render(<MessageFeed sessionId={sid} threadKey="main" />);
      await waitFor(() => expect(screen.getByTestId("turn-thread-status-footer")).toBeTruthy());
      const slack = document.querySelector<HTMLElement>("[data-feed-end-slack]")!;
      // No pill yet: the reader scrolls from the landing above the status rows to the content's end.
      const container = screen.getByTestId("message-feed-scroll-container");
      fireEvent.wheel(container, { deltaY: 100 });
      geometry.setRealContentBottom();
      fireEvent.scroll(container);
      const before = geometry.scrollTop;

      setProducerActivity(sid, "q-4091", true);
      view.rerender(<MessageFeed sessionId={sid} threadKey="main" />);
      await waitFor(() => expect(screen.getByText("Active in q-4091")).toBeTruthy());
      const room = Number(slack.dataset.feedOverlayRunwayHeight);
      expect(room).toBe(27 + 8);

      await waitFor(() => expect(geometry.scrollTop).toBe(before + room));
      // The content now ends `room` above the feed's bottom edge, clear of the pill's row.
      expect(geometry.contentBottom - geometry.scrollTop).toBe(400 - room);
    } finally {
      geometry.restore();
      resize.restore();
    }
  });

  it("keeps the reserved runway out of idle mobile navigation clearance", async () => {
    // The invisible activity reservation belongs only to scroll geometry. Once the actual chip
    // hides, touch navigation returns to its base offset instead of staying artificially lifted.
    const sid = "activity-mobile-clearance";
    const selected = setProducerWindow(sid, "main");
    const anchor = selected.messages[4]!;
    mediaState.touchDevice = true;
    setConnectedLeaderSession(sid);
    setProducerActivity(sid, "main", true);
    persistLeaderViewportPosition(sid, "main", {
      scrollTop: 580,
      scrollHeight: 1_052,
      isAtBottom: false,
      anchorMessageId: anchor.id,
      anchorTurnId: anchor.id,
      anchorOffsetTop: 0,
      lastSeenContentBottom: 1_020,
    });
    const resize = installControlledResizeObserver();
    const geometry = installActivityViewportGeometry(selected.messages, 400, 580);

    try {
      const view = render(<MessageFeed sessionId={sid} threadKey="main" />);
      await waitFor(() => expect(screen.getByText("Active here")).toBeTruthy());
      const navFabs = screen.getByTestId("message-feed-nav-fabs");
      await waitFor(() => expect(navFabs.style.bottom).toBe("43px"));
      const activeSlack = geometry.slack;

      setProducerActivity(sid, "main", false);
      view.rerender(<MessageFeed sessionId={sid} threadKey="main" />);
      await waitFor(() => expect(screen.queryByText("Active here")).toBeNull());

      await waitFor(() => expect(navFabs.style.bottom).toBe("12px"));
      expect(geometry.slack).toBe(activeSlack);
    } finally {
      geometry.restore();
      resize.restore();
    }
  });

  it("removes centered empty-state clearance when only the hidden reservation remains", async () => {
    // FeedStatusPill is also used over centered empty/loading states. The retained row must
    // preserve scroll runway only; it must not leave an idle empty state visibly padded.
    const sid = "activity-centered-clearance";
    setConnectedLeaderSession(sid);
    setProducerActivity(sid, "main", true);
    const resize = installControlledResizeObserver();
    const geometry = installActivityViewportGeometry(
      [{ id: "geometry-only", role: "assistant", content: "", timestamp: 1 }],
      400,
      0,
    );

    try {
      const view = render(<MessageFeed sessionId={sid} threadKey="main" />);
      await waitFor(() => expect(screen.getByText("Active here")).toBeTruthy());
      const centered = screen.getByTestId("message-feed-centered-state");
      await waitFor(() => expect(centered.style.paddingBottom).toBe("91px"));

      setProducerActivity(sid, "main", false);
      view.rerender(<MessageFeed sessionId={sid} threadKey="main" />);
      await waitFor(() => expect(screen.queryByText("Active here")).toBeNull());

      await waitFor(() => expect(centered.style.paddingBottom).toBe(""));
      expect(document.querySelector('[data-feed-activity-reservation="true"]')).toBeTruthy();
    } finally {
      geometry.restore();
      resize.restore();
    }
  });

  it.each([
    { label: "real-content bottom", position: "real" as const },
    { label: "physical bottom", position: "physical" as const },
  ])("keeps the exact viewport stable when the in-flow thread status clears at the $label", async ({ position }) => {
    // The footer is real in-flow content, unlike the activity overlay. Once measured, removing
    // it transfers exactly that contribution into trailing slack so neither native clamping nor
    // the feed's real-bottom callbacks can move the visible message content.
    const sid = `thread-status-removal-${position}`;
    const selected = setProducerWindow(sid, "main");
    const last = selected.messages.at(-1)!;
    setConnectedLeaderSession(sid);
    setProducerThreadStatus(sid, makeThreadStatus("main", last.id));
    const resize = installControlledResizeObserver();
    const geometry = installActivityViewportGeometry(selected.messages, 400, 0);

    try {
      const view = render(<MessageFeed sessionId={sid} threadKey="main" />);
      await waitFor(() => expect(screen.getByText("Waiting")).toBeTruthy());
      await waitFor(() =>
        expect(
          Number(document.querySelector<HTMLElement>("[data-feed-end-slack]")?.dataset.feedThreadStatusHeight),
        ).toBe(27),
      );
      if (position === "physical") geometry.setPhysicalBottom();
      else geometry.setRealContentBottom();
      const scrollContainer = screen.getByTestId("message-feed-scroll-container");
      fireEvent.scroll(scrollContainer);
      const lastElement = document.querySelector<HTMLElement>(`[data-message-id="${last.id}"]`)!;
      const before = {
        scrollHeight: geometry.scrollHeight,
        scrollTop: geometry.scrollTop,
        anchorTop: lastElement.getBoundingClientRect().top,
        slack: geometry.slack,
      };
      expect(geometry.threadStatusFooterHeight).toBe(27);

      setProducerThreadStatus(sid, null);
      view.rerender(<MessageFeed sessionId={sid} threadKey="main" />);
      await waitFor(() => expect(screen.queryByText("Waiting")).toBeNull());
      const slack = document.querySelector<HTMLElement>("[data-feed-end-slack]")!;

      expect(geometry.threadStatusFooterHeight).toBe(0);
      expect(Number(slack.dataset.feedThreadStatusCompensation)).toBe(27);
      expect(geometry.slack).toBe(before.slack + 27);
      expect(geometry.scrollHeight).toBe(before.scrollHeight);
      expect(geometry.scrollTop).toBe(before.scrollTop);
      expect(lastElement.getBoundingClientRect().top).toBe(before.anchorTop);
    } finally {
      geometry.restore();
      resize.restore();
    }
  });

  it.each([
    "main",
    "q-4091",
  ] as const)("keeps a manually chosen %s-thread anchor stable when the thread status clears", async (threadKey) => {
    const sid = `thread-status-manual-${threadKey}`;
    const selected = setProducerWindow(sid, threadKey);
    const anchor = selected.messages[4]!;
    const last = selected.messages.at(-1)!;
    setConnectedLeaderSession(sid);
    setProducerThreadStatus(sid, makeThreadStatus(threadKey, last.id));
    persistLeaderViewportPosition(sid, threadKey, {
      scrollTop: 580,
      scrollHeight: 1_079,
      isAtBottom: false,
      anchorMessageId: anchor.id,
      anchorTurnId: anchor.id,
      anchorOffsetTop: 0,
      lastSeenContentBottom: 1_047,
    });
    const resize = installControlledResizeObserver();
    const geometry = installActivityViewportGeometry(selected.messages, 400, 580);

    try {
      const view = render(<MessageFeed sessionId={sid} threadKey={threadKey} />);
      await waitFor(() => expect(screen.getByText("Waiting")).toBeTruthy());
      await waitFor(() =>
        expect(
          Number(document.querySelector<HTMLElement>("[data-feed-end-slack]")?.dataset.feedThreadStatusHeight),
        ).toBe(27),
      );
      const scrollContainer = screen.getByTestId("message-feed-scroll-container");
      geometry.setScrollTop(580);
      fireEvent.scroll(scrollContainer);
      const anchorElement = document.querySelector<HTMLElement>(`[data-message-id="${anchor.id}"]`)!;
      const before = {
        scrollHeight: geometry.scrollHeight,
        scrollTop: geometry.scrollTop,
        anchorTop: anchorElement.getBoundingClientRect().top,
      };

      setProducerThreadStatus(sid, null);
      view.rerender(<MessageFeed sessionId={sid} threadKey={threadKey} />);
      await waitFor(() => expect(screen.queryByText("Waiting")).toBeNull());

      expect(geometry.scrollHeight).toBe(before.scrollHeight);
      expect(geometry.scrollTop).toBe(before.scrollTop);
      expect(anchorElement.getBoundingClientRect().top).toBe(before.anchorTop);
      requestThreadViewportSnapshot(sid);
      expect(readLeaderViewportPosition(sid, threadKey)?.anchorMessageId).toBe(anchor.id);
    } finally {
      geometry.restore();
      resize.restore();
    }
  });

  it("keeps thread-status removal separate from a simultaneous activity change", async () => {
    const sid = "thread-status-combined-stability";
    const selected = setProducerWindow(sid, "main");
    const last = selected.messages.at(-1)!;
    setConnectedLeaderSession(sid);
    setProducerThreadStatus(sid, makeThreadStatus("main", last.id));
    setProducerActivity(sid, "main", true);
    const resize = installControlledResizeObserver();
    const geometry = installActivityViewportGeometry(selected.messages, 400, 0);

    try {
      const view = render(<MessageFeed sessionId={sid} threadKey="main" />);
      await waitFor(() => expect(screen.getByText("Active here")).toBeTruthy());
      expect(screen.getByText("Waiting")).toBeTruthy();
      await waitFor(() =>
        expect(
          Number(document.querySelector<HTMLElement>("[data-feed-end-slack]")?.dataset.feedThreadStatusHeight),
        ).toBe(27),
      );
      geometry.setPhysicalBottom();
      const lastElement = document.querySelector<HTMLElement>(`[data-message-id="${last.id}"]`)!;
      const before = {
        scrollHeight: geometry.scrollHeight,
        scrollTop: geometry.scrollTop,
        anchorTop: lastElement.getBoundingClientRect().top,
        slack: geometry.slack,
      };

      setProducerThreadStatus(sid, null);
      view.rerender(<MessageFeed sessionId={sid} threadKey="main" />);
      await waitFor(() => expect(screen.queryByText("Waiting")).toBeNull());
      const slack = document.querySelector<HTMLElement>("[data-feed-end-slack]")!;

      expect(screen.getByText("Active here")).toBeTruthy();
      expect(Number(slack.dataset.feedOverlayRunwayHeight)).toBe(before.slack);
      expect(Number(slack.dataset.feedThreadStatusCompensation)).toBe(27);
      expect(geometry.slack).toBe(before.slack + 27);
      expect(geometry.scrollHeight).toBe(before.scrollHeight);
      expect(geometry.scrollTop).toBe(before.scrollTop);
      expect(lastElement.getBoundingClientRect().top).toBe(before.anchorTop);

      setProducerActivity(sid, "main", false);
      view.rerender(<MessageFeed sessionId={sid} threadKey="main" />);
      await waitFor(() => expect(screen.queryByText("Active here")).toBeNull());

      expect(Number(slack.dataset.feedOverlayRunwayHeight)).toBe(before.slack);
      expect(Number(slack.dataset.feedThreadStatusCompensation)).toBe(27);
      expect(geometry.scrollHeight).toBe(before.scrollHeight);
      expect(geometry.scrollTop).toBe(before.scrollTop);
      expect(lastElement.getBoundingClientRect().top).toBe(before.anchorTop);

      setProducerThreadStatus(
        sid,
        makeThreadStatus("main", last.id, {
          kind: "waiting",
          label: "Thread Waiting",
          summary: "new status after activity settles",
          updatedAt: 1_700_000_000_100,
        }),
      );
      view.rerender(<MessageFeed sessionId={sid} threadKey="main" />);
      await waitFor(() => expect(screen.getByText("Waiting")).toBeTruthy());
      await waitFor(() => expect(Number(slack.dataset.feedThreadStatusCompensation)).toBe(0));

      expect(geometry.scrollHeight).toBe(before.scrollHeight);
      expect(geometry.scrollTop).toBe(before.scrollTop);
      expect(lastElement.getBoundingClientRect().top).toBe(before.anchorTop);
    } finally {
      geometry.restore();
      resize.restore();
    }
  });

  it("intentionally follows the first thread-status appearance at the real bottom", async () => {
    // A newly visible status is new in-flow content, so a user already following latest should
    // advance enough to reveal it. Only a later removal or shrink receives compensation.
    const sid = "thread-status-first-appearance";
    const selected = setProducerWindow(sid, "main");
    const last = selected.messages.at(-1)!;
    setConnectedLeaderSession(sid);
    setProducerThreadStatus(sid, null);
    const resize = installControlledResizeObserver();
    const geometry = installActivityViewportGeometry(selected.messages, 400, 0);

    try {
      const view = render(<MessageFeed sessionId={sid} threadKey="main" />);
      geometry.setRealContentBottom();
      const scrollContainer = screen.getByTestId("message-feed-scroll-container");
      fireEvent.scroll(scrollContainer);
      const lastElement = document.querySelector<HTMLElement>(`[data-message-id="${last.id}"]`)!;
      const before = {
        scrollHeight: geometry.scrollHeight,
        scrollTop: geometry.scrollTop,
        anchorTop: lastElement.getBoundingClientRect().top,
      };

      setProducerThreadStatus(sid, makeThreadStatus("main", last.id));
      view.rerender(<MessageFeed sessionId={sid} threadKey="main" />);
      await waitFor(() => expect(screen.getByText("Waiting")).toBeTruthy());

      expect(geometry.scrollHeight).toBe(before.scrollHeight + 27);
      expect(geometry.scrollTop).toBe(before.scrollTop + 27);
      expect(lastElement.getBoundingClientRect().top).toBe(before.anchorTop - 27);
      expect(
        Number(document.querySelector<HTMLElement>("[data-feed-end-slack]")?.dataset.feedThreadStatusCompensation),
      ).toBe(0);
    } finally {
      geometry.restore();
      resize.restore();
    }
  });

  it("keeps a physical-bottom anchor stable when a wrapping thread status becomes shorter", async () => {
    // The production measurement is dynamic rather than a fixed 27px assumption. This models a
    // wrapped mobile status becoming a compact desktop-sized status without shrinking the range.
    const sid = "thread-status-variable-height";
    const selected = setProducerWindow(sid, "main");
    const last = selected.messages.at(-1)!;
    setConnectedLeaderSession(sid);
    setProducerThreadStatus(
      sid,
      makeThreadStatus("main", last.id, {
        summary: "A longer status summary that wraps onto additional lines in a narrow viewport",
      }),
    );
    const resize = installControlledResizeObserver();
    const geometry = installActivityViewportGeometry(selected.messages, 400, 0);
    // As in a browser, the footer's height follows the status it shows. Shrinking the modeled
    // footer before the short status rendered let an effect still pending from an earlier commit
    // (the message navigator's) read the shorter footer early and clamp scrollTop, which a
    // browser can't do (a CI failure).
    geometry.setThreadStatusFooterHeight((footer) => (footer.textContent?.includes("short status") ? 27 : 55));

    try {
      const view = render(<MessageFeed sessionId={sid} threadKey="main" />);
      await waitFor(() => expect(screen.getByText("Waiting")).toBeTruthy());
      await waitFor(() =>
        expect(
          Number(document.querySelector<HTMLElement>("[data-feed-end-slack]")?.dataset.feedThreadStatusHeight),
        ).toBe(55),
      );
      geometry.setPhysicalBottom();
      const lastElement = document.querySelector<HTMLElement>(`[data-message-id="${last.id}"]`)!;
      const before = {
        scrollHeight: geometry.scrollHeight,
        scrollTop: geometry.scrollTop,
        anchorTop: lastElement.getBoundingClientRect().top,
      };

      setProducerThreadStatus(
        sid,
        makeThreadStatus("main", last.id, {
          kind: "waiting",
          label: "Thread Waiting",
          summary: "short status",
          updatedAt: 1_700_000_000_100,
        }),
      );
      view.rerender(<MessageFeed sessionId={sid} threadKey="main" />);
      await waitFor(() => expect(screen.getByText("Waiting")).toBeTruthy());
      await waitFor(() =>
        expect(
          Number(document.querySelector<HTMLElement>("[data-feed-end-slack]")?.dataset.feedThreadStatusCompensation),
        ).toBe(28),
      );

      expect(geometry.scrollHeight).toBe(before.scrollHeight);
      expect(geometry.scrollTop).toBe(before.scrollTop);
      expect(lastElement.getBoundingClientRect().top).toBe(before.anchorTop);
    } finally {
      geometry.restore();
      resize.restore();
    }
  });

  it.each([
    { label: "slow upward steps too small to count as scrolling up", flickUp: 0 },
    { label: "a flick up followed by a small drift back down", flickUp: 60 },
  ])("keeps a reading position just above a ticking worker preview after $label", async ({ flickUp }) => {
    // The waiting worker preview sits in the last turn's status footer, and its turn timer
    // changes that turn's DOM every second. A reader who left the real bottom, even by a few
    // pixels, must stay put; before the fix any scroll within 120px of the bottom that was not
    // a >4px upward step re-armed following, so each tick pulled the view back down.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    const sid = `worker-preview-reading-${flickUp}`;
    const selected = setProducerWindow(sid, "q-4091");
    const last = selected.messages.at(-1)!;
    setConnectedLeaderSession(sid);
    setProducerThreadStatus(sid, makeThreadStatus("q-4091", last.id));
    setWaitingWorker(sid, "q-4091", Date.now() - 73_000);
    const resize = installControlledResizeObserver();
    const geometry = installActivityViewportGeometry(selected.messages, 400, 0);
    geometry.setThreadStatusFooterHeight(170);

    try {
      render(<MessageFeed sessionId={sid} threadKey="q-4091" />);
      await waitFor(() =>
        expect(screen.getByTestId("waiting-worker-preview-turn-time").textContent).toContain("1m 13s"),
      );
      const scrollContainer = screen.getByTestId("message-feed-scroll-container");
      // Opening at the latest lands above the worker preview and holds that spot until the reader
      // scrolls; a wheel is the reader taking over before moving to the physical bottom.
      fireEvent.wheel(scrollContainer, { deltaY: 40 });
      geometry.setPhysicalBottom();
      fireEvent.scroll(scrollContainer);

      // Leave the trailing slack so the preview's bottom edge is 30px below the viewport.
      const readingTop = geometry.contentBottom - 400 - 30;
      if (flickUp > 0) {
        geometry.setScrollTop(readingTop - flickUp);
        fireEvent.scroll(scrollContainer);
        geometry.setScrollTop(readingTop - flickUp + 2);
        fireEvent.scroll(scrollContainer);
      } else {
        while (geometry.scrollTop > readingTop) {
          geometry.setScrollTop(Math.max(readingTop, geometry.scrollTop - 3));
          fireEvent.scroll(scrollContainer);
        }
      }
      const before = geometry.scrollTop;

      for (const elapsed of ["1m 14s", "1m 15s"]) {
        act(() => vi.advanceTimersByTime(1_000));
        expect(screen.getByTestId("waiting-worker-preview-turn-time").textContent).toContain(elapsed);
        expect(geometry.scrollTop).toBe(before);
      }

      // A taller preview (for example a wrapping line) must not pull the reader down either.
      geometry.setThreadStatusFooterHeight(200);
      resize.triggerElement(screen.getByTestId("message-feed-scroll-container").firstElementChild!);
      expect(geometry.scrollTop).toBe(before);
      expect(screen.getByLabelText("Go to bottom")).toBeTruthy();
    } finally {
      vi.useRealTimers();
      geometry.restore();
      resize.restore();
    }
  });

  it("remeasures the same status after hidden-to-visible re-entry", async () => {
    const sid = "thread-status-reentry-height";
    const selected = setProducerWindow(sid, "main");
    const last = selected.messages.at(-1)!;
    const status = makeThreadStatus("main", last.id, {
      summary: "the same status object is deliberately reused after being hidden",
    });
    setConnectedLeaderSession(sid);
    setProducerThreadStatus(sid, status);
    const resize = installControlledResizeObserver();
    const geometry = installActivityViewportGeometry(selected.messages, 400, 0);
    geometry.setThreadStatusFooterHeight(55);

    try {
      const view = render(<MessageFeed sessionId={sid} threadKey="main" />);
      await waitFor(() => expect(screen.getByText("Waiting")).toBeTruthy());
      await waitFor(() =>
        expect(
          Number(document.querySelector<HTMLElement>("[data-feed-end-slack]")?.dataset.feedThreadStatusHeight),
        ).toBe(55),
      );
      geometry.setPhysicalBottom();
      const lastElement = document.querySelector<HTMLElement>(`[data-message-id="${last.id}"]`)!;

      setProducerThreadStatus(sid, null);
      view.rerender(<MessageFeed sessionId={sid} threadKey="main" />);
      await waitFor(() => expect(screen.queryByText("Waiting")).toBeNull());
      const hidden = {
        scrollHeight: geometry.scrollHeight,
        scrollTop: geometry.scrollTop,
        anchorTop: lastElement.getBoundingClientRect().top,
      };

      geometry.setThreadStatusFooterHeight(27);
      setProducerThreadStatus(sid, status);
      view.rerender(<MessageFeed sessionId={sid} threadKey="main" />);
      await waitFor(() => expect(screen.getByText("Waiting")).toBeTruthy());
      await waitFor(() =>
        expect(
          Number(document.querySelector<HTMLElement>("[data-feed-end-slack]")?.dataset.feedThreadStatusCompensation),
        ).toBe(28),
      );

      expect(geometry.scrollHeight).toBe(hidden.scrollHeight);
      expect(geometry.scrollTop).toBe(hidden.scrollTop);
      expect(lastElement.getBoundingClientRect().top).toBe(hidden.anchorTop);
    } finally {
      geometry.restore();
      resize.restore();
    }
  });

  it("keeps status high-water isolated per Main and quest viewport scope", async () => {
    const sid = "thread-status-scope-isolation";
    const main = setProducerWindow(sid, "main");
    const last = main.messages.at(-1)!;
    setConnectedLeaderSession(sid);
    setProducerThreadStatus(sid, makeThreadStatus("main", last.id));
    const resize = installControlledResizeObserver();
    const geometry = installActivityViewportGeometry(main.messages, 400, 0);

    try {
      const view = render(<MessageFeed sessionId={sid} threadKey="main" />);
      await waitFor(() => expect(screen.getByText("Waiting")).toBeTruthy());
      const scrollContainer = screen.getByTestId("message-feed-scroll-container");
      geometry.setScrollTop(400);
      fireEvent.scroll(scrollContainer);
      setProducerThreadStatus(sid, null);
      view.rerender(<MessageFeed sessionId={sid} threadKey="main" />);
      await waitFor(() =>
        expect(
          Number(document.querySelector<HTMLElement>("[data-feed-end-slack]")?.dataset.feedThreadStatusCompensation),
        ).toBe(27),
      );

      setProducerWindow(sid, "q-4091");
      view.rerender(<MessageFeed sessionId={sid} threadKey="q-4091" />);
      await waitFor(() =>
        expect(
          Number(document.querySelector<HTMLElement>("[data-feed-end-slack]")?.dataset.feedThreadStatusCompensation),
        ).toBe(0),
      );

      setProducerWindow(sid, "main");
      view.rerender(<MessageFeed sessionId={sid} threadKey="main" />);
      await waitFor(() =>
        expect(
          Number(document.querySelector<HTMLElement>("[data-feed-end-slack]")?.dataset.feedThreadStatusCompensation),
        ).toBe(27),
      );
    } finally {
      geometry.restore();
      resize.restore();
    }
  });

  it("invalidates a still-visible Main status measurement after visiting another thread", async () => {
    const sid = "thread-status-scope-reentry";
    const main = setProducerWindow(sid, "main");
    const last = main.messages.at(-1)!;
    const status = makeThreadStatus("main", last.id, {
      summary: "the same projected status remains authoritative while another thread is selected",
    });
    setConnectedLeaderSession(sid);
    setProducerThreadStatus(sid, status);
    const resize = installControlledResizeObserver();
    const geometry = installActivityViewportGeometry(main.messages, 400, 0);
    geometry.setThreadStatusFooterHeight(55);

    try {
      const view = render(<MessageFeed sessionId={sid} threadKey="main" />);
      await waitFor(() => expect(screen.getByText("Waiting")).toBeTruthy());
      await waitFor(() =>
        expect(
          Number(document.querySelector<HTMLElement>("[data-feed-end-slack]")?.dataset.feedThreadStatusHeight),
        ).toBe(55),
      );
      const scrollContainer = screen.getByTestId("message-feed-scroll-container");
      geometry.setScrollTop(400);
      fireEvent.wheel(scrollContainer, { deltaY: -40 });
      fireEvent.scroll(scrollContainer);
      requestThreadViewportSnapshot(sid);
      const saved = readLeaderViewportPosition(sid, "main")!;
      expect(saved.isAtBottom).toBe(false);
      expect(saved.anchorMessageId).toBeTruthy();
      const beforeScrollHeight = geometry.scrollHeight;

      setProducerWindow(sid, "q-4091");
      view.rerender(<MessageFeed sessionId={sid} threadKey="q-4091" />);
      await waitFor(() => expect(screen.queryByText("Waiting")).toBeNull());

      geometry.setThreadStatusFooterHeight(27);
      setProducerWindow(sid, "main");
      view.rerender(<MessageFeed sessionId={sid} threadKey="main" />);
      await waitFor(() => expect(screen.getByText("Waiting")).toBeTruthy());
      await waitFor(() =>
        expect(
          Number(document.querySelector<HTMLElement>("[data-feed-end-slack]")?.dataset.feedThreadStatusCompensation),
        ).toBe(28),
      );

      expect(geometry.scrollHeight).toBe(beforeScrollHeight);
      expect(Number(document.querySelector<HTMLElement>("[data-feed-end-slack]")?.dataset.feedThreadStatusHeight)).toBe(
        27,
      );
    } finally {
      geometry.restore();
      resize.restore();
    }
  });

  it("refreshes latest-content bookkeeping after compensated status removal", async () => {
    const sid = "thread-status-latest-bookkeeping";
    const selected = setProducerWindow(sid, "main");
    const anchor = selected.messages[4]!;
    const last = selected.messages.at(-1)!;
    setConnectedLeaderSession(sid);
    setProducerThreadStatus(sid, makeThreadStatus("main", last.id));
    persistLeaderViewportPosition(sid, "main", {
      scrollTop: 400,
      scrollHeight: 1_079,
      isAtBottom: false,
      anchorMessageId: anchor.id,
      anchorTurnId: anchor.id,
      anchorOffsetTop: 180,
      lastSeenContentBottom: 1_047,
    });
    const resize = installControlledResizeObserver();
    const geometry = installActivityViewportGeometry(selected.messages, 400, 400);

    try {
      const view = render(<MessageFeed sessionId={sid} threadKey="main" />);
      await waitFor(() => expect(screen.getByText("Waiting")).toBeTruthy());
      setProducerThreadStatus(sid, null);
      view.rerender(<MessageFeed sessionId={sid} threadKey="main" />);
      await waitFor(() => expect(screen.queryByText("Waiting")).toBeNull());

      const contentRoot = document.querySelector<HTMLElement>("[data-feed-content-root]")!;
      const grow = () =>
        act(async () => {
          geometry.growLastMessage(20);
          expect(resize.triggerElement(contentRoot)).toBeGreaterThan(0);
        });
      // Messages already there growing (a report or an image that finished loading) is nothing new.
      await grow();
      expect(screen.queryByText("New content below")).toBeNull();

      // The leader wrote more.
      const longer = [...selected.messages.slice(0, -1), { ...last, content: `${last.content} And more.` }];
      mockStoreValues.threadWindowMessages = new Map([[sid, new Map([["main", longer]])]]);
      view.rerender(<MessageFeed sessionId={sid} threadKey="main" />);
      await grow();
      await waitFor(() => expect(screen.getByText("New content below")).toBeTruthy());
      expect(geometry.scrollTop).toBe(400);
    } finally {
      geometry.restore();
      resize.restore();
    }
  });

  it("keeps the screenshot-shaped right needs-input state stable as activity hides", async () => {
    // With one equal-height row on each side, max(left, right) already stays constant. This
    // negative control prevents overstating the single-row clamp as proof of the exact screenshot.
    const sid = "activity-screenshot-negative-control";
    const selected = setProducerWindow(sid, "main");
    const last = selected.messages.at(-1)!;
    setConnectedLeaderSession(sid);
    setNeedsInputNotification(sid);
    setProducerActivity(sid, "main", true);
    const resize = installControlledResizeObserver();
    const geometry = installActivityViewportGeometry(selected.messages, 400, 0);
    // The attention chip floats at the bottom right only on phones (desktop puts it at the top).
    const originalInnerWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 430 });

    try {
      const view = render(<MessageFeed sessionId={sid} threadKey="main" />);
      await waitFor(() => expect(screen.getByText("Active here")).toBeTruthy());
      expect(
        within(screen.getByTestId("feed-status-pill-right")).getByRole("button", {
          name: /next item that needs attention in this session/,
        }),
      ).toBeTruthy();
      geometry.setPhysicalBottom();
      const lastElement = document.querySelector<HTMLElement>(`[data-message-id="${last.id}"]`)!;
      const baseline = {
        scrollHeight: geometry.scrollHeight,
        scrollTop: geometry.scrollTop,
        anchorOffset: lastElement.getBoundingClientRect().top,
      };

      setProducerActivity(sid, "main", false);
      view.rerender(<MessageFeed sessionId={sid} threadKey="main" />);
      await waitFor(() => expect(screen.queryByText("Active here")).toBeNull());

      expect(screen.getByRole("button", { name: /next item that needs attention in this session/ })).toBeTruthy();
      expect(geometry.scrollHeight).toBe(baseline.scrollHeight);
      expect(geometry.scrollTop).toBe(baseline.scrollTop);
      expect(lastElement.getBoundingClientRect().top).toBe(baseline.anchorOffset);
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalInnerWidth });
      geometry.restore();
      resize.restore();
    }
  });

  it("floats the session attention chip at the bottom right on desktop and phones alike", () => {
    // Jiayi moved desktop's chip from the feed's top right to the lower right, as on phones. Only
    // one chip ever shows, and the top controls never hold it.
    const sid = "attention-chip-placement";
    setProducerWindow(sid, "main");
    setConnectedLeaderSession(sid);
    setNeedsInputNotification(sid);
    const originalInnerWidth = window.innerWidth;
    const chipName = /next item that needs attention in this session/;

    try {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
      const view = render(<MessageFeed sessionId={sid} threadKey="main" />);
      expect(screen.getAllByRole("button", { name: chipName })).toHaveLength(1);
      expect(within(screen.getByTestId("feed-status-pill-right")).getByRole("button", { name: chipName })).toBeTruthy();
      expect(screen.queryByTestId("message-feed-top-controls")).toBeNull();

      Object.defineProperty(window, "innerWidth", { configurable: true, value: 430 });
      act(() => window.dispatchEvent(new Event("resize")));
      view.rerender(<MessageFeed sessionId={sid} threadKey="main" />);
      expect(screen.getAllByRole("button", { name: chipName })).toHaveLength(1);
      expect(within(screen.getByTestId("feed-status-pill-right")).getByRole("button", { name: chipName })).toBeTruthy();
      expect(screen.queryByTestId("message-feed-top-controls")).toBeNull();
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalInnerWidth });
    }
  });
});

describe("composer overlay scroll reachability", () => {
  it.each([
    "main",
    "q-4091",
  ] as const)("adds manual range without moving the %s feed through toggles", async (threadKey) => {
    // Use producer-authored windows and browser-like clamping, not a front-end-only
    // spacer assertion: removing used clearance must not move the final passage.
    const sid = `composer-scroll-${threadKey}`;
    const selected = setProducerWindow(sid, threadKey);
    setConnectedLeaderSession(sid);
    const resize = installControlledResizeObserver();
    const geometry = installActivityViewportGeometry(selected.messages, 400, 0);
    let composerHeight = 70;
    const offsetHeight = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.dataset.testid === "composer-minimizer") return composerHeight;
      return this.classList.contains("composer-dock") ? 70 : 0;
    });
    const fixture = (expanded: boolean, route = threadKey) => (
      <ComposerFeedLayout>
        <MessageFeed sessionId={sid} threadKey={route} />
        <ComposerMinimizer destination={`${sid}:${route}`} expanded={expanded} onExpandedChange={() => {}} overlay>
          <textarea defaultValue="Keep the complete draft" />
        </ComposerMinimizer>
      </ComposerFeedLayout>
    );
    const view = render(fixture(false));
    try {
      const container = screen.getByTestId("message-feed-scroll-container");
      const boundary = screen.getByTestId("composer-minimizer");
      const contentRoot = container.querySelector<HTMLElement>("[data-feed-content-root]")!;
      geometry.setRealContentBottom();
      fireEvent.scroll(container);
      const baselineTop = geometry.scrollTop;
      const baselineRange = geometry.scrollHeight;
      const textarea = screen.getByRole("textbox");
      composerHeight = 310;
      view.rerender(fixture(true));
      act(() => resize.triggerElement(boundary));
      act(() => resize.triggerElement(contentRoot));
      expect(geometry.scrollHeight).toBeGreaterThan(baselineRange + 200);
      expect(geometry.scrollTop).toBe(baselineTop);
      expect(screen.queryByText("New content below")).toBeNull();

      // Only the wheel gesture moves the viewport into the newly available range.
      fireEvent.wheel(container, { deltaY: 500 });
      geometry.setPhysicalBottom();
      fireEvent.scroll(container);
      const manuallyScrolledTop = geometry.scrollTop;
      expect(manuallyScrolledTop).toBeGreaterThan(baselineTop + 200);
      const last = document.querySelector<HTMLElement>(`[data-message-id="${selected.messages.at(-1)!.id}"]`)!;
      expect(last.getBoundingClientRect().bottom).toBeLessThanOrEqual(400 - (310 - 70));
      const lastTop = last.getBoundingClientRect().top;

      for (const height of [70, 310, 70, 170]) {
        composerHeight = height;
        view.rerender(fixture(height > 70));
        act(() => resize.triggerElement(boundary));
        act(() => resize.triggerElement(contentRoot));
        expect(geometry.scrollTop).toBe(manuallyScrolledTop);
        expect(last.getBoundingClientRect().top).toBe(lastTop);
        expect(screen.getByRole("textbox")).toBe(textarea);
        expect((textarea as HTMLTextAreaElement).value).toBe("Keep the complete draft");
        expect(screen.queryByText("New content below")).toBeNull();
      }
      composerHeight = 390;
      act(() => resize.triggerElement(boundary));
      act(() => resize.triggerElement(contentRoot));
      expect(geometry.slack).toBe(320);
      expect(geometry.scrollTop).toBe(manuallyScrolledTop);

      // Clearance is view-local: another destination starts with its own measurement.
      composerHeight = 70;
      act(() => resize.triggerElement(boundary));
      const otherThread = threadKey === "main" ? "q-4091" : "main";
      setProducerWindow(sid, otherThread);
      view.rerender(fixture(false, otherThread));
      expect(geometry.slack).toBe(12);
    } finally {
      view.unmount();
      offsetHeight.mockRestore();
      geometry.restore();
      resize.restore();
    }
  });

  it("keeps the floating chips visible above an expanded desktop composer", async () => {
    // Desktop expansion covers the feed's bottom edge instead of resizing it. The
    // timer chip (and the other floating chips) sat at that edge and disappeared
    // under the composer, though the session still had a scheduled timer.
    const sid = "composer-lift";
    const selected = setProducerWindow(sid, "q-4091");
    setConnectedLeaderSession(sid);
    mockStoreValues.sessionTimers = new Map([
      [
        sid,
        [
          {
            id: "t4",
            sessionId: sid,
            threadKey: "q-4091",
            title: "Recheck the relay",
            description: "",
            type: "delay",
            originalSpec: "152h",
            // Half an hour past 13h: the chip rounds down to whole hours, so a fixture due in exactly
            // 13h showed "in 12h" when rendering took over a second on a loaded machine.
            nextFireAt: Date.now() + 13.5 * 3_600_000,
            createdAt: Date.now() - 139 * 3_600_000,
            fireCount: 0,
          },
        ],
      ],
    ]);
    const resize = installControlledResizeObserver();
    const geometry = installActivityViewportGeometry(selected.messages, 400, 0);
    let composerHeight = 70;
    const offsetHeight = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.dataset.testid === "composer-minimizer") return composerHeight;
      return this.classList.contains("composer-dock") ? 70 : 0;
    });
    const fixture = (expanded: boolean) => (
      <ComposerFeedLayout>
        <MessageFeed sessionId={sid} threadKey="q-4091" />
        <ComposerMinimizer destination={`${sid}:q-4091`} expanded={expanded} onExpandedChange={() => {}} overlay>
          <textarea defaultValue="" />
        </ComposerMinimizer>
      </ComposerFeedLayout>
    );
    const view = render(fixture(false));
    try {
      const boundary = screen.getByTestId("composer-minimizer");
      const right = screen.getByTestId("feed-status-pill-right");
      const left = screen.getByTestId("feed-status-pill-left");
      expect(right.textContent).toContain("in 13h");
      expect(right.style.transform).toBe("");

      composerHeight = 310;
      view.rerender(fixture(true));
      act(() => resize.triggerElement(boundary));
      expect(right.style.transform).toBe("translateY(-240px)");
      expect(left.style.transform).toBe("translateY(-240px)");
      // The lifted chip row stacks on the composer, so the scroll runway covers both.
      await waitFor(() => expect(geometry.slack).toBe(240 + 27 + 8));

      composerHeight = 70;
      view.rerender(fixture(false));
      act(() => resize.triggerElement(boundary));
      expect(right.style.transform).toBe("");
      expect(left.style.transform).toBe("");
    } finally {
      view.unmount();
      offsetHeight.mockRestore();
      geometry.restore();
      resize.restore();
    }
  });
});
