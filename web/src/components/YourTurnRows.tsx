import type { YourTurnMark } from "../../shared/your-turn.js";
import type { YourTurnFace } from "../utils/attention-state.js";
import { YourTurnIcon, waitedText } from "./AttentionKind.js";
import { formatSnoozeUntil } from "./RemindLaterChoices.js";

/**
 * Evidence an agent saw outside Takode that the user may already have taken the step
 * (`takode your-turn looks-done`), shown with the mark so Dismiss beside it settles it in one tap.
 */
export function LooksDoneLine({ evidence, className }: { evidence: string; className: string }) {
  return (
    <span
      className={`block min-w-0 text-[10px] text-cc-muted ${className}`}
      title={`Looks done: ${evidence}`}
      data-testid="your-turn-looks-done"
    >
      <span className="font-medium text-cc-fg/70">Looks done:</span> {evidence}
    </span>
  );
}

/** What the menu of the message box's Your turn line opens with: how long it has waited (or when it comes back) and the assistant's note. */
export function YourTurnNoteHeader({ mark, face }: { mark: YourTurnMark; face: YourTurnFace }) {
  const snoozed = mark.snoozedUntil !== undefined && mark.snoozedUntil > Date.now();
  const state = snoozed
    ? `back ${formatSnoozeUntil(mark.snoozedUntil!)}`
    : `waiting ${waitedText(Date.now() - mark.setAt)}`;
  return (
    <div className="border-b border-cc-border/50 px-3 pb-2 pt-1" data-testid="composer-your-turn-menu-note">
      <div className="flex items-center gap-1 text-[10px] font-medium text-cc-muted">
        <YourTurnIcon className="h-3 w-3" />
        {face.name} · {state}
      </div>
      <div className="mt-0.5 text-[12px] text-cc-fg">{face.text}</div>
      {mark.looksDone && <LooksDoneLine evidence={mark.looksDone} className="mt-1 whitespace-normal break-words" />}
    </div>
  );
}
