import { describe, expect, it } from "vitest";
import type { SessionNotification } from "../types.js";
import { needsInputMenuItems } from "./attention-item-menu.js";
import { proceedPlanNote } from "./proceed-plan.js";

const base: SessionNotification = {
  id: "n-3",
  category: "needs-input",
  summary: "Layout A or B?",
  suggestedAnswers: ["A", "B"],
  defaultAnswer: "A",
  proceedAt: new Date(2026, 11, 21, 18, 5).getTime(),
  timestamp: 1,
  messageId: null,
  done: false,
};

// A snoozed, muted or Later question with a default may still go ahead: its row says so and its menu
// offers Wait for me (Stop and wait once it went ahead).
describe("set-aside questions with a default answer", () => {
  it("say when they go ahead, or that they went ahead, until held or answered", () => {
    expect(proceedPlanNote(base)).toMatch(/^Default goes ahead /);
    expect(proceedPlanNote({ ...base, proceededAt: 2 })).toBe("Went ahead on its default");
    expect(proceedPlanNote({ ...base, proceedHeldAt: 2 })).toBeUndefined();
    expect(proceedPlanNote({ ...base, done: true })).toBeUndefined();
    expect(proceedPlanNote({ ...base, proceedAt: undefined })).toBeUndefined();
  });

  // The user's decision (Dec 21): putting a question off doesn't stop its default, so the menu says so
  // in one line with Wait for me right after it.
  it("say in their menu that the default still goes ahead, with Wait for me right after, also while snoozed", () => {
    const snoozed = needsInputMenuItems("s1", { ...base, snoozedUntil: 99, muted: true });
    expect(snoozed.map((item) => item.label)).toEqual([
      expect.stringMatching(/^Default goes ahead .*, even in Later$/),
      "Wait for me",
      "Cancel snooze",
    ]);
    expect(snoozed[0]!.disabled).toBe(true);
    expect(needsInputMenuItems("s1", { ...base, proceededAt: 2 })[1]!.label).toBe("Stop and wait");
    expect(needsInputMenuItems("s1", { ...base, proceedHeldAt: 2 }).map((item) => item.label)).not.toContain(
      "Wait for me",
    );
  });
});
