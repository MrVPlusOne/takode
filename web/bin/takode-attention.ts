import { ATTENTION_LANE_TITLE, type AttentionLane, type AttentionListEntry } from "../shared/attention-order.js";
import { apiGet, err, parseFlags } from "./takode-core.js";
import { waited } from "./takode-your-move.js";

export const ATTENTION_HELP = `Usage: takode attention list [--leader <session>] [--stale] [--json]

Everything waiting on the user, in the assistant order of their Needs attention
list: Now (a stated time close, an urgent answer, a reminder that came due), New
(not looked at yet, paused work first), then what they looked at and left under
Quick, Errands and Think, Later (put off with Not now), Waiting on agents (the
next step waits on work still running) and FYI (results that ask nothing). One
line per place: what it is, where, the Scribe's label and next step, how long it
has waited, whether work is paused on it, and how often the user put it off.
Only while the assistant order is on (Settings > Notifications).

  --leader <session>   Only one leader's places
  --stale              Only places waiting a day or more
  --json               Machine-readable entries

Scribes label places with \`takode scribe triage\`; nothing here changes them.`;

/** `takode attention list`. */
export async function handleAttention(base: string, args: string[]): Promise<void> {
  const [subcommand, ...rest] = args;
  if (subcommand !== "list") err(ATTENTION_HELP);
  const flags = parseFlags(rest);
  const query = new URLSearchParams();
  if (typeof flags.leader === "string") query.set("leader", flags.leader);
  if (flags.stale === true) query.set("stale", "1");
  const suffix = query.size ? `?${query}` : "";
  const { entries } = (await apiGet(base, `/attention${suffix}`, { auth: "optional" })) as {
    entries: AttentionListEntry[];
  };
  if (flags.json === true) {
    console.log(JSON.stringify(entries, null, 2));
    return;
  }
  console.log(formatAttentionList(entries, Date.now()));
}

/** The places under their lane headings, one line each. */
export function formatAttentionList(entries: readonly AttentionListEntry[], now: number): string {
  if (entries.length === 0) return "Nothing is waiting on the user.";
  const lines: string[] = [];
  let lane: AttentionLane | null = null;
  for (const entry of entries) {
    if (entry.lane !== lane) {
      lane = entry.lane;
      lines.push(`${lines.length ? "\n" : ""}${ATTENTION_LANE_TITLE[lane]}:`);
    }
    lines.push(`- ${entryLine(entry, now)}`);
  }
  return lines.join("\n");
}

function entryLine(entry: AttentionListEntry, now: number): string {
  const where = [`#${entry.sessionNum ?? "?"}`, entry.thread].filter(Boolean).join(" ");
  const what =
    entry.kind === "question" ? `question "${entry.title}"` : `${entry.kind} "${entry.title || entry.thread}"`;
  const label = entry.label
    ? ` · ${entry.label.effort}, waits ${entry.label.waits}${entry.label.by ? `, by ${shortTime(entry.label.by)}` : ""}: ${entry.label.step}`
    : "";
  const extras = [
    `waiting ${waited(now - entry.since)}`,
    entry.paused ? "work paused on it" : null,
    entry.notNowCount ? `put off ${entry.notNowCount}x` : null,
    entry.yourMove ? `Your move: ${entry.yourMove}` : null,
    entry.ref ? `ref ${entry.ref}` : null,
  ].filter(Boolean);
  return `${where} ${what}${label} (${extras.join(" · ")})`;
}

function shortTime(at: number): string {
  return new Date(at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}
