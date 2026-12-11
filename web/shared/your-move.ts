import { isBoundedString, isNonNegativeNumber } from "./synced-projection-codec.js";

/**
 * "Your move": a leader thread whose next step is the user's. A result the user asked for (research,
 * a brainstorm, an investigation they wanted in order to decide or continue) has arrived and nothing
 * waits on it, so it is not a question, but reading it is not the end of it either. The leader's
 * Scribe sets the mark with a short note on what the user wanted to come back for; reading never
 * clears it. It ends when the user replies in the thread or comments on its messages, taps Done, or
 * the Scribe sees it was handled elsewhere. Remind me later hides it until a time. It never alerts
 * the phone and is not counted as something waiting.
 */
export interface YourMoveMark {
  /** The Scribe's few words on what the user wanted to come back for ("Choose a first game milestone"). */
  note: string;
  /** When the Scribe set it. */
  setAt: number;
  /** The result it is about (the thread's newest result when set): opening it lands there. */
  messageId?: string;
  /** Set by Remind me later: hidden until then. */
  snoozedUntil?: number;
}

/** The longest note kept: one short line. */
export const YOUR_MOVE_NOTE_MAX_LENGTH = 120;
/** The most marks a leader's projection carries. */
export const YOUR_MOVE_MAX_MARKS = 50;
const MAX_MESSAGE_ID_LENGTH = 200;
const MAX_THREAD_KEY_LENGTH = 80;

/** Whether a mark shows now: it is not snoozed past `now`. */
export function isYourMoveShown(mark: Pick<YourMoveMark, "snoozedUntil">, now: number): boolean {
  return mark.snoozedUntil === undefined || mark.snoozedUntil <= now;
}

/** The projection's marks by thread key (`q-N`, a thread's `topic:<handle>`, or `main`). */
export function isYourMoveMarks(value: unknown): value is Record<string, YourMoveMark> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return (
    entries.length <= YOUR_MOVE_MAX_MARKS &&
    entries.every(([key, mark]) => isBoundedString(key, MAX_THREAD_KEY_LENGTH) && key.length > 0 && isMark(mark))
  );
}

function isMark(value: unknown): value is YourMoveMark {
  if (!value || typeof value !== "object") return false;
  const mark = value as YourMoveMark;
  return (
    isBoundedString(mark.note, YOUR_MOVE_NOTE_MAX_LENGTH) &&
    isNonNegativeNumber(mark.setAt) &&
    (mark.messageId === undefined || isBoundedString(mark.messageId, MAX_MESSAGE_ID_LENGTH)) &&
    (mark.snoozedUntil === undefined || isNonNegativeNumber(mark.snoozedUntil))
  );
}

export function yourMoveMarksEqual(
  left: Record<string, YourMoveMark> | undefined,
  right: Record<string, YourMoveMark> | undefined,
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
      a.snoozedUntil === b.snoozedUntil
    );
  });
}

/** One open mark as `GET /your-move` lists it, across leaders: for the daily briefing and agents. */
export interface YourMoveListEntry {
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
  /** The result's place in the leader's history, for a `session:N:index` link. */
  messageIndex?: number;
}
