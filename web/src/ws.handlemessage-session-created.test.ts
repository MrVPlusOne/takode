// @vitest-environment jsdom

import type { SessionState, PermissionRequest, ContentBlock, BrowserIncomingMessage, SdkSessionInfo } from "./types.js";
import { computeHistoryMessagesSyncHash } from "../shared/history-sync-hash.js";
import { HISTORY_WINDOW_SECTION_TURN_COUNT, HISTORY_WINDOW_VISIBLE_SECTION_COUNT } from "../shared/history-window.js";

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
  send = vi.fn();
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

function fireMessage(data: Record<string, unknown>) {
  lastWs.onmessage!({ data: JSON.stringify(data) });
}

// ===========================================================================
// Connection
// ===========================================================================
describe("handleMessage: session_created", () => {
  it("refreshes sdk sessions without opening sockets for every listed session", async () => {
    useStore
      .getState()
      .setSdkSessions([{ sessionId: "archived-loaded", state: "exited", cwd: "/tmp/z", createdAt: 1, archived: true }]);
    listSessionsMock.mockResolvedValueOnce([
      { sessionId: "s-new-1", cwd: "/tmp/a", createdAt: Date.now(), archived: false },
      { sessionId: "s-new-2", cwd: "/tmp/b", createdAt: Date.now(), archived: false },
    ]);

    wsModule.connectSession("s-origin");
    fireMessage({ type: "session_created", session_id: "s-new-1" });
    // session_created is debounced (1s) to coalesce rapid bursts
    vi.advanceTimersByTime(1000);
    await Promise.resolve();

    expect(listSessionsMock).toHaveBeenCalledTimes(1);
    expect(listSessionsMock).toHaveBeenCalledWith({ includeArchived: false });
    expect(useStore.getState().sdkSessions.map((s) => s.sessionId)).toEqual(["s-new-1", "s-new-2", "archived-loaded"]);
    expect(MockWebSocket.instances).toHaveLength(1);
    expect(MockWebSocket.instances[0]?.url).toBe("ws://localhost:3456/ws/browser/s-origin?packed=1");

    const { getFrontendPerfEntries } = await import("./utils/frontend-perf-recorder.js");
    expect(getFrontendPerfEntries()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "session_created_refresh",
          sessionId: "s-origin",
          createdSessionId: "s-new-1",
          sessionCount: 2,
          ok: true,
        }),
      ]),
    );
  });

  it("reconciles archived-session broadcasts with an active-only backend snapshot", async () => {
    useStore.getState().setSdkSessions([
      { sessionId: "active-to-archive", state: "connected", cwd: "/tmp/a", createdAt: 1, archived: false },
      { sessionId: "archived-loaded", state: "exited", cwd: "/tmp/z", createdAt: 2, archived: true },
    ]);
    listSessionsMock.mockResolvedValueOnce([
      { sessionId: "still-active", cwd: "/tmp/b", createdAt: 3, archived: false },
    ]);

    wsModule.connectSession("s-origin");
    fireMessage({ type: "session_archived", session_id: "active-to-archive", archivedAt: 1234 });
    await Promise.resolve();
    await Promise.resolve();

    expect(listSessionsMock).toHaveBeenCalledTimes(1);
    expect(listSessionsMock).toHaveBeenCalledWith({ includeArchived: false });
    expect(useStore.getState().sdkSessions).toEqual([
      expect.objectContaining({ sessionId: "still-active", archived: false }),
      expect.objectContaining({ sessionId: "active-to-archive", archived: true, archivedAt: 1234 }),
      expect.objectContaining({ sessionId: "archived-loaded", archived: true }),
    ]);

    const { getFrontendPerfEntries } = await import("./utils/frontend-perf-recorder.js");
    expect(getFrontendPerfEntries()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "session_archived_refresh",
          sessionId: "s-origin",
          archivedSessionId: "active-to-archive",
          sessionCount: 1,
          ok: true,
        }),
      ]),
    );
  });

  it("does not let an older session refresh resurrect a server-confirmed archive", async () => {
    useStore
      .getState()
      .setSdkSessions([
        { sessionId: "active-to-archive", state: "connected", cwd: "/tmp/a", createdAt: 1, archived: false },
      ]);
    let resolveStaleRefresh: (sessions: SdkSessionInfo[]) => void = () => {};
    const staleRefresh = new Promise<SdkSessionInfo[]>((resolve) => {
      resolveStaleRefresh = resolve;
    });
    listSessionsMock
      .mockReturnValueOnce(staleRefresh)
      .mockResolvedValueOnce([
        { sessionId: "still-active", state: "connected", cwd: "/tmp/b", createdAt: 2, archived: false },
      ]);

    wsModule.connectSession("s-origin");
    fireMessage({ type: "session_created", session_id: "new-session" });
    vi.advanceTimersByTime(1000);
    await Promise.resolve();
    expect(listSessionsMock).toHaveBeenCalledTimes(1);

    // The archive arrives while an older active-only snapshot is still in flight.
    // Its stale response must not restore the archived row, and a trailing
    // backend reconciliation must still run after the coalesced refresh.
    fireMessage({ type: "session_archived", session_id: "active-to-archive", archivedAt: 1234 });
    expect(useStore.getState().sdkSessions).toEqual([
      expect.objectContaining({ sessionId: "active-to-archive", archived: true, archivedAt: 1234 }),
    ]);

    resolveStaleRefresh([
      { sessionId: "active-to-archive", state: "connected", cwd: "/tmp/a", createdAt: 1, archived: false },
    ]);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(listSessionsMock).toHaveBeenCalledTimes(2);
    await Promise.resolve();
    await Promise.resolve();
    expect(useStore.getState().sdkSessions).toEqual([
      expect.objectContaining({ sessionId: "still-active", archived: false }),
      expect.objectContaining({ sessionId: "active-to-archive", archived: true, archivedAt: 1234 }),
    ]);
  });

  it("records tree_groups_update diagnostics for spawn refresh bursts", async () => {
    wsModule.connectSession("s-origin");

    fireMessage({
      type: "tree_groups_update",
      treeGroups: [{ id: "leaders", name: "Leaders" }],
      treeAssignments: { "leader-1": "leaders", "worker-1": "leaders" },
      treeNodeOrder: { leaders: ["leader-1", "worker-1"] },
    });

    const { getFrontendPerfEntries } = await import("./utils/frontend-perf-recorder.js");
    expect(getFrontendPerfEntries()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "tree_groups_update_apply",
          sessionId: "s-origin",
          groupCount: 1,
          assignmentCount: 2,
          nodeOrderParentCount: 1,
          nodeOrderChildCount: 2,
        }),
      ]),
    );
  });
});
