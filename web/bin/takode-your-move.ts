import type { YourMoveListEntry } from "../shared/your-move.js";
import { parseActivityTime } from "./takode-activity.js";
import { apiGet, err, parseFlags } from "./takode-core.js";

export const YOUR_MOVE_HELP = `Usage: takode your-move [--older-than <duration>] [--json]

Threads whose next step is the user's ("Your move"), across every leader: a result
the user asked for arrived (research, a brainstorm, an investigation they wanted in
order to decide or continue), and they still have to read it and respond. Each
leader's Scribe sets these marks; they end when the user replies there, comments on
the result, taps Done, or the Scribe sees it handled elsewhere. Oldest first, one
line each with the Scribe's note and a link to the result.

  --older-than 1d   Only marks set at least this long ago (m, h or d)
  --json            Machine-readable entries

Scribes set and clear marks with \`takode scribe your-move\`.`;

/** `takode your-move`: the open marks across leaders. */
export async function handleYourMove(base: string, args: string[]): Promise<void> {
  const flags = parseFlags(args);
  const now = Date.now();
  const olderThan = flags["older-than"];
  if (olderThan !== undefined && (typeof olderThan !== "string" || !/^\d+(\.\d+)?[mhd]$/.test(olderThan.trim()))) {
    err("--older-than takes a duration such as 12h or 1d.");
  }
  const setBefore = typeof olderThan === "string" ? parseActivityTime(olderThan, now) : Infinity;
  const { entries } = (await apiGet(base, "/your-move", { auth: "optional" })) as { entries: YourMoveListEntry[] };
  const shown = entries.filter((entry) => entry.setAt <= setBefore);
  if (flags.json === true) {
    console.log(JSON.stringify(shown, null, 2));
    return;
  }
  console.log(formatYourMoveList(shown, now));
}

/** One line per mark: leader, thread and title, the note, how long it has waited, the link. */
export function formatYourMoveList(entries: readonly YourMoveListEntry[], now: number): string {
  if (entries.length === 0) return "No threads are waiting on the user's move.";
  return entries
    .map((entry) => {
      const leader = `#${entry.leaderNum ?? "?"}${entry.leaderName ? ` ${entry.leaderName}` : ""}`;
      const title = entry.title ? ` "${entry.title}"` : "";
      const snoozed =
        entry.snoozedUntil && entry.snoozedUntil > now
          ? ` (snoozed until ${new Date(entry.snoozedUntil).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })})`
          : "";
      const link =
        entry.leaderNum != null && entry.messageIndex !== undefined
          ? ` [result](session:${entry.leaderNum}:${entry.messageIndex})`
          : "";
      return `- ${leader} · ${entry.thread}${title} · waiting ${waited(now - entry.setAt)}${snoozed}: ${entry.note}${link}`;
    })
    .join("\n");
}

function waited(ms: number): string {
  const hours = Math.floor(ms / 3_600_000);
  if (hours < 1) return `${Math.max(1, Math.floor(ms / 60_000))}m`;
  if (hours < 48) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}
