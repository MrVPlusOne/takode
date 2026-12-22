/**
 * Replacing an open question (`takode notify needs-input --replaces <id>`): the asker makes a question
 * easier to answer without leaving the user two cards for one decision. The old card closes, and the
 * new one carries what the old one had settled: that work went ahead on its default (and so the
 * landing block on the quests it guards, `worked-ahead.ts`), or that the user asked to wait.
 */

import type { BoardRow, SessionNotification } from "../session-types.js";
import { markNotificationDone } from "./session-notification-controller.js";

type SessionLike = Parameters<typeof markNotificationDone>[0];

/** Why `replaces` cannot be replaced, or null when it is an open question of this session. */
export function replaceableQuestionError(session: SessionLike, replaces: string): string | null {
  const old = (session.notifications as SessionNotification[]).find((n) => n.id === replaces);
  if (!old || old.category !== "needs-input") return `No question ${replaces} of this session to replace.`;
  if (old.done) return `Question ${replaces} is already answered or resolved; ask anew without --replaces.`;
  return null;
}

/**
 * Closes `old` in favor of `replacement`, which takes over its went-ahead state or hold. Returns the
 * board rows `old` was linked to, and whether it held each in a User Checkpoint, so the caller links
 * the replacement the same way (a card that still holds a question without a default keeps blocking).
 */
export function replaceQuestion(
  session: SessionLike,
  old: SessionNotification,
  replacement: SessionNotification,
  deps: Parameters<typeof markNotificationDone>[3],
): Array<{ questId: string; blocking: boolean }> {
  const links = [...((session.board as Map<string, BoardRow> | undefined)?.values() ?? [])].flatMap((row) =>
    (row.waitForInput ?? []).includes(old.id)
      ? [{ questId: row.questId, blocking: true }]
      : (row.openQuestions ?? []).includes(old.id)
        ? [{ questId: row.questId, blocking: false }]
        : [],
  );
  replacement.replaces = old.id;
  if (old.proceededAt !== undefined) {
    replacement.proceededAt = old.proceededAt;
    replacement.proceedAt ??= old.proceedAt;
    if (old.guardedQuestIds?.length) replacement.guardedQuestIds = [...old.guardedQuestIds];
  }
  if (old.proceedHeldAt !== undefined) {
    replacement.proceedHeldAt = old.proceedHeldAt;
    if (old.proceedHeldBy) replacement.proceedHeldBy = old.proceedHeldBy;
    replacement.proceedAt ??= old.proceedAt;
  }
  old.replacedBy = replacement.id;
  markNotificationDone(session, old.id, true, deps);
  return links;
}
