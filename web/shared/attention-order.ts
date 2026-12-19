import type { AttentionEffort, AttentionLabel, AttentionTriage, AttentionWaits } from "./attention-triage.js";

/**
 * The assistant order of the Needs attention list: by what each place needs from the user rather
 * than by what kind of thing it is (questions, unread answers, Your move...). From the Scribes'
 * labels (`attention-triage.ts`):
 *
 * 1. **Now:** a stated time that is close, a leader-marked urgent answer, a reminder that came due.
 * 2. **Waiting longest:** the one place furthest past its patience among those something waits on;
 *    a Not now on it restarts its wait, so the row rotates instead of piling up old debts on top.
 * 3. **Quick**, **Errands**, **Think**: inside each, what a person or agent waits on first, then what
 *    arrived in the last half hour (newest first, as the user works), then the longest waiting.
 * 4. **Not sorted:** a fallback for places no Scribe labelled in time (or ever will: outside leaders),
 *    in today's order (by type).
 *
 * A Scribe labels a new place within seconds (a new question goes to it at once, new results within
 * half a minute), so until then a place sits where it most likely goes: a thread with a new result in
 * the lane of its last label, anything else among the recent arrivals at the top of Quick. A Not now puts a place behind the rest of its lane until something new arrives in it.
 * Reading never moves anything: a place's lane comes from its label and its age.
 */
export type AttentionLane = "now" | "longest" | "quick" | "errand" | "think" | "unsorted";

export const ATTENTION_LANES: readonly AttentionLane[] = ["now", "longest", "quick", "errand", "think", "unsorted"];

export const ATTENTION_LANE_TITLE: Record<AttentionLane, string> = {
  now: "Now",
  longest: "Waiting longest",
  quick: "Quick",
  errand: "Errands",
  think: "Think",
  unsorted: "Not sorted",
};

/** One place of the list (a question, a thread, a watched result) as the assistant order needs it. */
export interface AttentionPlaceFacts {
  key: string;
  /** When it began waiting on the user: its oldest open item. */
  since: number;
  /** When its newest item arrived. */
  arrivedAt: number;
  label?: AttentionLabel;
  /**
   * The newest result a label must cover to count (a thread's unread result or watched result): a
   * label older than it was given before that result arrived, so the place is new again.
   */
  needsLabelThrough?: number;
  notNowAt?: number;
  /** A leader-marked urgent answer or a reminder that came due: Now, whatever its label says. */
  pressing?: boolean;
  /** No Scribe labels it (it isn't a leader's): Not sorted from the start. */
  noScribe?: boolean;
  /** Its section in today's order, for the Not sorted lane (newest first inside it). */
  section?: number;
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
 * and a mark's (set by the same Scribe that judged its result) always count.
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
  return {
    key,
    since,
    arrivedAt,
    ...(place.noScribe ? { noScribe: true } : {}),
    ...(triage?.label ? { label: triage.label } : {}),
    ...(kind === "unread" || kind === "watched" ? { needsLabelThrough: place.resultAt ?? arrivedAt } : {}),
    ...(triage?.notNowAt !== undefined ? { notNowAt: triage.notNowAt } : {}),
    ...(kind === "urgent" || kind === "reminder" ? { pressing: true } : {}),
    section: TODAY_SECTION[kind],
  };
}

/**
 * Today's sections, by type. A Your move thread counts as unread here: reading its result must not
 * drop it to the end before a Scribe has judged it (today's order does, which sinks it unseen).
 */
const TODAY_SECTION: Record<AttentionPlaceKind, number> = {
  question: 0,
  urgent: 1,
  reminder: 2,
  unread: 3,
  "your-move": 3,
  watched: 4,
};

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
  /** The thread is also the user's move: the Scribe's note. */
  yourMove?: string;
}

/** How long something may wait before it is a candidate for the Waiting longest row. */
const PATIENCE_MS: Record<AttentionEffort, number> = {
  quick: 24 * 3_600_000,
  errand: 24 * 3_600_000,
  think: 3 * 24 * 3_600_000,
};
/** How close a stated time must be to put the place in Now. */
const NOW_WINDOW_MS: Record<AttentionEffort, number> = {
  quick: 3 * 3_600_000,
  errand: 24 * 3_600_000,
  think: 24 * 3_600_000,
};
/** A stated time this far past is no longer a reason for Now (the Scribe is asked to relabel it). */
const PASSED_GRACE_MS = 3_600_000;
/** Arrivals this recent sort first in their lane, newest first. */
const RECENT_MS = 30 * 60_000;
/**
 * A place no Scribe labelled this long after it arrived goes to Not sorted: a Scribe that is busy,
 * failing or paused. Labels normally come within a minute of an arrival.
 */
export const LABEL_OVERDUE_MS = 15 * 60_000;

const WAITS_RANK: Record<AttentionWaits, number> = { person: 0, agent: 1, next: 2, none: 3 };

/** Orders places as the assistant order does (see the module comment): every place once, with its lane. */
export function orderAttentionPlaces(places: readonly AttentionPlaceFacts[], now: number): OrderedAttentionPlace[] {
  const ordered = places.map((facts) => placeIn(facts, now));
  const longest = longestWaiting(places, ordered, now);
  if (longest) {
    longest.lane = "longest";
    longest.place = [ATTENTION_LANES.indexOf("longest")];
  }
  return ordered.sort((a, b) => comparePlaceTuples(a.place, b.place) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/** Whether `label` still judges the place: it was given after the newest result it must cover. */
export function currentAttentionLabel(facts: AttentionPlaceFacts): AttentionLabel | undefined {
  const { label, needsLabelThrough } = facts;
  if (!label) return undefined;
  if (needsLabelThrough !== undefined && (label.through ?? label.at) < needsLabelThrough) return undefined;
  return label;
}

/** Whether the user's last Not now still holds: nothing arrived in the place since. */
export function isPutOff(facts: Pick<AttentionPlaceFacts, "notNowAt" | "arrivedAt">): boolean {
  return facts.notNowAt !== undefined && facts.notNowAt >= facts.arrivedAt;
}

function placeIn(facts: AttentionPlaceFacts, now: number): OrderedAttentionPlace {
  const label = currentAttentionLabel(facts);
  const putOff = isPutOff(facts) ? 1 : 0;
  const putOffAt = putOff ? facts.notNowAt! : 0;
  const withLabel = label ? { label } : {};
  // An urgent answer or a due reminder gets one turn in Now: put off, it goes to its lane like the rest.
  if ((facts.pressing && !putOff) || (label && isDueSoon(label, now))) {
    const by = label?.by ?? Number.MAX_SAFE_INTEGER;
    return { key: facts.key, lane: "now", ...withLabel, place: [rank("now"), putOff, putOffAt, by, -facts.arrivedAt] };
  }
  if (label) return { key: facts.key, lane: label.effort, label, place: lanePlace(label.effort, label.waits) };
  // Not judged since its newest result: where its last label put it, until the Scribe relabels it.
  if (facts.label) return { key: facts.key, lane: facts.label.effort, place: lanePlace(facts.label.effort, "next") };
  if (!facts.noScribe && now - facts.arrivedAt < LABEL_OVERDUE_MS) {
    return { key: facts.key, lane: "quick", place: lanePlace("quick", "next") };
  }
  return {
    key: facts.key,
    lane: "unsorted",
    place: [rank("unsorted"), putOff, putOffAt, facts.section ?? 0, -facts.arrivedAt],
  };

  function lanePlace(lane: AttentionEffort, waits: AttentionWaits): (number | string)[] {
    const recent = now - facts.arrivedAt < RECENT_MS;
    return [rank(lane), putOff, putOffAt, WAITS_RANK[waits], recent ? 0 : 1, recent ? -facts.arrivedAt : facts.since];
  }
}

function isDueSoon(label: AttentionLabel, now: number): boolean {
  return label.by !== undefined && label.by >= now - PASSED_GRACE_MS && label.by - now <= NOW_WINDOW_MS[label.effort];
}

/**
 * The place furthest past its patience among labelled ones something waits on, counting from its
 * last Not now; undefined when none is past it.
 */
function longestWaiting(
  places: readonly AttentionPlaceFacts[],
  ordered: readonly OrderedAttentionPlace[],
  now: number,
): OrderedAttentionPlace | undefined {
  let best: { entry: OrderedAttentionPlace; overdue: number } | undefined;
  ordered.forEach((entry, index) => {
    const { label } = entry;
    if (!label || label.waits === "none" || entry.lane === "now") return;
    const facts = places[index]!;
    const overdue = now - Math.max(facts.since, facts.notNowAt ?? 0) - PATIENCE_MS[label.effort];
    if (overdue > 0 && (!best || overdue > best.overdue)) best = { entry, overdue };
  });
  return best?.entry;
}

function rank(lane: AttentionLane): number {
  return ATTENTION_LANES.indexOf(lane);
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
