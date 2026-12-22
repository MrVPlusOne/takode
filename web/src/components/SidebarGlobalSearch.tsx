import { useStore } from "../store.js";
import { getShortcutTitle } from "../shortcuts.js";
import { SearchBoxButton } from "./SearchBoxButton.js";

/**
 * Full-width field at the top of the sessions panel, on desktop and phone alike,
 * that opens Universal Search across all sessions, quests and messages.
 * Questmaster opens from the panel's bottom bar. On the phone, where the panel
 * overlays the page, `closePanelOnOpen` closes it before opening the search.
 */
export function SidebarGlobalSearch({
  onOpenUniversalSearch,
  closePanelOnOpen,
  tall = false,
}: {
  onOpenUniversalSearch?: () => void;
  closePanelOnOpen: boolean;
  /** As tall as the phone's close button beside it, an even row for the thumb. */
  tall?: boolean;
}) {
  const shortcutSettings = useStore((s) => s.shortcutSettings);
  // A visible shortcut hint would truncate the label in the default panel width,
  // so the shortcut lives in the tooltip.
  const searchTitle = getShortcutTitle(
    "Search everything",
    shortcutSettings,
    "search_session",
    typeof navigator === "undefined" ? undefined : navigator.platform,
  );

  return (
    <SearchBoxButton
      label="Search everything…"
      ariaLabel="Universal Search"
      title={searchTitle}
      tall={tall}
      onClick={() => {
        if (closePanelOnOpen) useStore.getState().setSidebarOpen(false);
        onOpenUniversalSearch?.();
      }}
      testId="sidebar-global-search"
    />
  );
}
