import type { AttentionEffort, AttentionLabel, AttentionTriage } from "./attention-triage.js";

/**
 * The assistant order of the Needs attention lists (v2, the second deep brainstorm, Dec 19): sorted
 * by what each place needs from the user and where the user stands with it. Only events move a place;
 * the clock moves nothing but a stated time.
 *
 * 1. **Now:** a stated time that is close, a leader-marked urgent answer, a reminder that came due.
 * 2. **New:** asks the user hasn't looked at yet and unread results that aren't FYI. Work paused on
 *    it first, then one-minute items, then newest first.
 * 3. **Quick**, **Errands**, **Think:** asks the user looked at and left, by what they take. Paused
 *    work first and optional ones last; otherwise the one looked at longest ago first, so each look
 *    sends a place to the back of its group.
 * 4. **Later:** what the user put off (Not now), until something new arrives in it or Bring to top.
 * 5. **Waiting on agents:** asks whose next step waits on agent work still running (the Scribe's
 *    `not-yet`, honoured only while that work runs and no quest is paused on the question).
 * 6. **FYI:** unread results that ask nothing (the Scribe's `fyi`; an unlabelled one while its thread
 *    still has work running, so "forwarded, will report back" never flashes in New).
 *
 * Looking at an ask means its question card or Your move chip stayed on screen in the open thread;
 * it counts when the user leaves the thread. A Your move mark counts as looked at when it is set,
 * since its result was read by then.
 */
export type AttentionLane = "now" | "new" | "quick" | "errand" | "think" | "later" | "waiting" | "fyi";

export const ATTENTION_LANES: readonly AttentionLane[] = [
  "now",
  "new",
  "quick",
  "errand",
  "think",
  "later",
  "waiting",
  "fyi",
];

export const ATTENTION_LANE_TITLE: Record<AttentionLane, string> = {
  now: "Now",
  new: "New",
  quick: "Quick",
  errand: "Errands",
  think: "Think",
  later: "Later",
  waiting: "Waiting on agents",
  fyi: "FYI · 有空再看",
};

/** One place of the list (a question, a thread, a watched result) as the assistant order needs it. */
export interface AttentionPlaceFacts {
  key: string;
  /** When it began waiting on the user: its oldest open item. */
  since: number;
  /** When its newest item arrived. */
  arrivedAt: number;
  /** Results (unread, watched) are read, not looked at: New until read, or FYI. */
  result?: boolean;
  label?: AttentionLabel;
  /**
   * The newest result a label must cover to count (a thread's unread result or watched result): a
   * label older than it was given before that result arrived.
   */
  needsLabelThrough?: number;
  /** When the user last looked at it and left (`AttentionTriage.seenAt`). */
  seenAt?: number;
  notNowAt?: number;
  bringAt?: number;
  /** A leader-marked urgent answer or a reminder that came due: Now, whatever its label says. */
  pressing?: boolean;
  /** A quest or session waits on it. */
  paused?: boolean;
  /** Agent work is running in its thread. */
  working?: boolean;
}

export interface OrderedAttentionPlace {
  key: string;
  lane: AttentionLane;
  /** The label the order used, when it had a current one. */
  label?: AttentionLabel;
  /** Its place in the order, compared element by element (the navigators' cursor). */
  place: (number | string)[];
}

/**
 * What a place is, for the order: a question, an urgent answer, a reminder that came due, a thread's
 * unread results, a watched quest's result, or a thread that is the user's move.
 */
export type AttentionPlaceKind = "question" | "urgent" | "reminder" | "unread" | "watched" | "your-move";

/**
 * The facts the order needs about one place, from what the list shows and the leader's triage
 * entry for it. A thread's results need a label given after the newest of them; a question's label
 * and a mark's (set by the same Scribe that judged its result) always count. A question no Scribe
 * labels (another session's) holds that session up, so it counts as paused.
 */
export function attentionPlaceFacts(place: {
  key: string;
  kind: AttentionPlaceKind;
  since: number;
  arrivedAt: number;
  /**
   * When the newest result a label must cover arrived, when it differs from `arrivedAt`: a finished
   * quest's notice comes a minute or two after the answer that holds the decision and changes nothing
   * about it, so it only counts when nothing else is new.
   */
  resultAt?: number;
  triage?: AttentionTriage;
  noScribe?: boolean;
}): AttentionPlaceFacts {
  const { key, kind, since, arrivedAt, triage } = place;
  const result = kind === "unread" || kind === "watched";
  // A mark stands alone only once its result was read: it was looked at when it was set.
  const seenAt = kind === "your-move" ? Math.max(triage?.seenAt ?? 0, arrivedAt) : triage?.seenAt;
  return {
    key,
    since,
    arrivedAt,
    ...(result ? { result: true, needsLabelThrough: place.resultAt ?? arrivedAt } : {}),
    ...(triage?.label ? { label: triage.label } : {}),
    ...(seenAt !== undefined ? { seenAt } : {}),
    ...(triage?.notNowAt !== undefined ? { notNowAt: triage.notNowAt } : {}),
    ...(triage?.bringAt !== undefined ? { bringAt: triage.bringAt } : {}),
    ...(kind === "urgent" || kind === "reminder" ? { pressing: true } : {}),
    ...(triage?.paused || (place.noScribe && kind === "question") ? { paused: true } : {}),
    ...(triage?.working ? { working: true } : {}),
  };
}

/** One place of the list, as `GET /attention` returns it. */
export interface AttentionListEntry {
  lane: AttentionLane;
  kind: AttentionPlaceKind;
  sessionId: string;
  sessionNum: number | null;
  sessionName: string;
  /** `q-N`, `t-N` or `main`; null for a session's own question outside threads. */
  thread: string | null;
  /** The question, or the thread's title. */
  title: string;
  /** What a Scribe labels it by (`takode scribe triage`); null outside leaders. */
  ref: string | null;
  /** When it began waiting on the user. */
  since: number;
  label?: AttentionLabel;
  notNowCount?: number;
  /** A quest or session waits on it. */
  paused?: boolean;
  /** The thread is also the user's move: the Scribe's note. */
  yourMove?: string;
}

/** How close a stated time must be to put the place in Now. */
const NOW_WINDOW_MS: Record<AttentionEffort, number> = {
  quick: 3 * 3_600_000,
  errand: 24 * 3_600_000,
  think: 24 * 3_600_000,
  fyi: 24 * 3_600_000,
};
/** A stated time this far past is no longer a reason for Now (the Scribe is asked to relabel it). */
const PASSED_GRACE_MS = 3_600_000;

/** Orders places as the assistant order does (see the module comment): every place once, with its lane. */
export function orderAttentionPlaces(places: readonly AttentionPlaceFacts[], now: number): OrderedAttentionPlace[] {
  return places
    .map((facts) => placeIn(facts, now))
    .sort((a, b) => comparePlaceTuples(a.place, b.place) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/** Whether `label` still judges the place: it was given after the newest result it must cover. */
export function currentAttentionLabel(facts: AttentionPlaceFacts): AttentionLabel | undefined {
  const { label, needsLabelThrough } = facts;
  if (!label) return undefined;
  if (needsLabelThrough !== undefined && (label.through ?? label.at) < needsLabelThrough) return undefined;
  return label;
}

/** Whether the user's last Not now still holds: nothing arrived in the place since, and it wasn't brought back. */
export function isPutOff(facts: Pick<AttentionPlaceFacts, "notNowAt" | "arrivedAt" | "bringAt">): boolean {
  return facts.notNowAt !== undefined && facts.notNowAt >= facts.arrivedAt && facts.notNowAt > (facts.bringAt ?? 0);
}

/**
 * Whether the user looked at the place's current ask and left it: a look since it arrived and since
 * it was last brought to the top.
 */
export function isLookedAt(facts: Pick<AttentionPlaceFacts, "seenAt" | "arrivedAt" | "bringAt">): boolean {
  const seenAt = facts.seenAt ?? -1;
  return seenAt >= facts.arrivedAt && seenAt >= (facts.bringAt ?? 0);
}

function placeIn(facts: AttentionPlaceFacts, now: number): OrderedAttentionPlace {
  const label = currentAttentionLabel(facts);
  const at = (lane: AttentionLane, ...order: (number | string)[]): OrderedAttentionPlace => ({
    key: facts.key,
    lane,
    ...(label ? { label } : {}),
    place: [ATTENTION_LANES.indexOf(lane), ...order],
  });
  const putOff = isPutOff(facts);
  // An urgent answer or a due reminder gets one turn in Now: put off, it goes to Later like the rest.
  if ((facts.pressing && !putOff) || (label && isDueSoon(label, now))) {
    return at("now", label?.by ?? Number.MAX_SAFE_INTEGER, -facts.arrivedAt);
  }
  if (putOff) return at("later", facts.notNowAt!);
  const paused = facts.paused ? 0 : 1;
  // Bring to top counts as arriving again: it goes to the top of New.
  const fresh = -Math.max(facts.arrivedAt, facts.bringAt ?? 0);
  if (facts.result) {
    // Unlabelled while its thread still has work running: most likely "forwarded, will report back".
    if (label?.effort === "fyi" || (!label && facts.working)) return at("fyi", -facts.arrivedAt);
    return at("new", paused, label?.effort === "quick" ? 0 : 1, fresh);
  }
  // A not-yet the board or the thread doesn't back up (nothing running, or a quest paused on it) is the user's.
  if (label?.waits === "not-yet") {
    if (facts.working && !facts.paused) return at("waiting", facts.arrivedAt);
    // The work it waited on finished: the ask is new again until the Scribe relabels it.
    return at("new", paused, 1, fresh);
  }
  if (!isLookedAt(facts)) return at("new", paused, label?.effort === "quick" ? 0 : 1, fresh);
  const effort = label && label.effort !== "fyi" ? label.effort : "think";
  return at(effort, paused, label?.waits === "none" ? 1 : 0, facts.seenAt ?? 0);
}

function isDueSoon(label: AttentionLabel, now: number): boolean {
  return label.by !== undefined && label.by >= now - PASSED_GRACE_MS && label.by - now <= NOW_WINDOW_MS[label.effort];
}

function comparePlaceTuples(a: readonly (number | string)[], b: readonly (number | string)[]): number {
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const left = a[index];
    const right = b[index];
    if (left === right) continue;
    if (left === undefined) return -1;
    if (right === undefined) return 1;
    if (typeof left === "number" && typeof right === "number") return left - right;
    return String(left) < String(right) ? -1 : 1;
  }
  return 0;
}
