import type { UiLogEvent } from "../../shared/ui-log.js";

/**
 * Where components report UI log events (a thread switch's timing, say) without depending on the
 * recorder: a no-op while the UI log is off. The recorder (`ui-log-recorder.ts`) plugs itself in.
 */
let sink: ((event: UiLogEvent) => void) | null = null;

export function recordUiLogEvent(event: UiLogEvent): void {
  sink?.(event);
}

export function setUiLogSink(next: ((event: UiLogEvent) => void) | null): void {
  sink = next;
}
