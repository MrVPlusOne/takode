/**
 * The Threads list's quiet line for what is set aside says what it holds (Jiayi, Dec 19: "Tracked 10"
 * didn't say what it was or why its threads were folded away).
 */
import { describe, expect, it } from "vitest";
import { backlogLabel } from "./ThreadsBacklog.js";

describe("backlogLabel", () => {
  it("names watched threads by the Notify Me feature that watches them, and what they wait for", () => {
    expect(backlogLabel({ muted: 0, snoozed: 0, tracked: 10 })).toBe("Notify Me · 10 waiting for a result");
  });

  it("keeps each part short when muted or snoozed questions come too, leaving out empty parts", () => {
    expect(backlogLabel({ muted: 2, snoozed: 1, tracked: 10 })).toBe("2 muted · 1 snoozed · 10 Notify Me waiting");
    expect(backlogLabel({ muted: 1, snoozed: 0, tracked: 0 })).toBe("1 muted");
  });
});
