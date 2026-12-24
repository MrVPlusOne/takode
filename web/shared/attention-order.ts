import type { AttentionEffort, AttentionLabel, AttentionTriage } from "./attention-triage.js";

/**
 * The assistant order of the Needs attention lists (sections read top to bottom, Dec 21): it
 * asks first who waits on the user, from what the server knows (the board pausing a quest on a
 * question) and the assistant's labels. Whether the user has looked at something never moves it: an
 * unread item only carries its unread count. Only events move a place; the clock moves nothing but a
 * stated time and a new result's wait for its label.
 *
 * 0. **Keep going:** what came back in a thread the user wrote in during the last half hour (`FLOW_MS`),
 *    latest written first, wherever it belongs below (never FYI). They hand something off, take up another
 *    thread within a minute, and want to go straight on with the answer while it is in their head (Jiayi,
 *    Dec 22). It needs no label, wears off by itself, and holds one or two rows. Replayed over four days,
 *    quick answers waited 4 active minutes instead of 7 (newest first) or 9 (longest first).
 * 1. **Your turn:** what a step of the user's moves forward, in three tiers: urgent (a close stated
 *    time, a leader-marked urgent answer, a reminder that came due); blocked (work paused on it, a
 *    person or an agent waiting); then ordinary next steps. Inside a tier, one-minute items first,
 *    then the one that has waited longest, so new arrivals join the end and never insert above the
 *    user's place.
 * 2. **To read:** every unread result with nothing to unblock, so the user can clear all of it: what takes
 *    real reading or trying first (`think`, `errand`), then quick looks, then a new result still waiting
 *    for its label (at most `JUDGING_MS`).
 *    A result is here also while work goes on in its thread or its step comes later: it is still unread.
 *    By time alone, "it's landing as you approved" sat above the day's briefing (Jiayi, Dec 22). Inside
 *    a tier, `readOrder`.
 * 3. **FYI:** unread results that ask nothing, which nobody has to hurry to (they make no sound). A section and a
 *    tab of its own (Jiayi, Dec 23): inside To read, it turned a leader's To read tab pale once only FYI was
 *    left there.
 * 4. **Other:** nothing unread, so nothing the user has to go through: an optional step in something they
 *    already read (a Your turn nobody waits on); a step that can only be done from a stated time on (the
 *    label's `from`), until shortly before then; what the user put off (Later: until something new arrives
 *    there, or until a time, when it goes back to its place); and what is still being worked on (a
 *    thread's step while agent work runs there, unless the assistant says it stands now, and a question
 *    the assistant says waits on that work: `not-yet`).
 *
 * Facts decide whether something is on the list and in which count (unread, open, put off); the
 * assistant's labels only decide the order. So a wrong label can put something late, never out of sight:
 * the user goes through all but Other, and is done when those are empty (Jiayi, Dec 22: "in the
 * UI make sure I can clear everything without missing one"). Rejected the same day: FYI in Other without
 * a dot or count and gone after a day, one inbox by time, a fourth section, and a button that marks all FYI read.
 *
 * A Your turn mark's chip in its thread carries the section's name while its thread is in the first
 * section, and its kind of Other (Optional, Later) while it is there (`utils/attention-state.ts`).
 *
 * Jiayi chose the sections, earliest-first inside a tier and no folding (Dec 21; diagnosis and a
 * three-model brainstorm: the old first split, "looked at or not", made New a gate the user had to
 * clear by opening every item, and pushed work paused on a decision below things nobody waited on).
 */
export type AttentionLane =
  | "urgent"
  | "blocked"
  | "step"
  | "read"
  | "arriving"
  | "fyi"
  | "optional"
  | "scheduled"
  | "later"
  | "waiting";

export const ATTENTION_LANES: readonly AttentionLane[] = [
  "urgent",
  "blocked",
  "step",
  "read",
  "arriving",
  "fyi",
  "optional",
  "scheduled",
  "later",
  "waiting",
];

/** How long after the user wrote in a thread what comes back there comes first ("Keep going"). */
export const FLOW_MS = 30 * 60_000;

/** The sections a list shows, top to bottom, under Keep going. */
export type OrderSection = "turn" | "read" | "fyi" | "else";

export const ORDER_SECTIONS: readonly OrderSection[] = ["turn", "read", "fyi", "else"];

export const ORDER_SECTION_OF: Record<AttentionLane, OrderSection> = {
  urgent: "turn",
  blocked: "turn",
  step: "turn",
  read: "read",
  arriving: "read",
  fyi: "fyi",
  optional: "else",
  scheduled: "else",
  later: "else",
  waiting: "else",
};

export const ORDER_SECTION_TITLE: Record<OrderSection, string> = {
  turn: "Your turn",
  read: "To read",
  fyi: "FYI",
  else: "Other",
};

/** What goes in each section, in a few plain words: shown where the user hovers its name. */
export const ORDER_SECTION_MEANING: Record<OrderSection, string> = {
  turn: "You need to do something here: answer, decide or take a step. Most pressing first.",
  read: "Every result you haven't read yet. Nothing is held up by them. The ones that take real reading or trying first, then quick looks.",
  fyi: "Just so you know: unread, but nothing to do or decide. Read these when nothing else is left; they made no sound.",
  else: "Nothing unread, so you can leave it: optional, put off, still in progress, or quiet.",
};

/** The group on top of the sections, only there while it holds something. */
export const FLOW_TITLE = "Keep going";
export const FLOW_MEANING =
  "What came back in threads you wrote in during the last half hour, so you can go straight on. After that it moves to its usual place.";

/** Each lane's name, where a row or a line names why it is where it is. */
export const ATTENTION_LANE_TITLE: Record<AttentionLane, string> = {
  urgent: "Urgent",
  blocked: "Blocked",
  step: "Next step",
  read: "To read",
  arriving: "Sorting",
  fyi: "FYI",
  optional: "Optional",
  scheduled: "Not yet",
  later: "Later",
  waiting: "In progress",
};

/** How long a new leader result waits for the assistant's label before it takes a place without one. */
export const JUDGING_MS = 2 * 60_000;

/** One place of the list (a question, a thread, a watched result) as the assistant order needs it. */
export interface AttentionPlaceFacts {
  key: string;
  /** When it began waiting on the user: its oldest open item. */
  since: number;
  /** When its newest item arrived. */
  arrivedAt: number;
  /** When its oldest unread result arrived, where that isn't `since` (a thread marked Your turn before it). */
  unreadSince?: number;
  /** Results (unread, watched): they leave when read. */
  result?: boolean;
  /** An open question: until a label or the board says otherwise, it holds work up. */
  question?: boolean;
  /** A result the user asked to be told of (Notify Me): it never waits for a label. */
  watched?: boolean;
  /** No assistant labels it (outside leaders): nothing to wait for. */
  unlabelled?: boolean;
  label?: AttentionLabel;
  /**
   * The newest result a label must cover to count (a thread's unread result or watched result): a
   * label older than it was given before that result arrived.
   */
  needsLabelThrough?: number;
  /**
   * When the user last looked at it and left (`AttentionTriage.seenAt`). It never moves a place; the
   * row offers Later then, since an ask the user keeps leaving is one they may want to put off.
   */
  seenAt?: number;
  notNowAt?: number;
  /** A Later until a time (`AttentionTriage.laterUntil`): past it, the place is back where it belongs. */
  laterUntil?: number;
  bringAt?: number;
  /**
   * When the label's `by` makes the place urgent, counted in hours the user is around (`urgentFrom`,
   * computed by the server, which knows their usual away hours); absent, the plain clock window.
   */
  urgentAt?: number;
  /** A leader-marked urgent answer or a reminder that came due: urgent, whatever its label says. */
  pressing?: boolean;
  /** A quest or session waits on it. */
  paused?: boolean;
  /** Agent work is running in its thread. */
  working?: boolean;
  /** When the user last wrote in its thread, and in one linked to it, while that is recent. */
  wroteAt?: number;
  nearAt?: number;
}

export interface OrderedAttentionPlace {
  key: string;
  lane: AttentionLane;
  /** The label the order used: the current one, or the thread's earlier one while a newer result waits for its own. */
  label?: AttentionLabel;
  /** `label` judged an earlier result: a newer one is not judged yet. */
  stale?: boolean;
  /** In Keep going: it came back where the user just wrote. `lane` is where it belongs after that. */
  flow?: boolean;
  /**
   * An unread result whose step comes later: once the work running there settles, or at the label's
   * `from`. It is something to read now all the same; only its sound waits (`result-alert-hold.ts`).
   */
  stepWaits?: "work" | "time";
  /** A new question the assistant has not labelled yet (at most `JUDGING_MS`): its row says Sorting. */
  sorting?: boolean;
  /** Its place in the order, compared element by element (the navigators' cursor). */
  place: (number | string)[];
}

/**
 * What a place is, for the order: a question, an urgent answer, a reminder that came due, a thread's
 * unread results, a watched quest's result, or a thread that is the user's turn.
 */
export type AttentionPlaceKind = "question" | "urgent" | "reminder" | "unread" | "watched" | "your-turn";

/**
 * The facts the order needs about one place, from what the list shows and the leader's triage
 * entry for it. A thread's results need a label given after the newest of them; a question's label
 * and a mark's (set by the same assistant that judged its result) always count. A question no assistant
 * labels (another session's) holds that session up, so it counts as paused.
 */
export function attentionPlaceFacts(place: {
  key: string;
  kind: AttentionPlaceKind;
  since: number;
  arrivedAt: number;
  unreadSince?: number;
  /**
   * When the newest result a label must cover arrived, when it differs from `arrivedAt`: a finished
   * quest's notice comes a minute or two after the answer that holds the decision and changes nothing
   * about it, so it only counts when nothing else is new.
   */
  resultAt?: number;
  triage?: AttentionTriage;
  noAssistant?: boolean;
}): AttentionPlaceFacts {
  const { key, kind, since, arrivedAt, triage } = place;
  const result = kind === "unread" || kind === "watched";
  // A mark stands alone only once its result was read: it was looked at when it was set.
  const seenAt = kind === "your-turn" ? Math.max(triage?.seenAt ?? 0, arrivedAt) : triage?.seenAt;
  return {
    key,
    since,
    arrivedAt,
    ...(place.unreadSince !== undefined ? { unreadSince: place.unreadSince } : {}),
    ...(result ? { result: true, needsLabelThrough: place.resultAt ?? arrivedAt } : {}),
    ...(kind === "question" ? { question: true } : {}),
    ...(kind === "watched" ? { watched: true } : {}),
    ...(place.noAssistant ? { unlabelled: true } : {}),
    ...(triage?.label ? { label: triage.label } : {}),
    ...(seenAt !== undefined ? { seenAt } : {}),
    ...(triage?.notNowAt !== undefined ? { notNowAt: triage.notNowAt } : {}),
    ...(triage?.laterUntil !== undefined ? { laterUntil: triage.laterUntil } : {}),
    ...(triage?.urgentAt !== undefined ? { urgentAt: triage.urgentAt } : {}),
    ...(triage?.bringAt !== undefined ? { bringAt: triage.bringAt } : {}),
    ...(kind === "urgent" || kind === "reminder" ? { pressing: true } : {}),
    ...(triage?.paused || (place.noAssistant && kind === "question") ? { paused: true } : {}),
    ...(triage?.working ? { working: true } : {}),
    ...(triage?.wroteAt !== undefined ? { wroteAt: triage.wroteAt } : {}),
    ...(triage?.nearAt !== undefined ? { nearAt: triage.nearAt } : {}),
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
  /** What the assistant labels it by (`takode assistant triage`); null outside leaders. */
  ref: string | null;
  /** When it began waiting on the user. */
  since: number;
  /** When its newest item arrived. */
  arrivedAt?: number;
  label?: AttentionLabel;
  /** `label` judged an earlier result of the thread; its newest is not judged yet. */
  labelStale?: boolean;
  /** On top, since the user just wrote in its thread (`OrderedAttentionPlace.flow`). */
  flow?: boolean;
  /** An unread result whose step comes later (`OrderedAttentionPlace.stepWaits`). */
  stepWaits?: "work" | "time";
  notNowCount?: number;
  /** In Later until this time (a timed Later). */
  laterUntil?: number;
  /** A quest or session waits on it. */
  paused?: boolean;
  /** Agent work runs in its thread. */
  working?: boolean;
  /** The thread is also the user's turn: the assistant's note. */
  yourTurn?: string;
}

/**
 * How close a stated time must be to make the place urgent: about as long as the step takes, with room
 * to get to it, so putting it off now would risk missing the time. Until Dec 21 an errand or a read was
 * urgent a whole day ahead, above work stopped on the user right now.
 */
const NOW_WINDOW_MS: Record<AttentionEffort, number> = {
  quick: 3_600_000,
  errand: 3 * 3_600_000,
  think: 6 * 3_600_000,
  fyi: 0,
};

/** A step that can only be done from a stated time on comes up this long before it. */
export const FROM_LEAD_MS = 10 * 60_000;

/**
 * When the user is around, for counting a stated time's lead in hours they can act: the hours of the
 * day they are usually away (in the local time of the machine computing it, `toHour` exclusive,
 * wrapping past midnight) and a declared absence.
 */
export interface UserAvailability {
  usualAway?: { fromHour: number; toHour: number } | null;
  away?: { since: number; until: number } | null;
}

/** How far back the lead is counted at most; past it, the plain clock window applies. */
const AVAILABILITY_SEARCH_MS = 7 * 24 * 3_600_000;

/**
 * From when `by` makes a place urgent: `NOW_WINDOW_MS` for its effort before it, counting only time
 * the user is around (`availability`), so an errand due at 9 AM after a night away turns urgent the
 * evening before rather than at 6 AM while they sleep. Without availability, the plain clock window.
 */
export function urgentFrom(
  label: Pick<AttentionLabel, "by" | "effort">,
  availability?: UserAvailability | null,
): number | undefined {
  if (label.by === undefined) return undefined;
  let need = NOW_WINDOW_MS[label.effort];
  const plain = label.by - need;
  if (need <= 0 || (!availability?.usualAway && !availability?.away)) return plain;
  // Walk back from `by` an hour (or the part of one) at a time, spending the lead on time around.
  let end = label.by;
  while (label.by - end < AVAILABILITY_SEARCH_MS) {
    const hour = new Date(end - 1);
    hour.setMinutes(0, 0, 0);
    const start = hour.getTime();
    if (!isUsualAwayHour(hour.getHours(), availability.usualAway)) {
      for (const [from, to] of aroundParts(start, end, availability.away)) {
        if (to - from >= need) return to - need;
        need -= to - from;
      }
    }
    end = start;
  }
  return plain;
}

/** The parts of `[start, end)` outside a declared absence, latest first. */
function aroundParts(start: number, end: number, away: UserAvailability["away"]): Array<[number, number]> {
  if (!away || away.until <= start || away.since >= end) return [[start, end]];
  const parts: Array<[number, number]> = [];
  if (away.until < end) parts.push([away.until, end]);
  if (away.since > start) parts.push([start, away.since]);
  return parts;
}

function isUsualAwayHour(hour: number, usualAway: UserAvailability["usualAway"]): boolean {
  if (!usualAway) return false;
  const { fromHour, toHour } = usualAway;
  return fromHour < toHour ? hour >= fromHour && hour < toHour : hour >= fromHour || hour < toHour;
}
/** A stated time this far past is no longer a reason for urgency (the assistant is asked to relabel it). */
const PASSED_GRACE_MS = 3_600_000;

/** Orders places as the assistant order does (see the module comment): every place once, with its lane. */
export function orderAttentionPlaces(places: readonly AttentionPlaceFacts[], now: number): OrderedAttentionPlace[] {
  return places
    .map((facts) => withFlow(placeIn(facts, now), facts, now))
    .sort((a, b) => comparePlaceTuples(a.place, b.place) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/**
 * Whether the place is in Other now: a question put off, dated for later, or waiting on work still running.
 * It then stands for nothing else in its thread, since nothing unread is ever in Other: a result there has
 * a place of its own (Dec 24: a question dated for Saturday took its thread's new results along, and one
 * went unseen for three hours).
 */
export function isInOther(facts: AttentionPlaceFacts, now: number): boolean {
  return ORDER_SECTION_OF[placeIn(facts, now).lane] === "else";
}

/** Whether `label` still judges the place: it was given after the newest result it must cover. */
export function currentAttentionLabel(facts: AttentionPlaceFacts): AttentionLabel | undefined {
  const { label, needsLabelThrough } = facts;
  if (!label) return undefined;
  if (needsLabelThrough !== undefined && (label.through ?? label.at) < needsLabelThrough) return undefined;
  return label;
}

/**
 * Whether the user's last Not now still holds: nothing arrived in the place since, it wasn't brought
 * back, and the time it was put off until (a timed Later) hasn't come.
 */
export function isPutOff(
  facts: Pick<AttentionPlaceFacts, "notNowAt" | "arrivedAt" | "bringAt" | "laterUntil">,
  now: number,
): boolean {
  return (
    facts.notNowAt !== undefined &&
    facts.notNowAt >= facts.arrivedAt &&
    facts.notNowAt > (facts.bringAt ?? 0) &&
    (facts.laterUntil === undefined || now < facts.laterUntil)
  );
}

/** Whether the user looked at the place's current ask and left it: a look since it arrived and since it was brought back. */
export function isLookedAt(facts: Pick<AttentionPlaceFacts, "seenAt" | "arrivedAt" | "bringAt">): boolean {
  const seenAt = facts.seenAt ?? -1;
  return seenAt >= facts.arrivedAt && seenAt >= (facts.bringAt ?? 0);
}

/** On top of everything while it is news in a thread the user just wrote in (see the module comment). */
function withFlow(ordered: OrderedAttentionPlace, facts: AttentionPlaceFacts, now: number): OrderedAttentionPlace {
  const { wroteAt } = facts;
  const news = facts.result || facts.question || facts.pressing;
  if (!news || wroteAt === undefined || wroteAt >= facts.arrivedAt || now - wroteAt > FLOW_MS) return ordered;
  if (ordered.lane === "fyi" || ORDER_SECTION_OF[ordered.lane] === "else") return ordered;
  return { ...ordered, flow: true, place: [-1, -wroteAt, ...ordered.place] };
}

function placeIn(facts: AttentionPlaceFacts, now: number): OrderedAttentionPlace {
  const current = currentAttentionLabel(facts);
  // A thread already judged keeps that judgment while a newer result waits for its label, so the row
  // stays where it is and moves at most once. An earlier FYI doesn't: it would keep a result that
  // may need reading down among the quiet ones.
  const label = current ?? (facts.label && facts.label.effort !== "fyi" ? facts.label : undefined);
  const at = (lane: AttentionLane, ...order: (number | string)[]): OrderedAttentionPlace => ({
    key: facts.key,
    lane,
    ...(label ? { label } : {}),
    ...(label && !current ? { stale: true } : {}),
    place: [ATTENTION_LANES.indexOf(lane), ...order],
  });
  // Inside a tier, what is linked to a thread the user just wrote in leads.
  const near = facts.nearAt !== undefined && now - facts.nearAt <= FLOW_MS ? 0 : 1;
  // Inside a tier of Your turn: one-minute items first, then the one waiting longest.
  const inTier = (lane: AttentionLane) => at(lane, near, label?.effort === "quick" ? 0 : 1, facts.since);
  const toRead = (stepWaits?: OrderedAttentionPlace["stepWaits"]): OrderedAttentionPlace => ({
    ...(label?.effort === "fyi"
      ? at("fyi", readOrder(facts))
      : at("read", label?.effort === "think" || label?.effort === "errand" ? 0 : 1, near, readOrder(facts))),
    ...(stepWaits ? { stepWaits } : {}),
  });
  const putOff = isPutOff(facts, now);
  // An urgent answer or a due reminder gets one turn on top: put off, it goes to Later like the rest.
  // A stated time keeps counting while a newer result waits for its label, so the row doesn't drop
  // out of urgent and come back; a Later until a time the user chose wins over it (the menu says when
  // that time is past the deadline).
  const timedLater = putOff && facts.laterUntil !== undefined;
  if ((facts.pressing && !putOff) || (label && isDueSoon(label, now, facts.urgentAt) && !timedLater)) {
    return at("urgent", label?.by ?? Number.MAX_SAFE_INTEGER, facts.since);
  }
  if (putOff) return at("later", -facts.notNowAt!);
  // A step that can only be done from a stated time on waits quietly until shortly before then; what
  // there is to read about it doesn't.
  if (label && isNotYetPossible(label, now)) return facts.result ? toRead("time") : at("scheduled", label.from!);
  // The board pausing a quest on it overrules any label.
  if (facts.paused) return inTier("blocked");
  // A new result waits for its label below what is judged, then takes its place once. With no label in
  // time, it is something to read.
  if (facts.result && !label && !facts.watched && !facts.unlabelled && now - facts.arrivedAt < JUDGING_MS) {
    return at("arriving", facts.arrivedAt);
  }
  // Facts settle that it is unread, so it is to be read whatever goes on there; the label only orders it.
  const waitsForWork =
    label?.waits === "not-yet"
      ? facts.working
      : // A thread's step while agent work still runs there waits until the work settles, unless the
        // assistant says it stands now (`ready`): a finished part worth trying while the rest goes on.
        // Jiayi (Dec 21) opened a course from the first section to find it still being changed.
        facts.working && !facts.question && !facts.watched && !label?.ready && !isHeldUp(label);
  if (facts.result && (!label || label.effort === "fyi" || label.waits === "none" || waitsForWork)) {
    return toRead(waitsForWork && label && label.effort !== "fyi" && label.waits !== "none" ? "work" : undefined);
  }
  if (waitsForWork) return at("waiting", facts.since);
  if (isHeldUp(label)) return inTier("blocked");
  // A question not labelled yet is a next step, saying Sorting while its label is due (most come in
  // under a minute): one the board pauses work on is already blocked above, and guessing "blocked"
  // for the rest put every new question above the next steps and dropped it again once labelled.
  if (facts.question && !label) {
    return { ...inTier("step"), ...(now - facts.arrivedAt < JUDGING_MS ? { sorting: true } : {}) };
  }
  // Nothing waits on it and it was read: an optional step (a Your turn nobody waits on). Everything
  // else is the user's next step.
  if (!facts.question && label?.waits === "none") return at("optional", -facts.arrivedAt);
  return inTier("step");
}

/** A person or an agent waits on it. */
function isHeldUp(label: AttentionLabel | undefined): boolean {
  return label?.waits === "person" || label?.waits === "agent";
}

/**
 * The order inside a tier of To read: the one that has waited longest first, so what arrives joins the
 * end and old results stop sinking. A trial (Dec 22): `-facts.arrivedAt` here is newest first again.
 */
function readOrder(facts: AttentionPlaceFacts): number {
  return facts.unreadSince ?? facts.since;
}

function isDueSoon(label: AttentionLabel, now: number, urgentAt: number | undefined): boolean {
  if (label.by === undefined || isNotYetPossible(label, now)) return false;
  return label.by >= now - PASSED_GRACE_MS && now >= (urgentAt ?? urgentFrom(label)!);
}

/** The label says the step can only be done from a time that is still more than `FROM_LEAD_MS` away. */
export function isNotYetPossible(label: Pick<AttentionLabel, "from">, now: number): boolean {
  return label.from !== undefined && now < label.from - FROM_LEAD_MS;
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
