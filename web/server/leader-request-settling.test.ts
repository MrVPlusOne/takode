import { describe, expect, it, vi } from "vitest";
import { settledWithoutAnswer } from "./leader-request-settling.js";
import { buildLeaderThreadResponseState } from "./leader-thread-response.js";
import { markLeaderUserRequest } from "./bridge/leader-user-request.js";
import {
  clearAttentionAndMarkRead,
  recordQuestCompletionUnreadNotification,
  settleReadResults,
} from "./bridge/session-notification-controller.js";
import type { BrowserIncomingMessage, SessionNotification } from "./session-types.js";

type UserMessage = Extract<BrowserIncomingMessage, { type: "user_message" }>;

let nextId = 0;
const quest = (questId: string) => ({ threadKey: questId, questId });

function request(threadKey: string, overrides: Partial<UserMessage> = {}): UserMessage {
  nextId += 1;
  return {
    type: "user_message",
    id: `m-${nextId}`,
    content: "Look into it",
    timestamp: nextId,
    leaderUserMessageId: `u${nextId}`,
    leaderResponseCoverageVersion: 1,
    ...quest(threadKey),
    ...overrides,
  } as UserMessage;
}

const picked = (threadKey: string) =>
  request(threadKey, {
    content: "Land it?\n\nAnswer: yes",
    replyContext: { previewText: "Land it?", notificationId: "n-1", picked: true },
  });

function report(threadKey: string): BrowserIncomingMessage {
  nextId += 1;
  return {
    type: "markdown_report",
    id: `r-${nextId}`,
    content: "# R",
    timestamp: nextId,
    ...quest(threadKey),
  } as never;
}

/** The leader running a shell command in a thread. */
function command(threadKey: string, text: string): BrowserIncomingMessage {
  nextId += 1;
  return {
    type: "assistant",
    parent_tool_use_id: null,
    timestamp: nextId,
    ...quest(threadKey),
    message: { id: `a-${nextId}`, content: [{ type: "tool_use", id: "t", name: "Bash", input: { command: text } }] },
  } as never;
}

describe("settledWithoutAnswer", () => {
  // A report is the answer: leaders used to add "see the report above", unread beside it (Dec 22).
  it("counts a report in the thread as the answer to what was asked before it", () => {
    const history = [request("q-1"), report("q-2"), report("q-1"), request("q-1")];
    expect(settledWithoutAnswer(history, 0)).toBe(true);
    // Asked after the report, or a report only in another thread: still owed.
    expect(settledWithoutAnswer(history, 3)).toBe(false);
    expect(settledWithoutAnswer(history.slice(0, 2), 0)).toBe(false);
  });

  // Pressing a suggested reply is a decision, so "got it" is no longer forced; what it set in motion is
  // owed, and its result is answered once.
  it("asks for no answer to a picked reply until work starts there", () => {
    const reply = picked("q-1");
    expect(settledWithoutAnswer([reply], 0)).toBe(true);
    expect(settledWithoutAnswer([reply, command("q-1", "quest show q-1")], 0)).toBe(true);
    expect(settledWithoutAnswer([reply, command("q-2", 'takode send 7 "Land it"')], 0)).toBe(true);
    expect(settledWithoutAnswer([reply, command("q-1", 'takode send 7 "Land it"')], 0)).toBe(false);
    // An answer the user typed is a request like any other.
    expect(
      settledWithoutAnswer([request("q-1", { replyContext: { previewText: "", notificationId: "n-1" } })], 0),
    ).toBe(false);
  });

  it("leaves such requests out of what blocks Ready", () => {
    const pending = (history: BrowserIncomingMessage[]) =>
      buildLeaderThreadResponseState({ id: "leader", messageHistory: history }, "q-1").projection.pendingMessageCount;
    const reply = picked("q-1");
    expect(pending([request("q-1")])).toBe(1);
    expect(pending([request("q-1"), report("q-1")])).toBe(0);
    expect(pending([reply])).toBe(0);
    expect(pending([reply, command("q-1", 'takode send 7 "Land it"')])).toBe(1);
  });
});

const unread = (id: string, threadKey: string, timestamp = 1): SessionNotification =>
  ({
    id,
    category: "review",
    timestamp,
    messageId: `m-${id}`,
    done: false,
    ...quest(threadKey),
  }) as SessionNotification;

function leader(notifications: SessionNotification[], messageHistory: BrowserIncomingMessage[] = []) {
  return {
    id: "leader",
    state: { isOrchestrator: true },
    messageHistory,
    pendingCodexInputs: [],
    pendingPermissions: new Map(),
    notifications,
    attentionReason: null,
  } as never as { notifications: SessionNotification[] };
}

const deps = { persistSession: vi.fn(), broadcastToBrowsers: vi.fn() } as never;

describe("answering a question's card", () => {
  // A card can be answered from the message box without the report above it ever having been on screen;
  // a typed message still reads the thread, as in a chat app (the user's decision, Dec 22).
  it("leaves the thread's unread results unread, unlike a typed message", () => {
    const session = leader([unread("n-1", "q-1"), unread("n-2", "q-2")]);
    markLeaderUserRequest(session as never, { ...picked("q-1"), timestamp: 50 }, "q-1", deps);
    expect(session.notifications.map((n) => n.done)).toEqual([false, false]);
    markLeaderUserRequest(session as never, { ...request("q-1"), timestamp: 60 }, "q-1", deps);
    expect(session.notifications.map((n) => n.done)).toEqual([true, false]);
  });
});

describe("a whole-session read", () => {
  // 47 results from before October to December were unread on the server while no list showed them, and
  // one in a thread kept its later results from making a sound.
  it("settles what it covers, so nothing stays unread that no list shows", () => {
    const old = unread("n-1", "q-1", 1_000);
    const session = { ...(leader([old]) as object), attentionReason: "review", lastReadAt: 0 } as never;
    clearAttentionAndMarkRead(session, deps);
    expect(old).toMatchObject({ done: true, doneAt: expect.any(Number) });
    const restored = { notifications: [unread("n-2", "q-1", 1_000), unread("n-3", "q-1", 3_000)], lastReadAt: 2_000 };
    settleReadResults(restored);
    expect(restored.notifications.map((n) => [n.done, n.doneAt])).toEqual([
      [true, 2_000],
      [false, undefined],
    ]);
  });
});

describe("a quest's completion", () => {
  const completion = { questId: "q-1", summary: "q-1 ready", completedAt: 500 };
  const roundFrom = (at: number) => ({ ...(deps as object), resolveQuestRoundOpenedAt: async () => at }) as never;
  const reportAt = (timestamp: number) => ({ ...report("q-1"), timestamp }) as BrowserIncomingMessage;

  // Most completions follow the answer that held the result by a minute or two, and turned a thread the
  // user had just read unread again. One that tells them something new still does.
  it("makes its thread unread only when the round told the user nothing there", async () => {
    const told = leader([], [reportAt(300)]);
    expect(await recordQuestCompletionUnreadNotification(told as never, completion, roundFrom(200))).toBe(false);
    expect(told.notifications).toEqual([]);
    // Reported in an earlier round only.
    const reopened = leader([], [reportAt(300)]);
    expect(await recordQuestCompletionUnreadNotification(reopened as never, completion, roundFrom(400))).toBe(true);
    expect(reopened.notifications).toMatchObject([{ unreadReason: "quest-complete", threadKey: "q-1" }]);
    // A quiet answer (`A-`) only said "got it", so the result is still to be told.
    const quiet = {
      type: "assistant",
      timestamp: 300,
      threadKey: "q-1",
      threadAnswer: { version: 2, answerUserMessageIds: ["u1"], observedHistoryLength: 0, quiet: true },
    } as BrowserIncomingMessage;
    expect(
      await recordQuestCompletionUnreadNotification(leader([], [quiet]) as never, completion, roundFrom(200)),
    ).toBe(true);
  });
});
