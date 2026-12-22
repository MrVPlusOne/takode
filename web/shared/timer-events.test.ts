import { describe, expect, it } from "vitest";
import {
  compareTimersForDisplay,
  describeDoneSteps,
  describeMissingSteps,
  formatTimerSpan,
  parseTimerConditions,
  timerConditionLabel,
} from "./timer-events.js";

describe("parseTimerConditions", () => {
  it("reads events, repeats the event for bare targets, and normalizes and deduplicates targets", () => {
    expect(parseTimerConditions(["live:Q-1, q-2,restart", "idle:34", "live:q-1", "online:laptop"])).toEqual([
      { event: "live", target: "q-1" },
      { event: "live", target: "q-2" },
      { event: "restart" },
      { event: "idle", target: "#34" },
      { event: "online", target: "laptop" },
    ]);
  });

  // Each of these would otherwise make a wait that never ends.
  it.each([
    "",
    "live",
    "live:1",
    "restart:now",
    "restart,q-1",
    "idle:q-1",
    "online:",
    "landed:q-1",
    "q-1",
    "toString",
  ])("refuses %j and names the accepted forms", (spec) => {
    expect(() => parseTimerConditions([spec])).toThrow("live:q-N, restart, done:q-N, idle:#N, online:<machine>");
  });
});

it("words an event's steps, done and missing", () => {
  const landed = {
    event: "live" as const,
    target: "q-1",
    steps: [
      { text: "q-1 landed", done: true },
      { text: "your next Restart Server", done: false },
    ],
  };
  const open = {
    event: "live" as const,
    target: "q-2",
    steps: [
      { text: "q-2 to land", done: false },
      { text: "your next Restart Server", done: false },
    ],
  };
  expect(describeMissingSteps([landed, open])).toBe(
    "your next Restart Server; q-2 to land, then your next Restart Server",
  );
  expect(describeDoneSteps([landed, open])).toBe("q-1 landed");
  expect(timerConditionLabel(landed)).toBe("q-1 live");
  expect(timerConditionLabel({ event: "restart" })).toBe("next restart");
});

it("formats spans with at most two units", () => {
  expect([500, 45_000, 6 * 3_600_000, 6_000_000, 180_000_000].map(formatTimerSpan)).toEqual([
    "0s",
    "45s",
    "6h",
    "1h 40m",
    "2d 2h",
  ]);
});

it("lists event waits first, oldest first, then timers by when they act", () => {
  const timers = [
    { id: "late", nextFireAt: 20 },
    { id: "new-wait", nextFireAt: null, createdAt: 2 },
    { id: "soon", nextFireAt: 10 },
    { id: "old-wait", nextFireAt: null, createdAt: 1 },
  ];
  expect(timers.sort(compareTimersForDisplay).map(({ id }) => id)).toEqual(["old-wait", "new-wait", "soon", "late"]);
});
