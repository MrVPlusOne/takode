import { useCallback, useState } from "react";
import { terminalWindowHash, type TerminalPlace } from "../utils/terminal-window-hash.js";
import { openTerminalWindow, terminalWindowKey } from "../utils/terminal-window.js";
import { TerminalPane } from "./TerminalPane.js";

/** A window showing only a terminal (`#/terminal-window/<name>`), which lives as long as the window. */
export function TerminalWindow({ name, place }: { name: string; place: TerminalPlace | null }) {
  // Opening the window again names the folder of the session then on screen: only the first counts.
  const [start] = useState(place);
  const showPlace = useCallback(
    (shown: TerminalPlace) => {
      document.title = `${shown.cwd.split("/").filter(Boolean).at(-1) ?? shown.cwd} - Terminal`;
      // A reload after the server lost the terminal starts the new one here.
      window.history.replaceState(null, "", terminalWindowHash(name, shown));
    },
    [name],
  );
  return (
    <div className="h-[100dvh] bg-cc-bg font-sans-ui text-cc-fg antialiased" data-testid="terminal-window">
      <TerminalPane
        terminalKey={terminalWindowKey(name)}
        start={start}
        ownWindow
        onPlaceChange={showPlace}
        actions={(shown) => (
          <button
            type="button"
            data-testid="terminal-new-window"
            onClick={() => openTerminalWindow(shown, { another: true })}
            title="Open another terminal in this folder"
            className="flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-xs text-cc-muted transition-colors hover:bg-cc-hover hover:text-cc-fg cursor-pointer"
          >
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="h-3.5 w-3.5">
              <path d="M8 3v10M3 8h10" strokeLinecap="round" />
            </svg>
            New
          </button>
        )}
      />
    </div>
  );
}
