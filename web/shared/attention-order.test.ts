import { describe, expect, it } from "vitest";
import { attentionPlaceFacts, orderAttentionPlaces, type AttentionPlaceFacts } from "./attention-order.js";
import type { AttentionLabel } from "./attention-triage.js";

const NOW = Date.parse("2026-12-19T02:00:00-08:00");
const HOUR = 3_600_000;

function label(overrides: Partial<AttentionLabel> = {}): AttentionLabel {
  return { effort: "quick", waits: "next", step: "Say go", at: NOW - HOUR, ...overrides };
}

/** An ask (a question or a mark) that arrived two hours ago. */
function ask(key: string, overrides: Partial<AttentionPlaceFacts> = {}): AttentionPlaceFacts {
  return { key, since: NOW - 2 * HOUR, arrivedAt: NOW - 2 * HOUR, ...overrides };
}

/** A thread's unread result that arrived two hours ago, labelled after it unless overridden. */
function result(key: string, overrides: Partial<AttentionPlaceFacts> = {}): AttentionPlaceFacts {
  return { ...ask(key), result: true, needsLabelThrough: NOW - 2 * HOUR, ...overrides };
}

/** Looked at an hour ago, after it arrived. */
const seen = { seenAt: NOW - HOUR };

const order = (places: AttentionPlaceFacts[]) =>
  orderAttentionPlaces(places, NOW).map((entry) => `${entry.lane}:${entry.key}`);

describe("orderAttentionPlaces (v2)", () => {
  // The groups top to bottom (Dec 19 deep brainstorm, the user's asks): new things on top, what the
  // user looked at and left under what it takes, then Later, Waiting on agents and FYI at the bottom.
  // No "Waiting longest" row any more: only events move a place.
  it("puts new asks first, looked-at ones by effort, then Later, Waiting on agents and FYI", () => {
    expect(
      order([
        ask("think-seen", { label: label({ effort: "think" }), ...seen }),
        ask("errand-seen", { label: label({ effort: "errand" }), ...seen }),
        ask("quick-seen", { label: label(), ...seen }),
        ask("new-question", { label: label({ effort: "think" }) }),
        ask("put-off", { label: label(), ...seen, notNowAt: NOW - 30 * 60_000 }),
        ask("gated", { label: label({ effort: "errand", waits: "not-yet" }), working: true }),
        result("fyi", { label: label({ effort: "fyi", waits: "none", at: NOW }) }),
        ask("deadline", { label: label({ effort: "think", by: NOW + 2 * HOUR }) }),
      ]),
    ).toEqual([
      "now:deadline",
      "new:new-question",
      "quick:quick-seen",
      "errand:errand-seen",
      "think:think-seen",
      "later:put-off",
      "waiting:gated",
      "fyi:fyi",
    ]);
  });

  // Inside New: work paused on it first, then one-minute items, then newest first. A paused question
  // the user hasn't seen must never sit under looked-at items (two paused workers were rows 6 and 7).
  it("orders New by paused work, then quick, then newest", () => {
    expect(
      order([
        ask("old-think", { label: label({ effort: "think" }), arrivedAt: NOW - 3 * HOUR }),
        ask("new-think", { label: label({ effort: "think" }), arrivedAt: NOW - HOUR }),
        ask("quick", { label: label(), arrivedAt: NOW - 3 * HOUR }),
        ask("paused", { label: label({ effort: "think" }), paused: true, arrivedAt: NOW - 4 * HOUR }),
        ask("seen-quick", { label: label(), ...seen }),
      ]),
    ).toEqual(["new:paused", "new:quick", "new:new-think", "new:old-think", "quick:seen-quick"]);
  });

  // Looked at and left: paused first, optional last, otherwise the one looked at longest ago first,
  // so each look sends a place to the back (the sudo check opened three times sat on top all night).
  it("rotates looked-at asks: the one looked at longest ago first, paused first, optional last", () => {
    expect(
      order([
        ask("recent-look", { label: label(), seenAt: NOW - 10 * 60_000 }),
        ask("old-look", { label: label(), seenAt: NOW - HOUR }),
        ask("optional", { label: label({ waits: "none" }), seenAt: NOW - 3 * 60 * 60_000 + HOUR }),
        ask("paused", { label: label(), paused: true, seenAt: NOW - 5 * 60_000 }),
      ]),
    ).toEqual(["quick:paused", "quick:old-look", "quick:recent-look", "quick:optional"]);
  });

  // A new ask in a thread the user looked at earlier is new: the look was before it arrived. Bring to
  // top puts a looked-at or put-off ask back in New until the next look.
  it("counts a look only after the ask arrived and since the last Bring to top", () => {
    expect(
      order([
        ask("arrived-after-look", { label: label(), seenAt: NOW - 3 * HOUR }),
        ask("brought-back", { label: label(), ...seen, bringAt: NOW - 30 * 60_000 }),
        ask("brought-from-later", { label: label(), notNowAt: NOW - HOUR, bringAt: NOW - 10 * 60_000 }),
        ask("looked-after-bring", { label: label(), bringAt: NOW - HOUR, seenAt: NOW - 30 * 60_000 }),
      ]),
    ).toEqual(["new:brought-from-later", "new:brought-back", "new:arrived-after-look", "quick:looked-after-bring"]);
  });

  // Not now holds until something new arrives in the place; a stated time coming close still lifts
  // it to Now; an urgent answer gets one turn in Now and goes to Later when put off.
  it("keeps a put-off place in Later until something new arrives, except for a close time", () => {
    expect(
      order([
        ask("put-off", { label: label(), notNowAt: NOW - HOUR }),
        ask("news-since", { label: label(), notNowAt: NOW - 3 * HOUR }),
        ask("due", { label: label({ by: NOW + HOUR }), notNowAt: NOW - HOUR }),
        ask("urgent-put-off", { pressing: true, notNowAt: NOW - HOUR }),
      ]),
    ).toEqual(["now:due", "new:news-since", "later:put-off", "later:urgent-put-off"]);
  });

  // The user's Restart Server case (t-623): a step that waits on agent work in progress sits in
  // Waiting on agents, but only while that work runs and no quest is paused on the question; when
  // the work finishes it is new again until the Scribe relabels it.
  it("honours not-yet only while work runs and nothing is paused on it", () => {
    const gated = label({ effort: "errand", waits: "not-yet" });
    expect(
      order([
        ask("running", { label: gated, working: true, ...seen }),
        ask("finished", { label: gated, ...seen }),
        ask("board-paused", { label: gated, working: true, paused: true, ...seen }),
      ]),
    ).toEqual(["new:board-paused", "new:finished", "waiting:running"]);
  });

  // FYI: a result the Scribe judged asks nothing; an unlabelled one while its thread still has work
  // running ("forwarded, will report back") never flashes in New. Other unread results stay New until
  // read, even with nothing to do: they are what the user picks most.
  it("files results by fyi, keeps other unread results in New", () => {
    expect(
      order([
        result("fyi", { label: label({ effort: "fyi", waits: "none", at: NOW }) }),
        result("running-unlabelled", { working: true }),
        result("idle-unlabelled"),
        result("asked-for", { label: label({ effort: "think", waits: "none", at: NOW }) }),
      ]),
    ).toEqual(["new:asked-for", "new:idle-unlabelled", "fyi:fyi", "fyi:running-unlabelled"]);
  });
});

describe("attentionPlaceFacts", () => {
  // A Your move mark stands alone once its result was read, so it counts as looked at when set; a
  // question another session asks (no Scribe) holds that session up, so it counts as paused.
  it("treats a mark as looked at and a question outside leaders as paused", () => {
    const mark = attentionPlaceFacts({ key: "m", kind: "your-move", since: NOW - HOUR, arrivedAt: NOW - HOUR });
    expect(orderAttentionPlaces([mark], NOW)[0]!.lane).toBe("think");
    const question = attentionPlaceFacts({
      key: "q",
      kind: "question",
      since: NOW - HOUR,
      arrivedAt: NOW - HOUR,
      noScribe: true,
    });
    expect(question).toMatchObject({ paused: true });
    // A finished quest's notice after the answer doesn't make the answer's label stale.
    const thread = attentionPlaceFacts({
      key: "t",
      kind: "unread",
      since: NOW - HOUR,
      arrivedAt: NOW - 10 * 60_000,
      resultAt: NOW - HOUR,
      triage: { label: label({ effort: "think", at: NOW - 30 * 60_000, through: NOW - 30 * 60_000 }) },
    });
    expect(orderAttentionPlaces([thread], NOW)[0]).toMatchObject({ lane: "new", label: { effort: "think" } });
  });
});
