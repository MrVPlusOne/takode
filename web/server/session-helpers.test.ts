import { describe, expect, it } from "vitest";
import type { CodexNativeSubagentSummary } from "../shared/codex-native-subagent-types.js";
import { buildSessionHelpers, type SessionHelperSources } from "./session-helpers.js";
import type { BrowserIncomingMessage } from "./session-types.js";

const empty: SessionHelperSources = {
  backgroundTasks: [],
  foregroundAgents: [],
  execTasks: [],
  codexChildren: [],
  processes: [],
  history: [],
};

/** A sub-agent's assistant message, as the history keeps it under its Agent call. */
function subagentMessage(parent: string, content: unknown[]): BrowserIncomingMessage {
  return {
    type: "assistant",
    parent_tool_use_id: parent,
    message: { id: `m-${parent}-${content.length}`, role: "assistant", content },
  } as unknown as BrowserIncomingMessage;
}

function codexChild(childId: string, status: CodexNativeSubagentSummary["status"], startedAt: number) {
  return {
    childId,
    rootTurnId: "turn-1",
    agentPath: `/root/${childId}`,
    displayName: `Scout ${childId}`,
    role: "explorer",
    depth: 1,
    spawnOrder: 1,
    startedAt,
    status,
    statusObservedAt: startedAt,
    transcriptAvailability: "available",
  } satisfies CodexNativeSubagentSummary;
}

describe("buildSessionHelpers", () => {
  it("lists every running helper inside a session, oldest first, each with what it is doing", () => {
    // One worker running all kinds at once: a background Claude sub-agent and a foreground one,
    // a background shell, a `takode exec` command, a working and a finished Codex child, and a
    // `codex exec` its shell started. The finished child drops out; the rest sort by start.
    const helpers = buildSessionHelpers({
      ...empty,
      backgroundTasks: [
        { taskId: "bg-agent", description: "Audit episode 3", startedAt: 300, kind: "agent", toolUseId: "tool-bg" },
        { taskId: "shell", description: "Run 14 reviewers", startedAt: 100, kind: "shell" },
      ],
      foregroundAgents: [
        { taskId: "fg-agent", description: "Check links", startedAt: 400, kind: "agent", toolUseId: "tool-fg" },
      ],
      execTasks: [{ taskId: "exec-1", description: "takode exec on gpu-host: make test", startedAt: 200 }],
      codexChildren: [codexChild("c1", "working", 250), codexChild("c2", "done", 50)],
      processes: [{ pid: 42, program: "codex exec", task: "Review episode 1", startedAt: 150, doing: "Reading brief" }],
      history: [
        subagentMessage("tool-bg", [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: "/a/ep3.ts" } }]),
        // The newest action of a sub-agent is the one shown; its text works when it has no tool call.
        subagentMessage("tool-bg", [
          { type: "tool_use", id: "t2", name: "Grep", input: { pattern: "sim\\(" } },
          { type: "text", text: "Found **three** simulations." },
        ]),
        subagentMessage("tool-fg", [{ type: "tool_use", id: "t3", name: "WebFetch", input: { url: "https://x.org" } }]),
      ],
    });

    expect(
      helpers.map(({ id, kind, program, task, startedAt, doing }) => [id, kind, program, task, startedAt, doing]),
    ).toEqual([
      ["shell", "command", "Background command", "Run 14 reviewers", 100, undefined],
      ["pid:42", "agent", "codex exec", "Review episode 1", 150, "Reading brief"],
      ["exec-1", "command", "Background command", "takode exec on gpu-host: make test", 200, undefined],
      ["c1", "subagent", "Codex sub-agent", "Scout c1 (explorer)", 250, undefined],
      ["bg-agent", "subagent", "Claude sub-agent", "Audit episode 3", 300, "Found three simulations."],
      ["fg-agent", "subagent", "Claude sub-agent", "Check links", 400, expect.stringMatching(/^WebFetch /)],
    ]);
  });

  it("lists a sub-agent once when it shows as both foreground and background", () => {
    // A foreground sub-agent moved to the background can briefly be in both lists.
    const task = { taskId: "a1", description: "Write tests", startedAt: 10, kind: "agent" as const };
    expect(buildSessionHelpers({ ...empty, backgroundTasks: [task], foregroundAgents: [task] })).toHaveLength(1);
  });
});
