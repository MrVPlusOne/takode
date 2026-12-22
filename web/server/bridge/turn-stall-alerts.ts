import type { BackgroundTaskInfo } from "./adapter-interface.js";
import type { CodexNativeSubagentRegistry } from "../codex-native-subagent-state.js";
import type { BrowserIncomingMessage } from "../session-types.js";
import type { TakodeTurnStalledEventData } from "../takode-event-types.js";

/**
 * How long a herded worker's running turn may go without real progress before
 * its leader hears about it. Healthy turns rarely go this long without a model
 * message or a finished tool call; a model request that hangs or keeps being
 * retried can stay "running" for hours.
 */
export const TURN_STALL_ALERT_MS = 15 * 60_000;

/** Longest tool description or command text an alert quotes. */
const TOOL_DETAIL_CHARS = 60;

export interface TurnStallSession {
  id: string;
  isGenerating: boolean;
  generationStartedAt: number | null;
  messageCountAtTurnStart: number;
  messageHistory: readonly BrowserIncomingMessage[];
  pendingPermissions: ReadonlyMap<string, unknown>;
  toolStartTimes: ReadonlyMap<string, number>;
  codexNativeSubagents?: Pick<CodexNativeSubagentRegistry, "childrenByProviderThreadId">;
  activeTurnRoute?: { questId?: string } | null;
  state: {
    claimedQuestId?: string;
    claude_network_wait?: unknown;
    is_compacting?: boolean;
  };
  /** When the model last sent a message or a tool call finished (see {@link noteTurnProgress}). */
  lastTurnProgressAt?: number;
  lastSubagentProgressAt?: number;
  /** When the model last streamed output: detail for the alert, not progress (see {@link noteTurnProgress}). */
  lastModelOutputAt?: number;
  /** The progress time of the stall the leader was last told about, so one stall is reported once. */
  turnStallAlertedFor?: number;
}

export interface TurnStallDeps {
  /** The leader herding the session; only herded sessions are watched. */
  herdedBy: (sessionId: string) => string | undefined;
  /** Whether the session's machine answers; an offline host has its own alert (`host_offline`). */
  hostOnline: (session: TurnStallSession) => boolean;
  /** The session's `takode exec` and `takode run` commands: their output is progress too. */
  commands: (sessionId: string) => readonly BackgroundTaskInfo[];
  /** Whether a stall would stop its turn (batch items) although it only waits in line for a lease or pool slot. */
  queuedForSlot?: (sessionId: string) => boolean;
  emit: (sessionId: string, data: TakodeTurnStalledEventData) => void;
}

/**
 * Record real progress in a session's turn from a message it sends to browsers:
 * a message from the model (text, thinking or tool calls, its sub-agents'
 * included) or a finished tool call. Heartbeats, retry notices, status changes
 * and tool-progress ticks are not progress, so a request that hangs or is
 * retried over and over leaves the clock alone. Streamed output is noted apart:
 * a retried attempt can stream a little before it fails, so it only tells the
 * leader whether a long answer may still be on its way.
 */
export function noteTurnProgress(session: TurnStallSession, msg: BrowserIncomingMessage, now = Date.now()): void {
  if (msg.type === "assistant" && msg.parent_tool_use_id) session.lastSubagentProgressAt = now;
  if (msg.type === "assistant" || msg.type === "tool_result_preview") session.lastTurnProgressAt = now;
  else if (msg.type === "stream_event" && (msg.event as { type?: unknown } | null)?.type === "content_block_delta") {
    session.lastModelOutputAt = now;
  }
}

/**
 * Tell each herded worker's leader, once per stall, when the worker's turn has
 * run TURN_STALL_ALERT_MS without progress: no model message, no finished tool
 * call and no activity of its Codex sub-agents, nor, while one of its tool calls
 * runs, output from the turn's commands. The board's stall check covers idle
 * workers; this covers turns that look alive. A turn waiting on something else
 * (a person answering a permission request, the network, an offline host, a
 * compaction, a command started with `--notify-after` within its estimate, or, for
 * a batch item, a command waiting in line for a lease or pool slot)
 * is not reported, and its 15 minutes start again when that wait ends.
 */
export function sweepTurnStallAlerts(sessions: Iterable<TurnStallSession>, now: number, deps: TurnStallDeps): void {
  for (const session of sessions) {
    try {
      checkTurnStall(session, now, deps);
    } catch (error) {
      console.error(`[turn-stall] Could not check session ${session.id}:`, error);
    }
  }
}

/** The latest sign of work from a session's Claude or Codex sub-agents; 0 when it has none. */
export function subagentsActiveAt(
  session: Pick<TurnStallSession, "lastSubagentProgressAt" | "codexNativeSubagents">,
): number {
  return Math.max(
    session.lastSubagentProgressAt ?? 0,
    ...Object.values(session.codexNativeSubagents?.childrenByProviderThreadId ?? {}).map(
      (child) => child.lastActivityAt ?? 0,
    ),
  );
}

function checkTurnStall(session: TurnStallSession, now: number, deps: TurnStallDeps): void {
  if (!session.isGenerating || !session.generationStartedAt || !deps.herdedBy(session.id)) return;
  const turnStartedAt = session.generationStartedAt;
  // The turn's commands count only while one of its tool calls runs, so a chatty background
  // build cannot hide a hung model request; one left by an earlier turn never counts.
  const commands =
    session.toolStartTimes.size === 0
      ? []
      : deps.commands(session.id).filter((command) => command.startedAt >= turnStartedAt);
  const waiting =
    session.pendingPermissions.size > 0 ||
    !!session.state.claude_network_wait ||
    !!session.state.is_compacting ||
    !deps.hostOnline(session) ||
    (session.toolStartTimes.size > 0 && deps.queuedForSlot?.(session.id) === true) ||
    commands.some((command) => command.startedAt + (command.expectedMs ?? 0) > now);
  if (waiting) {
    session.lastTurnProgressAt = now;
    return;
  }
  const lastProgressAt = Math.max(
    turnStartedAt,
    session.lastTurnProgressAt ?? 0,
    ...commands.map((command) => command.activeAt ?? command.startedAt),
    subagentsActiveAt(session),
  );
  if (now - lastProgressAt < TURN_STALL_ALERT_MS || session.turnStallAlertedFor === lastProgressAt) return;
  const runningTools = describeRunningTools(session, now);
  const questId = session.activeTurnRoute?.questId ?? session.state.claimedQuestId;
  const lastModelOutputAt = session.lastModelOutputAt ?? 0;
  session.turnStallAlertedFor = lastProgressAt;
  deps.emit(session.id, {
    lastProgressAt,
    turnStartedAt,
    ...(lastModelOutputAt > lastProgressAt ? { lastModelOutputAt } : {}),
    ...(runningTools.length > 0 ? { runningTools } : {}),
    ...(questId ? { questId } : {}),
  });
}

/** The turn's tool calls still running, oldest first, as "Bash (16m): Build the v6 package". */
function describeRunningTools(session: TurnStallSession, now: number): string[] {
  if (session.toolStartTimes.size === 0) return [];
  const labels = new Map<string, string>();
  const history = session.messageHistory;
  for (let index = history.length - 1; index >= session.messageCountAtTurnStart && index >= 0; index--) {
    const entry = history[index];
    if (entry?.type !== "assistant" || !Array.isArray(entry.message?.content)) continue;
    for (const block of entry.message.content) {
      if (block.type !== "tool_use" || !session.toolStartTimes.has(block.id)) continue;
      labels.set(
        block.id,
        `${block.name} (${Math.round((now - session.toolStartTimes.get(block.id)!) / 60_000)}m)${toolDetail(block.input)}`,
      );
    }
    if (labels.size === session.toolStartTimes.size) break;
  }
  return [...session.toolStartTimes]
    .sort(([, a], [, b]) => a - b)
    .map(([id, startedAt]) => labels.get(id) ?? `tool (${Math.round((now - startedAt) / 60_000)}m)`);
}

/** ": " and a tool call's description, or the start of its command, when it has one. */
function toolDetail(input: unknown): string {
  const fields = (input ?? {}) as { description?: unknown; command?: unknown };
  const text = typeof fields.description === "string" ? fields.description : fields.command;
  if (typeof text !== "string" || !text.trim()) return "";
  const oneLine = text.trim().replace(/\s+/g, " ");
  return `: ${oneLine.length > TOOL_DETAIL_CHARS ? `${oneLine.slice(0, TOOL_DETAIL_CHARS)}...` : oneLine}`;
}
