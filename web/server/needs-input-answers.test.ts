import { describe, expect, it } from "vitest";
import { picksSuggestedAnswers } from "./needs-input-answers.js";

describe("picksSuggestedAnswers", () => {
  const question = { questions: [{ prompt: "Land it?", suggestedAnswers: ["Land it", "Wait"] }, { prompt: "Name?" }] };

  // Only a reply made of the question's own buttons is a plain decision; anything typed may ask something.
  it("is true only when every answer is a suggestion and nothing was added", () => {
    expect(picksSuggestedAnswers("Land it?\n\nAnswer: land it", question)).toBe(true);
    expect(picksSuggestedAnswers("Land it?\n\nAnswer: Land it, but why now?", question)).toBe(false);
    const both = "Needs-input answers:\n\n1. Land it?\n   Answer: Wait\n\n2. Name?\n   Answer: Relay";
    expect(picksSuggestedAnswers(both, question)).toBe(false);
    expect(picksSuggestedAnswers("Land it?\n\nAnswer: Wait\n\nAdditional comments:\nTell me more", question)).toBe(
      false,
    );
    expect(picksSuggestedAnswers("Not an answer", question)).toBe(false);
  });
});
