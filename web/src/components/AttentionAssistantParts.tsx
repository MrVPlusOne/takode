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
  /** Why the row sits where it is, when its section alone doesn't say (`attentionReason`), and what that means. */
  extra?: string;
  extraMeaning?: string;
}

export function assistantRowParts(assist: AssistantRowInfo | undefined, now = Date.now()): AssistantRowParts {
  const place = assist?.place;
  if (!place) return {};
  const label = place.label;
  const reason = attentionReason(place, now);
  return {
    ...(label && place.lane !== "fyi" ? { step: label.step } : {}),
    ...(reason ? { extra: reason.text, extraMeaning: reason.meaning } : {}),
  };
}

/** Why a place sits where it is, in a word or two, and how loudly a row says it. */
export interface AttentionReason {
  text: string;
  /** What `text` means for someone who never saw it: why it is there, and what clears it. */
  meaning: string;
  /** `urgent` and `blocked` stand out (something is held up); `quiet` names a group of Other. */
  tone: "urgent" | "blocked" | "quiet";
}

/**
 * The reason a row shows beside its step: a stated time or Urgent at the top, what is held up for
 * the blocked ("Paused", "Reply owed"), Sorting for a new item whose label is due, and which kind of
 * Other it is (a timed Later says until when, a step that can only be done from a time says from
 * when). Ordinary next steps and results to read need none: their section says it. Each explains
 * itself where the user hovers it, or in the row's menu (Jiayi, Dec 22: never assume a new label is
 * known). "Paused" covers work the board stopped and work the assistant says an agent stopped: they
 * were "Paused" and "Blocking", two names for one thing.
 */
export function attentionReason(place: AssistantPlace, now = Date.now()): AttentionReason | undefined {
  const label = place.label;
  const by = label?.by ? formatBy(label.by, now) : undefined;
  const quiet = (text: string, meaning: string): AttentionReason => ({ text, meaning, tone: "quiet" });
  const sorting = quiet("Sorting", "Just arrived. The assistant is working out where it belongs, in a minute or two.");
  if (place.sorting) return sorting;
  switch (place.lane) {
    case "urgent":
      return by
        ? {
            text: `by ${by}`,
            meaning: `Best done by ${by}, which is close. Clears when you deal with it.`,
            tone: "urgent",
          }
        : {
            text: "Urgent",
            meaning: "Marked urgent, or a reminder you set has come due. Clears when you have read it.",
            tone: "urgent",
          };
    case "blocked":
      return !place.paused && label?.waits === "person"
        ? {
            text: "Reply owed",
            meaning: "Someone is waiting for a reply or review from you. Clears when you deal with it.",
            tone: "blocked",
          }
        : {
            text: "Paused",
            meaning: "Work has stopped here until you answer. Clears when you answer.",
            tone: "blocked",
          };
    case "arriving":
      return sorting;
    case "optional":
      return quiet(
        "Optional",
        "You have read this, and nothing is held up. Do it if you like, or Dismiss it in the row's menu.",
      );
    case "scheduled": {
      const from = label?.from ? formatBy(label.from, now) : undefined;
      return quiet(
        from ? `from ${from}` : "Not yet",
        `You can't do this ${from ? `before ${from}` : "yet"}. It comes up by itself shortly before then.`,
      );
    }
    case "later": {
      const until = place.laterUntil ? formatBy(place.laterUntil, now) : undefined;
      return until
        ? quiet(
            `Until ${until}`,
            `Put off until ${until}. It comes back by itself then, or when something new arrives.`,
          )
        : quiet("Later", "Put off. It comes back when something new arrives, or with Bring back in the row's menu.");
    }
    case "waiting":
      return quiet(
        "In progress",
        "Agents are still working here, so there is nothing to do yet. It moves up when they finish.",
      );
    case "fyi":
      return quiet("FYI", "Just so you know: nothing to do or decide. Clears when you have read it.");
    default:
      return by ? quiet(`by ${by}`, `Best done by ${by}. It moves to the top when that gets close.`) : undefined;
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
