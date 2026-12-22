import { describe, expect, it } from "vitest";
import { labelAsks } from "./assistant-attention.js";
import { updateMessage } from "./assistant-messages.js";

/**
 * What the assistant is asked to label of one leader's items for the assistant order: the leader's open questions (with their
 * prompts and the start and end of their decision context), threads waiting without a label, and
 * labels to redo; each listed again at most once a day while it stays unlabelled.
 */
function leader() {
  return {
    id: "leader",
    state: {
      isOrchestrator: true,
      leaderYourMove: { "q-4": { note: "Pick a milestone", setAt: 1_000 } },
    } as Record<string, any>,
    notifications: [
      {
        id: "n-5",
        category: "needs-input",
        summary: "Two decisions left",
        timestamp: 1_000,
        messageId: "ctx",
        contextMessageId: "ctx",
        threadKey: "q-3",
        questions: [{ prompt: "Run the smoke test?", suggestedAnswers: ["Yes", "Not yet"] }],
        done: false,
      },
    ] as any[],
    messageHistory: [
      { type: "assistant", message: { id: "ctx", content: [{ type: "text", text: "The pilot passed 9 of 10." }] } },
    ] as any[],
  };
}

describe("labelAsks", () => {
  it("lists unlabelled questions with their prompts and context, and marked threads", () => {
    const asks = labelAsks(leader(), new Set(), new Map(), 10_000);
    expect(asks.keys).toEqual(["n-5", "q-4"]);
    expect(asks.content).toEqual({
      questions: [
        {
          ref: "n-5",
          thread: "q-3",
          summary: "Two decisions left",
          prompts: ["Run the smoke test? [replies: Yes / Not yet]"],
          context: "The pilot passed 9 of 10.",
        },
      ],
      threads: [{ ref: "q-4", what: "Your move: Pick a milestone" }],
      again: [],
    });
    // The message shows them under the leader's heading, so the assistant labels each by its ref.
    const text = updateMessage({
      leaders: [{ leader: { sessionNum: 7, name: "Daily Leader" }, waiting: asks.content }],
      labelResults: true,
    });
    expect(text).toContain('## #7 "Daily Leader"');
    expect(text).toContain(
      "Questions the leader asked the user (label each by its ref):\n- n-5 in q-3: Two decisions left\n  - Run the smoke test? [replies: Yes / Not yet]\n  Context: The pilot passed 9 of 10.",
    );
    expect(text).toContain(
      "Threads waiting on the user without a label (label each):\n- q-4: Your move: Pick a milestone",
    );
  });

  it("asks again only after a day, so an assistant that skips an item is not woken for it over and over", () => {
    const asked = new Map([
      ["n-5", 9_000],
      ["q-4", 9_000],
    ]);
    expect(labelAsks(leader(), new Set(), asked, 10_000)).toEqual({ keys: [] });
    expect(labelAsks(leader(), new Set(), asked, 9_000 + 24 * 3_600_000).keys).toEqual(["n-5", "q-4"]);
  });

  it("leaves out what the message's new results already list", () => {
    expect(labelAsks(leader(), new Set(["q-4"]), new Map(), 10_000).keys).toEqual(["n-5"]);
  });
});
