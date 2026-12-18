import type { ScribeOverview, TopicRenameSuggestion } from "../shared/library-topics.js";
import { formatArtifactLink } from "../shared/artifact-library.js";
import { parseActivityTime } from "./takode-activity.js";
import { apiDelete, apiGet, apiPatch, apiPost, err, parseFlags, readOptionTextFile } from "./takode-core.js";
import { need } from "./takode-topic.js";
import {
  ATTENTION_EFFORTS,
  ATTENTION_STEP_MAX_LENGTH,
  ATTENTION_WAITS,
  type AttentionEffort,
  type AttentionTriageLine,
  type AttentionWaits,
} from "../shared/attention-triage.js";

export const SCRIBE_HELP = `Usage: takode scribe <command> ...

Every leader has a Scribe: a special worker in its herd that keeps the topic
pages from that leader's activity. Takode sends it what changed by itself; its routine turns don't
reach the leader, and it speaks up only when it needs the leader. It never takes quest work. To
steer it beyond these commands, message it: takode send <its session> "...".

For leaders:
  takode scribe status [--leader <session>] [--json]   What your Scribe is doing, the user's
                                                       instructions, renames waiting
  takode scribe instructions "<text>"                  Set the user's lasting instructions for topics
                                                       and pages (replaces them; "" clears them)
  takode scribe pause | resume                         Stop or restart automatic page updates

For the Scribe:
  takode scribe brief                                  Your brief
  takode scribe changes <topic>                        The page and your leader's events since your
                                                       last write
  takode scribe write-page <topic> --file <path>|-     Save the whole page
  takode scribe write-page <topic> --unchanged         Nothing on the page needs to change: mark
                                                       what changes showed as read
  takode scribe stands <topic> --file <path>|-        Where the topic stands for your leader's work:
                                                       one to three short lines, replacing the last
                                                       ones (an empty file clears them)
  takode scribe loose-ends --file <path>|-             Tell your leader about loose ends, one line
                                                       each (a few a day at most; they reach it with
                                                       its next delivery)
  takode scribe lines --file <path>|-                  Lines of news for your leader's Home, one per
                                                       line: <q-N|t-N> | <one plain line>
                                                       (each replaces that thread's earlier line)
  takode scribe your-move <thread> "<note>"            The thread's newest result leaves the next step
                                                       to the user: mark it, with a few words on what
                                                       they wanted to come back for
  takode scribe your-move <thread> --clear             The user dealt with it elsewhere: clear the mark
  takode scribe triage --file <path>|-                 Label what waits on the user, one item per line:
                                                       <ref> | <quick|errand|think> |
                                                       <person|agent|next|none> | <by or -> | <step>
                                                       (ref: a question's n-N, or q-N, t-N, main)
  takode scribe join <thread> <earlier>                A thread that continues an earlier
                                                       conversation (a thread, t-N, or a
                                                       quest's thread, q-N): join it on, so the two
                                                       read as one
  takode scribe unjoin <thread> --reason "<why>"       Undo a join you made by mistake; then join it
                                                       where it belongs, or leave it on its own
  takode scribe quests [--unsorted] [--since 30d]      Your leader's recent quests (--unsorted: those
                                                       with no topic yet)

Topics themselves (list, show, set, move, rename, merge): takode topic.`;

/** `takode scribe ...` */
export async function handleScribe(base: string, args: string[]): Promise<void> {
  const [subcommand, ...rest] = args;
  const flags = parseFlags(rest);
  const positionals = rest.filter((arg, index) => !arg.startsWith("--") && !rest[index - 1]?.startsWith("--"));
  const pagePath = (ref: string) => `/scribe/topics/${encodeURIComponent(ref)}`;
  const leaderQuery = typeof flags.leader === "string" ? `?leader=${encodeURIComponent(flags.leader)}` : "";
  switch (subcommand) {
    case "status": {
      const status = (await apiGet(base, `/scribe/status${leaderQuery}`)) as ScribeStatusResponse;
      if (flags.json === true) console.log(JSON.stringify(status, null, 2));
      else console.log(formatScribeStatus(status));
      return;
    }
    case "stands": {
      const usage = "takode scribe stands <topic> --file <path>|-";
      const ref = need(positionals[0], usage);
      if (typeof flags.file !== "string") err(`Usage: ${usage}`);
      const lines = lineList(await readOptionTextFile(flags.file, "--file"));
      const saved = (await apiPost(base, `${pagePath(ref)}/stands`, { lines })) as { lines: string[] };
      console.log(
        saved.lines.length ? `Saved where it stands (${saved.lines.length} lines).` : "Cleared where it stands.",
      );
      return;
    }
    case "loose-ends": {
      if (typeof flags.file !== "string") err("Usage: takode scribe loose-ends --file <path>|-");
      const lines = lineList(await readOptionTextFile(flags.file, "--file"));
      const { sent } = (await apiPost(base, `/scribe/loose-ends${leaderQuery}`, { lines })) as { sent: boolean };
      console.log(
        sent
          ? `Told your leader about ${lines.length} loose end${lines.length === 1 ? "" : "s"}.`
          : "Not sent: today's loose-ends messages are used up. Keep the rest for tomorrow if they still matter.",
      );
      return;
    }
    case "lines": {
      if (typeof flags.file !== "string") err("Usage: takode scribe lines --file <path>|-");
      const lines = parseHomeLineInput(await readOptionTextFile(flags.file, "--file"));
      const { saved } = (await apiPost(base, `/scribe/lines${leaderQuery}`, { lines })) as { saved: number };
      console.log(`Saved ${saved} line${saved === 1 ? "" : "s"} for your leader's Home.`);
      return;
    }
    case "your-move": {
      const usage = 'takode scribe your-move <q-N|t-N> "<note>"  (or --clear)';
      const thread = need(positionals[0], usage);
      if (flags.clear === true) {
        const { cleared } = (await apiPost(base, `/scribe/your-move${leaderQuery}`, { thread, clear: true })) as {
          cleared: boolean;
        };
        console.log(cleared ? `Cleared ${thread}'s Your move.` : `${thread} had no open Your move.`);
        return;
      }
      const note = need(positionals[1], usage);
      await apiPost(base, `/scribe/your-move${leaderQuery}`, { thread, note });
      console.log(`Marked ${thread} as the user's move: "${note}".`);
      return;
    }
    case "triage": {
      if (typeof flags.file !== "string") err("Usage: takode scribe triage --file <path>|-");
      const lines = parseTriageInput(await readOptionTextFile(flags.file, "--file"));
      const { saved, skipped } = (await apiPost(base, `/scribe/triage${leaderQuery}`, { lines })) as {
        saved: string[];
        skipped: Array<{ ref: string; why: string }>;
      };
      console.log(`Labelled ${saved.length} item${saved.length === 1 ? "" : "s"}.`);
      for (const item of skipped) console.log(`Skipped ${item.ref}: ${item.why}.`);
      return;
    }
    case "join": {
      const usage = "takode scribe join <thread> <earlier>";
      const thread = need(positionals[0], usage);
      const into = need(positionals[1], usage);
      const joined = (await apiPost(base, `/scribe/join${leaderQuery}`, { thread, into })) as {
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
      const usage = 'takode scribe unjoin <thread> --reason "<why>"';
      const thread = need(positionals[0], usage);
      if (typeof flags.reason !== "string" || !flags.reason.trim()) err(`Usage: ${usage}`);
      const { thread: address, from } = (await apiPost(base, `/scribe/unjoin${leaderQuery}`, {
        thread,
        reason: flags.reason,
      })) as { thread: string; from: string };
      console.log(
        `${address} is a conversation of its own again (it left ${from}). Join it where it belongs with \`takode scribe join\`, or leave it.`,
      );
      return;
    }
    case "instructions": {
      const text = positionals[0];
      if (text === undefined) err('Usage: takode scribe instructions "<text>"  (empty text clears them)');
      const { leader } = (await apiGet(base, `/scribe/status${leaderQuery}`)) as ScribeStatusResponse;
      const { instructions } = (await apiPost(base, `/scribe/${encodeURIComponent(leader.sessionId)}/instructions`, {
        text,
      })) as { instructions: string };
      console.log(
        instructions ? "Instructions saved; the Scribe follows them from its next update." : "Instructions cleared.",
      );
      return;
    }
    case "pause":
    case "resume": {
      const { leader } = (await apiGet(base, `/scribe/status${leaderQuery}`)) as ScribeStatusResponse;
      await apiPost(base, `/scribe/${encodeURIComponent(leader.sessionId)}/pause`, { paused: subcommand === "pause" });
      console.log(
        subcommand === "pause"
          ? "Paused: pages wait until the user asks for an update or you resume."
          : "Resumed: the Scribe catches up on what waited.",
      );
      return;
    }
    case "brief": {
      const { brief } = (await apiGet(base, "/scribe/brief", { auth: "optional" })) as { brief: string };
      console.log(brief);
      return;
    }
    case "changes": {
      const ref = need(positionals[0], "takode scribe changes <topic>");
      console.log(formatChanges((await apiGet(base, `${pagePath(ref)}/changes`)) as TopicChangesResponse));
      return;
    }
    case "write-page": {
      const usage = "takode scribe write-page <topic> --file <path>|- (or --unchanged)";
      const ref = need(positionals[0], usage);
      if (flags.unchanged === true) {
        const detail = (await apiPost(base, `${pagePath(ref)}/page`, { unchanged: true })) as { name: string };
        console.log(`Marked what changed on "${detail.name}" as read; the page stays as it is.`);
        return;
      }
      if (typeof flags.file !== "string") err(`Usage: ${usage}`);
      const markdown = await readOptionTextFile(flags.file, "--file");
      const detail = (await apiPost(base, `${pagePath(ref)}/page`, { markdown })) as {
        name: string;
        warnings?: string[];
      };
      console.log(`Saved the page of "${detail.name}" (${markdown.length} characters).`);
      for (const warning of detail.warnings ?? []) console.log(`Warning: ${warning}`);
      return;
    }
    case "quests": {
      const params = new URLSearchParams(typeof flags.leader === "string" ? { leader: flags.leader } : {});
      if (flags.unsorted === true) params.set("unsorted", "1");
      if (typeof flags.since === "string") params.set("since", String(parseActivityTime(flags.since, Date.now())));
      const { quests } = (await apiGet(base, `/scribe/quests?${params}`)) as {
        quests: Array<{
          questId: string;
          title: string;
          status: string;
          createdAt: number;
          tldr: string;
          topic: string | null;
        }>;
      };
      if (quests.length === 0) console.log("No quests.");
      for (const quest of quests) {
        console.log(
          `${quest.questId}  ${quest.status}  ${new Date(quest.createdAt).toISOString().slice(0, 10)}  ${quest.title}${quest.topic ? `  [${quest.topic}]` : ""}${quest.tldr ? `\n    ${quest.tldr}` : ""}`,
        );
      }
      return;
    }
    default:
      console.log(SCRIBE_HELP);
      if (subcommand) process.exit(1);
  }
}

export interface ScribeStatusResponse {
  leader: { sessionId: string; sessionNum: number | null; space: string | null };
  enabled: boolean;
  topics: number;
  scribe: ScribeOverview;
  suggestions: TopicRenameSuggestion[];
}

/** A few lines: on or off, what the Scribe is doing, the instructions, and renames waiting for the user. */
export function formatScribeStatus(status: ScribeStatusResponse): string {
  const leader = `#${status.leader.sessionNum ?? "?"}`;
  if (!status.enabled)
    return `Topics haven't started for ${leader} yet, so it has no Scribe: they start with its next message.`;
  const { activity, paused, instructions } = status.scribe;
  const scribe = activity.sessionNum != null ? `#${activity.sessionNum}` : "not started";
  const lines = [
    `Topics for ${leader} (space ${status.leader.space ?? "?"}): ${status.topics} topic${status.topics === 1 ? "" : "s"}`,
    `Scribe ${scribe}: ${activity.text}${paused ? " (paused)" : ""}`,
    `Instructions: ${instructions ? `"${instructions}"` : "none"}`,
  ];
  for (const suggestion of status.suggestions) {
    lines.push(`Waiting for the user: rename "${suggestion.topicName}" to "${suggestion.name}"`);
  }
  return lines.join("\n");
}

interface TopicChangesResponse {
  topic: { id: string; name: string; space: string; nameSource: string; tentative: boolean };
  page: string | null;
  upToDateAt: number | null;
  /** The user's lasting instructions for all the leader's topics. */
  instructions?: string;
  /** The user's lasting requests for this topic's page. */
  pageRequests?: string;
  stands: Array<{ lines: string[]; at: number; leaderNum: number | null; yours: boolean }>;
  /** Your leader's retired Now entries, to fold into where the topic stands. */
  oldNow: string[];
  events: Array<{
    at: number;
    kind: string;
    questId?: string;
    sessionNum?: number | null;
    messageIndex?: number;
    text?: string;
  }>;
  quests: Array<{
    questId: string;
    title: string;
    status: string;
    completedAt?: number;
    checksLeft?: string[];
    wrapUp?: string;
  }>;
  artifacts: Array<{ id: string; kind: string; title: string; versions: number; questId: string; updatedAt: number }>;
}

function formatChanges(response: TopicChangesResponse): string {
  const { topic } = response;
  const lines = [
    `Topic "${topic.name}" (${topic.id.slice(0, 8)}, space ${topic.space}${topic.nameSource === "user" ? ", named by the user" : ""}${topic.tentative ? ", new" : ""})`,
    "",
    ...(response.pageRequests ? ["## The user's requests for this page (follow them)", response.pageRequests, ""] : []),
    ...(response.instructions
      ? ["## The user's instructions for all topics (follow them)", response.instructions, ""]
      : []),
    "## Quests",
    ...response.quests.flatMap((quest) => [
      `- [${quest.questId}](quest:${quest.questId}) ${quest.completedAt ? `done ${new Date(quest.completedAt).toLocaleDateString()}` : quest.status}: ${quest.title}`,
      ...(quest.checksLeft ?? []).map((check) => `  - Left for the user (unticked): ${check}`),
      ...(quest.wrapUp ? [`  - Wrap-up: ${quest.wrapUp.replace(/\s*\n\s*/g, " ")}`] : []),
    ]),
    "",
    `## What happened since your last write (${response.events.length})`,
    ...response.events.map((event) => {
      const when = new Date(event.at).toLocaleString();
      const link =
        event.sessionNum != null && event.messageIndex !== undefined
          ? ` (session:${event.sessionNum}:${event.messageIndex})`
          : "";
      return `- ${when} · ${event.kind}${event.questId ? ` · ${event.questId}` : ""}${link}${event.text ? ` · ${event.text}` : ""}`;
    }),
    "",
    "## Artifacts made in these quests",
    ...(response.artifacts.length
      ? response.artifacts.map(
          (artifact) =>
            `- ${formatArtifactLink(artifact.title, artifact.id)} (${artifact.kind}${artifact.versions > 1 ? `, ${artifact.versions} versions` : ""}, ${artifact.questId}, ${new Date(artifact.updatedAt).toLocaleDateString()})`,
        )
      : ["- none"]),
    "",
    "## Where it stands (yours; replace it with `takode scribe stands`)",
    ...(response.stands.find((stand) => stand.yours)?.lines.map((line) => `- ${line}`) ?? ["- not written yet"]),
    ...response.stands
      .filter((stand) => !stand.yours)
      .flatMap((stand) => [
        ``,
        `Leader #${stand.leaderNum ?? "?"}'s Scribe wrote:`,
        ...stand.lines.map((line) => `- ${line}`),
      ]),
    ...(response.oldNow.length
      ? [
          "",
          "## Your old Now entries (retired: fold what is still open and true into where it stands; they go once you write it)",
          ...response.oldNow.map((text) => `- ${text}`),
        ]
      : []),
    "",
    "## Current page",
    response.page ?? "(no page yet)",
  ];
  return lines.join("\n");
}

/** Non-empty lines of a file, without list bullets. */
export function lineList(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim().replace(/^[-*] +/, ""))
    .filter(Boolean);
}

/** `takode scribe lines` input: `<q-N|t-N> | <line>` per line; blank lines and bullets allowed. */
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

const TRIAGE_FORMAT = `<ref> | <${ATTENTION_EFFORTS.join("|")}> | <${ATTENTION_WAITS.join("|")}> | <by or -> | <step>`;

/**
 * `takode scribe triage` input, one item per line (blank lines and bullets allowed). `by` is a local
 * date and time (`2026-12-18 17:00`); a bare date means the end of that day.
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
    if (!ATTENTION_WAITS.includes(waits as AttentionWaits)) fail(`Unknown waits "${waits}"`);
    if (step.length > ATTENTION_STEP_MAX_LENGTH) fail(`The step is over ${ATTENTION_STEP_MAX_LENGTH} characters`);
    const at = by && by !== "-" ? parseTriageTime(by) : undefined;
    if (at === null) fail(`Cannot read the time "${by}" (use 2026-12-18 17:00, or - for none)`);
    lines.push({
      ref: ref!,
      effort: effort as AttentionEffort,
      waits: waits as AttentionWaits,
      step,
      ...(at !== undefined && at !== null ? { by: at } : {}),
    });
  }
  if (lines.length === 0) err(`No lines given. Each line is ${TRIAGE_FORMAT}.`);
  return lines;
}

/** A local date and time, or a bare date as the end of that day; null when unreadable. */
function parseTriageTime(value: string): number | null {
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const parsed = new Date(dateOnly ? `${value}T23:59` : value.replace(/^(\d{4}-\d{2}-\d{2}) /, "$1T")).getTime();
  return Number.isFinite(parsed) ? parsed : null;
}
