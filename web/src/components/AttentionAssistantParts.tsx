import { bringAttentionItemToTop, putOffAttentionItem } from "../api/attention.js";
import type { AssistantPlace } from "../utils/assistant-attention.js";
import type { ContextMenuItem } from "./ContextMenu.js";
import { itemRemindPresets } from "./RemindLaterChoices.js";

/** Rows in the assistant order show the assistant's next step and why they sit where they are, and take Not now from their menu. */
export interface AssistantRowInfo {
  place: AssistantPlace;
}

/** The parts of a row the assistant order changes. */
export interface AssistantRowParts {
  /** The assistant's next step: the row's first line, in place of its own (not for FYI rows: they show the news). */
  step?: string;
  /** Why the row sits where it is, when its section alone doesn't say (`attentionReason`). */
  extra?: string;
}

export function assistantRowParts(assist: AssistantRowInfo | undefined, now = Date.now()): AssistantRowParts {
  const place = assist?.place;
  if (!place) return {};
  const label = place.label;
  const reason = attentionReason(place, now);
  return {
    ...(label && place.lane !== "fyi" ? { step: label.step } : {}),
    ...(reason ? { extra: reason.text } : {}),
  };
}

/** Why a place sits where it is, in a word or two, and how loudly a row says it. */
export interface AttentionReason {
  text: string;
  /** `urgent` and `blocked` stand out (something is held up); `quiet` names a group of Everything else. */
  tone: "urgent" | "blocked" | "quiet";
}

/**
 * The reason a row shows beside its step: a stated time or Urgent at the top, what is held up for
 * the blocked ("Paused", "Reply owed", "Blocking"), Sorting for a new item whose label is due, and
 * which kind of Everything else it is (a timed Later says until when, a step that can only be done
 * from a time says from when). Ordinary next steps and
 * results to read need none: their section says it.
 */
export function attentionReason(place: AssistantPlace, now = Date.now()): AttentionReason | undefined {
  const label = place.label;
  if (place.sorting) return { text: "Sorting", tone: "quiet" };
  switch (place.lane) {
    case "urgent":
      return { text: label?.by ? `by ${formatBy(label.by, now)}` : "Urgent", tone: "urgent" };
    case "blocked":
      if (place.paused) return { text: "Paused", tone: "blocked" };
      if (label?.waits === "person") return { text: "Reply owed", tone: "blocked" };
      return { text: "Blocking", tone: "blocked" };
    case "arriving":
      return { text: "Sorting", tone: "quiet" };
    case "scheduled":
      return { text: label?.from ? `from ${formatBy(label.from, now)}` : "Not yet", tone: "quiet" };
    case "later":
      return { text: place.laterUntil ? `Until ${formatBy(place.laterUntil, now)}` : "Later", tone: "quiet" };
    case "waiting":
      return { text: "After agents", tone: "quiet" };
    case "fyi":
      return { text: "FYI", tone: "quiet" };
    default:
      return label?.by ? { text: `by ${formatBy(label.by, now)}`, tone: "quiet" } : undefined;
  }
}

/**
 * Not now first in a row's menu ("Later: until something new"), or Bring back for what is already in
 * Later. None outside leaders (nothing to put off). Looking at something never moves it, so nothing
 * else needs bringing back.
 */
export function placeMenuItems(place: AssistantPlace | undefined): ContextMenuItem[] {
  const ref = place?.ref;
  if (!place || !ref) return [];
  const failed = (what: string) => (error: unknown) => console.warn(`[attention] ${what} failed:`, error);
  if (place.lane === "later") {
    return [
      {
        label: "Bring back",
        onClick: () => void bringAttentionItemToTop(ref.sessionId, ref.ref).catch(failed("Bring back")),
        testId: "attention-bring-to-top",
      },
    ];
  }
  return [
    {
      label: "Not now",
      onClick: () => void putOffAttentionItem(ref.sessionId, ref.ref).catch(failed("Not now")),
      testId: "attention-not-now",
    },
  ];
}

/**
 * A row's Later button: the ways to put it off. Until something new arrives (Not now), or Remind me
 * later at a time, when it goes back to its place and the phone is told; a time past the item's
 * deadline says so, since the chosen time keeps it out of Urgent. None outside leaders.
 */
export function laterChoices(place: AssistantPlace | undefined, now = Date.now()): ContextMenuItem[] {
  const ref = place?.ref;
  if (!ref) return [];
  const putOff = (until?: number) =>
    void putOffAttentionItem(ref.sessionId, ref.ref, until).catch((error: unknown) =>
      console.warn("[attention] Later failed:", error),
    );
  return [
    { label: "Until something new arrives", onClick: () => putOff(), testId: "attention-later-until-news" },
    {
      label: "Remind me later",
      onClick: () => {},
      children: itemRemindPresets(new Date(now)).map((preset) => {
        const by = place?.label?.by;
        const late = by !== undefined && now + preset.durationMs > by;
        return {
          label: late ? `${preset.label} (after its deadline, ${formatBy(by, now)})` : preset.label,
          onClick: () => putOff(now + preset.durationMs),
        };
      }),
    },
  ];
}

function formatBy(at: number, now: number): string {
  const date = new Date(at);
  const sameDay = new Date(now).toDateString() === date.toDateString();
  const text = sameDay
    ? date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })
    : date.toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" });
  // "Tue 8 PM", not "Tue 8:00 PM": the pill is small.
  return text.replace(":00 ", " ");
}
