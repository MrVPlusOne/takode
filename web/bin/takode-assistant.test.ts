import { describe, expect, it } from "vitest";
import { formatAssistantStatus, parseHomeLineInput, parseTriageInput } from "./takode-assistant.js";

/** `takode assistant status`: the assistant's session and what it is doing, and the user's instructions. */
describe("formatAssistantStatus", () => {
  it("names the assistant by session number, says what it does, and the instructions", () => {
    expect(
      formatAssistantStatus({
        activity: { state: "idle", text: "Up to date", sessionId: "a1", sessionNum: 4300 },
        paused: false,
        instructions: "Drafts I asked for are my move.",
      }).split("\n"),
    ).toEqual(["Assistant #4300: Up to date", 'Instructions: "Drafts I asked for are my move."']);
  });

  it("says when it has not started yet, and when it is paused", () => {
    expect(
      formatAssistantStatus({
        activity: { state: "not-started", text: "Starts with the first change it gets" },
        paused: true,
        instructions: "",
      }),
    ).toBe("Assistant not started: Starts with the first change it gets (paused)\nInstructions: none");
  });

  it("lists the instructions kept for one leader's items", () => {
    expect(
      formatAssistantStatus({
        activity: { state: "idle", text: "Up to date", sessionNum: 4300 },
        paused: false,
        instructions: "",
        leaderInstructions: [{ leaderNum: 2957, text: "Drafts to post are my move." }],
      }).split("\n")[2],
    ).toBe(`Instructions for #2957's items: "Drafts to post are my move."`);
  });
});

describe("parseHomeLineInput", () => {
  it("reads one `<key> | <line>` per line; bullets and blank lines are fine", () => {
    // `takode assistant lines --file -`: the assistant's lines of news for a leader's threads.
    expect(
      parseHomeLineInput("- q-12 | Grading picked: strict.\n\ntopic:8df94bcb | The phone reaches it again.\n"),
    ).toEqual([
      { key: "q-12", text: "Grading picked: strict." },
      { key: "topic:8df94bcb", text: "The phone reaches it again." },
    ]);
  });
});

describe("parseTriageInput", () => {
  it("reads one `<ref> | <effort> | <waits> | <by or -> | <step>` per line", () => {
    // `takode assistant triage --file -`: the assistant's labels for the attention list. A step may hold a
    // bar of its own; a bare date means the end of that day, in local time.
    expect(
      parseTriageInput(
        "- n-12 | quick | agent | - | Say go\n\nq-7 | think | next | 2026-12-18 17:00 | Read A | B first\nt-3 | errand | person | 2026-12-19 | Post the draft\n",
      ),
    ).toEqual([
      { ref: "n-12", effort: "quick", waits: "agent", step: "Say go" },
      {
        ref: "q-7",
        effort: "think",
        waits: "next",
        by: new Date("2026-12-18T17:00").getTime(),
        step: "Read A | B first",
      },
      {
        ref: "t-3",
        effort: "errand",
        waits: "person",
        by: new Date("2026-12-19T23:59").getTime(),
        step: "Post the draft",
      },
    ]);
  });
});
