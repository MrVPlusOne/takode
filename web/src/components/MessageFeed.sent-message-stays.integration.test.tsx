// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildThreadWindowSync } from "../../shared/thread-window.js";
import { useStore } from "../store.js";
import type { BrowserIncomingMessage, PendingUserUpload, SessionState } from "../types.js";
import { rememberThreads } from "../utils/leader-threads.js";
import { persistLeaderSelectedThreadKey } from "../utils/thread-viewport.js";
import { createWsMessageHandler } from "../ws-handlers.js";
import { MessageFeed } from "./MessageFeed.js";

// A message the user just sent stays on screen until its thread shows it for good. In a new thread it
// was drawn from this browser's pending copy, which ended when the server took the message, while the
// thread's first window was still on its way: the message gave way to a loading page for up to a
// second and then came back (Dec 22). These tests replay the server's messages in the order it sends
// them, with windows from the real builder, and check the screen after every one.

const sendToSession = vi.hoisted(() => vi.fn((_sessionId: string, _message: { type: string }) => true));
vi.mock("../ws.js", () => ({ sendToSession }));
vi.mock("../api.js", () => ({
  api: { getQuestValidated: vi.fn().mockResolvedValue({ status: "not-modified", etag: '"q"' }) },
}));
vi.mock("../utils/notification-sound.js", () => ({
  playNotificationSound: vi.fn(),
  playNeedsInputSound: vi.fn(),
  playReviewSound: vi.fn(),
}));

const LEADER = "leader-new-thread";
const THREAD = "topic:aaaa1111";
const QUEST = "q-4600";
const TEXT = "Look at the slides first";
const CLIENT_ID = "client-1";
const handleMessage = createWsMessageHandler({ disconnectSession: vi.fn(), sendToSession });
type UserMessage = Extract<BrowserIncomingMessage, { type: "user_message" }>;

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.scrollTo = vi.fn();
});

beforeEach(() => {
  useStore.getState().reset();
  sendToSession.mockClear();
  receive({ type: "session_init", session: leaderSession("claude-sdk") });
  useStore.setState({ currentSessionId: LEADER, connectionStatus: new Map([[LEADER, "connected"]]) });
  persistLeaderSelectedThreadKey(LEADER, THREAD);
});
afterEach(cleanup);

function leaderSession(backend: SessionState["backend_type"]): SessionState {
  return { session_id: LEADER, isOrchestrator: true, backend_type: backend, tools: [], agents: [] } as never;
}

function receive(message: BrowserIncomingMessage): void {
  act(() => handleMessage(LEADER, message));
}

/** The browser's own copy, as the composer leaves it when it sends. */
function send(): void {
  const upload: PendingUserUpload = {
    id: CLIENT_ID,
    content: TEXT,
    timestamp: 1_000,
    stage: "delivering",
    images: [],
    threadKey: THREAD,
    prepared: { deliveryContent: TEXT, imageRefs: [] },
  };
  act(() => useStore.getState().addPendingUserUpload(LEADER, upload));
}

function sentMessage(overrides: Partial<UserMessage> = {}): UserMessage {
  return {
    type: "user_message",
    id: "user-1",
    client_msg_id: CLIENT_ID,
    content: TEXT,
    timestamp: 1_000,
    threadKey: THREAD,
    threadRefs: [{ threadKey: THREAD, source: "explicit" }],
    ...overrides,
  };
}

function threadWindow(threadKey: string, history: BrowserIncomingMessage[]): BrowserIncomingMessage {
  const built = buildThreadWindowSync({
    messageHistory: history,
    threadKey,
    fromItem: -1,
    itemCount: 30,
    sectionItemCount: 10,
    visibleItemCount: 3,
  });
  return { type: "thread_window_sync", thread_key: built.threadKey, entries: built.entries, window: built.window };
}

function expectSentMessageOnScreen(): void {
  expect(screen.getAllByText(TEXT)).toHaveLength(1);
  expect(screen.queryByText("Loading conversation...")).not.toBeInTheDocument();
}

describe("a sent message stays on screen", () => {
  it("from Send to the thread's first window, when the server answers before the window comes", () => {
    render(<MessageFeed sessionId={LEADER} threadKey={THREAD} projectThreadRoutes />);
    send();
    expectSentMessageOnScreen();
    expect(screen.getByTestId("pending-input-status")).toHaveTextContent("Sending");

    // The server sends no echo: when it took the message, this browser had not asked for the thread yet.
    receive({ type: "user_message_ack", client_msg_id: CLIENT_ID });
    expectSentMessageOnScreen();
    // It is delivered, and looks it.
    expect(screen.queryByTestId("pending-input-status")).not.toBeInTheDocument();

    receive(threadWindow(THREAD, [sentMessage()]));
    expectSentMessageOnScreen();
    expect(useStore.getState().pendingUserUploads.get(LEADER)).toBeUndefined();
  });

  it("when its echo comes before the window, which a side chat's does", () => {
    render(<MessageFeed sessionId={LEADER} threadKey={THREAD} projectThreadRoutes />);
    send();
    receive({ ...sentMessage(), history_index: 0, viewKeys: [THREAD] } as never);
    expectSentMessageOnScreen();
    receive({ type: "user_message_ack", client_msg_id: CLIENT_ID });
    expectSentMessageOnScreen();
    receive(threadWindow(THREAD, [sentMessage()]));
    expectSentMessageOnScreen();
  });

  it("when Codex takes it from the queue before the window comes", () => {
    receive({ type: "session_init", session: leaderSession("codex") });
    render(<MessageFeed sessionId={LEADER} threadKey={THREAD} projectThreadRoutes />);
    send();
    const queued = {
      id: "user-1",
      content: TEXT,
      timestamp: 1_000,
      cancelable: true,
      clientMsgId: CLIENT_ID,
      threadKey: THREAD,
      viewKeys: [THREAD],
    };
    receive({ type: "codex_pending_inputs", inputs: [queued] });
    expectSentMessageOnScreen();
    receive({ type: "user_message_ack", client_msg_id: CLIENT_ID });
    expectSentMessageOnScreen();
    receive({ type: "codex_pending_inputs", inputs: [] });
    expectSentMessageOnScreen();
    receive(threadWindow(THREAD, [sentMessage()]));
    expectSentMessageOnScreen();
  });

  it("goes back to the composer when a queued Codex message is cancelled before the window comes", () => {
    // Leaving the queue usually means Codex took it; a cancel says otherwise right after.
    render(<MessageFeed sessionId={LEADER} threadKey={THREAD} projectThreadRoutes />);
    send();
    const input = { id: "user-1", content: TEXT, timestamp: 1_000, cancelable: true, clientMsgId: CLIENT_ID };
    receive({ type: "codex_pending_inputs", inputs: [input] });
    receive({ type: "codex_pending_inputs", inputs: [] });
    receive({ type: "codex_pending_input_cancelled", input });
    expect(screen.queryByText(TEXT)).not.toBeInTheDocument();
    expect(useStore.getState().composerDrafts.get(LEADER)?.text).toBe(TEXT);
  });

  it("ends the copy at the server's answer once the thread is loaded, also for a message without an echo", () => {
    // A typed answer to a question is acknowledged but never becomes a message of its own.
    receive(threadWindow(THREAD, [sentMessage({ id: "older", client_msg_id: undefined, content: "Earlier" })]));
    render(<MessageFeed sessionId={LEADER} threadKey={THREAD} projectThreadRoutes />);
    send();
    receive({ type: "user_message_ack", client_msg_id: CLIENT_ID });
    expect(screen.queryByText(TEXT)).not.toBeInTheDocument();
  });

  it("shows once in All Threads, which gets the message itself", () => {
    receive({
      type: "history_window_sync",
      messages: [sentMessage({ id: "older", client_msg_id: undefined, content: "Earlier" })],
      window: {
        from_turn: 0,
        turn_count: 1,
        total_turns: 1,
        has_older_items: false,
        has_newer_items: false,
        start_index: 0,
        section_turn_count: 10,
        visible_section_count: 1,
      },
    });
    render(<MessageFeed sessionId={LEADER} threadKey="all" projectThreadRoutes />);
    send();
    receive({ ...sentMessage(), history_index: 1, viewKeys: [THREAD] } as never);
    receive({ type: "user_message_ack", client_msg_id: CLIENT_ID });
    expect(screen.getAllByText(TEXT)).toHaveLength(1);
  });

  it("while its thread becomes a quest's, until the view moves on to the quest", () => {
    // The leader files a quest for the message: the thread's messages move to the quest, and the
    // thread's own window would come back empty while the quest's is still on its way.
    act(() =>
      rememberThreads(LEADER, [
        { id: "aaaa1111-0", key: THREAD, name: "Slides", leaderId: LEADER, createdAt: 1, activityAt: 1 },
      ]),
    );
    receive(threadWindow(THREAD, [sentMessage()]));
    render(<MessageFeed sessionId={LEADER} threadKey={THREAD} projectThreadRoutes />);
    expectSentMessageOnScreen();
    sendToSession.mockClear();

    const questRef = { threadKey: QUEST, questId: QUEST, source: "explicit" as const, attachedAt: 2_000 };
    const moved = sentMessage({ threadRefs: [...sentMessage().threadRefs!, questRef] });
    receive({
      type: "thread_attachment_update",
      version: 1,
      updateId: "update-1",
      timestamp: 2_000,
      attachedAt: 2_000,
      attachedBy: LEADER,
      historyLength: 2,
      affectedThreadKeys: ["main", THREAD, QUEST],
      maxChangedMessages: 100,
      updates: [
        {
          target: { threadKey: QUEST, questId: QUEST },
          source: { threadKey: THREAD },
          sourceBecameTarget: true,
          markers: [],
          markerHistoryIndices: [],
          changedMessages: [{ historyIndex: 0, messageId: "user-1", threadRefs: moved.threadRefs!, viewKeys: [QUEST] }],
          ranges: ["0"],
          count: 1,
        },
      ],
    });
    expectSentMessageOnScreen();
    // It doesn't ask for the emptied thread, and one the server sends anyway changes nothing.
    expect(sendToSession.mock.calls.filter(([, message]) => message.type === "thread_window_request")).toEqual([]);
    receive(threadWindow(THREAD, []));
    expectSentMessageOnScreen();
  });
});
