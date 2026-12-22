import { describe, expect, it } from "vitest";
import type { BackgroundTaskInfo } from "./adapter-interface.js";
import type { BrowserIncomingMessage } from "../session-types.js";
import type { TakodeTurnStalledEventData } from "../takode-event-types.js";
import {
  noteTurnProgress,
  subagentsActiveAt,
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
  options: { commands?: BackgroundTaskInfo[]; herded?: boolean; hostOnline?: boolean; queued?: boolean } = {},
) {
  const emitted: Array<{ sessionId: string; data: TakodeTurnStalledEventData }> = [];
  sweepTurnStallAlerts(sessions, now, {
    herdedBy: () => (options.herded === false ? undefined : "leader"),
    hostOnline: () => options.hostOnline !== false,
    commands: () => options.commands ?? [],
    queuedForSlot: () => options.queued === true,
    emit: (sessionId, data) => emitted.push({ sessionId, data }),
  });
  return emitted;
}

function assistantWithTool(id: string, name: string, input: Record<string, unknown> = {}): BrowserIncomingMessage {
  return {
    type: "assistant",
    message: {
      id: `m-${id}`,
      type: "message",
      role: "assistant",
      model: "model",
      content: [{ type: "tool_use", id, name, input }],
      stop_reason: null,
      usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    },
    parent_tool_use_id: null,
  } as BrowserIncomingMessage;
}

describe("noteTurnProgress", () => {
  it("notes a Claude sub-agent's messages apart, so its work shows while the session itself is idle", () => {
    const target = {} as Parameters<typeof noteTurnProgress>[0];
    const own = assistantWithTool("a", "Bash");
    noteTurnProgress(target, own, START);
    expect(subagentsActiveAt(target)).toBe(0);
    noteTurnProgress(target, { ...own, parent_tool_use_id: "agent-call" } as typeof own, START + MIN);
    expect(subagentsActiveAt(target)).toBe(START + MIN);
    expect(target.lastTurnProgressAt).toBe(START + MIN);
  });

  // Model messages (sub-agents' too) and finished tool calls move the clock;
  // heartbeats, retry notices, tool-progress ticks and stream deltas do not, so a
  // request that hangs or is retried over and over still looks stalled. Streamed
  // output is kept apart, only to tell the leader a long answer may be coming.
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
    expect(target.lastModelOutputAt).toBe(START + MIN);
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

  // The turn's running tool calls are named oldest first, with their description
  // or the start of their command, so the leader can tell a hung command or a
  // deliberate wait loop from a model that stopped answering.
  it("names the tool calls still running", () => {
    const worker = session({
      messageHistory: [
        assistantWithTool("t-old", "Bash", {
          command: "bash build.sh v6\n  --all",
          description: "Build the v6 package",
        }),
        assistantWithTool("t-new", "Bash", { command: "until [ -f done ]; do sleep 30; done" }),
      ],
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
      runningTools: ["Bash (20m): Build the v6 package", "Bash (16m): until [ -f done ]; do sleep 30; done"],
      questId: "q-9",
    });
  });

  // Not every quiet turn is a stall: an idle session, one nobody herds, one
  // waiting for a permission answer, for the network, for its offline host or for
  // a compaction, are all left alone.
  it("skips idle, unherded and waiting sessions", () => {
    const late = START + 60 * MIN;
    expect(sweep([session({ isGenerating: false })], late)).toEqual([]);
    expect(sweep([session()], late, { herded: false })).toEqual([]);
    expect(sweep([session()], late, { hostOnline: false })).toEqual([]);
    expect(sweep([session({ pendingPermissions: new Map([["p", {}]]) })], late)).toEqual([]);
    expect(sweep([session({ state: { claude_network_wait: { since: START } } })], late)).toEqual([]);
    expect(sweep([session({ state: { is_compacting: true } })], late)).toEqual([]);
  });

  // A worker waits 40 minutes on a permission prompt while the user is away. When
  // it is answered, the turn is healthy again: its 15 minutes start from the end
  // of the wait instead of reporting the whole wait as a stall.
  it("starts the 15 minutes again when a wait ends", () => {
    const worker = session({ pendingPermissions: new Map([["p", {}]]) });
    expect(sweep([worker], START + 40 * MIN)).toEqual([]);
    (worker.pendingPermissions as Map<string, unknown>).clear();
    expect(sweep([worker], START + 40 * MIN + 30_000)).toEqual([]);
    expect(sweep([worker], START + 54 * MIN)).toEqual([]);
    expect(sweep([worker], START + 55 * MIN)).toHaveLength(1);
  });

  // Streamed output after the last progress is reported as detail: the leader can
  // tell a long answer being written from a request that went silent.
  it("reports when the model last streamed output", () => {
    const worker = session({ lastModelOutputAt: START + 14 * MIN });
    const [event] = sweep([worker], START + 15 * MIN);
    expect(event?.data.lastModelOutputAt).toBe(START + 14 * MIN);
  });

  // A turn whose sweep throws (an odd history entry, say) must not stop the others.
  it("keeps checking other sessions when one fails", () => {
    const broken = session({ id: "broken", toolStartTimes: new Map([["t", START]]) });
    Object.defineProperty(broken, "messageHistory", {
      get() {
        throw new Error("bad history");
      },
    });
    const emitted = sweep([broken, session()], START + 20 * MIN);
    expect(emitted.map((event) => event.sessionId)).toEqual(["worker"]);
  });

  // A foreground `takode exec` build that keeps printing is progress; one the
  // session said would take an hour (--notify-after) is a wait until then. Both
  // count only while one of the turn's tool calls runs, so a chatty background
  // build cannot hide a hung model request. A command left from an earlier turn
  // says nothing about this one.
  it("counts this turn's command output and declared run times while a tool call runs", () => {
    const now = START + 30 * MIN;
    const inTool = () => session({ toolStartTimes: new Map([["t", START + MIN]]) });
    const printing = { taskId: "x-1", description: "build", startedAt: START + MIN, activeAt: now - MIN };
    expect(sweep([inTool()], now, { commands: [printing] })).toEqual([]);
    expect(sweep([session()], now, { commands: [printing] })).toHaveLength(1);

    const declared = { taskId: "x-2", description: "eval", startedAt: START + MIN, expectedMs: 60 * MIN };
    expect(sweep([inTool()], now, { commands: [declared] })).toEqual([]);
    expect(sweep([session()], now, { commands: [declared] })).toHaveLength(1);

    const earlier = {
      taskId: "x-3",
      description: "server",
      startedAt: START - MIN,
      activeAt: now,
      expectedMs: 600 * MIN,
    };
    expect(sweep([inTool()], now, { commands: [earlier] })).toHaveLength(1);
  });

  // A batch item in line for a pool slot would be stopped for others' work. A place in line left by
  // an earlier command cannot hide a hung model request, so it counts only while a tool call runs.
  it("does not take a turn waiting in line for a slot for stuck", () => {
    const now = START + 30 * MIN;
    const inTool = session({ toolStartTimes: new Map([["t", START + MIN]]) });
    expect(sweep([inTool], now, { queued: true })).toEqual([]);
    expect(sweep([session()], now, { queued: true })).toHaveLength(1);
    // Once it has its slot, it gets its own 15 minutes.
    expect(sweep([inTool], now + 14 * MIN)).toEqual([]);
    expect(sweep([inTool], now + 15 * MIN)).toHaveLength(1);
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
