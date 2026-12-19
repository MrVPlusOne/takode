import { describe, expect, it } from "vitest";
import { formatClearedList, formatYourMoveList } from "./takode-your-move.js";

describe("takode your-move", () => {
  it("lists each open mark on one line: leader, thread, how long it waited, the note and the result's link", () => {
    // The daily briefing reads this to list threads still waiting on the user a day later.
    const now = Date.UTC(2026, 11, 10, 18);
    const text = formatYourMoveList(
      [
        {
          leaderSessionId: "daily",
          leaderNum: 2957,
          leaderName: "Daily Leader",
          thread: "q-3518",
          title: "Game dev roadmap",
          note: "Choose a first game milestone",
          setAt: now - 2 * 86_400_000,
          messageIndex: 41787,
        },
        {
          leaderSessionId: "personal",
          leaderNum: 3730,
          leaderName: "",
          thread: "t-88",
          title: "",
          note: "Decide whether to buy the scanner",
          setAt: now - 30 * 3_600_000,
          snoozedUntil: now + 3_600_000,
        },
      ],
      now,
    );
    expect(text.split("\n")).toEqual([
      '- #2957 Daily Leader · q-3518 "Game dev roadmap" · waiting 2d: Choose a first game milestone [result](session:2957:41787)',
      expect.stringMatching(/^- #3730 · t-88 · waiting 30h \(snoozed until .+\): Decide whether to buy the scanner$/),
    ]);
    expect(formatYourMoveList([], now)).toBe("No threads are waiting on the user's move.");

    // Evidence an agent noted that it looks done rides along, so the briefing doesn't note it twice.
    const noted = formatYourMoveList(
      [
        {
          leaderSessionId: "daily",
          leaderNum: 2957,
          leaderName: "",
          thread: "t-90",
          title: "",
          note: "Decide on the grader",
          setAt: now - 3_600_000,
          looksDone: "Sam in #evals: it goes into Monday's run",
        },
      ],
      now,
    );
    expect(noted).toBe(
      "- #2957 · t-90 · waiting 1h: Decide on the grader (looks done: Sam in #evals: it goes into Monday's run)",
    );
  });

  it("lists cleared marks with when, the thread, who cleared each and why, for the briefing to report", () => {
    const now = Date.UTC(2026, 11, 19, 18);
    expect(
      formatClearedList(
        [
          {
            leaderNum: 2957,
            leaderName: "Daily Leader",
            thread: "t-590",
            title: "Grader for coding QA",
            note: "Decide on the grader",
            clearedAt: now - 3 * 3_600_000,
            clearedBy: "#3012 Scribe",
            why: "Sam in #evals: the grader goes into Monday's run",
          },
        ],
        now,
      ),
    ).toBe(
      '- 3h ago · #2957 Daily Leader · t-590 "Grader for coding QA" (Decide on the grader): #3012 Scribe: Sam in #evals: the grader goes into Monday\'s run',
    );
    expect(formatClearedList([], now)).toBe("No Your move marks were cleared by agents.");
  });
});
