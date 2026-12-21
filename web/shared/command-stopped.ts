/**
 * Takode stopped `takode exec` commands because nothing waited for them any
 * more: the process waiting for each one ended without stopping it (a Takode
 * restart ends an agent's background shells, for example) and nothing asked
 * about it for 5 minutes. The session that ran them hears it once, with the
 * timers Takode cancelled because they were watching them.
 */

import { formatQuestJourneyDuration as formatDuration } from "./quest-journey.js";

export const COMMAND_STOPPED_MESSAGE_SOURCE = { sessionId: "command-stopped", sessionLabel: "Command" } as const;

/** First words of the message, which the feed's chip recognizes. */
export const COMMAND_STOPPED_MESSAGE_TAG = "[Command stopped]";

/** Longest command text the message quotes. */
const MAX_COMMAND_LENGTH = 200;

export interface StoppedCommand {
  id: string;
  host: string;
  command: string;
  /** How long it ran, or waited for a slot, before it was stopped. */
  ranMs: number;
  /** It started background processes (`nohup`, `setsid`, `&`), which may still be running. */
  detached?: boolean;
}

export interface StoppedCommandTimer {
  id: string;
  title: string;
}

export interface CommandStopped {
  commands: StoppedCommand[];
  /** Check timers that named a stopped command (its id or a path it used), which Takode cancelled. */
  cancelledTimers: StoppedCommandTimer[];
  /** Other check timers on those machines, made while the commands ran, which Takode kept. */
  keptTimers: StoppedCommandTimer[];
}

export function commandStoppedMessage({ commands, cancelledTimers, keptTimers }: CommandStopped): string {
  const [only] = commands;
  const subject =
    commands.length === 1 && only
      ? `${only.id} on ${only.host} was stopped: nothing was waiting for it`
      : `${commands.length} of your commands were stopped: nothing was waiting for them`;
  const lines = [
    `${COMMAND_STOPPED_MESSAGE_TAG} ${subject} any more.`,
    ...commands.map((command) => {
      const quoted =
        command.command.length > MAX_COMMAND_LENGTH
          ? `${command.command.slice(0, MAX_COMMAND_LENGTH)}...`
          : command.command;
      return `- ${command.id} on ${command.host}, after ${formatDuration(command.ranMs)}: \`${quoted.replaceAll("`", "'")}\``;
    }),
    "",
    `The process waiting for ${commands.length === 1 ? "it" : "each one"} (a background shell or a sub-agent, say) ended without stopping it, as when a Takode restart or update ends your process, and nothing asked about it for 5 minutes, so Takode stopped it. Seeing it still running before then did not mean it had survived. Rerun what you still need, after checking what it already did: \`takode exec logs <id>\` has its output.`,
  ];
  const detached = commands.filter((command) => command.detached).map((command) => command.id);
  if (detached.length > 0) {
    lines.push(
      "",
      `${detached.join(" and ")} started processes in the background (\`nohup\`, \`setsid\` or \`&\`), which may still be running: check before you rerun ${detached.length === 1 ? "it" : "them"}.`,
    );
  }
  if (cancelledTimers.length > 0) {
    lines.push(
      "",
      `Cancelled ${cancelledTimers.length === 1 ? "your timer" : "your timers"} whose check named ${commands.length === 1 ? "it" : "one of them"} (its id or a path it used): ${formatTimers(cancelledTimers)}. Create a timer again for whatever you rerun.`,
    );
  }
  if (keptTimers.length > 0) {
    lines.push(
      "",
      `Kept ${formatTimers(keptTimers)}, made on ${commands.length === 1 ? "its machine" : "their machines"} while ${commands.length === 1 ? "it" : "they"} ran: ${keptTimers.length === 1 ? "it may be" : "they may be"} watching ${commands.length === 1 ? "it" : "them"} or something else. Cancel any that watched a stopped command.`,
    );
  }
  return lines.join("\n");
}

function formatTimers(timers: StoppedCommandTimer[]): string {
  return timers.map((timer) => `${timer.id} "${timer.title}"`).join(", ");
}
