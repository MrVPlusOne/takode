/**
 * A leader puts something off for the user who asked it to (`takode attention later`): the same Later
 * the user's own button gives, until something new arrives there or until a time, recorded with the
 * leader and the user's words. Nothing is marked read or answered.
 */
import { notificationThread } from "./attention-list.js";
import { putOffAttentionItem } from "./bridge/attention-triage.js";
import { hasOpenYourMove, yourMoveKey } from "./bridge/your-move.js";
import type { SessionNotification } from "./session-types.js";
import type { AttentionTriage } from "../shared/attention-triage.js";

type SessionLike = any;

/**
 * The refs a leader's `ref` stands for: a question's notification ID stands for itself; a thread for
 * the whole thread, its open questions (which hold its place in the list while open) and the thread
 * itself when anything else waits there (unread results, a watched result, Your move). None when
 * nothing waits there.
 */
export function attentionPlaceRefs(session: SessionLike, ref: string): string[] {
  const thread = yourMoveKey(ref);
  if (!thread) return [ref];
  const open = ((session.notifications ?? []) as SessionNotification[]).filter(
    (n) => !n.done && notificationThread(n) === thread,
  );
  const questions = open.filter((n) => n.category === "needs-input" && !n.muted).map((n) => n.id);
  const waits =
    open.some((n) => n.category === "review") ||
    hasOpenYourMove(session, thread) ||
    !!session.state?.threadMonitoring?.threads?.[thread]?.pending;
  return [...questions, ...(waits ? [thread] : [])];
}

/**
 * Puts everything `ref` stands for in Later, until `until` when given. The triage of the first ref
 * that names something, or null when nothing waits there.
 */
export function putOffForUser(
  session: SessionLike,
  ref: string,
  options: { until?: number; by: NonNullable<AttentionTriage["putOffBy"]> },
  deps: Parameters<typeof putOffAttentionItem>[2],
  now = Date.now(),
): AttentionTriage | null {
  const done = attentionPlaceRefs(session, ref)
    .map((each) => putOffAttentionItem(session, each, deps, now, options))
    .filter((triage): triage is AttentionTriage => !!triage);
  return done[0] ?? null;
}
