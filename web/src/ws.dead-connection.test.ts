// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
// Each test loads its own modules; the ones before must not answer its page events.
const pageListeners: Array<[string, EventListenerOrEventListenerObject]> = [];
const addPageListener = document.addEventListener.bind(document);

beforeEach(async () => {
  document.addEventListener = (type: string, listener: EventListenerOrEventListenerObject) => {
    pageListeners.push([type, listener]);
    addPageListener(type, listener);
  };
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
  for (const [type, listener] of pageListeners.splice(0)) document.removeEventListener(type, listener);
  vi.useRealTimers();
});

// The Threads list on the phone stayed old after the app came back: its connection had died while the
// phone slept, the browser still called it open, and nothing asked. The same can happen in use, when
// the phone changes networks.
function fireMessage(data: Record<string, unknown>) {
  lastWs.onmessage!({ data: JSON.stringify(data) });
}

describe("a connection that died without closing", () => {
  let visibilityState: DocumentVisibilityState;
  const show = (state: DocumentVisibilityState) => {
    visibilityState = state;
    document.dispatchEvent(new Event("visibilitychange"));
  };
  const pings = (ws: MockWebSocket) => ws.send.mock.calls.filter(([raw]) => JSON.parse(raw).type === "ping").length;

  function connected() {
    useStore
      .getState()
      .setSdkSessions([{ sessionId: "s1", cwd: "/tmp/s1", createdAt: 1, archived: false, state: "connected" }]);
    useStore.getState().setCurrentSession("s1");
    wsModule.connectSession("s1");
    lastWs.onopen!(new Event("open"));
    return lastWs;
  }

  beforeEach(() => {
    visibilityState = "visible";
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibilityState });
  });

  it("is replaced shortly after the page comes back, unless the server answers", () => {
    const alive = connected();
    show("hidden");
    vi.advanceTimersByTime(5_000);
    show("visible");
    expect(pings(alive)).toBe(1);
    fireMessage({ type: "pong" });
    vi.advanceTimersByTime(4_000);
    expect(MockWebSocket.instances).toHaveLength(1);

    show("hidden");
    show("visible");
    // A message that was on its way before the connection died proves nothing; it only allows more time.
    vi.advanceTimersByTime(2_000);
    fireMessage({ type: "keep_alive" });
    vi.advanceTimersByTime(2_000);
    expect(MockWebSocket.instances).toHaveLength(1);
    vi.advanceTimersByTime(1_000);
    expect(MockWebSocket.instances).toHaveLength(2);
    // The new connection opened and the old one still says nothing.
    lastWs.onopen!(new Event("open"));
    expect(alive.close).toHaveBeenCalled();
    expect(lastWs.close).not.toHaveBeenCalled();
    expect(lastWs.send.mock.calls.map(([raw]) => JSON.parse(raw).type)).toContain("session_subscribe");
  });

  // On a plane's Wi-Fi the connection was cut every 15 seconds in the middle of the first download, and
  // each new one began it again: the page never finished loading.
  it("is kept when it was only slow: whatever arrives drops the second connection", () => {
    const slow = connected();
    vi.advanceTimersByTime(15_500);
    expect(MockWebSocket.instances).toHaveLength(2);
    const second = lastWs;
    // One frame of a large message: the page can't read it yet, but the connection works.
    slow.onmessage!({ data: new Uint8Array([1, 120, 156]).buffer } as never);
    expect(second.close).toHaveBeenCalled();
    second.onopen!(new Event("open"));
    expect(slow.close).not.toHaveBeenCalled();
    // While frames keep coming, nothing is replaced.
    for (let i = 0; i < 20; i++) {
      vi.advanceTimersByTime(3_000);
      slow.onmessage!({ data: new Uint8Array([1, 0]).buffer } as never);
    }
    expect(MockWebSocket.instances).toHaveLength(2);
  });

  it("is noticed in use by the next heartbeat", () => {
    connected();
    vi.advanceTimersByTime(10_000);
    fireMessage({ type: "pong" });
    vi.advanceTimersByTime(14_000);
    expect(MockWebSocket.instances).toHaveLength(1);
    vi.advanceTimersByTime(2_000);
    expect(MockWebSocket.instances).toHaveLength(2);
  });

  it("is asked again when the page slept through the wait", () => {
    const ws = connected();
    show("visible");
    // Timers stop while the page sleeps, then fire late.
    vi.setSystemTime(Date.now() + 60_000);
    vi.advanceTimersByTime(2_500);
    expect(pings(ws)).toBe(2);
    expect(MockWebSocket.instances).toHaveLength(1);
  });

  it("does not wait on a connection attempt that hangs", () => {
    wsModule.connectSession("s1");
    lastWs.readyState = MockWebSocket.CONNECTING;
    vi.advanceTimersByTime(9_000);
    expect(MockWebSocket.instances).toHaveLength(1);
    vi.advanceTimersByTime(1_500);
    expect(MockWebSocket.instances).toHaveLength(2);
    // Whichever opens first is used: here the first one after all.
    const [first, second] = MockWebSocket.instances;
    first!.readyState = MockWebSocket.OPEN;
    first!.onopen!(new Event("open"));
    expect(second!.close).toHaveBeenCalled();
    expect(first!.close).not.toHaveBeenCalled();
  });

  // A phone closes the connection right after waking; the usual two seconds of backoff kept the list old.
  it("reconnects at once when a connection that had held drops, and backs off after that", () => {
    const ws = connected();
    vi.advanceTimersByTime(6_000);
    ws.readyState = MockWebSocket.CLOSED;
    ws.onclose!();
    vi.advanceTimersByTime(300);
    expect(MockWebSocket.instances).toHaveLength(2);
    lastWs.readyState = MockWebSocket.CLOSED;
    lastWs.onclose!();
    vi.advanceTimersByTime(1_500);
    expect(MockWebSocket.instances).toHaveLength(2);
    vi.advanceTimersByTime(1_000);
    expect(MockWebSocket.instances).toHaveLength(3);
  });
});
