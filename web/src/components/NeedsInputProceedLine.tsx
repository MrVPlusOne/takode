import { useState } from "react";
import { api } from "../api.js";
import { applyServerNotification } from "../notification-status.js";
import type { SessionNotification } from "../types.js";
import { SECONDARY_BUTTON_CLASS, formatSnoozeUntil } from "./RemindLaterChoices.js";

/**
 * The plan of a question asked with a default answer: what its asker goes ahead with, and when, if
 * nobody answers, with Wait for me to keep the asker waiting instead. After the time it says the asker
 * went ahead and that an answer still counts. Takes a full row at the start of the card's action row.
 */
export function NeedsInputProceedLine({
  sessionId,
  notification,
}: {
  sessionId: string;
  notification: SessionNotification;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const defaults = defaultAnswerLabels(notification);
  if (notification.done || notification.proceedAt === undefined || defaults.length === 0) return null;

  const hold = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await api.holdNotificationProceed(sessionId, notification.id);
      applyServerNotification(sessionId, result.notification);
    } catch (err) {
      setError(`Wait for me failed. ${err instanceof Error && err.message ? err.message : "Please retry."}`);
    } finally {
      setBusy(false);
    }
  };

  const answers = defaults.join(", ");
  const text =
    notification.proceededAt !== undefined
      ? `Went ahead with ${answers} at ${formatSnoozeUntil(notification.proceededAt)}; your answer still counts`
      : notification.proceedHeldAt !== undefined
        ? "The agent waits for your answer"
        : `Goes ahead with ${answers} at ${formatSnoozeUntil(notification.proceedAt)} if unanswered`;
  const waiting = notification.proceededAt === undefined && notification.proceedHeldAt === undefined;
  return (
    <div
      className="order-first flex basis-full flex-wrap items-center gap-x-2 gap-y-1 pb-0.5 text-[11px] font-normal text-cc-muted"
      data-testid="needs-input-proceed-line"
    >
      <span className="min-w-0">{text}</span>
      {waiting && (
        <button
          data-testid="needs-input-wait-for-me"
          type="button"
          disabled={busy}
          onClick={(event) => {
            event.stopPropagation();
            void hold();
          }}
          className={SECONDARY_BUTTON_CLASS}
          title="Keep the agent waiting for your answer instead of going ahead"
        >
          {busy ? "..." : "Wait for me"}
        </button>
      )}
      {error && <p className="basis-full text-[10px] leading-snug text-cc-error">{error}</p>}
    </div>
  );
}

/** “Build it”, or with several questions “Build it” (question 2), for each question with a default. */
export function defaultAnswerLabels(notification: SessionNotification): string[] {
  if (notification.questions?.length) {
    const many = notification.questions.length > 1;
    return notification.questions.flatMap((question, index) =>
      question.defaultAnswer ? [`“${question.defaultAnswer}”${many ? ` (question ${index + 1})` : ""}`] : [],
    );
  }
  return notification.defaultAnswer ? [`“${notification.defaultAnswer}”`] : [];
}
