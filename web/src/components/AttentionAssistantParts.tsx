import { bringAttentionItemToTop, putOffAttentionItem } from "../api/attention.js";
import type { YourTurnMark } from "../../shared/your-turn.js";
import type { AssistantPlace } from "../utils/assistant-attention.js";
import { askText, attentionReason, formatBy } from "../utils/attention-state.js";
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

export function assistantRowParts(
  assist: AssistantRowInfo | undefined,
  mark?: Pick<YourTurnMark, "note" | "setAt">,
  now = Date.now(),
): AssistantRowParts {
  const place = assist?.place;
  if (!place) return {};
  const step = askText(place.label, mark);
  const reason = attentionReason(place, now);
  return {
    ...(step && place.lane !== "fyi" ? { step } : {}),
    ...(reason ? { extra: reason.text, extraMeaning: reason.meaning } : {}),
  };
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

/** The same choices as one Later entry of a row's menu; undefined outside leaders. */
export function laterMenuItem(place: AssistantPlace | undefined): ContextMenuItem | undefined {
  const choices = laterChoices(place);
  if (choices.length === 0) return undefined;
  return { label: "Later", onClick: () => {}, children: choices.flatMap((choice) => choice.children ?? [choice]) };
}
