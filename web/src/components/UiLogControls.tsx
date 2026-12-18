import { useEffect, useState } from "react";
import { createPortal } from "./conversation-portal.js";
import { getShortcutTitle } from "../shortcuts.js";
import { useStore } from "../store.js";
import { UI_LOG_IGNORE_ATTRIBUTE } from "../utils/ui-log-describe.js";
import { useUiLogRecording } from "../utils/ui-log-recorder.js";
import {
  cancelUiMoment,
  dismissUiMomentNotice,
  finishUiMoment,
  markUiMoment,
  nodeAt,
  togglePointed,
  usePendingUiMoment,
  useUiMomentNotice,
} from "../utils/ui-moment.js";

const IGNORE = { [UI_LOG_IGNORE_ATTRIBUTE]: "" };

/**
 * The UI log's on-screen parts: while it records, a small dot at the right edge says so and marks a
 * moment when pressed (on a phone it is the way to mark one; on desktop the Mark UI Moment shortcut
 * is). While a moment is being marked, the frozen screen can be pointed at: each press outlines the
 * element under it, and Next saves the moment and opens its note in the message box.
 */
export function UiLogControls() {
  const recording = useUiLogRecording();
  const moment = usePendingUiMoment();
  const notice = useUiMomentNotice();
  const shortcuts = useStore((state) => state.shortcutSettings);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(dismissUiMomentNotice, 8000);
    return () => clearTimeout(timer);
  }, [notice]);
  // On the page itself, outside the app's zoom transform, so boxes match the recorded screen.
  return createPortal(
    <>
      {recording && !moment && (
        <button
          type="button"
          {...IGNORE}
          data-testid="ui-log-mark-button"
          onClick={() => markUiMoment()}
          title={getShortcutTitle(
            "UI log is recording. Mark this moment to show an agent what felt wrong",
            shortcuts,
            "mark_ui_moment",
          )}
          className="fixed right-0 top-1/2 z-[900] flex h-9 w-7 -translate-y-1/2 items-center justify-center opacity-60 hover:opacity-100"
        >
          <span className="h-2.5 w-2.5 rounded-full bg-cc-error shadow-sm" />
        </button>
      )}
      {moment && <PointingOverlay />}
      {notice && (
        <div
          {...IGNORE}
          role="status"
          className="fixed bottom-24 left-1/2 z-[1500] max-w-[min(28rem,calc(100vw-16px))] -translate-x-1/2 rounded-lg border border-cc-border bg-cc-card px-3 py-2 text-sm text-cc-fg shadow-lg"
        >
          {notice.text}
        </div>
      )}
    </>,
    document.body,
  );
}

function PointingOverlay() {
  const moment = usePendingUiMoment();
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") cancelUiMoment();
      else if (event.key === "Enter") void finishUiMoment();
      else return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  if (!moment) return null;
  const nodes = moment.snapshot.nodes;
  const outline = (index: number, className: string, label?: number) => {
    const node = nodes[index];
    if (!node) return null;
    const [left, top, width, height] = node.box;
    return (
      <div
        key={`${className}-${index}`}
        className={`pointer-events-none absolute rounded ${className}`}
        style={{ left: left - 2, top: top - 2, width: width + 4, height: height + 4 }}
      >
        {label !== undefined && (
          <span className="absolute left-1 top-1 rounded-full bg-cc-error px-1.5 text-[11px] font-semibold text-white">
            {label}
          </span>
        )}
      </div>
    );
  };
  return (
    <div
      {...IGNORE}
      data-testid="ui-moment-overlay"
      className="fixed inset-0 z-[1400] cursor-crosshair bg-black/10"
      onPointerMove={(event) => event.pointerType === "mouse" && setHover(nodeAt(nodes, event.clientX, event.clientY))}
      onPointerLeave={() => setHover(null)}
      onClick={(event) => {
        const index = nodeAt(nodes, event.clientX, event.clientY);
        if (index !== null) togglePointed(index);
      }}
    >
      {hover !== null && !moment.pointed.includes(hover) && outline(hover, "border-2 border-dashed border-cc-primary")}
      {moment.pointed.map((index, order) => outline(index, "border-[3px] border-cc-error", order + 1))}
      <div
        className="absolute inset-x-0 bottom-0 flex justify-center px-2 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
        onClick={(event) => event.stopPropagation()}
        onPointerMove={(event) => event.stopPropagation()}
      >
        <div className="flex w-full max-w-xl cursor-default items-center gap-2 rounded-xl border border-cc-border bg-cc-card px-3 py-2 text-sm text-cc-fg shadow-xl">
          <span className="min-w-0 flex-1 text-cc-muted">
            {moment.error
              ? `Could not save: ${moment.error}`
              : moment.pointed.length
                ? `${moment.pointed.length} pointed (press again to undo)`
                : "Point at what felt wrong (optional)."}
          </span>
          <button
            type="button"
            onClick={() => cancelUiMoment()}
            className="rounded-lg px-3 py-1.5 text-cc-muted hover:bg-cc-hover hover:text-cc-fg"
          >
            Cancel
          </button>
          <button
            type="button"
            data-testid="ui-moment-next"
            disabled={moment.saving}
            onClick={() => void finishUiMoment()}
            className="rounded-lg bg-cc-primary px-3 py-1.5 font-medium text-white hover:opacity-90 disabled:opacity-60"
          >
            {moment.saving ? "Saving…" : "Next"}
          </button>
        </div>
      </div>
    </div>
  );
}
