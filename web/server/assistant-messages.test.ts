import { describe, expect, it } from "vitest";
import { assistantTroubleNotice, updateMessage } from "./assistant-messages.js";

/**
 * The assistant's messages are built from data, so each fact it may act on must be in the text:
 * how often the user looked at an ask without answering (what a "too big an ask" reminder rests on),
 * and, when it can't start, a notice that doesn't point at a session that doesn't exist.
 */

describe("assistant messages", () => {
  it("says how often the user looked at an item to label again, and since when", () => {
    const since = Date.UTC(2026, 11, 19, 17, 0);
    const text = updateMessage({
      leaders: [
        {
          leader: { sessionNum: 7, name: "Daily Leader" },
          waiting: {
            questions: [],
            threads: [],
            again: [
              {
                ref: "n-12",
                why: "the user keeps looking at it without answering",
                label: "think | person | Pick the S1 plan",
                looks: { count: 6, since },
              },
            ],
          },
        },
      ],
      labelResults: true,
    });
    expect(text).toContain("- n-12: the user keeps looking at it without answering (looked at 6 times since Dec 19");
    expect(text).toContain("; your label was think | person | Pick the S1 plan");
  });

  it("names the assistant's session when it has one, and the server log when it never started", () => {
    expect(assistantTroubleNotice(500, "had its last 3 turns fail")).toContain("takode peek 500");
    const unstarted = assistantTroubleNotice(null, "could not start on claude (not logged in)");
    expect(unstarted).toContain("The assistant could not start on claude (not logged in)");
    expect(unstarted).not.toContain("takode peek");
  });
});
