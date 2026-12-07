import { describe, expect, it } from "vitest";
import { formatScribeStatus, parseHomeLineInput, type ScribeStatusResponse } from "./takode-scribe.js";

/**
 * `takode scribe status` for a leader: a few lines naming the Scribe by session number, what it is
 * doing, the user's grouping
 * instructions and renames waiting for the user; with topics off, one line saying so.
 */

const STATUS: ScribeStatusResponse = {
  leader: { sessionId: "leader-1", sessionNum: 2957, space: "Acme" },
  enabled: true,
  topics: 9,
  scribe: {
    activity: { state: "idle", text: "Up to date", sessionId: "scribe-1", sessionNum: 3146, pending: 0 },
    paused: true,
    instructions: "One topic per training run.",
  },
  suggestions: [{ id: "s1", topicId: "t1", topicName: "Interview with Lea Wong", name: "Interviews", at: 0 }],
};

describe("formatScribeStatus", () => {
  it("names the Scribe, its spend, the instructions and waiting renames", () => {
    expect(formatScribeStatus(STATUS).split("\n")).toEqual([
      "Topics for #2957 (space Acme): 9 topics",
      "Scribe #3146: Up to date (paused)",
      'Instructions: "One topic per training run."',
      'Waiting for the user: rename "Interview with Lea Wong" to "Interviews"',
    ]);
  });

  it("says when the leader's topics haven't started, so it has no Scribe yet", () => {
    expect(formatScribeStatus({ ...STATUS, enabled: false })).toBe(
      "Topics haven't started for #2957 yet, so it has no Scribe: they start with its next message.",
    );
  });
});

describe("parseHomeLineInput", () => {
  it("reads one `<key> | <line>` per line; bullets and blank lines are fine", () => {
    // `takode scribe lines --file -`: the Scribe's lines of news for its leader's Home.
    expect(
      parseHomeLineInput("- q-12 | Grading picked: strict.\n\ntopic:8df94bcb | The phone reaches it again.\n"),
    ).toEqual([
      { key: "q-12", text: "Grading picked: strict." },
      { key: "topic:8df94bcb", text: "The phone reaches it again." },
    ]);
  });
});
