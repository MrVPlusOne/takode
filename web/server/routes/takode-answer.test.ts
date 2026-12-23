import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { createTakodeRoutes } from "./takode.js";

function createTestApp() {
  const session = {
    id: "orch-1",
    pendingPermissions: new Map([
      [
        "req-exit-plan",
        {
          request_id: "req-exit-plan",
          tool_name: "ExitPlanMode",
          timestamp: 2000,
          input: { plan: "Step 1: fix the approval path", allowedPrompts: [] },
        },
      ],
    ]),
    notifications: [] as any[],
    messageHistory: [{ type: "permission_request", request: { request_id: "req-exit-plan" } }],
    state: { pause: null } as any,
    board: new Map(),
    completedBoard: new Map(),
    attentionRecords: [],
    notificationCounter: 0,
  };

  const handleBrowserMessage = vi.fn(async (_ws: any, _raw: string) => {});
  const broadcastToSession = vi.fn();
  const persistSessionById = vi.fn();
  const injectUserMessage = vi.fn((): "sent" | "queued" | "paused_queued" | "dropped" | "no_session" => "sent");
  const pushoverNotifier = {
    scheduleNotification: vi.fn(),
    cancelNotification: vi.fn(),
  };
  const launcher = {
    resolveSessionId: vi.fn((id: string) => id),
    getSession: vi.fn((id: string) =>
      id === "worker-1" ? { sessionId: "worker-1", herdedBy: "orch-1" } : { sessionId: "orch-1", isOrchestrator: true },
    ),
  };

  const app = new Hono();
  app.route(
    "/api",
    createTakodeRoutes({
      launcher,
      wsBridge: {
        getSession: vi.fn(() => session),
        injectUserMessage,
        handleBrowserMessage,
        broadcastToSession,
        persistSessionById,
        emitTakodeEvent: vi.fn(),
      },
      pushoverNotifier,
      authenticateTakodeCaller: vi.fn(() => ({
        callerId: "orch-1",
        caller: { sessionId: "orch-1", isOrchestrator: true },
      })),
      resolveId: (id: string) => id,
    } as any),
  );

  return {
    app,
    handleBrowserMessage,
    injectUserMessage,
    broadcastToSession,
    persistSessionById,
    pushoverNotifier,
    session,
  };
}

describe("takode answer permission routing", () => {
  it("routes ExitPlanMode approval through the real bridge browser-message entrypoint", async () => {
    const { app, handleBrowserMessage } = createTestApp();

    const res = await app.request("/api/sessions/worker-1/answer", {
      method: "POST",
      body: JSON.stringify({ response: "approve" }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      kind: "permission",
      tool_name: "ExitPlanMode",
      action: "approved",
    });
    expect(handleBrowserMessage).toHaveBeenCalledTimes(1);

    const [ws, raw] = handleBrowserMessage.mock.calls[0]!;
    expect(ws.data).toEqual({ kind: "browser", sessionId: "worker-1" });
    expect(JSON.parse(raw)).toEqual({
      type: "permission_response",
      request_id: "req-exit-plan",
      behavior: "allow",
      updated_input: { plan: "Step 1: fix the approval path", allowedPrompts: [] },
      actorSessionId: "orch-1",
    });
  });
});

describe("takode cross-session message routing", () => {
  it("adds inferred quest route metadata for an unambiguous quest dispatch", async () => {
    const { app, injectUserMessage } = createTestApp();

    const res = await app.request("/api/sessions/worker-1/message", {
      method: "POST",
      body: JSON.stringify({ content: "Review [q-1009](quest:q-1009) in the Code Review phase." }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, sessionId: "worker-1", delivery: "sent" });
    expect(injectUserMessage).toHaveBeenCalledWith(
      "worker-1",
      "Review [q-1009](quest:q-1009) in the Code Review phase.",
      { sessionId: "orch-1" },
      undefined,
      expect.objectContaining({ threadKey: "q-1009", questId: "q-1009" }),
      { autoPauseSourceKind: "manual" },
    );
  });

  it("keeps ambiguous multi-quest dispatches unthreaded unless explicit route metadata is provided", async () => {
    const { app, injectUserMessage } = createTestApp();

    const res = await app.request("/api/sessions/worker-1/message", {
      method: "POST",
      body: JSON.stringify({
        content: "Compare [q-1009](quest:q-1009) with [q-1010](quest:q-1010).",
      }),
    });

    expect(res.status).toBe(200);
    expect(injectUserMessage).toHaveBeenCalledWith(
      "worker-1",
      "Compare [q-1009](quest:q-1009) with [q-1010](quest:q-1010).",
      { sessionId: "orch-1" },
      undefined,
      undefined,
      { autoPauseSourceKind: "manual" },
    );
  });

  it("holds takode send delivery while the target session is paused", async () => {
    const { app, injectUserMessage, session } = createTestApp();
    session.state.pause = {
      pausedAt: 123,
      queuedMessages: [
        { id: "p1", queuedAt: 124, source: "programmatic", message: { type: "user_message", content: "held" } },
      ],
    };
    injectUserMessage.mockReturnValue("paused_queued");

    const res = await app.request("/api/sessions/worker-1/message", {
      method: "POST",
      body: JSON.stringify({ content: "please stop looping" }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      sessionId: "worker-1",
      delivery: "paused_queued",
      paused: true,
      diagnostic: "Session is paused; message held until unpause (1 held).",
    });
    expect(injectUserMessage).toHaveBeenCalled();
  });
});

describe("takode answer paused sessions", () => {
  it("routes direct human answers while the target session is paused", async () => {
    const { app, handleBrowserMessage, session } = createTestApp();
    session.state.pause = { pausedAt: 123, queuedMessages: [] };

    const res = await app.request("/api/sessions/worker-1/answer", {
      method: "POST",
      body: JSON.stringify({ response: "approve" }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      kind: "permission",
      tool_name: "ExitPlanMode",
      action: "approved",
    });
    expect(handleBrowserMessage).toHaveBeenCalledTimes(1);
  });
});

describe("takode needs-input notification response routing", () => {
  it("routes a notification response through programmatic delivery and marks it done", async () => {
    const { app, injectUserMessage, pushoverNotifier, session } = createTestApp();
    session.notifications.push({
      id: "n-1",
      category: "needs-input",
      summary: "Confirm scope",
      suggestedAnswers: ["yes", "no"],
      timestamp: 123,
      messageId: "msg-123",
      threadKey: "q-1242",
      questId: "q-1242",
      done: false,
    });

    const res = await app.request("/api/sessions/worker-1/notifications/n-1/response", {
      method: "POST",
      body: JSON.stringify({ content: "Confirm scope\n\nAnswer: yes" }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      sessionId: "worker-1",
      notificationId: "n-1",
      delivery: "sent",
      changed: true,
    });
    expect(injectUserMessage).toHaveBeenCalledWith(
      "worker-1",
      "Confirm scope\n\nAnswer: yes",
      undefined,
      undefined,
      {
        threadKey: "q-1242",
        questId: "q-1242",
        threadRefs: [{ threadKey: "q-1242", questId: "q-1242", source: "explicit" }],
      },
      {
        deliveryContent: "[reply] Confirm scope\n\nConfirm scope\n\nAnswer: yes",
        replyContext: {
          messageId: "msg-123",
          notificationId: "n-1",
          previewText: "Confirm scope",
          // Only a suggested reply: a decision that asks for no answer of its own.
          picked: true,
        },
        sessionId: "worker-1",
        bypassPause: true,
      },
    );
    expect(session.notifications[0].done).toBe(true);
    expect(pushoverNotifier.cancelNotification).toHaveBeenCalledWith("worker-1", "n-1");
  });

  it("sends pending comments chosen on the card with the answer, composed like a composer message", async () => {
    // The card's "Include my comments" checkbox sends the composer's pending comments as structured
    // annotations; the agent must get the quote/comment pairs before the answer, inside the reply framing.
    const { app, injectUserMessage, session } = createTestApp();
    session.notifications.push({
      id: "n-1",
      category: "needs-input",
      summary: "Confirm scope",
      timestamp: 123,
      messageId: "msg-123",
      done: false,
    });
    const annotations = [{ id: "a-1", selectedText: "passage", comment: "too vague", sourceMessageId: "msg-9" }];

    const res = await app.request("/api/sessions/worker-1/notifications/n-1/response", {
      method: "POST",
      body: JSON.stringify({ content: "Answer: yes", annotations }),
    });

    expect(res.status).toBe(200);
    expect(injectUserMessage).toHaveBeenCalledWith(
      "worker-1",
      "Answer: yes",
      undefined,
      undefined,
      expect.anything(),
      expect.objectContaining({
        annotations,
        deliveryContent: "[reply] Confirm scope\n\n> passage\n[comment 1] too vague\n\n---\nAnswer: yes",
      }),
    );
  });

  it("rejects malformed comments without resolving the notification", async () => {
    const { app, injectUserMessage, session } = createTestApp();
    session.notifications.push({
      id: "n-1",
      category: "needs-input",
      summary: "Confirm scope",
      timestamp: 123,
      done: false,
    });

    const res = await app.request("/api/sessions/worker-1/notifications/n-1/response", {
      method: "POST",
      body: JSON.stringify({ content: "Answer: yes", annotations: [{ id: "a-1", selectedText: "", comment: "x" }] }),
    });

    expect(res.status).toBe(400);
    expect(injectUserMessage).not.toHaveBeenCalled();
    expect(session.notifications[0].done).toBe(false);
  });

  it("accepts queued delivery and marks the notification done", async () => {
    const { app, injectUserMessage, session } = createTestApp();
    injectUserMessage.mockReturnValueOnce("queued");
    session.notifications.push({
      id: "n-1",
      category: "needs-input",
      summary: "Confirm scope",
      timestamp: 123,
      messageId: "msg-123",
      done: false,
    });

    const res = await app.request("/api/sessions/worker-1/notifications/n-1/response", {
      method: "POST",
      body: JSON.stringify({ content: "Answer: yes" }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, delivery: "queued", changed: true });
    expect(session.notifications[0].done).toBe(true);
  });

  it("leaves the notification unresolved when delivery is not accepted", async () => {
    const { app, injectUserMessage, pushoverNotifier, session } = createTestApp();
    injectUserMessage.mockReturnValueOnce("no_session");
    session.notifications.push({
      id: "n-1",
      category: "needs-input",
      summary: "Confirm scope",
      timestamp: 123,
      messageId: "msg-123",
      done: false,
    });

    const res = await app.request("/api/sessions/worker-1/notifications/n-1/response", {
      method: "POST",
      body: JSON.stringify({ content: "Answer: yes" }),
    });

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "Response could not be delivered", delivery: "no_session" });
    expect(session.notifications[0].done).toBe(false);
    expect(pushoverNotifier.cancelNotification).not.toHaveBeenCalled();
  });
});

describe("removed leader publication route", () => {
  it("does not expose the superseded user-message authoring endpoint", async () => {
    const { app } = createTestApp();

    const res = await app.request("/api/sessions/orch-1/user-message", {
      method: "POST",
      body: JSON.stringify({ content: "Superseded publication path" }),
    });

    expect(res.status).toBe(404);
  });
});

describe("takode notify needs-input left-panel visibility", () => {
  it("creates a visible fallback message when no leader-visible anchor exists", async () => {
    const { app, broadcastToSession, session } = createTestApp();
    const now = vi.spyOn(Date, "now").mockReturnValue(223344);

    try {
      const res = await app.request("/api/sessions/orch-1/notify", {
        method: "POST",
        body: JSON.stringify({ category: "needs-input", summary: "Need routing decision", threadKey: "q-7" }),
      });

      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        ok: true,
        category: "needs-input",
        anchoredMessageId: "leader-needs-input-223344-1",
        rawNotificationId: "n-1",
      });
      expect(session.messageHistory.at(-1)).toMatchObject({
        type: "leader_user_message",
        id: "leader-needs-input-223344-1",
        content: "Needs input: Need routing decision",
        notification: {
          id: "n-1",
          category: "needs-input",
          summary: "Need routing decision",
          timestamp: 223344,
        },
      });
      expect(broadcastToSession).toHaveBeenCalledWith(
        "orch-1",
        expect.objectContaining({
          type: "leader_user_message",
          id: "leader-needs-input-223344-1",
        }),
      );
    } finally {
      now.mockRestore();
    }
  });
});
