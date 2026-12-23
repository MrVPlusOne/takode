import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockExecSync = vi.hoisted(() => vi.fn());
const mockExec = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ execSync: mockExecSync, exec: mockExec }));

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLAUDE_SAFEGUARD_SOURCE } from "../shared/claude-safeguard-fallback.js";
import { SAFEGUARD_RETURN_TURNS, safeguardFallbackModel } from "./bridge/claude-safeguard-fallback.js";
import { recordClaudeModelCatalog } from "./claude-model-catalog.js";
import { createClaudeSdkTestBackend } from "./claude-sdk-test-helpers.js";
import { SessionStore } from "./session-store.js";
import { WsBridge } from "./ws-bridge.js";

// Opus 5.6's safeguards stopped a leader's request about pretraining data, and then every later turn
// of that conversation, whatever it was about, day and night. Takode continues such a turn on the
// model Anthropic permits as a fallback and later returns to the session's own model by itself.
// The messages below are what Claude Code 2.1.311 (no fallback of its own for Opus 5.6) and 2.1.356
// (switches by itself) really sent, shortened.

const REFUSED_TEXT = "API Error: Opus 5's safeguards flagged this message (https://www.anthropic.com/legal/aup).";
let uuid = 0;
const line = (message: object) => JSON.stringify({ session_id: "cli-s1", uuid: `u-${++uuid}`, ...message });

const noFallback = (category: string | null, model = "claude-opus-5.6") =>
  line({
    type: "system",
    subtype: "model_refusal_no_fallback",
    original_model: model,
    api_refusal_category: category,
    content: "",
  });
const refusedAssistant = () =>
  line({
    type: "assistant",
    parent_tool_use_id: null,
    error: "invalid_request",
    message: {
      id: `msg-${uuid}`,
      type: "message",
      model: "<synthetic>",
      role: "assistant",
      stop_reason: "refusal",
      content: [{ type: "text", text: REFUSED_TEXT }],
      usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    },
  });
const result = (overrides: object = {}) =>
  line({
    type: "result",
    subtype: "success",
    is_error: false,
    result: "done",
    stop_reason: "end_turn",
    duration_ms: 10,
    duration_api_ms: 10,
    num_turns: 1,
    total_cost_usd: 0,
    ...overrides,
  });
const answer = (model: string, text = "The fix looks right.", error?: string) =>
  line({
    type: "assistant",
    parent_tool_use_id: null,
    ...(error ? { error } : {}),
    message: {
      id: `msg-${uuid}`,
      type: "message",
      model,
      role: "assistant",
      stop_reason: error ? "stop_sequence" : null,
      content: [{ type: "text", text }],
      usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    },
  });
const refusedResult = () =>
  result({ is_error: true, result: REFUSED_TEXT, stop_reason: "refusal", terminal_reason: "api_error" });

let bridge: WsBridge;
let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "claude-sdk-safeguard-test-"));
  bridge = new WsBridge();
  bridge.store = new SessionStore(tempDir);
  bridge.onCLIRelaunchNeeded = vi.fn();
  // The Copilot launcher's menu: no Opus 5.
  recordClaudeModelCatalog([
    { value: "opus", resolvedModel: "claude-opus-5.6" },
    { value: "claude-opus-5.5", resolvedModel: "claude-opus-5.5" },
    { value: "sonnet", resolvedModel: "claude-sonnet-5.5" },
  ]);
});

afterEach(async () => {
  await bridge.store!.flushAll();
  rmSync(tempDir, { recursive: true, force: true });
});

function startSession({ leader = false } = {}) {
  const launchInfo = { model: "claude-opus-5.6", isOrchestrator: leader };
  bridge.launcher = { getSession: () => launchInfo, touchActivity: vi.fn(), touchUserMessage: vi.fn() } as any;
  const session = bridge.getOrCreateSession("s1", "claude-sdk");
  session.state.model = "claude-opus-5.6";
  const backend = createClaudeSdkTestBackend("s1").attach(bridge);
  vi.spyOn(bridge as any, "broadcastToBrowsers").mockImplementation(() => {});
  return { session, backend, launchInfo };
}

type Started = ReturnType<typeof startSession>;

function ask(text: string, backend: Started["backend"]) {
  bridge.injectUserMessage("s1", text);
  backend.clearSent();
}

/** Claude Code refuses the current turn; resolves once the model switch was answered. */
async function refuse(backend: Started["backend"], category: string | null = "frontier_llm", model?: string) {
  backend.message(noFallback(category, model));
  backend.message(refusedAssistant());
  backend.message(refusedResult());
  await new Promise((resolve) => setTimeout(resolve, 0));
}

const notices = (session: Started["session"]) =>
  session.messageHistory.filter(
    (m) => m.type === "user_message" && m.agentSource?.sessionId === CLAUDE_SAFEGUARD_SOURCE.sessionId,
  );

describe("Claude turns stopped by the model's safeguards", () => {
  it("continues the turn on the fallback model with one notice and no error", async () => {
    const { session, backend, launchInfo } = startSession();
    ask("check the pretraining fix", backend);
    await refuse(backend);

    expect(backend.query.setModel).toHaveBeenCalledWith("claude-opus-5.5");
    expect(session.isGenerating).toBe(true);
    // A relaunch in between stays on the model that answers.
    expect(launchInfo.model).toBe("claude-opus-5.5");
    expect(session.state.model).toBe("claude-opus-5.5");
    expect(notices(session)).toHaveLength(1);
    expect(backend.promptTexts().at(-1)).toContain("This session continues on Opus 5.5 and returns to Opus 5.6");
    expect(JSON.stringify(session.messageHistory)).not.toContain("safeguards flagged this message");

    backend.message(result());
    expect(session.isGenerating).toBe(false);
  });

  it("returns to the chosen model after a few turns, and waits twice as long when that is refused too", async () => {
    const { session, backend } = startSession();
    ask("check the pretraining fix", backend);
    await refuse(backend);
    backend.message(result());
    const turn = (text: string) => {
      ask(text, backend);
      backend.message(result());
    };
    for (let i = 2; i < SAFEGUARD_RETURN_TURNS; i++) turn(`other work ${i}`);
    expect(backend.query.setModel).not.toHaveBeenCalled();
    turn("other work");
    expect(backend.query.setModel).toHaveBeenCalledWith("claude-opus-5.6");
    await vi.waitFor(() => expect(session.state.model).toBe("claude-opus-5.6"));

    // The topic is still open: the turn continues on the fallback again.
    ask("more on the pretraining fix", backend);
    await refuse(backend);
    expect(session.state.claude_safeguard_fallback).toEqual({
      chosenModel: "claude-opus-5.6",
      wait: SAFEGUARD_RETURN_TURNS * 2,
      turnsLeft: SAFEGUARD_RETURN_TURNS * 2,
    });
    backend.message(result());
    for (let i = 1; i < SAFEGUARD_RETURN_TURNS * 2; i++) turn(`later work ${i}`);
    expect(backend.query.setModel).toHaveBeenCalledWith("claude-opus-5.6");
    // Once the chosen model held as long as the wait was, the next refusal starts over.
    for (let i = 0; i < SAFEGUARD_RETURN_TURNS * 2; i++) turn(`settled ${i}`);
    expect(session.state.claude_safeguard_fallback).toBeNull();
  });

  it("follows a switch Claude Code made itself, without sending anything to the model", () => {
    const { session, backend, launchInfo } = startSession();
    ask("check the pretraining fix", backend);
    const switched = { type: "system", subtype: "model_refusal_fallback", trigger: "refusal", direction: "retry" };
    const models = { original_model: "claude-opus-5.6", fallback_model: "claude-opus-5-5" };
    // A sub-agent's request fell back: the session's own model stays.
    backend.message(line({ ...switched, ...models, scope: "local", api_refusal_category: "frontier_llm" }));
    expect(session.state.model).toBe("claude-opus-5.6");

    backend.message(line({ ...switched, ...models, scope: "session", api_refusal_category: "frontier_llm" }));
    // Nothing is announced before the model answers: it may be a retired one.
    expect(notices(session)).toHaveLength(0);
    backend.message(answer("claude-opus-5-5"));
    expect(session.state.model).toBe("claude-opus-5.5");
    expect(launchInfo.model).toBe("claude-opus-5.5");
    expect(notices(session)).toHaveLength(1);
    expect(backend.promptTexts()).toEqual([]);
    expect(session.state.claude_safeguard_fallback?.chosenModel).toBe("claude-opus-5.6");
  });

  // Copilot's answer for a model it no longer serves.
  const RETIRED =
    'API Error: 400 The requested model "claude-opus-4.8" has been deprecated and is no longer available.';
  const failRetired = (backend: Started["backend"]) => {
    backend.message(answer("<synthetic>", RETIRED, "unknown"));
    backend.message(result({ is_error: true, result: RETIRED, stop_reason: "stop_sequence", api_error_status: 400 }));
  };
  /** Claude Code 2.1.311 knows Opus 5.6 as Opus 5, whose `cyber` refusals it gives to Opus 4.8. */
  const switchedToRetired = (original: string) =>
    line({
      type: "system",
      subtype: "model_refusal_fallback",
      trigger: "refusal",
      direction: "retry",
      scope: "session",
      original_model: original,
      fallback_model: "claude-opus-4-8",
      api_refusal_category: "cyber",
    });

  it("gives the turn to the next permitted model when the one Claude Code picked is retired", async () => {
    const { session, backend, launchInfo } = startSession();
    ask("look at the security alerts", backend);
    backend.message(switchedToRetired("claude-opus-5.6"));
    failRetired(backend);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(backend.query.setModel).toHaveBeenCalledWith("claude-opus-5.5");
    expect(session.isGenerating).toBe(true);
    expect(session.state.model).toBe("claude-opus-5.5");
    expect(launchInfo.model).toBe("claude-opus-5.5");
    expect(notices(session)).toHaveLength(1);
    expect(backend.promptTexts().at(-1)).toContain("continues on Opus 5.5 and returns to Opus 5.6");
    // The retired model shows nowhere, neither as the model nor as an error.
    expect(JSON.stringify(session.messageHistory)).not.toMatch(/4\.8|4-8/);
  });

  it("ends calmly on the model it ran when every permitted one is retired, and still returns later", async () => {
    // Opus 5.5 took over and refuses as well; below it Copilot serves nothing Anthropic permits.
    const { session, backend, launchInfo } = startSession({ leader: true });
    ask("look at the security alerts", backend);
    await refuse(backend, "cyber");
    backend.clearSent();
    backend.message(switchedToRetired("claude-opus-5.5"));
    failRetired(backend);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(session.isGenerating).toBe(false);
    expect((session.messageHistory.at(-1) as any).data.result).toContain("Opus 5.5's safeguards stopped this request");
    expect(JSON.stringify(session.messageHistory)).not.toContain("deprecated");
    // Claude Code is taken off the retired model, or every later message would fail.
    expect(backend.query.setModel).toHaveBeenCalledWith("claude-opus-5.5");
    expect(launchInfo.model).toBe("claude-opus-5.5");
    expect(session.state.claude_safeguard_fallback?.chosenModel).toBe("claude-opus-5.6");
    // No answer reminder is sent into it.
    expect(backend.promptTexts()).toEqual([]);
  });

  it("keeps a fallback that answered when a later request of the turn fails", () => {
    const { session, backend } = startSession();
    ask("look at the security alerts", backend);
    backend.message(switchedToRetired("claude-opus-5.6"));
    backend.message(answer("claude-opus-4-8"));
    backend.message(result({ is_error: true, result: "API Error: 400 prompt is too long", api_error_status: 400 }));
    expect(session.isGenerating).toBe(false);
    expect((session.messageHistory.at(-1) as any).data.result).toContain("prompt is too long");
    expect(backend.query.setModel).not.toHaveBeenCalled();
  });

  it("ends the turn with one plain error when no permitted model is available, and sends no reminder into it", async () => {
    // Opus 5.5 refuses and the account has no Opus 5: another turn, such as an answer reminder's,
    // would be stopped the same way.
    const { session, backend } = startSession({ leader: true });
    session.state.model = "claude-opus-5.5";
    ask("design the assay", backend);
    await refuse(backend, "bio", "claude-opus-5.5");

    expect(backend.query.setModel).not.toHaveBeenCalled();
    expect(session.isGenerating).toBe(false);
    expect(backend.promptTexts()).toEqual([]);
    const errors = session.messageHistory.filter((m) => JSON.stringify(m).includes("safeguards"));
    expect(errors).toHaveLength(1);
    expect((errors[0] as any).data.result).toContain("Choose another model for this session");
  });

  it("ends the turn when Claude Code can't run the fallback, and keeps the user's own model choice", async () => {
    const { session, backend } = startSession();
    ask("check the pretraining fix", backend);
    backend.query.setModel.mockRejectedValueOnce(new Error("restricted"));
    await refuse(backend);
    expect(session.isGenerating).toBe(false);
    expect((session.messageHistory.at(-1) as any).data.result).toContain("Opus 5.6's safeguards stopped this request");

    // Choosing a model by hand ends the automatic return.
    ask("again", backend);
    await refuse(backend);
    expect(session.state.claude_safeguard_fallback).toBeTruthy();
    await bridge.setSessionModel("s1", "claude-sonnet-5.5");
    expect(session.state.claude_safeguard_fallback).toBeNull();
  });

  it("does not continue a stopped turn the user interrupted meanwhile", async () => {
    const { session, backend } = startSession();
    ask("check the pretraining fix", backend);
    let accept = () => {};
    backend.query.setModel.mockImplementationOnce(() => new Promise<void>((resolve) => (accept = resolve)));
    await refuse(backend);
    await bridge.interruptSession("s1", "user");
    backend.message(result({ subtype: "error_during_execution", is_error: true }));
    expect(session.isGenerating).toBe(false);
    accept();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(notices(session)).toHaveLength(0);
  });
});

describe("safeguardFallbackModel", () => {
  it("picks the nearest model Anthropic permits that the account offers", () => {
    expect(safeguardFallbackModel("claude-opus-5.6", "frontier_llm")).toBe("claude-opus-5.5");
    expect(safeguardFallbackModel("claude-opus-5-6[1m]", null)).toBe("claude-opus-5.5");
    expect(safeguardFallbackModel("claude-opus-5.5", "bio")).toBeNull();
    // Anthropic never retries these on another model.
    expect(safeguardFallbackModel("claude-opus-5.6", "general_harms")).toBeNull();
    expect(safeguardFallbackModel("claude-opus-5.6", "reasoning_extraction")).toBeNull();
  });
});
