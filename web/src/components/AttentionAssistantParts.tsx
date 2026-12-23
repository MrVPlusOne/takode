import { bringAttentionItemToTop, putOffAttentionItem } from "../api/attention.js";
import type { AssistantPlace } from "../utils/assistant-attention.js";
import { formatBy } from "../utils/attention-state.js";
import type { ContextMenuItem } from "./ContextMenu.js";
import { itemRemindPresets } from "./RemindLaterChoices.js";

/**
 * Later first in a row's menu, with the ways to put it off, or Bring back for what is already in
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
  return [laterMenuItem(laterChoices(place))];
}

/**
 * What Later opens wherever something is put off (a row's button and menu, the message box's line):
 * until something new arrives, or Remind me later at a time, when it goes back to its place and the
 * phone is told; a time past the item's deadline (`by`) says so, since the chosen time keeps it out of
 * Urgent.
 */
export function putOffChoices(putOff: (until?: number) => void, by?: number, now = Date.now()): ContextMenuItem[] {
  return [
    { label: "Until something new arrives", onClick: () => putOff(), testId: "attention-later-until-news" },
    {
      label: "Remind me later",
      onClick: () => {},
      children: itemRemindPresets(new Date(now)).map((preset) => {
        const late = by !== undefined && now + preset.durationMs > by;
        return {
          label: late ? `${preset.label} (after its deadline, ${formatBy(by, now)})` : preset.label,
          onClick: () => putOff(now + preset.durationMs),
        };
      }),
    },
  ];
}

/** The choices of a row's Later. None outside leaders. */
export function laterChoices(place: AssistantPlace | undefined, now = Date.now()): ContextMenuItem[] {
  const ref = place?.ref;
  if (!ref) return [];
  const putOff = (until?: number) =>
    void putOffAttentionItem(ref.sessionId, ref.ref, until).catch((error: unknown) =>
      console.warn("[attention] Later failed:", error),
    );
  return putOffChoices(putOff, place.label?.by, now);
}

/** The same choices as one Later entry of a menu. */
export function laterMenuItem(choices: ContextMenuItem[]): ContextMenuItem {
  return { label: "Later", onClick: () => {}, children: choices.flatMap((choice) => choice.children ?? [choice]) };
}
