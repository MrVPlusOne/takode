import type { CodexNativeSubagentSummary } from "../shared/codex-native-subagent-types.js";
import { markdownToPlainText } from "../shared/markdown-plain-text.js";
import type { AgentHelperProcess, SessionHelper } from "../shared/session-helpers.js";
import type { BackgroundTaskInfo } from "./bridge/adapter-interface.js";
import type { BrowserIncomingMessage } from "./session-types.js";
import { buildToolSummary } from "./takode-messages.js";

/** History entries scanned from the tail for sub-agents' latest actions, as the activity preview does. */
const MAX_SCANNED_MESSAGES = 400;
const MAX_DOING_LENGTH = 160;

/** Codex native child states that mean it still works. */
const ACTIVE_CODEX_CHILD = new Set(["starting", "working", "waiting"]);

export interface SessionHelperSources {
  /** The Claude backend's background tasks: sub-agents, shell commands and others. */
  backgroundTasks: readonly BackgroundTaskInfo[];
  /** Claude sub-agents running in the foreground of the current turn. */
  foregroundAgents: readonly BackgroundTaskInfo[];
  /** The session's `takode exec` and `takode run` commands. */
  execTasks: readonly BackgroundTaskInfo[];
  /** Codex native child agents, running or not. */
  codexChildren: readonly CodexNativeSubagentSummary[];
  /** Agent CLIs found among the processes the session's backend started. */
  processes: readonly AgentHelperProcess[];
  /** The session's history, where sub-agents' own messages name their Agent call. */
  history: readonly BrowserIncomingMessage[];
}

/**
 * Every helper still running inside one session, oldest first: sub-agents (Claude,
 * and Codex native children), background commands, and agent CLIs its commands
 * started. A Claude sub-agent also gets its latest tool call from the history.
 */
export function buildSessionHelpers(sources: SessionHelperSources): SessionHelper[] {
  const claudeAgents = [
    ...sources.foregroundAgents,
    ...sources.backgroundTasks.filter((task) => task.kind === "agent"),
  ];
  const latest = latestSubagentActions(
    sources.history,
    new Set(claudeAgents.flatMap((task) => (task.toolUseId ? [task.toolUseId] : []))),
  );
  const seen = new Set<string>();
  const helpers: SessionHelper[] = [];
  const add = (helper: SessionHelper) => {
    if (seen.has(helper.id)) return;
    seen.add(helper.id);
    helpers.push(helper);
  };
  for (const task of claudeAgents) {
    const doing = task.toolUseId ? latest.get(task.toolUseId) : undefined;
    add({
      id: task.taskId,
      kind: "subagent",
      program: task.nested ? "Claude sub-agent (nested)" : "Claude sub-agent",
      task: task.description,
      startedAt: task.startedAt,
      ...(doing ? { doing } : {}),
    });
  }
  for (const child of sources.codexChildren) {
    if (!ACTIVE_CODEX_CHILD.has(child.status)) continue;
    add({
      id: child.childId,
      kind: "subagent",
      program: child.depth > 1 ? "Codex sub-agent (nested)" : "Codex sub-agent",
      task: child.role && child.role !== child.displayName ? `${child.displayName} (${child.role})` : child.displayName,
      startedAt: child.startedAt ?? null,
      ...(child.status === "waiting" ? { doing: "waiting" } : {}),
    });
  }
  for (const task of [...sources.backgroundTasks.filter((task) => task.kind !== "agent"), ...sources.execTasks]) {
    add({
      id: task.taskId,
      kind: "command",
      program: "Background command",
      task: task.description,
      startedAt: task.startedAt,
    });
  }
  for (const proc of sources.processes) {
    add({
      id: `pid:${proc.pid}`,
      kind: "agent",
      program: proc.program,
      task: proc.task,
      startedAt: proc.startedAt,
      ...(proc.doing ? { doing: proc.doing } : {}),
    });
  }
  return helpers.sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0));
}

/** Each sub-agent's newest action in the history tail: a tool call, or a line of its text. */
function latestSubagentActions(history: readonly BrowserIncomingMessage[], toolUseIds: Set<string>) {
  const latest = new Map<string, string>();
  if (toolUseIds.size === 0) return latest;
  const stop = Math.max(0, history.length - MAX_SCANNED_MESSAGES);
  for (let index = history.length - 1; index >= stop && latest.size < toolUseIds.size; index -= 1) {
    const message = history[index];
    if (message?.type !== "assistant") continue;
    const parent = message.parent_tool_use_id;
    if (!parent || !toolUseIds.has(parent) || latest.has(parent)) continue;
    const blocks = message.message?.content ?? [];
    for (let blockIndex = blocks.length - 1; blockIndex >= 0; blockIndex -= 1) {
      const block = blocks[blockIndex]!;
      const text =
        block.type === "tool_use"
          ? `${block.name} ${buildToolSummary(block.name, block.input ?? {})}`
          : block.type === "text"
            ? markdownToPlainText(block.text)
            : "";
      const line = oneLine(text);
      if (!line) continue;
      latest.set(parent, line);
      break;
    }
  }
  return latest;
}

function oneLine(text: string): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  return collapsed.length > MAX_DOING_LENGTH ? `${collapsed.slice(0, MAX_DOING_LENGTH - 1)}…` : collapsed;
}
