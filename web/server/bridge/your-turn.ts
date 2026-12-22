/**
 * "Your turn" marks on a leader's threads (see `shared/your-turn.ts`): the assistant sets one when a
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
  YOUR_TURN_EVIDENCE_MAX_LENGTH,
  YOUR_TURN_MAX_MARKS,
  YOUR_TURN_NOTE_MAX_LENGTH,
  type YourTurnMark,
} from "../../shared/your-turn.js";
import type { BrowserIncomingMessage, SessionNotification } from "../session-types.js";
import { threadConversationKey } from "../topic-views.js";
import { isActualHumanUserMessage } from "../user-message-classification.js";

/**
 * How a mark ended: the user's reply or comment, their Dismiss, the assistant seeing it handled elsewhere,
 * or an agent clearing it on the user's word or clear evidence (`clearYourTurnByAgent`).
 */
export type YourTurnEndReason = "reply" | "comment" | "done" | "scribe" | "agent";

/** A mark as the leader session keeps it: open, or ended and kept a while so the assistant can't re-mark the same result. */
export interface LeaderYourTurn extends YourTurnMark {
  endedAt?: number;
  endedBy?: YourTurnEndReason;
  /** For a mark an agent cleared: the agent's session and its reason (the user's words or the evidence, quoted). */
  clearedBy?: { sessionId: string; why: string };
  /** The agent that noted `looksDone`. */
  looksDoneBy?: string;
}

type SessionLike = any;

interface YourTurnDeps {
  /** Also republishes the session's projections, where browsers read the marks. */
  persistSession: (session: SessionLike) => void;
}

/** Ended marks are kept this long, so a late assistant message can't bring back a result the user dealt with. */
const ENDED_KEPT_MS = 30 * 24 * 60 * 60 * 1000;

export class YourTurnError extends Error {}

/** The key a mark is kept under: the conversation the thread reads in now (a joined thread is its destination). */
export function yourTurnKey(threadKey: string): string | null {
  const target = normalizeThreadTarget(threadKey);
  return target ? threadConversationKey(normalizeThreadKey(target.threadKey)) : null;
}

/**
 * The assistant marks a thread as the user's turn. The mark points at the result it is about (see
 * `newestResult`). It is refused when the user already replied or commented in the thread after that
 * result, or ended a mark on that same result: the assistant works a few minutes behind the user.
 */
export function setYourTurn(
  session: SessionLike,
  input: { threadKey: string; note: string; now?: number },
  deps: YourTurnDeps,
): LeaderYourTurn {
  const key = yourTurnKey(input.threadKey);
  if (!key) throw new YourTurnError(`Unknown thread "${input.threadKey}".`);
  const note = input.note.replace(/\s+/g, " ").trim();
  if (!note) throw new YourTurnError("Say in a few words what the user wanted to come back for.");
  if (note.length > YOUR_TURN_NOTE_MAX_LENGTH) {
    throw new YourTurnError(`Keep the note to one short line (${YOUR_TURN_NOTE_MAX_LENGTH} characters at most).`);
  }
  const now = input.now ?? Date.now();
  const marks: Record<string, LeaderYourTurn> = session.state.leaderYourTurn ?? {};
  const result = unsettledResult(session, key);
  const previous = marks[key];
  // Only the note changes: keep the original time (the row says how long it has waited), the snooze
  // and evidence that it looks done, all about the same result.
  const same = previous && !previous.endedAt && previous.messageId === result?.messageId ? previous : undefined;
  const mark: LeaderYourTurn = {
    note,
    setAt: same ? same.setAt : now,
    ...(result?.messageId ? { messageId: result.messageId } : {}),
    ...(previous && !previous.endedAt && previous.snoozedUntil ? { snoozedUntil: previous.snoozedUntil } : {}),
    ...(same?.looksDone ? { looksDone: same.looksDone, looksDoneBy: same.looksDoneBy } : {}),
  };
  session.state.leaderYourTurn = pruned({ ...marks, [key]: mark }, now);
  deps.persistSession(session);
  return mark;
}

/**
 * The thread's newest result, whose next step the assistant judged to be the user's. Throws when the
 * user already settled it (they replied, or its mark was ended) or a question in the thread already
 * asks them: the assistant works a few minutes behind.
 */
export function unsettledResult(session: SessionLike, key: string): { messageId?: string; timestamp: number } | null {
  const result = newestResult(session, key);
  const previous: LeaderYourTurn | undefined = session.state.leaderYourTurn?.[key];
  if (previous?.endedAt && previous.endedBy !== "scribe" && result && previous.messageId === result.messageId) {
    const told = previous.clearedBy ? ` (an agent cleared it: "${previous.clearedBy.why}")` : "";
    throw new YourTurnError(`The user already dealt with this thread's newest result${told}; leave it.`);
  }
  if (result && userRespondedSince(session.messageHistory ?? [], key, result.timestamp)) {
    throw new YourTurnError("The user already replied in this thread after its newest result; leave it.");
  }
  // A question waiting in the thread already holds the user's attention, and answering it ends a
  // mark anyway (Dec 11: the assistant marked a thread "log in, or choose rebuild or skip" while that
  // very question was open).
  if (hasOpenQuestion(session, key)) {
    throw new YourTurnError("A question in this thread already waits for the user's answer; leave it.");
  }
  return result;
}

/** Ends a thread's open mark. Returns whether one was open. */
export function endYourTurn(
  session: SessionLike,
  threadKey: string,
  by: YourTurnEndReason,
  deps: YourTurnDeps,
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
export function clearYourTurnByAgent(
  session: SessionLike,
  threadKey: string,
  input: { sessionId: string; why: string; now?: number },
  deps: YourTurnDeps,
): LeaderYourTurn | null {
  const why = reason(input.why);
  const ending = { endedAt: input.now ?? Date.now(), endedBy: "agent" as const };
  return endMark(session, threadKey, { ...ending, clearedBy: { sessionId: input.sessionId, why } }, deps);
}

/**
 * An agent saw evidence that suggests, without settling it, that the user already took the step
 * (a colleague's update that implies a decision): it rides on the open mark, so the user sees it
 * beside Dismiss and settles it with one tap. Returns the mark, or null when none is open.
 */
export function noteYourTurnLooksDone(
  session: SessionLike,
  threadKey: string,
  input: { sessionId: string; why: string },
  deps: YourTurnDeps,
): LeaderYourTurn | null {
  const why = reason(input.why);
  const key = yourTurnKey(threadKey);
  const mark: LeaderYourTurn | undefined = key ? session.state.leaderYourTurn?.[key] : undefined;
  if (!key || !mark || mark.endedAt) return null;
  const noted: LeaderYourTurn = { ...mark, looksDone: why, looksDoneBy: input.sessionId };
  session.state.leaderYourTurn = { ...session.state.leaderYourTurn, [key]: noted };
  deps.persistSession(session);
  return noted;
}

/**
 * Undo: reopens a thread's ended mark (when the user says it was cleared wrongly), as it was before
 * it ended, without its snooze or evidence that it looked done. Returns it, or null when the thread
 * has no ended mark (it is open, or none was kept).
 */
export function restoreYourTurn(session: SessionLike, threadKey: string, deps: YourTurnDeps): LeaderYourTurn | null {
  const key = yourTurnKey(threadKey);
  const mark: LeaderYourTurn | undefined = key ? session.state.leaderYourTurn?.[key] : undefined;
  if (!key || !mark?.endedAt) return null;
  const {
    endedAt: _endedAt,
    endedBy: _endedBy,
    clearedBy: _clearedBy,
    looksDone: _looksDone,
    looksDoneBy: _looksDoneBy,
    ...restored
  } = mark;
  session.state.leaderYourTurn = { ...session.state.leaderYourTurn, [key]: restored };
  deps.persistSession(session);
  return restored;
}

/** Whether the thread has an ended mark that `restoreYourTurn` can reopen. */
export function hasEndedYourTurn(session: SessionLike, threadKey: string): boolean {
  const key = yourTurnKey(threadKey);
  return !!(key && session.state?.leaderYourTurn?.[key]?.endedAt);
}

/** Whether the thread has an open mark (snoozed included). */
export function hasOpenYourTurn(session: SessionLike, threadKey: string): boolean {
  const key = yourTurnKey(threadKey);
  const mark: LeaderYourTurn | undefined = key ? session.state?.leaderYourTurn?.[key] : undefined;
  return !!mark && !mark.endedAt;
}

/** Remind me later: the mark hides until `until`, then shows again by itself (no alert). */
export function snoozeYourTurn(session: SessionLike, threadKey: string, until: number, deps: YourTurnDeps): boolean {
  const key = yourTurnKey(threadKey);
  const marks: Record<string, LeaderYourTurn> | undefined = session.state.leaderYourTurn;
  const mark = key ? marks?.[key] : undefined;
  if (!key || !mark || mark.endedAt) return false;
  session.state.leaderYourTurn = { ...marks, [key]: { ...mark, snoozedUntil: until } };
  deps.persistSession(session);
  return true;
}

/**
 * The user's message ends the marks it responds to: one sent in a marked thread (an answer to a
 * question there included), and one commenting on a message of a marked thread, wherever it was sent.
 * Returns how many ended.
 */
export function endYourTurnOnUserMessage(
  session: SessionLike,
  message: Extract<BrowserIncomingMessage, { type: "user_message" }>,
  deps: YourTurnDeps,
): number {
  const marks: Record<string, LeaderYourTurn> | undefined = session.state.leaderYourTurn;
  if (!marks || !Object.values(marks).some((mark) => !mark.endedAt)) return 0;
  const ended = new Map<string, YourTurnEndReason>();
  const own = yourTurnKey(leaderMessageThreadKey(message as Parameters<typeof leaderMessageThreadKey>[0]));
  if (own) ended.set(own, "reply");
  for (const key of commentedThreads(session.messageHistory ?? [], message))
    if (!ended.has(key)) ended.set(key, "comment");
  let count = 0;
  const now = message.timestamp || Date.now();
  for (const [key, by] of ended) {
    const mark = session.state.leaderYourTurn?.[key] as LeaderYourTurn | undefined;
    if (!mark || mark.endedAt) continue;
    const { snoozedUntil: _snoozed, ...rest } = mark;
    session.state.leaderYourTurn = { ...session.state.leaderYourTurn, [key]: { ...rest, endedAt: now, endedBy: by } };
    count += 1;
  }
  if (count > 0) deps.persistSession(session);
  return count;
}

/** The open marks, for the leader tab projection: at most `YOUR_TURN_MAX_MARKS`, newest first. */
export function openYourTurnMarks(session: SessionLike): Record<string, YourTurnMark> {
  const marks: Record<string, LeaderYourTurn> = session.state?.leaderYourTurn ?? {};
  return Object.fromEntries(
    Object.entries(marks)
      .filter(([, mark]) => !mark.endedAt)
      .sort(([, left], [, right]) => right.setAt - left.setAt)
      .slice(0, YOUR_TURN_MAX_MARKS)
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
  if (!why) throw new YourTurnError("Say why: the user's words, or the evidence and where you saw it.");
  if (why.length > YOUR_TURN_EVIDENCE_MAX_LENGTH) {
    throw new YourTurnError(`Quote it briefly (${YOUR_TURN_EVIDENCE_MAX_LENGTH} characters at most).`);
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
      yourTurnKey(notification.threadKey?.trim() || notification.questId || "main") === key,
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
        yourTurnKey(notification.threadKey?.trim() || notification.questId || "main") === key,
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
    if (yourTurnKey(leaderMessageThreadKey(message as Parameters<typeof leaderMessageThreadKey>[0])) === key)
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
      const key = yourTurnKey(threadKey);
      if (key) keys.add(key);
    }
  }
  return keys;
}

/** Ends a thread's open mark with `ending`; returns the ended mark, or null when none was open. */
function endMark(
  session: SessionLike,
  threadKey: string,
  ending: Required<Pick<LeaderYourTurn, "endedAt" | "endedBy">> & Pick<LeaderYourTurn, "clearedBy">,
  deps: YourTurnDeps,
): LeaderYourTurn | null {
  const key = yourTurnKey(threadKey);
  const marks: Record<string, LeaderYourTurn> | undefined = session.state.leaderYourTurn;
  const mark = key ? marks?.[key] : undefined;
  if (!key || !mark || mark.endedAt) return null;
  const { snoozedUntil: _snoozed, ...rest } = mark;
  const ended: LeaderYourTurn = { ...rest, ...ending };
  session.state.leaderYourTurn = pruned({ ...marks, [key]: ended }, ending.endedAt);
  deps.persistSession(session);
  return ended;
}

/** Drops ended marks older than `ENDED_KEPT_MS`. */
function pruned(marks: Record<string, LeaderYourTurn>, now: number): Record<string, LeaderYourTurn> {
  return Object.fromEntries(
    Object.entries(marks).filter(([, mark]) => !mark.endedAt || now - mark.endedAt < ENDED_KEPT_MS),
  );
}
