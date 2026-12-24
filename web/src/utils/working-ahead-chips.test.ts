import { describe, expect, it } from "vitest";
import {
  answerAfterAheadMessage,
  proceedAheadMessage,
  STALLED_ATTENTION_SOURCE,
  stalledAttentionMessage,
  waitForUserMessage,
  WORKING_AHEAD_SOURCE,
} from "../../shared/working-ahead.js";
import { buildSystemReminderViewModel, isStandaloneReminderMessage } from "./standalone-reminder-message.js";

// Takode's working-ahead messages render as collapsed chips whose line names what they are about;
// the agent still gets the full text, shown when the chip is expanded.
describe("working-ahead chips", () => {
  it("names the question a No answer yet message goes ahead on", () => {
    const message = {
      agentSource: WORKING_AHEAD_SOURCE,
      content: proceedAheadMessage({
        question: "[Build the rain check next?](session:7:notification:3)",
        questionId: "3",
        items: [{ prompt: "Build the rain check next?", defaultAnswer: "Build it" }],
        stillWaiting: [],
        guardedQuestIds: [],
        waited: "31m",
        userStatus: "The user has been inactive for 40m.",
      }),
    };
    expect(isStandaloneReminderMessage(message)).toBe(true);
    expect(buildSystemReminderViewModel(message)).toMatchObject({
      kind: "working-ahead",
      title: "No answer yet",
      summary: "Build the rain check next?",
      badge: "go ahead",
    });
  });

  it("names the question when the user answers or asks to wait after work went ahead", () => {
    const link = "[Pick a layout](session:7:notification:4)";
    const answered = { agentSource: WORKING_AHEAD_SOURCE, content: answerAfterAheadMessage(link, "Use B") };
    const held = { agentSource: WORKING_AHEAD_SOURCE, content: waitForUserMessage(link) };
    expect(buildSystemReminderViewModel(answered)).toMatchObject({ summary: "Pick a layout", badge: "follow it" });
    expect(buildSystemReminderViewModel(held)).toMatchObject({ summary: "Pick a layout", badge: "stop" });
  });

  it("names the first stalled item and how many more", () => {
    const item = { waited: "4d", onlineWaited: "11h", notNowCount: 0 };
    const message = {
      agentSource: STALLED_ATTENTION_SOURCE,
      content: stalledAttentionMessage(
        [
          { ...item, thread: "q-12", title: "S1: two decisions left", kind: "question" },
          { ...item, thread: "q-14", title: "Course button colors", kind: "your-turn" },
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
