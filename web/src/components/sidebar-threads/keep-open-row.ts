import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { screenScale, scrollParent } from "../../utils/scroll-parent.js";
import { noteUiScroll } from "../../utils/ui-log-sink.js";

/**
 * Keeps the open thread's row where the user sees it while rows above it fold away (`folding`), by
 * scrolling the list up with them. At the top of the list there is nothing left to scroll, so there the
 * row moves up. A row out of sight is left alone.
 */
export function useOpenRowKeptInView(list: RefObject<HTMLElement | null>, folding: boolean): void {
  const kept = useRef<ReturnType<typeof keepRow> | null>(null);
  // After every render, so also right after a folded row left the list, before that shows.
  useLayoutEffect(() => {
    kept.current?.follow();
    if (folding) kept.current ??= list.current && keepRow(list.current);
    else {
      kept.current?.stop();
      kept.current = null;
    }
  });
  useEffect(() => {
    if (!folding) return;
    let frame = requestAnimationFrame(function follow() {
      kept.current?.follow();
      frame = requestAnimationFrame(follow);
    });
    return () => cancelAnimationFrame(frame);
  }, [folding]);
  useEffect(() => () => kept.current?.stop(), []);
}

function keepRow(list: HTMLElement): { follow: () => void; stop: () => void } | null {
  const row = list.querySelector<HTMLElement>('[aria-current="page"]');
  const scroller = scrollParent(list);
  if (!row || !scroller) return null;
  const box = scroller.getBoundingClientRect();
  const { top, bottom } = row.getBoundingClientRect();
  if (bottom <= box.top || top >= box.bottom) return null;
  // Measured in the scrolled content, so the user's own scrolling meanwhile is not taken for a fold.
  const offsetOf = () =>
    (row.getBoundingClientRect().top - scroller.getBoundingClientRect().top) / screenScale(scroller) +
    scroller.scrollTop;
  let offset = offsetOf();
  let wanted = scroller.scrollTop;
  let last = wanted;
  // The browser's own correction (Chrome's, not Safari's) would add to this one.
  const anchoring = scroller.style.overflowAnchor;
  scroller.style.overflowAnchor = "none";
  return {
    follow() {
      if (!row.isConnected) return;
      const next = offsetOf();
      const furthest = scroller.scrollHeight - scroller.clientHeight;
      const byUser = scroller.scrollTop - Math.min(last, furthest);
      // Only what folds is made up for: news that came above the row pushes it down in plain sight.
      wanted = Math.max(0, Math.min(wanted + byUser - Math.max(0, offset - next), furthest));
      offset = next;
      if (Math.abs(wanted - scroller.scrollTop) >= 0.5) {
        noteUiScroll(scroller, "keep-open-row");
        scroller.scrollTop = wanted;
      }
      last = scroller.scrollTop;
    },
    stop() {
      scroller.style.overflowAnchor = anchoring;
    },
  };
}
