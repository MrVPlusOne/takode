import { useEffect, useState, type ReactNode } from "react";
import { api } from "../api.js";
import { useRemoteHosts } from "../remote-hosts.js";
import { getRecentDirs, hostRecentDirsKey } from "../utils/recent-dirs.js";
import type { TerminalPlace } from "../utils/terminal-window-hash.js";
import { FolderPicker } from "./FolderPicker.js";
import { TerminalView } from "./TerminalView.js";

/** Recent-folder list for a machine: a remote host keeps its own, this machine uses the default one. */
function recentDirsKeyFor(hostId: string | null): string | undefined {
  return hostId ? hostRecentDirsKey(hostId) : undefined;
}

/**
 * A terminal under one compact row naming its machine and folder, each of which can be changed. It
 * shows the terminal `terminalKey` already has, wherever that runs, else starts one at `start`.
 */
export function TerminalPane({
  terminalKey,
  start,
  ownWindow = false,
  onPlaceChange,
  actions,
}: {
  terminalKey?: string;
  /** Where a new terminal starts; null asks for a folder. */
  start: TerminalPlace | null;
  ownWindow?: boolean;
  onPlaceChange?: (place: TerminalPlace) => void;
  /** Buttons at the right end of the row. */
  actions?: (place: TerminalPlace | null) => ReactNode;
}) {
  const { hosts, local } = useRemoteHosts();
  /** Where the terminal is; undefined until the server said whether this key has one. */
  const [place, setPlace] = useState<TerminalPlace | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  /** A folder chosen while a command runs, until the user confirms ending it. */
  const [pending, setPending] = useState<TerminalPlace | null>(null);
  /** Folder picker for a machine (null for this server's); a machine switch waits for its folder. */
  const [picker, setPicker] = useState<{ hostId: string | null; initialPath: string } | null>(null);
  const hostId = place?.hostId ?? null;
  const host = hosts.find((candidate) => candidate.id === hostId);
  const shownHostId = picker ? picker.hostId : hostId;
  // With no remote host there is only one machine, so there is nothing to show or pick.
  const showMachine = hosts.length > 0 || !!hostId;

  useEffect(() => {
    let current = true;
    const settle = (next: TerminalPlace | null) => {
      if (current) setPlace(next);
    };
    api.getTerminal(terminalKey).then(
      (info) => settle(info.active && info.cwd ? { cwd: info.cwd, hostId: info.hostId ?? null } : start),
      (error: unknown) => {
        console.warn("[terminal] Could not ask for the running terminal:", error);
        settle(start);
      },
    );
    return () => {
      current = false;
    };
    // `start` only matters for a terminal that is not running yet.
  }, [terminalKey]);

  useEffect(() => {
    if (place) onPlaceChange?.(place);
  }, [place, onPlaceChange]);

  const openFolder = (next: TerminalPlace) => {
    setPending(null);
    setPlace(next);
  };

  const switchMachine = (nextHostId: string | null) => {
    if (nextHostId === hostId) return;
    // Paths name a folder on one machine only: start from that machine's latest folder.
    setPicker({ hostId: nextHostId, initialPath: getRecentDirs(recentDirsKeyFor(nextHostId))[0] || "" });
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div
        data-testid="terminal-location-bar"
        className="flex items-center gap-1 px-1.5 py-1 border-b border-cc-border bg-cc-sidebar shrink-0 min-w-0"
      >
        {showMachine && (
          <label className="flex items-center gap-1 shrink-0 max-w-[45%] rounded-md px-1.5 py-1 text-cc-muted hover:text-cc-fg hover:bg-cc-hover transition-colors cursor-pointer">
            <svg viewBox="0 0 16 16" fill="currentColor" className="w-3.5 h-3.5 shrink-0 opacity-70" aria-hidden="true">
              <path d="M2 3a1 1 0 011-1h10a1 1 0 011 1v3a1 1 0 01-1 1H3a1 1 0 01-1-1V3zm9.5 2a.75.75 0 100-1.5.75.75 0 000 1.5zM2 10a1 1 0 011-1h10a1 1 0 011 1v3a1 1 0 01-1 1H3a1 1 0 01-1-1v-3zm9.5 2a.75.75 0 100-1.5.75.75 0 000 1.5z" />
            </svg>
            <select
              aria-label="Machine"
              data-testid="terminal-machine"
              value={shownHostId ?? ""}
              onChange={(event) => switchMachine(event.target.value || null)}
              className="min-w-0 truncate bg-transparent text-xs font-medium text-cc-fg outline-none cursor-pointer"
            >
              <option value="">{local?.name ?? "This machine"}</option>
              {hostId && !host && <option value={hostId}>a removed host</option>}
              {hosts.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.online ? candidate.name : `${candidate.name} (offline)`}
                </option>
              ))}
            </select>
          </label>
        )}
        {showMachine && <span className="text-cc-muted/50 text-xs shrink-0">/</span>}
        <button
          type="button"
          data-testid="terminal-change-folder"
          aria-label={place?.cwd ? "Change folder" : "Choose folder"}
          title={place?.cwd ?? undefined}
          onClick={() => setPicker({ hostId, initialPath: place?.cwd ?? "" })}
          className="flex flex-1 min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-xs text-cc-muted hover:text-cc-fg hover:bg-cc-hover transition-colors cursor-pointer"
        >
          <svg viewBox="0 0 16 16" fill="currentColor" className="w-3.5 h-3.5 shrink-0 opacity-70" aria-hidden="true">
            <path d="M1 3.5A1.5 1.5 0 012.5 2h3.379a1.5 1.5 0 011.06.44l.622.621a.5.5 0 00.353.146H13.5A1.5 1.5 0 0115 4.707V12.5a1.5 1.5 0 01-1.5 1.5h-11A1.5 1.5 0 011 12.5v-9z" />
          </svg>
          {place?.cwd ? (
            // Right-to-left overflow keeps the end of a long path, which names the folder, in view.
            <span data-testid="terminal-folder" className="min-w-0 truncate text-left font-mono-code [direction:rtl]">
              <bdi>{place?.cwd}</bdi>
            </span>
          ) : (
            <span className="whitespace-nowrap text-cc-fg font-medium">Choose folder</span>
          )}
        </button>
        {actions?.(place ?? null)}
      </div>

      {pending && (
        <div
          role="alert"
          data-testid="terminal-switch-warning"
          className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-cc-border bg-cc-warning/10 px-3 py-1.5 text-xs text-cc-warning"
        >
          <span className="min-w-0 flex-1">A command is running here. Opening the other folder ends it.</span>
          <button
            type="button"
            data-testid="terminal-switch-confirm"
            className="cursor-pointer hover:underline"
            onClick={() => openFolder(pending)}
          >
            End it and switch
          </button>
          <button
            type="button"
            data-testid="terminal-switch-cancel"
            className="cursor-pointer hover:underline"
            onClick={() => setPending(null)}
          >
            Keep it running
          </button>
        </div>
      )}

      {host && !host.online && (
        <p
          data-testid="terminal-host-offline"
          role="status"
          className="px-3 py-1.5 text-xs text-cc-warning bg-cc-warning/10 border-b border-cc-border shrink-0"
        >
          {host.name} is offline: an open terminal continues when it reconnects.
        </p>
      )}

      <div className="flex-1 min-h-0">
        {place && (
          <TerminalView
            cwd={place.cwd}
            terminalKey={terminalKey}
            hostId={place.hostId}
            ownWindow={ownWindow}
            onBusyChange={setBusy}
          />
        )}
        {place === null && (
          <div className="h-full bg-cc-card flex items-center justify-center p-6 text-center">
            <p className="max-w-sm text-sm text-cc-muted">
              Choose a folder to start a terminal. You can switch folders or machines anytime.
            </p>
          </div>
        )}
      </div>

      {picker && (
        <FolderPicker
          initialPath={picker.initialPath}
          recentDirsKey={recentDirsKeyFor(picker.hostId)}
          hostId={picker.hostId ?? undefined}
          onSelect={(path) => {
            const next = { cwd: path, hostId: picker.hostId };
            if (busy && (path !== place?.cwd || picker.hostId !== hostId)) setPending(next);
            else openFolder(next);
          }}
          onClose={() => setPicker(null)}
        />
      )}
    </div>
  );
}
