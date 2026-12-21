/**
 * Tests for a worker's question held for the end of the turn that asked it: it waits up to
 * QUESTION_FOLD_MS, so the question and that turn's end wake the leader once instead of twice.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { HerdEventDispatcher } from "./herd-event-dispatcher.js";
import { createMocks, makeEvent, triggerEvent } from "./herd-event-dispatcher.test-helpers.js";
import { QUESTION_FOLD_MS } from "./herd-quiet-turns.js";
import { serverWorkAdmission } from "./server-work-admission.js";
import type { TakodeEvent } from "./session-types.js";

function question(id: number): TakodeEvent {
  return makeEvent({
    id,
    event: "notification_needs_input",
    data: { summary: "Which opening should the page use?", notificationId: "n-1", questId: "q-101" },
  } as Partial<TakodeEvent>);
}

function setup(options: { workerGenerating?: boolean } = {}) {
  const { bridge, launcher } = createMocks();
  vi.mocked(bridge.isSessionIdle).mockReturnValue(true);
  vi.mocked(launcher.getSession!).mockReturnValue({ claimedQuestId: "q-101" });
  vi.mocked(bridge.getSession).mockImplementation((sessionId) =>
    sessionId === "worker-1"
      ? ({ messageHistory: [], isGenerating: options.workerGenerating ?? false } as unknown as ReturnType<
          typeof bridge.getSession
        >)
      : undefined,
  );
  const dispatcher = new HerdEventDispatcher(bridge, launcher);
  dispatcher.setupForOrchestrator("orch-1");
  return { bridge, launcher, dispatcher };
}

function injected(bridge: ReturnType<typeof createMocks>["bridge"]): string[] {
  return vi.mocked(bridge.injectUserMessage).mock.calls.map((call) => call[1]);
}

describe("HerdEventDispatcher worker questions", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("delivers a question with the end of the turn that asked it, in one wake", () => {
    // Before, the question woke the leader and the turn's end, seconds later, woke it again.
    const { bridge, dispatcher } = setup({ workerGenerating: true });

    triggerEvent(question(1));
    vi.advanceTimersByTime(10_000);
    expect(bridge.injectUserMessage).not.toHaveBeenCalled();

    triggerEvent(
      makeEvent({
        id: 2,
        data: { duration_ms: 30_000, reason: "result", awaiting_decision: true, questId: "q-101" },
      } as Partial<TakodeEvent>),
    );
    vi.advanceTimersByTime(600);

    expect(injected(bridge)).toHaveLength(1);
    const content = injected(bridge)[0]!;
    expect(content).toContain("2 events from 1 session");
    expect(content.indexOf("notification_needs_input")).toBeLessThan(content.indexOf("turn_end"));
    dispatcher.destroy();
  });

  it("delivers the question alone when the turn goes on past the wait", () => {
    const { bridge, dispatcher } = setup({ workerGenerating: true });

    triggerEvent(question(1));
    vi.advanceTimersByTime(QUESTION_FOLD_MS + 600);

    expect(injected(bridge)).toHaveLength(1);
    expect(injected(bridge)[0]).toContain("notification_needs_input");
    dispatcher.destroy();
  });

  it("delivers a question at once when its worker is not in a turn", () => {
    const { bridge, dispatcher } = setup({ workerGenerating: false });

    triggerEvent(question(1));
    vi.advanceTimersByTime(600);

    expect(injected(bridge)).toHaveLength(1);
    dispatcher.destroy();
  });

  it("hands a held question to durable pending input at shutdown instead of dropping it", () => {
    const { bridge, dispatcher } = setup({ workerGenerating: true });
    triggerEvent(question(1));
    vi.advanceTimersByTime(600);
    expect(bridge.injectUserMessage).not.toHaveBeenCalled();

    vi.spyOn(serverWorkAdmission, "isStopping").mockReturnValue(true);
    dispatcher.preservePendingForShutdown();
    vi.mocked(serverWorkAdmission.isStopping).mockRestore();

    expect(injected(bridge)).toHaveLength(1);
    expect(injected(bridge)[0]).toContain("notification_needs_input");
    dispatcher.destroy();
  });
});
