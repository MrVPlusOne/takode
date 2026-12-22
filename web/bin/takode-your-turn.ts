import type { YourTurnClearedEntry, YourTurnListEntry } from "../shared/your-turn.js";
import { parseActivityTime } from "./takode-activity.js";
import { apiGet, apiPost, err, parseFlags } from "./takode-core.js";

export const YOUR_TURN_HELP = `Usage: takode your-turn [--older-than <duration>] [--json]
       takode your-turn clear <q-N|t-N|main> --why "<the user's words, or the evidence>" [--leader <session>]
       takode your-turn looks-done <q-N|t-N|main> --why "<the evidence>" [--leader <session>]
       takode your-turn restore <q-N|t-N|main> [--leader <session>]
       takode your-turn cleared [--since <duration>] [--json]

Threads whose next step is the user's ("Your turn"), across every leader: a result
the user asked for arrived (research, a brainstorm, an investigation they wanted in
order to decide or continue), and they still have to read it and respond. The
assistant sets these marks; they end when the user replies there, comments on the
result or taps Dismiss, or when a mark is cleared (below). Oldest first, one line
each with the assistant's note and a link to the result.

  --older-than 1d   Only marks set at least this long ago (m, h or d)
  --json            Machine-readable entries

clear: the step is settled, so clear its mark, on any leader's thread. Any agent may
when the user told it the thread is done or needs no more reading (--why quotes their
words). The assistant, and agents whose job is checking (a daily briefing, a Slack checker),
also clear on clear evidence the user took the step: other work that settles it, their
own Slack message, a colleague stating what the user decided. --why quotes it briefly
with who and where ("Sam in #evals: after talking it over with the user, the grader
goes into Monday's run"). The mark keeps who cleared it and why, its leader hears of
it (unless the assistant cleared it), and the assistant won't mark that result again.

looks-done: the evidence only suggests the step was taken (a decision implied, not
stated). It shows on the mark beside Dismiss, so the user settles it with one tap.

restore: undo, when the user says a mark was cleared wrongly; reopens it as it was.

cleared: marks agents cleared, with who and why (--since 1d: in that window), so a
briefing can tell the user and offer restore.

Colleagues' messages only ever end or annotate a mark the user already had; they never
create work. --leader is needed only when two leaders have the same thread (main)
marked. The assistant sets marks with \`takode assistant your-turn\`; setting one stays its job.`;

type YourTurnAction = "clear" | "looks-done" | "restore";
const ACTIONS: readonly string[] = ["clear", "looks-done", "restore"];

/** `takode your-turn`: the open marks across leaders, the ones agents cleared, or an action on one. */
export async function handleYourTurn(base: string, args: string[]): Promise<void> {
  if (ACTIONS.includes(args[0] ?? "")) return actOnYourTurn(base, args[0] as YourTurnAction, args.slice(1));
  if (args[0] === "cleared") return listCleared(base, args.slice(1));
  const flags = parseFlags(args);
  const now = Date.now();
  const setBefore = durationAgo(flags["older-than"], "--older-than", now);
  const { entries } = (await apiGet(base, "/your-turn", { auth: "optional" })) as { entries: YourTurnListEntry[] };
  const shown = entries.filter((entry) => entry.setAt <= setBefore);
  if (flags.json === true) {
    console.log(JSON.stringify(shown, null, 2));
    return;
  }
  console.log(formatYourTurnList(shown, now));
}

async function listCleared(base: string, args: string[]): Promise<void> {
  const flags = parseFlags(args);
  const now = Date.now();
  const since = flags.since === undefined ? 0 : durationAgo(flags.since, "--since", now);
  const { entries } = (await apiGet(base, `/your-turn/cleared?since=${since}`, { auth: "optional" })) as {
    entries: YourTurnClearedEntry[];
  };
  if (flags.json === true) {
    console.log(JSON.stringify(entries, null, 2));
    return;
  }
  console.log(formatClearedList(entries, now));
}

/** The time `value` (a duration such as 12h or 1d) before `now`; Infinity when absent. */
function durationAgo(value: unknown, flag: string, now: number): number {
  if (value === undefined) return Infinity;
  if (typeof value !== "string" || !/^\d+(\.\d+)?[mhd]$/.test(value.trim())) {
    err(`${flag} takes a duration such as 12h or 1d.`);
  }
  return parseActivityTime(value as string, now);
}

async function actOnYourTurn(base: string, action: YourTurnAction, args: string[]): Promise<void> {
  const why = action === "restore" ? "" : ' --why "..."';
  const usage = `Usage: takode your-turn ${action} <q-N|t-N|main>${why} [--leader <session>]`;
  const flags = parseFlags(args);
  const thread = args.find((arg, index) => !arg.startsWith("--") && !args[index - 1]?.startsWith("--"));
  if (!thread) err(usage);
  if (action !== "restore" && (typeof flags.why !== "string" || !flags.why.trim())) err(usage);
  const result = (await apiPost(base, `/your-turn/${action}`, {
    thread,
    ...(action !== "restore" ? { why: flags.why } : {}),
    ...(typeof flags.leader === "string" ? { leader: flags.leader } : {}),
  })) as {
    cleared?: boolean;
    noted?: boolean;
    restored?: boolean;
    leader?: string;
    note?: string;
  };
  const none = `${thread} had no open Your turn.`;
  const outcome: Record<YourTurnAction, string> = {
    clear: result.cleared ? `Cleared ${thread}'s Your turn (${result.leader}'s thread).` : none,
    "looks-done": result.noted
      ? `Noted on ${thread}'s Your turn (${result.leader}'s thread): the user sees it beside Dismiss.`
      : none,
    restore: result.restored
      ? `Restored ${thread}'s Your turn: ${result.note}`
      : `${thread} has no cleared Your turn to restore.`,
  };
  console.log(outcome[action]);
}

/** One line per mark: leader, thread and title, the note, how long it has waited, the link. */
export function formatYourTurnList(entries: readonly YourTurnListEntry[], now: number): string {
  if (entries.length === 0) return "No threads are waiting on the user's turn.";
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

/** One line per cleared mark: when, leader, thread and title, the note, who cleared it and why. */
export function formatClearedList(entries: readonly YourTurnClearedEntry[], now: number): string {
  if (entries.length === 0) return "No Your turn marks were cleared by agents.";
  return entries
    .map((entry) => {
      const leader = `#${entry.leaderNum ?? "?"}${entry.leaderName ? ` ${entry.leaderName}` : ""}`;
      const title = entry.title ? ` "${entry.title}"` : "";
      return `- ${waited(now - entry.clearedAt)} ago · ${leader} · ${entry.thread}${title} (${entry.note}): ${entry.clearedBy}: ${entry.why}`;
    })
    .join("\n");
}
