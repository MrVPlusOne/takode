import { isBoundedString, isNonNegativeNumber } from "./synced-projection-codec.js";
import { THREAD_STATUS_MESSAGE_ID_HASH_LENGTH, threadStatusMessageIdHash } from "./thread-status-marker.js";

/**
 * "Your turn": a leader thread whose next step is the user's. A result the user asked for (research,
 * a brainstorm, an investigation they wanted in order to decide or continue) has arrived and nothing
 * waits on it, so it is not a question, but reading it is not the end of it either. The
 * assistant sets the mark with a short note on what the user wanted to come back for; reading never
 * clears it. It ends when the user replies in the thread or comments on its messages, taps Dismiss, or
 * an agent clears it on the user's word (`takode your-turn clear`), or the assistant (or a checking
 * agent such as a daily briefing) on clear evidence the step was taken elsewhere. Remind me later hides it until a time. It never alerts the phone
 * and is not counted as something waiting.
 */
export interface YourTurnMark {
  /** The assistant's few words on what the user wanted to come back for ("Choose a first game milestone"). */
  note: string;
  /** When the assistant set it. */
  setAt: number;
  /** The result it is about (the thread's newest result when set): opening it lands there. */
  messageId?: string;
  /**
   * Only in the leader tab projection, in place of a `messageId` too long for it (Codex result IDs
   * can run to 460 characters): its fingerprint, which `GET /sessions/:id/your-turn/target` turns
   * back into the ID while the mark is still open.
   */
  messageIdHash?: string;
  /** Set by Remind me later: hidden until then. */
  snoozedUntil?: number;
  /**
   * Evidence the assistant or a checking agent saw that the user may already have taken the step, quoted with its source
   * (`takode your-turn looks-done`): shown beside Dismiss, so settling it is one tap.
   */
  looksDone?: string;
}

/** The longest note kept: one short line. */
export const YOUR_TURN_NOTE_MAX_LENGTH = 120;
/** The longest reason an agent gives for clearing a mark, or evidence that it looks done: a short quote. */
export const YOUR_TURN_EVIDENCE_MAX_LENGTH = 300;
/** The most marks a leader's projection carries. */
export const YOUR_TURN_MAX_MARKS = 50;
/** The longest result ID the tab projection carries; longer ones go as `messageIdHash`. */
export const YOUR_TURN_MAX_MESSAGE_ID_LENGTH = 200;
const MAX_THREAD_KEY_LENGTH = 80;

/** Whether a mark shows now: it is not snoozed past `now`. */
export function isYourTurnShown(mark: Pick<YourTurnMark, "snoozedUntil">, now: number): boolean {
  return mark.snoozedUntil === undefined || mark.snoozedUntil <= now;
}

/** The projection's marks by thread key (`q-N`, a thread's `topic:<handle>`, or `main`). */
export function isYourTurnMarks(value: unknown): value is Record<string, YourTurnMark> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return (
    entries.length <= YOUR_TURN_MAX_MARKS &&
    entries.every(([key, mark]) => isBoundedString(key, MAX_THREAD_KEY_LENGTH) && key.length > 0 && isMark(mark))
  );
}

function isMark(value: unknown): value is YourTurnMark {
  if (!value || typeof value !== "object") return false;
  const mark = value as YourTurnMark;
  return (
    isBoundedString(mark.note, YOUR_TURN_NOTE_MAX_LENGTH) &&
    isNonNegativeNumber(mark.setAt) &&
    (mark.messageId === undefined || isBoundedString(mark.messageId, YOUR_TURN_MAX_MESSAGE_ID_LENGTH)) &&
    (mark.messageIdHash === undefined ||
      (mark.messageId === undefined &&
        typeof mark.messageIdHash === "string" &&
        mark.messageIdHash.length === THREAD_STATUS_MESSAGE_ID_HASH_LENGTH &&
        /^[0-9a-f]+$/.test(mark.messageIdHash))) &&
    (mark.snoozedUntil === undefined || isNonNegativeNumber(mark.snoozedUntil)) &&
    (mark.looksDone === undefined || isBoundedString(mark.looksDone, YOUR_TURN_EVIDENCE_MAX_LENGTH))
  );
}

export function yourTurnMarksEqual(
  left: Record<string, YourTurnMark> | undefined,
  right: Record<string, YourTurnMark> | undefined,
): boolean {
  const leftKeys = Object.keys(left ?? {});
  if (leftKeys.length !== Object.keys(right ?? {}).length) return false;
  return leftKeys.every((key) => {
    const a = left![key]!;
    const b = right?.[key];
    return (
      !!b &&
      a.note === b.note &&
      a.setAt === b.setAt &&
      a.messageId === b.messageId &&
      a.messageIdHash === b.messageIdHash &&
      a.snoozedUntil === b.snoozedUntil &&
      a.looksDone === b.looksDone
    );
  });
}

/**
 * A mark as the tab projection carries it: a result ID too long for the projection goes as its
 * fingerprint, so one long ID can't make browsers refuse the leader's whole thread list.
 */
export function projectedYourTurnMark(mark: YourTurnMark): YourTurnMark {
  if (!mark.messageId || mark.messageId.length <= YOUR_TURN_MAX_MESSAGE_ID_LENGTH) return mark;
  const { messageId, ...rest } = mark;
  return { ...rest, messageIdHash: threadStatusMessageIdHash(messageId) };
}

/** One open mark as `GET /your-turn` lists it, across leaders: for the daily briefing and agents. */
export interface YourTurnListEntry {
  leaderSessionId: string;
  leaderNum: number | null;
  leaderName: string;
  /** How the thread is written: `q-N`, `t-N` or `main`. */
  thread: string;
  /** The quest's title or the thread's name, when known. */
  title: string;
  note: string;
  setAt: number;
  snoozedUntil?: number;
  /** Evidence an agent saw that it may already be done. */
  looksDone?: string;
  /** The result's place in the leader's history, for a `session:N:index` link. */
  messageIndex?: number;
}

/** A mark an agent cleared, as `GET /your-turn/cleared` lists it: for the briefing to report, so it can be restored. */
export interface YourTurnClearedEntry {
  leaderNum: number | null;
  leaderName: string;
  /** How the thread is written: `q-N`, `t-N` or `main`. */
  thread: string;
  title: string;
  note: string;
  clearedAt: number;
  /** The agent that cleared it ("#3012 Assistant"). */
  clearedBy: string;
  /** Its reason: the user's words or the evidence, quoted. */
  why: string;
}
