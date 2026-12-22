import { describe, expect, it, vi } from "vitest";
import type { RingFacts } from "./phone-ring-rule.js";
import { setQuietMode, type QuietMode } from "./quiet-mode.js";
import { QuestionRings, type RingingQuestion } from "./question-rings.js";

const MINUTE = 60_000;
const START = new Date(2026, 11, 21, 15, 0).getTime();

function question(id: string, askedAt: number): RingingQuestion {
  return { sessionId: "leader", notificationId: id, summary: `Question ${id}`, askedAt };
}

/** A user, a clock and questions; `due` drops what rang, as the saved `ringDue` flag does. */
function setup() {
  const world = {
    now: START,
    lastActiveAt: START - 60 * MINUTE,
    due: [] as RingingQuestion[],
    enabled: true,
  };
  const send = vi.fn();
  const rings = new QuestionRings({
    dueQuestions: () => world.due,
    facts: (): RingFacts => ({
      lastActiveAt: world.lastActiveAt,
      viewing: false,
    }),
    delayMs: () => 30_000,
    isEnabled: () => world.enabled,
    send,
    markRung: (rung) => {
      world.due = world.due.filter((q) => !rung.includes(q));
    },
    now: () => world.now,
  });
  const rang = () =>
    send.mock.calls.map(([questions]) => (questions as RingingQuestion[]).map((q) => q.notificationId));
  return { world, rings, rang };
}

describe("QuestionRings", () => {
  it("rings once for a question asked while the user is away, after the delay", () => {
    const { world, rings, rang } = setup();
    world.due = [question("n-1", START)];
    rings.check();
    expect(rang()).toEqual([]);
    world.now += 30_000;
    rings.check();
    world.now += 10 * MINUTE;
    rings.check();
    expect(rang()).toEqual([["n-1"]]);
  });

  // While the user is in Takode the app shows the questions; what is still unseen when they leave
  // rings then, all together, and one they saw or answered meanwhile (no longer due) does not.
  it("stays silent while the user is in Takode and rings once for what is left when they leave", () => {
    const { world, rings, rang } = setup();
    world.lastActiveAt = START;
    world.due = [question("n-1", START), question("n-2", START), question("n-3", START)];
    for (let minute = 1; minute <= 10; minute++) {
      world.now = START + minute * MINUTE;
      world.lastActiveAt = world.now;
      rings.check();
    }
    world.due = world.due.filter((q) => q.notificationId !== "n-2");
    world.now += 4 * MINUTE;
    rings.check();
    expect(rang()).toEqual([]);
    world.now += MINUTE;
    rings.check();
    expect(rang()).toEqual([["n-1", "n-3"]]);
  });

  it("rings again for later questions, but not in quick succession", () => {
    const { world, rings, rang } = setup();
    world.due = [question("n-1", START - MINUTE)];
    rings.check();
    world.due = [question("n-2", START - MINUTE)];
    world.now += MINUTE;
    rings.check();
    expect(rang()).toEqual([["n-1"]]);
    world.now += MINUTE;
    rings.check();
    expect(rang()).toEqual([["n-1"], ["n-2"]]);
  });

  // Quiet mode can end early or have no end, so what is due waits for it rather than for a time.
  it("keeps what is due through quiet mode and rings together after", () => {
    const { world, rings, rang } = setup();
    let quiet = true;
    setQuietMode({ current: () => (quiet ? { since: 0, by: "user" } : null) } as unknown as QuietMode);
    world.due = [question("n-1", START - MINUTE), question("n-2", START - MINUTE)];
    rings.check();
    expect(rang()).toEqual([]);
    quiet = false;
    rings.check();
    expect(rang()).toEqual([["n-1", "n-2"]]);
    setQuietMode(null);
  });

  it("does not use up a ring while question alerts are off", () => {
    const { world, rings, rang } = setup();
    world.due = [question("n-1", START - MINUTE)];
    world.enabled = false;
    rings.check();
    expect(world.due).toHaveLength(1);
    expect(rang()).toEqual([]);
  });
});
