// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TerminalServerMessage } from "../shared/terminal-protocol.js";
import { connectTerminal } from "./terminal-ws.js";

// A page keeps its terminal through sleeps, network drops and server restarts: it reconnects by itself
// and names how much output it already has, so the screen it shows stays.

class FakeSocket {
  static OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: Array<Record<string, unknown>> = [];
  onopen?: () => void;
  onmessage?: (event: { data: unknown }) => void;
  onclose?: () => void;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  send(message: string) {
    this.sent.push(JSON.parse(message));
  }
  close() {
    this.readyState = 3;
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  drop() {
    this.readyState = 3;
    this.onclose?.();
  }
  receive(message: TerminalServerMessage) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  output(text: string) {
    this.onmessage?.({ data: new TextEncoder().encode(text).buffer });
  }
  get params() {
    return new URL(this.url).searchParams;
  }
}

const latest = () => FakeSocket.all.at(-1)!;
const connections: Array<{ close: () => void }> = [];

function connect(ownWindow = false) {
  const handlers = {
    onData: vi.fn(),
    onReset: vi.fn(),
    onOpen: vi.fn(),
    onConnected: vi.fn(),
    onBusy: vi.fn(),
    onEnded: vi.fn(),
    onMoved: vi.fn(),
  };
  const connection = connectTerminal("t1", handlers, { ownWindow });
  connections.push(connection);
  latest().open();
  return { handlers, connection };
}

beforeEach(() => {
  vi.useFakeTimers();
  FakeSocket.all = [];
  vi.stubGlobal("WebSocket", FakeSocket);
});

afterEach(() => {
  for (const connection of connections.splice(0)) connection.close();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("connectTerminal", () => {
  it("reconnects after a drop and asks only for the output it missed", () => {
    const { handlers } = connect(true);
    expect(latest().params.get("from")).toBeNull();
    expect(latest().params.get("window")).toBe("1");
    latest().receive({ type: "attached", offset: 0, reset: true, shownBefore: 0 });
    latest().output("hello");
    const page = latest().params.get("client");

    latest().drop();
    expect(handlers.onConnected).toHaveBeenLastCalledWith(false);
    vi.advanceTimersByTime(300);
    expect(FakeSocket.all).toHaveLength(2);
    expect(latest().params.get("from")).toBe("5");
    expect(latest().params.get("client")).toBe(page);
    latest().open();
    latest().receive({ type: "attached", offset: 5, reset: false, shownBefore: 5 });
    latest().output(" world");
    expect(handlers.onConnected).toHaveBeenLastCalledWith(true);
    expect(handlers.onReset).not.toHaveBeenCalled();
    // The server is still away: it keeps trying.
    latest().drop();
    vi.advanceTimersByTime(300);
    latest().drop();
    vi.advanceTimersByTime(1_000);
    expect(FakeSocket.all).toHaveLength(4);
    expect(latest().params.get("from")).toBe("11");
  });

  it("starts over when its own copy can't be continued", () => {
    const { handlers } = connect();
    latest().receive({ type: "attached", offset: 0, reset: true, shownBefore: 0 });
    expect(handlers.onReset).not.toHaveBeenCalled();
    latest().output("old");
    latest().drop();
    vi.advanceTimersByTime(300);
    latest().open();
    latest().receive({ type: "attached", offset: 1_000, reset: true, shownBefore: 1_003 });
    expect(handlers.onReset).toHaveBeenCalledTimes(1);
    // Already shown on some page before: what programs asked the terminal in it was answered then.
    latest().output("abc");
    expect(handlers.onData).toHaveBeenLastCalledWith(expect.anything(), true);
    latest().output("new");
    expect(handlers.onData).toHaveBeenLastCalledWith(expect.anything(), false);
  });

  it("finds a connection that died in its sleep when the user comes back", () => {
    const { handlers } = connect();
    const dead = latest();
    window.dispatchEvent(new Event("focus"));
    expect(dead.sent).toEqual([{ type: "ping" }]);
    vi.advanceTimersByTime(4_000);
    expect(handlers.onConnected).toHaveBeenLastCalledWith(false);
    expect(FakeSocket.all).toHaveLength(2);
    latest().open();
    // A live one answers and stays.
    window.dispatchEvent(new Event("focus"));
    latest().receive({ type: "pong" });
    vi.advanceTimersByTime(10_000);
    expect(FakeSocket.all).toHaveLength(2);
  });

  it.each([
    ["exit", { type: "exit", exitCode: 3 }, 3],
    ["gone", { type: "gone" }, null],
  ] as const)("stops reconnecting once the terminal ended (%s)", (_name, message, code) => {
    const { handlers } = connect();
    latest().receive(message);
    expect(handlers.onEnded).toHaveBeenCalledWith(code);
    latest().drop();
    window.dispatchEvent(new Event("focus"));
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.all).toHaveLength(1);
  });

  it("lets go when another window takes the terminal over", () => {
    const { handlers } = connect();
    latest().receive({ type: "moved" });
    latest().drop();
    vi.advanceTimersByTime(60_000);
    expect(handlers.onMoved).toHaveBeenCalledTimes(1);
    expect(FakeSocket.all).toHaveLength(1);
  });
});
