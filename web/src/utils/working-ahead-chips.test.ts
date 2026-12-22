import { describe, expect, it } from "vitest";
import {
  PROCEED_AHEAD_SOURCE,
  proceedAheadMessage,
  STALLED_ATTENTION_SOURCE,
  stalledAttentionMessage,
} from "../../shared/working-ahead.js";
import { buildSystemReminderViewModel, isStandaloneReminderMessage } from "./standalone-reminder-message.js";

// Takode's working-ahead messages render as collapsed chips whose line names what they are about;
// the agent still gets the full text, shown when the chip is expanded.
describe("working-ahead chips", () => {
  it("names the question a No answer yet message goes ahead on", () => {
    const message = {
      agentSource: PROCEED_AHEAD_SOURCE,
      content: proceedAheadMessage({
        question: "[Build the play judge next?](session:7:notification:3)",
        items: [{ prompt: "Build the play judge next?", defaultAnswer: "Build it" }],
        waited: "31m",
        userStatus: "The user has been inactive for 40m.",
      }),
    };
    expect(isStandaloneReminderMessage(message)).toBe(true);
    expect(buildSystemReminderViewModel(message)).toMatchObject({
      kind: "proceed-ahead",
      title: "No answer yet",
      summary: "Build the play judge next?",
      badge: "go ahead",
    });
  });

  it("names the first stalled item and how many more", () => {
    const item = { waited: "4d", onlineWaited: "11h", notNowCount: 0 };
    const message = {
      agentSource: STALLED_ATTENTION_SOURCE,
      content: stalledAttentionMessage(
        [
          { ...item, thread: "q-12", title: "S1: two decisions left", kind: "question" },
          { ...item, thread: "q-14", title: "Course button colors", kind: "your-move" },
        ],
        "The user has been inactive for 25m.",
      ),
    };
    expect(buildSystemReminderViewModel(message)).toMatchObject({
      kind: "stalled-attention",
      summary: "S1: two decisions left and 1 more",
    });
  });
});
