import { isBoundedString, isNonNegativeNumber } from "./synced-projection-codec.js";

/**
 * What an item waiting on the user needs from them, as their leader's Scribe judges it: the
 * assistant order of the Needs attention list sorts by it (`attention-order.ts`). A label only ever
 * changes the order of that list: it never alerts, counts or answers anything.
 *
 * Items are a leader's open questions (ref `n-<id>`, the notification) and its threads (ref the
 * thread's conversation key: `q-N`, `topic:<handle>` for a `t-N` thread, or `main`), whose label
 * stands for everything the thread holds for the user: its unread results, its Your move mark, a
 * watched result or a returning reminder.
 */
export interface AttentionLabel {
  effort: AttentionEffort;
  waits: AttentionWaits;
  /** The latest moment acting still helps, only when the text states or clearly implies one. */
  by?: number;
  /** The smallest honest next step, as the Scribe would say it to the user. */
  step: string;
  /** When the Scribe gave it. */
  at: number;
  /**
   * For a thread: the newest result it covers (when the Scribe's message was sent). A thread result
   * newer than this has not been judged yet, so the thread sorts as new until its next label.
   */
  through?: number;
}

/**
 * `quick`: settled in under a minute from the step alone. `errand`: needs their hands, a device,
 * another app or another person. `think`: needs reading or weighing first.
 */
export type AttentionEffort = "quick" | "errand" | "think";
/**
 * What is held up: a person the user owes, an agent paused on it, follow-on work that won't start,
 * or nothing (optional, or for their information).
 */
export type AttentionWaits = "person" | "agent" | "next" | "none";

export const ATTENTION_EFFORTS: readonly AttentionEffort[] = ["quick", "errand", "think"];
export const ATTENTION_WAITS: readonly AttentionWaits[] = ["person", "agent", "next", "none"];

/** What a leader keeps per item: its label, and the user's Not now (back of its lane, nothing else). */
export interface AttentionTriage {
  label?: AttentionLabel;
  /** The last Not now: the item sorts behind the rest of its lane until something new arrives in it. */
  notNowAt?: number;
  /** How often the user put it off: twice tells the Scribe its label may be wrong. */
  notNowCount?: number;
}

export const ATTENTION_STEP_MAX_LENGTH = 120;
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
    (triage.notNowAt === undefined || isNonNegativeNumber(triage.notNowAt)) &&
    (triage.notNowCount === undefined || isNonNegativeNumber(triage.notNowCount))
  );
}

export function isAttentionLabel(value: unknown): value is AttentionLabel {
  if (!value || typeof value !== "object") return false;
  const label = value as AttentionLabel;
  return (
    ATTENTION_EFFORTS.includes(label.effort) &&
    ATTENTION_WAITS.includes(label.waits) &&
    isBoundedString(label.step, ATTENTION_STEP_MAX_LENGTH) &&
    isNonNegativeNumber(label.at) &&
    (label.by === undefined || isNonNegativeNumber(label.by)) &&
    (label.through === undefined || isNonNegativeNumber(label.through))
  );
}

export function attentionTriageMapsEqual(
  left: Record<string, AttentionTriage> | undefined,
  right: Record<string, AttentionTriage> | undefined,
): boolean {
  return JSON.stringify(left ?? {}) === JSON.stringify(right ?? {});
}

/** One line of `takode scribe triage`: `<ref> | <effort> | <waits> | <by or -> | <step>`. */
export interface AttentionTriageLine {
  ref: string;
  effort: AttentionEffort;
  waits: AttentionWaits;
  /** A time the CLI already parsed, in epoch milliseconds. */
  by?: number;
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
    typeof line.step === "string" &&
    line.step.trim().length > 0 &&
    line.step.length <= ATTENTION_STEP_MAX_LENGTH &&
    (line.by === undefined || isNonNegativeNumber(line.by))
  );
}
