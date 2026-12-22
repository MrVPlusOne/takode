import { Activity, type RefObject, useCallback, useLayoutEffect, useRef, useState } from "react";
import { useStore } from "../../store.js";
import { openLeaderLibrary } from "../../utils/library-nav.js";
import {
  setSideColumnOpen,
  setSideSheetOpen,
  useSideColumnOpen,
  useSideColumnOpenState,
  useSideSheetOpen,
} from "../../utils/side-column-open.js";
import { useMainViewLeader, useMainViewStore, useSideColumnStore } from "../../utils/side-column.js";
import { GalleryIcon, SideColumnIcon } from "../library/library-icons.js";
import { usePreviewSheetHistoryEntry } from "../quest-preview-sheet-history.js";
import { SplitHandle, useSplitWidth } from "../SplitHandle.js";
import { PhoneSheetFrame } from "./PhoneSheetFrame.js";
import { SideColumn } from "./SideColumn.js";

/** Whether this page load checked if the column starts empty (`SideColumnDock`). */
let emptyChecked = false;

/** For tests: check again on the next mount. */
export function resetSideColumnDockForTest(): void {
  emptyChecked = false;
}

/** The narrowest the main view gets beside the side column: room for its composer and a message. */
export const MAIN_VIEW_MIN_WIDTH = 420;

/** The width of `ref`'s parent while `active` (its element shown), kept current; 0 until measured. */
function useParentWidth(ref: RefObject<HTMLElement | null>, active: boolean): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const parent = ref.current?.parentElement;
    if (!parent) return;
    const measure = () => setWidth(parent.clientWidth);
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(parent);
    return () => observer?.disconnect();
  }, [ref, active]);
  return width;
}

/**
 * The side column beside the main view on desktop: the column with a draggable divider, or the slim
 * rail when collapsed. One for the whole app (App renders it beside every conversation), so what is
 * in it stays when the main view switches session. With nothing in it when the app loads, it starts
 * collapsed: an empty pane would only take room; putting something there opens it.
 */
export function SideColumnDock() {
  useLayoutEffect(() => {
    if (emptyChecked) return;
    emptyChecked = true;
    if (useSideColumnStore.getState().items.length === 0) useSideColumnOpenState.setState({ open: false });
  }, []);
  const open = useSideColumnOpen();
  const sessionId = useMainViewStore((state) => state.sessionId);
  const threadKey = useMainViewStore((state) => state.threadKey) ?? "main";
  const leaderId = useMainViewLeader();
  // The column can take the area beside the sessions panel (its row, measured) less the main
  // view's minimum (Jiayi, Nov 3: it stopped at 820 px, about 40% of a wide window).
  const columnRef = useRef<HTMLDivElement>(null);
  const rowWidth = useParentWidth(columnRef, open && !!sessionId);
  const split = useSplitWidth("topic-panel", {
    ...{ defaultWidth: 440, min: 320, side: "right" },
    // Until the row is measured (the first frame), the old fixed limit.
    max: rowWidth ? Math.max(320, rowWidth - MAIN_VIEW_MIN_WIDTH) : 820,
    // Kept as a share of the window once the user drags it, so it follows the window.
    share: true,
  });
  if (!sessionId) return null;
  if (!open) return <SideRail leaderId={leaderId} />;
  return (
    <>
      <SplitHandle label="Resize the side column" {...split.handleProps} />
      <div ref={columnRef} style={split.style} className="flex min-h-0 w-[var(--split-w)] shrink-0">
        <aside
          className="flex min-h-0 w-full flex-col border-l border-cc-border bg-cc-bg"
          aria-label="Side column"
          data-testid="side-column-panel"
          data-variant="docked"
        >
          <SideColumn leaderId={leaderId} threadKey={threadKey} variant="docked" />
        </aside>
      </div>
    </>
  );
}

/**
 * The side column on a phone, as a sheet over the conversation, while open. The conversation on
 * screen renders it: `leaderId` is its leader (none for a session without one).
 */
export function SideColumnPhoneSheet({
  leaderId,
  threadKey,
  phoneTopRef,
}: {
  leaderId: string | null;
  threadKey: string;
  /** An element whose top is where the sheet starts (just under the thread strip). */
  phoneTopRef?: RefObject<HTMLElement | null>;
}) {
  const sheetOpen = useSideSheetOpen();
  // Once opened, the sheet stays mounted while dismissed, so reopening shows the same page
  // where it was left; hidden, it runs no effects (no refreshes, no back-gesture entry).
  const [sheetMounted, setSheetMounted] = useState(sheetOpen);
  if (sheetOpen && !sheetMounted) setSheetMounted(true);
  // A closed sheet stays shown while it slides away.
  const [leaving, setLeaving] = useState(false);
  const [wasOpen, setWasOpen] = useState(sheetOpen);
  if (wasOpen !== sheetOpen) {
    setWasOpen(sheetOpen);
    setLeaving(!sheetOpen);
  }
  const onHidden = useCallback(() => setLeaving(false), []);
  const top = usePhoneTop(phoneTopRef, sheetOpen || leaving);
  if (!sheetMounted) return null;
  return (
    <Activity mode={sheetOpen || leaving ? "visible" : "hidden"}>
      <SideSheet leaderId={leaderId} threadKey={threadKey} open={sheetOpen} top={top} onHidden={onHidden} />
    </Activity>
  );
}

/** The side column on a phone: a page sliding in from the right; back and a swipe right close it. */
function SideSheet({
  leaderId,
  threadKey,
  open,
  top,
  onHidden,
}: {
  leaderId: string | null;
  threadKey: string;
  open: boolean;
  top: number;
  onHidden: () => void;
}) {
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const close = () => setSideSheetOpen(false);
  usePreviewSheetHistoryEntry(open, sheetRef, close);
  return (
    <PhoneSheetFrame open={open} top={top} onClose={close} onHidden={onHidden} frameRef={sheetRef}>
      <SideColumn leaderId={leaderId} threadKey={threadKey} variant="sheet" />
    </PhoneSheetFrame>
  );
}

/**
 * The collapsed side column: a slim rail at the right edge, so it is always there to find. Its
 * gallery icon opens the artifacts.
 */
function SideRail({ leaderId }: { leaderId: string | null }) {
  return (
    <div
      className="flex w-10 shrink-0 flex-col items-center gap-2 border-l border-cc-border bg-cc-bg py-2"
      data-testid="side-column-rail"
    >
      <button
        type="button"
        onClick={() => setSideColumnOpen(true)}
        data-testid="side-column-rail-show"
        className="flex min-h-0 flex-1 flex-col items-center gap-2 rounded-md px-1 py-1 text-cc-muted hover:bg-cc-hover hover:text-cc-fg"
        aria-label="Show the side column"
        title="Side column"
      >
        <SideColumnIcon className="h-4 w-4 shrink-0" />
      </button>
      {leaderId && (
        <button
          type="button"
          onClick={() => openLeaderLibrary(leaderId)}
          data-testid="side-column-rail-library"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-cc-muted hover:bg-cc-hover hover:text-cc-fg"
          aria-label="Open the artifact gallery"
          title="Artifacts"
        >
          <GalleryIcon className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}

/** Where the phone panel starts: the top of `ref`, kept current while the panel shows. */
function usePhoneTop(ref: RefObject<HTMLElement | null> | undefined, active: boolean): number {
  const [top, setTop] = useState(0);
  const zoom = useStore((state) => state.zoomLevel) || 1;
  useLayoutEffect(() => {
    if (!active || !ref?.current) return;
    // The app is scaled by its zoom level, and fixed positions are laid out inside that scale.
    const measure = () => setTop(Math.max(0, (ref.current?.getBoundingClientRect().top ?? 0) / zoom));
    measure();
    window.addEventListener("resize", measure);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    // The conversation below the marker shrinks when the strip above it grows.
    const below = ref.current.nextElementSibling ?? ref.current.parentElement;
    if (below) observer?.observe(below);
    return () => {
      window.removeEventListener("resize", measure);
      observer?.disconnect();
    };
  }, [active, ref, zoom]);
  return top;
}
