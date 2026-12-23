// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, createEvent, fireEvent, render, screen } from "@testing-library/react";
import { setTouchDeviceForTest } from "./test-match-media.js";

// The terminal's paste menu. On touch screens a long-press over the terminal
// must offer Paste: iOS shows no menu of its own there, because xterm types
// through a tiny hidden textarea that a long-press never lands on.

const pasted: string[] = [];
const written: string[] = [];
/** Types into the terminal, as xterm reports it. */
let type: (data: string) => void = () => {};
const server = vi.hoisted(() => ({
  getTerminal: vi.fn(),
  spawnTerminal: vi.fn(),
  connectTerminal: vi.fn(),
  connection: { sendInput: vi.fn(), sendResize: vi.fn(), announceClose: vi.fn(), close: vi.fn() },
}));

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    options = {};
    loadAddon() {}
    open() {}
    onData(listener: (data: string) => void) {
      type = listener;
      return { dispose() {} };
    }
    write() {}
    writeln(text: string) {
      written.push(text);
    }
    focus() {}
    reset() {}
    dispose() {}
    paste(text: string) {
      pasted.push(text);
    }
  },
}));
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit() {}
  },
}));
vi.mock("@xterm/xterm/css/xterm.css", () => ({}));
vi.mock("../api.js", () => ({
  api: {
    getTerminal: server.getTerminal,
    spawnTerminal: server.spawnTerminal,
  },
}));
vi.mock("../terminal-ws.js", () => ({
  connectTerminal: server.connectTerminal,
}));
vi.mock("../store.js", () => {
  const state = { colorTheme: "dark" };
  const useStore = (selector: (s: typeof state) => unknown) => selector(state);
  useStore.getState = () => state;
  return { useStore };
});

import { TerminalView } from "./TerminalView.js";

beforeEach(() => {
  pasted.length = 0;
  written.length = 0;
  vi.clearAllMocks();
  server.getTerminal.mockReturnValue(new Promise(() => {}));
  server.spawnTerminal.mockResolvedValue({ terminalId: "new" });
  server.connectTerminal.mockReturnValue(server.connection);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const terminalSurface = () => screen.getByTestId("terminal-surface");

describe("TerminalView paste menu", () => {
  it("opens Paste on a touch long-press and pastes the clipboard into the terminal", async () => {
    setTouchDeviceForTest(true);
    const readText = vi.fn().mockResolvedValue("https://example.test/callback?code=abc");
    vi.stubGlobal("navigator", { ...navigator, clipboard: { readText } });
    vi.useFakeTimers();
    render(<TerminalView cwd="/tmp/project" />);

    fireEvent.touchStart(terminalSurface(), {
      touches: [{ clientX: 50, clientY: 120 }],
    });
    act(() => vi.advanceTimersByTime(500));
    fireEvent.touchEnd(terminalSurface());
    // The menu opens under the finger, not below the full-height terminal.
    const paste = screen.getByRole("button", { name: "Paste" });
    expect((paste.closest(".fixed") as HTMLElement).style.top).toBe("124px");

    // The clipboard is read inside the tap itself, which iOS requires. A real
    // tap starts with touchstart; mouse events iOS emulates on the long-press
    // lift are ignored, even over the menu.
    fireEvent.touchStart(paste, { touches: [{ clientX: 50, clientY: 130 }] });
    fireEvent.touchEnd(paste);
    fireEvent.click(paste);
    expect(readText).toHaveBeenCalledTimes(1);
    await act(async () => {});
    // xterm's paste() applies bracketed paste and line-ending handling.
    expect(pasted).toEqual(["https://example.test/callback?code=abc"]);
    expect(screen.queryByRole("button", { name: "Paste" })).toBeNull();
  });

  it("keeps the browser's own right-click menu on desktop", () => {
    setTouchDeviceForTest(false);
    vi.useFakeTimers();
    render(<TerminalView cwd="/tmp/project" />);

    const contextMenu = createEvent.contextMenu(terminalSurface());
    fireEvent(terminalSurface(), contextMenu);
    expect(contextMenu.defaultPrevented).toBe(false);
    fireEvent.touchStart(terminalSurface(), {
      touches: [{ clientX: 50, clientY: 120 }],
    });
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.queryByRole("button", { name: "Paste" })).toBeNull();
  });
});

describe("a terminal's own window", () => {
  const render_ = async (ownWindow = true) => {
    setTouchDeviceForTest(false);
    server.getTerminal.mockResolvedValue({ active: true, terminalId: "t1", cwd: "/tmp/project", hostId: null });
    const view = render(<TerminalView cwd="/tmp/project" terminalKey="window:b:main" ownWindow={ownWindow} />);
    await act(async () => {});
    return { ...view, handlers: () => server.connectTerminal.mock.calls.at(-1)![1] };
  };
  const closeWindow = () => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented ? "asked" : "closed";
  };

  it("warns before closing only while a command runs, and tells the server when it closes", async () => {
    const { handlers } = await render_();
    expect(server.connectTerminal).toHaveBeenCalledWith("t1", expect.anything(), { ownWindow: true });
    expect(closeWindow()).toBe("closed");
    act(() => handlers().onBusy(true));
    expect(closeWindow()).toBe("asked");
    act(() => handlers().onBusy(false));
    expect(closeWindow()).toBe("closed");
    expect(server.connection.announceClose).not.toHaveBeenCalled();
    window.dispatchEvent(new Event("pagehide"));
    expect(server.connection.announceClose).toHaveBeenCalledTimes(1);
  });

  it("neither warns nor ends the terminal when it is a page of Takode", async () => {
    const { handlers } = await render_(false);
    act(() => handlers().onBusy(true));
    expect(closeWindow()).toBe("closed");
    window.dispatchEvent(new Event("pagehide"));
    expect(server.connection.announceClose).not.toHaveBeenCalled();
  });

  it("says when it lost the server, and starts a new shell on Enter once the old one ended", async () => {
    const { handlers } = await render_();
    act(() => handlers().onConnected(false));
    expect(screen.getByTestId("terminal-reconnecting")).toHaveTextContent("Reconnecting");
    act(() => handlers().onConnected(true));
    expect(screen.queryByTestId("terminal-reconnecting")).toBeNull();

    act(() => type("ls"));
    expect(server.connection.sendInput).toHaveBeenCalledWith("ls");
    act(() => handlers().onEnded(3));
    expect(written.join("")).toContain("Process exited with code 3. Press Enter to start a new one.");
    server.connection.sendInput.mockClear();
    server.getTerminal.mockResolvedValue({ active: false });
    act(() => type("x"));
    await act(async () => type("\r"));
    expect(server.connection.sendInput).not.toHaveBeenCalled();
    expect(server.spawnTerminal).toHaveBeenCalledWith("/tmp/project", 80, 24, "window:b:main", null);
    expect(server.connectTerminal).toHaveBeenLastCalledWith("new", expect.anything(), expect.anything());
  });
});
