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
 * that were watching them: a timer checking the stopped command's machine that
 * was created while it ran. A machine where another of the session's commands
 * still runs keeps its timers, since they may watch that one; the message names
 * them instead. A timer watching something else is cancelled too and named, so
 * the session can create it again.
 */
export async function reportCallerGoneStops(stopped: readonly ExecJob[], deps: CallerGoneReportDeps): Promise<void> {
  const now = deps.now?.() ?? Date.now();
  const bySession = new Map<string, ExecJob[]>();
  for (const job of stopped) bySession.set(job.sessionId, [...(bySession.get(job.sessionId) ?? []), job]);
  for (const [sessionId, jobs] of bySession) {
    const stoppedIds = new Set(jobs.map((job) => job.id));
    const busyHosts = new Set(
      deps
        .liveCommands(sessionId)
        .filter((job) => !stoppedIds.has(job.id))
        .map((job) => job.host.toLowerCase()),
    );
    const watching = (deps.timers?.listTimers(sessionId) ?? []).filter((timer) => {
      const host = timer.check?.host.toLowerCase();
      return jobs.some((job) => job.host.toLowerCase() === host && timer.createdAt >= job.startedAt);
    });
    const kept = watching.filter((timer) => busyHosts.has(timer.check!.host.toLowerCase()));
    const cancelled = watching.filter((timer) => !kept.includes(timer));
    for (const timer of cancelled) await deps.timers?.cancelTimer(sessionId, timer.id, { notify: false });
    const commands: StoppedCommand[] = jobs.map((job) => ({
      id: job.id,
      host: job.host,
      command: job.command,
      ranMs: now - job.startedAt,
    }));
    const message = commandStoppedMessage({
      commands,
      cancelledTimers: cancelled.map(({ id, title }) => ({ id, title })),
      keptTimers: kept.map(({ id, title }) => ({ id, title })),
    });
    deps.inject(sessionId, message, COMMAND_STOPPED_MESSAGE_SOURCE);
  }
}
