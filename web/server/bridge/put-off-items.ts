/**
 * Keeps the `later` flag of each open question and unread result in step with the leader's triage:
 * the user's Later (Not now) is recorded there, and while it holds the item asks for nothing anywhere,
 * colour, counts, badge, phone and reminders included. It holds as in the assistant order (`isPutOff`).
 *
 * A thread's results share the thread's triage entry: something newer in the thread ends their Later.
 * A question has its own. One put off until a time waits for that time, whatever else arrives: the
 * user chose it for this question. One put off without a time is brought back by the next result in
 * its thread, for good, so the list and this flag agree. The answer in which its leader says it was
 * put off is not such a result (`keepPutOffThroughTurn`).
 */
import { isPutOff } from "../../shared/attention-order.js";
import { isQuestionTriageRef, type AttentionTriage } from "../../shared/attention-triage.js";
import type { SessionNotification } from "../session-types.js";
import { yourTurnKey } from "./your-turn.js";

type SessionWithTriage = {
  notifications?: SessionNotification[];
  state?: { leaderTriage?: Record<string, AttentionTriage> };
};

/** Sets or drops `later` on the session's open questions and unread results. Returns whether any changed. */
export function syncPutOffItems(session: SessionWithTriage, now = Date.now()): boolean {
  bringBackQuestionsWithNews(session, now);
  const triage = session.state?.leaderTriage ?? {};
  let changed = false;
  for (const item of session.notifications ?? []) {
    if (item.done || (item.category !== "needs-input" && item.category !== "review" && !item.later)) continue;
    const key = item.category === "needs-input" ? item.id : threadOf(item);
    const later = isInLater(session, item, triage[key], now);
    if (later === (item.later === true)) continue;
    changed = true;
    if (!later) {
      delete item.later;
      continue;
    }
    item.later = true;
    // Put off before it rang: the user has seen it.
    delete item.ringDue;
  }
  return changed;
}

/**
 * A leader puts a question off while it answers the user, and that answer settles when its turn ends:
 * the questions it put off since `turnStartedAt` count as put off after its answers.
 */
export function keepPutOffThroughTurn(
  session: SessionWithTriage & { id: string },
  turnStartedAt: number,
  now = Date.now(),
): void {
  updateQuestions(session, (triage) =>
    triage.putOffBy?.sessionId === session.id && (triage.notNowAt ?? 0) >= turnStartedAt
      ? { ...triage, notNowAt: now }
      : triage,
  );
}

function bringBackQuestionsWithNews(session: SessionWithTriage, now: number): void {
  updateQuestions(session, (triage, question) =>
    triage.laterUntil === undefined &&
    isPutOff({ ...triage, arrivedAt: question.timestamp }, now) &&
    newestIn(session, question) > triage.notNowAt!
      ? { ...triage, bringAt: now }
      : triage,
  );
}

function updateQuestions(
  session: SessionWithTriage,
  change: (triage: AttentionTriage, question: SessionNotification) => AttentionTriage,
): void {
  const items = session.state?.leaderTriage;
  if (!items) return;
  const changed: Record<string, AttentionTriage> = {};
  for (const [ref, triage] of Object.entries(items)) {
    if (!isQuestionTriageRef(ref) || triage.notNowAt === undefined) continue;
    const question = session.notifications?.find((item) => item.id === ref && !item.done);
    const next = question ? change(triage, question) : triage;
    if (next !== triage) changed[ref] = next;
  }
  if (Object.keys(changed).length > 0) session.state!.leaderTriage = { ...items, ...changed };
}

function isInLater(
  session: SessionWithTriage,
  item: SessionNotification,
  triage: AttentionTriage | undefined,
  now: number,
): boolean {
  if (triage?.notNowAt === undefined) return false;
  const arrivedAt = item.category === "needs-input" ? item.timestamp : newestIn(session, item);
  return isPutOff({ ...triage, arrivedAt }, now);
}

/** When the newest open item in the item's thread arrived. */
function newestIn(session: SessionWithTriage, item: SessionNotification): number {
  const thread = threadOf(item);
  return (session.notifications ?? []).reduce(
    (latest, other) =>
      !other.done && other.timestamp > latest && threadOf(other) === thread ? other.timestamp : latest,
    item.timestamp,
  );
}

function threadOf(notification: SessionNotification): string {
  return yourTurnKey(notification.threadKey?.trim() || notification.questId || "main") ?? "main";
}
