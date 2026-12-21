import { describe, expect, it } from "vitest";
import type { BackgroundTaskInfo } from "./adapter-interface.js";
import type { BrowserIncomingMessage } from "../session-types.js";
import type { TakodeTurnStalledEventData } from "../takode-event-types.js";
import {
  noteTurnProgress,
  sweepTurnStallAlerts,
  TURN_STALL_ALERT_MS,
  type TurnStallSession,
} from "./turn-stall-alerts.js";

const START = 1_000_000;
const MIN = 60_000;

function session(overrides: Partial<TurnStallSession> = {}): TurnStallSession {
  return {
    id: "worker",
    isGenerating: true,
    generationStartedAt: START,
    messageCountAtTurnStart: 0,
    messageHistory: [],
    pendingPermissions: new Map(),
    toolStartTimes: new Map(),
    state: {},
    ...overrides,
  };
}

function sweep(
  sessions: TurnStallSession[],
  now: number,
  options: { commands?: BackgroundTaskInfo[]; herded?: boolean } = {},
) {
  const emitted: Array<{ sessionId: string; data: TakodeTurnStalledEventData }> = [];
  sweepTurnStallAlerts(sessions, now, {
    herdedBy: () => (options.herded === false ? undefined : "leader"),
    commands: () => options.commands ?? [],
    emit: (sessionId, data) => emitted.push({ sessionId, data }),
  });
  return emitted;
}

function assistantWithTool(id: string, name: string): BrowserIncomingMessage {
  return {
    type: "assistant",
    message: {
      id: `m-${id}`,
      type: "message",
      role: "assistant",
      model: "model",
      content: [{ type: "tool_use", id, name, input: {} }],
      stop_reason: null,
      usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    },
    parent_tool_use_id: null,
  } as BrowserIncomingMessage;
}

describe("noteTurnProgress", () => {
  // Model messages (sub-agents' too) and finished tool calls move the clock;
  // heartbeats, retry notices, tool-progress ticks and stream deltas do not, so a
  // request that hangs or is retried over and over still looks stalled.
  it("counts model messages and finished tool calls only", () => {
    const target = session();
    for (const msg of [
      { type: "keep_alive" },
      { type: "tool_progress", tool_use_id: "t", tool_name: "Bash", elapsed_time_seconds: 60 },
      { type: "stream_event", event: { type: "content_block_delta" } },
      { type: "status_change", status: "running" },
    ] as BrowserIncomingMessage[]) {
      noteTurnProgress(target, msg, START + MIN);
    }
    expect(target.lastTurnProgressAt).toBeUndefined();
    noteTurnProgress(target, assistantWithTool("a", "Bash"), START + 2 * MIN);
    expect(target.lastTurnProgressAt).toBe(START + 2 * MIN);
    noteTurnProgress(target, { type: "tool_result_preview", previews: [] }, START + 3 * MIN);
    expect(target.lastTurnProgressAt).toBe(START + 3 * MIN);
  });
});

describe("sweepTurnStallAlerts", () => {
  // The brainstorm case: a Gemini worker's turn ran for hours with 28-36 minute
  // gaps between tool calls. Its leader hears once per silent stretch, when it
  // reaches 15 minutes, with the quest the turn works on for routing.
  it("alerts the leader once per stall, and again after progress resumes and stops", () => {
    const worker = session({ state: { claimedQuestId: "q-7" } });
    expect(sweep([worker], START + TURN_STALL_ALERT_MS - 1)).toEqual([]);

    const first = sweep([worker], START + TURN_STALL_ALERT_MS);
    expect(first).toEqual([
      { sessionId: "worker", data: { lastProgressAt: START, turnStartedAt: START, questId: "q-7" } },
    ]);
    expect(sweep([worker], START + 30 * MIN)).toEqual([]);

    worker.lastTurnProgressAt = START + 40 * MIN;
    expect(sweep([worker], START + 50 * MIN)).toEqual([]);
    const second = sweep([worker], START + 55 * MIN);
    expect(second.map((event) => event.data.lastProgressAt)).toEqual([START + 40 * MIN]);
  });

  // The turn's running tool calls are named oldest first, so the leader can tell
  // a hung command from a model that stopped answering.
  it("names the tool calls still running", () => {
    const worker = session({
      messageHistory: [assistantWithTool("t-old", "Bash"), assistantWithTool("t-new", "Agent")],
      toolStartTimes: new Map([
        ["t-new", START + 5 * MIN],
        ["t-old", START + MIN],
      ]),
      lastTurnProgressAt: START + 5 * MIN,
      activeTurnRoute: { questId: "q-9" },
    });
    const [event] = sweep([worker], START + 21 * MIN);
    expect(event?.data).toEqual({
      lastProgressAt: START + 5 * MIN,
      turnStartedAt: START,
      runningTools: ["Bash (20m)", "Agent (16m)"],
      questId: "q-9",
    });
  });

  // Not every quiet turn is a stall: an idle session, one nobody herds, one
  // waiting for a permission answer or for the network, are all left alone.
  it("skips idle, unherded, permission-waiting and network-waiting sessions", () => {
    const late = START + 60 * MIN;
    expect(sweep([session({ isGenerating: false })], late)).toEqual([]);
    expect(sweep([session()], late, { herded: false })).toEqual([]);
    expect(sweep([session({ pendingPermissions: new Map([["p", {}]]) })], late)).toEqual([]);
    expect(sweep([session({ state: { claude_network_wait: { since: START } } })], late)).toEqual([]);
  });

  // A foreground `takode exec` build that keeps printing is progress; one the
  // session said would take an hour (--notify-after) is a wait until then. A
  // command left from an earlier turn says nothing about this one.
  it("counts this turn's command output and declared run times", () => {
    const now = START + 30 * MIN;
    const printing = { taskId: "x-1", description: "build", startedAt: START + MIN, activeAt: now - MIN };
    expect(sweep([session()], now, { commands: [printing] })).toEqual([]);

    const declared = { taskId: "x-2", description: "eval", startedAt: START + MIN, expectedMs: 60 * MIN };
    expect(sweep([session()], now, { commands: [declared] })).toEqual([]);

    const earlier = {
      taskId: "x-3",
      description: "server",
      startedAt: START - MIN,
      activeAt: now,
      expectedMs: 600 * MIN,
    };
    expect(sweep([session()], now, { commands: [earlier] })).toHaveLength(1);
  });

  // A Codex worker waiting on its native sub-agents is busy while they work.
  it("counts Codex sub-agent activity as progress", () => {
    const now = START + 30 * MIN;
    const worker = session({
      codexNativeSubagents: {
        childrenByProviderThreadId: { child: { lastActivityAt: now - MIN } as never },
      },
    });
    expect(sweep([worker], now)).toEqual([]);
  });
});
