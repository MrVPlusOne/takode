import { useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "../api.js";
import { appLogoSrc } from "../app-logo.js";
import { useDesktopShellLayout } from "../hooks/useDesktopShellLayout.js";
import { SceneLookPicture } from "../scenic/SceneLook.js";
import { useStore } from "../store.js";
import { NavigationButtons } from "./NavigationButtons.js";

/**
 * The sessions panel's top row: the app logo (over a scenic background, the way to look at the
 * scenery), the server name (click to rename this server), and
 * on desktop Back, Forward and Recently viewed. `compact` is the row's form in the folded panel,
 * where it shares the top bar's height, so the logo is smaller. On the phone the search field takes
 * the server name's place (`search`), so logo, search and close share one row and the list below
 * gets the height (Jiayi, Dec 20).
 */
export function SidebarTitleRow({ compact = false, search }: { compact?: boolean; search?: ReactNode }) {
  const serverName = useStore((s) => s.serverName);
  const darkMode = useStore((s) => s.darkMode);
  const isDesktopLayout = useDesktopShellLayout();
  const panelOpen = useStore((s) => s.sidebarOpen);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!editing) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [editing]);

  function confirmEdit() {
    const trimmed = draft.trim();
    useStore.getState().setServerName(trimmed);
    api.updateSettings({ serverName: trimmed }).catch(() => {});
    setEditing(false);
  }

  return (
    <div className="flex w-full min-w-0 items-center gap-2">
      <SceneLookPicture
        shown={isDesktopLayout || panelOpen}
        onOpen={() => {
          if (!isDesktopLayout) useStore.getState().setSidebarOpen(false);
        }}
      >
        <img
          src={appLogoSrc(darkMode)}
          alt=""
          className={`shrink-0 object-contain ${compact ? "h-8 w-8 rounded-lg" : search ? "h-9 w-9 rounded-lg" : "h-12 w-12 rounded-xl"}`}
        />
      </SceneLookPicture>
      {search ? (
        <div className="min-w-0 flex-1">{search}</div>
      ) : editing ? (
        <input
          ref={inputRef}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") confirmEdit();
            if (e.key === "Escape") setEditing(false);
          }}
          onBlur={confirmEdit}
          className="text-sm font-semibold text-cc-fg tracking-tight bg-cc-input-bg border border-cc-border rounded px-1.5 py-0.5 outline-none focus:border-cc-primary/60 min-w-0 w-[140px]"
          placeholder="Takode"
          maxLength={30}
        />
      ) : (
        <span
          data-sidebar-server-name
          onClick={() => {
            setDraft(serverName || "");
            setEditing(true);
          }}
          className="min-w-0 truncate text-sm font-semibold text-cc-fg tracking-tight cursor-pointer hover:text-cc-primary transition-colors"
          title="Click to rename this server instance"
        >
          {serverName || "Takode"}
        </span>
      )}
      {import.meta.env.DEV && (
        <span className="text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-400 leading-none">
          Dev
        </span>
      )}
      {!isDesktopLayout && (
        <button
          type="button"
          onClick={() => useStore.getState().setSidebarOpen(false)}
          className="ml-auto shrink-0 inline-flex items-center justify-center w-9 h-9 rounded-full border border-cc-border/70 bg-cc-hover/50 text-cc-muted hover:text-cc-fg hover:bg-cc-hover transition-colors cursor-pointer"
          aria-label="Dismiss sidebar"
          data-testid="sidebar-dismiss"
          title="Dismiss sidebar"
        >
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" className="w-4 h-4">
            <path d="M4 4l8 8M12 4l-8 8" strokeLinecap="round" />
          </svg>
        </button>
      )}
      {isDesktopLayout && (
        <div className="ml-auto">
          <NavigationButtons />
        </div>
      )}
    </div>
  );
}
