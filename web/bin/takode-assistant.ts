import { apiGet, apiPost, err, parseFlags, readOptionTextFile } from "./takode-core.js";
import {
  ATTENTION_EFFORTS,
  ATTENTION_STEP_MAX_LENGTH,
  ATTENTION_WAITS,
  ATTENTION_WHO_MAX_LENGTH,
  type AttentionEffort,
  type AttentionTriageLine,
  type AttentionWaits,
} from "../shared/attention-triage.js";

export const ASSISTANT_HELP = `Usage: takode assistant <command> ...

The assistant is one agent for the whole server that keeps the user's Threads list in
order across every leader (thread names, a line per result, what each item needs from
the user, Your turn marks) and reminds leaders of what slips. Takode sends it what
changed by itself. It makes no technical decisions and never acts for the user. To
talk to it, message it: takode send <its session> "...".

For anyone:
  takode assistant status [--json]                         What it is doing, the user's instructions
  takode assistant instructions [--leader <N>] "<text>"    Set the user's lasting instructions for it, or
                                                           for one leader's items (replaces them; ""
                                                           clears them)
  takode assistant pause | resume                          Stop or restart its updates

For the assistant (items belong to one leader: --leader <N> names it):
  takode assistant brief                                   Your brief
  takode assistant name <t-N> "<name>"                     Name a thread the user just started
  takode assistant lines --leader <N> --file <path>|-      Lines for a leader's threads, one per line:
                                                           <q-N|t-N> | <one plain line>
  takode assistant triage --leader <N> --file <path>|-     Label what waits on the user, one item per line:
                                                           <ref> | <quick|errand|think|fyi> |
                                                           <person|agent|next|none|not-yet> | <when> | <step>
                                                           (ref: a question's n-N, or q-N, t-N, main;
                                                           when: -, a by-time, from <time> [by <time>],
                                                           ready [by <time>])
  takode assistant your-turn --leader <N> <thread> "<note>"
                                                           The thread's newest result leaves the next step
                                                           to the user: mark it, with a few words on what
                                                           they wanted to come back for
  takode assistant unasked --leader <N> <thread> "<ask>"   The thread's newest result asks the user for
                                                           one reply (a go-ahead, a pick, a fact) only in
                                                           its text, with no question: its leader is told
                                                           to ask it
  takode assistant join <thread> <earlier>                 A thread that continues an earlier conversation
                                                           of its leader (t-N, or a quest's thread, q-N):
                                                           join it on, so the two read as one
  takode assistant unjoin <thread> --reason "<why>"        Undo a join you made by mistake
  takode assistant remind --leader <N> --file <path>|-
                                                           Remind a leader of what slips, one line each
                                                           (a few a day at most; they reach it with its
                                                           next delivery)

Clearing a Your turn mark: takode your-turn clear <thread> --leader <N> --why "...".`;

/** `takode assistant ...` */
export async function handleAssistant(base: string, args: string[]): Promise<void> {
  const [subcommand, ...rest] = args;
  const flags = parseFlags(rest);
  const positionals = rest.filter((arg, index) => !arg.startsWith("--") && !rest[index - 1]?.startsWith("--"));
  const leader = () => {
    if (typeof flags.leader !== "string" || !flags.leader.trim()) err("Name the leader: --leader <N>.");
    return flags.leader.replace(/^#/, "");
  };
  switch (subcommand) {
    case "status": {
      const status = (await apiGet(base, "/assistant/status")) as AssistantStatusResponse;
      if (flags.json === true) console.log(JSON.stringify(status, null, 2));
      else console.log(formatAssistantStatus(status));
      return;
    }
    case "instructions": {
      const text = positionals[0];
      if (text === undefined) err('Usage: takode assistant instructions "<text>"  (empty text clears them)');
      const body = typeof flags.leader === "string" ? { text, leader: leader() } : { text };
      const { instructions } = (await apiPost(base, "/assistant/instructions", body)) as { instructions: string };
      console.log(
        instructions ? "Instructions saved; the assistant follows them from now on." : "Instructions cleared.",
      );
      return;
    }
    case "pause":
    case "resume": {
      await apiPost(base, "/assistant/pause", { paused: subcommand === "pause" });
      console.log(
        subcommand === "pause"
          ? "Paused: new threads stay unnamed and new results unlabelled until it resumes."
          : "Resumed: the assistant catches up on what waited.",
      );
      return;
    }
    case "brief": {
      const { brief } = (await apiGet(base, "/assistant/brief", { auth: "optional" })) as { brief: string };
      console.log(brief);
      return;
    }
    case "name": {
      const usage = 'takode assistant name <t-N> "<name>"';
      const thread = need(positionals[0], usage);
      const name = need(positionals[1], usage);
      const result = (await apiPost(base, "/assistant/name", { thread, name })) as { skipped?: string; name?: string };
      console.log(result.skipped ?? `Named ${thread} "${result.name ?? name}".`);
      return;
    }
    case "lines": {
      if (typeof flags.file !== "string") err("Usage: takode assistant lines --leader <N> --file <path>|-");
      const lines = parseHomeLineInput(await readOptionTextFile(flags.file, "--file"));
      const { saved } = (await apiPost(base, "/assistant/lines", { leader: leader(), lines })) as { saved: number };
      console.log(`Saved ${saved} line${saved === 1 ? "" : "s"}.`);
      return;
    }
    case "your-turn": {
      const usage = 'takode assistant your-turn --leader <N> <q-N|t-N|main> "<note>"';
      const thread = need(positionals[0], usage);
      const note = need(positionals[1], usage);
      await apiPost(base, "/assistant/your-turn", { leader: leader(), thread, note });
      console.log(`Marked ${thread} as the user's turn: "${note}".`);
      return;
    }
    case "unasked": {
      const usage = 'takode assistant unasked --leader <N> <q-N|t-N|main> "<what it asks>"';
      const thread = need(positionals[0], usage);
      const ask = need(positionals[1], usage);
      const { told } = (await apiPost(base, "/assistant/unasked", { leader: leader(), thread, ask })) as {
        told: boolean;
      };
      console.log(told ? `Told the leader to ask it in ${thread}.` : `The leader already heard about ${thread}.`);
      return;
    }
    case "triage": {
      if (typeof flags.file !== "string") err("Usage: takode assistant triage --leader <N> --file <path>|-");
      const lines = parseTriageInput(await readOptionTextFile(flags.file, "--file"));
      const { saved, skipped } = (await apiPost(base, "/assistant/triage", { leader: leader(), lines })) as {
        saved: string[];
        skipped: Array<{ ref: string; why: string }>;
      };
      console.log(`Labelled ${saved.length} item${saved.length === 1 ? "" : "s"}.`);
      for (const item of skipped) console.log(`Skipped ${item.ref}: ${item.why}.`);
      return;
    }
    case "join": {
      const usage = "takode assistant join <thread> <earlier>";
      const thread = need(positionals[0], usage);
      const into = need(positionals[1], usage);
      const joined = (await apiPost(base, "/assistant/join", { thread, into })) as {
        thread: string;
        into: string;
        messages: number;
      };
      console.log(
        `Joined ${joined.thread} onto ${joined.into}: its ${joined.messages} message${joined.messages === 1 ? "" : "s"} now read after that conversation.`,
      );
      return;
    }
    case "unjoin": {
      const usage = 'takode assistant unjoin <thread> --reason "<why>"';
      const thread = need(positionals[0], usage);
      if (typeof flags.reason !== "string" || !flags.reason.trim()) err(`Usage: ${usage}`);
      const { thread: address, from } = (await apiPost(base, "/assistant/unjoin", {
        thread,
        reason: flags.reason,
      })) as { thread: string; from: string };
      console.log(`${address} is a conversation of its own again (it left ${from}).`);
      return;
    }
    case "remind": {
      if (typeof flags.file !== "string") err("Usage: takode assistant remind --leader <N> --file <path>|-");
      const lines = lineList(await readOptionTextFile(flags.file, "--file"));
      const { sent } = (await apiPost(base, "/assistant/remind", { leader: leader(), lines })) as {
        sent: boolean;
      };
      console.log(
        sent
          ? `Reminded the leader of ${lines.length} thing${lines.length === 1 ? "" : "s"}; it hears with its next delivery.`
          : "Not sent: today's reminders for this leader are used up. Keep the rest for tomorrow if they still matter.",
      );
      return;
    }
    default:
      console.log(ASSISTANT_HELP);
      if (subcommand) process.exit(1);
  }
}

export interface AssistantStatusResponse {
  activity: { state: string; text: string; sessionId?: string; sessionNum?: number | null };
  paused: boolean;
  instructions: string;
  /** Instructions for one leader's items. */
  leaderInstructions?: Array<{ leaderNum: number | null; text: string }>;
}

/** A few lines: the assistant's session and what it is doing, and the user's instructions. */
export function formatAssistantStatus(status: AssistantStatusResponse): string {
  const { activity } = status;
  const session = activity.sessionNum != null ? `#${activity.sessionNum}` : "not started";
  return [
    `Assistant ${session}: ${activity.text}${status.paused && activity.state !== "paused" ? " (paused)" : ""}`,
    `Instructions: ${status.instructions ? `"${status.instructions}"` : "none"}`,
    ...(status.leaderInstructions ?? []).map(
      (leader) => `Instructions for #${leader.leaderNum ?? "?"}'s items: "${leader.text}"`,
    ),
  ].join("\n");
}

/** Non-empty lines of a file, without list bullets. */
export function lineList(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim().replace(/^[-*] +/, ""))
    .filter(Boolean);
}

/** `takode assistant lines` input: `<q-N|t-N> | <line>` per line; blank lines and bullets allowed. */
export function parseHomeLineInput(text: string): Array<{ key: string; text: string }> {
  const lines: Array<{ key: string; text: string }> = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim().replace(/^[-*]\s+/, "");
    if (!line) continue;
    const bar = line.indexOf("|");
    if (bar < 0) err(`Each line is "<q-N|t-N> | <line>": "${line.slice(0, 60)}"`);
    lines.push({ key: line.slice(0, bar).trim(), text: line.slice(bar + 1).trim() });
  }
  if (lines.length === 0) err("No lines given.");
  return lines;
}

const TRIAGE_FORMAT = `<ref> | <${ATTENTION_EFFORTS.join("|")}> | <${ATTENTION_WAITS.join("|").replace("person", "person: <name>")}> | <when> | <step>`;
const WHEN_FORMAT = "- , a time (by), from <time>, from <time> by <time>, ready, or ready by <time>";

/**
 * `takode assistant triage` input, one item per line (blank lines and bullets allowed). `<when>` is
 * `-`, a by-time, `from <time>`, `from <time> by <time>`, `ready` or `ready by <time>`; a time is a
 * local date and time (`2026-12-18 17:00`), and a bare date means the end of that day (for `from`, its
 * start).
 */
export function parseTriageInput(text: string): AttentionTriageLine[] {
  const lines: AttentionTriageLine[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim().replace(/^[-*]\s+/, "");
    if (!line) continue;
    const parts = line.split("|");
    const [ref, effort, waits, by] = parts.slice(0, 4).map((part) => part.trim());
    // The step is the rest, as written: it may hold a bar of its own.
    const step = parts.slice(4).join("|").trim();
    const fail = (why: string) => err(`${why} in "${line.slice(0, 80)}". Each line is ${TRIAGE_FORMAT}.`);
    if (!ref || !step) fail("A ref or step is missing");
    if (!ATTENTION_EFFORTS.includes(effort as AttentionEffort)) fail(`Unknown effort "${effort}"`);
    // `person: Petru` names who waits.
    const who = waits?.match(/^person\s*:\s*(.*)$/i)?.[1];
    if (who === undefined && !ATTENTION_WAITS.includes(waits as AttentionWaits)) fail(`Unknown waits "${waits}"`);
    if (who !== undefined && (!who || who.length > ATTENTION_WHO_MAX_LENGTH)) {
      fail(`Name who waits in ${ATTENTION_WHO_MAX_LENGTH} characters or fewer`);
    }
    if (step.length > ATTENTION_STEP_MAX_LENGTH) fail(`The step is over ${ATTENTION_STEP_MAX_LENGTH} characters`);
    const when = parseTriageWhen(by ?? "-");
    if (!when) fail(`Cannot read the time "${by}" (use ${WHEN_FORMAT}; times like 2026-12-18 17:00)`);
    lines.push({
      ref: ref!,
      effort: effort as AttentionEffort,
      waits: who ? "person" : (waits as AttentionWaits),
      ...(who ? { who } : {}),
      step,
      ...(when!.by !== undefined ? { by: when!.by } : {}),
      ...(when!.from !== undefined ? { from: when!.from } : {}),
      ...(when!.ready ? { ready: true } : {}),
    });
  }
  if (lines.length === 0) err(`No lines given. Each line is ${TRIAGE_FORMAT}.`);
  return lines;
}

/**
 * The `<when>` column: `-`, a by-time, `from <time>`, `from <time> by <time>`, `ready` (the step
 * stands now although work still runs in its thread) or `ready by <time>`; null when unreadable.
 */
function parseTriageWhen(value: string): { by?: number; from?: number; ready?: true } | null {
  const text = value.trim();
  if (text === "-" || text === "") return {};
  if (/^ready$/i.test(text)) return { ready: true };
  if (/^ready\s+by\s/i.test(text)) {
    const by = parseTriageTime(text.replace(/^ready\s+by\s+/i, ""), "end");
    return by === null ? null : { ready: true, by };
  }
  if (!/^from\s/i.test(text)) {
    const by = parseTriageTime(text.replace(/^by\s+/i, ""), "end");
    return by === null ? null : { by };
  }
  const [fromText, byText] = text.replace(/^from\s+/i, "").split(/\s+by\s+/i);
  const from = parseTriageTime(fromText!.trim(), "start");
  const by = byText === undefined ? undefined : parseTriageTime(byText.trim(), "end");
  if (from === null || by === null || (by !== undefined && by < from)) return null;
  return { from, ...(by !== undefined ? { by } : {}) };
}

/** A local date and time, or a bare date as the start or end of that day; null when unreadable. */
function parseTriageTime(value: string, bareDate: "start" | "end"): number | null {
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const time = bareDate === "start" ? "00:00" : "23:59";
  const parsed = new Date(dateOnly ? `${value}T${time}` : value.replace(/^(\d{4}-\d{2}-\d{2}) /, "$1T")).getTime();
  return Number.isFinite(parsed) ? parsed : null;
}

function need(value: string | undefined, usage: string): string {
  if (!value) err(`Usage: ${usage}`);
  return value;
}
