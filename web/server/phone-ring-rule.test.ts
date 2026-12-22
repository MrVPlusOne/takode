import { describe, expect, it } from "vitest";
import { AWAY_AFTER_MS, phoneMayRingAt, type RingFacts } from "./phone-ring-rule.js";

const MINUTE = 60_000;

function at(hour: number): number {
  return new Date(2026, 11, 21, hour).getTime();
}

function facts(overrides: Partial<RingFacts> = {}): RingFacts {
  return { lastActiveAt: null, viewing: false, ...overrides };
}

// "My phone rings when I'm not in Takode." Nights are quiet mode's job, which comes before this.
describe("phoneMayRingAt", () => {
  it("rings at once when the user is away", () => {
    expect(phoneMayRingAt(facts({ lastActiveAt: at(14) }), at(15))).toBe(at(15));
    expect(phoneMayRingAt(facts(), at(15))).toBe(at(15));
  });

  // The complaint this fixes: working in Takode on the computer rang the phone for every question.
  it("waits until the user has left Takode, whichever device they use", () => {
    const now = at(15);
    expect(phoneMayRingAt(facts({ lastActiveAt: now - MINUTE }), now)).toBe(now - MINUTE + AWAY_AFTER_MS);
  });

  it("asks again soon while a phone shows Takode, touched or not", () => {
    const now = at(15);
    const again = phoneMayRingAt(facts({ lastActiveAt: at(14), viewing: true }), now);
    expect(again).toBeGreaterThan(now);
    expect(again - now).toBeLessThanOrEqual(MINUTE);
  });
});
