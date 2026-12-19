import type { YourMoveListEntry } from "../shared/your-move.js";
import { parseActivityTime } from "./takode-activity.js";
import { apiGet, apiPost, err, parseFlags } from "./takode-core.js";

export const YOUR_MOVE_HELP = `Usage: takode your-move [--older-than <duration>] [--json]
       takode your-move clear <q-N|t-N|main> --why "<the user's words, or the evidence>" [--leader <session>]
       takode your-move looks-done <q-N|t-N|main> --why "<the evidence>" [--leader <session>]
       takode your-move restore <q-N|t-N|main> [--leader <session>]

Threads whose next step is the user's ("Your move"), across every leader: a result
the user asked for arrived (research, a brainstorm, an investigation they wanted in
order to decide or continue), and they still have to read it and respond. Each
leader's Scribe sets these marks; they end when the user replies there, comments on
the result or taps Dismiss, or an agent clears one (see clear). Oldest first, one line
each with the Scribe's note and a link to the result.

  --older-than 1d   Only marks set at least this long ago (m, h or d)
  --json            Machine-readable entries

clear: the user's step is settled, so clear its mark, on any leader's thread, without
asking. Do it when the user told you the thread is done or needs no more reading, or
when you see clear evidence outside Takode that the user took the step: their own
Slack message, a colleague stating what the user decided, the decided work under way.
--why quotes the user's words or the evidence briefly, with its source ("Sam in #evals:
after talking it over with the user, the grader goes into Monday's run"). Tell the
user you cleared it and why. The mark keeps who cleared it and why, its leader hears
of it, and its Scribe won't mark that result again.

looks-done: the evidence only suggests the step was taken (a colleague's update that
implies a decision without stating it). It shows on the mark beside Dismiss, so the user
settles it with one tap. Use it instead of leaving the evidence only in a report.

restore: undo, when the user says a mark was cleared wrongly; reopens it as it was.

Colleagues' messages only ever end or annotate a mark the user already had; they never
create work. --leader is needed only when two leaders have the same thread (main)
marked. Scribes set and clear marks with \`takode scribe your-move\`; setting one stays
theirs.`;

/** `takode your-move`: the open marks across leaders, or `clear`, `looks-done` or `restore` one. */
export async function handleYourMove(base: string, args: string[]): Promise<void> {
  if (args[0] === "clear" || args[0] === "looks-done" || args[0] === "restore") {
    return actOnYourMove(base, args[0], args.slice(1));
  }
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

async function actOnYourMove(base: string, action: "clear" | "looks-done" | "restore", args: string[]): Promise<void> {
  const why = action === "restore" ? "" : ' --why "<the user\'s words, or the evidence>"';
  const usage = `Usage: takode your-move ${action} <q-N|t-N|main>${why} [--leader <session>]`;
  const flags = parseFlags(args);
  const thread = args.find((arg, index) => !arg.startsWith("--") && !args[index - 1]?.startsWith("--"));
  if (!thread) err(usage);
  if (action !== "restore" && (typeof flags.why !== "string" || !flags.why.trim())) err(usage);
  const result = (await apiPost(base, `/your-move/${action}`, {
    thread,
    ...(action !== "restore" ? { why: flags.why } : {}),
    ...(typeof flags.leader === "string" ? { leader: flags.leader } : {}),
  })) as { cleared?: boolean; noted?: boolean; restored?: boolean; leader?: string; note?: string };
  if (action === "clear") {
    console.log(
      result.cleared
        ? `Cleared ${thread}'s Your move (${result.leader}'s thread).`
        : `${thread} had no open Your move.`,
    );
  } else if (action === "looks-done") {
    console.log(
      result.noted
        ? `Noted on ${thread}'s Your move (${result.leader}'s thread): the user sees it beside Dismiss.`
        : `${thread} had no open Your move.`,
    );
  } else {
    console.log(
      result.restored
        ? `Restored ${thread}'s Your move: ${result.note}`
        : `${thread} has no cleared Your move to restore.`,
    );
  }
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
      const looksDone = entry.looksDone ? ` (looks done: ${entry.looksDone})` : "";
      return `- ${leader} · ${entry.thread}${title} · waiting ${waited(now - entry.setAt)}${snoozed}: ${entry.note}${looksDone}${link}`;
    })
    .join("\n");
}

export function waited(ms: number): string {
  const hours = Math.floor(ms / 3_600_000);
  if (hours < 1) return `${Math.max(1, Math.floor(ms / 60_000))}m`;
  if (hours < 48) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}
