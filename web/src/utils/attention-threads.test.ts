/**
 * What waits on the user, by thread: the one mapping both the Threads list's waiting rows and the
 * attention count use, so the number always matches the rows (Dec 19: the top bar's list became a
 * count that opens the Threads list).
 */
import { describe, expect, it } from "vitest";
import type { NextAttentionItem } from "./next-attention.js";
import { attentionThreadCount, attentionThreadOf, attentionThreadOwners, waitingThreads } from "./attention-threads.js";

function unread(key: string, sessionId: string, threadKey: string | null): NextAttentionItem {
  return { kind: "unread", key, sessionId, threadKey, label: key, timestamp: 1 };
}

function question(key: string, sessionId: string, questId?: string): NextAttentionItem {
  return {
    kind: "needs-input",
    key,
    sessionId,
    threadKey: questId ?? "main",
    label: key,
    timestamp: 1,
    entry: {
      sessionId,
      sessionName: "",
      sessionNum: null,
      notification: {
        id: key,
        category: "needs-input",
        summary: key,
        timestamp: 1,
        done: false,
        ...(questId ? { questId } : {}),
      },
    },
  } as NextAttentionItem;
}

function yourTurn(key: string, sessionId: string, threadKey: string): NextAttentionItem {
  return { kind: "your-turn", key, sessionId, threadKey, label: key, timestamp: 1, mark: {} } as NextAttentionItem;
}

const tab = (questId: string, ownership: "own" | "other-leader" | null = "own") => ({
  threadKey: questId,
  questId,
  ownership,
});

// Two leaders: q-1 is lead's, q-2 was handed from lead to second (its board holds it).
const OWNERS = attentionThreadOwners([
  { leaderId: "lead", tabs: [tab("q-1"), tab("q-2", "other-leader")] },
  { leaderId: "second", tabs: [tab("q-2")] },
]);

describe("attentionThreadOf", () => {
  it("puts a leader's items in their thread, and Main's in its leader log", () => {
    expect(attentionThreadOf(unread("u", "lead", "q-1"), OWNERS)).toMatchObject({ key: "lead:q-1", leader: true });
    expect(attentionThreadOf(unread("u", "lead", "main"), OWNERS)).toMatchObject({ key: "lead:all", threadKey: "all" });
    expect(attentionThreadOf(question("n", "lead"), OWNERS).key).toBe("lead:all");
  });

  it("puts a worker's question about a leader's quest in that quest, and a quest handed on under its keeper", () => {
    expect(attentionThreadOf(question("n", "worker", "q-1"), OWNERS).key).toBe("lead:q-1");
    // lead still lists q-2, but second's board holds it: one row, second's.
    expect(attentionThreadOf(unread("u", "lead", "q-2"), OWNERS).key).toBe("second:q-2");
    expect(attentionThreadOf(question("n", "worker", "q-2"), OWNERS).key).toBe("second:q-2");
  });

  it("gives a leader listed itself, not a thread of its, its own row", () => {
    // Its session failed or the user marked it unread: the row names the leader and says why, where it
    // used to read "Leader log" and open somewhere else.
    expect(attentionThreadOf(unread("u", "lead", null), OWNERS)).toMatchObject({ key: "session:lead", leader: false });
  });

  it("gives a session that is no leader's one row for everything of it", () => {
    expect(attentionThreadOf(question("n", "solo"), OWNERS)).toMatchObject({ key: "session:solo", leader: false });
    expect(attentionThreadOf(unread("u", "solo", null), OWNERS).key).toBe("session:solo");
    // A worker's question about a quest no leader lists stays with the worker.
    expect(attentionThreadOf(question("n", "worker", "q-9"), OWNERS).key).toBe("session:worker");
  });
});

describe("waitingThreads", () => {
  it("lists each thread once, at its first item, with all its items in queue order", () => {
    const queue = [question("a", "lead", "q-1"), unread("b", "solo", null), question("c", "lead", "q-1")];
    expect(waitingThreads(queue, OWNERS).map((thread) => [thread.key, thread.items.map((item) => item.key)])).toEqual([
      ["lead:q-1", ["a", "c"]],
      ["session:solo", ["b"]],
    ]);
  });
});

describe("attentionThreadCount", () => {
  it("counts threads with a question while one waits, so two questions in one thread are one", () => {
    const queue = [question("a", "lead", "q-1"), question("c", "lead", "q-1"), unread("b", "solo", null)];
    expect(attentionThreadCount(queue, OWNERS)).toEqual({
      count: 1,
      kind: "needs-input",
      questionThreads: 1,
      threads: 2,
    });
  });

  it("otherwise counts every waiting thread, in the most urgent kind's colour", () => {
    const queue = [unread("a", "lead", "q-1"), unread("b", "lead", "q-1"), yourTurn("m", "second", "q-2")];
    expect(attentionThreadCount(queue, OWNERS)).toMatchObject({ count: 2, kind: "unread" });
    expect(attentionThreadCount([yourTurn("m", "second", "q-2")], OWNERS)).toMatchObject({
      count: 1,
      kind: "your-turn",
    });
  });

  it("is nothing while nothing waits", () => {
    expect(attentionThreadCount([], OWNERS)).toBeNull();
  });
});
