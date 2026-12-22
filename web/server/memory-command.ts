import { workstreamMemoryService } from "./workstream-memory-service.js";
import {
  applyMemoryHandle,
  defaultMachineLine,
  defaultNoteMachine,
  machineTag,
  noteViewLine,
  renderMemoryCatalogView,
  type MemoryViewLine,
} from "./memory-catalog-view.js";
import { memoryHealthSummary, staleCurrentSince } from "./memory-repo-health.js";
import { noteFolder, readVerifiedMarks } from "./memory-repo-layout.js";
import { machineContextForSession, sessionMachineName } from "./remote-host/machines.js";
import { parseMovePlan } from "./memory-move.js";
import { forgetKeptMemoryCatalogs } from "./memory-catalog-cache.js";
import {
  grepMemoryNotes,
  noteVersion,
  readMemoryNotes,
  removeMemoryNote,
  writeMemoryNote,
} from "./memory-note-files.js";
import { memoryCorrectionNotices, type MemoryCorrectionNotice } from "./memory-correction-notices.js";
import {
  daysAgoIso,
  readMemoryUsage,
  recordMemoryUsage,
  usageCounts,
  usageEventFields,
  type MemoryUsageReader,
} from "./memory-usage-log.js";
import { EVERY_AGENT_RULES_COMMIT_HINT } from "../shared/every-agent-rules.js";
import { isIssueInScope, memoryLintScope } from "./workstream-memory-store.js";
import {
  MEMORY_COMMIT_OPERATIONS,
  MEMORY_DESCRIPTION_CHAR_LIMIT,
  MEMORY_NOTE_CHAR_LIMIT,
  MEMORY_NOTE_TYPES,
  type MemoryCatalog,
  type MemoryCommitOperation,
  type MemoryLintIssue,
  type MemoryRepoOptions,
} from "./workstream-memory-types.js";

/** Exact observable result of one `memory` command. */
export interface MemoryCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/** What a `memory` command would otherwise read from its caller's process. */
export interface MemoryCommandContext {
  /** Repo selection defaults; command-line options such as `--root` override them. */
  defaults?: MemoryRepoOptions;
  /** Session making the request: it holds the locks it takes, and the catalog overview names its machine. */
  session?: string;
  /** Whether a lock-holding session has ended, so `lock acquire` can take its lock over. */
  isSessionGone?: (session: string) => boolean;
  /** Key for the per-session catalog snapshot behind `catalog diff`. */
  catalogSessionKey?: string;
  /** Inspect repos without creating, migrating or indexing them. */
  readOnly?: boolean;
  /** Read a file named on the command line (`mv --plan`, `write --file`); `-` is the caller's stdin. */
  readTextFile: (path: string) => Promise<string>;
  /** Who a session is (number, claimed quest and its phase), for the usage log. */
  describeSession?: (session: string) => MemoryUsageReader | undefined;
  /** Tell a session of a memory correction (now, or with its next input); false when it is archived or unknown. */
  notifySession?: (session: string, notice: MemoryCorrectionNotice) => boolean;
  /** Tell a session another one broke its lock; false when it is archived or unknown. */
  tellLockBroken?: (holder: string, by: string | undefined) => boolean;
}

/** Commands that change notes or the dates the catalog shows; injected catalogs are rescanned after them. */
const CATALOG_CHANGING_COMMANDS = new Set(["write", "rm", "mv", "commit", "helpful", "verify"]);
const VALUE_OPTIONS = new Set(["--root", "--server-id", "--server-slug", "--session-space"]);
/** Flags that never take a value, so the next token stays positional. */
const BOOLEAN_FLAGS = new Set(["--json", "--all", "--no-steal-stale", "--help", "--ignore-case", "--force"]);
/** Window for per-note use counts in `catalog show --all`. */
const USAGE_COUNT_DAYS = 30;

/**
 * Commands that change the memory repo or its bookkeeping (locks, helpful marks,
 * catalog handles and freshness snapshots). The server runs these; every other
 * command only reads and may run in the caller's process.
 */
export function isMemoryServerCommand(args: readonly string[]): boolean {
  const parsed = parseMemoryArgs(args);
  if (parsed.flag("help")) return false;
  switch (parsed.command) {
    case "catalog":
    case "helpful":
    case "verify":
    case "mv":
    case "write":
    case "rm":
    case "commit":
      return true;
    case "lock": {
      const subcommand = parsed.positional(0) ?? "status";
      return subcommand === "acquire" || subcommand === "release";
    }
    default:
      return false;
  }
}

/** The command name and the arguments after it, skipping global options before the command. */
export function splitMemoryCommand(args: readonly string[]): { command: string | undefined; rest: string[] } {
  const index = findCommandIndex([...args]);
  return index === -1 ? { command: undefined, rest: [] } : { command: args[index], rest: args.slice(index + 1) };
}

/** The file a command reads from the caller's machine (`mv --plan`, `write --file`), if any. */
export function memoryCommandInputFile(args: readonly string[]): string | undefined {
  const parsed = parseMemoryArgs(args);
  if (parsed.command === "mv") return parsed.option("plan");
  if (parsed.command === "write") return parsed.option("file");
  return undefined;
}

/** Run one `memory` command and capture its output instead of writing to the process. */
export async function runMemoryCommand(
  args: readonly string[],
  context: MemoryCommandContext,
): Promise<MemoryCommandResult> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CommandIo = { print: (text) => stdout.push(text), printError: (text) => stderr.push(text) };
  let exitCode = 0;
  const parsed = parseMemoryArgs(args);
  try {
    exitCode = await executeMemoryCommand(parsed, context, io);
  } catch (error) {
    stderr.push(`Error: ${error instanceof Error ? error.message : String(error)}`);
    exitCode = 1;
  } finally {
    // Even a failed command may have changed notes before it stopped.
    if (parsed.command && CATALOG_CHANGING_COMMANDS.has(parsed.command)) forgetKeptMemoryCatalogs();
  }
  return { exitCode, stdout: joinLines(stdout), stderr: joinLines(stderr) };
}

interface CommandIo {
  print: (text: string) => void;
  printError: (text: string) => void;
}

interface ParsedMemoryArgs {
  command: string | undefined;
  flag: (name: string) => boolean;
  option: (name: string) => string | undefined;
  options: (name: string) => string[];
  positional: (index: number) => string | undefined;
  positionals: () => string[];
}

function parseMemoryArgs(input: readonly string[]): ParsedMemoryArgs {
  const args = [...input];
  const commandIndex = findCommandIndex(args);
  const flag = (name: string) => args.includes(`--${name}`);
  const option = (name: string) => {
    const index = args.indexOf(`--${name}`);
    if (index !== -1 && args[index + 1] && !args[index + 1].startsWith("--")) return args[index + 1];
    return undefined;
  };
  const options = (name: string) => {
    const values: string[] = [];
    for (let index = 0; index < args.length; index++) {
      if (args[index] === `--${name}` && args[index + 1] && !args[index + 1].startsWith("--")) {
        values.push(args[index + 1]);
        index += 1;
      }
    }
    return values;
  };
  const positional = (index: number) => {
    let current = 0;
    const start = commandIndex === -1 ? 0 : commandIndex + 1;
    for (let i = start; i < args.length; i++) {
      if (args[i].startsWith("--")) {
        if (!BOOLEAN_FLAGS.has(args[i]) && args[i + 1] && !args[i + 1].startsWith("--")) i += 1;
        continue;
      }
      if (current === index) return args[i];
      current += 1;
    }
    return undefined;
  };
  const positionals = () => {
    const values: string[] = [];
    for (let index = 0; ; index++) {
      const value = positional(index);
      if (value === undefined) return values;
      values.push(value);
    }
  };
  return {
    command: commandIndex === -1 ? undefined : args[commandIndex],
    flag,
    option,
    options,
    positional,
    positionals,
  };
}

function findCommandIndex(tokens: string[]): number {
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (!token.startsWith("--")) return index;
    if (VALUE_OPTIONS.has(token) && tokens[index + 1] && !tokens[index + 1].startsWith("--")) index += 1;
  }
  return -1;
}

function joinLines(lines: string[]): string {
  return lines.length ? `${lines.join("\n")}\n` : "";
}

/** Usage text printed by `memory --help` and after unknown commands. */
export function memoryCommandUsage(): string {
  return `Usage: memory [options] <command> [args]

Memory is a Git repo of Markdown notes in topic folders. Load the \`memory\` skill before
writing, moving or reorganizing notes; it has the full workflow and the curation procedure.

Reading:
  catalog show [--seen HANDLE]
      The catalog: recently updated notes plus one line per top-level folder.
  catalog show <folder> [--seen HANDLE]
      Every note in one folder. Before relying on memory, list every folder that matches your task.
  catalog show --all [--seen HANDLE]
      Every note in the repo (for curation).
  catalog diff [--seen HANDLE]
      Notes whose content changed since this session last looked.
  Every catalog output ends with a memory handle. Pass the newest handle with --seen on your next
  read to leave out entries already shown (they are counted, not listed). Without --seen the output
  is complete. --json prints full machine-readable fields without dedupe.
  read <path>...
      Print notes in full (repo-relative paths, as the catalog shows them). A folder path prints
      its listing; a note folder's listing is the index of its notes. Reads are recorded.
  grep <pattern> [<folder-or-note>...] [--ignore-case] [--limit N]
      Matching lines as path:line:text. The pattern is a JavaScript regular expression.
  helpful <path>... --why TEXT
      Record that notes changed what you did, and how. A mark counts as touching the note for the
      recent list. Don't mark a note only because you edited it.
  verify <path>... --why TEXT
      Record that you checked notes still hold, and against what, without editing them. Clears the
      stale-current-note warning for 30 days.
  repo path
      Print the resolved repo root (on the Takode server's machine).

Writing (hold the lock):
  lock status|acquire|release [--owner NAME] [--ttl-ms N]
      Only the session holding the lock releases it; acquire takes over an expired or abandoned
      one. release --force breaks another session's lock and tells it: only for a holder stuck
      mid-write.
  write <path> --file <draft>|-
      Create or replace a note or folder README with the draft's full text (- reads stdin).
      Replacing needs your session to have read the note's current version with memory read.
  rm <path>
      Delete a note.
  mv <old-path> <new-path> | mv --plan <file>
      Move notes and rewrite every reference to them. A plan has one "old new" pair per line.
  lint [--all]
      Health check of your uncommitted changes: problems in the notes you changed and the folders
      holding them (memory commit refuses until they are fixed), the notes your quest read, and a
      count of problems elsewhere. --all lists every problem in the repo.
  status | diff
      Pending Git changes.
  commit --message TEXT [--quest q-N] [--session N] [--operation update|repair|...] [--memory-id PATH] [--source REF]
      Commit with provenance trailers. Stamps \`updated:\` on changed notes unless --operation repair
      (use repair for moves, README edits and description fixes). Use --operation supersede when
      the commit corrects what a note said: sessions that read the old version are told.

Commands run on the Takode server that owns the repo, so they work the same from any machine;
run them from a Takode session or set COMPANION_PORT to the server's port. Without a server,
reading commands run against the local repo and writing commands fail.

Options:
  --root PATH            Override the memory repo root for this command.
  --server-slug SLUG     Override the server slug used for default repo discovery.
  --session-space SLUG   Override the session-space slug used for default repo discovery.
  --json                 Machine-readable output.

Default repo: ~/.companion/memory/<serverSlug>/<sessionSpace>, auto-created with Git.

Note frontmatter:
  description: "Read when/before/for ..." routing line ("Read first for ..." for a folder's overview note; not linted), at most ${MEMORY_DESCRIPTION_CHAR_LIMIT} characters
  type: one of ${MEMORY_NOTE_TYPES.join(", ")}
  updated: YYYY-MM-DD (stamped by memory commit)
  machines: [name, ...] (machines the note was written on; stamped by memory write and commit)
  source: [q-N]   (quest ID for quest-backed notes; session:<id> only without a quest)
Notes live in topic folders (5-25 notes each), each with a README.md holding a one-line description.
A note over ${MEMORY_NOTE_CHAR_LIMIT.toLocaleString("en-US")} characters becomes a note folder: a folder in its topic folder whose README.md
has the description and \`kind: note\`, holding 2-25 notes (see the memory skill).

Write flow:
  memory lock acquire --owner <session-or-role>
  memory write <path> --file <draft>   (move notes only with memory mv)
  memory lint
  memory diff
  memory commit --message "Update memory" --source <source-ref> --memory-id <repo-relative-path>
  memory lock release`;
}

async function executeMemoryCommand(
  parsed: ParsedMemoryArgs,
  context: MemoryCommandContext,
  io: CommandIo,
): Promise<number> {
  const { command, flag, option, options, positional, positionals } = parsed;
  const jsonOutput = flag("json");
  const out = (data: unknown) => io.print(JSON.stringify(data, null, 2));
  const repoOptions = (): MemoryRepoOptions => {
    const overrides = {
      root: option("root"),
      serverId: option("server-id"),
      serverSlug: option("server-slug"),
      sessionSpaceSlug: option("session-space"),
    };
    const defined = Object.fromEntries(Object.entries(overrides).filter(([, value]) => value !== undefined));
    return {
      ...context.defaults,
      ...defined,
      ...(context.catalogSessionKey ? { catalogSessionKey: context.catalogSessionKey } : {}),
      ...(context.session ? { lockHolder: context.session } : {}),
      ...(context.readOnly ? { readOnly: true } : {}),
    };
  };

  const reader = (): MemoryUsageReader | undefined =>
    context.session ? { session: context.session, ...context.describeSession?.(context.session) } : undefined;

  if (!command || flag("help") || command === "help") {
    io.print(memoryCommandUsage());
    return 0;
  }

  if (command === "repo") {
    const subcommand = positional(0) ?? "path";
    if (subcommand !== "path") throw new Error("repo subcommand must be path");
    const repo = workstreamMemoryService.resolveRepo(repoOptions());
    if (jsonOutput) out(repo);
    else io.print(repo.root);
    return 0;
  }

  if (command === "catalog") {
    const subcommand = positional(0);
    if (subcommand === "diff") {
      await printCatalogDiff(
        await workstreamMemoryService.catalogDiff(repoOptions()),
        repoOptions(),
        { json: jsonOutput, seen: option("seen") },
        io,
      );
      return 0;
    }
    if (subcommand && subcommand !== "show") throw new Error("catalog subcommand must be show or diff");
    const folder = positional(1);
    if (jsonOutput) {
      const catalog = await workstreamMemoryService.catalog(repoOptions());
      out({ repo: catalog.repo, entries: catalog.entries, folders: catalog.folders, issues: catalog.issues });
      if (!folder) await workstreamMemoryService.markCatalogSeen(catalog, repoOptions());
      return 0;
    }
    const request = folder
      ? ({ mode: "folder", folder } as const)
      : flag("all")
        ? ({ mode: "all" } as const)
        : ({ mode: "overview" } as const);
    const usage =
      request.mode === "all"
        ? usageCounts(
            await readMemoryUsage(
              workstreamMemoryService.resolveRepo(repoOptions()).root,
              daysAgoIso(USAGE_COUNT_DAYS),
            ),
          )
        : undefined;
    const { catalog, view } = await workstreamMemoryService.catalogView(
      request,
      repoOptions(),
      option("seen"),
      machineContextForSession(context.session) ?? undefined,
      usage,
    );
    io.print(view.text);
    if (!folder) await workstreamMemoryService.markCatalogSeen(catalog, repoOptions());
    return 0;
  }

  if (command === "read") {
    const paths = positionals();
    if (!paths.length) throw new Error("read needs at least one repo-relative note or folder path");
    const results = await readNotesOrFolders(paths, repoOptions());
    const notes = results.filter((result) => "content" in result) as { path: string; content: string }[];
    if (!context.readOnly && notes.length) {
      const at = new Date().toISOString();
      await recordMemoryUsage(
        workstreamMemoryService.resolveRepo(repoOptions()).root,
        notes.map((note) => ({
          at,
          kind: "read",
          path: note.path,
          version: noteVersion(note.content),
          ...usageEventFields(reader()),
        })),
      );
    }
    if (jsonOutput) out(results);
    else {
      const verified = await readVerifiedMarks(workstreamMemoryService.resolveRepo(repoOptions()).root);
      io.print(
        results
          .map((result) => {
            const text = "content" in result ? result.content.trimEnd() + verifyHint(result, verified) : result.index;
            return (results.length > 1 ? `==> ${result.path} <==\n` : "") + text;
          })
          .join("\n\n"),
      );
    }
    return 0;
  }

  if (command === "grep") {
    const [pattern, ...paths] = positionals();
    if (!pattern) throw new Error("grep needs a pattern");
    const result = await grepMemoryNotes(
      pattern,
      { paths, ignoreCase: flag("ignore-case"), limit: parsePositiveInt(option("limit"), "--limit") ?? 200 },
      repoOptions(),
    );
    if (jsonOutput) out(result);
    else if (!result.lines.length) io.print("No matches.");
    else {
      io.print(result.lines.join("\n"));
      if (result.omitted)
        io.print(`(${result.omitted} more matching lines; narrow the pattern, pass a folder, or raise --limit)`);
    }
    return 0;
  }

  if (command === "write") {
    const path = positional(0);
    if (!path) throw new Error("write needs a repo-relative note path");
    const written = await writeMemoryNote(
      path,
      await context.readTextFile(requireOption(option, "file")),
      repoOptions(),
      sessionMachineName(context.session),
    );
    if (jsonOutput) out({ written });
    else io.print(`Wrote ${written}.`);
    return 0;
  }

  if (command === "rm") {
    const path = positional(0);
    if (!path) throw new Error("rm needs a repo-relative note path");
    const removed = await removeMemoryNote(path, repoOptions());
    if (jsonOutput) out({ removed });
    else io.print(`Removed ${removed}.`);
    return 0;
  }

  if (command === "helpful" || command === "verify") {
    const paths = positionals();
    if (!paths.length) throw new Error(`${command} needs at least one repo-relative note path`);
    const why = option("why")?.trim();
    if (!why) {
      throw new Error(
        command === "helpful"
          ? '--why is required: say what the note changed in your work, e.g. --why "its release check caught the unsigned build"'
          : '--why is required: say what you checked, e.g. --why "ports and tmux names match the running setup"',
      );
    }
    const result =
      command === "helpful"
        ? await workstreamMemoryService.markHelpful(paths, why, repoOptions(), reader())
        : await workstreamMemoryService.markVerified(paths, why, repoOptions(), reader());
    if (jsonOutput) out(result);
    else
      io.print(
        `Marked ${result.marked.length} note(s) ${command === "helpful" ? "helpful" : "verified"} on ${result.date}.`,
      );
    return 0;
  }

  if (command === "mv") {
    const planPath = option("plan");
    const moves = planPath
      ? parseMovePlan(await context.readTextFile(planPath))
      : (() => {
          const [from, to] = positionals();
          if (!from || !to) throw new Error("mv needs <old-path> <new-path>, or --plan <file>");
          return [{ from, to }];
        })();
    const result = await workstreamMemoryService.move(moves, repoOptions());
    if (jsonOutput) out(result);
    else
      io.print(
        `Moved ${result.moved} note(s); rewrote references in ${result.rewrittenNotes} other note(s). Commit with --operation repair.`,
      );
    return 0;
  }

  if (command === "lint" || command === "doctor") {
    const catalog = await workstreamMemoryService.lint(repoOptions());
    const errors = catalog.issues.filter((issue) => issue.severity === "error").length;
    if (jsonOutput) {
      out({
        ok: !errors,
        repo: catalog.repo,
        entries: catalog.entries,
        issues: catalog.issues,
        changedPaths: catalog.changedPaths,
      });
      return errors ? 1 : 0;
    }
    io.print(await memoryHealthSummary(catalog));
    if (flag("all")) printIssues(catalog.issues, io);
    else await printScopedLint(catalog, reader(), io);
    const warnings = catalog.issues.filter((issue) => issue.severity === "warning").length;
    io.print(
      errors || warnings ? `Memory lint found ${errors} errors and ${warnings} warnings.` : "Memory lint passed.",
    );
    return errors ? 1 : 0;
  }

  if (command === "lock") {
    const subcommand = positional(0) ?? "status";
    if (subcommand === "status") {
      const status = await workstreamMemoryService.lockStatus(repoOptions());
      if (jsonOutput) out(status);
      else io.print(status.locked ? `locked: ${status.owner ?? "unknown"} ${status.expiresAt ?? ""}` : "unlocked");
      return 0;
    }
    if (subcommand === "acquire") {
      const status = await workstreamMemoryService.acquireLock({
        ...repoOptions(),
        owner: option("owner"),
        ttlMs: parsePositiveInt(option("ttl-ms"), "--ttl-ms"),
        stealStale: !flag("no-steal-stale"),
        isSessionGone: context.isSessionGone,
      });
      if (jsonOutput) out(status);
      else io.print(`locked: ${status.lockPath}`);
      return 0;
    }
    if (subcommand === "release") {
      const status = await workstreamMemoryService.releaseLock({ ...repoOptions(), force: flag("force") });
      const broke = status.broke;
      const told = broke?.session ? (context.tellLockBroken?.(broke.session, context.session) ?? false) : false;
      if (jsonOutput) out({ ...status, ...(broke ? { holderTold: told } : {}) });
      else if (!broke) io.print("unlocked");
      else {
        const holder = broke.session ? `session ${broke.session}` : "a caller without a session";
        io.print(
          `Broke the lock of ${holder} (owner ${broke.owner ?? "unknown"}, taken ${broke.acquiredAt ?? "at an unknown time"}); ` +
            (told ? "it was told." : "it could not be told (no live session)."),
        );
      }
      return 0;
    }
    throw new Error("lock subcommand must be status, acquire, or release");
  }

  if (command === "status") {
    const status = await workstreamMemoryService.gitStatus(repoOptions());
    if (jsonOutput) out({ status });
    else io.print(status || "clean");
    return 0;
  }

  if (command === "diff") {
    io.print(await workstreamMemoryService.gitDiff(repoOptions()));
    return 0;
  }

  if (command === "commit") {
    const result = await workstreamMemoryService.commit({
      ...repoOptions(),
      message: requireOption(option, "message"),
      quest: option("quest"),
      session: option("session"),
      operation: parseOperation(option("operation")),
      memoryIds: [...options("memory-id"), ...parseCsv(option("memory-ids"))],
      sources: [...options("source"), ...parseCsv(option("sources"))],
      machine: sessionMachineName(context.session),
    });
    const told =
      result.committed && parseOperation(option("operation")) === "supersede"
        ? await sendCorrectionNotices(result, repoOptions(), reader(), context)
        : 0;
    if (jsonOutput) out(told ? { ...result, toldSessions: told } : result);
    else {
      io.print(result.committed ? `committed ${result.sha}` : result.message);
      if (told) {
        io.print(
          `Told ${told} session(s) that read the earlier version: running ones now, idle ones with their next message.`,
        );
      }
      const reorganized = parseOperation(option("operation")) === "repair";
      if (result.committed && !reorganized && reader()?.isLeader) io.print(EVERY_AGENT_RULES_COMMIT_HINT);
    }
    return 0;
  }

  io.printError(`Error: Unknown memory command: ${command}`);
  io.print(memoryCommandUsage());
  return 1;
}

async function printCatalogDiff(
  diff: Awaited<ReturnType<typeof workstreamMemoryService.catalogDiff>>,
  repoOptions: MemoryRepoOptions,
  view: { json: boolean; seen: string | undefined },
  io: CommandIo,
): Promise<void> {
  if (view.json) {
    io.print(JSON.stringify(diff, null, 2));
    return;
  }
  // Versions must match catalog outputs so a later listing can skip what diff already showed.
  const catalog = await workstreamMemoryService.catalog(repoOptions);
  const hashes = catalog.contentHashes ?? {};
  const defaultMachine = defaultNoteMachine(catalog.entries);
  const lines: MemoryViewLine[] = [{ text: `Memory repo: ${diff.repo.root}` }];
  lines.push({
    text: diff.previousSeenAt
      ? `Catalog changes since ${diff.previousSeenAt}:`
      : "No prior catalog snapshot for this session; current entries are shown as new:",
  });
  if (!diff.changes.length) lines.push({ text: "No catalog changes since last seen." });
  else lines.push(...defaultMachineLine(defaultMachine));
  for (const change of diff.changes) {
    const entry = change.after ?? change.before;
    const description = entry?.description ? ` ${entry.description}` : "";
    const tag = change.after ? machineTag(change.after, defaultMachine) : "";
    const text = `${change.kind}: ${change.path}${tag}${description}`;
    // A changed note's new version is now shown; record it so later reads can skip it.
    lines.push(change.after ? { ...noteViewLine(change.after, hashes[change.path], defaultMachine), text } : { text });
  }
  const rendered = await applyMemoryHandle(diff.repo.root, lines, { seen: view.seen });
  io.print(rendered.text);
}

type ReadResult = { path: string; content: string } | { path: string; index: string };

/**
 * A line after a `current` note nobody has updated or verified in 30 days, asking the reader to
 * confirm it if they checked it (a trial: lint's stale advice alone reached no one).
 */
function verifyHint(note: { path: string; content: string }, verified: Record<string, string>): string {
  const field = (key: string) => note.content.match(new RegExp(`^${key}:\\s*(\\S+)`, "m"))?.[1] ?? "";
  const since = staleCurrentSince({ type: field("type"), updated: field("updated"), verified: verified[note.path] });
  if (!since) return "";
  return `\n\n[This current note was last updated or verified on ${since}. If you checked that it still holds, run \`memory verify ${note.path} --why "<what you checked>"\`; if it no longer holds, update it.]`;
}

/**
 * Notes in full; a folder path gives the folder's listing instead (a note folder's is the index
 * of its notes), and a note that grew into a note folder gives that folder's index, so old
 * references keep working.
 */
async function readNotesOrFolders(paths: string[], options: MemoryRepoOptions): Promise<ReadResult[]> {
  let catalog: MemoryCatalog | undefined;
  const folderIndex = async (folder: string) => {
    catalog ??= await workstreamMemoryService.catalog(options);
    const { text } = await renderMemoryCatalogView(catalog, { mode: "folder", folder }, { storeHandle: false });
    // A read is not a catalog listing: no handle to pass on.
    return text.replace(/\n\[memory handle: [^\n]*\]$/, "");
  };
  const results: ReadResult[] = [];
  for (const path of paths) {
    const cleaned = path
      .trim()
      .replace(/^\.\//, "")
      .replace(/^\/+|\/+$/g, "");
    if (!cleaned.endsWith(".md")) {
      results.push({ path: `${cleaned}/`, index: await folderIndex(cleaned) });
      continue;
    }
    try {
      results.push(...(await readMemoryNotes([path], options)));
    } catch (error) {
      const stem = cleaned.slice(0, -".md".length);
      catalog ??= await workstreamMemoryService.catalog(options);
      if (!catalog.folders.some((folder) => folder.path === stem && folder.kind === "note")) throw error;
      results.push({
        path: cleaned,
        index: `${cleaned} is now the note folder ${stem}/. Read the notes you need from its index:\n${await folderIndex(stem)}`,
      });
    }
  }
  return results;
}

/**
 * `memory lint` for a Memory phase: errors anywhere (they block every commit), then problems in
 * what this session changed, the notes its quest read, and a count of the rest.
 */
async function printScopedLint(
  catalog: MemoryCatalog & { changedPaths: string[] },
  reader: MemoryUsageReader | undefined,
  io: CommandIo,
): Promise<void> {
  const scope = memoryLintScope(catalog.changedPaths);
  const inScope = catalog.issues.filter((issue) => isIssueInScope(issue, scope));
  const elsewhere = catalog.issues.filter((issue) => !isIssueInScope(issue, scope));
  const blockingElsewhere = elsewhere.filter((issue) => issue.severity === "error");
  if (blockingElsewhere.length) {
    io.print("\nErrors in notes you didn't change (they block every commit):");
    printIssueLines(blockingElsewhere, io);
  }
  if (!catalog.changedPaths.length) io.print("\nNo uncommitted changes.");
  else {
    io.print("\nWhat you changed (memory commit refuses until every error here is fixed):");
    if (inScope.length) printIssueLines(inScope, io);
    else io.print("  No problems.");
    const folders = [...new Set(catalog.changedPaths.map(noteFolder).filter(Boolean))].sort();
    if (folders.length) {
      io.print(
        `Before committing, look at ${folders.map((folder) => `${folder}/`).join(", ")} as a whole: merge, move or split notes where that helps (\`memory catalog show <folder>\`).`,
      );
    }
  }
  if (reader?.quest) await printQuestReads(catalog.repo.root, reader.quest, io);
  const warningsElsewhere = elsewhere.filter((issue) => issue.severity === "warning").length;
  if (warningsElsewhere) {
    io.print(
      `\nElsewhere: ${warningsElsewhere} ${warningsElsewhere === 1 ? "warning" : "warnings"} about notes and folders you didn't change (\`memory lint --all\`).`,
    );
  }
}

/** Which notes sessions read for `quest`, so the Memory phase can mark the ones that helped. */
async function printQuestReads(root: string, quest: string, io: CommandIo): Promise<void> {
  const events = (await readMemoryUsage(root)).filter((event) => event.quest?.toLowerCase() === quest.toLowerCase());
  const reads = new Map<string, Set<string>>();
  const helpful = new Set<string>();
  for (const event of events) {
    if (event.kind === "helpful") helpful.add(event.path);
    if (event.kind !== "read") continue;
    const who = [event.phase, event.sessionNum !== undefined ? `#${event.sessionNum}` : ""].filter(Boolean).join(" ");
    reads.set(event.path, (reads.get(event.path) ?? new Set()).add(who));
  }
  if (!reads.size) return;
  io.print(`\nNotes read for ${quest} (mark the ones that changed what you did: memory helpful <path> --why "..."):`);
  for (const [path, who] of [...reads].sort(([a], [b]) => a.localeCompare(b))) {
    const facts = [[...who].filter(Boolean).join(", "), helpful.has(path) ? "marked helpful" : ""].filter(Boolean);
    io.print(`  ${path}${facts.length ? ` (${facts.join("; ")})` : ""}`);
  }
}

/** After a correcting commit, tell the live sessions that read an earlier version of its notes. */
async function sendCorrectionNotices(
  result: { changedNotes?: string[]; message: string },
  options: MemoryRepoOptions,
  reader: MemoryUsageReader | undefined,
  context: MemoryCommandContext,
): Promise<number> {
  if (!context.notifySession || !result.changedNotes?.length) return 0;
  const notices = await memoryCorrectionNotices({
    root: workstreamMemoryService.resolveRepo(options).root,
    notes: result.changedNotes,
    subject: result.message.split("\n", 1)[0] ?? "",
    // The reader's session is the resolved ID reads were recorded under.
    ...(reader?.session ? { committer: reader.session } : {}),
    ...(reader?.sessionNum !== undefined ? { committerNum: reader.sessionNum } : {}),
    ...(reader?.quest ? { quest: reader.quest } : {}),
    ...(reader?.questLeader ? { questLeader: reader.questLeader } : {}),
  });
  let told = 0;
  for (const [session, notice] of notices) if (context.notifySession(session, notice)) told++;
  return told;
}

function printIssueLines(issues: MemoryLintIssue[], io: CommandIo): void {
  for (const issue of issues) {
    const label = issue.severity === "error" ? "error" : issue.advisory ? "suggestion" : "warning";
    io.print(`  ${label}: ${issue.path ? `${issue.path}: ` : ""}${issue.message}`);
  }
}

function printIssues(issues: { severity: string; path?: string; message: string }[], io: CommandIo): void {
  if (!issues.length) return;
  io.print("\nIssues:");
  for (const issue of issues) {
    const path = issue.path ? `${issue.path}: ` : "";
    io.print(`  ${issue.severity}: ${path}${issue.message}`);
  }
}

function parseCsv(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

function parsePositiveInt(raw: string | undefined, label: string): number | undefined {
  if (!raw) return undefined;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) throw new Error(`${label} must be a positive integer`);
  return parsed;
}

function parseOperation(raw: string | undefined): MemoryCommitOperation | undefined {
  if (!raw) return undefined;
  if (MEMORY_COMMIT_OPERATIONS.includes(raw as MemoryCommitOperation)) return raw as MemoryCommitOperation;
  throw new Error(`--operation must be one of: ${MEMORY_COMMIT_OPERATIONS.join(", ")}`);
}

function requireOption(option: (name: string) => string | undefined, name: string): string {
  const value = option(name);
  if (!value?.trim()) throw new Error(`--${name} is required`);
  return value.trim();
}
