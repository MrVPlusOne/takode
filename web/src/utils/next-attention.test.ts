import { describe, expect, it } from "vitest";
import { LEADER_THREAD_TABS_PROJECTION } from "../../shared/leader-thread-tabs-projection.js";
import { SESSION_ATTENTION_PROJECTION } from "../../shared/session-attention-projection.js";
import { syncedProjectionEntryId } from "../../shared/synced-projection.js";
import type { ThreadMonitoringEntry } from "../../shared/thread-monitoring.js";
import type { SdkSessionInfo, SessionNotification } from "../types.js";
import type { GlobalNeedsInputEntry } from "./global-needs-input.js";
import {
  attentionCursorFor,
  attentionPlaceIndex,
  attentionSection,
  countAttentionPlaces,
  buildNextAttentionQueue,
  buildSessionAttentionQueue,
  collectUnreadAttention,
  pickAttentionAfter,
} from "./next-attention.js";

function needsInput(sessionId: string, id: string, timestamp: number, threadKey = "main"): GlobalNeedsInputEntry {
  const notification = {
    id,
    category: "needs-input",
    timestamp,
    threadKey,
    summary: `ask ${id}`,
  } as SessionNotification;
  return { sessionId, sessionName: sessionId, sessionNum: null, notification };
}

function notifyMe(sessionId: string, threadKey: string, timestamp: number, pending = true): ThreadMonitoringEntry {
  return {
    sessionId,
    sessionName: sessionId,
    sessionNum: null,
    threadKey,
    title: `${threadKey} result`,
    trackedAt: 0,
    pending: pending ? { id: `r-${threadKey}`, messageId: `m-${threadKey}`, timestamp, summary: "done" } : null,
  };
}

describe("buildNextAttentionQueue", () => {
  it("orders questions, then unread, then Notify Me, newest first within each section", () => {
    // Questions come first, then unread answers, then results of watched quests (Jiayi's order
    // for the topic-first design, Oct 26); newest first inside each, so a fresh unread result
    // never jumps ahead of an older question.
    const queue = buildNextAttentionQueue({
      needsInput: [needsInput("a", "n-old", 100), needsInput("b", "n-new", 300)],
      notifyMe: [notifyMe("c", "q-1", 200), notifyMe("c", "q-2", 400), notifyMe("c", "q-3", 999, false)],
      unread: [
        { sessionId: "d", threadKey: null, label: "d", timestamp: 50 },
        { sessionId: "e", threadKey: null, label: "e", timestamp: 900 },
      ],
    });

    expect(queue.map((item) => item.key)).toEqual([
      "needs-input:b:n-new",
      "needs-input:a:n-old",
      "unread:e:",
      "unread:d:",
      "notify-me:c:q-2:r-q-2",
      "notify-me:c:q-1:r-q-1",
    ]);
  });

  it("does not repeat a thread or session as unread when an earlier group already covers it", () => {
    const queue = buildNextAttentionQueue({
      needsInput: [needsInput("a", "n1", 100, "q-7")],
      notifyMe: [notifyMe("b", "q-9", 100)],
      unread: [
        { sessionId: "a", threadKey: "q-7", label: "covered thread", timestamp: 500 },
        { sessionId: "b", threadKey: null, label: "covered session", timestamp: 500 },
        { sessionId: "a", threadKey: "main", label: "other thread", timestamp: 400 },
      ],
    });

    expect(queue.filter((item) => item.kind === "unread").map((item) => item.label)).toEqual(["other thread"]);
  });
});

describe("sections and threads", () => {
  it("puts reminders that came due right after questions, and groups unread answers by thread", () => {
    // A "Remind me later" that came due returns as a Notify Me result marked as a reminder: it
    // is shown and visited before unread answers. Unread answers are grouped by thread (Jiayi,
    // Nov 2: threads are the unit; they were grouped by Library topic before), the thread with the
    // newest answer first, and in reading order (oldest first) inside a thread, so Next opens the
    // first result the user hasn't read.
    const reminder = notifyMe("a", "q-5", 10);
    reminder.pending = { ...reminder.pending!, reminder: true };
    const answer = (id: string, threadKey: string, timestamp: number) => ({
      sessionId: "a",
      threadKey,
      label: threadKey,
      timestamp,
      notification: { id, category: "review", timestamp, messageId: `m-${id}`, done: false } as SessionNotification,
    });
    const queue = buildNextAttentionQueue({
      needsInput: [needsInput("a", "ask", 1)],
      notifyMe: [notifyMe("a", "q-8", 500), reminder],
      unread: [
        answer("u1", "q-1", 100),
        answer("u2", "q-3", 300),
        answer("u3", "q-2", 200),
        answer("u4", "q-9", 50),
        answer("u5", "q-1", 400),
      ],
    });
    expect(queue.map((item) => [attentionSection(item), item.key])).toEqual([
      ["needs-input", "needs-input:a:ask"],
      ["reminder", "notify-me:a:q-5:r-q-5"],
      ["unread", "unread:a:u1"],
      ["unread", "unread:a:u5"],
      ["unread", "unread:a:u2"],
      ["unread", "unread:a:u3"],
      ["unread", "unread:a:u4"],
      ["notify-me", "notify-me:a:q-8:r-q-8"],
    ]);
    // Next walks the same order, thread by thread.
    const visited = [];
    let cursor = null;
    for (const _ of queue) {
      const next = pickAttentionAfter(queue, cursor)!;
      visited.push(next.item.key);
      cursor = attentionCursorFor(next.item);
    }
    expect(visited).toEqual(queue.map((item) => item.key));
  });

  it("visits a thread's answers and reports before its finished quest, even when the quest finished later", () => {
    // The reported case: a quest finished and the leader answered seconds later. A finished quest's
    // unread names the leader's last message before completion, often commentary ("Final Memory is
    // done..."), so Next must open the answer first, then the finished quest, as opening the place
    // does.
    const result = (id: string, threadKey: string, timestamp: number, unreadReason: "answer" | "quest-complete") => ({
      sessionId: "a",
      threadKey,
      label: threadKey,
      timestamp,
      notification: {
        id,
        category: "review",
        timestamp,
        messageId: `m-${id}`,
        unreadReason,
        done: false,
      } as SessionNotification,
    });
    const queue = buildNextAttentionQueue({
      needsInput: [],
      notifyMe: [],
      unread: [
        result("finished", "q-1", 200, "quest-complete"),
        result("answer", "q-1", 207, "answer"),
        result("later", "q-2", 300, "answer"),
        result("earlier", "q-2", 100, "answer"),
      ],
    });

    expect(queue.map((item) => item.key)).toEqual([
      "unread:a:earlier",
      "unread:a:later",
      "unread:a:answer",
      "unread:a:finished",
    ]);
  });
});

describe("urgent answers", () => {
  it("puts urgent answers right after questions, each as its own place, even in a thread with a question", () => {
    // An answer the leader marked urgent (A!) leaves the thread grouping: it is visited and
    // counted on its own, right after the open questions and before reminders and other
    // unread answers. A question in the same thread does not hide it, unlike plain unread.
    const reminder = notifyMe("a", "q-5", 10);
    reminder.pending = { ...reminder.pending!, reminder: true };
    const answer = (id: string, threadKey: string, timestamp: number, urgent = false) => ({
      sessionId: "a",
      threadKey,
      label: threadKey,
      timestamp,
      notification: {
        id,
        category: "review",
        timestamp,
        messageId: `m-${id}`,
        done: false,
        ...(urgent ? { urgent: true } : {}),
      } as SessionNotification,
    });
    const queue = buildNextAttentionQueue({
      needsInput: [needsInput("a", "ask", 1, "q-7")],
      notifyMe: [reminder],
      unread: [
        answer("u1", "q-1", 100),
        answer("u2", "q-1", 300, true),
        answer("u3", "q-7", 50, true),
        answer("u4", "q-7", 400),
        answer("u5", "q-1", 200),
      ],
    });
    expect(queue.map((item) => [attentionSection(item), item.key])).toEqual([
      ["needs-input", "needs-input:a:ask"],
      ["urgent", "unread:a:u2"],
      ["urgent", "unread:a:u3"],
      ["reminder", "notify-me:a:q-5:r-q-5"],
      ["unread", "unread:a:u1"],
      ["unread", "unread:a:u5"],
    ]);
    // The question, two urgent answers, the reminder and the thread.
    expect(countAttentionPlaces(queue)).toBe(5);
  });
});

describe("counting places", () => {
  it("counts each question once and a thread's unread answers once, and says where Next is", () => {
    const answer = (id: string, threadKey: string, timestamp: number) => ({
      sessionId: "a",
      threadKey,
      label: threadKey,
      timestamp,
      notification: { id, category: "review", timestamp, messageId: `m-${id}`, done: false } as SessionNotification,
    });
    const queue = buildNextAttentionQueue({
      needsInput: [needsInput("a", "ask1", 5), needsInput("a", "ask2", 4)],
      notifyMe: [],
      unread: [answer("u1", "q-1", 30), answer("u2", "q-2", 20), answer("u3", "q-1", 10)],
    });
    // Two questions and two threads.
    expect(countAttentionPlaces(queue)).toBe(4);
    // Next steps through each message, but stays on the thread's place number while it does.
    expect(queue.map((item) => attentionPlaceIndex(queue, item))).toEqual([0, 1, 2, 2, 3]);
  });
});

describe("pickAttentionAfter", () => {
  const queue = buildNextAttentionQueue({
    needsInput: [needsInput("a", "n2", 300), needsInput("a", "n1", 200)],
    notifyMe: [notifyMe("b", "q-1", 100)],
    unread: [{ sessionId: "c", threadKey: null, label: "c", timestamp: 50 }],
  });
  const keys = queue.map((item) => item.key);

  it("starts at the top without a position", () => {
    expect(pickAttentionAfter(queue, null)).toMatchObject({ item: { key: keys[0] }, position: 0 });
  });

  it("walks the whole list into lower-priority groups and wraps at the end", () => {
    // The user's complaint: Next kept landing in the needs-input group. Each
    // step must move past the last opened item, through Notify Me and unread.
    const visited: string[] = [];
    let cursor = null;
    for (let step = 0; step < 5; step += 1) {
      const next = pickAttentionAfter(queue, cursor)!;
      visited.push(next.item.key);
      cursor = attentionCursorFor(next.item);
    }
    expect(visited).toEqual([...keys, keys[0]]);
  });

  it("doesn't step back into the thread just read when it stays as the user's turn", () => {
    // In the assistant order a marked thread keeps its place once its result is read: its unread
    // row becomes its Your turn row right after the cursor. Next goes on to the following item.
    const unread = buildNextAttentionQueue({
      needsInput: [],
      notifyMe: [],
      unread: [{ sessionId: "a", threadKey: "q-5", label: "q-5", timestamp: 100 }],
    });
    const cursor = attentionCursorFor(unread[0]!);
    const mark = { key: "your-turn:a:q-5", sessionId: "a", threadKey: "q-5", note: "Pick one", setAt: 100 };
    const after = buildNextAttentionQueue({
      needsInput: [needsInput("a", "n9", 50)],
      notifyMe: [],
      unread: [],
      yourTurn: [mark],
    });
    expect(pickAttentionAfter(after, cursor)?.item.key).toBe("needs-input:a:n9");
  });

  it("keeps its place when the opened item leaves the queue", () => {
    // Answering the opened prompt removes it; the walk continues with the item
    // after its place instead of restarting at the top.
    const cursor = attentionCursorFor(queue[1]!);
    const withoutIt = queue.filter((item) => item.key !== keys[1]);
    expect(pickAttentionAfter(withoutIt, cursor)?.item.key).toBe(keys[2]);
  });

  it("visits a new item when the walk reaches its place, without resetting", () => {
    // A newer prompt sorts before the cursor, so the walk finishes the list and
    // reaches it after wrapping; an older unread result is reached on the way.
    const cursor = attentionCursorFor(queue[1]!);
    const grown = buildNextAttentionQueue({
      needsInput: [needsInput("a", "n3", 900), needsInput("a", "n2", 300), needsInput("a", "n1", 200)],
      notifyMe: [notifyMe("b", "q-1", 100)],
      unread: [
        { sessionId: "c", threadKey: null, label: "c", timestamp: 50 },
        { sessionId: "d", threadKey: null, label: "d", timestamp: 40 },
      ],
    });
    expect(pickAttentionAfter(grown, cursor)?.item.key).toBe("unread:c:");
    expect(pickAttentionAfter(grown, attentionCursorFor(grown.at(-1)!))?.item.key).toBe("needs-input:a:n3");
  });

  it("returns null for an empty queue", () => {
    expect(pickAttentionAfter([], null)).toBeNull();
  });
});

describe("collectUnreadAttention", () => {
  const session = (sessionId: string, extra: Partial<SdkSessionInfo> = {}): SdkSessionInfo => ({
    sessionId,
    state: "connected",
    cwd: "/repo",
    createdAt: 1,
    lastActivityAt: 10,
    name: sessionId,
    ...extra,
  });

  it("keeps review and error unread sessions, skipping needs-input and archived ones", () => {
    const candidates = collectUnreadAttention({
      sdkSessions: [session("review"), session("error"), session("action"), session("old", { archived: true })],
      sessionAttention: new Map([
        ["review", "review"],
        ["error", "error"],
        ["action", "action"],
        ["old", "review"],
      ]),
    });
    expect(candidates.map((candidate) => candidate.sessionId)).toEqual(["review", "error"]);
  });

  it("lists a leader's unread threads from its tab projection instead of the whole session", () => {
    // Ready results live in leader threads; Next should open the exact thread.
    const attention = (reviewUnread: boolean, updatedAt: number, reviewSummary?: string) => ({
      needsInput: false,
      mutedNeedsInput: false,
      reviewUnread,
      updatedAt,
      ...(reviewSummary ? { reviewSummary } : {}),
    });
    const tab = (threadKey: string, reviewUnread: boolean, updatedAt: number, reviewSummary?: string) => ({
      threadKey,
      questId: threadKey,
      title: `${threadKey} title`,
      attention: attention(reviewUnread, updatedAt, reviewSummary),
    });
    const entryId = syncedProjectionEntryId(LEADER_THREAD_TABS_PROJECTION, "leader");
    const candidates = collectUnreadAttention({
      sdkSessions: [session("leader", { isOrchestrator: true })],
      sessionAttention: new Map([["leader", "review"]]),
      syncedProjectionKeys: new Set([entryId]),
      syncedProjectionValues: new Map([
        [
          entryId,
          {
            currentQuestStateVersion: 1,
            tabState: null,
            tabs: [tab("q-1", true, 70, "Answer in q-1 | It reads as an open call"), tab("q-2", false, 80)],
            mainAttention: attention(true, 60),
            // The reported case: q-1's unread result is an earlier answer, and the
            // leader later marked q-1 Ready for a quiet check that made nothing
            // unread. The row names the answer, never that later Ready summary.
            threadStatuses: {
              "q-1": {
                kind: "ready",
                label: "Thread Ready",
                threadKey: "q-1",
                summary: "12 PM check quiet",
                messageId: "m",
                timestamp: 1,
                updatedAt: 1,
              },
              main: {
                kind: "ready",
                label: "Thread Ready",
                threadKey: "main",
                summary: "nothing pending",
                messageId: "m",
                timestamp: 1,
                updatedAt: 1,
              },
            },
            activePhaseSummary: [],
          },
        ],
      ]),
    });
    expect(candidates).toEqual([
      // No result text known: the row falls back to its generic label.
      { sessionId: "leader", threadKey: "main", label: "Leader log", timestamp: 60 },
      {
        sessionId: "leader",
        threadKey: "q-1",
        label: "q-1 title",
        timestamp: 70,
        summary: "Answer in q-1 | It reads as an open call",
      },
    ]);
  });
});

describe("collectUnreadAttention for a leader as a whole", () => {
  // A leader's row stands for something to read in one of its threads. The leader itself is listed only
  // for what says so: its session failed, or the user marked it unread (each row says which). A bare
  // unread mark is not enough: it listed a leader without threads that opened on an empty Home.
  const attentionId = syncedProjectionEntryId(SESSION_ATTENTION_PROJECTION, "leader");
  const collect = (reason: "error" | "review" | null, markedUnread = false, notifications?: SessionNotification[]) => {
    const tabsId = syncedProjectionEntryId(LEADER_THREAD_TABS_PROJECTION, "leader");
    const none = { needsInput: false, mutedNeedsInput: false, reviewUnread: false, updatedAt: 0 };
    return collectUnreadAttention({
      sdkSessions: [
        { sessionId: "leader", name: "Batch", state: "connected", cwd: "/", createdAt: 1, isOrchestrator: true },
      ],
      sessionAttention: new Map([["leader", reason]]),
      ...(notifications ? { sessionNotifications: new Map([["leader", notifications]]) } : {}),
      syncedProjectionKeys: new Set([attentionId, tabsId]),
      syncedProjectionValues: new Map<string, unknown>([
        [attentionId, { attentionReason: reason, status: null, ...(markedUnread ? { markedUnread } : {}) }],
        [tabsId, { currentQuestStateVersion: 1, tabState: null, tabs: [], mainAttention: none, threadStatuses: {} }],
      ]),
    });
  };

  it("lists nothing for a bare unread mark", () => {
    expect(collect("review")).toEqual([]);
    expect(collect("review", false, [])).toEqual([]);
  });

  it("lists an error or the user's own mark, saying which, whether or not its notifications are loaded", () => {
    const row = { sessionId: "leader", threadKey: null, label: "Batch", timestamp: 1 };
    const error = { ...row, leaderMark: "error", summary: "Stopped with an error" };
    expect(collect("error")).toEqual([error]);
    expect(collect("error", false, [])).toEqual([error]);
    const marked = { ...row, leaderMark: "marked-unread", summary: "You marked it unread" };
    expect(collect("review", true)).toEqual([marked]);
    expect(collect("review", true, [])).toEqual([marked]);
  });
});

describe("collectUnreadAttention per message", () => {
  it("lists each unread answer of a leader once its notifications are known", () => {
    // Unread is per message: each open answer, report or finished quest is its own item, in
    // its thread, named by the tab's title. Read ones and questions are left out.
    const entryId = syncedProjectionEntryId(LEADER_THREAD_TABS_PROJECTION, "leader");
    const review = (id: string, threadKey: string, timestamp: number, done = false) =>
      ({
        id,
        category: "review",
        threadKey,
        timestamp,
        messageId: `m-${id}`,
        summary: id,
        done,
      }) as SessionNotification;
    const notifications = [
      review("a1", "q-1", 10),
      review("a2", "q-1", 20),
      review("a3", "main", 30),
      review("read", "q-1", 40, true),
      { id: "ask", category: "needs-input", threadKey: "q-1", timestamp: 50, messageId: null, done: false },
    ] as SessionNotification[];
    const candidates = collectUnreadAttention({
      sdkSessions: [{ sessionId: "leader", state: "connected", cwd: "/", createdAt: 1, isOrchestrator: true }],
      sessionNotifications: new Map([["leader", notifications]]),
      syncedProjectionKeys: new Set([entryId]),
      syncedProjectionValues: new Map([
        [
          entryId,
          {
            currentQuestStateVersion: 1,
            tabState: null,
            tabs: [
              {
                threadKey: "q-1",
                questId: "q-1",
                title: "Relay",
                attention: { needsInput: false, mutedNeedsInput: false, reviewUnread: true, updatedAt: 20 },
              },
            ],
            mainAttention: { needsInput: false, mutedNeedsInput: false, reviewUnread: true, updatedAt: 30 },
            threadStatuses: {},
            activePhaseSummary: [],
          },
        ],
      ]),
    });
    expect(candidates.map((candidate) => [candidate.notification?.id, candidate.threadKey, candidate.label])).toEqual([
      ["a1", "q-1", "Relay"],
      ["a2", "q-1", "Relay"],
      ["a3", "main", "Leader log"],
    ]);
  });
});

describe("buildSessionAttentionQueue", () => {
  it("keeps only this session's items, in Next's group order and coverage", () => {
    // The feed chip shows one session's queue: its prompts, then its Notify Me
    // results, then its unread threads. Items of other sessions stay out, and
    // a thread already queued for a prompt is not repeated as unread.
    const queue = buildSessionAttentionQueue({
      sessionId: "a",
      sessionName: "Leader",
      sessionNum: 7,
      needsInput: [needsInput("a", "n-old", 100, "q-7").notification, needsInput("a", "n-new", 200).notification],
      notifyMe: [notifyMe("a", "q-2", 50), notifyMe("b", "q-3", 900)],
      unread: [
        { sessionId: "a", threadKey: "q-7", label: "covered", timestamp: 999 },
        { sessionId: "a", threadKey: "q-9", label: "q-9 title", timestamp: 10 },
        { sessionId: "b", threadKey: "q-4", label: "other session", timestamp: 999 },
      ],
    });

    expect(queue.map((item) => item.key)).toEqual([
      "needs-input:a:n-new",
      "needs-input:a:n-old",
      "unread:a:q-9",
      "notify-me:a:q-2:r-q-2",
    ]);
  });
});
