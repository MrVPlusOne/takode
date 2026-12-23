/**
 * Keeps the `later` flag of each open question and unread result in step with the leader's triage:
 * the user's Later (Not now) is recorded there, and while it holds the item asks for nothing anywhere,
 * colour, counts, badge, phone and reminders included. It holds as in the assistant order (`isPutOff`):
 * until something newer waits in the item's thread, the time it was put off until, or Bring back. A
 * question has its own triage entry; a thread's results share the thread's.
 */
import { isPutOff } from "../../shared/attention-order.js";
import type { AttentionTriage } from "../../shared/attention-triage.js";
import type { SessionNotification } from "../session-types.js";
import { yourTurnKey } from "./your-turn.js";

type SessionWithTriage = {
  notifications?: SessionNotification[];
  state?: { leaderTriage?: Record<string, AttentionTriage> };
};

/** Sets or drops `later` on the session's open questions and unread results. Returns whether any changed. */
export function syncPutOffItems(session: SessionWithTriage, now = Date.now()): boolean {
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

function isInLater(
  session: SessionWithTriage,
  item: SessionNotification,
  triage: AttentionTriage | undefined,
  now: number,
): boolean {
  if (triage?.notNowAt === undefined) return false;
  const thread = threadOf(item);
  const arrivedAt = (session.notifications ?? []).reduce(
    (latest, other) =>
      !other.done && other.timestamp > latest && threadOf(other) === thread ? other.timestamp : latest,
    item.timestamp,
  );
  return isPutOff({ ...triage, arrivedAt }, now);
}

function threadOf(notification: SessionNotification): string {
  return yourTurnKey(notification.threadKey?.trim() || notification.questId || "main") ?? "main";
}
