import {
  ATTENTION_LANE_TITLE,
  FLOW_TITLE,
  ORDER_SECTION_OF,
  ORDER_SECTION_TITLE,
  type AttentionLane,
  type AttentionListEntry,
} from "../shared/attention-order.js";
import { apiGet, apiPost, err, parseFlags } from "./takode-core.js";
import { waited } from "./takode-your-turn.js";

export const ATTENTION_HELP = `Usage: takode attention list [--leader <session>] [--stale | --stalled] [--json]
       takode attention later <ref> --why "<the user's words>" [--in <duration> | --at <time>] [--leader <session>]

Everything waiting on the user, in the assistant order of their Needs attention
list, read top to bottom. Keep going: what came back in a thread the user wrote in during the last
half hour, latest written first. Your turn (the user's, as their list says it): urgent (a stated time close enough that
putting it off risks missing it, an urgent answer, a reminder that came due), blocked (work paused on it, a person or agent
waiting), then ordinary next steps. To read: every other result the user hasn't
read: real reads and things to try, then quick looks, then new results still waiting for their label.
FYI: unread results that ask nothing. The longest waiting first in each. The user goes through these until they are
empty. Other, with nothing unread in it: Optional
(a marked step nobody waits on, once its result was read), Not yet (a step that
can only be done from a stated time on, until shortly before then), Later (put
off) and In progress (a thread's step while agent work
still runs there, unless the assistant says it stands now). One line per place: what it is, where, the assistant's
label and next step, how long it has waited, whether work is paused on it, and
how often the user put it off.
Only while the assistant order is on (Settings > Notifications).

  --leader <session>   Only one leader's places
  --stale              Only places waiting a day or more
  --stalled            Only questions and Your turn results stalled on the user: waiting through
                       two hours of their online time, or put off twice (oldest first; works with the
                       assistant order off too). Their leaders get one nudge a day about them.
  --json               Machine-readable entries

later (leaders only, and only on the user's word): when the user tells a leader
"later", "not now" or "remind me tomorrow" about something waiting on them, the
leader puts it in the user's Later for them. <ref> is the place's ref from the list:
a question's notification ID (n-N), or a thread (q-N, t-N, main), which goes whole:
its questions, unread results and Your turn. --why quotes the user's words; the item
keeps who put it off and why, and another leader's item tells that leader.
Without a time it stays in Later until something new arrives there, like the user's
own Later > Until something new arrives. With --in 2h, --in 1d, or --at 9am,
"sat 10am" or "2026-12-26 10am" (the server's time zone) it stays until then, then
goes back to its place in the list and the phone is told, like Later > Remind me
later. Your answer saying so doesn't bring a question back. Nothing is marked read.
--leader defaults to the calling leader.

The assistant labels places with \`takode assistant triage\`; list changes nothing.`;

/** `takode attention list` and `takode attention later`. */
export async function handleAttention(base: string, args: string[]): Promise<void> {
  const [subcommand, ...rest] = args;
  if (subcommand === "later") return putOffForUser(base, rest);
  if (subcommand !== "list") err(ATTENTION_HELP);
  const flags = parseFlags(rest);
  const query = new URLSearchParams();
  if (typeof flags.leader === "string") query.set("leader", flags.leader);
  if (flags.stale === true) query.set("stale", "1");
  if (flags.stalled === true) query.set("stalled", "1");
  const suffix = query.size ? `?${query}` : "";
  const { entries } = (await apiGet(base, `/attention${suffix}`, { auth: "optional" })) as {
    entries: Array<AttentionListEntry & { onlineWaitedMs?: number }>;
  };
  if (flags.json === true) {
    console.log(JSON.stringify(entries, null, 2));
    return;
  }
  console.log(formatAttentionList(entries, Date.now()));
}

async function putOffForUser(base: string, args: string[]): Promise<void> {
  const usage =
    'Usage: takode attention later <ref> --why "<the user\'s words>" [--in <duration> | --at <time>] [--leader <session>]';
  const flags = parseFlags(args);
  const ref = args.find((arg, index) => !arg.startsWith("--") && !args[index - 1]?.startsWith("--"));
  if (!ref || typeof flags.why !== "string" || !flags.why.trim()) err(usage);
  if (flags.in !== undefined && flags.at !== undefined) err("Give --in or --at, not both.");
  for (const flag of ["in", "at", "leader"] as const) {
    if (flags[flag] !== undefined && typeof flags[flag] !== "string") err(usage);
  }
  // Times are read on the server, in its time zone, as `takode timer --at` is.
  const result = (await apiPost(base, "/attention/later", {
    ref,
    why: flags.why,
    ...(typeof flags.leader === "string" ? { leader: flags.leader } : {}),
    ...(typeof flags.in === "string" ? { in: flags.in } : {}),
    ...(typeof flags.at === "string" ? { at: flags.at } : {}),
  })) as { until?: number; untilText?: string; deadlineText?: string };
  console.log(
    result.until
      ? `${ref} is in Later until ${result.untilText ?? shortTime(result.until)}, then back in its place.`
      : `${ref} is in Later until something new arrives there.`,
  );
  if (result.deadlineText)
    console.log(
      `That is after its deadline (${result.deadlineText}); it stays out of Urgent until then. Tell the user.`,
    );
}

/** The places under their section and lane headings ("Your turn · Blocked:"), one line each. */
export function formatAttentionList(
  entries: ReadonlyArray<AttentionListEntry & { onlineWaitedMs?: number }>,
  now: number,
): string {
  if (entries.length === 0) return "Nothing is waiting on the user.";
  const lines: string[] = [];
  let heading: string | null = null;
  for (const entry of entries) {
    const title = entry.flow ? FLOW_TITLE : laneHeading(entry.lane);
    if (title !== heading) {
      heading = title;
      lines.push(`${lines.length ? "\n" : ""}${title}:`);
    }
    lines.push(`- ${entryLine(entry, now)}`);
  }
  return lines.join("\n");
}

function laneHeading(lane: AttentionLane): string {
  const section = ORDER_SECTION_TITLE[ORDER_SECTION_OF[lane]];
  return section === ATTENTION_LANE_TITLE[lane] ? section : `${section} · ${ATTENTION_LANE_TITLE[lane]}`;
}

function entryLine(entry: AttentionListEntry & { onlineWaitedMs?: number }, now: number): string {
  const where = [`#${entry.sessionNum ?? "?"}`, entry.thread].filter(Boolean).join(" ");
  const what =
    entry.kind === "question" ? `question "${entry.title}"` : `${entry.kind} "${entry.title || entry.thread}"`;
  const label = entry.label
    ? ` · ${entry.label.effort}, waits ${entry.label.waits}${entry.label.who ? ` (${entry.label.who})` : ""}${entry.label.from ? `, from ${shortTime(entry.label.from)}` : ""}${entry.label.by ? `, by ${shortTime(entry.label.by)}` : ""}: ${entry.label.step}`
    : "";
  const extras = [
    `waiting ${waited(now - entry.since)}`,
    // A thread with several results waits since its oldest; the newest can be much more recent.
    entry.arrivedAt !== undefined && ORDER_SECTION_OF[entry.lane] === "read"
      ? `newest ${waited(now - entry.arrivedAt)} ago`
      : null,
    entry.onlineWaitedMs !== undefined ? `${waited(entry.onlineWaitedMs)} of it while the user was online` : null,
    entry.paused ? "work paused on it" : null,
    entry.notNowCount ? `put off ${entry.notNowCount}x` : null,
    entry.laterUntil ? `in Later until ${shortTime(entry.laterUntil)}` : null,
    entry.yourTurn ? `Your turn: ${entry.yourTurn}` : null,
    entry.ref ? `ref ${entry.ref}` : null,
  ].filter(Boolean);
  return `${where} ${what}${label} (${extras.join(" · ")})`;
}

function shortTime(at: number): string {
  return new Date(at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}
