import { bringAttentionItemToTop, putOffAttentionItem } from "../api/attention.js";
import type { AssistantPlace } from "../utils/assistant-attention.js";
import type { ContextMenuItem } from "./ContextMenu.js";

/** Rows in the assistant order show the Scribe's next step, and take Not now and Bring to top from their menu. */
export interface AssistantRowInfo {
  place: AssistantPlace;
}

/** The parts of a row the assistant order changes. */
export interface AssistantRowParts {
  /** The Scribe's next step: the row's first line, in place of its own (not for FYI rows: they show the news). */
  step?: string;
  /** After the row's second line: work paused on it, waiting on agents, a stated time. */
  extra?: string;
}

export function assistantRowParts(assist: AssistantRowInfo | undefined, now = Date.now()): AssistantRowParts {
  const place = assist?.place;
  if (!place) return {};
  const label = place.label;
  const extra = [
    place.paused ? "paused" : null,
    place.lane === "waiting" ? "waits on agents" : null,
    label?.by ? `by ${formatBy(label.by, now)}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return {
    ...(label && place.lane !== "fyi" ? { step: label.step } : {}),
    ...(extra ? { extra } : {}),
  };
}

/** Groups an item leaves by Bring to top: it was looked at, put off or waits on agents. */
const BROUGHT_BACK_FROM = new Set<AssistantPlace["lane"]>(["quick", "errand", "think", "later", "waiting"]);

/**
 * Not now and Bring to top for a row's menu, first in it: Not now unless the item is in Later
 * already, Bring to top once it has dropped from New. None outside leaders (nothing to put off).
 */
export function placeMenuItems(place: AssistantPlace | undefined): ContextMenuItem[] {
  const ref = place?.ref;
  if (!place || !ref) return [];
  const failed = (what: string) => (error: unknown) => console.warn(`[attention] ${what} failed:`, error);
  const items: ContextMenuItem[] = [];
  if (place.lane !== "later") {
    items.push({
      label: "Not now",
      onClick: () => void putOffAttentionItem(ref.sessionId, ref.ref).catch(failed("Not now")),
      testId: "attention-not-now",
    });
  }
  if (BROUGHT_BACK_FROM.has(place.lane)) {
    items.push({
      label: "Bring to top",
      onClick: () => void bringAttentionItemToTop(ref.sessionId, ref.ref).catch(failed("Bring to top")),
      testId: "attention-bring-to-top",
    });
  }
  return items;
}

function formatBy(at: number, now: number): string {
  const date = new Date(at);
  const sameDay = new Date(now).toDateString() === date.toDateString();
  return sameDay
    ? date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })
    : date.toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" });
}
