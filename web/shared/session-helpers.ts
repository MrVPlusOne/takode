/**
 * Helpers a session runs inside its own process, which no board or session list names:
 * sub-agents, background commands, and agent CLIs its commands started (`codex exec`,
 * `claude -p`). Only the ones still running are listed; a finished helper drops out.
 */
export interface SessionHelper {
  /** Stable while it runs: the backend's task or child id, or `pid:<pid>` for a process. */
  id: string;
  /**
   * `subagent`: a Claude sub-agent or a Codex native child agent. `command`: a background
   * command (a shell, `takode exec`). `agent`: an agent CLI one of the session's commands started.
   */
  kind: "subagent" | "command" | "agent";
  /** What started it, such as `codex exec`, `claude -p` or `Claude sub-agent`. */
  program: string;
  /** What it was asked to do: its description, or the start of its prompt; empty when unknown. */
  task: string;
  /** When it started, or when Takode first saw it; null when unknown. */
  startedAt: number | null;
  /** Its latest action when Takode can see one: a sub-agent's latest tool call, an agent CLI's running command. */
  doing?: string;
}

export interface SessionHelpers {
  sessionId: string;
  /** Oldest first. */
  helpers: SessionHelper[];
}

/** An agent CLI found among the processes a session's backend started, as its machine reports it. */
export interface AgentHelperProcess {
  pid: number;
  /** The CLI and how it runs, such as `codex exec` or `claude -p`. */
  program: string;
  /** The start of its prompt argument, or its output file's name when the prompt came another way. */
  task: string;
  startedAt: number;
  /** Its latest progress message (`codex exec` writing to a file), else the shell command it runs now. */
  doing?: string;
}
