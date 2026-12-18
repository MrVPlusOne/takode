import { Hono } from "hono";
import { MessageDeliveryTracker } from "../message-delivery-tracker.js";
import { deliverInitialMessage, parseInitialMessage, type InitialMessage } from "./session-initial-message.js";

/**
 * A spawn's first message rides in the create request and the server delivers
 * it, so a spawn whose worktree checkout outlasts the spawn command still
 * reaches its worker. These tests cover who may send one and what delivering
 * it reports back.
 */
describe("parseInitialMessage", () => {
  const leader = { callerId: "leader-1", caller: { sessionId: "leader-1", isOrchestrator: true } };
  const worker = { callerId: "worker-9", caller: { sessionId: "worker-9", isOrchestrator: false } };

  /** Run the parser inside a real Hono request, returning its result or the refusal's status and error. */
  async function parse(body: Record<string, unknown>, caller: typeof leader | null = leader) {
    const app = new Hono();
    app.post("/create", (c) => {
      const result = parseInitialMessage(c, body, {
        authenticateTakodeCaller: (ctx) =>
          caller ? (caller as never) : { response: ctx.json({ error: "Missing Takode auth headers" }, 403) },
        resolveId: (ref) => (ref.startsWith("#") ? null : ref),
      });
      return "response" in result ? result.response : c.json(result);
    });
    const response = await app.request("/create", { method: "POST" });
    return { status: response.status, json: (await response.json()) as Record<string, unknown> };
  }

  it("needs no sender when there is no initial message, as for browser-created sessions", async () => {
    expect(await parse({ cwd: "/repo" }, null)).toEqual({ status: 200, json: {} });
  });

  it("takes the authenticated leader as the sender", async () => {
    const result = await parse({
      createdBy: "leader-1",
      initialMessage: { content: "Work on q-1", senderLabel: " #5 Leader " },
    });
    expect(result).toEqual({
      status: 200,
      json: {
        initialMessage: {
          content: "Work on q-1",
          senderSessionId: "leader-1",
          senderIsLeader: true,
          senderLabel: "#5 Leader",
        },
      },
    });
  });

  it("refuses an empty message, an unauthenticated sender, or one speaking for another creator", async () => {
    expect(await parse({ initialMessage: { content: "  " } })).toMatchObject({ status: 400 });
    expect(await parse({ initialMessage: { content: "hi" } }, null)).toMatchObject({ status: 403 });
    // The new worker is herded by createdBy; only its leader may message it.
    expect(await parse({ createdBy: "leader-2", initialMessage: { content: "hi" } })).toMatchObject({
      status: 403,
      json: { error: "createdBy does not match the session sending initialMessage" },
    });
  });

  it("lets only a leader send the first message to a new leader", async () => {
    expect(await parse({ role: "orchestrator", initialMessage: { content: "hi" } }, worker)).toMatchObject({
      status: 403,
    });
    expect(await parse({ role: "orchestrator", initialMessage: { content: "hi" } }, leader)).toMatchObject({
      status: 200,
    });
  });
});

describe("deliverInitialMessage", () => {
  const message: InitialMessage = {
    content: "Work on [q-12](quest:q-12)",
    senderSessionId: "leader-1",
    senderIsLeader: true,
    senderLabel: "#5 Leader",
  };

  it("injects the message as the leader's, in the thread its text names", () => {
    const injectUserMessage = vi.fn(() => "sent" as const);
    expect(deliverInitialMessage({ wsBridge: { injectUserMessage } }, "worker-1", message)).toEqual({
      delivery: "sent",
    });
    expect(injectUserMessage).toHaveBeenCalledWith(
      "worker-1",
      message.content,
      { sessionId: "leader-1", sessionLabel: "#5 Leader" },
      undefined,
      expect.objectContaining({ threadKey: "q-12", questId: "q-12" }),
      { autoPauseSourceKind: "manual" },
    );
  });

  it("tracks a message waiting for the new session to start, and tells the leader if it never arrives", async () => {
    // The worker is still starting when the message is queued. If it stops and
    // nothing relaunches it, the leader hears through a herd event even when
    // the spawn command that asked is long gone.
    let now = 1_000;
    let probe: Awaited<ReturnType<ConstructorParameters<typeof MessageDeliveryTracker>[0]["probe"]>> = {
      kind: "waiting",
      reason: "the session is starting",
      wait: "starting",
    };
    const notifySender = vi.fn();
    const tracker = new MessageDeliveryTracker({ probe: async () => probe, notifySender, now: () => now });
    try {
      const result = deliverInitialMessage(
        { wsBridge: { injectUserMessage: () => "queued" }, messageDeliveries: tracker },
        "worker-1",
        message,
      );
      expect(result).toMatchObject({
        delivery: "queued",
        messageDelivery: {
          targetSessionId: "worker-1",
          senderSessionId: "leader-1",
          status: "pending",
          questId: "q-12",
        },
      });

      now += 30_000;
      probe = { kind: "gone", reason: "the session was archived" };
      const settled = await tracker.status(result.messageDelivery!.id);
      expect(settled).toMatchObject({ status: "failed", reason: "the session was archived" });
      expect(notifySender).toHaveBeenCalledWith(
        expect.objectContaining({ senderSessionId: "leader-1", status: "failed" }),
      );
    } finally {
      tracker.dispose();
    }
  });

  it("tells a leader whose spawn command is gone when the message arrives", async () => {
    // The spawn command was stopped (say, by its tool timeout) while the
    // worktree was being created, so nobody waits for the create answer: the
    // leader learns the new worker got its message from a herd event instead.
    let probe: Awaited<ReturnType<ConstructorParameters<typeof MessageDeliveryTracker>[0]["probe"]>> = {
      kind: "waiting",
      reason: "the session is starting",
      wait: "starting",
    };
    const notifySender = vi.fn();
    const tracker = new MessageDeliveryTracker({ probe: async () => probe, notifySender });
    const caller = new AbortController();
    caller.abort();
    try {
      const result = deliverInitialMessage(
        { wsBridge: { injectUserMessage: () => "queued" }, messageDeliveries: tracker },
        "worker-1",
        message,
        caller.signal,
      );
      expect(result.messageDelivery).toMatchObject({ status: "queued" });

      probe = { kind: "delivered" };
      expect(await tracker.status(result.messageDelivery!.id)).toMatchObject({ status: "delivered" });
      expect(notifySender).toHaveBeenCalledWith(
        expect.objectContaining({ targetSessionId: "worker-1", senderSessionId: "leader-1", status: "delivered" }),
      );
    } finally {
      tracker.dispose();
    }
  });
});
