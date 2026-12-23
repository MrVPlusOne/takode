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
import {
  COUNCIL_FOCUSES,
  type CouncilMemberChoice,
  type CouncilMembersView,
  councilFocusLabel,
  councilModelBeside,
  councilModelName,
} from "../shared/council-members.js";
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

An AI council asks one question to several members, each a model of Claude, Codex or Antigravity
(Gemini), three by default: each answers alone, then reads the others and writes a final answer, and
one merges the finals. Takode moves the rounds on by itself and wakes you once, with the merged answer. Members
think and report, change nothing, and use no worker slots. The ai-council skill says when to call
one, how to write the brief and how to check the result.

  start --title "<short title>" --brief <file|-> --thread <q-N|t-N> [--members <m1,m2>]
        [--cwd <dir>] [--json]
      Call a council. --thread (leaders) is the thread the question belongs to; its card shows there.
      Members default to the user's list (takode council members); --members takes some of them.
      They start in --cwd (default: your folder).
  list [--all] [--json]                       Your open councils (--all: ended and closed ones too).
  show <council> [--json]                     Its round, and what each member is doing.
  answer <council> [--member <member>] [--round answer] [--out <file>]
      The merged answer, or one member's final (--round answer: its first answer), in full. --out
      saves it to a file, to publish with takode report.
  add <council> [--member <member>] [--message <text> | --message-file <file|->] [--forward <uN,...>]
      Add to the question while the council runs, for every member: something the user said since, or
      a correction. With --member, only that member gets it, to steer it. --forward passes on the user's own messages, with their images and comments.
      Members at work get it at once. A first answer that is in stays, and its author takes the
      addition into account in its final; a final that is in is revised, also when the council was
      merging already, which it then does again (a message to the merger alone is about the merge).
  ask <council> <member|all> --message <text> | --message-file <file|->
      Ask members a follow-up once the council is over; their replies come to you.
  continue <council> <member>                 Let a member go on that someone stopped by hand. It stays stopped
                                              until they write to it or you run this.
  replace <council> <member>                  Give a member a fresh session now. Takode does this by itself for
                                              a member that makes no progress.
  close <council>                             Archive the members. Closing a running council stops it. An
                                              ended one closes by itself after a day.
  members [--json]                            Who takes part: the user's list, or the default for the installed
                                              backends. The first member merges.
  members <member> [<model>] [--effort <level>] [--focus <focus>]
  members add <backend> [<model>] [--effort <level>] [--focus <focus>]
  members remove <member>
  members reset
      Change the list, when the user asks; it applies to the next council. Settings > AI Council shows
      the same list. Several members may share a backend. "default" as the model or effort means the
      worker default. A focus is practical, skeptical, exploratory, "none", or the user's own words for
      what that member should pay most attention to.
  hand-in <first|final|merged|reply> <file|-> Council members only: hand in the answer you owe.

<member> is the name takode council show and members print in front of each member, such as claude.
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
      const { council, left } = (await apiPost(base, "/takode/councils", {
        title,
        brief: await readOptionTextFile(brief, "--brief"),
        ...(stringFlag(flags, "thread") ? { thread: stringFlag(flags, "thread") } : {}),
        ...(stringFlag(flags, "members") ? { members: stringFlag(flags, "members")!.split(",").map(memberKey) } : {}),
        ...(stringFlag(flags, "cwd") ? { cwd: resolve(stringFlag(flags, "cwd")!) } : {}),
      })) as { council: CouncilView; left: CouncilBackend[] };
      return print(council, () => {
        if (left.length > 0) {
          const missing = left.map((backend) => COUNCIL_BACKEND_LABELS[backend]).join(" and ");
          console.log(`Without ${missing}, which the user's list has but this machine doesn't: tell the user.`);
        }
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
        ...(member ? { member: memberKey(member) } : {}),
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
        ...(member ? { member: memberKey(member) } : {}),
        message,
        ...(forward.length ? { forwardUserMessageIds: forward } : {}),
      })) as { added: CouncilAdditionResult };
      return print(added, () => printAdded(added, member !== undefined));
    }
    case "ask": {
      known("message", "message-file");
      const usage = "Usage: takode council ask <council> <member|all> --message <text> | --message-file <file|->";
      const who = positionals[1] ?? err(usage);
      const file = stringFlag(flags, "message-file");
      const message =
        stringFlag(flags, "message") ?? (file ? await readOptionTextFile(file, "--message-file") : err(usage));
      const { asked } = (await apiPost(base, `/takode/councils/${councilRef(positionals)}/ask`, {
        member: memberKey(who),
        message,
      })) as { asked: string[] };
      return print(asked, () => console.log(`Asked ${asked.join(", ")}; replies come to you.`));
    }
    case "continue": {
      known();
      const member = memberKey(positionals[1] ?? err("Usage: takode council continue <council> <member>"));
      const { council } = (await apiPost(base, `/takode/councils/${councilRef(positionals)}/continue`, { member })) as {
        council: CouncilView;
      };
      return print(council, () => console.log(`${nameIn(council, member)} goes on.`));
    }
    case "replace": {
      known();
      const member = memberKey(positionals[1] ?? err("Usage: takode council replace <council> <member>"));
      const { council } = (await apiPost(base, `/takode/councils/${councilRef(positionals)}/replace`, { member })) as {
        council: CouncilView;
      };
      return print(council, () => console.log(`A fresh session takes over for ${nameIn(council, member)}.`));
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
    case "members":
    case "models": // its name while each backend had one model for councils
      known("effort", "focus");
      return handleMembers(base, positionals, flags, print);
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

/** Shows the members of the next council, or changes one, adds, removes or goes back to the default ones. */
async function handleMembers(
  base: string,
  positionals: string[],
  flags: Record<string, string | boolean>,
  print: (value: unknown, text: () => void) => void,
): Promise<void> {
  const [action, target] = positionals;
  const current = (await apiGet(base, "/councils/members")) as CouncilMembersView;
  const effort = stringFlag(flags, "effort");
  const focus = stringFlag(flags, "focus");
  if (!action) {
    if (effort !== undefined || focus !== undefined) err("Name the member: takode council members <member> --effort …");
    return print(current, () => printMembers(current));
  }
  const save = async (members: CouncilMemberChoice[] | null, changed?: number) => {
    const saved = (await apiPost(base, "/councils/members", { members })) as CouncilMembersView;
    const model = changed === undefined ? "" : saved.members[changed]!.model;
    const offered = model ? await offeredModels(base, saved.members[changed!]!.backend) : [];
    print(saved, () => {
      console.log("Saved; it applies to the next council.");
      printMembers(saved);
      // Short names such as `fable` stand for a listed model.
      if (model && offered.length > 0 && !offered.some((listed) => listed.includes(model))) {
        console.log(`Check the name: Takode does not list ${model} for this backend. It lists: ${offered.join(", ")}`);
      }
    });
  };
  const changes = (model: string | undefined): Partial<CouncilMemberChoice> => ({
    ...(model !== undefined ? { model: model === "default" ? "" : model } : {}),
    ...(effort !== undefined ? { reasoningEffort: effort === "default" ? "" : effort } : {}),
    ...(focus !== undefined ? { focus: focus === "none" ? "" : focus } : {}),
  });
  if (action === "reset") return save(null);
  if (action === "add") {
    const backend = backendName(target ?? err("Usage: takode council members add <backend> [<model>]"));
    const added = { backend, model: "", reasoningEffort: "", focus: "", ...changes(positionals[2]) };
    return save([...current.members, added], current.members.length);
  }
  const key = memberKey(
    action === "remove" ? (target ?? err("Usage: takode council members remove <member>")) : action,
  );
  const index = current.members.findIndex((member) => member.key === key);
  if (index < 0) err(`No member ${key}; the members are ${current.members.map((member) => member.key).join(", ")}`);
  if (action === "remove") return save(current.members.filter((_, other) => other !== index));
  const change = changes(target);
  if (Object.keys(change).length > 0) {
    return save(
      current.members.map((member, other) => (other === index ? { ...member, ...change } : member)),
      index,
    );
  }
  const member = current.members[index]!;
  const offered = await offeredModels(base, member.backend);
  print({ ...member, offered }, () => {
    console.log(memberLine(member));
    if (offered.length > 0) console.log(`Models Takode lists: ${offered.join(", ")}`);
  });
}

async function offeredModels(base: string, backend: CouncilBackend): Promise<string[]> {
  const models = (await apiGet(base, `/backends/${backend}/models`).catch(() => [])) as { value: string }[];
  return models.map(({ value }) => value).filter(Boolean);
}

function printMembers({ members, custom, installed }: CouncilMembersView): void {
  console.log(custom ? "The user's list; the first one merges:" : "The default members; the first one merges:");
  for (const member of members) {
    console.log(
      `- ${memberLine(member)}${installed.includes(member.backend) ? "" : "  (not installed here: left out)"}`,
    );
  }
}

function memberLine(member: CouncilMembersView["members"][number]): string {
  const { key, backend, model, reasoningEffort, focus } = member;
  const preset = COUNCIL_FOCUSES.some(({ id }) => id === focus);
  return [
    `${key}: ${COUNCIL_BACKEND_LABELS[backend]}`,
    model ? `${councilModelName(model)} (${model})` : "worker default model",
    reasoningEffort ? `${reasoningEffort} effort` : "worker default effort",
    ...(focus ? [`focus: ${preset ? councilFocusLabel(focus).toLowerCase() : focus}`] : []),
  ].join(", ");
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
    console.log(`- ${member}: ${meaning[effect]}`);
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
  const details = [
    member.sessionNum != null ? `#${member.sessionNum}` : "",
    councilModelBeside(member.name, member.model),
    member.effort,
  ];
  const text = details.filter(Boolean).join(", ");
  // The key when commands need another word than the name.
  const key = member.key === member.name.toLowerCase() ? "" : `${member.key}: `;
  return `${key}${member.name}${text ? ` (${text})` : ""}`;
}

function councilRef(positionals: string[]): string {
  return encodeURIComponent(positionals[0] ?? err("Name the council (takode council list shows yours)"));
}

/** A member as commands name it; a provider's only member goes by the provider, Gemini for Antigravity too. */
function memberKey(raw: string): string {
  const name = raw.trim().toLowerCase();
  return name === "gemini" ? "antigravity" : name;
}

function nameIn(council: CouncilView, key: string): string {
  return council.members.find((member) => member.key === key)?.name ?? key;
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
