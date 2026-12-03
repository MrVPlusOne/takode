/**
 * `takode run`: run a command here with a soft time limit. When the command is
 * still running past it, Takode wakes this session to check on it; the command
 * keeps running. `takode exec --notify-after` does the same for commands on
 * other machines.
 */

import { spawn } from "node:child_process";
import { constants } from "node:os";
import { parseDuration } from "../server/timer-parse.js";
import { apiDelete, apiPost, err, postWithRetry } from "./takode-core.js";

export const RUN_HELP = `Usage: takode run --notify-after <duration> -- <command...>

Run a command here (same folder, environment, input and output; the exit code
is the command's) and wake this session if it is still running after
<duration>, such as 10m or 1h30m. Set it near how long you expect the command
to take, not to a safe upper bound. Past it, the command keeps running and
you get a message saying so: check whether it is progressing or stuck, then
keep waiting or stop it. You hear again each time its run time doubles (2x,
4x... the limit). A command that ends before the limit sends nothing. Until
the limit, the work board counts your idle wait on it as waiting, not stalled.
Stopping takode run (Ctrl-C, a tool timeout) stops the command.

Use it for commands you run in the background or that you expect to take a
while; keep your tool's own timeout generous, since the limit is what wakes
you. The message goes to this session's main agent, also for a command a
sub-agent runs.

One argument after -- runs as a shell command line ('make -j4 && make test');
several run as that program and its arguments, without a shell. For a command
on another machine, use takode exec --notify-after.`;

export async function handleRun(base: string, args: string[]): Promise<void> {
  const separator = args.indexOf("--");
  const options = separator === -1 ? args : args.slice(0, separator);
  const command = separator === -1 ? [] : args.slice(separator + 1);
  if (options.includes("--help") || options.includes("-h")) {
    console.log(RUN_HELP);
    return;
  }
  const unknown = options.find((arg, index) => arg !== "--notify-after" && options[index - 1] !== "--notify-after");
  if (unknown) err(`Unknown option ${unknown}\n${RUN_HELP}`);
  const limit = options[options.indexOf("--notify-after") + 1];
  if (!options.includes("--notify-after") || !limit || command.length === 0) err(RUN_HELP);

  const overrun = { command: command.join(" "), notifyAfterMs: parseNotifyAfter(limit) };
  // Until it ends, the command is one of this session's background jobs, expected to take that long,
  // so the work board doesn't report the waiting session as stalled. Failing that never stops it.
  const run = (await apiPost(base, "/takode/runs", overrun).catch((error: Error) => {
    console.error(`[takode] could not tell Takode the command is running: ${error.message}`);
    return null;
  })) as { id: string } | null;
  const stopNotices = notifyWhenOverrun(base, overrun);
  const exitCode = await runHere(command);
  stopNotices();
  if (run) await apiDelete(base, `/takode/runs/${run.id}`).catch(() => {});
  process.exit(exitCode);
}

/** `--notify-after`'s duration in milliseconds, or the CLI's error for a malformed one. */
export function parseNotifyAfter(value: string): number {
  try {
    return parseDuration(value);
  } catch (error) {
    err(`--notify-after: ${(error as Error).message}`);
  }
}

/**
 * Wake this session when a command is still going after `notifyAfterMs`, and
 * again each time its run time doubles. Call the returned function once the
 * command ends. A failed notice is reported on stderr and never stops the
 * command.
 */
export function notifyWhenOverrun(
  base: string,
  overrun: { command: string; notifyAfterMs: number; jobId?: string },
): () => void {
  const startedAt = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = (ranMs: number) => {
    timer = setTimeout(
      () => {
        postWithRetry(base, "/takode/command-overrun", { ...overrun, ranMs }).catch((error: Error) =>
          console.error(`[takode] could not report that the command is running long: ${error.message}`),
        );
        schedule(ranMs * 2);
      },
      Math.max(0, startedAt + ranMs - Date.now()),
    );
  };
  schedule(overrun.notifyAfterMs);
  return () => clearTimeout(timer);
}

/**
 * Run a command here with this process's input and output, passing on the
 * signals this process gets. One argument runs as a shell command line,
 * several as a program and its arguments. Resolves to its exit code, 128 +
 * the signal number when a signal ended it.
 */
export function runHere(command: string[], env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const child =
    command.length === 1
      ? spawn("/bin/sh", ["-c", command[0]!], { stdio: "inherit", env })
      : spawn(command[0]!, command.slice(1), { stdio: "inherit", env });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => child.kill(signal));
  return new Promise<number>((resolve) => {
    child.once("error", (error) => {
      console.error(`[takode] could not start ${command[0]}: ${error.message}`);
      resolve(127);
    });
    child.once("exit", (code, signal) =>
      resolve(signal ? 128 + (constants.signals[signal as keyof typeof constants.signals] ?? 0) : (code ?? 1)),
    );
  });
}
