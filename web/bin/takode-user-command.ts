/**
 * `takode user`: whether the user is around, and an absence they announced, for agents deciding
 * whether to wait for an answer or work ahead.
 */
import { parseDuration, parseWallClock } from "../server/timer-parse.js";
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
        the user is active after that time, or with \`takode user back\`.
back    End an announced absence.
`;

export async function handleUser(base: string, args: string[]): Promise<void> {
  const [subcommand, ...rest] = args;
  const flags = parseFlags(rest);
  const json = flags.json === true;
  let result: { line: string };
  if (subcommand === "status") {
    result = (await apiGet(base, "/user/status", { auth: "optional" })) as { line: string };
  } else if (subcommand === "away") {
    if (typeof flags.until !== "string") err(USER_HELP);
    const note = typeof flags.note === "string" ? flags.note : undefined;
    result = (await apiPost(base, "/user/away", { until: parseUntil(flags.until), ...(note ? { note } : {}) })) as {
      line: string;
    };
  } else if (subcommand === "back") {
    result = (await apiPost(base, "/user/back", {})) as { line: string };
  } else {
    err(USER_HELP);
  }
  console.log(json ? JSON.stringify(result, null, 2) : result.line);
}

/** "10am" or "15:00" is the next such time; "8h" or "2h30m" is from now. */
export function parseUntil(value: string): number {
  try {
    return /^\d+(\.\d+)?[smhd]/i.test(value.trim()) ? Date.now() + parseDuration(value) : parseWallClock(value);
  } catch (error) {
    err(`--until: ${(error as Error).message}`);
  }
}
