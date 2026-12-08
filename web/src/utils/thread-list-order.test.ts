/**
 * The shared order of a leader's threads (the sessions panel's Threads view and each leader's Home).
 * Jiayi (Dec 8) picked it after unread results and running threads sank below threads already read:
 * questions, then unread results, each by when it came, stay on top; the rest follow the user's
 * last dealing, so a thread just read stays near the top once its result is read.
 */
import { describe, expect, it } from "vitest";
import type { ThreadGroupId } from "../components/ThreadTabGroups.js";
import { isThreadKeptOnTop, orderThreads, type ThreadOrderItem } from "./thread-list-order.js";

type Thread = ThreadOrderItem & { key: string };

const thread = (key: string, group: ThreadGroupId, at: number, noticeAt = 0, activityAt = 0): Thread => ({
  key,
  group,
  at,
  noticeAt,
  activityAt,
});

const order = (threads: Thread[]) => orderThreads(threads, (t) => t).map((t) => t.key);

describe("orderThreads", () => {
  it("puts questions, then unread results, by when they came, above threads the user dealt with later", () => {
    expect(
      order([
        thread("read-just-now", "idle", 100),
        thread("running", "in-progress", 90),
        // Its result came at 30, though the user last looked at it at 95: the result places it.
        thread("old-result", "new-results", 95, 30),
        thread("new-result", "new-results", 10, 60),
        thread("question", "needs-input", 5, 20),
      ]),
    ).toEqual(["question", "new-result", "old-result", "read-just-now", "running"]);
  });

  it("dates a thread needing the user by its last dealing when its news has no time", () => {
    expect(order([thread("a", "new-results", 10), thread("b", "new-results", 40)])).toEqual(["b", "a"]);
  });

  it("orders threads the user dealt with at the same time by their own latest activity", () => {
    expect(order([thread("quiet", "idle", 50, 0, 1), thread("busy", "idle", 50, 0, 9)])).toEqual(["busy", "quiet"]);
  });

  it("keeps questions and unread results on top, nothing else", () => {
    expect(
      ["needs-input", "new-results", "in-progress", "idle"].map((g) => isThreadKeptOnTop(g as ThreadGroupId)),
    ).toEqual([true, true, false, false]);
  });
});
