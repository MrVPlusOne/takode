import { describe, expect, it } from "vitest";
import { attentionPlaceFacts, orderAttentionPlaces, type AttentionPlaceFacts } from "./attention-order.js";
import type { AttentionLabel } from "./attention-triage.js";

const NOW = Date.parse("2026-12-18T13:00:00-08:00");
const HOUR = 3_600_000;

function label(overrides: Partial<AttentionLabel> = {}): AttentionLabel {
  return { effort: "quick", waits: "none", step: "Say go", at: NOW - HOUR, ...overrides };
}

function place(key: string, overrides: Partial<AttentionPlaceFacts> = {}): AttentionPlaceFacts {
  return { key, since: NOW - 2 * HOUR, arrivedAt: NOW - 2 * HOUR, ...overrides };
}

const order = (places: AttentionPlaceFacts[]) =>
  orderAttentionPlaces(places, NOW).map((entry) => `${entry.lane}:${entry.key}`);

describe("orderAttentionPlaces", () => {
  // The lanes in order: Now, the one longest-waiting place, Quick, Errands and Think (the Dec 17
  // peak: one-line decisions above long reads), then Not sorted, the fallback for labels overdue.
  it("sorts places into lanes by their labels", () => {
    expect(
      order([
        place("think", { label: label({ effort: "think", waits: "next" }) }),
        place("errand", { label: label({ effort: "errand" }) }),
        place("overdue"),
        place("quick", { label: label() }),
        place("deadline", { label: label({ effort: "think", by: NOW + 2 * HOUR }) }),
        place("urgent", { pressing: true }),
      ]),
    ).toEqual(["now:deadline", "now:urgent", "quick:quick", "errand:errand", "think:think", "unsorted:overdue"]);
  });

  // A Scribe labels a new place within minutes (Dec 18: 3 minutes typically, 93% within 10), so a
  // place just arrived waits among Quick's recent arrivals rather than in a section of its own; one
  // no Scribe labelled in 15 minutes, or that none ever will (outside leaders), falls to Not sorted.
  it("keeps a place just arrived at the top of Quick until it is labelled", () => {
    const fresh = place("fresh", { since: NOW - 5 * 60_000, arrivedAt: NOW - 5 * 60_000 });
    const labelled = place("labelled", { label: label(), since: NOW - 20 * 60_000, arrivedAt: NOW - 20 * 60_000 });
    const elsewhere = place("elsewhere", { noScribe: true, since: NOW - 60_000, arrivedAt: NOW - 60_000 });
    const late = place("late", { since: NOW - 16 * 60_000, arrivedAt: NOW - 16 * 60_000 });
    expect(order([labelled, late, elsewhere, fresh])).toEqual([
      "quick:fresh",
      "quick:labelled",
      "unsorted:elsewhere",
      "unsorted:late",
    ]);
  });

  // Not sorted keeps today's order (questions, then unread newest first...). A thread read just now
  // and marked as the user's move stays among the unread by its time, where today's order would drop
  // it to the end, unseen.
  it("keeps today's order inside Not sorted, a just-read marked thread among the unread", () => {
    const facts = (key: string, kind: "question" | "unread" | "your-move", hoursAgo: number) =>
      attentionPlaceFacts({ key, kind, since: NOW - hoursAgo * HOUR, arrivedAt: NOW - hoursAgo * HOUR });
    expect(
      order([
        facts("old-unread", "unread", 5),
        facts("marked", "your-move", 3),
        facts("question", "question", 9),
        facts("new-unread", "unread", 1),
      ]),
    ).toEqual(["unsorted:question", "unsorted:new-unread", "unsorted:marked", "unsorted:old-unread"]);
  });

  // Inside a lane: someone waiting first, then arrivals of the last half hour newest first, then the
  // longest waiting first.
  it("orders a lane by who waits, then recent arrivals, then the longest waiting", () => {
    expect(
      order([
        place("old", { label: label(), since: NOW - 10 * HOUR, arrivedAt: NOW - 10 * HOUR }),
        place("older", { label: label(), since: NOW - 20 * HOUR, arrivedAt: NOW - 20 * HOUR }),
        place("fresh", { label: label(), since: NOW - 60_000, arrivedAt: NOW - 60_000 }),
        place("fresher", { label: label(), since: NOW - 30_000, arrivedAt: NOW - 30_000 }),
        place("agent", { label: label({ waits: "agent" }), since: NOW - HOUR, arrivedAt: NOW - HOUR }),
      ]),
    ).toEqual(["quick:agent", "quick:fresher", "quick:fresh", "quick:older", "quick:old"]);
  });

  // Not now puts a place behind the rest of its lane until something new arrives in it.
  it("puts a place off behind its lane until something new arrives", () => {
    const putOff = place("put-off", { label: label({ waits: "agent" }), notNowAt: NOW - 60_000 });
    expect(order([putOff, place("other", { label: label() })])).toEqual(["quick:other", "quick:put-off"]);
    const newerResult = { ...putOff, arrivedAt: NOW - 30_000 };
    expect(order([newerResult, place("other", { label: label() })])).toEqual(["quick:put-off", "quick:other"]);
  });

  // One place past its patience (a day for quick and errands, three for think) shows on top; a Not
  // now on it restarts its wait, so the next one takes the row.
  it("lifts the one place furthest past its patience, and rotates on Not now", () => {
    const stale = place("stale", { label: label({ effort: "think", waits: "next" }), since: NOW - 5 * 24 * HOUR });
    const staler = place("staler", { label: label({ waits: "agent" }), since: NOW - 4 * 24 * HOUR });
    const quiet = place("quiet", { label: label({ waits: "none" }), since: NOW - 9 * 24 * HOUR });
    expect(order([stale, staler, quiet])[0]).toBe("longest:staler");
    expect(order([stale, { ...staler, notNowAt: NOW - 60_000 }, quiet])[0]).toBe("longest:stale");
  });

  // A thread label given before its newest result doesn't judge that result: until the Scribe
  // labels it again, the thread stays in its last label's lane without showing the old step.
  it("keeps a thread whose label predates its newest result in that label's lane, unlabelled", () => {
    const facts = attentionPlaceFacts({
      key: "thread",
      kind: "unread",
      since: NOW - HOUR,
      arrivedAt: NOW - 10 * 60_000,
      triage: { label: label({ effort: "think", through: NOW - 20 * 60_000 }) },
    });
    const [stale] = orderAttentionPlaces([facts], NOW);
    expect(stale!.lane).toBe("think");
    expect(stale!.label).toBeUndefined();
    const judged = attentionPlaceFacts({
      key: "thread",
      kind: "unread",
      since: NOW - HOUR,
      arrivedAt: NOW - 10 * 60_000,
      triage: { label: label({ through: NOW - 5 * 60_000 }) },
    });
    expect(orderAttentionPlaces([judged], NOW)[0]!.lane).toBe("quick");
  });

  // A reminder that came due, or an urgent answer, gets one turn in Now: once put off it sorts like
  // the rest (here unlabelled for two hours, so Not sorted).
  it("lets a pressing place leave Now once it is put off", () => {
    expect(order([place("reminder", { pressing: true, notNowAt: NOW - 60_000 })])).toEqual(["unsorted:reminder"]);
  });

  // A stated time far off, or long past, is no reason for Now.
  it("puts only a near stated time in Now", () => {
    expect(order([place("far", { label: label({ by: NOW + 5 * HOUR }) })])).toEqual(["quick:far"]);
    expect(order([place("past", { label: label({ effort: "think", by: NOW - 3 * HOUR }) })])).toEqual(["think:past"]);
    expect(order([place("soon", { label: label({ effort: "errand", by: NOW + 20 * HOUR }) })])).toEqual(["now:soon"]);
  });
});
