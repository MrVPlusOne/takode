/**
 * `takode user`: whether the user is around, and an absence they announced, for agents deciding
 * whether to wait for an answer or work ahead. `takode quiet`: silence every notification for a while.
 */
import { parseDuration, parseWallClock } from "../server/timer-parse.js";
import { formatDayTime } from "../shared/day-time.js";
import type { QuietModeState, QuietModeView } from "../shared/quiet-mode.js";
import { apiGet, apiPost, err, parseFlags } from "./takode-core.js";

export const USER_HELP = `Usage: takode user status [--json]
       takode user away --until <time|duration> [--note <text>] [--json]
       takode user back [--json]

status  One line on whether the user is around: active now or how long since they
        were, on which device (phone, tablet, desktop), an absence they announced,
        and the hours they are usually away. Activity is a tap, click or key press
        in Takode, or a message; a screen left open does not count, and nothing
        assumes the user is around in the daytime.
away    Record that the user said they are leaving, until a time ("10am", "9:30")
        or for a while ("8h"), with what they said (--note), such as what they want
        to decide when back. Every session sees it in the status line. It ends when
        the user is active after that time, or with \`takode user back\`. It also turns
        quiet mode on until then (\`takode quiet\`), so nothing rings meanwhile.
back    End an announced absence, and the quiet mode it turned on.
`;

export const QUIET_HELP = `Usage: takode quiet [status] [--json]
       takode quiet on [--for <duration> | --until <time>] [--json]
       takode quiet off [--json]

Quiet mode silences every Takode notification sound on every device (computers and
phones, questions and urgent answers included). Everything still arrives and counts
as usual; phone alerts wait, and what still needs the user comes as one when it ends.
on      For a while ("2h"), until a time ("10am"), or without either until turned off.
off     Sounds are back at once.
When the user says they are going to sleep or leaving, use \`takode user away\` instead:
it records the absence and turns quiet mode on until the same time.
`;

export async function handleUser(base: string, args: string[]): Promise<void> {
  const [subcommand, ...rest] = args;
  const flags = parseFlags(rest);
  const json = flags.json === true;
  let result: { line: string; quiet?: QuietModeState | null };
  if (subcommand === "status") {
    result = (await apiGet(base, "/user/status", { auth: "optional" })) as { line: string };
  } else if (subcommand === "away") {
    if (typeof flags.until !== "string") err(USER_HELP);
    const note = typeof flags.note === "string" ? flags.note : undefined;
    result = (await apiPost(base, "/user/away", { until: parseUntil(flags.until), ...(note ? { note } : {}) })) as {
      line: string;
      quiet: QuietModeState | null;
    };
  } else if (subcommand === "back") {
    result = (await apiPost(base, "/user/back", {})) as { line: string };
  } else {
    err(USER_HELP);
  }
  console.log(json ? JSON.stringify(result, null, 2) : result.line);
  if (!json && subcommand === "away") {
    console.log(
      result.quiet
        ? quietLine(result.quiet)
        : "Quiet mode stays off: it was turned off by hand a moment ago. If the user is leaving only now, use `takode quiet on --until <time>`.",
    );
  }
}

/** `takode quiet`: reads and sets quiet mode. */
export async function handleQuiet(base: string, args: string[]): Promise<void> {
  const [first, ...rest] = args;
  const subcommand = first === undefined || first.startsWith("--") ? "status" : first;
  const flags = parseFlags(first?.startsWith("--") ? args : rest);
  let view: QuietModeView;
  if (subcommand === "status") {
    view = (await apiGet(base, "/quiet", { auth: "optional" })) as QuietModeView;
  } else if (subcommand === "on") {
    const length = flags.for;
    const time = flags.until;
    if ((length !== undefined && typeof length !== "string") || (time !== undefined && typeof time !== "string"))
      err(QUIET_HELP);
    if (length !== undefined && time !== undefined) err("Use --for or --until, not both.");
    const until = length !== undefined ? parseFor(length) : time !== undefined ? parseUntil(time) : undefined;
    view = (await apiPost(base, "/quiet", {
      on: true,
      by: "agent",
      ...(until !== undefined ? { until } : {}),
    })) as QuietModeView;
  } else if (subcommand === "off") {
    view = (await apiPost(base, "/quiet", { on: false, by: "agent" })) as QuietModeView;
  } else {
    err(QUIET_HELP);
  }
  console.log(flags.json === true ? JSON.stringify(view, null, 2) : quietLine(view.quiet));
}

function quietLine(quiet: QuietModeState | null): string {
  if (!quiet) return "Quiet mode is off: Takode's notifications sound as usual.";
  const until =
    quiet.until === undefined ? "until it is turned off" : `until ${formatDayTime(quiet.until, Date.now())}`;
  const by = { user: "the user", agent: "an agent", away: "the user's announced absence" }[quiet.by];
  return `Quiet mode is on ${until} (set by ${by}): no Takode sound on any device.`;
}

function parseFor(value: string): number {
  try {
    return Date.now() + parseDuration(value);
  } catch (error) {
    err(`--for: ${(error as Error).message}`);
  }
}

/** "10am" or "15:00" is the next such time; "8h" or "2h30m" is from now. */
export function parseUntil(value: string): number {
  try {
    return /^\d+(\.\d+)?[smhd]/i.test(value.trim()) ? Date.now() + parseDuration(value) : parseWallClock(value);
  } catch (error) {
    err(`--until: ${(error as Error).message}`);
  }
}
