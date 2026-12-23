import { useStore } from "../store.js";
import { randomId } from "../terminal-ws.js";
import { isNewWindowClick, newWindowClickLabel } from "./artifact-window.js";
import { isTouchDevice } from "./mobile.js";
import { scopedGetItem, scopedSetItem } from "./scoped-storage.js";
import { openSecondaryPage } from "./secondary-view.js";
import { terminalWindowHash, type TerminalPlace } from "./terminal-window-hash.js";
import { requestThreadViewportSnapshot } from "./thread-viewport.js";

/**
 * The terminal in a window of its own (`#/terminal-window/<name>`), so its shell and what it shows
 * stay while the user works in Takode: the side panel it used to open in lost them on closing
 * (Jiayi, Dec 22). The terminal button always brings the same window ("main") forward, whichever
 * session is on screen, since the user comes back to the command they left there. Cmd/Ctrl-click or
 * the window's own New button open another. A phone has no windows and keeps the Terminal page.
 */

const MAIN_TERMINAL = "main";
const BROWSER_ID_KEY = "cc-terminal-browser";

/** The main terminal window this page opened. */
let mainWindow: Window | null = null;

/** Whether the terminal opens as a window here rather than as a page. */
export function terminalHasOwnWindow(): boolean {
  return !isTouchDevice();
}

/** The server's key for a window's terminal. Each browser has its own windows, so its own terminals. */
export function terminalWindowKey(name: string = MAIN_TERMINAL): string {
  let browserId = scopedGetItem(BROWSER_ID_KEY);
  if (!browserId) {
    browserId = randomId();
    scopedSetItem(BROWSER_ID_KEY, browserId);
  }
  return `window:${browserId}:${name}`;
}

/**
 * Opens a terminal window at `place`, or brings the main one forward; `another` opens one more.
 * False when the browser blocked it.
 */
export function openTerminalWindow(place: TerminalPlace | null, { another = false } = {}): boolean {
  if (!another && mainWindow && !mainWindow.closed) {
    mainWindow.focus();
    return true;
  }
  const name = another ? randomId() : MAIN_TERMINAL;
  const width = Math.round(Math.min(1000, window.screen.availWidth * 0.8));
  const height = Math.round(Math.min(680, window.screen.availHeight * 0.8));
  const url = `${window.location.pathname}${window.location.search}${terminalWindowHash(name, place)}`;
  // By name the browser finds the main window again after this page was reloaded; only its hash
  // changes then, so its terminal stays.
  const opened = window.open(url, `takode-terminal-${name}`, `popup,width=${width},height=${height}`);
  if (!opened) return false;
  opened.focus();
  if (!another) mainWindow = opened;
  return true;
}

/** What the terminal button and shortcut do. Where no window can open, the Terminal page opens instead. */
export function openTerminalForCurrentSession(event?: MouseEvent | React.MouseEvent): void {
  const state = useStore.getState();
  const sessionId = state.currentSessionId;
  const sdkSession = state.sdkSessions.find((session) => session.sessionId === sessionId);
  const cwd = (sessionId ? state.sessions.get(sessionId)?.cwd : null) ?? sdkSession?.cwd ?? null;
  const place = cwd ? { cwd, hostId: sdkSession?.hostId ?? null } : null;
  if (terminalHasOwnWindow() && openTerminalWindow(place, { another: isNewWindowClick(event) })) return;
  requestThreadViewportSnapshot(sessionId);
  openSecondaryPage("terminal");
}

/** The terminal button's tooltip: its name and shortcut, and how to get a second terminal. */
export function terminalButtonTitle(name: string): string {
  return terminalHasOwnWindow() ? `${name}. ${newWindowClickLabel()} opens another one` : name;
}
