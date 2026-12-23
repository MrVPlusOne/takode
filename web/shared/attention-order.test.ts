import { describe, expect, it } from "vitest";
import {
  attentionPlaceFacts,
  FROM_LEAD_MS,
  JUDGING_MS,
  urgentFrom,
  ORDER_SECTION_OF,
  orderAttentionPlaces,
  type AttentionPlaceFacts,
} from "./attention-order.js";
import type { AttentionLabel } from "./attention-triage.js";

const NOW = Date.parse("2026-12-21T16:00:00-08:00");
const HOUR = 3_600_000;

function label(overrides: Partial<AttentionLabel> = {}): AttentionLabel {
  return { effort: "quick", waits: "next", step: "Say go", at: NOW - HOUR, ...overrides };
}

/** A question that arrived two hours ago. */
function question(key: string, overrides: Partial<AttentionPlaceFacts> = {}): AttentionPlaceFacts {
  return { key, since: NOW - 2 * HOUR, arrivedAt: NOW - 2 * HOUR, question: true, ...overrides };
}

/** A Your turn thread (no question, no unread result) marked two hours ago. */
function mark(key: string, overrides: Partial<AttentionPlaceFacts> = {}): AttentionPlaceFacts {
  return { key, since: NOW - 2 * HOUR, arrivedAt: NOW - 2 * HOUR, ...overrides };
}

/** A thread's unread result that arrived two hours ago. */
function result(key: string, overrides: Partial<AttentionPlaceFacts> = {}): AttentionPlaceFacts {
  return {
    key,
    since: NOW - 2 * HOUR,
    arrivedAt: NOW - 2 * HOUR,
    result: true,
    needsLabelThrough: NOW - 2 * HOUR,
    ...overrides,
  };
}

const order = (places: AttentionPlaceFacts[], now = NOW) =>
  orderAttentionPlaces(places, now).map((entry) => `${entry.lane}:${entry.key}`);

describe("orderAttentionPlaces", () => {
  // The three sections top to bottom (Dec 21, the user's choice): Your turn in three tiers (urgent,
  // blocked, next steps), To read with FYI last, then Other (Later, still being worked on).
  it("reads top to bottom: urgent, blocked, next steps, to read, FYI, then Later and waiting", () => {
    const ordered = orderAttentionPlaces(
      [
        result("fyi", { label: label({ effort: "fyi", waits: "none", at: NOW }) }),
        question("gated", { label: label({ effort: "errand", waits: "not-yet" }), working: true }),
        question("put-off", { label: label({ waits: "agent" }), notNowAt: NOW - 30 * 60_000 }),
        result("report", { label: label({ effort: "think", waits: "none", at: NOW }) }),
        question("next", { label: label({ effort: "think" }) }),
        question("paused", { label: label({ effort: "think", waits: "none" }), paused: true }),
        question("deadline", { label: label({ effort: "think", by: NOW + 2 * HOUR }) }),
      ],
      NOW,
    );
    expect(ordered.map((entry) => `${entry.lane}:${entry.key}`)).toEqual([
      "urgent:deadline",
      "blocked:paused",
      "step:next",
      "read:report",
      "fyi:fyi",
      "later:put-off",
      "waiting:gated",
    ]);
    expect(ordered.map((entry) => ORDER_SECTION_OF[entry.lane])).toEqual([
      "turn",
      "turn",
      "turn",
      "read",
      "read",
      "else",
      "else",
    ]);
  });

  // Blocked: the board pausing work on it (whatever the label says), or an agent or a person waiting.
  it("puts what holds work or a person up in the blocked tier", () => {
    expect(
      order([
        question("optional", { label: label({ waits: "none" }) }),
        question("agent", { label: label({ effort: "think", waits: "agent" }) }),
        result("person", { label: label({ effort: "errand", waits: "person", at: NOW }) }),
        question("board", { label: label({ effort: "think", waits: "next" }), paused: true }),
      ]),
    ).toEqual(["blocked:agent", "blocked:board", "blocked:person", "step:optional"]);
  });

  // A question the assistant hasn't labelled yet is a next step at the end of its tier, marked sorting
  // while its label is due; guessing "blocked" put every new question above the next steps and
  // dropped it again once labelled (review of the first build). The board still makes one blocked.
  it("keeps an unlabelled question among the next steps, sorting while its label is due", () => {
    const fresh = { since: NOW - 30_000, arrivedAt: NOW - 30_000 };
    const ordered = orderAttentionPlaces(
      [
        question("new", fresh),
        question("older-step", { label: label({ effort: "think" }) }),
        question("paused", { ...fresh, paused: true }),
        question("stuck", { since: NOW - HOUR, arrivedAt: NOW - HOUR }),
      ],
      NOW,
    );
    expect(ordered.map((entry) => `${entry.lane}:${entry.key}:${entry.sorting ?? false}`)).toEqual([
      "blocked:paused:false",
      "step:older-step:false",
      "step:stuck:false",
      "step:new:true",
    ]);
  });

  // Inside a tier one-minute items first, then the one that has waited longest (u2178: earliest
  // first), so a new arrival joins the end and never pushes the user's place down.
  it("puts quick items first inside a tier, then the earliest", () => {
    expect(
      order([
        question("new-think", { label: label({ effort: "think" }), since: NOW - HOUR }),
        question("old-think", { label: label({ effort: "think" }), since: NOW - 3 * HOUR }),
        question("new-quick", { label: label(), since: NOW - 10 * 60_000 }),
        question("old-errand", { label: label({ effort: "errand" }), since: NOW - 4 * HOUR }),
      ]),
    ).toEqual(["step:new-quick", "step:old-errand", "step:old-think", "step:new-think"]);
  });

  // Jiayi, Dec 22: "it's landing as you approved" sat above the day's briefing, because To read went by
  // time alone. What takes real reading or trying comes first, then quick looks, then FYI; in each, the
  // one that has waited longest (a trial: newest first left old reports unread at the bottom for hours).
  it("puts real reads before quick looks and FYI in To read, the longest waiting first in each", () => {
    const at = (minutes: number) => ({ since: NOW - minutes * 60_000, arrivedAt: NOW - minutes * 60_000 });
    const read = (effort: "think" | "quick" | "errand" | "fyi") => ({
      label: label({ effort, waits: "none", at: NOW }),
    });
    expect(
      order([
        result("landed", { ...at(400), ...read("fyi") }),
        result("quick-new", { ...at(5), ...read("quick") }),
        result("briefing", { ...at(300), ...read("think") }),
        result("errand", { ...at(10), ...read("errand") }),
        result("report-new", { ...at(60), ...read("think") }),
        result("unlabelled", at(20)),
      ]),
    ).toEqual(["read:briefing", "read:report-new", "read:errand", "read:unlabelled", "read:quick-new", "fyi:landed"]);
  });

  // A thread marked Your turn before a new result came: it waits as long as the result does.
  it("places a marked thread's new result by the result, not by the older mark", () => {
    const read = { label: label({ effort: "think", waits: "none", at: NOW }) };
    expect(
      order([
        result("marked", { ...read, since: NOW - 9 * HOUR, unreadSince: NOW - HOUR }),
        result("older", { ...read, since: NOW - 3 * HOUR }),
      ]),
    ).toEqual(["read:older", "read:marked"]);
  });

  // The user hands something off, takes up another thread, and wants to go straight on when the answer is
  // back, rather than find it an hour later at the bottom (Dec 22). A fact decides it, not a label.
  it("puts what came back where the user just wrote on top, latest written first, for half an hour", () => {
    const back = (minutesAgo: number) => ({
      wroteAt: NOW - minutesAgo * 60_000,
      since: NOW - (minutesAgo - 1) * 60_000,
      arrivedAt: NOW - (minutesAgo - 1) * 60_000,
      needsLabelThrough: NOW - (minutesAgo - 1) * 60_000,
    });
    const places = [
      question("paused", { label: label({ waits: "agent" }), paused: true }),
      result("ten", { ...back(10), label: label({ effort: "quick", waits: "none", at: NOW }) }),
      // Not labelled yet: the quickest answers come before any label.
      result("two", back(2)),
      question("asked-back", { ...back(5), label: label() }),
      result("landed", { ...back(3), label: label({ effort: "fyi", waits: "none", at: NOW }) }),
      result("put-off", { ...back(4), notNowAt: NOW }),
      result("long-ago", { ...back(31), label: label({ effort: "think", waits: "none", at: NOW }) }),
      // They wrote again since it came: it is not news to that.
      result("before-they-wrote", {
        wroteAt: NOW - 60_000,
        label: label({ effort: "think", waits: "none", at: NOW }),
      }),
    ];
    const ordered = orderAttentionPlaces(places, NOW);
    expect(ordered.filter((entry) => entry.flow).map((entry) => entry.key)).toEqual(["two", "asked-back", "ten"]);
    expect(ordered.map((entry) => entry.key).slice(3)).toEqual([
      "paused",
      "before-they-wrote",
      "long-ago",
      "landed",
      "put-off",
    ]);
    // Its half hour over, it stands where it belongs.
    const later = orderAttentionPlaces(places, NOW + 21 * 60_000);
    expect(later.find((entry) => entry.key === "ten")).toMatchObject({ lane: "read" });
    expect(later.filter((entry) => entry.flow).map((entry) => entry.key)).toEqual(["two", "asked-back"]);
  });

  // What is linked to a thread the user just wrote in (a quest filed there) leads its tier, no more.
  it("puts what is linked to the user's latest threads first inside its tier", () => {
    const read = { label: label({ effort: "think", waits: "none", at: NOW }) };
    expect(
      order([
        result("older", { ...read, since: NOW - 5 * HOUR }),
        result("linked", { ...read, nearAt: NOW - 5 * 60_000 }),
        question("step", { label: label({ effort: "think" }) }),
      ]),
    ).toEqual(["step:step", "read:linked", "read:older"]);
  });

  // Looking at something and leaving it never moves it (the old order dropped it below new items, so
  // rows moved under the user's finger and a paused decision sank under things nobody waited on).
  it("never moves a place because the user looked at it", () => {
    const places = [
      question("a", { label: label({ effort: "think" }), since: NOW - 3 * HOUR }),
      question("b", { label: label({ effort: "think" }), since: NOW - 2 * HOUR }),
      result("c", { label: label({ effort: "think", waits: "none", at: NOW }) }),
    ];
    const before = order(places);
    expect(order(places.map((place) => ({ ...place, seenAt: NOW - 5 * 60_000 })))).toEqual(before);
  });

  // Not now holds until something new arrives in the place or the user brings it back; a stated time
  // coming close still lifts it; an urgent answer gets one turn on top and goes to Later when put off.
  it("keeps a put-off place in Later until something new arrives or it is brought back", () => {
    expect(
      order([
        question("put-off", { label: label(), notNowAt: NOW - HOUR }),
        question("news-since", { label: label(), notNowAt: NOW - 3 * HOUR }),
        question("brought-back", { label: label(), notNowAt: NOW - HOUR, bringAt: NOW - 10 * 60_000 }),
        question("due", { label: label({ by: NOW + HOUR }), notNowAt: NOW - HOUR }),
        result("urgent-put-off", { pressing: true, notNowAt: NOW - HOUR }),
        result("urgent", { pressing: true }),
        question("paused-put-off", { label: label({ waits: "agent" }), paused: true, notNowAt: NOW - HOUR }),
      ]),
    ).toEqual([
      "urgent:due",
      "urgent:urgent",
      "step:brought-back",
      "step:news-since",
      "later:paused-put-off",
      "later:put-off",
      "later:urgent-put-off",
    ]);
  });

  // A Later until a time holds until then, and then the place is back where it belongs.
  it("keeps a timed Later until its time", () => {
    const timed = question("timed", { label: label(), notNowAt: NOW - HOUR, laterUntil: NOW + HOUR });
    expect(order([timed])).toEqual(["later:timed"]);
    expect(order([timed], NOW + HOUR)).toEqual(["step:timed"]);
  });

  // The user chose the time: a due-soon deadline doesn't pull the place back into Urgent before it
  // (Not now without a time still does, as above).
  it("keeps a timed Later over a deadline coming close", () => {
    const due = question("due", { label: label({ by: NOW + HOUR }), notNowAt: NOW - HOUR, laterUntil: NOW + 3 * HOUR });
    expect(order([due])).toEqual(["later:due"]);
    expect(order([due], NOW + 3 * HOUR)).toEqual(["step:due"]);
  });

  // A stated time keeps the place urgent while a newer result waits for its label, so the row
  // doesn't drop out of urgent and come back once relabelled.
  it("keeps a thread urgent by its earlier label's time while a newer result is judged", () => {
    const fresh = { arrivedAt: NOW - 30_000, needsLabelThrough: NOW - 30_000 };
    expect(
      order([result("due", { ...fresh, label: label({ effort: "think", by: NOW + HOUR, at: NOW - HOUR }) })]),
    ).toEqual(["urgent:due"]);
  });

  // A stated time makes a place urgent only when putting it off now would risk missing it: about as
  // long as the step takes. Until Dec 21 an errand was urgent a whole day ahead, so "keep the laptop
  // on for Tuesday's restart" sat above a quest paused on the user all Monday evening.
  it("makes a stated time urgent only as far ahead as the step takes", () => {
    expect(
      order([
        question("errand-tomorrow", { label: label({ effort: "errand", by: NOW + 20 * HOUR }) }),
        question("errand-soon", { label: label({ effort: "errand", by: NOW + 2 * HOUR }) }),
        question("quick-later", { label: label({ by: NOW + 90 * 60_000 }) }),
        question("think-tonight", { label: label({ effort: "think", by: NOW + 5 * HOUR }) }),
        question("paused", { label: label({ waits: "agent" }), paused: true }),
      ]),
    ).toEqual([
      "urgent:errand-soon",
      "urgent:think-tonight",
      "blocked:paused",
      "step:quick-later",
      "step:errand-tomorrow",
    ]);
  });

  // A step that can only be done from a stated time on (the label's `from`) waits in Everything else,
  // saying from when, until shortly before then; then its `by` decides as usual.
  it("keeps a step that can only be done later out of Your turn until shortly before its time", () => {
    const restart = question("restart", {
      label: label({ effort: "errand", from: NOW + 23 * HOUR, by: NOW + 23 * HOUR + 45 * 60_000 }),
    });
    const ordered = orderAttentionPlaces(
      [restart, question("paused", { label: label({ waits: "agent" }), paused: true })],
      NOW,
    );
    expect(ordered.map((entry) => `${entry.lane}:${entry.key}`)).toEqual(["blocked:paused", "scheduled:restart"]);
    expect(ORDER_SECTION_OF[ordered[1]!.lane]).toBe("else");
    expect(order([restart], NOW + 23 * HOUR - FROM_LEAD_MS - 1)).toEqual(["scheduled:restart"]);
    expect(order([restart], NOW + 23 * HOUR - FROM_LEAD_MS)).toEqual(["urgent:restart"]);
    // Without a by, it comes up as an ordinary step.
    expect(order([question("later-step", { label: label({ from: NOW + HOUR }) })], NOW + HOUR)).toEqual([
      "step:later-step",
    ]);
  });

  // The user's Restart Server case: a question whose step waits on agent work in progress sits in
  // Still being worked on, but only while that work runs and no quest is paused on the question.
  it("honours not-yet only while work runs and nothing is paused on it", () => {
    const gated = label({ effort: "errand", waits: "not-yet" });
    expect(
      order([
        question("running", { label: gated, working: true }),
        question("finished", { label: gated }),
        question("board-paused", { label: gated, working: true, paused: true }),
      ]),
    ).toEqual(["blocked:board-paused", "step:finished", "waiting:running"]);
  });

  // The user's course case (Dec 21): a Your turn "listen to an episode on the test site" sat in Your
  // turn while the thread was still re-recording episodes. A thread's step or result waits as still
  // being worked on until its work settles, unless the assistant says it stands now (`ready`: a
  // finished part worth trying while the rest goes on). An unread result is to be read meanwhile all the
  // same: held in Other, answers to the user's own questions sat under rows already read (Dec 22). Only
  // its sound waits with its step (`stepWaits`). Questions, a person or an agent waiting,
  // stated times and watched results keep their places.
  it("holds a thread's step while its work runs, unless it is ready, and leaves its result to read", () => {
    const working = { working: true };
    expect(
      order([
        mark("held-mark", { ...working, label: label({ effort: "think" }) }),
        mark("ready-mark", { ...working, label: label({ effort: "think", ready: true }) }),
        result("held-result", {
          ...working,
          since: NOW - HOUR,
          label: label({ effort: "think", at: NOW }),
        }),
        result("answer", { ...working, label: label({ effort: "think", waits: "none", at: NOW }) }),
        result("ready-result", { ...working, label: label({ effort: "think", waits: "none", at: NOW, ready: true }) }),
        result("watched", { ...working, watched: true, label: label({ effort: "think", waits: "none", at: NOW }) }),
        question("question", { ...working, label: label({ effort: "think" }) }),
        mark("person", { ...working, label: label({ effort: "errand", waits: "person" }) }),
        mark("deadline", { ...working, label: label({ effort: "think", by: NOW + 2 * HOUR }) }),
        mark("settled", { label: label({ effort: "think" }) }),
      ]),
    ).toEqual([
      "urgent:deadline",
      "blocked:person",
      "step:question",
      "step:ready-mark",
      "step:settled",
      "read:answer",
      "read:ready-result",
      "read:watched",
      "read:held-result",
      "waiting:held-mark",
    ]);
    const held = result("held", { ...working, label: label({ effort: "think", at: NOW }) });
    const answer = result("answer", { ...working, label: label({ effort: "think", waits: "none", at: NOW }) });
    expect(orderAttentionPlaces([held], NOW)[0]).toMatchObject({ lane: "read", stepWaits: "work" });
    expect(orderAttentionPlaces([answer], NOW)[0]!.stepWaits).toBeUndefined();
    // A step only possible later, with a result that isn't read yet.
    const from = result("later-step", { label: label({ effort: "errand", at: NOW, from: NOW + 20 * HOUR }) });
    expect(orderAttentionPlaces([from], NOW)[0]).toMatchObject({ lane: "read", stepWaits: "time" });
  });

  // A new result waits up to two minutes for its label at the end of To read, then takes its place
  // once, whether or not its thread still works. Watched results and results no assistant
  // labels never wait. A label of an earlier result keeps the row where it is
  // while the newer one waits, except an FYI one, which would hide a result that may need reading:
  // that result waits for its own label like a new one.
  it("places a new result once it is judged, or after two minutes", () => {
    const fresh = { arrivedAt: NOW - 30_000, needsLabelThrough: NOW - 30_000 };
    const old = label({ effort: "think", waits: "agent", at: NOW - HOUR });
    expect(
      order([
        result("judging", fresh),
        result("judged", { ...fresh, label: label({ effort: "think", waits: "none", at: NOW }) }),
        result("unlabelled-idle"),
        result("unlabelled-working", { working: true }),
        result("fresh-working", { ...fresh, working: true, since: NOW - 30_000 }),
        result("watched", { ...fresh, watched: true }),
        result("outside-leaders", { ...fresh, unlabelled: true }),
        result("earlier-label", { ...fresh, label: old }),
        result("earlier-fyi", { ...fresh, label: label({ effort: "fyi", waits: "none", at: NOW - HOUR }) }),
      ]),
    ).toEqual([
      "blocked:earlier-label",
      "read:judged",
      "read:outside-leaders",
      "read:unlabelled-idle",
      "read:unlabelled-working",
      "read:watched",
      "arriving:earlier-fyi",
      "arriving:fresh-working",
      "arriving:judging",
    ]);
    // The two minutes are up: the unjudged result takes its place without a label.
    expect(order([result("judging", fresh)], NOW + JUDGING_MS)).toEqual(["read:judging"]);
    // The earlier label is marked stale: the row says its newest result is not judged yet.
    expect(orderAttentionPlaces([result("x", { ...fresh, label: old })], NOW)[0]).toMatchObject({ stale: true });
  });

  // A Your turn thread nobody waits on is optional and already read, so it is in Other: in To read it
  // looked like a result the user hadn't seen (Dec 22). Its unread result is still something to read;
  // a mark that holds follow-on work is a step, and so is a question, even one labelled `none`.
  it("puts a Your turn nobody waits on in Other once read, keeps an optional question a step", () => {
    expect(
      order([
        mark("optional-mark", { label: label({ effort: "think", waits: "none" }) }),
        result("optional-unread", { label: label({ effort: "think", waits: "none", at: NOW }) }),
        mark("step-mark", { label: label({ effort: "think" }) }),
        question("optional-question", { label: label({ effort: "think", waits: "none" }) }),
      ]),
    ).toEqual(["step:optional-question", "step:step-mark", "read:optional-unread", "optional:optional-mark"]);
    expect(ORDER_SECTION_OF.optional).toBe("else");
  });
});

describe("attentionPlaceFacts", () => {
  // A question another session asks (no assistant) holds that session up, so it counts as paused; a mark
  // is the user's next step; a finished quest's notice after the answer doesn't make the answer's
  // label stale.
  it("reads a place's kind into the facts the order needs", () => {
    const outside = attentionPlaceFacts({
      key: "q",
      kind: "question",
      since: NOW - HOUR,
      arrivedAt: NOW - HOUR,
      noAssistant: true,
    });
    expect(outside).toMatchObject({ paused: true, question: true, unlabelled: true });
    expect(orderAttentionPlaces([outside], NOW)[0]!.lane).toBe("blocked");
    const yourTurn = attentionPlaceFacts({ key: "m", kind: "your-turn", since: NOW - HOUR, arrivedAt: NOW - HOUR });
    expect(orderAttentionPlaces([yourTurn], NOW)[0]!.lane).toBe("step");
    const thread = attentionPlaceFacts({
      key: "t",
      kind: "unread",
      since: NOW - HOUR,
      arrivedAt: NOW - 10 * 60_000,
      resultAt: NOW - HOUR,
      triage: { label: label({ effort: "think", at: NOW - 30 * 60_000, through: NOW - 30 * 60_000 }) },
    });
    expect(orderAttentionPlaces([thread], NOW)[0]).toMatchObject({ lane: "step", label: { effort: "think" } });
    expect(orderAttentionPlaces([thread], NOW)[0]!.stale).toBeUndefined();
  });
});

describe("urgentFrom", () => {
  // Local times, so the test holds in any time zone: the hours are the machine's own.
  const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();
  const nights = { usualAway: { fromHour: 3, toHour: 10 } };

  // The lead (3 h for an errand) counts only hours the user is usually around: an errand due at 9 AM
  // after a night away (3-10 AM) turns urgent at midnight, not at 6 AM while they sleep.
  it("counts the lead in hours the user is usually around", () => {
    const errand = { effort: "errand" as const, by: at(22, 9) };
    expect(urgentFrom(errand)).toBe(at(22, 6));
    expect(urgentFrom(errand, nights)).toBe(at(22, 0));
    // A time well inside their day is unchanged.
    expect(urgentFrom({ effort: "errand", by: at(22, 17) }, nights)).toBe(at(22, 14));
    // A quick ask due at 10:30 AM: half an hour around that morning, the other half the night before.
    expect(urgentFrom({ effort: "quick", by: at(22, 10, 30) }, nights)).toBe(at(22, 2, 30));
  });

  // A declared absence counts as away too.
  it("skips a declared absence", () => {
    const away = { since: at(22, 12), until: at(22, 16) };
    expect(urgentFrom({ effort: "errand", by: at(22, 17) }, { away })).toBe(at(22, 10));
    // With the night away as well: 4-5 PM, 10-11 AM, then 2-3 AM.
    const longer = { since: at(22, 11), until: at(22, 16) };
    expect(urgentFrom({ effort: "errand", by: at(22, 17) }, { ...nights, away: longer })).toBe(at(22, 2));
  });

  // The order uses the time the server computed, when it gave one.
  it("makes a place urgent from the given time", () => {
    const errand = question("errand", { label: label({ effort: "errand", by: at(22, 9) }), urgentAt: at(22, 0) });
    expect(order([errand], at(21, 23, 59))).toEqual(["step:errand"]);
    expect(order([errand], at(22, 0))).toEqual(["urgent:errand"]);
  });
});
