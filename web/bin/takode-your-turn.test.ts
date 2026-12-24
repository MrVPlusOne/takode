import { describe, expect, it } from "vitest";
import { formatClearedList, formatYourTurnList } from "./takode-your-turn.js";

describe("takode your-turn", () => {
  it("lists each open mark on one line: leader, thread, how long it waited, the note and the result's link", () => {
    // The daily briefing reads this to list threads still waiting on the user a day later.
    const now = Date.UTC(2026, 11, 10, 18);
    const text = formatYourTurnList(
      [
        {
          leaderSessionId: "daily",
          leaderNum: 2957,
          leaderName: "Daily Leader",
          thread: "q-3518",
          title: "Garden app roadmap",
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
      '- #2957 Daily Leader · q-3518 "Garden app roadmap" · waiting 2d: Choose a first game milestone [result](session:2957:41787)',
      expect.stringMatching(/^- #3730 · t-88 · waiting 30h \(snoozed until .+\): Decide whether to buy the scanner$/),
    ]);
    expect(formatYourTurnList([], now)).toBe("No threads are waiting on the user's turn.");

    // Evidence an agent noted that it looks done rides along, so the briefing doesn't note it twice.
    const noted = formatYourTurnList(
      [
        {
          leaderSessionId: "daily",
          leaderNum: 2957,
          leaderName: "",
          thread: "t-90",
          title: "",
          note: "Decide on the scanner",
          setAt: now - 3_600_000,
          looksDone: "Sam in #evals: it goes into Monday's run",
        },
      ],
      now,
    );
    expect(noted).toBe(
      "- #2957 · t-90 · waiting 1h: Decide on the scanner (looks done: Sam in #evals: it goes into Monday's run)",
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
            title: "Scanner for receipts",
            note: "Decide on the scanner",
            clearedAt: now - 3 * 3_600_000,
            clearedBy: "#3012 Scribe",
            why: "Sam in #office: the scanner is ordered",
          },
        ],
        now,
      ),
    ).toBe(
      '- 3h ago · #2957 Daily Leader · t-590 "Scanner for receipts" (Decide on the scanner): #3012 Scribe: Sam in #office: the scanner is ordered',
    );
    expect(formatClearedList([], now)).toBe("No Your turn marks were cleared by agents.");
  });
});
