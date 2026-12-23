import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { useStore } from "../store.js";
import { api } from "../api.js";
import { connectTerminal, type TerminalConnection } from "../terminal-ws.js";
import { useLongPress } from "../hooks/useLongPress.js";
import { isTouchDevice } from "../utils/mobile.js";
import { ContextMenu } from "./ContextMenu.js";

interface TerminalViewProps {
  cwd: string;
  /** What the terminal belongs to on the server: its window, or the session whose page shows it. */
  terminalKey?: string;
  /** Machine the shell runs on: a registered remote host, or null for this server's machine. */
  hostId?: string | null;
  /** The page is the terminal's own window: closing it ends the terminal, after asking while a command runs. */
  ownWindow?: boolean;
  /** Whether a command is running. */
  onBusyChange?: (busy: boolean) => void;
}

function getTerminalTheme(dark: boolean) {
  return {
    background: dark ? "#141413" : "#1e1e1e",
    foreground: "#d4d4d4",
    cursor: "#d4d4d4",
    selectionBackground: "rgba(255, 255, 255, 0.2)",
  };
}

/** A terminal's surface; the page or window around it draws the frame and names the place. */
export function TerminalView({ cwd, terminalKey, hostId = null, ownWindow = false, onBusyChange }: TerminalViewProps) {
  const terminalRef = useRef<HTMLDivElement>(null);
  const xtermRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const darkMode = useStore((s) => s.darkMode);
  const [connected, setConnected] = useState(true);
  /** Counts the terminals started here: Enter after one ended starts the next. */
  const [run, setRun] = useState(0);
  const onBusyChangeRef = useRef(onBusyChange);
  onBusyChangeRef.current = onBusyChange;
  const [pasteMenu, setPasteMenu] = useState<{ x: number; y: number } | null>(null);
  // Touch screens get no paste menu of their own: xterm types through a tiny
  // hidden textarea that a long-press never lands on. Desktop keeps the
  // browser's right-click menu, which xterm already wires to that textarea.
  const longPress = useLongPress(isTouchDevice() ? (x, y) => setPasteMenu({ x, y }) : undefined, {
    anchor: "press",
  });

  // Main effect: create xterm and connect to the shell of this key, folder and machine.
  useEffect(() => {
    if (!terminalRef.current) return;

    let cancelled = false;
    let connection: TerminalConnection | null = null;
    let busy = false;
    let ended = false;
    // Output being drawn that an earlier page answered already: xterm answers it again.
    let answeredWrites = 0;

    const setBusy = (next: boolean) => {
      busy = next;
      onBusyChangeRef.current?.(next);
    };
    /** Nothing more comes from this terminal; Enter then opens the one this key has, or a new one. */
    const end = (message: string, hint = "Press Enter to start a new one") => {
      ended = true;
      setBusy(false);
      setConnected(true);
      xterm.writeln(`\r\n[${message}. ${hint}.]`);
    };

    const xterm = new Terminal({
      cursorBlink: true,
      fontSize: 13,
      fontFamily: "'SF Mono', 'Monaco', 'Menlo', 'Courier New', monospace",
      theme: getTerminalTheme(useStore.getState().darkMode),
      scrollback: 5_000,
    });

    const fit = new FitAddon();
    xterm.loadAddon(fit);
    xterm.open(terminalRef.current);

    xtermRef.current = xterm;
    fitRef.current = fit;
    // A phone's keyboard stays down until the user taps the terminal.
    if (!isTouchDevice()) xterm.focus();

    function wireUp(terminalId: string) {
      if (cancelled) return;
      connection = connectTerminal(
        terminalId,
        {
          onData: (data, answered) => {
            if (!answered) return xterm.write(data);
            answeredWrites++;
            xterm.write(data, () => answeredWrites--);
          },
          onReset: () => xterm.reset(),
          onOpen: () => {
            // The size it was fitted to by now
            fit.fit();
            connection?.sendResize(xterm.cols, xterm.rows);
          },
          onConnected: setConnected,
          onBusy: setBusy,
          onEnded: (exitCode) =>
            end(exitCode === null ? "This terminal has ended" : `Process exited with code ${exitCode}`),
          onMoved: () => {
            // A window that a script opened may close itself; a page, or a window that may not, says so.
            if (ownWindow) window.close();
            end("This terminal is open in another window", "Press Enter to show it here instead");
          },
        },
        { ownWindow },
      );
    }

    // Reconnect to the terminal this key has in this folder and machine, else start one.
    api
      .getTerminal(terminalKey)
      .then((info) => {
        if (cancelled) return;
        if (info.active && info.terminalId && info.cwd === cwd && (info.hostId ?? null) === hostId) {
          // Reconnect to existing terminal
          wireUp(info.terminalId);
        } else {
          // Spawn a new terminal
          return api.spawnTerminal(cwd, xterm.cols, xterm.rows, terminalKey, hostId).then(({ terminalId }) => {
            wireUp(terminalId);
          });
        }
      })
      .catch((err) => {
        if (cancelled) return;
        end(`Failed to start terminal: ${err.message}`);
      });

    // Forward xterm input to server
    const inputDisposable = xterm.onData((data) => {
      if (ended) {
        if (data === "\r") setRun((current) => current + 1);
      } else if (answeredWrites === 0) connection?.sendInput(data);
    });

    const warnBeforeClosing = (event: BeforeUnloadEvent) => {
      if (busy) event.preventDefault();
    };
    const announceClose = () => connection?.announceClose();
    if (ownWindow) {
      window.addEventListener("beforeunload", warnBeforeClosing);
      window.addEventListener("pagehide", announceClose);
    }

    // Handle resize — also handles initial sizing once layout is ready
    const container = terminalRef.current;
    const resizeObserver = new ResizeObserver(() => {
      fit.fit();
      connection?.sendResize(xterm.cols, xterm.rows);
    });
    resizeObserver.observe(container);

    return () => {
      cancelled = true;
      resizeObserver.disconnect();
      inputDisposable.dispose();
      window.removeEventListener("beforeunload", warnBeforeClosing);
      window.removeEventListener("pagehide", announceClose);
      // Only this page lets go: the shell keeps running for the next one.
      connection?.close();
      onBusyChangeRef.current?.(false);
      xterm.dispose();
      xtermRef.current = null;
      fitRef.current = null;
    };
  }, [cwd, terminalKey, hostId, ownWindow, run]);

  // Separate effect: update theme without recreating the terminal
  useEffect(() => {
    if (xtermRef.current) {
      xtermRef.current.options.theme = getTerminalTheme(darkMode);
    }
  }, [darkMode]);

  const pasteFromClipboard = () => {
    // Must start inside the menu tap: iOS only reads the clipboard during a
    // user gesture, and asks the user to confirm with its own Paste bubble.
    navigator.clipboard
      .readText()
      .then((text) => xtermRef.current?.paste(text))
      .catch((err) => console.warn("Terminal paste failed:", err));
  };

  const background = getTerminalTheme(darkMode).background;
  const terminalSurface = (
    <>
      <div ref={terminalRef} data-testid="terminal-surface" className="flex-1 min-h-0 p-1" {...longPress.handlers} />
      {pasteMenu && (
        <ContextMenu
          x={pasteMenu.x}
          y={pasteMenu.y}
          items={[{ label: "Paste", onClick: pasteFromClipboard }]}
          onClose={() => setPasteMenu(null)}
        />
      )}
    </>
  );
  return (
    <div className="relative h-full flex flex-col" style={{ background }}>
      {terminalSurface}
      {!connected && (
        <p
          role="status"
          data-testid="terminal-reconnecting"
          className="absolute right-3 top-2 rounded-md bg-cc-warning/20 px-2 py-1 text-xs text-cc-warning"
        >
          Reconnecting...
        </p>
      )}
    </div>
  );
}
