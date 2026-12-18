import type { AssistantPlace } from "../utils/assistant-attention.js";

/** Rows in the assistant order show the Scribe's next step, and take a Not now from their menu. */
export interface AssistantRowInfo {
  place: AssistantPlace;
  /** Not now: behind the rest of its lane; absent where it can't apply (outside leaders). */
  onNotNow?: () => void;
}

/** The parts of a row the assistant order changes. */
export interface AssistantRowParts {
  /** The Scribe's next step: the row's first line, in place of its own. */
  step?: string;
  /** A stated time, after the row's second line. */
  by?: string;
}

export function assistantRowParts(assist: AssistantRowInfo | undefined, now = Date.now()): AssistantRowParts {
  const label = assist?.place.label;
  if (!label) return {};
  return { step: label.step, ...(label.by ? { by: `by ${formatBy(label.by, now)}` } : {}) };
}

/** Not now in a row's menu: the item goes behind the rest of its group. */
export function notNowMenuItem(onNotNow: () => void) {
  return { label: "Not now", onClick: onNotNow, testId: "attention-not-now" };
}

function formatBy(at: number, now: number): string {
  const date = new Date(at);
  const sameDay = new Date(now).toDateString() === date.toDateString();
  return sameDay
    ? date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })
    : date.toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" });
}
