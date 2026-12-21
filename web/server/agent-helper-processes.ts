import { execFile } from "node:child_process";
import { open, readFile, readlink } from "node:fs/promises";
import { promisify } from "node:util";
import type { AgentHelperProcess } from "../shared/session-helpers.js";

const MAX_TASK_LENGTH = 200;
const MAX_DOING_LENGTH = 160;
/** How much of a `codex exec` output file's end is read for its latest message. */
const PROGRESS_TAIL_BYTES = 64 * 1024;

/** A process as listed for the scan: its arguments split exactly where the machine can tell. */
export interface ScannedProcess {
  pid: number;
  ppid: number;
  /** Seconds since it started. */
  elapsedSeconds: number;
  argv: string[];
}

/**
 * The agent CLIs running among the processes `rootPid` (a session's backend)
 * started, at any depth: `codex exec`, `claude -p` and `gemini -p`, the ways
 * a session runs other agents from its own commands. Each comes with the
 * start of its task and the shell command it runs now, so a quest's card can
 * say who is working on what. The backend itself is not one of them.
 */
export async function findAgentHelperProcesses(rootPid: number): Promise<AgentHelperProcess[]> {
  const listed = await listProcesses();
  const tree = descendantsOf(rootPid, listed);
  // `ps` joins arguments with spaces; Linux keeps them apart in /proc, which matters for prompts.
  const exact = await Promise.all(
    tree.map(async (proc) => ({ ...proc, argv: (await readArgv(proc.pid)) ?? proc.argv })),
  );
  const helpers = agentHelpersAmong(rootPid, exact, Date.now());
  const progress = await Promise.all(
    helpers.map((helper) => (helper.program === "codex exec" ? readCodexExecProgress(helper.pid) : null)),
  );
  return helpers.map((helper, index) => {
    const message = progress[index];
    return message ? { ...helper, doing: clip(message, MAX_DOING_LENGTH) } : helper;
  });
}

/** {@link findAgentHelperProcesses} over a given process list, oldest helper first. */
export function agentHelpersAmong(rootPid: number, processes: ScannedProcess[], now: number): AgentHelperProcess[] {
  const tree = descendantsOf(rootPid, processes);
  const helpers: Array<AgentHelperProcess & { elapsedSeconds: number }> = [];
  for (const proc of tree) {
    const agent = recognizeAgent(proc.argv);
    if (!agent) continue;
    const command = latestShellCommand(proc.pid, tree);
    helpers.push({
      pid: proc.pid,
      program: agent.program,
      task: clip(agent.task, MAX_TASK_LENGTH),
      startedAt: now - proc.elapsedSeconds * 1000,
      ...(command ? { doing: clip(command, MAX_DOING_LENGTH) } : {}),
      elapsedSeconds: proc.elapsedSeconds,
    });
  }
  return helpers
    .sort((a, b) => b.elapsedSeconds - a.elapsedSeconds || a.pid - b.pid)
    .map(({ elapsedSeconds: _elapsed, ...helper }) => helper);
}

/** Which agent CLI the arguments run non-interactively, and its task; null for anything else. */
export function recognizeAgent(argv: readonly string[]): { program: string; task: string } | null {
  const args = scriptArgs(argv);
  const name = programName(args);
  if (!name) return null;
  const rest = args.slice(1);
  if (name === "codex") {
    // `exec` (alias `e`) and `review` run a task and exit; the rest are the TUI, servers and setup.
    const sub = rest[0];
    if (sub !== "exec" && sub !== "e" && sub !== "review") return null;
    const program = sub === "review" ? "codex review" : "codex exec";
    return { program, task: promptOf(rest.slice(1)) || outputFileOf(rest, ["-o", "--output-last-message"]) };
  }
  if (name === "claude" || name === "gemini") {
    const printFlags = name === "claude" ? ["-p", "--print"] : ["-p", "--prompt"];
    const flag = rest.find((arg) => printFlags.includes(arg) || printFlags.some((f) => arg.startsWith(`${f}=`)));
    if (!flag) return null;
    return { program: `${name} -p`, task: promptOf(rest) };
  }
  return null;
}

/**
 * The prompt: the last argument holding a space, as a prompt does and paths, models and
 * flags rarely do. Where arguments could not be told apart (macOS `ps`), the words after
 * the last option and its value.
 */
function promptOf(args: readonly string[]): string {
  const spaced = [...args].reverse().find((arg) => /\s/.test(arg) && !arg.startsWith("-"));
  if (spaced) return oneLine(spaced);
  const lastFlag = args.findLastIndex((arg) => arg.startsWith("-"));
  return oneLine(args.slice(lastFlag < 0 ? 0 : lastFlag + 2).join(" "));
}

function outputFileOf(args: readonly string[], flags: string[]): string {
  const index = args.findIndex((arg) => flags.includes(arg));
  const path = index >= 0 ? args[index + 1] : undefined;
  return path ? `writes ${path.split("/").pop()}` : "";
}

/** Arguments from the CLI's own name on: `node …/claude-code/cli.js -p` reads as `claude -p`. */
function scriptArgs(argv: readonly string[]): readonly string[] {
  const first = baseName(argv[0] ?? "");
  return (first === "node" || first === "bun" || first === "deno") && argv.length > 1 ? argv.slice(1) : argv;
}

function programName(args: readonly string[]): "codex" | "claude" | "gemini" | null {
  const path = args[0] ?? "";
  const base = baseName(path).replace(/\.(c|m)?js$/, "");
  if (base === "codex" || base === "claude" || base === "gemini") return base;
  // An npm package's entry script, such as `@anthropic-ai/claude-code/cli.js`.
  if (/(^|\/)@anthropic-ai\/claude-code\//.test(path)) return "claude";
  if (/(^|\/)@openai\/codex\//.test(path)) return "codex";
  if (/(^|\/)@google\/gemini-cli\//.test(path)) return "gemini";
  return null;
}

/**
 * The command the agent runs now: the newest `sh -c` (or bash, zsh) among its own
 * processes, without Claude's wrapper around the command it was given.
 */
function latestShellCommand(agentPid: number, tree: ScannedProcess[]): string | null {
  const shells = descendantsOf(agentPid, tree).flatMap((proc) => {
    const command = shellCommand(proc.argv);
    return command ? [{ command, elapsedSeconds: proc.elapsedSeconds }] : [];
  });
  const newest = shells.sort((a, b) => a.elapsedSeconds - b.elapsedSeconds)[0];
  return newest ? oneLine(unwrapClaudeCommand(newest.command)) : null;
}

function shellCommand(argv: readonly string[]): string | null {
  if (!["sh", "bash", "zsh", "dash", "fish"].includes(baseName(argv[0] ?? ""))) return null;
  const flag = argv.findIndex((arg, index) => index > 0 && /^-[a-z]*c$/.test(arg));
  return flag > 0 ? (argv[flag + 1] ?? null) : null;
}

/** Claude runs `source <snapshot> && … && eval '<command>' < /dev/null && pwd -P >| …`. */
function unwrapClaudeCommand(command: string): string {
  const match = command.match(/&& eval '((?:[^']|'\\'')*)' < \/dev\/null/);
  return match ? match[1]!.replaceAll("'\\''", "'") : command;
}

/**
 * The latest message a `codex exec` wrote to the file its output goes to, which is how
 * a session runs many of them at once (`codex exec … > ep1.log &`): the first line after
 * its last `codex` heading, or the `agent_message` of its last `--json` event. Null when
 * its output is not a file (Linux only) or it has written no message yet.
 */
async function readCodexExecProgress(pid: number): Promise<string | null> {
  if (process.platform !== "linux") return null;
  const path = await readlink(`/proc/${pid}/fd/1`).catch(() => null);
  if (!path?.startsWith("/")) return null;
  const handle = await open(path, "r").catch(() => null);
  if (!handle) return null;
  try {
    const { size, isFile } = await handle.stat().then((info) => ({ size: info.size, isFile: info.isFile() }));
    if (!isFile) return null;
    const length = Math.min(size, PROGRESS_TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, size - length);
    return codexExecLatestMessage(buffer.toString("utf-8"));
  } finally {
    await handle.close();
  }
}

/** The latest agent message in the end of `codex exec` output, plain or `--json`. */
export function codexExecLatestMessage(tail: string): string | null {
  const lines = tail.split("\n");
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]!;
    if (line === "codex") {
      const message = lines.slice(index + 1).find((next) => next.trim().length > 0);
      return message ? oneLine(message) : null;
    }
    if (line.startsWith("{") && line.includes('"agent_message"')) {
      try {
        const event = JSON.parse(line) as { item?: { type?: string; text?: unknown } };
        if (event.item?.type === "agent_message" && typeof event.item.text === "string") {
          const first = event.item.text.split("\n").find((text) => text.trim().length > 0);
          if (first) return oneLine(first);
        }
      } catch {
        // A line cut by the start of the tail.
      }
    }
  }
  return null;
}

function descendantsOf(rootPid: number, processes: readonly ScannedProcess[]): ScannedProcess[] {
  const children = new Map<number, ScannedProcess[]>();
  for (const proc of processes) {
    const siblings = children.get(proc.ppid);
    if (siblings) siblings.push(proc);
    else children.set(proc.ppid, [proc]);
  }
  const found: ScannedProcess[] = [];
  const pending = [rootPid];
  const seen = new Set(pending);
  while (pending.length > 0) {
    for (const child of children.get(pending.pop()!) ?? []) {
      if (seen.has(child.pid)) continue;
      seen.add(child.pid);
      found.push(child);
      pending.push(child.pid);
    }
  }
  return found;
}

async function listProcesses(): Promise<ScannedProcess[]> {
  // Promisified when called, so importing this module (every route does) never touches `execFile`.
  const { stdout } = await promisify(execFile)(
    "ps",
    ["-A", "-ww", "-o", "pid=", "-o", "ppid=", "-o", "etime=", "-o", "args="],
    {
      timeout: 5_000,
      maxBuffer: 32 * 1024 * 1024,
    },
  );
  return stdout.split("\n").flatMap((line) => {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/);
    if (!match) return [];
    return [
      {
        pid: Number(match[1]),
        ppid: Number(match[2]),
        elapsedSeconds: parseElapsed(match[3]!),
        argv: match[4]!.trim().split(/\s+/),
      },
    ];
  });
}

/** `ps` elapsed time, `[[dd-]hh:]mm:ss`, in seconds. */
export function parseElapsed(text: string): number {
  const [days, clock] = text.includes("-") ? text.split("-", 2) : ["0", text];
  const parts = clock!.split(":").map(Number);
  while (parts.length < 3) parts.unshift(0);
  const [hours, minutes, seconds] = parts;
  return Number(days) * 86_400 + hours! * 3_600 + minutes! * 60 + seconds!;
}

async function readArgv(pid: number): Promise<string[] | null> {
  if (process.platform !== "linux") return null;
  const raw = await readFile(`/proc/${pid}/cmdline`, "utf-8").catch(() => "");
  const argv = raw.split("\0");
  if (argv.at(-1) === "") argv.pop();
  return argv.length > 0 ? argv : null;
}

function baseName(path: string): string {
  return path.split("/").pop() ?? path;
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
