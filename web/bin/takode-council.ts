import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  COUNCIL_BACKEND_LABELS,
  COUNCIL_BACKENDS,
  COUNCIL_ANSWER_NAMES,
  type CouncilAdditionEffect,
  type CouncilAdditionResult,
  type CouncilBackend,
  type CouncilMemberView,
  type CouncilView,
  councilProgressText,
  councilAnswerKindOf,
} from "../shared/council.js";
import type { CouncilModelSettings } from "../shared/session-defaults.js";
import { formatQuestJourneyDuration as formatDuration } from "../shared/quest-journey.js";
import {
  apiGet,
  apiPost,
  assertKnownFlags,
  postWithRetry,
  err,
  parseFlags,
  readOptionTextFile,
} from "./takode-core.js";
import { parseForwardFlag } from "./takode-send.js";

export const COUNCIL_HELP = `Usage: takode council <start|list|show|answer|add|ask|continue|replace|close|models|hand-in> ...

An AI council asks one question to the model of every installed backend (Claude, Codex,
Antigravity): each answers alone, then reads the others and writes a final answer, and one merges
the finals. Takode moves the rounds on by itself and wakes you once, with the merged answer. Members
think and report, change nothing, and use no worker slots. The ai-council skill says when to call
one, how to write the brief and how to check the result.

  start --title "<short title>" --brief <file|-> --thread <q-N|t-N> [--members claude,codex]
        [--cwd <dir>] [--json]
      Call a council. --thread (leaders) is the thread the question belongs to; its card shows there.
      Members default to every installed backend; at least two are needed. They start in --cwd
      (default: your folder).
  list [--all] [--json]                       Your open councils (--all: ended and closed ones too).
  show <council> [--json]                     Its round, and what each member is doing.
  answer <council> [--member <backend>] [--round answer] [--out <file>]
      The merged answer, or one member's final (--round answer: its first answer), in full. --out
      saves it to a file, to publish with takode report.
  add <council> [--member <backend>] [--message <text> | --message-file <file|->] [--forward <uN,...>]
      Add to the question while the council runs, for every member: something the user said since, or
      a correction. With --member, only that member gets it, to steer it. --forward passes on the user's own messages, with their images and comments.
      Members at work get it at once. A first answer that is in stays, and its author takes the
      addition into account in its final; a final that is in is revised, also when the council was
      merging already, which it then does again (a message to the merger alone is about the merge).
  ask <council> <backend|all> --message <text> | --message-file <file|->
      Ask members a follow-up once the council is over; their replies come to you.
  continue <council> <backend>                Let a member go on that someone stopped by hand. It stays stopped
                                              until they write to it or you run this.
  replace <council> <backend>                 Give a member a fresh session now. Takode does this by itself for
                                              a member that makes no progress.
  close <council>                             Archive the members. Closing a running council stops it. An
                                              ended one closes by itself after a day.
  models [--json]                             The model and reasoning effort each backend uses in councils.
  models <backend> [<model>] [--effort <level>]
      Change them, when the user asks. "default" goes back to the worker default. Applies to the
      next council. Settings > Session Defaults shows the same values.
  hand-in <first|final|merged|reply> <file|-> Council members only: hand in the answer you owe.

<backend> is claude, codex or antigravity (Gemini).
`;

export async function handleCouncil(base: string, args: string[]): Promise<void> {
  const [subcommand = "list", ...rest] = args;
  const flags = parseFlags(rest);
  const json = flags.json === true;
  const positionals = positionalArgs(rest);
  const known = (...names: string[]) =>
    assertKnownFlags(flags, new Set(["json", ...names]), `takode council ${subcommand}`);
  const print = (value: unknown, text: () => void) => (json ? console.log(JSON.stringify(value, null, 2)) : text());

  switch (subcommand) {
    case "start": {
      known("title", "brief", "thread", "members", "cwd");
      const title = stringFlag(flags, "title") ?? err('--title "<short title>" is required');
      const brief = stringFlag(flags, "brief") ?? err("--brief <file|-> is required");
      const { council } = (await apiPost(base, "/takode/councils", {
        title,
        brief: await readOptionTextFile(brief, "--brief"),
        ...(stringFlag(flags, "thread") ? { thread: stringFlag(flags, "thread") } : {}),
        ...(stringFlag(flags, "members") ? { members: backendList(stringFlag(flags, "members")!) } : {}),
        ...(stringFlag(flags, "cwd") ? { cwd: resolve(stringFlag(flags, "cwd")!) } : {}),
      })) as { council: CouncilView };
      return print(council, () => {
        console.log(
          `Called AI council ${council.id} "${council.title}": ${council.members.map(memberLabel).join(", ")}.`,
        );
        console.log("It runs by itself; you hear once, with the merged answer. Go on with other work.");
      });
    }
    case "list": {
      known("all");
      const asker = process.env.COMPANION_SESSION_ID;
      const query = new URLSearchParams({ ...(asker ? { asker } : {}), ...(flags.all ? { all: "1" } : {}) });
      const { councils } = (await apiGet(base, `/councils?${query}`)) as { councils: CouncilView[] };
      return print(councils, () => {
        if (councils.length === 0) return console.log(flags.all ? "You have called no councils." : "No open councils.");
        for (const council of councils) {
          console.log(`${council.id}  ${council.title}  (${council.threadKey})${council.closed ? "  closed" : ""}`);
          console.log(`  ${councilProgressText(council)}`);
        }
      });
    }
    case "show": {
      known();
      const { council } = (await apiGet(base, `/councils/${councilRef(positionals)}`)) as { council: CouncilView };
      return print(council, () => printCouncil(council));
    }
    case "answer": {
      known("member", "round", "out");
      const member = stringFlag(flags, "member");
      const query = new URLSearchParams({
        ...(member ? { member: backendName(member) } : {}),
        ...(stringFlag(flags, "round") ? { round: stringFlag(flags, "round")! } : {}),
      });
      const answer = (await apiGet(base, `/councils/${councilRef(positionals)}/answer?${query}`)) as { text: string };
      const out = stringFlag(flags, "out");
      if (!out) return print(answer, () => console.log(answer.text));
      await writeFile(resolve(out), `${answer.text}\n`, "utf-8");
      return console.log(`Saved ${answer.text.length.toLocaleString("en-US")} characters to ${resolve(out)}.`);
    }
    case "add": {
      known("member", "message", "message-file", "forward");
      const member = stringFlag(flags, "member");
      // Never to everyone by accident.
      if (flags.member !== undefined && !member) err("--member names the one member to write to");
      const file = stringFlag(flags, "message-file");
      const message = stringFlag(flags, "message") ?? (file ? await readOptionTextFile(file, "--message-file") : "");
      const forward = flags.forward === undefined ? [] : parseForwardFlag(flags.forward);
      if (!message.trim() && forward.length === 0) {
        err("Usage: takode council add <council> --message <text> | --message-file <file|-> | --forward <uN,...>");
      }
      const { added } = (await apiPost(base, `/takode/councils/${councilRef(positionals)}/add`, {
        ...(member ? { member: backendName(member) } : {}),
        message,
        ...(forward.length ? { forwardUserMessageIds: forward } : {}),
      })) as { added: CouncilAdditionResult };
      return print(added, () => printAdded(added, member !== undefined));
    }
    case "ask": {
      known("message", "message-file");
      const usage = "Usage: takode council ask <council> <backend|all> --message <text> | --message-file <file|->";
      const who = positionals[1] ?? err(usage);
      const file = stringFlag(flags, "message-file");
      const message =
        stringFlag(flags, "message") ?? (file ? await readOptionTextFile(file, "--message-file") : err(usage));
      const { asked } = (await apiPost(base, `/takode/councils/${councilRef(positionals)}/ask`, {
        member: who === "all" ? who : backendName(who),
        message,
      })) as { asked: CouncilBackend[] };
      return print(asked, () =>
        console.log(`Asked ${asked.map((member) => COUNCIL_BACKEND_LABELS[member]).join(", ")}; replies come to you.`),
      );
    }
    case "continue": {
      known();
      const member = backendName(positionals[1] ?? err("Usage: takode council continue <council> <backend>"));
      const { council } = (await apiPost(base, `/takode/councils/${councilRef(positionals)}/continue`, { member })) as {
        council: CouncilView;
      };
      return print(council, () => console.log(`${COUNCIL_BACKEND_LABELS[member]} goes on.`));
    }
    case "replace": {
      known();
      const member = backendName(positionals[1] ?? err("Usage: takode council replace <council> <backend>"));
      const { council } = (await apiPost(base, `/takode/councils/${councilRef(positionals)}/replace`, { member })) as {
        council: CouncilView;
      };
      return print(council, () => console.log(`A fresh ${COUNCIL_BACKEND_LABELS[member]} session takes over.`));
    }
    case "close": {
      known();
      const { council } = (await apiPost(base, `/takode/councils/${councilRef(positionals)}/close`, {})) as {
        council: CouncilView;
      };
      return print(council, () =>
        console.log(
          `Closed "${council.title}" (${councilProgressText(council).toLowerCase()}); its answers stay readable.`,
        ),
      );
    }
    case "models":
      known("effort");
      return handleModels(base, positionals, stringFlag(flags, "effort"), print);
    case "hand-in": {
      known();
      const [answer, file] = positionals;
      if (!councilAnswerKindOf(answer) || !file)
        err("Usage: takode council hand-in <first|final|merged|reply> <file|->");
      // The server may be restarting; the answer waits for it instead of being lost.
      await postWithRetry(base, "/takode/council-answer", { answer, text: await readOptionTextFile(file!, "hand-in") });
      return console.log("Handed in. End your turn now with one short line; Takode writes when there is more to do.");
    }
    default:
      console.log(COUNCIL_HELP);
      if (subcommand !== "help") process.exitCode = 1;
  }
}

async function handleModels(
  base: string,
  positionals: string[],
  effort: string | undefined,
  print: (value: unknown, text: () => void) => void,
): Promise<void> {
  const [backendArg, model] = positionals;
  if (!backendArg) {
    if (effort !== undefined) err("Name the backend: takode council models <backend> --effort <level>");
    const result = (await apiGet(base, "/takode/council-models")) as {
      models: CouncilModelSettings;
      installed: CouncilBackend[];
    };
    return print(result, () => {
      for (const backend of COUNCIL_BACKENDS) {
        const missing = result.installed.includes(backend) ? "" : "  (not installed on this machine)";
        console.log(`${modelLine(backend, result.models)}${missing}`);
      }
      console.log("Change one: takode council models <backend> <model> [--effort <level>]");
    });
  }
  const backend = backendName(backendArg);
  const offered = ((await apiGet(base, `/backends/${backend}/models`).catch(() => [])) as { value: string }[])
    .map((entry) => entry.value)
    .filter(Boolean);
  if (model === undefined && effort === undefined) {
    const { models } = (await apiGet(base, "/takode/council-models")) as { models: CouncilModelSettings };
    return print({ ...models[backend], offered }, () => {
      console.log(modelLine(backend, models));
      if (offered.length > 0) console.log(`Models Takode lists: ${offered.join(", ")}`);
    });
  }
  const { models } = (await apiPost(base, "/takode/council-models", {
    backend,
    ...(model !== undefined ? { model: model === "default" ? "" : model } : {}),
    ...(effort !== undefined ? { effort: effort === "default" ? "" : effort } : {}),
  })) as { models: CouncilModelSettings };
  print(models[backend], () => {
    console.log(`Saved. ${modelLine(backend, models)}`);
    // Short names such as `fable` stand for a listed model.
    if (model && model !== "default" && offered.length > 0 && !offered.some((listed) => listed.includes(model))) {
      console.log(`Check the name: Takode does not list ${model} for this backend. It lists: ${offered.join(", ")}`);
    }
  });
}

function modelLine(backend: CouncilBackend, models: CouncilModelSettings): string {
  const { model, reasoningEffort } = models[backend];
  return `${backend}: ${model || "worker default model"}, ${reasoningEffort ? `${reasoningEffort} effort` : "worker default effort"}`;
}

/** Says what an addition does to the answers members had finished, and that the rest have it. */
function printAdded({ round, members }: CouncilAdditionResult, single: boolean): void {
  const answer = COUNCIL_ANSWER_NAMES[round];
  const meaning: Record<CouncilAdditionEffect, string> = {
    now: `at work on its ${answer} answer; it gets this now and takes it into account before handing in`,
    final: "its first answer is in and stays as it is; it takes this into account in its final answer",
    revises: "its final answer is in; it revises it with this",
    stopped: "stopped by hand and stays so; it gets this when it goes on",
    dropped: "dropped out earlier, so it does not get this",
  };
  console.log(single ? "Sent to this member only." : "Added to the council's question; the later rounds have it too.");
  for (const [member, effect] of Object.entries(members)) {
    console.log(`- ${COUNCIL_BACKEND_LABELS[member as CouncilBackend]}: ${meaning[effect]}`);
  }
  if (round === "merge" && Object.values(members).includes("revises")) {
    console.log("The council was merging: it goes back to round two for this, then merges again.");
  }
}

function printCouncil(council: CouncilView): void {
  console.log(`${council.id}  ${council.title}  (${council.threadKey})${council.closed ? "  closed" : ""}`);
  console.log(`${councilProgressText(council)}${council.failure ? `: ${council.failure}` : ""}`);
  if (council.additions) {
    console.log(`Messages added while it ran: ${council.additions}`);
  }
  for (const member of council.members) {
    const { answer, critique, merge } = member.answers;
    const parts = [
      answer && `answered in ${formatDuration(answer.ms)}`,
      critique && `final in ${formatDuration(critique.ms)}`,
      merge && `merged in ${formatDuration(merge.ms)}`,
      member.working && member.since && `working for ${formatDuration(Math.max(0, Date.now() - member.since))}`,
      member.waiting,
      member.replaced && "a fresh session took over once",
      member.missing && `dropped out: ${member.missing.reason}`,
    ].filter(Boolean);
    console.log(`- ${memberLabel(member)}: ${parts.join(", ") || "starting"}`);
  }
}

function memberLabel(member: CouncilMemberView): string {
  const details = [member.sessionNum != null ? `#${member.sessionNum}` : "", member.model ?? "", member.effort ?? ""];
  const text = details.filter(Boolean).join(", ");
  return `${COUNCIL_BACKEND_LABELS[member.backend]}${text ? ` (${text})` : ""}`;
}

function councilRef(positionals: string[]): string {
  return encodeURIComponent(positionals[0] ?? err("Name the council (takode council list shows yours)"));
}

/** A backend as agents or the user may name it; Gemini runs on the Antigravity backend. */
function backendName(raw: string): CouncilBackend {
  const name = raw.trim().toLowerCase();
  if (name === "gemini") return "antigravity";
  return (
    COUNCIL_BACKENDS.find((backend) => backend === name) ??
    err(`Unknown backend ${raw}: use ${COUNCIL_BACKENDS.join(", ")}`)
  );
}

function backendList(raw: string): CouncilBackend[] {
  return raw.split(",").map(backendName);
}

function stringFlag(flags: Record<string, string | boolean>, name: string): string | undefined {
  const value = flags[name];
  return typeof value === "string" ? value : undefined;
}

/** Arguments that are neither flags nor flag values; `-` (stdin) counts as one. */
function positionalArgs(args: string[]): string[] {
  const positionals: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (!arg.startsWith("--")) positionals.push(arg);
    else if (arg !== "--all" && arg !== "--json") index += 1;
  }
  return positionals;
}
