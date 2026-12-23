import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserIncomingMessage, SessionNotification } from "../session-types.js";
import { buildLeaderThreadResponseState, finalizeRoutedLeaderResponseMessage } from "../leader-thread-response.js";
import { updateLeaderThreadStatusesForAssistantOutput } from "../bridge/thread-routing-reminder.js";
import { buildThreadWindowSync } from "../../shared/thread-window.js";
import { leaderResponseProvenCurrentOwnerThreadKey } from "../../shared/leader-thread-response-routing.js";
import { extractThreadStatusMarkersFromText } from "../../shared/thread-status-marker.js";
import { registerTakodeThreadHandoffRoute, runPendingThreadHandoff } from "./takode-thread-handoff.js";
import { setTopicViewSource } from "../topic-views.js";
import { rememberThreadNumbers, resetThreadNumbersForTest } from "../../shared/topic-thread-key.js";
import { registerTakodeNotificationResponseRoute } from "./takode-notification-response.js";
import { _resetThreadAttachmentBroadcastsForTest } from "./takode-thread-attachment-broadcast.js";
import type { RouteContext } from "./context.js";
import { setTopicService } from "./topics.js";

type Human = Extract<BrowserIncomingMessage, { type: "user_message" }>;
type Assistant = Extract<BrowserIncomingMessage, { type: "assistant" }>;

function human(id: string): Human {
  return {
    type: "user_message",
    id: `raw-${id}`,
    content: `Complete request ${id}`,
    timestamp: Number(id.slice(1)),
    threadKey: "main",
    leaderUserMessageId: id,
    leaderResponseCoverageVersion: 1,
  };
}

function prompt(id: string, text: string): Assistant {
  return {
    type: "assistant",
    parent_tool_use_id: null,
    threadKey: "main",
    timestamp: 10,
    leaderThreadRole: "commentary",
    message: {
      id,
      type: "message",
      role: "assistant",
      model: "test",
      content: [{ type: "text", text }],
      stop_reason: "end_turn",
      usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    },
  };
}

function fixture(history: BrowserIncomingMessage[] = [human("u1"), human("u2")]) {
  const session = {
    id: "leader",
    messageHistory: history,
    notifications: [] as SessionNotification[],
    pendingPermissions: new Map(),
    board: new Map([["q-42", { questId: "q-42", worker: "worker", status: "WORKING", createdAt: 1, updatedAt: 1 }]]),
    state: { leaderThreadStatuses: {} },
  };
  const bridge = {
    getSession: vi.fn(() => session),
    broadcastToSession: vi.fn(),
    persistSessionById: vi.fn(),
    promoteLeaderThreadTabForAttachment: vi.fn(),
    injectUserMessage: vi.fn(() => "sent"),
  };
  const auth = vi.fn(() => ({ callerId: "leader", caller: { isOrchestrator: true } }));
  const app = new Hono();
  const context = {
    wsBridge: bridge,
    launcher: { getSession: () => ({ sessionId: "leader" }) },
    authenticateTakodeCaller: auth,
    resolveId: (id: string) => id,
  } as unknown as RouteContext;
  registerTakodeThreadHandoffRoute(app, context);
  registerTakodeNotificationResponseRoute(app, context, {
    persistSession: () => bridge.persistSessionById("leader"),
  });
  const handoff = (body: Record<string, unknown> = { questId: "q-42", userMessageIds: ["u1"] }) =>
    app.request("/sessions/leader/thread/handoff", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  return { session, bridge, auth, app, handoff };
}

function ready(session: ReturnType<typeof fixture>["session"], threadKey: string) {
  const markers = extractThreadStatusMarkersFromText(`{[(Thread Ready: ${threadKey} | complete)]}`).markers;
  return updateLeaderThreadStatusesForAssistantOutput(session, markers, { messageId: "ready", timestamp: 100 });
}

afterEach(() => {
  setTopicViewSource(null);
  _resetThreadAttachmentBroadcastsForTest();
  vi.useRealTimers();
});

describe("Main-to-quest responsibility handoff", () => {
  it("moves only selected pending IDs, preserves raw history, and retains every Ready guard", async () => {
    // Route the actual mutation through Hono; eligibility alone must never set Main Ready.
    const { session, bridge, handoff } = fixture();
    const original = structuredClone(session.messageHistory);
    ready(session, "q-42");
    expect((await handoff()).status).toBe(200);
    expect(session.state.leaderThreadStatuses).not.toHaveProperty("q-42");
    expect(session.state.leaderThreadStatuses).not.toHaveProperty("main");
    expect(session.messageHistory[0]).toMatchObject(original[0]!);
    expect(session.messageHistory[1]).toEqual(original[1]);
    expect(session.messageHistory).toHaveLength(3);
    expect(
      buildLeaderThreadResponseState(session, "main").projection.pendingMessages.map((row) => row.userMessageId),
    ).toEqual(["u2"]);
    expect(
      buildLeaderThreadResponseState(session, "q-42").projection.pendingMessages.map((row) => row.userMessageId),
    ).toEqual(["u1"]);
    expect(ready(session, "main").records).toEqual([]);
    expect(ready(session, "q-42").records).toEqual([]);
    expect(bridge.persistSessionById).toHaveBeenCalledTimes(1);
    // The request is edited in place, so persistence must rewrite it if already frozen.
    expect(bridge.persistSessionById).toHaveBeenCalledWith("leader", [0]);

    await handoff({ questId: "q-42", userMessageIds: ["u2"] });
    expect(ready(session, "main").records).toHaveLength(1);
    expect(ready(session, "q-42").records).toEqual([]);
  });

  it("is idempotent and broadcasts bounded reference changes rather than full history", async () => {
    vi.useFakeTimers();
    const { session, bridge, handoff } = fixture();
    const first = await (await handoff()).json();
    const snapshot = structuredClone(session.messageHistory);
    expect(await (await handoff()).json()).toMatchObject({
      handedOffUserMessageIds: [],
      alreadyHandedOffUserMessageIds: ["u1"],
    });
    expect(session.messageHistory).toEqual(snapshot);
    expect(Object.keys(first).sort()).toEqual([
      "alreadyHandedOffNotificationIds",
      "alreadyHandedOffUserMessageIds",
      "alreadyInThreadUserMessageIds",
      "handedOffUserMessageIds",
      "notificationIds",
      "ok",
      "questId",
      "sessionId",
    ]);
    vi.advanceTimersByTime(100);
    const updates = bridge.broadcastToSession.mock.calls.map((call) => call[1]);
    expect(updates).toEqual([
      expect.objectContaining({
        type: "thread_attachment_update",
        affectedThreadKeys: ["main", "q-42"],
        maxChangedMessages: 100,
        updates: [
          expect.objectContaining({
            changedMessages: [expect.objectContaining({ historyIndex: 0, messageId: "raw-u1" })],
          }),
        ],
      }),
    ]);
    expect(bridge.persistSessionById).toHaveBeenCalledTimes(1);
  });

  it("moves the exact decision without resolving it or changing its original question and board wait", async () => {
    const source = prompt("decision", "May I proceed with the selected change?");
    source.notification = {
      id: "n-1",
      category: "needs-input",
      timestamp: 10,
      threadKey: "main",
      summary: "Approve change",
    };
    const { session, handoff, bridge } = fixture([human("u1"), source]);
    const selected: SessionNotification = {
      ...source.notification,
      id: "n-1",
      messageId: "decision",
      done: false,
      muted: true,
      mutedAt: 11,
      questions: [{ prompt: "May I proceed?", suggestedAnswers: ["Yes", "No"] }],
    };
    const unrelated = { ...selected, id: "n-2", messageId: "other", muted: false };
    session.notifications.push(selected, unrelated);
    Object.assign(session.board.get("q-42")!, { waitForInput: ["n-1"] });
    const original = structuredClone(selected);
    const res = await handoff({ questId: "q-42", userMessageIds: ["u1"], notificationIds: ["n-1"] });
    expect(res.status).toBe(200);
    expect(selected).toMatchObject({ ...original, threadKey: "q-42", questId: "q-42" });
    expect(source.message.content).toEqual([{ type: "text", text: "May I proceed with the selected change?" }]);
    expect(source.notification).toMatchObject({ id: "n-1", threadKey: "q-42", questId: "q-42" });
    expect(unrelated.threadKey).toBe("main");
    expect(session.board.get("q-42")).toHaveProperty("waitForInput", ["n-1"]);
    expect(ready(session, "main").records).toEqual([]);
    expect(ready(session, "q-42").records).toEqual([]);
    expect(bridge.broadcastToSession).toHaveBeenCalledWith(
      "leader",
      expect.objectContaining({
        type: "notification_update",
        notifications: expect.arrayContaining([expect.objectContaining({ id: "n-1", threadKey: "q-42", done: false })]),
      }),
    );
    const retry = await handoff({ questId: "q-42", userMessageIds: ["u1"], notificationIds: ["n-1"] });
    expect(await retry.json()).toMatchObject({ alreadyHandedOffNotificationIds: ["n-1"] });
  });

  it("fails atomically for invalid request/decision selections and inactive destinations", async () => {
    // Rejection must leave both request ownership and decision authority untouched.
    for (const body of [
      { questId: "q-42", userMessageIds: ["u1", "u999"] },
      { questId: "q-42", userMessageIds: ["u1"], notificationIds: ["n-999"] },
      { questId: "q-43", userMessageIds: ["u1"] },
    ]) {
      const { session, bridge, handoff } = fixture();
      const before = structuredClone(session.messageHistory);
      expect((await handoff(body)).status).toBe(409);
      expect(session.messageHistory).toEqual(before);
      expect(bridge.persistSessionById).not.toHaveBeenCalled();
    }
  });

  it("hands off a request however far back in history it is", async () => {
    // A request the leader hands off a day later is often thousands of entries back; the browser
    // needs only its new ref and a fresh window, so age is no reason to refuse.
    const old = fixture(Array.from({ length: 1005 }, (_, index) => human(`u${index + 1}`)));
    expect((await old.handoff()).status).toBe(200);
    expect(old.session.messageHistory[0]?.threadRefs).toEqual([expect.objectContaining({ threadKey: "q-42" })]);
  });

  it.each(["absent", "id-less"])("retains retry proof for a legacy %s notification payload", async (kind) => {
    // Both accepted legacy shapes must remain retryable after the first command succeeds.
    const source = prompt("legacy-decision", "May I proceed?");
    if (kind === "id-less") source.notification = { category: "needs-input", timestamp: 10, threadKey: "main" };
    const { session, handoff } = fixture([human("u1"), source]);
    session.notifications.push({
      id: "n-1",
      category: "needs-input",
      timestamp: 10,
      threadKey: "main",
      messageId: "legacy-decision",
      done: false,
    });
    const selection = { questId: "q-42", userMessageIds: ["u1"], notificationIds: ["n-1"] };
    expect((await handoff(selection)).status).toBe(200);
    expect(source.notification).toMatchObject({ id: "n-1", threadKey: "q-42" });
    expect(await (await handoff(selection)).json()).toMatchObject({ alreadyHandedOffNotificationIds: ["n-1"] });
  });

  it("uses newer ownership evidence than both canonical and inline notification refs", async () => {
    // Direct routes alone are insufficient: Ready and retries use the latest authoritative ref.
    const future = Date.now() + 100_000;
    const source = prompt("decision", "May I proceed?");
    source.notification = {
      id: "n-1",
      category: "needs-input",
      timestamp: 10,
      threadKey: "main",
      threadRefs: [{ threadKey: "main", source: "explicit", attachedAt: future + 1 }],
    };
    const { session, handoff } = fixture([human("u1"), source]);
    session.notifications.push({
      ...source.notification,
      id: "n-1",
      messageId: "decision",
      done: false,
      threadRefs: [{ threadKey: "main", source: "explicit", attachedAt: future }],
    });
    const selection = { questId: "q-42", userMessageIds: ["u1"], notificationIds: ["n-1"] };
    expect((await handoff(selection)).status).toBe(200);
    expect(leaderResponseProvenCurrentOwnerThreadKey(session.notifications[0]!)).toBe("q-42");
    expect(leaderResponseProvenCurrentOwnerThreadKey(source.notification)).toBe("q-42");
    expect(await (await handoff(selection)).json()).toMatchObject({ alreadyHandedOffNotificationIds: ["n-1"] });
  });

  it("routes the real decision reply to the quest even when the submitting tab still says Main", async () => {
    // Exercise the existing response route after handoff: only the actual reply resolves its decision.
    const source = prompt("decision", "May I proceed?");
    source.notification = { id: "n-1", category: "needs-input", timestamp: 10, threadKey: "main" };
    const { session, handoff, app, bridge } = fixture([human("u1"), source]);
    session.notifications.push({ ...source.notification, id: "n-1", messageId: "decision", done: false });
    const selection = { questId: "q-42", userMessageIds: ["u1"], notificationIds: ["n-1"] };
    expect((await handoff(selection)).status).toBe(200);
    expect(session.notifications[0]?.done).toBe(false);
    const reply = await app.request("/sessions/leader/notifications/n-1/response", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "Yes, proceed.", threadKey: "main" }),
    });
    expect(reply.status).toBe(200);
    expect(bridge.injectUserMessage).toHaveBeenCalledWith(
      "leader",
      "Yes, proceed.",
      undefined,
      undefined,
      expect.objectContaining({ threadKey: "q-42", questId: "q-42" }),
      expect.objectContaining({
        replyContext: expect.objectContaining({ notificationId: "n-1", messageId: "decision" }),
      }),
    );
    expect(session.notifications[0]?.done).toBe(true);
    expect(await (await handoff(selection)).json()).toMatchObject({ alreadyHandedOffNotificationIds: ["n-1"] });
    expect(bridge.injectUserMessage).toHaveBeenCalledTimes(1);
  });

  it("preserves unrelated settled shared answers in producer-built windows across persistence", async () => {
    const prior = human("u1");
    prior.threadRefs = [{ threadKey: "q-42", questId: "q-42", source: "backfill" }];
    const { session, handoff } = fixture([prior, human("u2")]);
    const answer = prompt("shared-answer", "The earlier request is complete.");
    Object.assign(answer, {
      threadKey: "q-42",
      questId: "q-42",
      threadRefs: [{ threadKey: "q-42", questId: "q-42", source: "explicit" }],
      leaderThreadRole: "answer",
      leaderAnswerUserMessageIds: ["u1"],
      leaderAnswerObservedHistoryLength: 2,
    });
    session.messageHistory.push(answer);
    expect(finalizeRoutedLeaderResponseMessage(session, answer).finalized).toBe(true);
    const proof = structuredClone(answer.threadAnswer);
    expect((await handoff({ questId: "q-42", userMessageIds: ["u2"] })).status).toBe(200);
    expect(answer.threadAnswer).toEqual(proof);
    const restored = { id: session.id, messageHistory: JSON.parse(JSON.stringify(session.messageHistory)) };
    for (const threadKey of ["main", "q-42"]) {
      const state = buildLeaderThreadResponseState(restored, threadKey).projection;
      expect(state.currentAnswers.some((row) => row.currentMessageId === "shared-answer")).toBe(true);
      const window = buildThreadWindowSync({
        messageHistory: restored.messageHistory,
        threadKey,
        fromItem: -1,
        itemCount: 20,
        sectionItemCount: 20,
        visibleItemCount: 20,
        currentThreadResponseProjection: state,
      });
      expect(window.threadResponseSupportComplete).toBe(true);
      expect(
        window.entries.filter(
          (entry) => entry.message.type === "assistant" && entry.message.message.id === "shared-answer",
        ),
      ).toHaveLength(1);
    }
  });

  it("keeps one Main notice while later quest discussion stays in the destination", async () => {
    // This is the product handoff: keep the raw request, publish one notice,
    // and deliver later commentary only through the selected quest window.
    const { session, handoff } = fixture([human("u1")]);
    await handoff();
    const notice = prompt("main-notice", "Continuing this discussion in [the quest](quest:q-42).");
    const progress = prompt("quest-progress", "The requested change is in progress.");
    Object.assign(progress, {
      threadKey: "q-42",
      questId: "q-42",
      threadRefs: [{ threadKey: "q-42", questId: "q-42", source: "explicit" }],
    });
    session.messageHistory.push(notice, progress);
    const view = (threadKey: string) =>
      buildThreadWindowSync({
        messageHistory: session.messageHistory,
        threadKey,
        fromItem: -1,
        itemCount: 20,
        sectionItemCount: 20,
        visibleItemCount: 20,
        currentThreadResponseProjection: buildLeaderThreadResponseState(session, threadKey).projection,
      }).entries.map((entry) => entry.message);
    expect(
      view("main").filter((entry) => entry.type === "assistant" && entry.message.id === notice.message.id),
    ).toHaveLength(1);
    expect(view("main")).not.toContain(progress);
    expect(view("q-42")).toContain(progress);
    expect(view("q-42")).toContain(session.messageHistory[0]);
    expect(
      session.messageHistory.filter((entry) => entry.type === "user_message" && entry.id === "raw-u1"),
    ).toHaveLength(1);
  });
});

describe("handoff when the quest gets on the board", () => {
  it("waits for `takode board set` to put a new quest on the board, then hands off", async () => {
    // `quest create --handoff` asks before the quest has a board row; the request is checked at
    // once and moves when the row is set, so a leader can't forget it or run it too early.
    const { session, bridge, handoff } = fixture();
    const early = await handoff({ questId: "q-43", userMessageIds: ["u1"], whenOnBoard: true });
    expect(early.status).toBe(200);
    expect(await early.json()).toMatchObject({ pending: true, questId: "q-43", userMessageIds: ["u1"] });
    expect(buildLeaderThreadResponseState(session, "main").projection.pendingMessages).toHaveLength(2);
    // Not on the board yet: nothing happens.
    expect(runPendingThreadHandoff({ wsBridge: bridge } as never, "leader", "q-43")).toBeUndefined();

    session.board.set("q-43", { questId: "q-43", worker: "worker", status: "WORKING", createdAt: 2, updatedAt: 2 });
    expect(runPendingThreadHandoff({ wsBridge: bridge } as never, "leader", "q-43")).toMatchObject({
      ok: true,
      questId: "q-43",
    });
    expect(
      buildLeaderThreadResponseState(session, "q-43").projection.pendingMessages.map((row) => row.userMessageId),
    ).toEqual(["u1"]);
    // Done once: a later board update of the same row hands nothing off again.
    expect(runPendingThreadHandoff({ wsBridge: bridge } as never, "leader", "q-43")).toBeUndefined();
  });

  it("refuses a request it could never hand off at once, and hands off now when the quest is already on the board", async () => {
    const { session, handoff } = fixture();
    const unknown = await handoff({ questId: "q-43", userMessageIds: ["u9"], whenOnBoard: true });
    expect(unknown.status).toBe(409);
    const now = await handoff({ questId: "q-42", userMessageIds: ["u1"], whenOnBoard: true });
    expect(await now.json()).not.toHaveProperty("pending");
    expect(
      buildLeaderThreadResponseState(session, "q-42").projection.pendingMessages.map((row) => row.userMessageId),
    ).toEqual(["u1"]);
  });
});

describe("handoffs with nothing to move", () => {
  it("succeeds at once for a request written in the quest's own thread, even before the quest is on the board", async () => {
    // `quest reopen q-43 --handoff u1` for a request the user asked in q-43's thread used to fail with
    // an error; it is already the quest's, so the handoff is a no-op that nothing waits for.
    const own = { ...human("u1"), threadKey: "q-43", questId: "q-43" };
    const { session, handoff } = fixture([own, human("u2")]);
    const before = structuredClone(session.messageHistory);
    const response = await handoff({ questId: "q-43", userMessageIds: ["u1"], whenOnBoard: true });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ ok: true, handedOffUserMessageIds: [], alreadyInThreadUserMessageIds: ["u1"] });
    expect(body).not.toHaveProperty("pending");
    expect(session.messageHistory).toEqual(before);
  });

  it("says why when the request was already answered", async () => {
    // The CLI then tells the leader no retry helps instead of suggesting the command that just failed.
    const { session, handoff } = fixture([human("u1")]);
    const answer = prompt("answer-1", "Done.");
    Object.assign(answer, {
      leaderThreadRole: "answer",
      leaderAnswerUserMessageIds: ["u1"],
      leaderAnswerObservedHistoryLength: 1,
    });
    session.messageHistory.push(answer);
    expect(finalizeRoutedLeaderResponseMessage(session, answer).finalized).toBe(true);
    const response = await handoff({ questId: "q-43", userMessageIds: ["u1"], whenOnBoard: true });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "u1 was already answered and stays in main", reason: "answered" });
  });
});

describe("handoff to a key that names no thread", () => {
  it("fails with the closest threads, changing nothing, for a mistyped handle or a topic's", async () => {
    // A command can refuse: the leader gets the error at once and retries with the right handle.
    // Topics are tags nobody writes in, so a topic's handle is refused like a typo.
    setTopicViewSource({
      topicOf: (handle) =>
        handle === "6fd2c4bb"
          ? { id: "6fd2c4bb-0000", name: "Relay testing", thread: {} }
          : handle === "aa11bb22"
            ? { id: "aa11bb22-0000", name: "Relay" }
            : null,
      handlesOf: () => [],
      listThreads: () => [{ id: "6fd2c4bb-0000", name: "Relay testing" }],
    });
    const { session, handoff } = fixture();
    const before = structuredClone(session.messageHistory);
    const response = await handoff({ questId: "topic:6fd2c4bc", userMessageIds: ["u1"] });
    expect(response.status).toBe(404);
    expect((await response.json()).error).toBe(
      'No thread is topic:6fd2c4bc. Closest threads: `topic:6fd2c4bb` "Relay testing".',
    );
    expect((await handoff({ questId: "topic:aa11bb22", userMessageIds: ["u1"] })).status).toBe(404);
    expect(session.messageHistory).toEqual(before);
    // A real thread is accepted: a Main request handed to it, with no decision notifications
    // (those go to quests only), now waits there.
    const accepted = await handoff({ questId: "topic:6fd2c4bb", userMessageIds: ["u1"] });
    expect(await accepted.json()).toMatchObject({ ok: true, handedOffUserMessageIds: ["u1"] });
    expect(
      buildLeaderThreadResponseState(session, "topic:6fd2c4bb").projection.pendingMessages.map(
        (row) => row.userMessageId,
      ),
    ).toEqual(["u1"]);
    const withDecision = await handoff({ questId: "topic:6fd2c4bb", userMessageIds: ["u2"], notificationIds: ["n-1"] });
    expect((await withDecision.json()).error).toBe("Decision notifications can be handed off to a quest only");
  });

  it("hands off to a thread by its address (t-N) and names threads by address in its replies", async () => {
    // Leaders write threads by their short address; the handoff resolves it to the thread, and its
    // errors and result name threads the same way.
    rememberThreadNumbers([[12, "6fd2c4bb"]]);
    setTopicViewSource({
      topicOf: (handle) => (handle === "6fd2c4bb" ? { id: "6fd2c4bb-0000", name: "Relay testing", thread: {} } : null),
      handlesOf: () => [],
      listThreads: () => [{ id: "6fd2c4bb-0000", name: "Relay testing" }],
    });
    try {
      const { session, handoff } = fixture();
      const missing = await handoff({ questId: "t-13", userMessageIds: ["u1"] });
      expect(missing.status).toBe(404);
      expect((await missing.json()).error).toBe('No thread is t-13. Closest threads: `t-12` "Relay testing".');
      const accepted = await handoff({ questId: "t-12", userMessageIds: ["u1"] });
      expect(await accepted.json()).toMatchObject({ ok: true, questId: "t-12", handedOffUserMessageIds: ["u1"] });
      expect(
        buildLeaderThreadResponseState(session, "topic:6fd2c4bb").projection.pendingMessages.map(
          (row) => row.userMessageId,
        ),
      ).toEqual(["u1"]);
    } finally {
      resetThreadNumbersForTest();
    }
  });
});

describe("handoff from a side chat", () => {
  afterEach(() => setTopicService(null));

  it("makes the whole chat the quest's thread: its other messages join the quest", async () => {
    // Jiayi (Oct 31): a side chat whose request became a quest's whole work should be that quest's
    // conversation, as if the quest's thread had been opened in the side pane, not a side quest.
    vi.useFakeTimers();
    const chatKey = "topic:aaaa0001";
    const thread: { leaderId: string; quest?: string } = { leaderId: "leader" };
    const becomes = vi.fn((_key: string, quest: string) => {
      thread.quest = quest;
      return true;
    });
    setTopicService({ store: { thread: () => ({ thread }), threadBecomesQuest: becomes } } as never);
    setTopicViewSource({
      topicOf: (handle) => (handle === "aaaa0001" ? { id: "aaaa0001-0000", name: "Slides", thread: {} } : null),
      handlesOf: () => [],
    });
    const earlier = { ...prompt("leader-reply", "Looking at the slides first."), threadKey: chatKey };
    const request = { ...human("u1"), threadKey: chatKey };
    const elsewhere = human("u2");
    const { session, bridge, handoff } = fixture([request, earlier, elsewhere]);
    const response = await handoff({ questId: "q-42", userMessageIds: ["u1"] });
    expect(await response.json()).toMatchObject({ ok: true, chatBecameQuestThread: chatKey });
    expect(becomes).toHaveBeenCalledWith(chatKey, "q-42");
    // The leader's reply in the chat now also belongs to the quest; Main's request doesn't.
    expect(session.messageHistory[1]!.threadRefs).toEqual([
      expect.objectContaining({ threadKey: "q-42", source: "backfill" }),
    ]);
    expect(session.messageHistory[2]!.threadRefs).toBeUndefined();
    const window = buildThreadWindowSync({
      messageHistory: session.messageHistory,
      threadKey: "q-42",
      fromItem: -1,
      itemCount: 10,
      sectionItemCount: 10,
      visibleItemCount: 10,
    });
    expect(window.entries.map((entry) => entry.history_index)).toEqual(expect.arrayContaining([0, 1]));
    // Browsers hear that the chat moved on, so one showing it keeps it until it can show the quest.
    vi.advanceTimersByTime(100);
    expect(bridge.broadcastToSession).toHaveBeenCalledWith(
      "leader",
      expect.objectContaining({ updates: [expect.objectContaining({ sourceBecameTarget: true })] }),
    );
  });

  it("leaves a request from Main as it was", async () => {
    const becomes = vi.fn(() => true);
    setTopicService({ store: { thread: () => undefined, threadBecomesQuest: becomes } } as never);
    const { handoff } = fixture();
    expect(await (await handoff()).json()).not.toHaveProperty("chatBecameQuestThread");
    expect(becomes).not.toHaveBeenCalled();
  });
});
