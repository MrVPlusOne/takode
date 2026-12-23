import { isBoundedString, isNonNegativeNumber } from "./synced-projection-codec.js";

/**
 * What an item waiting on the user needs from them, as the assistant judges it: the
 * assistant order of the Needs attention list sorts by it (`attention-order.ts`). A label only ever
 * changes the order of that list: it never counts or answers anything, and alerts only when a step
 * possible only from a stated time (`from`) comes up.
 *
 * Items are a leader's open questions (ref `n-<id>`, the notification) and its threads (ref the
 * thread's conversation key: `q-N`, `topic:<handle>` for a `t-N` thread, or `main`), whose label
 * stands for everything the thread holds for the user: its unread results, its Your turn mark, a
 * watched result or a returning reminder.
 */
export interface AttentionLabel {
  effort: AttentionEffort;
  waits: AttentionWaits;
  /** With `waits: "person"`: who outside Takode waits, as the row names them ("Petru", "the HR team"). */
  who?: string;
  /** The latest moment acting still helps, only when the text states or clearly implies one. */
  by?: number;
  /**
   * The earliest moment the step can be done, when it can only be done at or around a stated time
   * (keep the laptop on for Tuesday's restart): until shortly before then the item waits in
   * Other instead of Your turn.
   */
  from?: number;
  /**
   * The step stands now although agent work still runs in its thread: a finished part worth trying
   * while the rest goes on. Without it, a thread's step or result waits in Other until
   * its work settles.
   */
  ready?: boolean;
  /** The smallest honest next step, as the assistant would say it to the user. */
  step: string;
  /** When the assistant gave it. */
  at: number;
  /**
   * For a thread: the newest result it covers (when the assistant's message was sent). A thread result
   * newer than this has not been judged yet, so the thread sorts as new until its next label.
   */
  through?: number;
}

/**
 * `quick`: settled in under a minute from the step alone. `errand`: needs their hands, a device,
 * another app or another person. `think`: needs reading or weighing first. `fyi`: a thread's new
 * results ask nothing of the user (an acknowledgement, a progress note); never for a question or a
 * thread that is the user's turn.
 */
export type AttentionEffort = "quick" | "errand" | "think" | "fyi";
/**
 * What is held up: a person the user owes, an agent paused on it, follow-on work that won't start,
 * or nothing (optional, or for their information). `not-yet` is the reverse: the user's step waits on
 * agent work still running, so nothing waits on the user yet.
 */
export type AttentionWaits = "person" | "agent" | "next" | "none" | "not-yet";

export const ATTENTION_EFFORTS: readonly AttentionEffort[] = ["quick", "errand", "think", "fyi"];
export const ATTENTION_WAITS: readonly AttentionWaits[] = ["person", "agent", "next", "none", "not-yet"];

/**
 * What a leader keeps per item: its label, when the user last looked at it, Not now and Bring to
 * top. The leader's tab projection adds what the server knows of its work: `paused` (the board says
 * a quest waits on this question) and `working` (agent work is running in its thread).
 */
export interface AttentionTriage {
  label?: AttentionLabel;
  /** When the user last looked at it and left it unanswered: it stays put, and its row shows Later. */
  seenAt?: number;
  /**
   * How often the user looked at it and left it unanswered since its label, and since when: an ask
   * looked at again and again may be too big as it stands, which the assistant can tell its leader.
   */
  looks?: { count: number; since: number };
  /** The last Not now: the item is in Later until something new arrives in it or it is brought back. */
  notNowAt?: number;
  /** How often the user put it off: twice tells the assistant its label may be wrong. */
  notNowCount?: number;
  /** The Not now before the last one, which Undo restores. */
  notNowBeforeAt?: number;
  /** A Later until a time: in Later until then, then back in its place (and the phone is told). */
  laterUntil?: number;
  /** The time of the Later the last one replaced, which Undo restores. */
  laterUntilBefore?: number;
  /** A leader put it off for the user (`takode attention later`): which session, and the user's words. */
  putOffBy?: { sessionId: string; why: string };
  /** Bring back: out of Later, back to its place. */
  bringAt?: number;
  /**
   * The label was given while the thread's result was unread, so it says what to do with the result
   * rather than what is left after it.
   */
  beforeRead?: boolean;
  /** Projected: when the user last wrote in the item's thread, while that is recent (`FLOW_MS`). */
  wroteAt?: number;
  /** Projected: the same for a thread linked to it (its quest was filed there, or the other way round). */
  nearAt?: number;
  /** Projected: a quest on the leader's board waits on this question. */
  paused?: boolean;
  /** Projected: when the label's `by` makes it urgent, counted in hours the user is around (`urgentFrom`). */
  urgentAt?: number;
  /** Projected: agent work is running in the item's thread (its leader says Thread Waiting, outside a final Memory). */
  working?: boolean;
}

export const ATTENTION_STEP_MAX_LENGTH = 120;
/** A name, not a sentence: it shares a sidebar row with the step. */
export const ATTENTION_WHO_MAX_LENGTH = 24;
/** The most items a leader's tab projection carries. */
export const ATTENTION_TRIAGE_MAX_ITEMS = 60;
const MAX_REF_LENGTH = 80;

/** A question's ref is its notification ID (`n-12`); any other ref names a thread. */
export function isQuestionTriageRef(ref: string): boolean {
  return /^n-\d+$/.test(ref);
}

/** The projection's items by ref. */
export function isAttentionTriageMap(value: unknown): value is Record<string, AttentionTriage> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return (
    entries.length <= ATTENTION_TRIAGE_MAX_ITEMS &&
    entries.every(([ref, triage]) => ref.length > 0 && ref.length <= MAX_REF_LENGTH && isAttentionTriage(triage))
  );
}

function isAttentionTriage(value: unknown): value is AttentionTriage {
  if (!value || typeof value !== "object") return false;
  const triage = value as AttentionTriage;
  return (
    (triage.label === undefined || isAttentionLabel(triage.label)) &&
    (triage.seenAt === undefined || isNonNegativeNumber(triage.seenAt)) &&
    (triage.notNowAt === undefined || isNonNegativeNumber(triage.notNowAt)) &&
    (triage.notNowCount === undefined || isNonNegativeNumber(triage.notNowCount)) &&
    (triage.notNowBeforeAt === undefined || isNonNegativeNumber(triage.notNowBeforeAt)) &&
    (triage.bringAt === undefined || isNonNegativeNumber(triage.bringAt)) &&
    (triage.beforeRead === undefined || typeof triage.beforeRead === "boolean") &&
    (triage.wroteAt === undefined || isNonNegativeNumber(triage.wroteAt)) &&
    (triage.nearAt === undefined || isNonNegativeNumber(triage.nearAt)) &&
    (triage.paused === undefined || typeof triage.paused === "boolean") &&
    (triage.urgentAt === undefined || isNonNegativeNumber(triage.urgentAt)) &&
    (triage.working === undefined || typeof triage.working === "boolean")
  );
}

export function isAttentionLabel(value: unknown): value is AttentionLabel {
  if (!value || typeof value !== "object") return false;
  const label = value as AttentionLabel;
  return (
    ATTENTION_EFFORTS.includes(label.effort) &&
    ATTENTION_WAITS.includes(label.waits) &&
    (label.who === undefined || isBoundedString(label.who, ATTENTION_WHO_MAX_LENGTH)) &&
    isBoundedString(label.step, ATTENTION_STEP_MAX_LENGTH) &&
    isNonNegativeNumber(label.at) &&
    (label.by === undefined || isNonNegativeNumber(label.by)) &&
    (label.from === undefined || isNonNegativeNumber(label.from)) &&
    (label.ready === undefined || label.ready === true) &&
    (label.through === undefined || isNonNegativeNumber(label.through))
  );
}

export function attentionTriageMapsEqual(
  left: Record<string, AttentionTriage> | undefined,
  right: Record<string, AttentionTriage> | undefined,
): boolean {
  return JSON.stringify(left ?? {}) === JSON.stringify(right ?? {});
}

/**
 * One line of `takode assistant triage`: `<ref> | <effort> | <waits> | <when> | <step>`, where `<waits>`
 * is `person: <name>` when a person outside waits and is known, and `<when>`
 * is `-`, a time (by), `from <time>`, `from <time> by <time>`, `ready` or `ready by <time>`.
 */
export interface AttentionTriageLine {
  ref: string;
  effort: AttentionEffort;
  waits: AttentionWaits;
  /** Who waits, for `person` (`AttentionLabel.who`). */
  who?: string;
  /** A time the CLI already parsed, in epoch milliseconds. */
  by?: number;
  /** The earliest the step can be done, parsed like `by`. */
  from?: number;
  /** The step stands now although work still runs in its thread (`AttentionLabel.ready`). */
  ready?: boolean;
  step: string;
}

export function isAttentionTriageLine(value: unknown): value is AttentionTriageLine {
  if (!value || typeof value !== "object") return false;
  const line = value as AttentionTriageLine;
  return (
    typeof line.ref === "string" &&
    line.ref.trim().length > 0 &&
    line.ref.length <= MAX_REF_LENGTH &&
    ATTENTION_EFFORTS.includes(line.effort) &&
    ATTENTION_WAITS.includes(line.waits) &&
    (line.who === undefined ||
      (line.waits === "person" && isBoundedString(line.who, ATTENTION_WHO_MAX_LENGTH) && line.who.trim().length > 0)) &&
    typeof line.step === "string" &&
    line.step.trim().length > 0 &&
    line.step.length <= ATTENTION_STEP_MAX_LENGTH &&
    (line.by === undefined || isNonNegativeNumber(line.by)) &&
    (line.from === undefined || isNonNegativeNumber(line.from)) &&
    (line.ready === undefined || line.ready === true) &&
    (line.ready === undefined || line.from === undefined)
  );
}
