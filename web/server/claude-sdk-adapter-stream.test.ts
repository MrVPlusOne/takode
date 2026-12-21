import { afterEach, describe, expect, it, vi } from "vitest";
import { ClaudeSdkAdapter } from "./claude-sdk-adapter.js";

/** Build an adapter without starting a Claude process. */
function createIdleAdapter(onBackendExit: (error: string) => void): ClaudeSdkAdapter {
  const initialize = vi.spyOn(ClaudeSdkAdapter.prototype as any, "initialize").mockResolvedValue(undefined);
  const adapter = new ClaudeSdkAdapter("sdk-session", { cwd: "/test", onBackendExit });
  initialize.mockRestore();
  return adapter;
}

/**
 * Mirrors the Agent SDK query: one iterator yields every turn's messages for
 * the life of the process and finishes once Claude's output closes.
 */
async function* fakeSdkQuery(messages: Array<{ type: string }>, closed: Promise<void> = Promise.resolve()) {
  for (const msg of messages) yield msg;
  await closed;
}

describe("ClaudeSdkAdapter message stream", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("keeps relaying across turns and reports the backend exit when Claude's output closes", async () => {
    // Several results arrive on one stream; only the end of Claude's output
    // (for example the process killed by a Ctrl-C reaching its process group)
    // means the backend is gone, and it must surface as a backend exit.
    const onBackendExit = vi.fn();
    const adapter = createIdleAdapter(onBackendExit);
    const relayed: string[] = [];
    adapter.onBrowserMessage((msg) => relayed.push(msg.type));
    (adapter as any).connected = true;

    await (adapter as any).streamMessages(
      fakeSdkQuery([{ type: "assistant" }, { type: "result" }, { type: "assistant" }, { type: "result" }]),
    );

    expect(relayed).toEqual(["assistant", "result", "assistant", "result"]);
    expect(onBackendExit).toHaveBeenCalledWith("Claude process ended");
    expect(adapter.isConnected()).toBe(false);
  });

  it("reports a failed process with the SDK's error", async () => {
    const onBackendExit = vi.fn();
    const adapter = createIdleAdapter(onBackendExit);
    (adapter as any).connected = true;

    await (adapter as any).streamMessages(
      (async function* () {
        yield* [];
        throw new Error("Claude Code process exited with code 1");
      })(),
    );

    expect(onBackendExit).toHaveBeenCalledWith("Claude Code process exited with code 1");
    expect(adapter.isConnected()).toBe(false);
  });

  it("stops quietly when the adapter was disconnected on purpose", async () => {
    // disconnect() closes the query, which also ends Claude's output; that is
    // not a backend failure and must not be reported.
    const onBackendExit = vi.fn();
    const adapter = createIdleAdapter(onBackendExit);
    let closeOutput = () => {};
    const closed = new Promise<void>((resolve) => {
      closeOutput = resolve;
    });
    (adapter as any).connected = true;
    (adapter as any).sdkQuery = { close: closeOutput };

    const streaming = (adapter as any).streamMessages(fakeSdkQuery([], closed));
    await adapter.disconnect();
    await streaming;

    expect(onBackendExit).not.toHaveBeenCalled();
  });

  it("tracks Claude's live background tasks from its background_tasks_changed level signal", () => {
    // The board stall check reads this set to know an idle worker is waiting on
    // a background command. Each signal replaces the set; a task keeps the time
    // it was first seen; ambient tasks (watchers) are not work the agent waits on;
    // and the process ending clears the set.
    vi.useFakeTimers({ now: 1_000 });
    try {
      const adapter = createIdleAdapter(vi.fn());
      (adapter as any).connected = true;
      const changed = vi.fn();
      adapter.onBackgroundTasksChanged(changed);
      const send = (tasks: object[]) =>
        (adapter as any).handleSdkMessage({ type: "system", subtype: "background_tasks_changed", tasks });
      const gate = { task_id: "gate", task_type: "local_bash", description: "Run full gate" };
      const agent = { task_id: "agent", task_type: "local_agent", description: "Review diff" };
      const watcher = { task_id: "watch", task_type: "monitor", description: "Watch logs", ambient: true };

      send([gate, watcher]);
      expect(adapter.getBackgroundTasks()).toEqual({
        tasks: [{ taskId: "gate", description: "Run full gate", startedAt: 1_000, kind: "shell" }],
        changedAt: 1_000,
      });

      // Another task starts later: the first keeps its start time.
      vi.setSystemTime(5_000);
      send([gate, agent]);
      expect(adapter.getBackgroundTasks().tasks.map((task) => [task.taskId, task.startedAt])).toEqual([
        ["gate", 1_000],
        ["agent", 5_000],
      ]);

      // An ambient task appearing is not a membership change.
      vi.setSystemTime(6_000);
      send([gate, agent, watcher]);
      expect(adapter.getBackgroundTasks().changedAt).toBe(5_000);
      // The bridge republishes the session row only on real membership changes.
      expect(changed).toHaveBeenCalledTimes(2);
      expect(changed).toHaveBeenLastCalledWith("reported");
      expect(adapter.getBackgroundTasks().tasks.find((task) => task.taskId === "agent")?.kind).toBe("agent");

      vi.setSystemTime(9_000);
      send([]);
      expect(adapter.getBackgroundTasks()).toEqual({ tasks: [], changedAt: 9_000 });

      send([gate]);
      expect(adapter.getBackgroundTasks().tasks).toHaveLength(1);
      changed.mockClear();
      (adapter as any).handleDisconnect();
      expect(adapter.getBackgroundTasks().tasks).toEqual([]);
      expect(changed).toHaveBeenCalledTimes(1);
      // Tasks that ended with the process are told apart from ones Claude reported finished.
      expect(changed).toHaveBeenCalledWith("process_ended");
    } finally {
      vi.useRealTimers();
    }
  });

  it("marks sub-agents a sub-agent started, from their task_started depth", () => {
    // background_tasks_changed lists every task without saying who started it.
    // After a restart the session's own agent resumes its sub-agents, and each
    // resumed sub-agent resumes the ones it started, so the nested ones are told apart.
    const adapter = createIdleAdapter(vi.fn());
    (adapter as any).connected = true;
    const message = (msg: object) => (adapter as any).handleSdkMessage({ type: "system", ...msg });
    message({ subtype: "task_started", task_id: "top", task_type: "local_agent", spawn_depth: 1, description: "a" });
    message({ subtype: "task_started", task_id: "child", task_type: "local_agent", spawn_depth: 2, description: "b" });
    message({
      subtype: "background_tasks_changed",
      tasks: [
        { task_id: "top", task_type: "local_agent", description: "Formalize batch" },
        { task_id: "child", task_type: "local_agent", description: "Check one problem" },
      ],
    });
    expect(adapter.getBackgroundTasks().tasks.map(({ taskId, kind, nested }) => ({ taskId, kind, nested }))).toEqual([
      { taskId: "top", kind: "agent", nested: undefined },
      { taskId: "child", kind: "agent", nested: true },
    ]);
  });

  it("lists foreground sub-agents and each task's tool call for the quest card's helper list", () => {
    // background_tasks_changed leaves out sub-agents whose Agent call blocks the turn (a fan-out
    // of parallel reviewers), so they are kept from task_started until they end, move to the
    // background, or the turn ends. Each task keeps its Agent tool call, which its own messages
    // in the history name as their parent, so the card can show its latest action.
    const adapter = createIdleAdapter(vi.fn());
    (adapter as any).connected = true;
    const message = (msg: object) => (adapter as any).handleSdkMessage({ type: "system", ...msg });
    const started = (taskId: string, backgrounded: boolean) =>
      message({
        subtype: "task_started",
        task_id: taskId,
        tool_use_id: `tool-${taskId}`,
        task_type: "local_agent",
        is_backgrounded: backgrounded,
        description: `Review ${taskId}`,
      });
    started("ep1", false);
    started("ep2", false);
    started("bg", true);
    expect(adapter.getForegroundAgents().map(({ taskId, toolUseId }) => ({ taskId, toolUseId }))).toEqual([
      { taskId: "ep1", toolUseId: "tool-ep1" },
      { taskId: "ep2", toolUseId: "tool-ep2" },
    ]);
    message({
      subtype: "background_tasks_changed",
      tasks: [{ task_id: "bg", task_type: "local_agent", description: "x" }],
    });
    expect(adapter.getBackgroundTasks().tasks[0]?.toolUseId).toBe("tool-bg");

    // One finishes; another moves to the background, where background_tasks_changed lists it.
    message({ subtype: "task_notification", task_id: "ep1", status: "completed", output_file: "", summary: "" });
    expect(adapter.getForegroundAgents().map((task) => task.taskId)).toEqual(["ep2"]);
    message({ subtype: "task_updated", task_id: "ep2", patch: { is_backgrounded: true } });
    expect(adapter.getForegroundAgents()).toEqual([]);

    // The turn's end ends any foreground call whose own end was missed.
    started("ep3", false);
    (adapter as any).handleSdkMessage({ type: "result", subtype: "success", result: "" });
    expect(adapter.getForegroundAgents()).toEqual([]);
  });
});
