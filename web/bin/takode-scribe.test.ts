import { describe, expect, it } from "vitest";
import {
  formatScribeStatus,
  parseHomeLineInput,
  parseTriageInput,
  type ScribeStatusResponse,
} from "./takode-scribe.js";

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

describe("parseTriageInput", () => {
  it("reads one `<ref> | <effort> | <waits> | <by or -> | <step>` per line", () => {
    // `takode scribe triage --file -`: the Scribe's labels for the attention list. A step may hold a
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
