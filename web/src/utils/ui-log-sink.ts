import type { UiLogEvent } from "../../shared/ui-log.js";

/**
 * Where components report to the UI log without depending on the recorder: no-ops while the UI log
 * is off. The recorder (`ui-log-recorder.ts`) plugs itself in.
 */
let sink: ((event: UiLogEvent) => void) | null = null;
let scrollReasons: ((scroller: Element, reason: string) => void) | null = null;

export function recordUiLogEvent(event: UiLogEvent): void {
  sink?.(event);
}

/**
 * Says why Takode is about to scroll `scroller` (call it right before setting `scrollTop`, `scrollTo`
 * or `scrollIntoView` on something inside it), so the UI log records the move as Takode's with that
 * reason: a short dashed name such as `restore-position` or `jump-to-message`. Takode's scrolls
 * without one are still recorded as Takode's, named by the method.
 */
export function noteUiScroll(scroller: Element | null | undefined, reason: string): void {
  if (scroller) scrollReasons?.(scroller, reason);
}

export function setUiLogSink(
  next: ((event: UiLogEvent) => void) | null,
  reasons: ((scroller: Element, reason: string) => void) | null = null,
): void {
  sink = next;
  scrollReasons = reasons;
}
