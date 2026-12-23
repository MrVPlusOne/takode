import { describe, expect, it, vi } from "vitest";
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
  it("reads one `<ref> | <effort> | <waits> | <when> | <step>` per line", () => {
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

  // Who outside waits is named, so the row can say it; the name shares a narrow row with the step.
  it("reads who waits from `person: <name>`", () => {
    expect(parseTriageInput("q-3 | errand | person: Petru | - | Accept the invitation")).toEqual([
      { ref: "q-3", effort: "errand", waits: "person", who: "Petru", step: "Accept the invitation" },
    ]);
  });

  // A step that can only be done at or around a time says so with `from`; the list keeps it out of
  // Your turn until shortly before then. `by` stays the latest moment acting helps.
  it("reads `from <time>` and `from <time> by <time>`, and refuses a by before its from", () => {
    expect(
      parseTriageInput(
        "q-3 | errand | next | from 2026-12-22 20:00 by 2026-12-22 20:45 | Keep the laptop open\nq-4 | quick | next | from 2026-12-23 | Say go\nq-5 | quick | next | by 2026-12-22 09:00 | Say go",
      ),
    ).toEqual([
      {
        ref: "q-3",
        effort: "errand",
        waits: "next",
        from: new Date("2026-12-22T20:00").getTime(),
        by: new Date("2026-12-22T20:45").getTime(),
        step: "Keep the laptop open",
      },
      { ref: "q-4", effort: "quick", waits: "next", from: new Date("2026-12-23T00:00").getTime(), step: "Say go" },
      { ref: "q-5", effort: "quick", waits: "next", by: new Date("2026-12-22T09:00").getTime(), step: "Say go" },
    ]);
    const exit = vi.spyOn(process, "exit").mockImplementation(((code: number) => {
      throw new Error(`exit ${code}`);
    }) as never);
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => parseTriageInput("q-3 | errand | next | from 2026-12-22 21:00 by 2026-12-22 20:00 | x")).toThrow(
      "exit 1",
    );
    exit.mockRestore();
  });

  // A finished part the user can take while its thread still works says so with `ready` (or
  // `ready by <time>`); without it the list holds a working thread's step until the work settles.
  it("reads `ready` and `ready by <time>`", () => {
    expect(
      parseTriageInput(
        "q-6 | think | next | ready | Try episodes 1-10\nq-7 | quick | next | Ready by 2026-12-22 09:00 | Say go",
      ),
    ).toEqual([
      { ref: "q-6", effort: "think", waits: "next", ready: true, step: "Try episodes 1-10" },
      {
        ref: "q-7",
        effort: "quick",
        waits: "next",
        ready: true,
        by: new Date("2026-12-22T09:00").getTime(),
        step: "Say go",
      },
    ]);
  });
});
