import { useStore } from "../store.js";
import { closeSecondaryPage } from "../utils/secondary-view.js";
import { openTerminalWindow, terminalHasOwnWindow, terminalWindowKey } from "../utils/terminal-window.js";
import { TerminalPane } from "./TerminalPane.js";

/**
 * The terminal as a page: on phones, which have no windows, and on a computer whose browser blocked
 * the terminal's window. Leaving the page keeps the shell. On a computer it is the same terminal the
 * window would show, so it moves there once windows are allowed.
 */
export function TerminalPage() {
  const sessionId = useStore((s) => s.currentSessionId);
  const sdkSession = useStore((s) => s.sdkSessions.find((session) => session.sessionId === s.currentSessionId));
  const liveCwd = useStore((s) => (s.currentSessionId ? s.sessions.get(s.currentSessionId)?.cwd : undefined));
  const cwd = liveCwd ?? sdkSession?.cwd;
  const hasOwnWindow = terminalHasOwnWindow();
  const terminalKey = hasOwnWindow ? terminalWindowKey() : (sessionId ?? undefined);

  return (
    <div className="h-full bg-cc-bg flex flex-col p-1.5 sm:p-4">
      {hasOwnWindow && (
        <p
          role="status"
          data-testid="terminal-window-blocked"
          className="mx-auto mb-2 w-full max-w-5xl shrink-0 text-xs text-cc-muted"
        >
          Your browser blocked the terminal's own window, so it opened here. Allow pop-ups for Takode, then{" "}
          <button
            type="button"
            data-testid="terminal-move-to-window"
            className="cursor-pointer text-cc-primary hover:underline"
            onClick={() => {
              if (openTerminalWindow(null)) closeSecondaryPage();
            }}
          >
            move it to its own window
          </button>
          .
        </p>
      )}
      <div className="mx-auto w-full max-w-5xl flex-1 min-h-0 rounded-[14px] shadow-2xl overflow-hidden border border-cc-border">
        <TerminalPane
          key={terminalKey}
          terminalKey={terminalKey}
          start={cwd ? { cwd, hostId: sdkSession?.hostId ?? null } : null}
        />
      </div>
    </div>
  );
}
