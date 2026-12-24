import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockExecSync = vi.hoisted(() => vi.fn());
const mockExec = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ execSync: mockExecSync, exec: mockExec }));

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClaudeSdkTestBackend } from "./claude-sdk-test-helpers.js";
import type { SdkSessionInfo } from "./session-info.js";
import { SessionStore } from "./session-store.js";
import { StoppedBackgroundTasks } from "./stopped-background-tasks.js";
import { WsBridge } from "./ws-bridge.js";

// When a background command ends while its session is idle, Claude Code starts a
// turn on the result by itself. Until the model answers, which can take minutes,
// the turn's `init` is all it reports, and a session that looked idle then was
// stopped with the result unread. Message order as Claude Code 2.1.311 sends it.

const line = (message: Record<string, unknown>) =>
  JSON.stringify({ session_id: "cli-s1", uuid: crypto.randomUUID(), parent_tool_use_id: null, ...message });
const INIT = { type: "system", subtype: "init", model: "claude-opus-5.6", cwd: "/test", tools: [] };
const RESULT = { type: "result", subtype: "success", is_error: false, result: "done", num_turns: 1, duration_ms: 1 };
const running = (...ids: string[]) => ({
  type: "system",
  subtype: "background_tasks_changed",
  tasks: ids.map((id) => ({ task_id: id, task_type: "local_bash", description: "make" })),
});
const finished = (id: string) => ({
  type: "system",
  subtype: "task_notification",
  task_id: id,
  status: "completed",
  summary: `${id} completed`,
  output_file: `/tmp/${id}.output`,
});
const TOOL_ANSWER = {
  type: "user",
  message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] },
};

let bridge: WsBridge;
let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "claude-sdk-self-started-turn-test-"));
  bridge = new WsBridge();
  bridge.store = new SessionStore(tempDir);
});

afterEach(async () => {
  await bridge.store!.flushAll();
  rmSync(tempDir, { recursive: true, force: true });
});

function startSession() {
  const session = bridge.getOrCreateSession("s1", "claude-sdk");
  const deliver = vi.fn();
  const info = { sessionId: "s1", state: "connected", cwd: "/test" } as SdkSessionInfo;
  const tasks = new StoppedBackgroundTasks({ session: () => info, persist: () => {}, deliver, stopping: () => false });
  bridge.stoppedBackgroundTasks = tasks;
  const backend = createClaudeSdkTestBackend("s1").attach(bridge);
  const say = (...messages: Array<Record<string, unknown>>) => {
    for (const message of messages) backend.message(line(message));
  };
  return { session, tasks, deliver, say };
}

describe("a turn Claude starts by itself", () => {
  it("runs from its init, before the model has answered", () => {
    const { session, tasks, deliver, say } = startSession();
    bridge.injectUserMessage("s1", "build it in the background");
    say(INIT, running("b1"), RESULT);
    expect(session.isGenerating).toBe(false);

    say(finished("b1"), running(), INIT);
    expect(session.isGenerating).toBe(true);
    say(RESULT);
    expect(session.isGenerating).toBe(false);

    // Its result was read, so a later stop has nothing to tell.
    tasks.processEnded("s1");
    expect(deliver).not.toHaveBeenCalled();
  });

  it("is made up for when the process ends before it begins", () => {
    const { tasks, deliver, say } = startSession();
    bridge.injectUserMessage("s1", "build it in the background");
    say(INIT, running("b1"), RESULT, finished("b1"), running());

    tasks.processEnded("s1");
    expect(deliver).toHaveBeenCalledWith("s1", expect.stringContaining("/tmp/b1.output"));
  });

  it("is not expected for a result the running turn read, nor for a foreground command", () => {
    const { session, tasks, deliver, say } = startSession();
    bridge.injectUserMessage("s1", "build it in the background");
    say(INIT, running("b1"), finished("b1"), running(), TOOL_ANSWER, finished("foreground"), RESULT);
    expect(session.isGenerating).toBe(false);

    tasks.processEnded("s1");
    expect(deliver).not.toHaveBeenCalled();
  });
});
