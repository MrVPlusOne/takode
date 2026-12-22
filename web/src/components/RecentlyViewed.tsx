import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import type { RecentView } from "../../shared/recent-views.js";
import { useDesktopShellLayout } from "../hooks/useDesktopShellLayout.js";
import { useOutsidePress } from "../hooks/useOutsidePress.js";
import { useRecentSessionNodes } from "../hooks/useRecentSessionNodes.js";
import { useStore } from "../store.js";
import { useBackStep } from "./AttentionCount.js";
import { createPortal } from "./conversation-portal.js";
import { useThreadsModeData } from "./sidebar-threads/SidebarThreadsMode.js";
import { ThreadsList } from "./sidebar-threads/ThreadsList.js";

const GAP_PX = 8;
const WIDTH_PX = 380;

/** Whether Recently viewed is open, and its card; `trigger` closes it again. */
export function useRecentlyViewed(trigger: RefObject<HTMLElement | null>, side: "above" | "below") {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return {
    open,
    toggle: () => setOpen((value) => !value),
    card: open ? <RecentlyViewedCard trigger={trigger} side={side} onClose={close} /> : null,
  };
}

/**
 * What the user viewed last, across leaders and on every device, newest first, as a card at its button:
 * above it at the bottom of the screen, below it at the top. A phone gives it the full width. A pick, a
 * press outside, Escape, the back gesture or the button again close it. The place on screen is left out.
 */
function RecentlyViewedCard({
  trigger,
  side,
  onClose,
}: {
  trigger: RefObject<HTMLElement | null>;
  side: "above" | "below";
  onClose: () => void;
}) {
  const desktop = useDesktopShellLayout();
  const cardRef = useRef<HTMLDivElement>(null);
  const [style, setStyle] = useState<CSSProperties>({ visibility: "hidden" });
  useLayoutEffect(() => {
    const update = () => setStyle(cardPosition(trigger.current, side, desktop));
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [trigger, side, desktop]);
  const leave = useBackStep(!desktop, onClose);
  useOutsidePress([cardRef, trigger, "[data-context-menu]", "[data-testid='thread-hover-card']"], onClose);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  const views = useRecentViews();
  const currentSessionId = useStore((state) => state.currentSessionId);
  const { leaders } = useThreadsModeData(useRecentSessionNodes(), true);
  return createPortal(
    <div
      ref={cardRef}
      role="dialog"
      aria-label="Recently viewed"
      data-testid="recently-viewed"
      style={style}
      className="fixed z-50 flex flex-col overflow-hidden rounded-xl border border-cc-border bg-cc-sidebar font-sans-ui shadow-[0_18px_45px_rgba(0,0,0,0.28)]"
    >
      <div className="shrink-0 px-3.5 pb-0.5 pt-2 text-[11px] font-medium text-cc-muted">Recently viewed</div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-1.5 pb-1.5">
        {Array.isArray(views) ? (
          <ThreadsList
            recent={views}
            leaders={leaders}
            currentSessionId={currentSessionId}
            onOpened={onClose}
            onPick={(go) => {
              leave(go);
              if (!desktop) useStore.getState().setSidebarOpen(false);
            }}
          />
        ) : (
          <p className="px-2 py-2 text-[12px] text-cc-muted">
            {views === "failed" ? "Couldn't load this list. Close it and try again." : "Loading…"}
          </p>
        )}
      </div>
    </div>,
    document.body,
  );
}

/** The server's list as the card opens; null while it loads. */
function useRecentViews(): RecentView[] | "failed" | null {
  const [views, setViews] = useState<RecentView[] | "failed" | null>(null);
  useEffect(() => {
    let gone = false;
    fetchRecentViews().then(
      (loaded) => !gone && setViews(loaded),
      (error: unknown) => {
        console.warn("[recently-viewed] could not load the list:", error);
        if (!gone) setViews("failed");
      },
    );
    return () => {
      gone = true;
    };
  }, []);
  return views;
}

async function fetchRecentViews(): Promise<RecentView[]> {
  const response = await fetch("/api/recently-viewed");
  if (!response.ok) throw new Error(`recently-viewed returned ${response.status}`);
  return ((await response.json()) as { views: RecentView[] }).views;
}

function cardPosition(trigger: HTMLElement | null, side: "above" | "below", desktop: boolean): CSSProperties {
  if (!trigger) return { visibility: "hidden" };
  const box = trigger.getBoundingClientRect();
  const room = side === "above" ? box.top - GAP_PX : window.innerHeight - box.bottom - GAP_PX;
  const maxHeight = Math.min(window.innerHeight * 0.62, room - GAP_PX);
  const vertical =
    side === "above" ? { bottom: window.innerHeight - box.top + GAP_PX } : { top: box.bottom + GAP_PX / 2 };
  if (!desktop) return { ...vertical, left: GAP_PX, right: GAP_PX, maxHeight };
  const width = Math.min(WIDTH_PX, window.innerWidth - 2 * GAP_PX);
  const wanted = side === "above" ? box.right - width : box.left;
  return {
    ...vertical,
    maxHeight,
    width,
    left: Math.max(GAP_PX, Math.min(wanted, window.innerWidth - width - GAP_PX)),
  };
}

export function HistoryIcon({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M2.75 8a5.25 5.25 0 1 0 1.54-3.71" />
      <path d="M2.5 2.5v2.25h2.25" />
      <path d="M8 5.25V8l1.9 1.4" />
    </svg>
  );
}

/**
 * The phone's Recently viewed button, at the left of the Next chip in every conversation and on Home
 * (Jiayi, Dec 22: only the desktop's sidebar had it).
 */
export function RecentlyViewedChip() {
  const desktop = useDesktopShellLayout();
  const ref = useRef<HTMLButtonElement>(null);
  const recent = useRecentlyViewed(ref, "above");
  if (desktop) return null;
  return (
    <>
      <button
        ref={ref}
        type="button"
        onClick={recent.toggle}
        aria-expanded={recent.open}
        title="Recently viewed"
        data-testid="recently-viewed-chip"
        className="pointer-events-auto relative inline-flex h-[26px] w-[34px] shrink-0 cursor-pointer items-center justify-center rounded-[18px] border border-cc-border bg-cc-card/95 text-cc-muted shadow-[0_10px_30px_rgba(0,0,0,0.22)] backdrop-blur-md transition-colors after:absolute after:-inset-x-1 after:-inset-y-2 after:content-[''] hover:border-cc-muted/35"
      >
        <HistoryIcon className="h-3.5 w-3.5" />
      </button>
      {recent.card}
    </>
  );
}
