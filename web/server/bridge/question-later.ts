/**
 * Keeps each question's `later` flag in step with the leader's triage: the user's Later (Not now) is
 * recorded there, and while it holds the question asks for nothing anywhere, amber, counts, badge,
 * phone and reminders included. It holds as in the assistant order (`isPutOff`): until something newer
 * waits in the question's thread, the time it was put off until, or Bring back.
 */
import { isPutOff } from "../../shared/attention-order.js";
import type { AttentionTriage } from "../../shared/attention-triage.js";
import type { SessionNotification } from "../session-types.js";
import { yourTurnKey } from "./your-turn.js";

/** Sets or drops `later` on the session's open questions. Returns whether any changed. */
export function syncQuestionsInLater(
  session: { notifications?: SessionNotification[]; state?: { leaderTriage?: Record<string, AttentionTriage> } },
  now = Date.now(),
): boolean {
  const triage = session.state?.leaderTriage ?? {};
  const open = (session.notifications ?? []).filter((n) => !n.done && (n.category === "needs-input" || n.later));
  let changed = false;
  for (const question of open) {
    const later = isInLater(session, question, triage[question.id], now);
    if (later === (question.later === true)) continue;
    changed = true;
    if (!later) {
      delete question.later;
      continue;
    }
    question.later = true;
    // Put off before it rang: the user has seen it.
    delete question.ringDue;
  }
  return changed;
}

function isInLater(
  session: { notifications?: SessionNotification[] },
  question: SessionNotification,
  triage: AttentionTriage | undefined,
  now: number,
): boolean {
  if (triage?.notNowAt === undefined) return false;
  const thread = threadOf(question);
  const arrivedAt = (session.notifications ?? []).reduce(
    (latest, other) =>
      !other.done && other.timestamp > latest && threadOf(other) === thread ? other.timestamp : latest,
    question.timestamp,
  );
  return isPutOff({ ...triage, arrivedAt }, now);
}

function threadOf(notification: SessionNotification): string {
  return yourTurnKey(notification.threadKey?.trim() || notification.questId || "main") ?? "main";
}
