import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLOSED_TERMINAL_MS, TerminalManager, UNATTENDED_TERMINAL_MS } from "./terminal-manager.js";

type SpawnTerminalOptions = Parameters<typeof Bun.spawn>[1];

describe("TerminalManager", () => {
  let spawnOptions: SpawnTerminalOptions | undefined;
  let fakeTerminal: {
    write: ReturnType<typeof vi.fn>;
    resize: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
  };
  let fakeProc: {
    pid: number;
    exitCode: number;
    exited: Promise<number>;
    kill: ReturnType<typeof vi.fn>;
    terminal: typeof fakeTerminal;
  };

  // Real folders: the manager refuses to start a shell in one that does not exist.
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "terminal-manager-"));
    await mkdir(join(root, "a"));
    await mkdir(join(root, "b"));
    fakeTerminal = {
      write: vi.fn(),
      resize: vi.fn(),
      close: vi.fn(),
    };
    fakeProc = {
      pid: 1234,
      exitCode: 0,
      exited: Promise.resolve(0),
      kill: vi.fn(),
      terminal: fakeTerminal,
    };
    spawnOptions = undefined;
    vi.spyOn(Bun, "spawn").mockImplementation(((_cmd: string[], opts?: SpawnTerminalOptions) => {
      spawnOptions = opts;
      return fakeProc as unknown as ReturnType<typeof Bun.spawn>;
    }) as typeof Bun.spawn);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(root, { recursive: true, force: true });
  });

  it("replays buffered output to a socket that attaches after spawn", () => {
    const manager = new TerminalManager();
    const terminalId = manager.spawn("session-a", root);
    const ws = { data: { client: "page", from: null }, sendBinary: vi.fn(), send: vi.fn() } as any;

    ((spawnOptions as any)?.terminal?.data as ((terminal: unknown, data: Uint8Array) => void) | undefined)?.(
      fakeTerminal,
      new Uint8Array([36, 32]),
    );
    manager.addBrowserSocket(terminalId, ws);

    expect(ws.sendBinary).toHaveBeenCalledWith(expect.any(Uint8Array));
  });

  it("keeps separate long-lived terminals per session key", () => {
    const manager = new TerminalManager();

    const first = manager.spawn("session-a", join(root, "a"));
    const second = manager.spawn("session-b", join(root, "b"));

    expect(first).not.toBe(second);
    expect(manager.getInfo("session-a")).toEqual({ id: first, cwd: join(root, "a"), hostId: null });
    expect(manager.getInfo("session-b")).toEqual({ id: second, cwd: join(root, "b"), hostId: null });
  });

  // Bun crashes the whole server when a PTY spawn fails, so a missing folder
  // must be refused before any spawn is attempted.
  it("refuses a missing folder without spawning", () => {
    const manager = new TerminalManager();

    expect(() => manager.spawn("session-a", join(root, "missing"))).toThrow(/Cannot open a terminal/);
    expect(Bun.spawn).not.toHaveBeenCalled();
    expect(manager.getInfo("session-a")).toBeNull();
  });

  // A page keeps its screen through a dropped connection: it says how much it has and gets the rest.
  describe("pages coming and going", () => {
    /** A page's socket, recording what the server sends it. */
    function page(client: string, options: { from?: number; takesOver?: boolean } = {}) {
      const socket = {
        data: { kind: "terminal", terminalId: "", client, from: options.from ?? null, takesOver: !!options.takesOver },
        text: "",
        messages: [] as Array<Record<string, unknown>>,
        sendBinary(chunk: Uint8Array) {
          socket.text += new TextDecoder().decode(chunk);
        },
        send(message: string) {
          socket.messages.push(JSON.parse(message));
        },
        close: vi.fn(),
      };
      return socket;
    }
    const print = (text: string) => (spawnOptions as any).terminal.data(fakeTerminal, new TextEncoder().encode(text));
    /** The shell keeps running, unlike the default fixture's. */
    beforeEach(() => {
      fakeProc.exited = new Promise(() => {});
    });
    afterEach(() => vi.useRealTimers());

    it("sends a reconnecting page only what it missed", () => {
      const manager = new TerminalManager();
      const id = manager.spawn("window:main", root);
      const first = page("a");
      manager.addBrowserSocket(id, first as any);
      print("hello");
      manager.removeBrowserSocket(id, first as any);
      print(" world");
      const second = page("a", { from: 5 });
      manager.addBrowserSocket(id, second as any);
      expect(second.messages[0]).toEqual({ type: "attached", offset: 5, reset: false, shownBefore: 5 });
      expect(second.text).toBe(" world");
      // A new page gets all of it.
      const other = page("b");
      manager.addBrowserSocket(id, other as any);
      expect(other.messages[0]).toEqual({ type: "attached", offset: 0, reset: true, shownBefore: 11 });
      expect(other.text).toBe("hello world");
    });

    it("tells a page whose terminal is gone, instead of leaving it waiting", () => {
      const late = page("a");
      new TerminalManager().addBrowserSocket("ended", late as any);
      expect(late.messages).toEqual([{ type: "gone" }]);
      expect(late.close).toHaveBeenCalled();
    });

    it("keeps the shell for days without a page, and ends it soon after its window closed", () => {
      vi.useFakeTimers();
      const manager = new TerminalManager();
      const id = manager.spawn("window:main", root);
      const asleep = page("a");
      manager.addBrowserSocket(id, asleep as any);
      manager.removeBrowserSocket(id, asleep as any);
      vi.advanceTimersByTime(UNATTENDED_TERMINAL_MS - 1);
      expect(manager.getInfo("window:main")?.id).toBe(id);

      // A reload says it is closing too, and comes back in time.
      const back = page("a", { from: 0 });
      manager.addBrowserSocket(id, back as any);
      manager.closePage(id, "a");
      manager.removeBrowserSocket(id, back as any);
      vi.advanceTimersByTime(CLOSED_TERMINAL_MS - 1);
      const reloaded = page("b");
      manager.addBrowserSocket(id, reloaded as any);
      vi.advanceTimersByTime(CLOSED_TERMINAL_MS * 2);
      expect(manager.getInfo("window:main")?.id).toBe(id);

      // Closed for good; here the socket closes before the page's word arrives.
      manager.removeBrowserSocket(id, reloaded as any);
      manager.closePage(id, "b");
      vi.advanceTimersByTime(CLOSED_TERMINAL_MS);
      expect(manager.getInfo("window:main")).toBeNull();
      expect(fakeProc.kill).toHaveBeenCalledWith("SIGTERM");
    });

    it("moves the terminal to a new window, whose shell outlives the old window's closing", () => {
      vi.useFakeTimers();
      const manager = new TerminalManager();
      const id = manager.spawn("window:main", root);
      const old = page("old", { takesOver: true });
      manager.addBrowserSocket(id, old as any);
      const next = page("next", { takesOver: true });
      manager.addBrowserSocket(id, next as any);
      expect(old.messages.at(-1)).toEqual({ type: "moved" });
      expect(old.close).toHaveBeenCalled();
      manager.closePage(id, "old");
      manager.removeBrowserSocket(id, old as any);
      vi.advanceTimersByTime(CLOSED_TERMINAL_MS * 2);
      expect(manager.getInfo("window:main")?.id).toBe(id);
    });
  });
});
