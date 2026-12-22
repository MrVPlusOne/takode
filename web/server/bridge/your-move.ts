/**
 * "Your move" marks on a leader's threads (see `shared/your-move.ts`): the assistant sets one when a
 * result leaves the next step to the user, and it stays through reading until the user replies in
 * the thread or comments on its messages, taps Dismiss, or an agent clears it on the user's word, or
 * the assistant or a checking agent on clear evidence that the step was taken elsewhere (another thread,
 * Slack, offline). On only suggestive evidence it attaches it to the mark instead ("looks done"), so Dismiss is one tap beside
 * it. Kept on the leader session, so it survives restarts; browsers get the open marks through the
 * leader tab projection.
 * Nothing here alerts the phone, sounds or touches Notify Me.
 */
import {
  leaderMessageThreadKey,
  leaderResponseAssociatedThreadKeys,
} from "../../shared/leader-thread-response-routing.js";
import { normalizeThreadKey } from "../../shared/leader-projection.js";
import { normalizeThreadTarget } from "../../shared/thread-routing.js";
import {
  YOUR_MOVE_EVIDENCE_MAX_LENGTH,
  YOUR_MOVE_MAX_MARKS,
  YOUR_MOVE_NOTE_MAX_LENGTH,
  type YourMoveMark,
} from "../../shared/your-move.js";
import type { BrowserIncomingMessage, SessionNotification } from "../session-types.js";
import { threadConversationKey } from "../topic-views.js";
import { isActualHumanUserMessage } from "../user-message-classification.js";

/**
 * How a mark ended: the user's reply or comment, their Dismiss, the assistant seeing it handled elsewhere,
 * or an agent clearing it on the user's word or clear evidence (`clearYourMoveByAgent`).
 */
export type YourMoveEndReason = "reply" | "comment" | "done" | "scribe" | "agent";

/** A mark as the leader session keeps it: open, or ended and kept a while so the assistant can't re-mark the same result. */
export interface LeaderYourMove extends YourMoveMark {
  endedAt?: number;
  endedBy?: YourMoveEndReason;
  /** For a mark an agent cleared: the agent's session and its reason (the user's words or the evidence, quoted). */
  clearedBy?: { sessionId: string; why: string };
  /** The agent that noted `looksDone`. */
  looksDoneBy?: string;
}

type SessionLike = any;

interface YourMoveDeps {
  /** Also republishes the session's projections, where browsers read the marks. */
  persistSession: (session: SessionLike) => void;
}

/** Ended marks are kept this long, so a late assistant message can't bring back a result the user dealt with. */
const ENDED_KEPT_MS = 30 * 24 * 60 * 60 * 1000;

export class YourMoveError extends Error {}

/** The key a mark is kept under: the conversation the thread reads in now (a joined thread is its destination). */
export function yourMoveKey(threadKey: string): string | null {
  const target = normalizeThreadTarget(threadKey);
  return target ? threadConversationKey(normalizeThreadKey(target.threadKey)) : null;
}

/**
 * The assistant marks a thread as the user's move. The mark points at the result it is about (see
 * `newestResult`). It is refused when the user already replied or commented in the thread after that
 * result, or ended a mark on that same result: the assistant works a few minutes behind the user.
 */
export function setYourMove(
  session: SessionLike,
  input: { threadKey: string; note: string; now?: number },
  deps: YourMoveDeps,
): LeaderYourMove {
  const key = yourMoveKey(input.threadKey);
  if (!key) throw new YourMoveError(`Unknown thread "${input.threadKey}".`);
  const note = input.note.replace(/\s+/g, " ").trim();
  if (!note) throw new YourMoveError("Say in a few words what the user wanted to come back for.");
  if (note.length > YOUR_MOVE_NOTE_MAX_LENGTH) {
    throw new YourMoveError(`Keep the note to one short line (${YOUR_MOVE_NOTE_MAX_LENGTH} characters at most).`);
  }
  const now = input.now ?? Date.now();
  const marks: Record<string, LeaderYourMove> = session.state.leaderYourMove ?? {};
  const result = newestResult(session, key);
  const previous = marks[key];
  if (previous?.endedAt && previous.endedBy !== "scribe" && result && previous.messageId === result.messageId) {
    const told = previous.clearedBy ? ` (an agent cleared it: "${previous.clearedBy.why}")` : "";
    throw new YourMoveError(`The user already dealt with this thread's newest result${told}; leave it unmarked.`);
  }
  if (result && userRespondedSince(session.messageHistory ?? [], key, result.timestamp)) {
    throw new YourMoveError("The user already replied in this thread after its newest result; leave it unmarked.");
  }
  // A question waiting in the thread already holds the user's attention, and answering it ends a
  // mark anyway (Dec 11: the assistant marked q-3490 "log in, or choose rebuild or skip" while that very
  // question was open).
  if (hasOpenQuestion(session, key)) {
    throw new YourMoveError("A question in this thread already waits for the user's answer; leave it unmarked.");
  }
  // Only the note changes: keep the original time (the row says how long it has waited), the snooze
  // and evidence that it looks done, all about the same result.
  const same = previous && !previous.endedAt && previous.messageId === result?.messageId ? previous : undefined;
  const mark: LeaderYourMove = {
    note,
    setAt: same ? same.setAt : now,
    ...(result?.messageId ? { messageId: result.messageId } : {}),
    ...(previous && !previous.endedAt && previous.snoozedUntil ? { snoozedUntil: previous.snoozedUntil } : {}),
    ...(same?.looksDone ? { looksDone: same.looksDone, looksDoneBy: same.looksDoneBy } : {}),
  };
  session.state.leaderYourMove = pruned({ ...marks, [key]: mark }, now);
  deps.persistSession(session);
  return mark;
}

/** Ends a thread's open mark. Returns whether one was open. */
export function endYourMove(
  session: SessionLike,
  threadKey: string,
  by: YourMoveEndReason,
  deps: YourMoveDeps,
  now = Date.now(),
): boolean {
  return endMark(session, threadKey, { endedAt: now, endedBy: by }, deps) !== null;
}

/**
 * An agent clears a thread's mark: the user told it the thread is done or needs no more reading, or
 * it saw clear evidence outside Takode that the step was taken (the user's own Slack message, a
 * colleague stating what the user decided). The mark keeps who cleared it and why, so it can be
 * restored, and the assistant can't mark the same result again. Returns the mark it ended, or null when
 * none was open.
 */
export function clearYourMoveByAgent(
  session: SessionLike,
  threadKey: string,
  input: { sessionId: string; why: string; now?: number },
  deps: YourMoveDeps,
): LeaderYourMove | null {
  const why = reason(input.why);
  const ending = { endedAt: input.now ?? Date.now(), endedBy: "agent" as const };
  return endMark(session, threadKey, { ...ending, clearedBy: { sessionId: input.sessionId, why } }, deps);
}

/**
 * An agent saw evidence that suggests, without settling it, that the user already took the step
 * (a colleague's update that implies a decision): it rides on the open mark, so the user sees it
 * beside Dismiss and settles it with one tap. Returns the mark, or null when none is open.
 */
export function noteYourMoveLooksDone(
  session: SessionLike,
  threadKey: string,
  input: { sessionId: string; why: string },
  deps: YourMoveDeps,
): LeaderYourMove | null {
  const why = reason(input.why);
  const key = yourMoveKey(threadKey);
  const mark: LeaderYourMove | undefined = key ? session.state.leaderYourMove?.[key] : undefined;
  if (!key || !mark || mark.endedAt) return null;
  const noted: LeaderYourMove = { ...mark, looksDone: why, looksDoneBy: input.sessionId };
  session.state.leaderYourMove = { ...session.state.leaderYourMove, [key]: noted };
  deps.persistSession(session);
  return noted;
}

/**
 * Undo: reopens a thread's ended mark (when the user says it was cleared wrongly), as it was before
 * it ended, without its snooze or evidence that it looked done. Returns it, or null when the thread
 * has no ended mark (it is open, or none was kept).
 */
export function restoreYourMove(session: SessionLike, threadKey: string, deps: YourMoveDeps): LeaderYourMove | null {
  const key = yourMoveKey(threadKey);
  const mark: LeaderYourMove | undefined = key ? session.state.leaderYourMove?.[key] : undefined;
  if (!key || !mark?.endedAt) return null;
  const {
    endedAt: _endedAt,
    endedBy: _endedBy,
    clearedBy: _clearedBy,
    looksDone: _looksDone,
    looksDoneBy: _looksDoneBy,
    ...restored
  } = mark;
  session.state.leaderYourMove = { ...session.state.leaderYourMove, [key]: restored };
  deps.persistSession(session);
  return restored;
}

/** Whether the thread has an ended mark that `restoreYourMove` can reopen. */
export function hasEndedYourMove(session: SessionLike, threadKey: string): boolean {
  const key = yourMoveKey(threadKey);
  return !!(key && session.state?.leaderYourMove?.[key]?.endedAt);
}

/** Whether the thread has an open mark (snoozed included). */
export function hasOpenYourMove(session: SessionLike, threadKey: string): boolean {
  const key = yourMoveKey(threadKey);
  const mark: LeaderYourMove | undefined = key ? session.state?.leaderYourMove?.[key] : undefined;
  return !!mark && !mark.endedAt;
}

/** Remind me later: the mark hides until `until`, then shows again by itself (no alert). */
export function snoozeYourMove(session: SessionLike, threadKey: string, until: number, deps: YourMoveDeps): boolean {
  const key = yourMoveKey(threadKey);
  const marks: Record<string, LeaderYourMove> | undefined = session.state.leaderYourMove;
  const mark = key ? marks?.[key] : undefined;
  if (!key || !mark || mark.endedAt) return false;
  session.state.leaderYourMove = { ...marks, [key]: { ...mark, snoozedUntil: until } };
  deps.persistSession(session);
  return true;
}

/**
 * The user's message ends the marks it responds to: one sent in a marked thread (an answer to a
 * question there included), and one commenting on a message of a marked thread, wherever it was sent.
 * Returns how many ended.
 */
export function endYourMoveOnUserMessage(
  session: SessionLike,
  message: Extract<BrowserIncomingMessage, { type: "user_message" }>,
  deps: YourMoveDeps,
): number {
  const marks: Record<string, LeaderYourMove> | undefined = session.state.leaderYourMove;
  if (!marks || !Object.values(marks).some((mark) => !mark.endedAt)) return 0;
  const ended = new Map<string, YourMoveEndReason>();
  const own = yourMoveKey(leaderMessageThreadKey(message as Parameters<typeof leaderMessageThreadKey>[0]));
  if (own) ended.set(own, "reply");
  for (const key of commentedThreads(session.messageHistory ?? [], message))
    if (!ended.has(key)) ended.set(key, "comment");
  let count = 0;
  const now = message.timestamp || Date.now();
  for (const [key, by] of ended) {
    const mark = session.state.leaderYourMove?.[key] as LeaderYourMove | undefined;
    if (!mark || mark.endedAt) continue;
    const { snoozedUntil: _snoozed, ...rest } = mark;
    session.state.leaderYourMove = { ...session.state.leaderYourMove, [key]: { ...rest, endedAt: now, endedBy: by } };
    count += 1;
  }
  if (count > 0) deps.persistSession(session);
  return count;
}

/** The open marks, for the leader tab projection: at most `YOUR_MOVE_MAX_MARKS`, newest first. */
export function openYourMoveMarks(session: SessionLike): Record<string, YourMoveMark> {
  const marks: Record<string, LeaderYourMove> = session.state?.leaderYourMove ?? {};
  return Object.fromEntries(
    Object.entries(marks)
      .filter(([, mark]) => !mark.endedAt)
      .sort(([, left], [, right]) => right.setAt - left.setAt)
      .slice(0, YOUR_MOVE_MAX_MARKS)
      .map(([key, mark]) => [
        key,
        {
          note: mark.note,
          setAt: mark.setAt,
          ...(mark.messageId ? { messageId: mark.messageId } : {}),
          ...(mark.snoozedUntil ? { snoozedUntil: mark.snoozedUntil } : {}),
          ...(mark.looksDone ? { looksDone: mark.looksDone } : {}),
        },
      ]),
  );
}

/** An agent's reason, one line: the user's words or the evidence, quoted briefly with its source. */
function reason(raw: string): string {
  const why = raw.replace(/\s+/g, " ").trim();
  if (!why) throw new YourMoveError("Say why: the user's words, or the evidence and where you saw it.");
  if (why.length > YOUR_MOVE_EVIDENCE_MAX_LENGTH) {
    throw new YourMoveError(`Quote it briefly (${YOUR_MOVE_EVIDENCE_MAX_LENGTH} characters at most).`);
  }
  return why;
}

/** Whether an unanswered, unmuted needs-input question belongs to the thread. */
function hasOpenQuestion(session: SessionLike, key: string): boolean {
  return ((session.notifications ?? []) as SessionNotification[]).some(
    (notification) =>
      notification.category === "needs-input" &&
      !notification.done &&
      !notification.muted &&
      yourMoveKey(notification.threadKey?.trim() || notification.questId || "main") === key,
  );
}

/**
 * The result a mark is about: the thread's newest result the user was shown as unread, except that
 * a finished quest gives way to the answer or report before it that the user has not replied to
 * yet. A quest finishing right after the leader's answer must not take the answer's place: opening
 * the mark showed "quest complete" instead of the answer that asks for the decision.
 */
function newestResult(session: SessionLike, key: string): { messageId?: string; timestamp: number } | null {
  const isCompletion = (notification: SessionNotification) => notification.unreadReason === "quest-complete";
  const results = ((session.notifications ?? []) as SessionNotification[])
    .filter(
      (notification) =>
        notification.category === "review" &&
        yourMoveKey(notification.threadKey?.trim() || notification.questId || "main") === key,
    )
    .sort((left, right) => right.timestamp - left.timestamp);
  const newest = results[0];
  if (!newest) return null;
  const history = session.messageHistory ?? [];
  const decision = isCompletion(newest)
    ? results.find(
        (notification) => !isCompletion(notification) && !userRespondedSince(history, key, notification.timestamp),
      )
    : undefined;
  const result = decision ?? newest;
  return { timestamp: result.timestamp, ...(result.messageId ? { messageId: result.messageId } : {}) };
}

/** Whether the user wrote in the thread, or commented on one of its messages, after `since`. */
function userRespondedSince(history: ReadonlyArray<BrowserIncomingMessage>, key: string, since: number): boolean {
  for (let index = history.length - 1; index >= 0; index--) {
    const message = history[index]!;
    if (message.type !== "user_message") continue;
    if ((message.timestamp ?? 0) <= since) break;
    if (!isActualHumanUserMessage(message)) continue;
    if (yourMoveKey(leaderMessageThreadKey(message as Parameters<typeof leaderMessageThreadKey>[0])) === key)
      return true;
    if (commentedThreads(history, message).has(key)) return true;
  }
  return false;
}

/** The threads of the messages a user message comments on. */
function commentedThreads(
  history: ReadonlyArray<BrowserIncomingMessage>,
  message: Extract<BrowserIncomingMessage, { type: "user_message" }>,
): Set<string> {
  const keys = new Set<string>();
  const sources = new Set(
    (message.annotations ?? []).flatMap((annotation) =>
      annotation.sourceMessageId ? [annotation.sourceMessageId] : [],
    ),
  );
  if (sources.size === 0) return keys;
  for (const entry of history) {
    const id = (entry as { id?: unknown }).id ?? (entry as { message?: { id?: unknown } }).message?.id;
    if (typeof id !== "string" || !sources.has(id)) continue;
    const fields = entry as Parameters<typeof leaderMessageThreadKey>[0];
    for (const threadKey of [leaderMessageThreadKey(fields), ...leaderResponseAssociatedThreadKeys(fields)]) {
      const key = yourMoveKey(threadKey);
      if (key) keys.add(key);
    }
  }
  return keys;
}

/** Ends a thread's open mark with `ending`; returns the ended mark, or null when none was open. */
function endMark(
  session: SessionLike,
  threadKey: string,
  ending: Required<Pick<LeaderYourMove, "endedAt" | "endedBy">> & Pick<LeaderYourMove, "clearedBy">,
  deps: YourMoveDeps,
): LeaderYourMove | null {
  const key = yourMoveKey(threadKey);
  const marks: Record<string, LeaderYourMove> | undefined = session.state.leaderYourMove;
  const mark = key ? marks?.[key] : undefined;
  if (!key || !mark || mark.endedAt) return null;
  const { snoozedUntil: _snoozed, ...rest } = mark;
  const ended: LeaderYourMove = { ...rest, ...ending };
  session.state.leaderYourMove = pruned({ ...marks, [key]: ended }, ending.endedAt);
  deps.persistSession(session);
  return ended;
}

/** Drops ended marks older than `ENDED_KEPT_MS`. */
function pruned(marks: Record<string, LeaderYourMove>, now: number): Record<string, LeaderYourMove> {
  return Object.fromEntries(
    Object.entries(marks).filter(([, mark]) => !mark.endedAt || now - mark.endedAt < ENDED_KEPT_MS),
  );
}
