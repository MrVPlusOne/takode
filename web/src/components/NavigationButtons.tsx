import { useRef, useSyncExternalStore } from "react";
import { HistoryIcon, useRecentlyViewed } from "./RecentlyViewed.js";

/** The parts of the Navigation API used here; TypeScript's DOM types do not include it yet. */
interface NavigationLike extends EventTarget {
  canGoBack: boolean;
  canGoForward: boolean;
}

function browserNavigation(): NavigationLike | undefined {
  return (window as unknown as { navigation?: NavigationLike }).navigation;
}

function subscribeNavigation(onChange: () => void): () => void {
  const navigation = browserNavigation();
  if (!navigation) return () => {};
  navigation.addEventListener("currententrychange", onChange);
  return () => navigation.removeEventListener("currententrychange", onChange);
}

/**
 * Whether browser history has a step back or forward inside Takode. Browsers without the
 * Navigation API cannot tell, so both stay available there.
 */
export function useHistoryAvailability(): { canGoBack: boolean; canGoForward: boolean } {
  const canGoBack = useSyncExternalStore(subscribeNavigation, () => browserNavigation()?.canGoBack ?? true);
  const canGoForward = useSyncExternalStore(subscribeNavigation, () => browserNavigation()?.canGoForward ?? true);
  return { canGoBack, canGoForward };
}

/**
 * Back, forward and Recently viewed, for the desktop's top-left corner: one outlined
 * control of equal cells. Back and forward walk the browser's own history, the same steps as its
 * buttons and gestures; Recently viewed is the same list as the phone's (`RecentlyViewedChip`).
 */
export function NavigationButtons() {
  const { canGoBack, canGoForward } = useHistoryAvailability();
  const groupRef = useRef<HTMLDivElement>(null);
  const recent = useRecentlyViewed(groupRef, "below");

  return (
    <div
      ref={groupRef}
      role="group"
      aria-label="Navigation"
      className="flex shrink-0 items-center divide-x divide-cc-border/60 rounded-lg border border-cc-border/70 bg-cc-card/60"
      data-testid="navigation-buttons"
    >
      <button
        type="button"
        onClick={() => history.back()}
        disabled={!canGoBack}
        className={CELL_CLASS}
        aria-label="Back"
        title="Back"
      >
        <ChevronIcon direction="left" />
      </button>
      <button
        type="button"
        onClick={() => history.forward()}
        disabled={!canGoForward}
        className={CELL_CLASS}
        aria-label="Forward"
        title="Forward"
      >
        <ChevronIcon direction="right" />
      </button>
      <button
        type="button"
        onClick={recent.toggle}
        className={`${CELL_CLASS} ${recent.open ? "bg-cc-active text-cc-fg" : ""}`}
        aria-label="Recently viewed"
        aria-expanded={recent.open}
        title="Recently viewed"
        data-testid="navigation-recently-viewed"
      >
        <HistoryIcon />
      </button>
      {recent.card}
    </div>
  );
}

const CELL_CLASS =
  "flex h-7 w-8 items-center justify-center text-cc-muted transition-colors first:rounded-l-[7px] last:rounded-r-[7px] enabled:cursor-pointer enabled:hover:bg-cc-hover enabled:hover:text-cc-fg disabled:opacity-35";

function ChevronIcon({ direction }: { direction: "left" | "right" }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-4 w-4"
      aria-hidden="true"
    >
      <path d={direction === "left" ? "M10 3.5L5.5 8 10 12.5" : "M6 3.5L10.5 8 6 12.5"} />
    </svg>
  );
}
