// @vitest-environment jsdom

import type { SessionState } from "./types.js";

// Mock the names utility before any imports
vi.mock("./utils/names.js", () => ({
  generateUniqueSessionName: vi.fn(() => "Test Session"),
}));

const getDiffStatsMock = vi.fn().mockResolvedValue({ stats: {} });
const listSessionsMock = vi.fn().mockResolvedValue([]);
const playNotificationSoundMock = vi.hoisted(() => vi.fn());

// Mock the API module so PostHog doesn't break in jsdom
vi.mock("./api.js", () => ({
  api: {
    getDiffStats: getDiffStatsMock,
    listSessions: listSessionsMock,
  },
}));

vi.mock("./utils/notification-sound.js", () => ({
  playNotificationSound: playNotificationSoundMock,
}));

let wsModule: typeof import("./ws.js");
let useStore: typeof import("./store.js").useStore;

// ---------------------------------------------------------------------------
// MockWebSocket
// ---------------------------------------------------------------------------
let lastWs: InstanceType<typeof MockWebSocket>;

class MockWebSocket {
  static instances: MockWebSocket[] = [];
  static OPEN = 1;
  static CLOSED = 3;
  static CONNECTING = 0;
  static CLOSING = 2;
  OPEN = 1;
  CLOSED = 3;
  CONNECTING = 0;
  CLOSING = 2;
  readyState = MockWebSocket.OPEN;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  url: string;
  /** The connection itself is alive: pings are answered, whatever happens to a message. */
  send = vi.fn((raw: string) => {
    if (JSON.parse(raw).type === "ping") this.onmessage?.({ data: JSON.stringify({ type: "pong" }) });
  });
  close = vi.fn();

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    lastWs = this;
  }
}

vi.stubGlobal("WebSocket", MockWebSocket);
vi.stubGlobal("location", { protocol: "http:", host: "localhost:3456" });

// ---------------------------------------------------------------------------
// Fresh module state for each test
// ---------------------------------------------------------------------------
beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  getDiffStatsMock.mockReset();
  getDiffStatsMock.mockResolvedValue({ stats: {} });
  listSessionsMock.mockReset();
  listSessionsMock.mockResolvedValue([]);
  playNotificationSoundMock.mockReset();
  MockWebSocket.instances = [];

  const storeModule = await import("./store.js");
  useStore = storeModule.useStore;
  useStore.getState().reset();
  localStorage.clear();

  wsModule = await import("./ws.js");
});

afterEach(() => {
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function makeSession(id: string): SessionState {
  return {
    session_id: id,
    model: "claude-opus-4-20250514",
    cwd: "/home/user",
    tools: ["Bash", "Read"],
    permissionMode: "default",
    claude_code_version: "2.1.0",
    mcp_servers: [],
    agents: [],
    slash_commands: [],
    skills: [],
    total_cost_usd: 0,
    num_turns: 0,
    context_used_percent: 0,
    is_compacting: false,
    git_branch: "main",
    is_worktree: false,
    is_containerized: false,
    repo_root: "/home/user",
    git_ahead: 0,
    git_behind: 0,
    total_lines_added: 0,
    total_lines_removed: 0,
  };
}

function serializeIncomingTestMessage(data: Record<string, unknown>): string {
  if (data.type !== "authoritative_history_fixture") return JSON.stringify(data);
  const messages = Array.isArray(data.messages) ? data.messages : [];
  return JSON.stringify({
    type: "history_sync",
    frozen_base_count: 0,
    frozen_base_history_index: 0,
    frozen_delta: messages,
    hot_messages: [],
    frozen_count: messages.length,
    expected_frozen_hash: "test-frozen-hash",
    expected_full_hash: "test-full-hash",
  });
}

function fireMessage(data: Record<string, unknown>) {
  lastWs.onmessage!({ data: serializeIncomingTestMessage(data) });
}

// ===========================================================================
// A user message the server rejects: the sender is told, so its message never sits at
// "Sending..." forever (Ask in new thread did, when its passage was rejected).
// ===========================================================================
describe("user_message_rejected", () => {
  it("marks the pending copy failed, keeping it ready to retry", () => {
    wsModule.connectSession("s1");
    fireMessage({ type: "session_init", session: makeSession("s1") });
    useStore.getState().addPendingUserUpload("s1", {
      id: "pending-7",
      content: "How is that enforced?",
      timestamp: Date.now(),
      stage: "delivering",
      images: [],
      prepared: { deliveryContent: "How is that enforced?", imageRefs: [] },
    });

    fireMessage({
      type: "user_message_rejected",
      client_msg_id: "pending-7",
      content: "How is that enforced?",
      message: "The server couldn't accept this message",
    });

    expect(useStore.getState().pendingUserUploads.get("s1")).toEqual([
      expect.objectContaining({
        id: "pending-7",
        stage: "failed",
        error: "The server couldn't accept this message",
        prepared: { deliveryContent: "How is that enforced?", imageRefs: [] },
      }),
    ]);
  });
});

// Every message this browser sends keeps a pending copy until the server answers for it, so none is
// lost unseen: one sent into a connection that died without the browser noticing (Jiayi's Wi-Fi
// switch) is sent again on a fresh connection, or shows as not delivered.
describe("pending copy of a sent message", () => {
  function addPending(id: string) {
    useStore.getState().addPendingUserUpload("s1", {
      id,
      content: "On it",
      timestamp: Date.now(),
      stage: "delivering",
      images: [],
      prepared: { deliveryContent: "On it", imageRefs: [] },
    });
  }
  const pending = (id: string) =>
    useStore
      .getState()
      .pendingUserUploads.get("s1")
      ?.find((upload) => upload.id === id);

  it("ends when the server acknowledges a message it took without echoing it", () => {
    // A typed answer to a question, or a resent copy the server already had, gets no echo.
    wsModule.connectSession("s1");
    fireMessage({ type: "session_init", session: makeSession("s1") });
    addPending("pending-1");

    fireMessage({ type: "user_message_ack", client_msg_id: "pending-1" });

    expect(pending("pending-1")).toBeUndefined();
  });

  it("reconnects when the server doesn't answer, then shows a resent copy still unanswered as not delivered", () => {
    useStore.setState({ sdkSessions: [{ sessionId: "s1", archived: false } as never] });
    wsModule.connectSession("s1");
    const first = lastWs;
    first.onopen?.(new Event("open"));
    addPending("pending-2");
    wsModule.sendToSession("s1", { type: "user_message", content: "On it", client_msg_id: "pending-2" });

    // The socket still says open but nothing comes back: take the connection for dead.
    vi.advanceTimersByTime(wsModule.UNCONFIRMED_SEND_TIMEOUT_MS);
    expect(first.close).toHaveBeenCalled();
    expect(lastWs).not.toBe(first);
    lastWs.onopen?.(new Event("open"));
    const resent = lastWs.send.mock.calls.map(([json]) => JSON.parse(json as string));
    expect(resent).toContainEqual(expect.objectContaining({ type: "user_message", client_msg_id: "pending-2" }));
    expect(pending("pending-2")?.stage).toBe("delivering");

    // Unanswered on a fresh connection too: say so instead of reconnecting again and again.
    vi.advanceTimersByTime(wsModule.UNCONFIRMED_SEND_TIMEOUT_MS);
    expect(pending("pending-2")).toMatchObject({ stage: "failed", error: "The server didn't confirm this message" });
    expect(MockWebSocket.instances).toHaveLength(2);
  });

  it("leaves a message the server answered alone", () => {
    wsModule.connectSession("s1");
    lastWs.onopen?.(new Event("open"));
    addPending("pending-3");
    wsModule.sendToSession("s1", { type: "user_message", content: "On it", client_msg_id: "pending-3" });
    fireMessage({ type: "user_message_ack", client_msg_id: "pending-3" });

    vi.advanceTimersByTime(wsModule.UNCONFIRMED_SEND_TIMEOUT_MS);
    expect(MockWebSocket.instances).toHaveLength(1);
  });
});

// A Scribe filing a thread (or any thread change) reaches an open Threads menu at once: the server
// says the leader's threads changed, and a browser that has them reloads them.
describe("leader_threads_changed", () => {
  it("reloads the leader's threads when this browser has them, and leaves other leaders alone", async () => {
    const topics = await import("./utils/leader-threads.js");
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ threads: [] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    topics.rememberThreads("leader-a", [
      { id: "aaaa", key: "topic:aaaa", name: "Old name", leaderId: "leader-a", createdAt: 1, activityAt: 1 },
    ]);
    wsModule.connectSession("s1");
    fireMessage({ type: "session_init", session: makeSession("s1") });

    fireMessage({ type: "leader_threads_changed", leaderId: "leader-b" });
    expect(fetchMock).not.toHaveBeenCalled();
    fireMessage({ type: "leader_threads_changed", leaderId: "leader-a" });
    expect(fetchMock).toHaveBeenCalledWith("/api/topics/threads?leader=leader-a", expect.anything());
    vi.unstubAllGlobals();
    vi.stubGlobal("WebSocket", MockWebSocket);
    vi.stubGlobal("location", { protocol: "http:", host: "localhost:3456" });
  });
});
