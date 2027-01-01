import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostLinkManager } from "./remote-host/host-link-manager.js";
import { configureRemoteMachines } from "./remote-host/session-machine.js";
import { deliverInputHeldForHost } from "./bridge/host-held-input.js";
import { SessionStore } from "./session-store.js";
import { WsBridge } from "./ws-bridge.js";

const SID = "worker-on-laptop";
const HOST = "laptop";

let tempDir: string;
let bridge: WsBridge;
let hostOnline: boolean;

/** A receipt-aware Codex adapter whose callbacks the test fires, as the real one does on app-server events. */
function makeAdapter() {
  const callbacks: Record<string, (...args: any[]) => void> = {};
  const on = (name: string) => vi.fn((cb: (...args: any[]) => void) => void (callbacks[name] = cb));
  let currentTurnId: string | null = null;
  const sent: any[] = [];
  return {
    sent,
    onBrowserMessage: on("message"),
    onSessionMeta: on("meta"),
    onDisconnect: on("disconnect"),
    onInitError: on("initError"),
    onTurnStartFailed: on("startFailed"),
    onTurnStarted: on("started"),
    onTurnSteered: on("steered"),
    onTurnSteerFailed: on("steerFailed"),
    onUserMessageRecorded: on("recorded"),
    onUserMessageReceiptObserved: on("observed"),
    sendBrowserMessage: vi.fn((msg: any) => {
      sent.push(structuredClone(msg));
      return true;
    }),
    rollbackTurns: vi.fn(async () => {}),
    isConnected: vi.fn(() => true),
    disconnect: vi.fn(async () => {}),
    getThreadId: vi.fn(() => "thread"),
    getCurrentTurnId: vi.fn(() => currentTurnId),
    starts: () => sent.filter((msg) => msg.type === "codex_start_pending"),
    startFails: () => callbacks.startFailed!(sent.filter((msg) => msg.type === "codex_start_pending").at(-1)),
    drops: () => callbacks.disconnect!(),
    /** Codex starts the newest sent input as a turn, records it and, unless `finish` is false, ends the turn. */
    runs: (turnId: string, finish = true) => {
      const start = sent.filter((msg) => msg.type === "codex_start_pending").at(-1);
      currentTurnId = turnId;
      callbacks.started!(turnId);
      callbacks.recorded!({ turnId, clientUserMessageId: start.clientUserMessageId });
      if (!finish) return;
      currentTurnId = null;
      callbacks.message!({
        type: "result",
        data: {
          type: "result",
          subtype: "success",
          is_error: false,
          result: "done",
          duration_ms: 1,
          duration_api_ms: 1,
          num_turns: 1,
          total_cost_usd: 0,
          usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
          uuid: `result-${turnId}`,
          session_id: SID,
          codex_turn_id: turnId,
          stop_reason: "completed",
        },
      });
    },
    /** The app-server is ready; `turns` is what `thread/resume` returned, or null for a fresh conversation. */
    ready: (turns: any[] | null, threadStatus = "idle") =>
      callbacks.meta!({
        cliSessionId: "thread",
        model: "gpt-test",
        cwd: "/repo",
        resumeSnapshot: turns && {
          threadId: "thread",
          threadStatus,
          turnCount: turns.length,
          turns,
          lastTurn: turns.at(-1) ?? null,
        },
      }),
  };
}

type Adapter = ReturnType<typeof makeAdapter>;

/** A turn Codex finished before the outage, and a stand-alone compaction, as `thread/resume` reports them. */
const EARLIER_TURNS = [
  {
    id: "turn-compaction",
    status: "completed",
    error: null,
    itemsView: "full",
    items: [{ type: "contextCompaction", id: "c1" }],
  },
  {
    id: "turn-before-outage",
    status: "completed",
    error: null,
    itemsView: "full",
    items: [
      { type: "userMessage", clientId: "earlier-input:0", content: [{ type: "text", text: "earlier" }] },
      { type: "agentMessage", id: "a1", text: "Earlier work is done.", phase: "final_answer" },
    ],
  },
];

async function settle() {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

function attach(): Adapter {
  const adapter = makeAdapter();
  bridge.attachCodexAdapter(SID, adapter as any);
  return adapter;
}

async function newBridge() {
  bridge = new WsBridge();
  bridge.store = new SessionStore(tempDir);
  (bridge as any).launcher = {
    getSession: () => ({ sessionId: SID, cliSessionId: "thread", hostId: HOST, backendType: "codex" }),
    setCLISessionId: vi.fn(),
    touchActivity: vi.fn(),
    touchUserMessage: vi.fn(),
    setLastUserMessageAt: vi.fn(),
  };
  bridge.onCLIRelaunchNeeded = vi.fn();
}

/** The server restarts while the laptop is away: only what was saved survives. */
async function restartServer() {
  bridge.persistSessionById(SID);
  await bridge.store!.flushAll();
  await newBridge();
  await bridge.restoreFromDisk();
}

async function tell(content: string) {
  bridge.injectUserMessage(SID, content, { sessionId: "leader", sessionLabel: "Leader" });
  await settle();
}

const session = () => bridge.getSession(SID)!;
/** What Codex was sent, in order, one text per turn start. */
const startedWith = (adapter: Adapter) =>
  adapter.starts().map((msg) => msg.inputs.map((input: any) => input.content).join("\n"));

beforeEach(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "codex-host-return-"));
  hostOnline = true;
  configureRemoteMachines({
    status: () => ({ online: hostOnline }),
    startBlocker: () => (hostOnline ? null : "is offline"),
  } as unknown as HostLinkManager);
  await newBridge();
});

afterEach(async () => {
  await bridge.store!.flushAll();
  configureRemoteMachines(null);
  rmSync(tempDir, { recursive: true, force: true });
});

/** The laptop vanishes with a message on its way: neither it nor the follow-up check Takode sends reaches Codex. */
async function loseMessageAndFollowUp() {
  const first = attach();
  session().state.host_id = HOST;
  first.ready(null);
  await settle();
  await tell("read the click rates before the covers change");
  first.startFails();
  await settle();
  first.startFails();
  await settle();
  return first;
}

describe("Codex session whose machine was away", () => {
  it("handles everything that waited once the machine is back after a server restart", async () => {
    // January 1 incident: the follow-up check waited for the recovery it belonged
    // to, so it and every later message stayed queued on an idle session.
    await loseMessageAndFollowUp();
    await tell("daily numbers");
    await restartServer();
    await tell("covers can go ahead");

    const back = attach();
    back.ready(EARLIER_TURNS);
    await settle();

    // Codex's complete record proves the check never arrived, so it goes out once more.
    expect(startedWith(back)).toEqual([expect.stringContaining("verification-first continuation")]);
    back.runs("turn-check");
    await settle();
    expect(startedWith(back).slice(1)).toEqual(["daily numbers\ncovers can go ahead"]);
    back.runs("turn-rest");
    await settle();

    expect(session().pendingCodexInputs).toEqual([]);
    expect(session().pendingCodexTurns).toEqual([]);
    expect(session().state.codex_turn_recovery ?? null).toBeNull();
    expect(back.starts()).toHaveLength(2);
  });

  it("releases a session the previous build had already left waiting for itself", async () => {
    // That build saved its guess for the missing decision; the record Codex resumes with replaces it.
    await loseMessageAndFollowUp();
    await tell("daily numbers");
    session().pendingCodexTurns[0]!.terminalHistoryReconciliation = {
      presence: "unknown",
      reason: "invalid_restored_terminal_reconciliation",
      action: "continue",
      continuationMode: "verify_then_continue",
      classifiedAt: 1,
    };
    await restartServer();

    const back = attach();
    back.ready(EARLIER_TURNS);
    await settle();
    back.runs("turn-check");
    await settle();

    expect(startedWith(back)).toEqual([expect.stringContaining("verification-first continuation"), "daily numbers"]);
  });

  it("repeats the follow-up check when only the machine came back, without a server restart", async () => {
    await loseMessageAndFollowUp();
    await tell("daily numbers");

    const back = attach();
    back.ready(EARLIER_TURNS);
    await settle();
    back.runs("turn-check");
    await settle();

    expect(startedWith(back)).toEqual([expect.stringContaining("verification-first continuation"), "daily numbers"]);
  });

  it.each([
    ["an incomplete record", [{ ...EARLIER_TURNS[1]!, itemsView: "summary" }]],
    [
      "work whose input the record does not show",
      [{ ...EARLIER_TURNS[1]!, items: [{ type: "commandExecution", id: "x" }] }],
    ],
    ["a new conversation in place of the lost one", null],
  ])("says the follow-up check is unresolved and goes on, given %s", async (_label, turns) => {
    // Nothing proves that the check never ran, so repeating it could repeat its work.
    await loseMessageAndFollowUp();
    await tell("daily numbers");
    await restartServer();

    const back = attach();
    back.ready(turns);
    await settle();

    expect(startedWith(back)).toEqual(["daily numbers"]);
    expect(session().state.codex_turn_recovery).toMatchObject({ status: "action_required" });
    expect(
      session().messageHistory.filter((entry) => entry.type === "user_message" && entry.codexTurnRecoveryId != null),
    ).toHaveLength(1);
  });

  it("goes on after a follow-up check that Codex ended with an error no retry can fix", async () => {
    const first = await loseMessageAndFollowUp();
    await tell("daily numbers");
    first.drops();
    const second = attach();
    second.ready(EARLIER_TURNS);
    await settle();
    second.runs("turn-check", false);
    second.drops();

    const check = second.starts().at(-1);
    const back = attach();
    back.ready([
      ...EARLIER_TURNS,
      {
        id: "turn-check",
        status: "failed",
        error: "HTTP 401 Unauthorized",
        itemsView: "full",
        items: [{ type: "userMessage", clientId: check.clientUserMessageId, content: [] }],
      },
    ]);
    await settle();

    expect(startedWith(back)).toEqual(["daily numbers"]);
    expect(session().state.codex_turn_recovery).toMatchObject({ status: "action_required" });
  });

  it("sends the original message again when Codex's record proves it never arrived", async () => {
    // The machine vanished before Codex acknowledged the message, and the process with it.
    const first = attach();
    session().state.host_id = HOST;
    first.ready(EARLIER_TURNS);
    await settle();
    await tell("read the click rates");
    first.drops();

    const back = attach();
    back.ready(EARLIER_TURNS);
    await settle();
    expect(startedWith(back)).toEqual(["read the click rates"]);
    expect(back.starts()[0].clientUserMessageId).not.toBe(first.starts()[0].clientUserMessageId);

    // Lost a second time, it is followed up instead of waiting forever.
    back.drops();
    const again = attach();
    again.ready(EARLIER_TURNS);
    await settle();
    expect(startedWith(again)).toEqual([expect.stringContaining("verification-first continuation")]);
  });

  it("holds messages while the machine is known to be offline and sends them once when it is back", async () => {
    const adapter = attach();
    session().state.host_id = HOST;
    adapter.ready(EARLIER_TURNS);
    await settle();

    hostOnline = false;
    await tell("daily numbers");
    await tell("covers can go ahead");
    expect(adapter.starts()).toEqual([]);
    expect(session().isGenerating).toBe(false);

    // The laptop only slept, so the same Codex process takes them.
    hostOnline = true;
    deliverInputHeldForHost(session(), bridge.getCodexRecoveryOrchestratorDeps());
    await settle();
    expect(startedWith(adapter)).toEqual(["daily numbers\ncovers can go ahead"]);
    adapter.runs("turn-held");
    deliverInputHeldForHost(session(), bridge.getCodexRecoveryOrchestratorDeps());
    await settle();
    expect(adapter.starts()).toHaveLength(1);
    expect(session().pendingCodexInputs).toEqual([]);
  });

  it("adds held messages to the turn that went on while the machine was offline", async () => {
    const adapter = attach();
    session().state.host_id = HOST;
    adapter.ready(EARLIER_TURNS);
    await settle();
    await tell("long job");
    adapter.runs("turn-long", false);

    hostOnline = false;
    await tell("also check the titles");
    const steers = () => adapter.sent.filter((msg) => msg.type === "codex_steer_pending");
    expect(steers()).toEqual([]);

    hostOnline = true;
    deliverInputHeldForHost(session(), bridge.getCodexRecoveryOrchestratorDeps());
    await settle();
    expect(steers().map((msg) => msg.inputs.map((input: any) => input.content))).toEqual([["also check the titles"]]);
    expect(adapter.starts()).toHaveLength(1);
  });

  it("keeps the message under recovery when another waiting message is cancelled", async () => {
    // Cancelling used to throw away whatever waited in front of the cancelled message.
    await loseMessageAndFollowUp();
    await tell("daily numbers");
    await tell("covers can go ahead");
    const covers = session().pendingCodexInputs.find((input) => input.content === "covers can go ahead")!;
    await bridge.handleBrowserMessage(
      { data: { kind: "browser", sessionId: SID }, send: vi.fn(), close: vi.fn(), readyState: 1 } as any,
      JSON.stringify({ type: "cancel_pending_codex_input", id: covers.id }),
    );
    await settle();

    const back = attach();
    back.ready(EARLIER_TURNS);
    await settle();
    back.runs("turn-check");
    await settle();
    expect(startedWith(back)).toEqual([expect.stringContaining("verification-first continuation"), "daily numbers"]);
  });
});
