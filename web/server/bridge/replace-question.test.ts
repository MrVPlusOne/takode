import { describe, expect, it, vi } from "vitest";
import type { BrowserIncomingMessage, SessionNotification } from "../session-types.js";
import { notifyUser } from "./session-notification-controller.js";

function workerSession(notifications: SessionNotification[] = []) {
  return {
    id: "worker",
    messageHistory: [] as BrowserIncomingMessage[],
    notifications,
    notificationCounter: notifications.length,
    state: { model: "test" },
    pendingPermissions: new Map(),
    attentionReason: null,
  };
}

function heldQuestion(overrides: Partial<SessionNotification> = {}): SessionNotification {
  return {
    id: "n-1",
    category: "needs-input",
    summary: "Layout A or B?",
    questionOnly: true,
    suggestedAnswers: ["A", "B"],
    defaultAnswer: "A",
    timestamp: Date.now() - 60_000,
    proceedAt: Date.now() + 29 * 60_000,
    proceedHeldAt: Date.now() - 1_000,
    proceedHeldBy: "user",
    messageId: null,
    done: false,
    ...overrides,
  };
}

function herdedDeps() {
  const emitTakodeEvent = vi.fn();
  return { emitTakodeEvent, deps: { isHerdedWorkerSession: () => true, persistSession: vi.fn(), emitTakodeEvent } };
}

// A worker's question reaches its leader as a herd event that says when the worker goes ahead; a
// replacement must not announce a go-ahead the user already stopped or that already happened.
describe("notifyUser with a replaced question", () => {
  it("starts a replacement of a held question held, without announcing a go-ahead", () => {
    const old = heldQuestion();
    const session = workerSession([old]);
    const { emitTakodeEvent, deps } = herdedDeps();

    const result = notifyUser(session, "needs-input", "Layout B, then?", deps, {
      suggestedAnswers: ["Yes", "No"],
      defaultAnswer: "Yes",
      replacing: old,
    });

    const created = session.notifications.find((n) => n.id === result.notificationId)!;
    expect(created).toMatchObject({ replaces: "n-1", proceedHeldAt: old.proceedHeldAt, proceedHeldBy: "user" });
    const payload = emitTakodeEvent.mock.calls[0]![2] as Record<string, unknown>;
    expect(payload.defaultAnswer).toBe("Yes");
    expect(payload).not.toHaveProperty("proceedAt");
  });

  it("does not announce a second go-ahead for a replacement of a question that already went ahead", () => {
    const old = heldQuestion({ proceedHeldAt: undefined, proceedHeldBy: undefined, proceededAt: Date.now() });
    const session = workerSession([old]);
    const { emitTakodeEvent, deps } = herdedDeps();

    notifyUser(session, "needs-input", "Layout B, then?", deps, {
      suggestedAnswers: ["Yes", "No"],
      defaultAnswer: "Yes",
      replacing: old,
    });

    expect(emitTakodeEvent.mock.calls[0]![2]).not.toHaveProperty("proceedAt");
  });
});

// An exact retry within a few minutes reuses the open question; asking for another wait is a new
// question, so the new delay applies instead of the old deadline.
describe("notifyUser retry of a question with a default", () => {
  it("reuses an exact retry but not one that changes only the wait", () => {
    const session = workerSession();
    const deps = { persistSession: vi.fn() };
    const ask = (proceedAfterMs?: number) =>
      notifyUser(session, "needs-input", "Layout A or B?", deps, {
        suggestedAnswers: ["A", "B"],
        defaultAnswer: "A",
        ...(proceedAfterMs !== undefined ? { proceedAfterMs } : {}),
      });

    const first = ask();
    expect(ask().reused).toBe(true);
    const shorter = ask(5 * 60_000);
    expect(shorter.reused).toBeUndefined();
    const created = session.notifications.find((n) => n.id === shorter.notificationId)!;
    expect(created.proceedAt! - created.timestamp).toBe(5 * 60_000);
    expect(shorter.notificationId).not.toBe(first.notificationId);
  });
});
