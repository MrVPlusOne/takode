/**
 * A command an agent started with a soft time limit (`takode run --notify-after`
 * or `takode exec --notify-after`) is still running past it. Takode wakes the
 * session so it can check whether the command is progressing or stuck, then
 * keep waiting or stop it; the command itself keeps running. The CLI asks again
 * each time the run time doubles (at 1x, 2x, 4x... the limit).
 */

import { formatQuestJourneyDuration as formatDuration } from "./quest-journey.js";

export const COMMAND_OVERRUN_MESSAGE_SOURCE = { sessionId: "command-overrun", sessionLabel: "Command" } as const;

/** First words of the message, which the feed's chip recognizes. */
export const COMMAND_OVERRUN_MESSAGE_TAG = "[Command running long]";

/** Longest command text the message quotes. */
const MAX_COMMAND_LENGTH = 300;

export interface CommandOverrun {
  /** The command line as the agent gave it. */
  command: string;
  /** How long it has run when this notice is sent: the limit, or a doubling of it. */
  ranMs: number;
  /** The soft limit the agent set. */
  notifyAfterMs: number;
  /** For a `takode exec` command: its id, machine, and whether it still waits for a slot of its pool. */
  job?: { id: string; host: string; queuedFor?: string | null };
}

export function commandOverrunMessage({ command, ranMs, notifyAfterMs, job }: CommandOverrun): string {
  const subject = job ? `${job.id} on ${job.host}` : "Your command";
  const quoted = command.length > MAX_COMMAND_LENGTH ? `${command.slice(0, MAX_COMMAND_LENGTH)}...` : command;
  const state = job?.queuedFor
    ? `It is still waiting for a slot of ${job.queuedFor}.`
    : job
      ? `It is still running. Check whether it is progressing or stuck (\`takode exec logs ${job.id} --tail 50\`), then keep waiting or stop it (\`takode exec kill ${job.id}\`).`
      : "It is still running. Check whether it is progressing or stuck (its output, its CPU use), then keep waiting or stop it.";
  return [
    `${COMMAND_OVERRUN_MESSAGE_TAG} ${subject} has taken ${formatDuration(ranMs)}, past its ${formatDuration(notifyAfterMs)} notify-after limit.`,
    `$ ${quoted}`,
    `${state} If it has not ended by ${formatDuration(ranMs * 2)}, you hear again.`,
  ].join("\n");
}
