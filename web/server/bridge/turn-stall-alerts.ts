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
  };
  /** When the model last sent a message or a tool call finished (see {@link noteTurnProgress}). */
  lastTurnProgressAt?: number;
  /** The progress time of the stall the leader was last told about, so one stall is reported once. */
  turnStallAlertedFor?: number;
}

export interface TurnStallDeps {
  /** The leader herding the session; only herded sessions are watched. */
  herdedBy: (sessionId: string) => string | undefined;
  /** The session's `takode exec` and `takode run` commands: their output is progress too. */
  commands: (sessionId: string) => readonly BackgroundTaskInfo[];
  emit: (sessionId: string, data: TakodeTurnStalledEventData) => void;
}

/**
 * Record real progress in a session's turn from a message it sends to browsers:
 * a message from the model (text, thinking or tool calls, its sub-agents'
 * included) or a finished tool call. Heartbeats, retry notices, status changes
 * and tool-progress ticks are not progress, so a request that hangs or is
 * retried over and over leaves the clock alone.
 */
export function noteTurnProgress(session: TurnStallSession, msg: BrowserIncomingMessage, now = Date.now()): void {
  if (msg.type === "assistant" || msg.type === "tool_result_preview") session.lastTurnProgressAt = now;
}

/**
 * Tell each herded worker's leader, once per stall, when the worker's turn has
 * run TURN_STALL_ALERT_MS without progress: no model message, no finished tool
 * call, no output from its commands and no activity of its Codex sub-agents.
 * The board's stall check covers idle workers; this covers turns that look
 * alive. A turn waiting on a person (a pending permission), on the network
 * (Claude's network wait) or on a command the session said would take longer
 * (`--notify-after`) is not reported; callers leave out sessions whose host is
 * offline, which has its own alert (`host_offline`).
 */
export function sweepTurnStallAlerts(sessions: Iterable<TurnStallSession>, now: number, deps: TurnStallDeps): void {
  for (const session of sessions) {
    if (!session.isGenerating || !session.generationStartedAt) continue;
    if (session.pendingPermissions.size > 0 || session.state.claude_network_wait) continue;
    if (!deps.herdedBy(session.id)) continue;
    // Only this turn's commands: one left running by an earlier turn says nothing about this one.
    const turnStartedAt = session.generationStartedAt;
    const commands = deps.commands(session.id).filter((command) => command.startedAt >= turnStartedAt);
    if (commands.some((command) => command.startedAt + (command.expectedMs ?? 0) > now)) continue;
    const lastProgressAt = Math.max(
      turnStartedAt,
      session.lastTurnProgressAt ?? 0,
      ...commands.map((command) => command.activeAt ?? command.startedAt),
      ...Object.values(session.codexNativeSubagents?.childrenByProviderThreadId ?? {}).map(
        (child) => child.lastActivityAt ?? 0,
      ),
    );
    if (now - lastProgressAt < TURN_STALL_ALERT_MS || session.turnStallAlertedFor === lastProgressAt) continue;
    session.turnStallAlertedFor = lastProgressAt;
    const runningTools = describeRunningTools(session, now);
    const questId = session.activeTurnRoute?.questId ?? session.state.claimedQuestId;
    deps.emit(session.id, {
      lastProgressAt,
      turnStartedAt,
      ...(runningTools.length > 0 ? { runningTools } : {}),
      ...(questId ? { questId } : {}),
    });
  }
}

/** The turn's tool calls still running, oldest first, as "Bash (16m)". */
function describeRunningTools(session: TurnStallSession, now: number): string[] {
  if (session.toolStartTimes.size === 0) return [];
  const names = new Map<string, string>();
  const history = session.messageHistory;
  for (let index = history.length - 1; index >= session.messageCountAtTurnStart && index >= 0; index--) {
    const entry = history[index];
    if (entry?.type !== "assistant") continue;
    for (const block of entry.message.content) {
      if (block.type === "tool_use" && session.toolStartTimes.has(block.id)) names.set(block.id, block.name);
    }
    if (names.size === session.toolStartTimes.size) break;
  }
  return [...session.toolStartTimes]
    .sort(([, a], [, b]) => a - b)
    .map(([id, startedAt]) => `${names.get(id) ?? "tool"} (${Math.round((now - startedAt) / 60_000)}m)`);
}
