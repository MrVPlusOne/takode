import { describe, it, expect, vi } from "vitest";
import { handleBrowserIngressMessage, type BrowserTransportSessionLike } from "./browser-transport-controller.js";
import { makeInjectDeps, makeSession } from "./browser-transport-controller.test-fixtures.js";

describe("user message routing failures", () => {
  it.each([
    ["direct", undefined],
    ["queued", Promise.resolve()],
  ])("returns terminal rejection for %s routing failures", async (_label, priorRoute) => {
    // Both immediate and serialized callback failures are swallowed for ordinary browser callers but explicit to drain.
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const deps = makeInjectDeps({
      getRouteChain: vi.fn(() => priorRoute),
      routeBrowserMessage: vi.fn(async () => {
        throw new Error("route rejected");
      }),
    });

    const result = await handleBrowserIngressMessage(
      makeSession({ backendType: "codex" }),
      {
        type: "user_message",
        content: "rejected event",
        autoPauseRecoveries: [{ summaryId: "summary-1", groupId: "rejected-group" }],
      },
      undefined,
      deps,
    );

    expect(result).toMatchObject({ status: "terminal_rejected", reason: "routing_error" });
    expect(result).toHaveProperty("unownedRecoveryLinks", [{ summaryId: "summary-1", groupId: "rejected-group" }]);
    expect(deps.broadcastError).toHaveBeenCalledWith(expect.anything(), "Failed to process message. Please retry.");
    errorSpy.mockRestore();
  });

  it("tells the sending browser its user message was rejected, so it doesn't stay at Sending", async () => {
    // The browser keeps a pending copy (client_msg_id) or has already cleared the composer; a bare
    // error banner left the copy at "Sending..." forever, or lost the text.
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const deps = makeInjectDeps({
      routeBrowserMessage: vi.fn(async () => {
        throw new Error("Each annotation needs a unique ID");
      }),
    });
    const ws = { data: {}, send: vi.fn() };

    await handleBrowserIngressMessage(
      makeSession({ backendType: "claude" }),
      { type: "user_message", content: "How is that enforced?", client_msg_id: "pending-7" },
      ws as never,
      deps,
    );

    const sent = ws.send.mock.calls.map(([json]) => JSON.parse(json as string));
    expect(sent).toContainEqual({
      type: "user_message_rejected",
      client_msg_id: "pending-7",
      content: "How is that enforced?",
      message: "The server couldn't accept this message",
    });
    expect(deps.broadcastError).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("accepts Retry of a rejected user message, which comes with the same client_msg_id", async () => {
    // The id was taken as processed before routing failed, so Retry was dropped as a copy of a
    // delivered message and the browser's pending copy said "Sending..." forever.
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const routeBrowserMessage = vi.fn(async (): Promise<void> => {
      throw new Error("Each annotation needs a unique ID");
    });
    const deps = makeInjectDeps({ routeBrowserMessage, idempotentMessageTypes: new Set(["user_message"]) });
    const session = makeSession({ backendType: "claude" });
    const message = { type: "user_message" as const, content: "How is that enforced?", client_msg_id: "pending-7" };
    const ws = { data: {}, send: vi.fn() };

    await handleBrowserIngressMessage(session, message, ws as never, deps);
    expect(session.processedClientMessageIdSet.has("pending-7")).toBe(false);
    expect(session.processedClientMessageIds).toEqual([]);

    routeBrowserMessage.mockImplementation(async () => {});
    await handleBrowserIngressMessage(session, message, ws as never, deps);
    expect(routeBrowserMessage).toHaveBeenCalledTimes(2);
    // Once through, a later copy is dropped.
    await handleBrowserIngressMessage(session, message, ws as never, deps);
    expect(routeBrowserMessage).toHaveBeenCalledTimes(2);
    errorSpy.mockRestore();
  });

  it("tells the sending browser an image message failed, so its pending copy doesn't stay at Sending", async () => {
    const deps = makeInjectDeps({
      routeBrowserMessage: vi.fn(async () => {
        throw new Error("ENOENT");
      }),
    });
    const ws = { data: {}, send: vi.fn() };

    await handleBrowserIngressMessage(
      makeSession({ backendType: "claude" }),
      {
        type: "user_message",
        content: "See this",
        imageRefs: [{ imageId: "img-1", media_type: "image/png" }],
        client_msg_id: "pending-8",
      },
      ws as never,
      deps,
    );

    expect(deps.notifyImageSendFailure).toHaveBeenCalled();
    expect(ws.send.mock.calls.map(([json]) => JSON.parse(json as string))).toContainEqual(
      expect.objectContaining({ type: "user_message_rejected", client_msg_id: "pending-8" }),
    );
  });

  it("preserves pending ownership when a route throws after admitting the released group", async () => {
    // A late route exception must not overwrite an already durable pending owner with a false failed receipt.
    const link = { summaryId: "summary-1", groupId: "accepted-before-error" };
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const deps = makeInjectDeps({
      routeBrowserMessage: vi.fn((target: BrowserTransportSessionLike) => {
        target.pendingCodexInputs.push({ id: "pending-before-error", autoPauseRecoveries: [link] } as any);
        throw new Error("late route error");
      }),
    });

    const result = await handleBrowserIngressMessage(
      makeSession({ backendType: "codex" }),
      { type: "user_message", content: "accepted event", autoPauseRecoveries: [link] },
      undefined,
      deps,
    );

    expect(result).toEqual({ status: "accepted_pending_delivery" });
    expect(deps.broadcastError).toHaveBeenCalledWith(expect.anything(), "Failed to process message. Please retry.");
    errorSpy.mockRestore();
  });
});
