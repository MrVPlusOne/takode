import { describe, expect, it } from "vitest";
import { assistantBrief } from "./assistant-brief.js";
import { assistantTroubleNotice, HEADINGS, updateMessage } from "./assistant-messages.js";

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
                label: "think | person | Pick the spring plan",
                looks: { count: 6, since },
              },
            ],
          },
        },
      ],
    });
    expect(text).toContain("- n-12: the user keeps looking at it without answering (looked at 6 times since Dec 19");
    expect(text).toContain("; your label was think | person | Pick the spring plan");
  });

  // An update says nothing twice: what the user told a leader is left out of User said when the same
  // update shows it as the request a result in that thread answers, or as a new thread's first words.
  // Said in another thread than the result, it stays: it may settle a mark there.
  it("shows each of the user's messages once", () => {
    const said = (index: number, threadKey: string, text: string) => ({
      ...{ sessionNum: 7, at: Date.UTC(2026, 11, 22, 7, 0), index, threadKey, text },
    });
    const text = updateMessage({
      leaders: [
        {
          leader: { sessionNum: 7, name: "Daily Leader" },
          newThreads: [
            { key: "t-3", name: "The sidebar is slow…", firstMessage: "The sidebar is slow to open\non my phone." },
          ],
          results: [
            {
              address: "q-1",
              name: "Landing checks",
              results: [{ kind: "answer", text: "Done.", request: '"Move the checks" ([message](session:7:41))' }],
            },
            {
              address: "q-2",
              name: "Docs",
              results: [{ kind: "answer", text: "Rewritten.", request: '"Shorter docs" ([message](session:7:42))' }],
            },
          ],
        },
      ],
      userSaid: [
        said(41, "q-1", "Move the checks"),
        said(42, "t-9", "Shorter docs"),
        said(43, "t-3", "The sidebar is slow to open on…"),
        said(44, "t-3", "Only on the iPhone"),
      ],
    })!;
    const userSaid = text.split("\n\n").find((part) => part.startsWith("User said:"))!;
    expect(userSaid).not.toContain("session:7:41");
    expect(userSaid).toContain("#7 t-9 ([message](session:7:42))");
    expect(userSaid).not.toContain("session:7:43");
    expect(userSaid).toContain("session:7:44");
    expect(text).toContain('New threads:\n- t-3: "The sidebar is slow to open on my phone."');
  });

  // The updates carry bare headings, so each must be explained in the brief.
  it("uses only headings its brief explains", () => {
    const brief = assistantBrief(true);
    for (const heading of Object.values(HEADINGS)) expect(brief).toContain(`**${heading}**`);
  });

  it("names the assistant's session when it has one, and the server log when it never started", () => {
    expect(assistantTroubleNotice(500, "had its last 3 turns fail")).toContain("takode peek 500");
    const unstarted = assistantTroubleNotice(null, "could not start on claude (not logged in)");
    expect(unstarted).toContain("The assistant could not start on claude (not logged in)");
    expect(unstarted).not.toContain("takode peek");
  });
});
