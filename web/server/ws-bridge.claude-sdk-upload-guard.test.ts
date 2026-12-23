import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockExecSync = vi.hoisted(() => vi.fn());
const mockExec = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ execSync: mockExecSync, exec: mockExec }));

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compactBeforeSlowTurn, UploadSpeeds, uploadSpeeds } from "./bridge/claude-upload-guard.js";
import { buildPersistedSessionPayload } from "./bridge/session-registry-controller.js";
import { createClaudeSdkTestBackend } from "./claude-sdk-test-helpers.js";
import { SessionStore } from "./session-store.js";
import { CLAUDE_SLOW_UPLOAD_SOURCE } from "../shared/claude-slow-upload.js";
import { WsBridge } from "./ws-bridge.js";

// Claude Code resends every image in a session's context with each model
// request, and Copilot fails a request it could not read within 60 s (HTTP 408).
// A CAD session on a laptop with ~11 MB of renders sat in Claude Code's silent
// retries for 18 minutes. Takode learns each machine's upload speed from how
// long requests take to be answered, and compacts only when the next one would
// take over half of those 60 s. Requests over the 32 MiB size limit are left to
// Claude Code, which compacts on the 413 by itself.

const MB = 1024 * 1024;

/** Make this machine upload `mbPerSecond`, forgetting what earlier tests measured. */
function setSpeed(mbPerSecond: number) {
  uploadSpeeds.timedOut("local", mbPerSecond * MB * 60);
}

function toolCalls(...ids: string[]): string {
  return JSON.stringify({
    type: "assistant",
    message: {
      id: `msg-${ids.join("-")}`,
      type: "message",
      role: "assistant",
      model: "claude-opus-5.6",
      content: ids.map((id) => ({ type: "tool_use", id, name: "Read", input: { file_path: `/tmp/${id}.png` } })),
      stop_reason: "tool_use",
      usage: { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 1000 },
    },
    parent_tool_use_id: null,
    session_id: "cli-s1",
    uuid: `assistant-${ids.join("-")}`,
  });
}

/** A Read tool result carrying an image of `chars` base64 characters, as Claude Code streams it. */
function imageToolResult(id: string, chars: number, parentToolUseId: string | null = null): string {
  return JSON.stringify({
    type: "user",
    message: {
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: id,
          content: [{ type: "image", source: { type: "base64", media_type: "image/webp", data: "A".repeat(chars) } }],
        },
      ],
    },
    parent_tool_use_id: parentToolUseId,
    session_id: "cli-s1",
    uuid: `tool-result-${id}`,
  });
}

function result(uuid: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    result: "done",
    stop_reason: "end_turn",
    terminal_reason: "completed",
    duration_ms: 10,
    duration_api_ms: 10,
    num_turns: 1,
    total_cost_usd: 0,
    session_id: "cli-s1",
    uuid,
    ...extra,
  });
}

/** What Claude Code 2.1.311 reports for an interrupted turn (checked against a local fake API). */
const ABORTED = { subtype: "error_during_execution", is_error: true, terminal_reason: "aborted_streaming" };

function timedOut(attempt: number): string {
  return JSON.stringify({
    type: "system",
    subtype: "api_retry",
    attempt,
    max_retries: 15,
    retry_delay_ms: 500,
    error_status: 408,
    error: "server_error",
    session_id: "cli-s1",
    uuid: `retry-${attempt}`,
  });
}

/** What Claude Code 2.1.311 streams for `/compact`, up to its result. */
const COMPACTING = JSON.stringify({ type: "system", subtype: "status", status: "compacting", uuid: "status-1" });
const COMPACT_BOUNDARY = JSON.stringify({
  type: "system",
  subtype: "compact_boundary",
  compact_metadata: { trigger: "manual", pre_tokens: 90_000 },
  session_id: "cli-s1",
  uuid: "boundary-1",
});

let bridge: WsBridge;
let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "claude-sdk-upload-guard-test-"));
  bridge = new WsBridge();
  bridge.store = new SessionStore(tempDir);
  bridge.onCLIRelaunchNeeded = vi.fn();
});

afterEach(async () => {
  await bridge.store!.flushAll();
  rmSync(tempDir, { recursive: true, force: true });
});

function startSession() {
  const session = bridge.getOrCreateSession("s1", "claude-sdk");
  const backend = createClaudeSdkTestBackend("s1").attach(bridge);
  vi.spyOn(bridge as any, "broadcastToBrowsers").mockImplementation(() => {});
  return { session, backend };
}

type Backend = ReturnType<typeof startSession>["backend"];

/** One turn in which the agent reads an image of the given size. */
function turnReadingImage(backend: Backend, chars: number, id: string) {
  bridge.injectUserMessage("s1", `turn ${id}`);
  backend.message(toolCalls(id));
  backend.message(imageToolResult(id, chars));
  backend.message(result(`result-${id}`));
}

const sentTypes = (backend: Backend) => backend.outgoing.map((message) => message.type);

describe("Claude upload guard", () => {
  it("compacts before a turn only when its request would take too long to upload", () => {
    // 4 MB at 1 MB/s is no problem, so nothing happens, however many images there are.
    setSpeed(1);
    const { session, backend } = startSession();
    turnReadingImage(backend, 4 * MB, "a");
    backend.clearSent();
    turnReadingImage(backend, 1, "b");
    expect(backend.promptTexts()).toEqual([expect.stringContaining("turn b")]);

    // The network gets ten times slower: 40 s, over half of what Copilot allows.
    setSpeed(0.1);
    backend.clearSent();
    bridge.injectUserMessage("s1", "turn c");
    expect(backend.promptTexts()).toEqual(["/compact", expect.stringContaining("turn c")]);

    // The compaction's own result does not end the turn; the message's does.
    backend.message(COMPACTING);
    backend.message(COMPACT_BOUNDARY);
    expect(session.state.claude_context_image_chars).toBe(0);
    backend.message(result("result-compact", { result: "", num_turns: 0 }));
    expect(session.isGenerating).toBe(true);
    backend.message(result("result-c"));
    expect(session.isGenerating).toBe(false);
  });

  it("does nothing on a machine whose speed is unknown", () => {
    // Nothing measured is no reason to throw a conversation away; a request that then times out is handled below.
    setSpeed(0.1);
    const sendBrowserMessage = vi.fn(() => true);
    const session = { backendType: "claude-sdk", claudeSdkAdapter: { sendBrowserMessage } };
    const state = { claude_context_image_chars: 20 * MB };

    compactBeforeSlowTurn({ ...session, id: "s2", state: { ...state, host_id: "never-measured" } });
    expect(sendBrowserMessage).not.toHaveBeenCalled();
    compactBeforeSlowTurn({ ...session, id: "s3", state });
    expect(sendBrowserMessage).toHaveBeenCalledWith({ type: "user_message", content: "/compact" });
  });

  it("compacts in the middle of a long turn, once the step's last tool has answered, and goes on", () => {
    setSpeed(0.1);
    const { session, backend } = startSession();
    bridge.injectUserMessage("s1", "look at both renders");
    backend.message(toolCalls("a", "b"));
    backend.clearSent();

    // The other Read still runs: interrupting now would cut it off.
    backend.message(imageToolResult("a", 4 * MB));
    expect(sentTypes(backend)).toEqual([]);
    backend.message(imageToolResult("b", 10));
    expect(sentTypes(backend)).toEqual(["interrupt"]);

    // Neither the interrupted request nor the compaction ends the turn.
    backend.message(result("result-aborted", ABORTED));
    expect(backend.promptTexts()).toEqual(["/compact"]);
    backend.message(COMPACTING);
    backend.message(COMPACT_BOUNDARY);
    backend.message(result("result-compact", { result: "", num_turns: 0 }));
    expect(session.isGenerating).toBe(true);
    const notice = session.messageHistory.find(
      (m) => m.type === "user_message" && m.agentSource?.sessionId === CLAUDE_SLOW_UPLOAD_SOURCE.sessionId,
    );
    expect(notice).toBeTruthy();
    expect(backend.promptTexts().at(-1)).toContain("Continue the work");

    backend.message(result("result-done"));
    expect(session.isGenerating).toBe(false);
  });

  it("lets a turn the user stops end, even while Takode is interrupting it", () => {
    setSpeed(0.1);
    const { session, backend } = startSession();
    bridge.injectUserMessage("s1", "look at the render");
    backend.message(toolCalls("a"));
    backend.message(imageToolResult("a", 4 * MB));
    backend.clearSent();

    session.interruptedDuringTurn = true;
    backend.message(result("result-aborted", ABORTED));

    expect(session.isGenerating).toBe(false);
    expect(backend.promptTexts()).toEqual([]);
  });

  it("starts a fresh conversation after five timeouts in a row, because compacting could not be uploaded either", () => {
    setSpeed(1);
    const { session, backend } = startSession();
    const info: { cliSessionId?: string } = { cliSessionId: "cli-s1" };
    const launcher = {
      touchActivity: vi.fn(),
      getSession: () => info,
      noteRecovery: vi.fn(),
      onConversationLost: vi.fn(),
    };
    (bridge as any).launcher = launcher;
    bridge.injectUserMessage("s1", "look at the render");
    backend.message(toolCalls("a"));
    backend.message(imageToolResult("a", 10 * MB));

    // A connection that recovers in between starts the count over.
    for (const attempt of [1, 2, 3, 4]) backend.message(timedOut(attempt));
    setSpeed(1);
    backend.message(toolCalls("b"));
    for (const attempt of [1, 2, 3, 4]) backend.message(timedOut(attempt));
    expect(launcher.noteRecovery).not.toHaveBeenCalled();

    backend.message(timedOut(5));
    expect(launcher.noteRecovery).toHaveBeenCalledWith("s1", { conversationLost: "unsendable" });
    expect(launcher.onConversationLost).toHaveBeenCalledWith("s1");
    expect(info.cliSessionId).toBeUndefined();
    expect(session.claudeSdkAdapter).toBeNull();
    // The turn goes on in the new process, which hears the recovery notice first.
    expect(session.isGenerating).toBe(true);
  });

  it("leaves a conversation without images to Claude Code's own retries", () => {
    // A small request that times out means a dead connection; a fresh conversation would not help.
    const { backend } = startSession();
    const launcher = { touchActivity: vi.fn(), getSession: () => ({}), noteRecovery: vi.fn() };
    (bridge as any).launcher = launcher;
    bridge.injectUserMessage("s1", "hello");
    for (let attempt = 1; attempt <= 8; attempt++) backend.message(timedOut(attempt));

    expect(launcher.noteRecovery).not.toHaveBeenCalled();
  });

  it("learns the speed from how long a turn's first request took to be answered", () => {
    setSpeed(1);
    const { backend } = startSession();
    turnReadingImage(backend, 10 * MB, "a");
    // Five turns whose request took 50 s to be answered replace the fast sample.
    for (let turn = 1; turn <= 5; turn++) {
      bridge.injectUserMessage("s1", `slow turn ${turn}`);
      backend.message(toolCalls(`t${turn}`));
      backend.message(result(`result-slow-${turn}`, { ttft_ms: 50_100, time_to_request_ms: 100 }));
    }
    backend.clearSent();
    bridge.injectUserMessage("s1", "next");

    expect(backend.promptTexts()[0]).toBe("/compact");
  });

  it("counts only the session's own context, not its sub-agents', and keeps the count across restarts", () => {
    setSpeed(1);
    const { session, backend } = startSession();
    bridge.injectUserMessage("s1", "turn 1");
    // A sub-agent's images stay in the sub-agent's context; only its final text comes back.
    backend.message(imageToolResult("sub", 5 * MB, "toolu_agent"));
    expect(session.state.claude_context_image_chars ?? 0).toBe(0);

    backend.message(toolCalls("own"));
    backend.message(imageToolResult("own", 1234));
    expect(buildPersistedSessionPayload(session as any).state.claude_context_image_chars).toBe(1234);
  });
});

describe("UploadSpeeds", () => {
  it("takes the best of the last five requests, so one slow answer does not count but a slower network does", () => {
    const speeds = new UploadSpeeds();
    expect(speeds.secondsFor("m", 100 * MB)).toBe(0);
    speeds.answered("m", 10 * MB, 2);
    speeds.answered("m", 10 * MB, 40);
    expect(speeds.secondsFor("m", 10 * MB)).toBe(2);
    for (let i = 0; i < 4; i++) speeds.answered("m", 10 * MB, 40);
    expect(speeds.secondsFor("m", 10 * MB)).toBe(40);
    // Small requests are answered at the model's pace, so they say nothing about the network.
    for (let i = 0; i < 5; i++) speeds.answered("m", 1000, 5);
    expect(speeds.secondsFor("m", 10 * MB)).toBe(40);
  });
});
