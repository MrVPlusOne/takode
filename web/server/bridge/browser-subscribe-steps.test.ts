/**
 * Opening a big leader is sent in steps, so other work of the server runs in between. Whatever happens
 * to the session meanwhile must still reach the browser exactly once, and in an order it accepts:
 * browsers skip an event numbered below one they have seen.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserIncomingMessage } from "../session-types.js";
import {
  broadcastToBrowsers,
  handleSessionSubscribe,
  type BrowserTransportSessionLike,
} from "./browser-transport-controller.js";
import { LONG_HISTORY, WorkSteps } from "./history-first-read.js";

const user = (index: number, threadKey = "main") =>
  ({
    type: "user_message",
    id: `u-${index}`,
    content: `m ${index}`,
    timestamp: index,
    threadKey,
  }) as BrowserIncomingMessage;

function setup(eventBuffer: BrowserTransportSessionLike["eventBuffer"] = []) {
  const ws = { data: {} as Record<string, unknown>, send: vi.fn() };
  const session = {
    id: "big-leader",
    backendType: "claude",
    browserSockets: new Set(),
    messageHistory: Array.from({ length: LONG_HISTORY + 500 }, (_, index) => user(index)),
    frozenCount: 0,
    state: { permissionMode: "default", isOrchestrator: true },
    nextEventSeq: 10,
    lastAckSeq: 0,
    pendingPermissions: new Map(),
    pendingCodexInputs: [],
    pendingCodexTurns: [],
    taskHistory: [],
    eventBuffer,
    lastReadAt: 0,
    attentionReason: null,
    generationStartedAt: null,
    notifications: [],
    attentionRecords: [],
    processedClientMessageIds: [],
    processedClientMessageIdSet: new Set(),
  } as unknown as BrowserTransportSessionLike;
  const deps = {
    eventBufferLimit: 100,
    persistSession: vi.fn(),
    recordOutgoingRaw: vi.fn(),
    refreshGitInfoThenRecomputeDiff: vi.fn(),
    prefillSlashCommands: vi.fn(),
    getTreeGroupState: vi.fn(async () => null),
    getVsCodeSelectionState: vi.fn(() => null),
    getLauncherSessionInfo: vi.fn(() => ({ isOrchestrator: true, state: "connected" })),
    recoverToolStartTimesFromHistory: vi.fn(),
    finalizeRecoveredDisconnectedTerminalTools: vi.fn(),
    scheduleCodexToolResultWatchdogs: vi.fn(),
    recomputeAndBroadcastHistoryBytes: vi.fn(),
    listTimers: vi.fn(() => []),
    getBoard: vi.fn(() => []),
    getCompletedBoard: vi.fn(() => []),
    getBoardRowSessionStatuses: vi.fn(() => ({})),
    backendConnected: vi.fn(() => true),
    deriveBackendState: vi.fn(() => "connected"),
  } as any;
  session.browserSockets.add(ws);
  const sent = () => ws.send.mock.calls.map(([raw]) => JSON.parse(String(raw)));
  const subscribe = (lastSeq: number) =>
    handleSessionSubscribe(session, ws, lastSeq, 0, undefined, 1, 1, undefined, deps);
  return { ws, session, deps, sent, subscribe };
}

afterEach(() => vi.restoreAllMocks());

describe("opening a session in steps", () => {
  it("sends what happens meanwhile after the events the browser missed, each once", async () => {
    const missed = { type: "permission_cancelled", request_id: "missed" } as unknown as BrowserIncomingMessage;
    const { session, deps, sent, subscribe } = setup([{ seq: 8, message: missed as never }]);
    // Every pause between two steps lets another part of the server run.
    vi.spyOn(WorkSteps.prototype, "due", "get").mockReturnValue(true);
    let pauses = 0;
    vi.spyOn(WorkSteps.prototype, "pause").mockImplementation(async () => {
      if (++pauses !== 1) return;
      const message = user(9_999);
      session.messageHistory.push(message);
      broadcastToBrowsers(session, message, deps);
      broadcastToBrowsers(session, { type: "permission_cancelled", request_id: "now" } as never, deps);
      broadcastToBrowsers(session, { type: "status_change", status: "idle" }, deps, { skipBuffer: true });
      expect(sent()).toEqual([]);
    });

    await subscribe(5);

    expect(pauses).toBeGreaterThan(1);
    const messages = sent();
    const types = messages.map((message) => message.type);
    // The new message is in the conversation the browser got, so it is not sent a second time.
    const window = messages.find((message) => message.type === "history_window_sync");
    expect(window.messages.at(-1).id).toBe("u-9999");
    expect(types).not.toContain("user_message");
    // Missed and new events are replayed in order; the one no replay keeps follows without a number,
    // which would be below the replay's last.
    const replay = messages.find((message) => message.type === "event_replay");
    expect(replay.events.map((event: { message: { request_id: string } }) => event.message.request_id)).toEqual([
      "missed",
      "now",
    ]);
    expect(types.filter((type) => type === "permission_cancelled")).toEqual([]);
    const status = messages.find((message) => message.type === "status_change");
    expect(status).toEqual({ type: "status_change", status: "idle" });
    expect(types.indexOf("status_change")).toBeGreaterThan(types.indexOf("event_replay"));

    // Afterwards events arrive at once again.
    broadcastToBrowsers(session, { type: "status_change", status: "running" }, deps);
    expect(sent().at(-1)).toMatchObject({ type: "status_change", status: "running", seq: expect.any(Number) });
  });

  it("opens a session without pausing when that takes no time", async () => {
    vi.spyOn(WorkSteps.prototype, "due", "get").mockReturnValue(false);
    const pause = vi.spyOn(WorkSteps.prototype, "pause");
    const { sent, subscribe } = setup();
    await subscribe(0);
    expect(pause).not.toHaveBeenCalled();
    expect(sent().map((message) => message.type)).toContain("history_window_sync");
  });

  it("lets a newer list of projections stand that the browser asked for meanwhile", async () => {
    const { ws, session, deps } = setup();
    const replace = vi.fn(() => []);
    deps.replaceSyncedProjectionSubscriptions = replace;
    vi.spyOn(WorkSteps.prototype, "due", "get").mockReturnValue(true);
    const newer = [{ projection: "p", key: "new" }];
    let asked = false;
    vi.spyOn(WorkSteps.prototype, "pause").mockImplementation(async () => {
      if (asked) return;
      asked = true;
      const { handleBrowserProtocolMessage } = await import("./browser-transport-controller.js");
      await handleBrowserProtocolMessage(
        session,
        { type: "synced_projection_subscribe", subscriptions: newer } as never,
        ws,
        deps,
      );
    });
    await handleSessionSubscribe(session, ws, 0, 0, undefined, 1, 1, undefined, deps, undefined, undefined, false, [
      { projection: "p", key: "old" },
    ] as never);
    expect(replace.mock.calls.map((call: unknown[]) => call[1])).toEqual([newer]);
  });
});
