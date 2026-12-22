import { formatSnoozeUntil } from "../components/RemindLaterChoices.js";
import type { SessionNotification } from "../types.js";

/**
 * Where a question with a default answer stands, for rows that show it set aside (snoozed, muted or in
 * Later): it may still go ahead, so they say so. Undefined when nothing will or did go ahead.
 */
export function proceedPlanNote(notification: SessionNotification): string | undefined {
  if (notification.category !== "needs-input" || notification.done || notification.proceedAt === undefined) return;
  if (notification.proceedHeldAt !== undefined) return undefined;
  if (notification.proceededAt !== undefined) return "Went ahead on its default";
  return `Goes ahead ${formatSnoozeUntil(notification.proceedAt)}`;
}
