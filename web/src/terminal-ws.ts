import type { TerminalServerMessage } from "../shared/terminal-protocol.js";

/** Names this page to the server, so a reconnect continues where it was and a reload is told from a close. */
const PAGE_ID = randomId();
const RETRY_DELAYS_MS = [300, 1_000, 2_000, 4_000, 8_000];
/** A connection that doesn't answer for this long is dead: a sleep or a network change leaves it looking open. */
const PONG_TIMEOUT_MS = 4_000;

/** A random ID, also on a plain-HTTP address, where browsers offer no `crypto.randomUUID`. */
export function randomId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export interface TerminalConnectionHandlers {
  /** `answered`: a page already showed this output and answered what programs asked of the terminal in it. */
  onData: (data: Uint8Array, answered: boolean) => void;
  /** The output that follows replaces everything shown so far. */
  onReset: () => void;
  onOpen: () => void;
  onConnected: (connected: boolean) => void;
  onBusy: (busy: boolean) => void;
  /** The terminal ended, with the shell's exit code when it is known. */
  onEnded: (exitCode: number | null) => void;
  /** Another window took the terminal over. */
  onMoved: () => void;
}

export interface TerminalConnection {
  sendInput: (data: string) => void;
  sendResize: (cols: number, rows: number) => void;
  /** Tell the server this page is going away, so the terminal ends soon unless the page comes back (a reload). */
  announceClose: () => void;
  close: () => void;
}

/**
 * Keeps a page connected to a terminal: it reconnects by itself after a sleep, a network drop or a
 * server restart, and then gets only the output it missed. `ownWindow`: the page is the terminal's
 * own window, so other pages showing it let it go.
 */
export function connectTerminal(
  terminalId: string,
  handlers: TerminalConnectionHandlers,
  { ownWindow = false }: { ownWindow?: boolean } = {},
): TerminalConnection {
  let socket: WebSocket | null = null;
  /** Output received so far, in bytes since the terminal started. */
  let received: number | null = null;
  let answeredUpTo = 0;
  let failures = 0;
  let finished = false;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let pongTimer: ReturnType<typeof setTimeout> | null = null;

  const send = (message: object) => {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  };

  const finish = () => {
    finished = true;
    if (retryTimer) clearTimeout(retryTimer);
    if (pongTimer) clearTimeout(pongTimer);
    window.removeEventListener("online", checkConnection);
    window.removeEventListener("focus", checkConnection);
    document.removeEventListener("visibilitychange", checkConnection);
    socket?.close();
  };

  const handleMessage = (message: TerminalServerMessage) => {
    switch (message.type) {
      case "attached":
        if (message.reset && received !== null) handlers.onReset();
        received = message.offset;
        answeredUpTo = message.shownBefore;
        return;
      case "busy":
        return handlers.onBusy(message.busy);
      case "pong":
        if (pongTimer) clearTimeout(pongTimer);
        pongTimer = null;
        return;
      case "exit":
        finish();
        return handlers.onEnded(message.exitCode);
      case "gone":
        finish();
        return handlers.onEnded(null);
      case "moved":
        finish();
        return handlers.onMoved();
    }
  };

  const open = () => {
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
    const params = new URLSearchParams({ client: PAGE_ID });
    if (received !== null) params.set("from", String(received));
    if (ownWindow) params.set("window", "1");
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const next = new WebSocket(`${protocol}//${window.location.host}/ws/terminal/${terminalId}?${params}`);
    next.binaryType = "arraybuffer";
    socket = next;
    next.onopen = () => {
      failures = 0;
      handlers.onConnected(true);
      handlers.onOpen();
    };
    next.onmessage = (event) => {
      if (finished || socket !== next) return;
      if (typeof event.data === "string") return handleMessage(JSON.parse(event.data) as TerminalServerMessage);
      const data = new Uint8Array(event.data as ArrayBuffer);
      received = (received ?? 0) + data.byteLength;
      handlers.onData(data, received <= answeredUpTo);
    };
    next.onclose = () => {
      if (finished || socket !== next) return;
      handlers.onConnected(false);
      retryTimer = setTimeout(open, RETRY_DELAYS_MS[Math.min(failures++, RETRY_DELAYS_MS.length - 1)]);
    };
  };

  /** On coming back to the page: reconnect now, or find out whether the connection survived. */
  function checkConnection(): void {
    if (finished || document.visibilityState === "hidden") return;
    if (retryTimer) return open();
    if (socket?.readyState !== WebSocket.OPEN || pongTimer) return;
    const asked = socket;
    send({ type: "ping" });
    pongTimer = setTimeout(() => {
      pongTimer = null;
      if (socket !== asked) return;
      // Its own close event can take minutes on a dead connection.
      handlers.onConnected(false);
      asked.close();
      open();
    }, PONG_TIMEOUT_MS);
  }

  window.addEventListener("online", checkConnection);
  window.addEventListener("focus", checkConnection);
  document.addEventListener("visibilitychange", checkConnection);
  open();

  return {
    sendInput: (data) => send({ type: "input", data }),
    sendResize: (cols, rows) => send({ type: "resize", cols, rows }),
    announceClose: () => {
      const body = new Blob([JSON.stringify({ client: PAGE_ID })], { type: "application/json" });
      navigator.sendBeacon(`/api/terminal/${terminalId}/page-closed`, body);
    },
    close: finish,
  };
}
