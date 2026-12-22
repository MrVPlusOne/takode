import { describe, expect, it, vi } from "vitest";
import { ATTENTION_LANES } from "../../shared/attention-order.js";
import type { AssistantPlace } from "../utils/assistant-attention.js";
import { attentionReason } from "../utils/attention-state.js";
import { assistantRowParts, laterChoices, placeMenuItems } from "./AttentionAssistantParts.js";

const NOW = Date.parse("2026-12-21T10:00:00-08:00");
const ref = { sessionId: "leader", ref: "q-1" };

function place(lane: AssistantPlace["lane"], overrides: Partial<AssistantPlace> = {}): AssistantPlace {
  return { lane, since: NOW, ref, ...overrides };
}

describe("attentionReason", () => {
  // A row says why it sits where it is only where its section alone doesn't: what is held up in the
  // blocked tier, a stated time, and which group of Other it is in.
  it("names what holds a row where it is", () => {
    const label = (waits: "agent" | "person" | "next") => ({
      effort: "think" as const,
      waits,
      step: "Decide",
      at: NOW,
    });
    expect(attentionReason(place("blocked", { paused: true, label: label("agent") }), NOW)).toMatchObject({
      text: "Paused",
      tone: "blocked",
    });
    expect(attentionReason(place("blocked", { label: label("person") }), NOW)?.text).toBe("Reply owed");
    // An agent the assistant says is held up reads the same as work the board stopped: one name.
    expect(attentionReason(place("blocked", { label: label("agent") }), NOW)?.text).toBe("Paused");
    const by = Date.parse("2026-12-21T15:00:00-08:00");
    expect(attentionReason(place("urgent", { label: { ...label("next"), by } }), NOW)?.text).toMatch(/^by \d/);
    expect(attentionReason(place("urgent"), NOW)).toMatchObject({ text: "Urgent", tone: "urgent" });
    expect(
      (["arriving", "optional", "later", "waiting", "fyi"] as const).map(
        (lane) => attentionReason(place(lane), NOW)?.text,
      ),
    ).toEqual(["Sorting", "Optional", "Later", "In progress", "FYI"]);
    // A new question whose label is due, and a timed Later with its time.
    expect(attentionReason(place("step", { sorting: true }), NOW)).toMatchObject({ text: "Sorting", tone: "quiet" });
    expect(attentionReason(place("later", { laterUntil: Date.parse("2026-12-21T17:00:00-08:00") }), NOW)?.text).toMatch(
      /^until (\w{3} )?\d{1,2}(:\d{2})? (AM|PM)$/,
    );
    // A step only possible from a later time says from when, as "from Tue 8 PM" (no ":00"; the day
    // and hour depend on the machine's time zone).
    const from = Date.parse("2026-12-22T20:00:00-08:00");
    expect(attentionReason(place("scheduled", { label: { ...label("next"), from } }), NOW)?.text).toMatch(
      /^from [A-Z][a-z]{2} \d{1,2} (AM|PM)$/,
    );
    // Ordinary steps and results to read: their section says it.
    expect(attentionReason(place("step", { label: label("next") }), NOW)).toBeUndefined();
    expect(attentionReason(place("read"), NOW)).toBeUndefined();
  });

  // Every label explains itself to someone who never saw it (Dec 22), beyond repeating its own words.
  it("explains every label it can show", () => {
    for (const lane of ATTENTION_LANES) {
      const by = NOW + 3_600_000;
      const label = { effort: "quick" as const, waits: "next" as const, step: "Decide", at: NOW, by, from: by };
      for (const reason of [
        attentionReason(place(lane), NOW),
        attentionReason(place(lane, { label, laterUntil: by }), NOW),
      ]) {
        if (reason) expect(reason.meaning.length).toBeGreaterThan(reason.text.length + 10);
      }
    }
  });

  it("gives an FYI row its news instead of a step", () => {
    const label = { effort: "fyi" as const, waits: "none" as const, step: "Plan posted", at: NOW };
    expect(assistantRowParts({ place: place("fyi", { label }) }, undefined, NOW)).toMatchObject({ extra: "FYI" });
    expect(
      assistantRowParts({ place: place("step", { label: { ...label, effort: "quick" } }) }, undefined, NOW),
    ).toEqual({
      step: "Plan posted",
    });
  });
});

describe("placeMenuItems", () => {
  // Not now on everything that waits; Bring back on what is in Later; nothing outside leaders.
  it("offers Not now, or Bring back from Later", () => {
    expect(placeMenuItems(place("blocked")).map((item) => item.label)).toEqual(["Not now"]);
    expect(placeMenuItems(place("later")).map((item) => item.label)).toEqual(["Bring back"]);
    expect(placeMenuItems({ lane: "blocked", since: NOW })).toEqual([]);
  });
});

describe("laterChoices", () => {
  // The Later button: until something new arrives, or until a time (back in its place then).
  it("puts the place off until news or until a preset time", () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    const [untilNews, remind] = laterChoices(place("step"), NOW);
    expect(untilNews!.label).toBe("Until something new arrives");
    untilNews!.onClick();
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toEqual({ ref: "q-1" });
    expect(remind!.label).toBe("Remind me later");
    remind!.children![0]!.onClick();
    expect(JSON.parse(fetchMock.mock.calls[1]![1].body)).toEqual({ ref: "q-1", until: NOW + 30 * 60_000 });
    expect(laterChoices({ lane: "step", since: NOW }, NOW)).toEqual([]);
    vi.unstubAllGlobals();
  });

  // A chosen time keeps the item out of Urgent even past its deadline, so those times say so.
  it("says which preset times are past the item's deadline", () => {
    const label = { effort: "think" as const, waits: "next" as const, step: "Decide", at: NOW, by: NOW + 60 * 60_000 };
    const [, remind] = laterChoices(place("urgent", { label }), NOW);
    const labels = remind!.children!.map((child) => child.label);
    expect(labels[0]).not.toContain("after its deadline");
    expect(labels.at(-1)).toContain("after its deadline");
  });
});
