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
 * names the command's id or a whole path the command uses (the log it writes,
 * a file in the folder it `cd`s into; see {@link checkNamesCommand}). It is kept, and named for the session to judge, when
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

/** Absolute or home paths, unless they follow `source`/`.` or are a `VAR=` value (shared setup, not this command's files). */
const PATH_PATTERN = /(?<![\w.~/=-])(?<!(?:^|[\s;&|(])(?:source|\.) +)(?:~|\/)[\w.@%+:,~-]*(?:\/[\w.@%+:,~-]+)+/g;
/** Folders the command `cd`s into. */
const CD_PATTERN = /\bcd +((?:~|\/)[\w.@%+:,~/-]*)/g;
/** Relative file names: a word with a slash or an extension, such as `run.log` or `host/build.sh`. */
const RELATIVE_FILE_PATTERN = /(?<![\w.~/=$-])(?:[\w@%+-][\w.@%+-]*\/)*[\w@%+-][\w@%+-]*\.[\w.-]*\w(?![\w./-])/g;

/**
 * Whether a timer's check names the command: its job id, or a whole path the
 * command uses. A `cd` folder counts only joined with the relative files the
 * command names there, since a project or home folder says nothing about which
 * of its files a timer watches.
 */
function checkNamesCommand(check: string, job: ExecJob): boolean {
  if (new RegExp(`(?<![\\w-])${escapeRegExp(job.id)}(?![\\w-])`).test(check)) return true;
  const folders = [...job.command.matchAll(CD_PATTERN)].map((match) => match[1]!.replace(/\/+$/, ""));
  const relative = job.command.replace(CD_PATTERN, " ").match(RELATIVE_FILE_PATTERN) ?? [];
  const paths = [
    ...(job.command.replace(CD_PATTERN, " ").match(PATH_PATTERN) ?? []),
    ...folders.flatMap((folder) => relative.map((file) => `${folder}/${file}`)),
  ]
    .map((path) => path.replace(/\/+$/, ""))
    .filter((path) => !/^\/(?:dev|proc)\//.test(path) && path.split("/").filter(Boolean).length >= 2);
  return paths.some((path) => new RegExp(`(?<![\\w.~/-])${escapeRegExp(path)}(?![\\w./-])`).test(check));
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Whether a command line starts processes that outlive it: `nohup`, `setsid`, `disown` or a lone `&`. */
function detaches(command: string): boolean {
  return /\b(?:nohup|setsid|disown)\b|(?<![&>|<])&(?![&>])/.test(command);
}
