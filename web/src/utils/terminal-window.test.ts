// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setTouchDeviceForTest } from "../components/test-match-media.js";
import { useStore } from "../store.js";
import { parseHash } from "./routing.js";

// The terminal button opens the terminal in a window of its own and then keeps bringing that window
// forward: the user comes back to the command they left there, whatever session is on screen.

const openedWindow = () => ({ closed: false, focus: vi.fn() });
let open: ReturnType<typeof vi.fn>;

/** A fresh module each time: it remembers the window it opened. */
async function load() {
  vi.resetModules();
  vi.doMock("../store.js", () => ({ useStore }));
  return import("./terminal-window.js");
}

beforeEach(() => {
  localStorage.clear();
  window.location.hash = "#/session/remote";
  setTouchDeviceForTest(false);
  open = vi.fn(openedWindow);
  vi.stubGlobal("open", open);
  useStore.getState().reset();
  useStore.getState().setSdkSessions([
    { sessionId: "remote", state: "connected", cwd: "/srv/app", createdAt: 1, hostId: "host-1" },
    { sessionId: "local", state: "connected", cwd: "/home/app", createdAt: 1 },
  ]);
  useStore.setState({ currentSessionId: "remote" });
});

const openedRoutes = () => open.mock.calls.map(([url]) => parseHash(new URL(url as string, "http://t").hash));

describe("openTerminalForCurrentSession", () => {
  it("starts where the session's files are, then brings that window forward", async () => {
    const { openTerminalForCurrentSession } = await load();
    openTerminalForCurrentSession();
    expect(openedRoutes()).toEqual([
      { page: "terminal-window", name: "main", place: { cwd: "/srv/app", hostId: "host-1" } },
    ]);
    const first = open.mock.results[0]!.value as ReturnType<typeof openedWindow>;
    first.focus.mockClear();
    useStore.setState({ currentSessionId: "local" });
    openTerminalForCurrentSession();
    expect(open).toHaveBeenCalledTimes(1);
    expect(first.focus).toHaveBeenCalledTimes(1);
    // Closed by the user: the next press opens it again, here.
    first.closed = true;
    openTerminalForCurrentSession();
    expect(openedRoutes().at(-1)).toMatchObject({ name: "main", place: { cwd: "/home/app", hostId: null } });
  });

  it("opens another terminal on Cmd/Ctrl-click, and leaves the first one the button's", async () => {
    const { openTerminalForCurrentSession, terminalWindowKey } = await load();
    openTerminalForCurrentSession();
    openTerminalForCurrentSession({ shiftKey: false, altKey: false, metaKey: false, ctrlKey: true } as MouseEvent);
    const [main, another] = openedRoutes() as Array<{ name: string }>;
    expect(another!.name).not.toBe(main!.name);
    expect(terminalWindowKey(another!.name)).not.toBe(terminalWindowKey());
    // The same browser keeps its keys, so a reopened window finds its terminal.
    expect(terminalWindowKey()).toBe(terminalWindowKey());
    openTerminalForCurrentSession();
    expect(open).toHaveBeenCalledTimes(2);
  });

  it("opens the page when the browser blocks the window, and on a phone", async () => {
    const { openTerminalForCurrentSession } = await load();
    open.mockReturnValue(null);
    openTerminalForCurrentSession();
    expect(window.location.hash).toContain("view=terminal");
    window.location.hash = "#/session/remote";
    open.mockClear();
    setTouchDeviceForTest(true);
    openTerminalForCurrentSession();
    expect(open).not.toHaveBeenCalled();
    expect(window.location.hash).toContain("view=terminal");
  });
});
