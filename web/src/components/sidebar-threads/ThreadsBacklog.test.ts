/**
 * The Threads list's quiet line for what the user set aside says what it holds (Jiayi, Dec 19:
 * "Tracked 10" didn't say what it was). Threads Notify Me watches without a result are not on it:
 * tracking lasts until Stop tracking, so they never cleared, and a new result shows as an ordinary
 * waiting thread anyway.
 */
import { describe, expect, it } from "vitest";
import { backlogLabel } from "./ThreadsBacklog.js";

describe("backlogLabel", () => {
  it("says what was set aside, leaving out empty parts", () => {
    expect(backlogLabel({ muted: 2, snoozed: 1 })).toBe("Set aside: 2 muted · 1 snoozed");
    expect(backlogLabel({ muted: 1, snoozed: 0 })).toBe("Set aside: 1 muted");
    expect(backlogLabel({ muted: 0, snoozed: 3 })).toBe("Set aside: 3 snoozed");
  });
});
