// @vitest-environment jsdom
import { renderExpandedComposer as render } from "./composer-test-utils.js";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Profiler } from "react";
import { screen, fireEvent, createEvent, waitFor, act, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SessionState } from "../../server/session-types.js";
import type { VoiceTranscriptionResult } from "../api.js";
import type { ChatMessage, QuestmasterTask, SdkSessionInfo } from "../types.js";

// Polyfill scrollIntoView for jsdom
Element.prototype.scrollIntoView = vi.fn();

const mediaState = {
  touchDevice: false,
};

// Polyfill matchMedia for jsdom. Touch capability remains query-driven; layout
// width is controlled via window.innerWidth because the composer now uses
// zoom-adjusted viewport width instead of a raw media query.
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: vi.fn().mockImplementation((query: string) => ({
    matches: query === "(hover: none) and (pointer: coarse)" ? mediaState.touchDevice : false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
});

const mockSendToSession = vi.fn().mockReturnValue(true);
const mockTranscribe = vi
  .fn()
  .mockResolvedValue({ mode: "dictation", text: "transcribed text", backend: "openai", enhanced: false });
const mockGetBackendModels = vi.fn().mockResolvedValue([]);
const mockGetSettings = vi.fn().mockResolvedValue({ claudeDefaultModel: "" });
const mockUpdateSettings = vi.fn().mockResolvedValue({});
const mockRefreshSessionSkills = vi.fn().mockResolvedValue({ ok: true, skills: [] });
const mockPrepareUserMessageImages = vi.fn();
const mockDeletePreparedUserMessageImage = vi.fn().mockResolvedValue({ ok: true });

// Build a controllable mock store state
let mockStoreState: Record<string, unknown> = {};

vi.mock("../ws.js", () => ({
  sendToSession: (...args: unknown[]) => mockSendToSession(...args),
}));

vi.mock("../api.js", () => ({
  api: {
    gitPull: vi.fn().mockResolvedValue({ success: true, output: "", git_ahead: 0, git_behind: 0 }),
    getBackendModels: (...args: unknown[]) => mockGetBackendModels(...args),
    getSettings: (...args: unknown[]) => mockGetSettings(...args),
    updateSettings: (...args: unknown[]) => mockUpdateSettings(...args),
    refreshSessionSkills: (...args: unknown[]) => mockRefreshSessionSkills(...args),
    prepareUserMessageImages: (...args: unknown[]) => mockPrepareUserMessageImages(...args),
    deletePreparedUserMessageImage: (...args: unknown[]) => mockDeletePreparedUserMessageImage(...args),
    transcribe: (...args: unknown[]) => mockTranscribe(...args),
  },
}));

const mockVoiceState = {
  isSupportedOverride: null as boolean | null,
  isRecordingOverride: null as boolean | null,
  isPreparingOverride: null as boolean | null,
  isTranscribingOverride: null as boolean | null,
  unsupportedReasonOverride: null as
    | "insecure-context"
    | "missing-media-devices"
    | "missing-media-recorder"
    | "unsupported-environment"
    | null,
  unsupportedMessageOverride: null as string | null,
  onAudioReady: null as ((blob: Blob) => void | Promise<void>) | null,
  warmMicrophone: vi.fn(),
  toggleRecording: vi.fn(),
  cancelRecording: vi.fn(),
};

vi.mock("../hooks/useVoiceInput.js", async () => {
  const React = await import("react");
  return {
    useVoiceInput: (options: { onAudioReady?: (blob: Blob) => void | Promise<void> } = {}) => {
      mockVoiceState.onAudioReady = options.onAudioReady ?? null;
      const isSupported = mockVoiceState.isSupportedOverride ?? window.isSecureContext !== false;
      const unsupportedReason = isSupported
        ? null
        : (mockVoiceState.unsupportedReasonOverride ??
          (window.isSecureContext === false ? "insecure-context" : "unsupported-environment"));
      const unsupportedMessage = isSupported
        ? null
        : (mockVoiceState.unsupportedMessageOverride ??
          (unsupportedReason === "insecure-context"
            ? "Voice input requires HTTPS or localhost in this browser."
            : "Voice input is unavailable."));
      // Use real React state so onAudioReady can drive re-renders for error/isTranscribing
      const [error, setError] = React.useState<string | null>(null);
      const [isTranscribing, setIsTranscribing] = React.useState(false);
      const [transcriptionPhase, setTranscriptionPhase] = React.useState<string | null>(null);
      const resolvedIsRecording = mockVoiceState.isRecordingOverride ?? false;
      const resolvedIsPreparing = mockVoiceState.isPreparingOverride ?? false;
      const resolvedIsTranscribing = mockVoiceState.isTranscribingOverride ?? isTranscribing;
      return {
        isRecording: resolvedIsRecording,
        isPreparing: resolvedIsPreparing,
        isSupported,
        unsupportedReason,
        unsupportedMessage,
        isTranscribing: resolvedIsTranscribing,
        transcriptionPhase,
        error,
        volumeLevel: 0,
        setIsTranscribing,
        setTranscriptionPhase,
        setError,
        startRecording: vi.fn(),
        stopRecording: vi.fn(),
        toggleRecording: mockVoiceState.toggleRecording.mockImplementation(() =>
          options.onAudioReady?.(new Blob(["voice"], { type: "audio/webm" })),
        ),
        cancelRecording: mockVoiceState.cancelRecording,
        warmMicrophone: mockVoiceState.warmMicrophone,
      };
    },
  };
});

// Mock useStore as a function that takes a selector
const mockAppendMessage = vi.fn();
const mockUpdateSession = vi.fn();
const mockSetPreviousPermissionMode = vi.fn();
const mockSetSessionPreview = vi.fn();
const mockSetAskPermission = vi.fn();
const mockRequestBottomAlignOnNextUserMessage = vi.fn();

// Shared listener set for mock store reactivity
const mockStoreListeners = new Set<{
  getSelected: () => unknown;
  lastSelectedRef: { current: unknown };
  notify: () => void;
}>();
function notifyMockStore() {
  mockStoreListeners.forEach((listener) => {
    const nextSelected = listener.getSelected();
    if (!Object.is(nextSelected, listener.lastSelectedRef.current)) {
      listener.lastSelectedRef.current = nextSelected;
      listener.notify();
    }
  });
}

vi.mock("../store.js", async () => {
  const React = await import("react");
  // Create a mock store function that acts like zustand's useStore with subscribe support
  const useStore: any = (selector: (state: Record<string, unknown>) => unknown) => {
    const selectorRef = React.useRef(selector);
    selectorRef.current = selector;
    const selected = selector(mockStoreState);
    const lastSelectedRef = React.useRef(selected);
    lastSelectedRef.current = selected;
    const [, forceUpdate] = React.useReducer((c: number) => c + 1, 0);
    React.useEffect(() => {
      const listener = {
        getSelected: () => selectorRef.current(mockStoreState),
        lastSelectedRef,
        notify: forceUpdate,
      };
      mockStoreListeners.add(listener);
      return () => {
        mockStoreListeners.delete(listener);
      };
    }, []);
    return selected;
  };
  // Add getState for imperative access (used by Composer for clearComposerDraft etc.)
  useStore.getState = () => mockStoreState;
  return { useStore };
});

import { Composer } from "./Composer.js";

function makeSession(overrides: Partial<SessionState> = {}): SessionState {
  return {
    session_id: "s1",
    model: "claude-sonnet-4-5-20250929",
    cwd: "/test",
    tools: [],
    permissionMode: "acceptEdits",
    claude_code_version: "1.0",
    mcp_servers: [],
    agents: [],
    slash_commands: [],
    skills: [],
    total_cost_usd: 0,
    num_turns: 0,
    context_used_percent: 0,
    is_compacting: false,
    git_branch: "",
    is_worktree: false,
    is_containerized: false,
    repo_root: "",
    git_ahead: 0,
    git_behind: 0,
    total_lines_added: 0,
    total_lines_removed: 0,
    ...overrides,
  };
}

function makeQuest(overrides: Partial<QuestmasterTask> & { questId: string; title: string }): QuestmasterTask {
  const { questId, title, ...rest } = overrides;
  return {
    id: `${questId}-v1`,
    version: 1,
    questId,
    title,
    description: "",
    status: "refined",
    tags: [],
    createdAt: 1,
    updatedAt: 1,
    ...rest,
  } as QuestmasterTask;
}

function makeSdkSession(
  overrides: Partial<SdkSessionInfo> & { sessionId: string; sessionNum: number },
): SdkSessionInfo {
  const { sessionId, sessionNum, ...rest } = overrides;
  return {
    sessionId,
    sessionNum,
    state: "connected",
    cwd: "/test",
    createdAt: 1,
    ...rest,
  };
}

function makeMessage(overrides: Partial<ChatMessage> & { id: string; content: string }): ChatMessage {
  const { id, content, ...rest } = overrides;
  return {
    id,
    role: "user",
    content,
    timestamp: 1,
    ...rest,
  };
}

function setupMockStore(
  overrides: {
    isConnected?: boolean;
    sessionStatus?: "idle" | "running" | "compacting" | null;
    session?: Partial<SessionState>;
    draftText?: string;
    draft?: { text: string; images: unknown[]; annotations?: unknown[] };
    zoomLevel?: number;
    sdkSessionTotals?: { added: number; removed: number };
    sdkSessions?: SdkSessionInfo[];
    quests?: QuestmasterTask[];
    sessionNames?: Map<string, string>;
    messages?: ChatMessage[];
    vscodeSelectionContext?: {
      selection: {
        absolutePath: string;
        startLine: number;
        endLine: number;
        lineCount: number;
      } | null;
      updatedAt: number;
      sourceId: string;
      sourceType?: "browser-panel" | "vscode-window";
      sourceLabel?: string;
    } | null;
  } = {},
) {
  const {
    isConnected = true,
    sessionStatus = "idle",
    session = {},
    draftText = "",
    draft,
    zoomLevel = 1,
    sdkSessionTotals,
    sdkSessions = [],
    quests = [],
    sessionNames = new Map(),
    messages = [],
    vscodeSelectionContext = null,
  } = overrides;

  const sessionsMap = new Map<string, SessionState>();
  sessionsMap.set("s1", makeSession(session));

  const cliConnectedMap = new Map<string, boolean>();
  cliConnectedMap.set("s1", isConnected);

  const sessionStatusMap = new Map<string, "idle" | "running" | "compacting" | null>();
  sessionStatusMap.set("s1", sessionStatus);

  const previousPermissionModeMap = new Map<string, string>();
  previousPermissionModeMap.set("s1", "acceptEdits");

  const askPermissionMap = new Map<string, boolean>();
  askPermissionMap.set("s1", true);

  mockStoreState = {
    sessions: sessionsMap,
    cliConnected: cliConnectedMap,
    sessionStatus: sessionStatusMap,
    previousPermissionMode: previousPermissionModeMap,
    askPermission: askPermissionMap,
    composerDrafts: draft
      ? new Map([["s1", draft]])
      : draftText
        ? new Map([["s1", { text: draftText, images: [] }]])
        : new Map(),
    replyContexts: new Map(),
    recoveredVoiceEdits: new Map(),
    setRecoveredVoiceEdit: vi.fn(),
    appendMessage: mockAppendMessage,
    updateSession: mockUpdateSession,
    setPreviousPermissionMode: mockSetPreviousPermissionMode,
    setSessionPreview: mockSetSessionPreview,
    setAskPermission: mockSetAskPermission,
    requestBottomAlignOnNextUserMessage: mockRequestBottomAlignOnNextUserMessage,
    pendingUserUploads: new Map(),
    zoomLevel,
    vscodeSelectionContext,
    dismissedVsCodeSelectionKey: null,
    sdkSessions:
      sdkSessions.length > 0
        ? sdkSessions
        : sdkSessionTotals
          ? [
              {
                sessionId: "s1",
                totalLinesAdded: sdkSessionTotals.added,
                totalLinesRemoved: sdkSessionTotals.removed,
              },
            ]
          : [],
    quests,
    sessionNames,
    messages: new Map(messages.length > 0 ? [["s1", messages]] : []),
    setComposerDraft: vi.fn((sessionId: string, draft: { text: string; images: unknown[] }) => {
      (mockStoreState.composerDrafts as Map<string, unknown>).set(sessionId, draft);
      notifyMockStore();
    }),
    clearComposerDraft: vi.fn((sessionId: string) => {
      (mockStoreState.composerDrafts as Map<string, unknown>).delete(sessionId);
      notifyMockStore();
    }),
    addPendingUserUpload: vi.fn((sessionId: string, upload: unknown) => {
      const pending = (mockStoreState.pendingUserUploads as Map<string, unknown[]>) ?? new Map();
      const current = pending.get(sessionId) ?? [];
      pending.set(sessionId, [...current, upload]);
      mockStoreState.pendingUserUploads = pending;
      notifyMockStore();
    }),
    updatePendingUserUpload: vi.fn((sessionId: string, uploadId: string, updater: (upload: any) => any) => {
      const pending = (mockStoreState.pendingUserUploads as Map<string, any[]>) ?? new Map();
      const current = pending.get(sessionId) ?? [];
      pending.set(
        sessionId,
        current.map((upload) => (upload.id === uploadId ? updater(upload) : upload)),
      );
      mockStoreState.pendingUserUploads = pending;
      notifyMockStore();
    }),
    removePendingUserUpload: vi.fn((sessionId: string, uploadId: string) => {
      const pending = (mockStoreState.pendingUserUploads as Map<string, any[]>) ?? new Map();
      const current = pending.get(sessionId) ?? [];
      const next = current.filter((upload) => upload.id !== uploadId);
      if (next.length > 0) pending.set(sessionId, next);
      else pending.delete(sessionId);
      mockStoreState.pendingUserUploads = pending;
      notifyMockStore();
    }),
    consumePendingUserUpload: vi.fn((sessionId: string, uploadId: string) => {
      const pending = (mockStoreState.pendingUserUploads as Map<string, any[]>) ?? new Map();
      const current = pending.get(sessionId) ?? [];
      let consumed: any = null;
      const next = current.filter((upload) => {
        if (upload.id !== uploadId) return true;
        consumed = upload;
        return false;
      });
      if (next.length > 0) pending.set(sessionId, next);
      else pending.delete(sessionId);
      mockStoreState.pendingUserUploads = pending;
      notifyMockStore();
      return consumed;
    }),
    setReplyContext: vi.fn(
      (
        sessionId: string,
        context: {
          messageId: string;
          previewText: string;
        } | null,
      ) => {
        const replyContexts = mockStoreState.replyContexts as Map<string, { messageId: string; previewText: string }>;
        if (context) {
          replyContexts.set(sessionId, context);
        } else {
          replyContexts.delete(sessionId);
        }
        notifyMockStore();
      },
    ),
    dismissVsCodeSelection: vi.fn((key: string | null) => {
      mockStoreState.dismissedVsCodeSelectionKey = key;
      notifyMockStore();
    }),
    turnActivityOverrides: new Map(),
    pendingPermissions: new Map(),
    removePermission: vi.fn(),
    diffFileStats: new Map(),
    focusComposer: vi.fn(),
  };
}

function setViewportWidth(width: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: width,
  });
  window.dispatchEvent(new Event("resize"));
}

function expectNoOverflowHiddenAncestorWithin(node: HTMLElement, stopAt: HTMLElement) {
  let current: HTMLElement | null = node.parentElement;
  while (current && current !== stopAt) {
    expect(current.className).not.toContain("overflow-hidden");
    current = current.parentElement;
  }
  expect(current).toBe(stopAt);
}

function makeImageFile(name: string, type = "image/png") {
  return new File(["fake-image-bytes"], name, { type });
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeImageDataTransfer(file: File) {
  return {
    files: [file],
    items: [
      {
        kind: "file",
        type: file.type,
        getAsFile: () => file,
      },
    ],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockSendToSession.mockReturnValue(true);
  mockVoiceState.isSupportedOverride = null;
  mockVoiceState.isRecordingOverride = null;
  mockVoiceState.isPreparingOverride = null;
  mockVoiceState.isTranscribingOverride = null;
  mockVoiceState.unsupportedReasonOverride = null;
  mockVoiceState.unsupportedMessageOverride = null;
  mockVoiceState.onAudioReady = null;
  mockVoiceState.warmMicrophone.mockReset();
  mockVoiceState.toggleRecording.mockReset();
  mockVoiceState.cancelRecording.mockReset();
  mockTranscribe.mockResolvedValue({ mode: "dictation", text: "transcribed text", backend: "openai", enhanced: false });
  mockGetBackendModels.mockResolvedValue([]);
  mockGetSettings.mockResolvedValue({ claudeDefaultModel: "" });
  mockUpdateSettings.mockResolvedValue({});
  mockRefreshSessionSkills.mockResolvedValue({ ok: true, skills: [] });
  mockPrepareUserMessageImages.mockReset();
  mockDeletePreparedUserMessageImage.mockReset();
  mockDeletePreparedUserMessageImage.mockResolvedValue({ ok: true });
  mockPrepareUserMessageImages.mockImplementation(
    async (sessionId: string, images: Array<{ mediaType: string }>, _signal?: AbortSignal) => ({
      imageRefs: images.map((image, index) => ({
        imageId: `img-${index + 1}`,
        media_type: image.mediaType,
      })),
      paths: images.map((_image, index) => `/Users/test/.companion/images/${sessionId}/img-${index + 1}.orig.png`),
      attachmentAnnotation: images
        .map(
          (_image, index) =>
            `Attachment ${index + 1}: /Users/test/.companion/images/${sessionId}/img-${index + 1}.orig.png`,
        )
        .join("\n"),
    }),
  );
  mockRequestBottomAlignOnNextUserMessage.mockReset();
  mediaState.touchDevice = false;
  setViewportWidth(1024);
  Object.defineProperty(window, "isSecureContext", {
    configurable: true,
    value: true,
  });
  Object.defineProperty(window, "FileReader", {
    configurable: true,
    writable: true,
    value: class MockFileReader {
      result: string | ArrayBuffer | null = null;
      onload: ((this: FileReader, ev: ProgressEvent<FileReader>) => unknown) | null = null;
      onerror: ((this: FileReader, ev: ProgressEvent<FileReader>) => unknown) | null = null;

      readAsDataURL(file: Blob) {
        this.result = `data:${(file as File).type || "image/png"};base64,ZmFrZQ==`;
        this.onload?.call(this as unknown as FileReader, new ProgressEvent("load") as ProgressEvent<FileReader>);
      }
    },
  });
  setupMockStore();
});

// ─── Basic rendering ────────────────────────────────────────────────────────

describe("Composer sending messages", () => {
  it("pressing Enter sends the message via sendToSession", () => {
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;

    fireEvent.change(textarea, { target: { value: "test message" } });
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });

    expect(mockSendToSession).toHaveBeenCalledWith(
      "s1",
      expect.objectContaining({
        type: "user_message",
        content: "test message",
        inputSource: "composer",
        session_id: "s1",
        threadKey: "main",
      }),
    );
    // Even a plain Claude message keeps a pending copy until the server has it, so one sent into a
    // connection that just died is sent again instead of being lost.
    const [pending] = (mockStoreState.pendingUserUploads as Map<string, any[]>).get("s1")!;
    expect(pending).toMatchObject({ content: "test message", stage: "delivering" });
    expect(mockSendToSession.mock.calls[0][1]).toMatchObject({ client_msg_id: pending.id });
    expect(mockRequestBottomAlignOnNextUserMessage).toHaveBeenCalledWith("s1");
  });

  it("gives Codex text sends an exact browser-local owner before server acceptance", () => {
    setupMockStore({ session: { backend_type: "codex", model: "gpt-5.6" } });
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;

    fireEvent.change(textarea, { target: { value: "test Codex message" } });
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });

    expect(mockSendToSession).toHaveBeenCalledWith(
      "s1",
      expect.objectContaining({
        type: "user_message",
        content: "test Codex message",
        client_msg_id: expect.any(String),
      }),
    );
    expect((mockStoreState.pendingUserUploads as Map<string, any[]>).get("s1")).toEqual([
      expect.objectContaining({
        id: expect.any(String),
        content: "test Codex message",
        images: [],
        stage: "delivering",
        prepared: { deliveryContent: "test Codex message", imageRefs: [] },
      }),
    ]);
  });

  it("keeps an unsent Codex text payload pending until the connection is back", () => {
    mockSendToSession.mockReturnValue(false);
    setupMockStore({ session: { backend_type: "codex", model: "gpt-5.6" } });
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;

    fireEvent.change(textarea, { target: { value: "Keep this exact text" } });
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });

    expect((mockStoreState.composerDrafts as Map<string, unknown>).has("s1")).toBe(false);
    expect((mockStoreState.pendingUserUploads as Map<string, any[]>).get("s1")).toEqual([
      expect.objectContaining({
        content: "Keep this exact text",
        images: [],
        // Sent again when the session's connection is back, under the same client id.
        stage: "delivering",
        prepared: { deliveryContent: "Keep this exact text", imageRefs: [] },
      }),
    ]);
    expect(mockRequestBottomAlignOnNextUserMessage).not.toHaveBeenCalled();
  });

  it("keeps a Claude message sent while disconnected pending, to go out once connected", () => {
    // It used to stay in the composer with a "Not connected" notice; now it waits as a pending
    // message ("Waiting for connection") and is sent when the connection is back.
    mockSendToSession.mockReturnValue(false);
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;

    fireEvent.change(textarea, { target: { value: "Keep this Claude message" } });
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });

    expect((mockStoreState.composerDrafts as Map<string, unknown>).has("s1")).toBe(false);
    expect((mockStoreState.pendingUserUploads as Map<string, any[]>).get("s1")).toEqual([
      expect.objectContaining({ content: "Keep this Claude message", stage: "delivering" }),
    ]);
    expect(mockRequestBottomAlignOnNextUserMessage).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("pressing Enter sends while the backend transport is disconnected", () => {
    setupMockStore({ isConnected: false });
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;

    fireEvent.change(textarea, { target: { value: "queue after restart" } });
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });

    expect(mockSendToSession).toHaveBeenCalledWith(
      "s1",
      expect.objectContaining({
        type: "user_message",
        content: "queue after restart",
      }),
    );
  });

  it("sends the selected quest thread key with user messages", () => {
    const { container } = render(<Composer sessionId="s1" threadKey="q-941" questId="q-941" />);
    const textarea = container.querySelector("textarea")!;

    fireEvent.change(textarea, { target: { value: "thread reply" } });
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });

    expect(mockSendToSession).toHaveBeenCalledWith(
      "s1",
      expect.objectContaining({
        type: "user_message",
        content: "thread reply",
        threadKey: "q-941",
        questId: "q-941",
      }),
    );
  });

  // New thread: the first message starts the thread, goes to it rather than the thread on screen,
  // and then opens it; a thread that could not be started sends nothing and keeps the draft.
  it("starts a new thread with its first message, sends it there and opens the thread", async () => {
    const start = vi.fn().mockResolvedValue("topic:55badbba");
    const started = vi.fn();
    const { container } = render(
      <Composer sessionId="s1" threadKey="q-941" questId="q-941" newThread={{ start, started }} />,
    );
    const textarea = container.querySelector("textarea")!;
    fireEvent.change(textarea, { target: { value: "side question" } });
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });

    await waitFor(() => expect(started).toHaveBeenCalledWith("topic:55badbba"));
    expect(start).toHaveBeenCalledWith("side question");
    expect(mockSendToSession).toHaveBeenCalledWith(
      "s1",
      expect.objectContaining({ type: "user_message", content: "side question", threadKey: "topic:55badbba" }),
    );
    expect(mockSendToSession.mock.calls.at(-1)?.[1]).not.toHaveProperty("questId", "q-941");
  });

  // Starting a new thread waits on the server while the draft is still in the box. Presses in that
  // wait (a second press, a held Enter's repeat, the send button) used to start one more thread each
  // and send the same message into every one of them, so a leader got it two or three times.
  it("starts one thread and sends once when send is pressed again while the thread starts", async () => {
    let finish!: (key: string) => void;
    const start = vi.fn(() => new Promise<string | null>((resolve) => (finish = resolve)));
    const started = vi.fn();
    const { container } = render(<Composer sessionId="s1" newThread={{ start, started }} />);
    const textarea = container.querySelector("textarea")!;
    fireEvent.change(textarea, { target: { value: "study this" } });
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false, repeat: true });
    fireEvent.click(screen.getByTestId("composer-send-button"));

    expect(start).toHaveBeenCalledTimes(1);
    finish("topic:55badbba");
    await waitFor(() => expect(started).toHaveBeenCalledWith("topic:55badbba"));
    const userMessages = mockSendToSession.mock.calls.filter(([, message]) => message.type === "user_message");
    expect(userMessages).toHaveLength(1);
    expect(started).toHaveBeenCalledTimes(1);
  });

  it("sends nothing and keeps the draft when a new thread cannot be started", async () => {
    const start = vi.fn().mockResolvedValue(null);
    const started = vi.fn();
    const { container } = render(<Composer sessionId="s1" newThread={{ start, started }} />);
    const textarea = container.querySelector("textarea")!;
    fireEvent.change(textarea, { target: { value: "side question" } });
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });

    await screen.findByText(/new thread could not be started/i);
    expect(mockSendToSession).not.toHaveBeenCalledWith("s1", expect.objectContaining({ type: "user_message" }));
    expect(started).not.toHaveBeenCalled();
    expect(textarea.value).toBe("side question");
  });

  // A side column's message box keeps its own draft, so typing beside the main conversation leaves
  // the main box's draft alone, and sending clears only the side draft.
  it("keeps a side message box's draft under its own key", () => {
    const drafts = mockStoreState.composerDrafts as Map<string, any>;
    drafts.set("s1", { text: "main draft", images: [] });
    const { container } = render(<Composer sessionId="s1" threadKey="q-2" draftKey="s1:side:q-2" secondary />);
    const textarea = container.querySelector("textarea")!;
    expect(textarea.value).toBe("");

    fireEvent.change(textarea, { target: { value: "side reply" } });
    expect(drafts.get("s1:side:q-2")?.text).toBe("side reply");
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });

    expect(mockSendToSession).toHaveBeenCalledWith(
      "s1",
      expect.objectContaining({ type: "user_message", content: "side reply", threadKey: "q-2" }),
    );
    expect(drafts.has("s1:side:q-2")).toBe(false);
    expect(drafts.get("s1")?.text).toBe("main draft");
  });

  it("pressing Shift+Enter does NOT send the message", () => {
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;

    fireEvent.change(textarea, { target: { value: "line 1" } });
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: true });

    expect(mockSendToSession).not.toHaveBeenCalled();
  });

  it("with the Cmd+Enter scheme, Enter adds a newline and Cmd+Enter sends", () => {
    // Opt-in alternate scheme from Settings; the send button tooltip must describe it too.
    mockStoreState.sendKeyScheme = "mod-enter";
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;

    fireEvent.change(textarea, { target: { value: "line 1" } });
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(mockSendToSession).not.toHaveBeenCalled();
    expect(screen.getByTitle(/Send: (⌘|Ctrl)\+Enter; New line: Enter/)).toBeTruthy();

    fireEvent.keyDown(textarea, { key: "Enter", metaKey: true });
    expect(mockSendToSession).toHaveBeenCalledWith(
      "s1",
      expect.objectContaining({ type: "user_message", content: "line 1" }),
    );
  });

  it("pressing Enter still sends on narrow desktop layouts", () => {
    setViewportWidth(500);
    mediaState.touchDevice = false;
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;

    fireEvent.change(textarea, { target: { value: "send from side panel" } });
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });

    expect(mockSendToSession).toHaveBeenCalledWith(
      "s1",
      expect.objectContaining({
        type: "user_message",
        content: "send from side panel",
      }),
    );
  });

  it("keeps the desktop composer layout when zoom makes the effective width wide enough", () => {
    setViewportWidth(720);
    setupMockStore({ zoomLevel: 0.8 });
    render(<Composer sessionId="s1" />);

    expect(screen.queryByText("Type a message...")).toBeNull();
  });

  it("clicking the send button sends the message", () => {
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;

    fireEvent.change(textarea, { target: { value: "click send" } });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));

    expect(mockSendToSession).toHaveBeenCalledWith(
      "s1",
      expect.objectContaining({
        type: "user_message",
        content: "click send",
      }),
    );
  });

  it("sends reply metadata in history content and concise delivery content to the assistant", () => {
    (mockStoreState.replyContexts as Map<string, { messageId: string; previewText: string }>).set("s1", {
      messageId: "codex-agent-long-random-id",
      previewText: "Original answer",
    });
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;

    fireEvent.change(textarea, { target: { value: "continue the work" } });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));

    expect(mockSendToSession).toHaveBeenCalledWith(
      "s1",
      expect.objectContaining({
        type: "user_message",
        content: "continue the work",
        deliveryContent: "[reply] Original answer\n\ncontinue the work",
        replyContext: {
          messageId: "codex-agent-long-random-id",
          previewText: "Original answer",
        },
      }),
    );
  });

  it("sends report comments to this session like any other comment, alongside other attachments", () => {
    // Report comments have no recipient choice or separate send route: the ordinary composer send
    // delivers them to the session showing the report, together with ordinary comments and images.
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const reportComment = {
      id: "report-comment",
      selectedText: "one hour",
      comment: "Why?",
      sourceMessageId: "report-1",
      reportSource: { sessionId: "s1", reportId: "report-1", sourcePath: "/reports/daily.md", sha256: "a".repeat(64) },
    };
    const messageComment = { id: "message-comment", selectedText: "Earlier answer", comment: "And this?" };
    setupMockStore({
      draft: {
        text: "Follow up",
        images: [
          {
            id: "img",
            name: "shot.png",
            base64: "ZmFrZQ==",
            mediaType: "image/png",
            status: "ready",
            prepared: { imageRef: { imageId: "img", media_type: "image/png" }, path: "/fixture/shot.png" },
          },
        ],
        annotations: [reportComment, messageComment],
      },
    });
    render(<Composer sessionId="s1" />);
    expect(screen.queryByLabelText("Report comment recipient")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));

    expect(mockSendToSession).toHaveBeenCalledWith(
      "s1",
      expect.objectContaining({
        type: "user_message",
        content: "Follow up",
        annotations: [reportComment, messageComment],
        imageRefs: [{ imageId: "img", media_type: "image/png" }],
      }),
    );
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("sends only the comments made in its thread and keeps the leader's other threads' comments", () => {
    // Jiayi's bug: unsent comments made in one thread followed the main message box to other threads and
    // could go out with a message there. Each comment names its thread; older untagged ones show anywhere.
    const here = { id: "here", selectedText: "Passage in q-1", comment: "About q-1", threadKey: "q-1" };
    const legacy = { id: "legacy", selectedText: "Older passage", comment: "Saved before threads" };
    const elsewhere = { id: "elsewhere", selectedText: "Passage in q-2", comment: "About q-2", threadKey: "q-2" };
    setupMockStore({ draft: { text: "Reply", images: [], annotations: [here, legacy, elsewhere] } });
    render(<Composer sessionId="s1" threadKey="q-1" questId="q-1" />);
    expect(screen.getAllByRole("button", { name: /^Comment \d+$/ })).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));

    expect(mockSendToSession).toHaveBeenCalledWith(
      "s1",
      expect.objectContaining({ type: "user_message", threadKey: "q-1", annotations: [here, legacy] }),
    );
    expect((mockStoreState.composerDrafts as Map<string, unknown>).get("s1")).toEqual({
      text: "",
      images: [],
      annotations: [elsewhere],
    });
  });

  it("queues a send pressed while an image uploads and sends it once the upload finishes", async () => {
    // Pressing Send mid-upload used to be refused; now it waits and sends by itself, exactly once.
    const prepared = deferred<{
      imageRefs: Array<{ imageId: string; media_type: string }>;
      paths: string[];
      attachmentAnnotation: string;
    }>();
    mockPrepareUserMessageImages.mockReturnValue(prepared.promise);

    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;

    fireEvent.change(textarea, { target: { value: "inspect this screenshot" } });
    await act(async () => {
      fireEvent.change(fileInput, { target: { files: [makeImageFile("screenshot.png")] } });
    });
    expect(mockPrepareUserMessageImages).toHaveBeenCalledWith(
      "s1",
      [
        expect.objectContaining({
          mediaType: "image/png",
          data: expect.any(String),
        }),
      ],
      expect.any(AbortSignal),
    );
    await waitFor(() => {
      expect(screen.getByAltText("screenshot.png")).toBeTruthy();
    });
    expect(screen.getByText("Uploading...")).toBeTruthy();
    // Send stays pressable while the upload runs; its hover text says it will wait.
    const sendButton = screen.getByTitle("Send once images finish uploading").closest("button")!;
    expect(sendButton.getAttribute("aria-disabled")).toBeNull();

    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });
    // A second press while queued must not queue or send a second copy.
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });
    expect(mockSendToSession).not.toHaveBeenCalledWith("s1", expect.objectContaining({ type: "user_message" }));
    expect(screen.getByRole("alert").textContent).toBe("Sends when the image finishes uploading.");
    expect(textarea.value).toBe("inspect this screenshot");
    // A ring turns around Send while the send waits.
    expect(sendButton.parentElement!.querySelector("svg.animate-spin-slow")).not.toBeNull();

    await act(async () => {
      prepared.resolve({
        imageRefs: [{ imageId: "img-1", media_type: "image/png" }],
        paths: ["/Users/test/.companion/images/s1/img-1.orig.png"],
        attachmentAnnotation:
          "\n[📎 Image attachments -- read these files with the Read tool before responding:\nAttachment 1: /Users/test/.companion/images/s1/img-1.orig.png]",
      });
      await prepared.promise;
    });

    await waitFor(() => {
      expect(mockSendToSession).toHaveBeenCalledWith(
        "s1",
        expect.objectContaining({
          type: "user_message",
          content: "inspect this screenshot",
          deliveryContent: expect.stringContaining("Attachment 1: /Users/test/.companion/images/s1/img-1.orig.png"),
          imageRefs: [{ imageId: "img-1", media_type: "image/png" }],
          session_id: "s1",
          client_msg_id: expect.any(String),
        }),
      );
    });
    const userMessageSends = mockSendToSession.mock.calls.filter(
      ([, message]) => (message as { type?: string }).type === "user_message",
    );
    expect(userMessageSends).toHaveLength(1);
    expect(screen.queryByText("Sends when the image finishes uploading.")).toBeNull();
    // The ring ends the moment the message goes out.
    expect(sendButton.parentElement!.querySelector("svg.animate-spin-slow")).toBeNull();
  });

  it("gives up a queued send when its image upload fails and keeps the draft for a retry", async () => {
    const prepared = deferred<{
      imageRefs: Array<{ imageId: string; media_type: string }>;
      paths: string[];
      attachmentAnnotation: string;
    }>();
    mockPrepareUserMessageImages.mockReturnValue(prepared.promise);

    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;

    fireEvent.change(textarea, { target: { value: "inspect this screenshot" } });
    await act(async () => {
      fireEvent.change(fileInput, { target: { files: [makeImageFile("broken.png")] } });
    });
    await waitFor(() => {
      expect(screen.getByText("Uploading...")).toBeTruthy();
    });
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });
    expect(screen.getByRole("alert").textContent).toBe("Sends when the image finishes uploading.");

    await act(async () => {
      prepared.reject(new Error("server rejected image"));
      await prepared.promise.catch(() => {});
    });

    // The send is given up with a visible reason; the draft and the image's Retry stay.
    await waitFor(() => {
      expect(screen.getByText("Upload failed")).toBeTruthy();
      expect(screen.getByRole("alert").textContent).toBe(
        "An image failed to upload, so nothing was sent. Retry or remove it, then send again.",
      );
    });
    expect(mockSendToSession).not.toHaveBeenCalledWith("s1", expect.objectContaining({ type: "user_message" }));
    expect(textarea.value).toBe("inspect this screenshot");
    expect(screen.getByText("Retry")).toBeTruthy();
    // A given-up send stops its ring too.
    expect(container.querySelector("svg.animate-spin-slow")).toBeNull();
  });

  it("blocks send on failed image preparation until the image is retried or removed", async () => {
    mockPrepareUserMessageImages.mockRejectedValueOnce(new Error("server rejected image")).mockResolvedValueOnce({
      imageRefs: [{ imageId: "img-1", media_type: "image/png" }],
      paths: ["/Users/test/.companion/images/s1/img-1.orig.png"],
      attachmentAnnotation:
        "\n[📎 Image attachments -- read these files with the Read tool before responding:\nAttachment 1: /Users/test/.companion/images/s1/img-1.orig.png]",
    });

    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;

    fireEvent.change(textarea, { target: { value: "inspect this screenshot" } });
    await act(async () => {
      fireEvent.change(fileInput, { target: { files: [makeImageFile("broken.png")] } });
    });

    await waitFor(() => {
      expect(screen.getByText("Upload failed")).toBeTruthy();
      expect(screen.getByText("server rejected image")).toBeTruthy();
    });
    expect(screen.getByTitle("Remove or retry 1 failed image before sending.")).toBeTruthy();

    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });
    expect(mockSendToSession).not.toHaveBeenCalledWith(
      "s1",
      expect.objectContaining({
        type: "user_message",
        content: "inspect this screenshot",
      }),
    );

    fireEvent.click(screen.getByText("Retry"));
    await waitFor(() => {
      expect(screen.getByText("Ready")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    expect(mockSendToSession).toHaveBeenCalledWith(
      "s1",
      expect.objectContaining({
        type: "user_message",
        content: "inspect this screenshot",
        imageRefs: [{ imageId: "img-1", media_type: "image/png" }],
      }),
    );
  });

  it("cleans up a prepared attachment when the user removes it before sending", async () => {
    const { container } = render(<Composer sessionId="s1" />);
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;

    await act(async () => {
      fireEvent.change(fileInput, { target: { files: [makeImageFile("cleanup.png")] } });
    });

    await waitFor(() => {
      expect(screen.getByText("Ready")).toBeTruthy();
    });

    fireEvent.click(screen.getByLabelText("Remove image cleanup.png"));

    await waitFor(() => {
      expect(mockDeletePreparedUserMessageImage).toHaveBeenCalledWith("s1", "img-1");
    });
  });

  it("cleans up a previously prepared attachment before retrying it", async () => {
    setupMockStore({
      draft: {
        text: "retry this image",
        images: [
          {
            id: "retry-1",
            name: "retry.png",
            base64: "ZmFrZQ==",
            mediaType: "image/png",
            status: "failed",
            error: "previous upload failed",
            prepared: {
              imageRef: { imageId: "img-stale", media_type: "image/png" },
              path: "/Users/test/.companion/images/s1/img-stale.orig.png",
            },
          },
        ],
      },
    });

    render(<Composer sessionId="s1" />);
    fireEvent.click(screen.getByText("Retry"));

    await waitFor(() => {
      expect(mockDeletePreparedUserMessageImage).toHaveBeenCalledWith("s1", "img-stale");
      expect(mockPrepareUserMessageImages).toHaveBeenCalled();
    });
  });

  it("rejects a pending plan without sending a redundant interrupt before the new user message", () => {
    const removePermission = vi.fn();
    mockStoreState.pendingPermissions = new Map([
      [
        "s1",
        new Map([
          [
            "plan-1",
            {
              request_id: "plan-1",
              tool_name: "ExitPlanMode",
              input: { plan: "## Plan\n\n1. Review the fix" },
            },
          ],
        ]),
      ],
    ]);
    mockStoreState.removePermission = removePermission;

    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;

    fireEvent.change(textarea, { target: { value: "new instructions" } });
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });

    // Regression coverage for q-337: a stale browser-side ExitPlanMode chip
    // must not emit its own bare interrupt and accidentally kill the fresh turn.
    expect(mockSendToSession).toHaveBeenNthCalledWith(1, "s1", {
      type: "permission_response",
      request_id: "plan-1",
      behavior: "deny",
      message: "Plan rejected — user sent a new message",
    });
    expect(mockSendToSession).toHaveBeenNthCalledWith(
      2,
      "s1",
      expect.objectContaining({
        type: "user_message",
        content: "new instructions",
        session_id: "s1",
      }),
    );
    expect(mockSendToSession).not.toHaveBeenCalledWith("s1", { type: "interrupt" });
    expect(removePermission).toHaveBeenCalledWith("s1", "plan-1");
  });

  it("sends VS Code selection metadata separately from the visible user message", () => {
    setupMockStore({
      vscodeSelectionContext: {
        selection: {
          absolutePath: "/test/web/src/App.tsx",
          startLine: 42,
          endLine: 44,
          lineCount: 3,
        },
        updatedAt: 1,
        sourceId: "vscode:window-1",
        sourceType: "vscode-window",
      },
    });
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;

    fireEvent.change(textarea, { target: { value: "check this bug" } });
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });

    expect(mockSendToSession).toHaveBeenCalledWith(
      "s1",
      expect.objectContaining({
        type: "user_message",
        content: "check this bug",
        vscodeSelection: {
          absolutePath: "/test/web/src/App.tsx",
          relativePath: "web/src/App.tsx",
          displayPath: "App.tsx",
          startLine: 42,
          endLine: 44,
          lineCount: 3,
        },
      }),
    );
  });

  it("does not send VS Code metadata when there is no selection", () => {
    setupMockStore({
      vscodeSelectionContext: {
        selection: null,
        updatedAt: 2,
        sourceId: "vscode:window-1",
        sourceType: "vscode-window",
      },
    });
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;

    fireEvent.change(textarea, { target: { value: "check this bug" } });
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });

    expect(mockSendToSession).toHaveBeenCalledWith(
      "s1",
      expect.objectContaining({
        type: "user_message",
        content: "check this bug",
      }),
    );
    expect(mockSendToSession.mock.calls.at(-1)?.[1]).not.toHaveProperty("vscodeSelection");
  });

  it("falls back to the absolute path when the selection is outside the session root", () => {
    setupMockStore({
      session: {
        cwd: "/test/project-a",
        repo_root: "/test/project-a",
      },
      vscodeSelectionContext: {
        selection: {
          absolutePath: "/test/project-b/src/Other.ts",
          startLine: 7,
          endLine: 9,
          lineCount: 3,
        },
        updatedAt: 1,
        sourceId: "vscode:window-2",
        sourceType: "vscode-window",
      },
    });
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;

    fireEvent.change(textarea, { target: { value: "check this external file" } });
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });

    expect(mockSendToSession).toHaveBeenCalledWith(
      "s1",
      expect.objectContaining({
        type: "user_message",
        content: "check this external file",
        vscodeSelection: {
          absolutePath: "/test/project-b/src/Other.ts",
          relativePath: "/test/project-b/src/Other.ts",
          displayPath: "/test/project-b/src/Other.ts",
          startLine: 7,
          endLine: 9,
          lineCount: 3,
        },
      }),
    );
  });

  it("textarea is cleared after sending", () => {
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")! as HTMLTextAreaElement;

    fireEvent.change(textarea, { target: { value: "to be cleared" } });
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });

    expect(textarea.value).toBe("");
  });

  it("sends /plan as a normal Codex user message", () => {
    setupMockStore({
      session: {
        backend_type: "codex",
        model: "gpt-5.3-codex",
      },
    });
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;

    fireEvent.change(textarea, { target: { value: "/plan" } });
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });

    expect(mockSendToSession).toHaveBeenCalledWith(
      "s1",
      expect.objectContaining({
        type: "user_message",
        content: "/plan",
      }),
    );
  });

  it("treats /suggest as a Codex permission switch to the default profile", () => {
    setupMockStore({
      session: {
        backend_type: "codex",
        model: "gpt-5.3-codex",
      },
    });
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;

    fireEvent.change(textarea, { target: { value: "/suggest" } });
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });

    expect(mockSendToSession).toHaveBeenCalledWith("s1", {
      type: "set_permission_mode",
      mode: "codex-default",
    });
    expect(mockSendToSession).not.toHaveBeenCalledWith(
      "s1",
      expect.objectContaining({
        type: "user_message",
      }),
    );
  });
});

it.each([
  false,
  true,
])("minimizes a populated composer without changing its draft or attachments (touch=%s)", async (touch) => {
  // Exercise the assembled composer: the image tray sits outside its text card but must collapse with it.
  mediaState.touchDevice = touch;
  setViewportWidth(touch ? 430 : 1440);
  const draft = {
    text: "First unsent line\nA second line that must survive minimization",
    images: [
      {
        id: "kept-image",
        name: "reference.png",
        base64: "ZmFrZQ==",
        mediaType: "image/png",
        status: "ready",
        prepared: { imageRef: { imageId: "kept-image", media_type: "image/png" }, path: "/fixture/reference.png" },
      },
    ],
    annotations: [
      { id: "kept-comment", selectedText: "Selected passage", comment: "Unsent feedback", sourceMessageId: "source" },
    ],
  };
  setupMockStore({ draft });
  const { container } = render(<Composer sessionId="s1" />);
  const textarea = container.querySelector("textarea")!;
  const image = screen.getByAltText("reference.png");
  fireEvent.pointerDown(document.body); // a press outside collapses the composer
  expect(screen.getByRole("textbox")).toBe(textarea);
  expect(textarea.getAttribute("aria-expanded")).toBe("false");
  expect(image.closest("[hidden]")).toBeTruthy();
  // Images hide with the box; comment chips float above it and stay visible.
  expect(screen.getByRole("button", { name: "Comment 1" }).closest("[hidden]")).toBeNull();
  expect((mockStoreState.composerDrafts as Map<string, unknown>).get("s1")).toEqual(draft);
  act(() => textarea.focus());
  expect(container.querySelector("textarea")).toBe(textarea);
  expect(textarea.value).toBe(draft.text);
  expect(image.closest("[hidden]")).toBeNull();
  expect((mockStoreState.composerDrafts as Map<string, unknown>).get("s1")).toEqual(draft);
  expect(mockSendToSession).not.toHaveBeenCalledWith("s1", expect.objectContaining({ type: "user_message" }));
});

it.each([false, true])("returns to an unfocused input-only composer after sending (touch=%s)", async (touch) => {
  // Sending must settle the same way on desktop and touch devices, including focus on the hidden send control.
  mediaState.touchDevice = touch;
  setViewportWidth(touch ? 430 : 1440);
  setupMockStore({ draft: { text: "Send this draft", images: [] } });
  render(<Composer sessionId="s1" />);
  const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
  await userEvent.click(
    screen.getByTitle(touch ? "Send: tap button; New line: Enter" : "Send: Enter; New line: Shift+Enter"),
  );
  expect(textarea.value).toBe("");
  expect(document.activeElement).not.toBe(textarea);
  // The composer stays open while the send button plays its squish, so the press is seen, then collapses.
  expect(screen.getByRole("button", { name: "Send message" }).getAttribute("data-sent")).toBe("true");
  await waitFor(() => expect(textarea.getAttribute("aria-expanded")).toBe("false"), { timeout: 2000 });
  expect(screen.queryAllByRole("button")).toHaveLength(0);
  expect(mockSendToSession).toHaveBeenCalledWith(
    "s1",
    expect.objectContaining({ type: "user_message", content: "Send this draft" }),
  );
});
