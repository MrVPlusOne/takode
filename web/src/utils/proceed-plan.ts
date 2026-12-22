import { api } from "../api.js";
import type { ContextMenuItem } from "../components/ContextMenu.js";
import { formatSnoozeUntil } from "../components/RemindLaterChoices.js";
import { applyServerNotification } from "../notification-status.js";
import type { SessionNotification } from "../types.js";

/**
 * Where a question with a default answer stands, for rows that show it set aside (snoozed, muted or in
 * Later): setting it aside does not stop its default, so they say so. Undefined when nothing will or
 * did go ahead.
 */
export function proceedPlanNote(notification: SessionNotification): string | undefined {
  if (notification.category !== "needs-input" || notification.done || notification.proceedAt === undefined) return;
  if (notification.proceedHeldAt !== undefined) return undefined;
  if (notification.proceededAt !== undefined) return "Went ahead on its default";
  return `Default goes ahead ${formatSnoozeUntil(notification.proceedAt)}`;
}

/**
 * Menu lines where a question is put off or set aside: what its default does anyway, in one line, with
 * Wait for me (Stop and wait once it went ahead) right after it. None when nothing goes ahead.
 */
export function proceedPlanMenuItems(sessionId: string, notification: SessionNotification): ContextMenuItem[] {
  const plan = proceedPlanNote(notification);
  if (!plan) return [];
  const wentAhead = notification.proceededAt !== undefined;
  return [
    {
      label: wentAhead ? plan : `${plan}, even in Later`,
      onClick: () => {},
      disabled: true,
      testId: "proceed-plan-note",
    },
    {
      label: wentAhead ? "Stop and wait" : "Wait for me",
      testId: "proceed-plan-wait-for-me",
      onClick: () =>
        void api
          .holdNotificationProceed(sessionId, notification.id)
          .then((result) => applyServerNotification(sessionId, result.notification))
          .catch((error: unknown) => console.error("[attention-menu] Wait for me failed:", error)),
    },
  ];
}
