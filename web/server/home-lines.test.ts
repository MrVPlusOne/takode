import { describe, expect, it } from "vitest";
import type { QuestmasterTask } from "./quest-types.js";
import type { BrowserIncomingMessage } from "./session-types.js";
import type { LeaderThreadStatus } from "../shared/thread-status-marker.js";
import { firstLine, questHomeLine, threadHomeLines, withNewerWaiting } from "./home-lines.js";

/**
 * Home's stand-in lines, until a leader's Scribe writes one: a quest's latest phase note summary (a
 * finished quest's debrief summary) and a thread's latest leader answer, as one plain short line.
 */
describe("home lines", () => {
  it("keeps the first line of prose, without list markers, emphasis or link targets", () => {
    expect(firstLine("\n- **Built** the [status row](file:x.ts:1) for `every` leader.\n- More")).toBe(
      "Built the status row for every leader.",
    );
    expect(firstLine("## Heading\n| a | b |\nPlain text")).toBe("Plain text");
    expect(firstLine("x".repeat(200))).toHaveLength(160);
  });

  it("takes a quest's latest phase note, or a finished quest's debrief", () => {
    const quest = {
      questId: "q-1",
      status: "in_progress",
      feedback: [
        { author: "agent", kind: "phase_summary", text: "Older", ts: 1 },
        { author: "human", kind: "comment", text: "A comment", ts: 2 },
        { author: "agent", kind: "phase_summary", text: "Body", tldr: "- Newest note\n- more", ts: 3 },
      ],
    } as unknown as QuestmasterTask;
    expect(questHomeLine(quest)).toEqual({ text: "Newest note", at: 3, source: "note" });
    const done = { ...quest, status: "done", debriefTldr: "- Landed the row", completedAt: 9 } as QuestmasterTask;
    expect(questHomeLine(done)).toEqual({ text: "Landed the row", at: 9, source: "debrief" });
    expect(questHomeLine({ questId: "q-2", status: "refined" } as QuestmasterTask)).toBeNull();
  });

  it("takes the leader's latest answer in each thread", () => {
    const answer = (threadKey: string, text: string, timestamp: number) =>
      ({
        type: "assistant",
        leaderThreadRole: "answer",
        threadKey,
        timestamp,
        message: { content: [{ type: "text", text }] },
      }) as unknown as BrowserIncomingMessage;
    const history = [
      answer("topic:aa11bb22", "First answer", 1),
      answer("topic:aa11bb22", "Latest answer", 2),
      { ...answer("topic:aa11bb22", "Commentary", 3), leaderThreadRole: "commentary" } as BrowserIncomingMessage,
      answer("q-5", "A quest's", 4),
    ];
    expect(threadHomeLines(history, ["topic:aa11bb22", "topic:cc33dd44"])).toEqual({
      "topic:aa11bb22": { text: "Latest answer", at: 2, source: "answer" },
    });
    // An answer with no prose does not count as the thread's line: the walk goes on to the one
    // before it, and still stops once every thread has its line.
    const imageOnly = {
      ...answer("q-5", "", 5),
      message: { content: [{ type: "image" }] },
    } as unknown as BrowserIncomingMessage;
    expect(threadHomeLines([...history, imageOnly], ["topic:aa11bb22", "q-5"])).toEqual({
      "topic:aa11bb22": { text: "Latest answer", at: 2, source: "answer" },
      "q-5": { text: "A quest's", at: 4, source: "answer" },
    });
  });
});

/**
 * The leader's Waiting words for a thread take the line's place while they are newer than the news
 * the line tells (Jiayi, Dec 1: after a new request, the line kept telling the last finished one
 * while the leader had already marked the thread Waiting on the new work). Ready words never do:
 * on done quests they replaced debriefs with notes like "quest closed" (Jiayi chose Waiting only).
 */
describe("a thread's line against the leader's Waiting status", () => {
  const status = (kind: "waiting" | "ready", summary: string, timestamp: number): LeaderThreadStatus => ({
    kind,
    label: kind === "waiting" ? "Thread Waiting" : "Thread Ready",
    threadKey: "q-1",
    summary,
    messageId: "m1",
    timestamp,
    updatedAt: timestamp,
  });
  const line = { text: "Sixth version checked; ready to print", at: 10, source: "scribe" } as const;

  it("shows newer Waiting words in the line's place", () => {
    // Statuses often start by naming a worker session, which is no Markdown heading.
    expect(withNewerWaiting(line, status("waiting", "#3568 revising the seventh version", 20))).toEqual({
      text: "#3568 revising the seventh version",
      at: 20,
      source: "waiting",
    });
    // A thread with no line yet shows what the leader is at.
    expect(withNewerWaiting(undefined, status("waiting", "Starting", 1))).toMatchObject({ text: "Starting" });
  });

  it("keeps the line for a Ready status, an older or as new Waiting status, or none", () => {
    expect(withNewerWaiting(line, status("ready", "Seventh version ready; quest closed", 20))).toBe(line);
    expect(withNewerWaiting(undefined, status("ready", "Answered", 20))).toBeUndefined();
    expect(withNewerWaiting(line, status("waiting", "Older wait", 5))).toBe(line);
    // A result posted with its status in the same message: the result tells more.
    expect(withNewerWaiting(line, status("waiting", "Same message", 10))).toBe(line);
    expect(withNewerWaiting(line, null)).toBe(line);
    expect(withNewerWaiting(line, status("waiting", "   ", 20))).toBe(line);
  });
});
