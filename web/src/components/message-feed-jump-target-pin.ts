import { useCallback, useEffect, useRef, type RefObject } from "react";
import { escapeSelectorValue } from "./message-feed-utils.js";
import { getFeedViewportScale } from "./message-feed-viewport-anchor.js";
import { noteUiScroll } from "../utils/ui-log-sink.js";

/** Long enough for late feed content (quest cards fetching their record, images) on a phone. */
export const JUMP_TARGET_PIN_MS = 5000;

const STABLE_TARGET_ATTRIBUTES = ["data-message-id", "data-feed-block-id", "data-turn-id"] as const;

interface JumpTargetPin {
  selector: string;
  offsetTop: number;
  stop: () => void;
}

/**
 * Keeps the element a message jump landed on at the place it landed while the
 * rest of the feed is still rendering around it.
 *
 * Content that mounts after a jump, such as a quest thread's description and
 * completion cards (they wait for the quest record) or images, shifts
 * everything below it. Chrome's CSS scroll anchoring usually hides that, but
 * iOS Safari has no scroll anchoring, so the target got pushed away about half
 * a second after the jump. While pinned, every size change of the feed puts
 * the target back at its landing offset before paint. The pin ends when the
 * user touches or scrolls the feed (`release`, also wired to deliberate
 * navigation), when the feed's session or thread changes, or after
 * {@link JUMP_TARGET_PIN_MS}.
 *
 * Holding the target can need more scroll range than the feed has at that
 * moment: a window replacement or a turn folding below the target shortens the
 * content under it, and the browser would clamp the correction, leaving the
 * target lower than it landed. `reserveScrollSpace` adds that room at the end.
 *
 * `pin(target, offsetTop)` holds the target at an offset recorded before the
 * DOM changed (the reading place kept across a send) and corrects at once.
 * While a target is already held the reader has not moved, so that one stays: a reading place found
 * then can be a message above it, and what loads between the two would push the target away.
 * `isHeld()` says whether a target is held: until the reader touches, wheels or
 * uses the keys (each lets go), any scroll of the feed is the pin's or the
 * browser's own (scroll anchoring, a clamp), never the reader's.
 */
export function useJumpTargetPin({
  containerRef,
  contentRootRef,
  lastScrollTopRef,
  programmaticScrollTargetRef,
  reserveScrollSpace,
  scopeKey,
}: {
  containerRef: RefObject<HTMLDivElement | null>;
  contentRootRef: RefObject<HTMLDivElement | null>;
  lastScrollTopRef: { current: number };
  programmaticScrollTargetRef: { current: number | null };
  /** Adds `additional` px of scroll range at the feed's end (at most `viewportHeight` in all). */
  reserveScrollSpace?: (additional: number, viewportHeight: number) => void;
  scopeKey: string;
}) {
  const pinRef = useRef<JumpTargetPin | null>(null);
  // Read when correcting, so a new reservation callback does not make a new `pin` (effects depend on it).
  const reserveScrollSpaceRef = useRef(reserveScrollSpace);
  reserveScrollSpaceRef.current = reserveScrollSpace;

  const release = useCallback(() => {
    pinRef.current?.stop();
    pinRef.current = null;
  }, []);

  const pin = useCallback(
    (target: HTMLElement, offsetTop?: number) => {
      // Comments that arrive from another browser record a reading place too, seconds into a visit.
      if (offsetTop !== undefined && pinRef.current) return;
      release();
      const container = containerRef.current;
      const attribute = STABLE_TARGET_ATTRIBUTES.find((name) => target.hasAttribute(name));
      if (!container || !attribute || typeof ResizeObserver === "undefined") return;
      // Look the target up by its stable id each time: a window replacement can remount it.
      const selector = `[${attribute}="${escapeSelectorValue(target.getAttribute(attribute) ?? "")}"]`;

      // `reserve`: may grow the scroll range, which renders at once, so not from React's commit phase.
      const keepInPlace = (reserve: boolean) => {
        const current = pinRef.current;
        const element = current && container.querySelector<HTMLElement>(current.selector);
        if (!current || !element) return;
        const drift = element.getBoundingClientRect().top - container.getBoundingClientRect().top - current.offsetTop;
        if (Math.abs(drift) < 1) return;
        const nextTop = container.scrollTop + drift / getFeedViewportScale(container);
        const missingRange = nextTop - (container.scrollHeight - container.clientHeight);
        if (reserve && missingRange >= 1)
          reserveScrollSpaceRef.current?.(Math.ceil(missingRange), container.clientHeight);
        programmaticScrollTargetRef.current = nextTop;
        noteUiScroll(container, "keep-jump-target");
        container.scrollTop = nextTop;
        lastScrollTopRef.current = container.scrollTop;
      };
      const observer = new ResizeObserver(() => keepInPlace(true));
      observer.observe(container);
      if (contentRootRef.current) observer.observe(contentRootRef.current);
      container.addEventListener("pointerdown", release, true);
      const timeout = setTimeout(release, JUMP_TARGET_PIN_MS);
      pinRef.current = {
        selector,
        offsetTop: offsetTop ?? target.getBoundingClientRect().top - container.getBoundingClientRect().top,
        stop: () => {
          observer.disconnect();
          container.removeEventListener("pointerdown", release, true);
          clearTimeout(timeout);
        },
      };
      if (offsetTop !== undefined) keepInPlace(false);
    },
    [containerRef, contentRootRef, lastScrollTopRef, programmaticScrollTargetRef, release],
  );

  const isHeld = useCallback(() => pinRef.current !== null, []);

  // A pinned message can also show in another thread of the same session.
  useEffect(() => release, [release, scopeKey]);

  return { pinJumpTarget: pin, releaseJumpTarget: release, isJumpTargetHeld: isHeld };
}
