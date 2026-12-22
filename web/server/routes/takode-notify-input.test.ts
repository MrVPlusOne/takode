import { describe, expect, it } from "vitest";
import { defaultAnswerRefusal, parseNotifyInput } from "./takode-notify-input.js";

function input(body: Record<string, unknown>) {
  const parsed = parseNotifyInput({ category: "needs-input", summary: "Pick a layout", ...body }, true);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.input;
}

// A default answer lets an agent go ahead when nobody answers, so approvals and proposals never get one.
describe("defaultAnswerRefusal", () => {
  const layout = input({ suggestedAnswers: ["Grid", "List"], defaultAnswer: "Grid" });

  it("allows a default on an ordinary choice, and on a question without one", () => {
    expect(defaultAnswerRefusal(layout, { status: "WORKING" })).toBeNull();
    expect(defaultAnswerRefusal(input({ suggestedAnswers: ["Approve", "No"] }), undefined)).toBeNull();
  });

  it("refuses a default for a proposed quest, a planned User Checkpoint or approval wording", () => {
    expect(defaultAnswerRefusal(layout, { status: "PROPOSED" })).toContain("silence never approves");
    expect(
      defaultAnswerRefusal(layout, {
        status: "USER_CHECKPOINTING",
        journey: { mode: "active", phaseIds: ["work", "user-checkpoint"], activePhaseIndex: 1 },
      }),
    ).not.toBeNull();
    const approve = input({ suggestedAnswers: ["Approve", "Change"], defaultAnswer: "Approve" });
    expect(defaultAnswerRefusal(approve, undefined)).not.toBeNull();
  });

  it("allows a default during a User Checkpoint Takode added", () => {
    const row = {
      status: "USER_CHECKPOINTING",
      autoCheckpoint: { checkpointIndex: 1 },
      journey: {
        mode: "active" as const,
        phaseIds: ["work" as const, "user-checkpoint" as const],
        activePhaseIndex: 1,
      },
    };
    expect(defaultAnswerRefusal(layout, row)).toBeNull();
  });
});
