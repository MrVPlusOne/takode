import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createClaudeSdkTestBackend } from "./claude-sdk-test-helpers.js";
import { SessionStore } from "./session-store.js";
import { WsBridge } from "./ws-bridge.js";

/**
 * A paused session holds everything but what the user writes: worker events, timers and other agents'
 * messages wait, while the user's own messages go through on either backend, running or not.
 */

const TIMER = { sessionId: "timer:t1", sessionLabel: "Timer t1" };

let dir: string;
let bridge: WsBridge;
let relaunch: ReturnType<typeof vi.fn>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "session-pause-"));
  bridge = new WsBridge();
  bridge.store = new SessionStore(dir);
  relaunch = vi.fn();
  bridge.onCLIRelaunchNeeded = relaunch as any;
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

function launcherInfo(info: Record<string, unknown>) {
  bridge.launcher = { touchActivity: vi.fn(), touchUserMessage: vi.fn(), getSession: vi.fn(() => info) } as any;
}

async function settle() {
  for (let pass = 0; pass < 5; pass++) await new Promise((resolve) => setTimeout(resolve, 0));
}

/** Sends what the message box sends. */
async function userWrites(sessionId: string, content: string) {
  const socket = { data: { kind: "browser", sessionId }, send: vi.fn(), close: vi.fn(), readyState: 1 } as any;
  bridge.handleBrowserMessage(
    socket,
    JSON.stringify({ type: "user_message", content, session_id: sessionId, inputSource: "composer" }),
  );
  await settle();
}

function codexAdapter() {
  let onMeta: ((meta: unknown) => void) | undefined;
  let turnId: string | null = null;
  return {
    onBrowserMessage: vi.fn(),
    onSessionMeta: vi.fn((cb) => (onMeta = cb)),
    onDisconnect: vi.fn(),
    onInitError: vi.fn(),
    onTurnStartFailed: vi.fn(),
    onTurnStarted: vi.fn(),
    onTurnSteered: vi.fn(),
    onTurnSteerFailed: vi.fn(),
    sendBrowserMessage: vi.fn((_msg: any) => true),
    isConnected: vi.fn(() => true),
    disconnect: vi.fn(async () => {}),
    getThreadId: vi.fn(() => "thread-1"),
    getCurrentTurnId: vi.fn(() => turnId),
    ready: () => onMeta?.({ cliSessionId: "thread-1", model: "gpt-5.3-codex", cwd: "/repo" }),
    runTurn: (id: string | null) => (turnId = id),
    /** The text Takode gave Codex, message by message. */
    delivered(): string[] {
      return this.sendBrowserMessage.mock.calls
        .filter(([msg]) => msg.type === "codex_start_pending" || msg.type === "codex_steer_pending")
        .flatMap(([msg]) => msg.inputs.map((input: { content: string }) => input.content));
    },
  };
}

describe("a paused session and the user's own messages", () => {
  it("Claude: takes them while running, and holds a timer until resume", async () => {
    launcherInfo({ backendType: "claude-sdk", state: "connected" });
    bridge.getOrCreateSession("s1");
    const claude = createClaudeSdkTestBackend("s1").attach(bridge);
    bridge.pauseSession("s1");

    expect(bridge.injectUserMessage("s1", "timer fired", TIMER)).toBe("paused_queued");
    await userWrites("s1", "what is the state?");
    expect(claude.promptTexts().join("\n")).toContain("what is the state?");
    expect(claude.promptTexts().join("\n")).not.toContain("timer fired");
    expect(bridge.isSessionPaused("s1")).toBe(true);

    await bridge.unpauseSession("s1");
    await settle();
    expect(claude.promptTexts().join("\n")).toContain("timer fired");
  });

  it("Claude: a pause that stops the turn takes back what other sources sent during it", async () => {
    // Claude queues prompts sent in a turn itself and starts the next one as soon as it is interrupted,
    // so a timer that fired during the turn used to start a new one right after the pause.
    launcherInfo({ backendType: "claude-sdk", state: "connected" });
    const session = bridge.getOrCreateSession("s1");
    const claude = createClaudeSdkTestBackend("s1").attach(bridge);
    const prompts = () => claude.userTurns.mock.calls.map(([prompt]) => prompt as any);
    await userWrites("s1", "start");
    bridge.injectUserMessage("s1", "timer fired", TIMER);
    await userWrites("s1", "and check the second part");
    const [start, timer, followUp] = prompts();
    const cancelAsyncMessage = vi.fn(async (uuid: string) => uuid === timer.uuid);
    (claude.adapter as any).sdkQuery.cancelAsyncMessage = cancelAsyncMessage;

    bridge.pauseSession("s1");
    await bridge.stopTurnForPause("s1");

    expect(cancelAsyncMessage.mock.calls).toEqual([[timer.uuid]]);
    expect(cancelAsyncMessage.mock.invocationCallOrder[0]).toBeLessThan(
      claude.query.interrupt.mock.invocationCallOrder[0]!,
    );
    expect(session.state.pause?.queuedMessages.map((held) => held.message.content)).toEqual(["timer fired"]);

    // The user's own follow-up still runs, and nothing after it.
    const finishTurnOf = async (prompt: { uuid: string }) => {
      claude.message(
        JSON.stringify({
          type: "result",
          subtype: "success",
          is_error: false,
          result: "",
          duration_ms: 1,
          duration_api_ms: 1,
          num_turns: 1,
          total_cost_usd: 0,
          stop_reason: null,
          usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
          uuid: crypto.randomUUID(),
          session_id: "cli",
          user_message_uuids: [prompt.uuid],
        }),
      );
      await settle();
    };
    await finishTurnOf(start);
    expect(session.isGenerating).toBe(true);
    await finishTurnOf(followUp);
    expect(session.isGenerating).toBe(false);

    await bridge.unpauseSession("s1");
    await settle();
    expect(prompts()).toHaveLength(4);
    expect(claude.promptTexts().at(-1)).toContain("timer fired");
  });

  it.each([
    "claude-sdk",
    "codex",
  ] as const)("%s: starts a stopped session for them, and for nothing else", async (backendType) => {
    launcherInfo({ backendType, state: "exited" });
    const session = bridge.getOrCreateSession("s1", backendType);
    session.state.backend_state = "disconnected";
    bridge.pauseSession("s1");

    bridge.injectUserMessage("s1", "timer fired", TIMER);
    await settle();
    expect(relaunch).not.toHaveBeenCalled();

    await userWrites("s1", "carry on with this one");
    expect(relaunch).toHaveBeenCalledWith("s1", { forUserMessage: true });
    expect(bridge.isSessionPaused("s1")).toBe(true);
  });

  it("Codex: starts a turn for them", async () => {
    launcherInfo({ backendType: "codex", state: "connected" });
    bridge.getOrCreateSession("s1", "codex");
    const codex = codexAdapter();
    bridge.attachCodexAdapter("s1", codex as any);
    codex.ready();
    bridge.pauseSession("s1");

    bridge.injectUserMessage("s1", "timer fired", TIMER);
    await userWrites("s1", "what is the state?");
    expect(codex.delivered().join("\n")).toContain("what is the state?");
    expect(codex.delivered().join("\n")).not.toContain("timer fired");
  });

  it("Codex: leaves input that was already waiting for the turn to end until resume", async () => {
    // Worker events that arrive in a turn wait inside Codex's own queue, not in the pause's.
    launcherInfo({ backendType: "codex", state: "connected" });
    const session = bridge.getOrCreateSession("s1", "codex");
    const codex = codexAdapter();
    bridge.attachCodexAdapter("s1", codex as any);
    codex.ready();
    session.pendingCodexInputs.push({
      id: "earlier",
      content: "worker finished",
      timestamp: 1,
      cancelable: true,
      agentSource: { sessionId: "herd-events", sessionLabel: "Herd Events" },
    });
    bridge.pauseSession("s1");

    await userWrites("s1", "what is the state?");
    expect(codex.delivered().join("\n")).toContain("what is the state?");
    expect(codex.delivered().join("\n")).not.toContain("worker finished");

    // The turn the user's message started is over.
    session.pendingCodexTurns = [];
    session.pendingCodexInputs = session.pendingCodexInputs.filter((input) => input.id === "earlier");
    session.isGenerating = false;
    await bridge.unpauseSession("s1");
    await settle();
    expect(codex.delivered().join("\n")).toContain("worker finished");
  });
});
