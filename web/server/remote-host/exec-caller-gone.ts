import {
  COMMAND_STOPPED_MESSAGE_SOURCE,
  commandStoppedMessage,
  type StoppedCommand,
} from "../../shared/command-stopped.js";
import type { ExecJob } from "../../shared/host-exec.js";
import type { SessionTimer } from "../timer-types.js";

export interface CallerGoneReportDeps {
  /** The session timers; without them no timer is cancelled. */
  timers: {
    listTimers(sessionId: string): readonly SessionTimer[];
    cancelTimer(sessionId: string, timerId: string, options?: { notify?: boolean }): Promise<boolean>;
  } | null;
  /** The session's commands still running or waiting for a slot. */
  liveCommands(sessionId: string): readonly ExecJob[];
  inject(sessionId: string, text: string, source: typeof COMMAND_STOPPED_MESSAGE_SOURCE): void;
  now?: () => number;
}

/**
 * Tell each session whose `takode exec` commands Takode stopped because their
 * caller went away, in one message per session, and cancel its check timers
 * that were watching them. A timer counts as watching a stopped command when it
 * checks the same machine, was created while the command ran, and its check
 * names the command's id or a path from its command line (the log it writes,
 * the folder it runs in). It is kept, and named for the session to judge, when
 * its check also names a command of the session that still runs, or when the
 * stopped command started background processes (`nohup`, `setsid`, `&`) that
 * may outlive it. Other timers on that machine made since the command started
 * are named but kept.
 */
export async function reportCallerGoneStops(stopped: readonly ExecJob[], deps: CallerGoneReportDeps): Promise<void> {
  const now = deps.now?.() ?? Date.now();
  const bySession = new Map<string, ExecJob[]>();
  for (const job of stopped) bySession.set(job.sessionId, [...(bySession.get(job.sessionId) ?? []), job]);
  for (const [sessionId, jobs] of bySession) {
    const stoppedIds = new Set(jobs.map((job) => job.id));
    const live = deps.liveCommands(sessionId).filter((job) => !stoppedIds.has(job.id));
    const cancelled: SessionTimer[] = [];
    const kept: SessionTimer[] = [];
    for (const timer of deps.timers?.listTimers(sessionId) ?? []) {
      const check = timer.check;
      const candidates = jobs.filter(
        (job) => check && job.host.toLowerCase() === check.host.toLowerCase() && timer.createdAt >= job.startedAt,
      );
      if (!check || candidates.length === 0) continue;
      const watchesStopped = candidates.some((job) => !detaches(job.command) && checkNamesCommand(check.command, job));
      const watchesLive = live.some((job) => checkNamesCommand(check.command, job));
      (watchesStopped && !watchesLive ? cancelled : kept).push(timer);
    }
    for (const timer of cancelled) await deps.timers?.cancelTimer(sessionId, timer.id, { notify: false });
    const commands: StoppedCommand[] = jobs.map((job) => ({
      id: job.id,
      host: job.host,
      command: job.command,
      ranMs: now - job.startedAt,
      ...(detaches(job.command) ? { detached: true } : {}),
    }));
    const message = commandStoppedMessage({
      commands,
      cancelledTimers: cancelled.map(({ id, title }) => ({ id, title })),
      keptTimers: kept.map(({ id, title }) => ({ id, title })),
    });
    deps.inject(sessionId, message, COMMAND_STOPPED_MESSAGE_SOURCE);
  }
}

/** Absolute or home paths in a command line, apart from devices and bare top-level folders. */
const PATH_PATTERN = /(?:~|\/)[\w.@%+=:,~-]*(?:\/[\w.@%+=:,~-]+)+/g;

/** Whether a timer's check names the command: its job id, or a path its command line uses. */
function checkNamesCommand(check: string, job: ExecJob): boolean {
  if (check.includes(job.id)) return true;
  return (job.command.match(PATH_PATTERN) ?? [])
    .map((path) => path.replace(/\/+$/, ""))
    .filter((path) => !/^\/(?:dev|proc)\//.test(path) && path.split("/").filter(Boolean).length >= 2)
    .some((path) => check.includes(path));
}

/** Whether a command line starts processes that outlive it: `nohup`, `setsid`, `disown` or a lone `&`. */
function detaches(command: string): boolean {
  return /\b(?:nohup|setsid|disown)\b|(?<![&>|<])&(?![&>])/.test(command);
}
