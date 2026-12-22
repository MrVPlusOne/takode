import { mkdirSync } from "node:fs";
import { readdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { inheritedLaunchEnv } from "../cli-launcher-env.js";
import { TAKODE_EXEC_JOB_ENV } from "../cli-wrapper-paths.js";
import { getEnrichedPath } from "../path-resolver.js";
import { replaceFileWithChunks } from "../chunked-file-write.js";
import { LOCAL_HOST_ID, type CommandOutputEnds, type HostProcessEvent } from "../../shared/host-protocol.js";
import {
  describeExecOutcome,
  HOST_EXEC_MESSAGE_SOURCE,
  HOST_EXEC_MESSAGE_TAG,
  middleTruncate,
  type ExecJob,
} from "../../shared/host-exec.js";
import { formatLeaseWaitDuration as formatDuration } from "../../shared/resource-lease-message.js";
import { commandLeasePurpose } from "../../shared/resource-lease-purpose.js";
import type { BackgroundTaskInfo, BackgroundTaskSnapshot } from "../bridge/adapter-interface.js";
import { backgroundJobWaitEndsAt } from "../bridge/board-stall-participants.js";
import type { ResourceLeaseManager } from "../resource-lease-manager.js";
import type { ResourceLease } from "../resource-lease-types.js";
import {
  CommandLog,
  describeLogEnds,
  locateLines,
  locateTail,
  logSize,
  readLogEnds,
  shortLogEnds,
  type LogEnds,
  type LogRange,
} from "./command-log.js";
import { fileChunks } from "./file-chunks.js";
import { HostUnavailableError } from "./host-link-errors.js";
import type { HostLinkManager, RemoteProcess } from "./host-link-manager.js";
import { reportCallerGoneStops, type CallerGoneReportDeps } from "./exec-caller-gone.js";

/** A request `takode exec` cannot carry out, with the HTTP status to answer with. */
export class HostExecError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 503,
    message: string,
  ) {
    super(message);
    this.name = "HostExecError";
  }
}

/** A command's output cannot be read now, because the machine that keeps it is offline. */
class OutputOfflineError extends HostExecError {
  constructor(message: string) {
    super(409, message);
  }
}

export interface HostExecDeps {
  links: Pick<HostLinkManager, "spawn" | "adopt" | "startBlocker" | "status" | "supports" | "request" | "files">;
  /** The machine a name or id names: a registered host, or this machine as `local`. */
  resolveHost: (nameOrId: string) => Promise<{ id: string; name: string } | null>;
  /** Names of every machine `takode exec` can reach, for the unknown-host error. */
  machineNames: () => Promise<string[]>;
  /** Whether the user turned commands off for a machine in Settings. */
  execDisabled: (hostId: string) => boolean;
  /**
   * Tell a session about its commands: one it started with the retired
   * `--background` flag finished (only commands a previous coordinator left
   * running), or Takode stopped some because their caller went away.
   */
  notify: (sessionId: string, text: string, source: { sessionId: string; sessionLabel: string }) => void;
  /** The session timers, so those watching a command Takode stopped are cancelled with it. */
  timers?: NonNullable<CallerGoneReportDeps["timers"]>;
  /** A session's running commands changed, which its waits and the board's stall check read. */
  onSessionChange?: (sessionId: string) => void;
  /**
   * Lease pools, for `--pool`: each command holds a slot of its pool while it
   * runs. Without them `--pool` is refused.
   */
  leases?: Pick<
    ResourceLeaseManager,
    "hold" | "renewHold" | "releaseHold" | "registerSystemOwner" | "capacities" | "describeHoldWait"
  >;
  /** Where job records and output logs are kept. */
  dir: string;
  now?: () => number;
  /** Override of CALLER_GONE_MS for tests. */
  callerGoneMs?: number;
  /** Override of CALLER_CHECK_MS for tests. */
  callerCheckMs?: number;
  /** Override of DROP_WAIT_MS for tests. */
  dropWaitMs?: number;
  /** Override of SLOT_START_WAIT_MS for tests. */
  slotStartWaitMs?: number;
}

export interface ExecStartInput {
  sessionId: string;
  sessionNum: number | null;
  questId: string | null;
  host: string;
  command: string;
  cwd?: string | null;
  /** Kill it all once its processes use more memory than this together. */
  memoryLimitBytes?: number | null;
  /** How long its session expects it to take (`--notify-after`). */
  notifyAfterMs?: number | null;
  /**
   * Run it while holding a slot of this lease pool, waiting in line when the
   * pool is full. `name@machine` pins a machine, as does `host`; with neither,
   * any machine where `name@<machine>` has a configured capacity.
   */
  pool?: string | null;
  /**
   * The caller's own id for this request. Asked again with it, after the
   * answer was lost, the session gets the command it already started.
   */
  requestId?: string | null;
  /** Aborted when the caller went away: a command that has not started by then does not start. */
  signal?: AbortSignal;
}

/** One run of a check command (see {@link HostExec.check}). */
export interface CheckRun {
  /** Null when it could not run or was stopped. */
  exitCode: number | null;
  output: string;
  /** Why it could not run or finish. */
  error?: string;
}

export interface ExecOutput {
  output: string;
  /** Bytes of the stored output; more than `output` holds when it was shortened. */
  bytes: number;
  truncated: boolean;
  /** Why this is not all that was asked for. */
  note?: string;
}

/** A command's log, or the part of it asked for. */
export interface ExecLog {
  stream: Readable;
  /** Which bytes of the output `stream` holds, when it goes through to the end. */
  offset: number;
  length: number;
  /** Only the two ends could be given: why. */
  partial?: string;
}

type LogPart = { lines?: [number, number]; bytes?: [number, number]; tail?: number };

/**
 * Runs the command (`$1`) as a login shell of the machine user's own shell
 * (their passwd entry, since a node started by a scheduler may have no
 * `$SHELL`), so their profile's PATH, tools and shell syntax apply, in the
 * folder `$2` (their home when empty; a leading `~` is their home too). The
 * machine's shell resolves all of these, since only it knows them; a missing
 * folder fails with the shell's own message.
 *
 * For POSIX-family shells, whatever the profile prints (cluster profiles warn
 * about completion packages, banners) is dropped: the command's own output
 * is all that comes back. Other shells (fish, csh) run the command plainly.
 */
export const LOGIN_SHELL_SCRIPT = [
  'dir=${2:-$HOME}; case $dir in "~") dir=$HOME ;; "~/"*) dir=$HOME/${dir#"~/"} ;; esac',
  'cd -- "$dir" || exit 1',
  "user=$(id -un 2>/dev/null)",
  'sh=$(getent passwd "$user" 2>/dev/null | cut -d: -f7)',
  '[ -n "$sh" ] || sh=$(dscl . -read "/Users/$user" UserShell 2>/dev/null | sed "s/^UserShell: *//")',
  '[ -x "$sh" ] || sh=${SHELL:-/bin/sh}',
  '[ -x "$sh" ] || sh=/bin/sh',
  "SHELL=$sh; export SHELL",
  "case ${sh##*/} in",
  // Takode's CLIs go last on PATH, after the profile's, so they explain why
  // they can't run here (see TAKODE_EXEC_JOB_ENV) instead of "command not found".
  '  bash|zsh|sh|dash|ksh|mksh) exec "$sh" -lc \'exec 1>&3 2>&4 3>&- 4>&-; PATH=$PATH:$HOME/.companion/bin; eval "$1"\' "$sh" "$1" 3>&1 4>&2 >/dev/null 2>&1 ;;',
  '  *) exec "$sh" -lc "$1" ;;',
  "esac",
].join("\n");
/**
 * How long a command keeps running without its caller asking about it. The
 * CLI asks at least every 30 s and keeps retrying as long as this while the
 * coordinator is unreachable, so past it the caller is gone (killed without a
 * chance to stop the command) and the command is stopped, as a local command
 * ends with its shell.
 */
const CALLER_GONE_MS = 5 * 60_000;
/** How often running commands are checked for a caller that is gone. */
const CALLER_CHECK_MS = 15_000;
/** Finished records kept; ones that ended earlier are dropped with their logs. */
const MAX_FINISHED_RECORDS = 500;
/**
 * How long a finished command stays past that limit until its caller has read
 * its output, which the caller retries as long as CALLER_GONE_MS. Busy sessions
 * finish 500 commands in a few minutes.
 */
const KEEP_UNREAD_MS = 2 * CALLER_GONE_MS;
const MAX_COMMAND_LENGTH = 100_000;
const RECORD_SEPARATOR = Buffer.from(",");
/** Output of a check read at most; a check should print a line or two. */
const CHECK_READ_BYTES = 256 * 1024;
/** Output of a check kept: this many characters, half from each end. */
const CHECK_OUTPUT_CHARS = 4_000;
/** How long a new command waits for a machine whose link just dropped, and how recently it must have been heard from. */
const DROP_WAIT_MS = 30_000;
const RECENTLY_ONLINE_MS = 90_000;
const DROP_RETRY_MS = 250;
const LOCATE_OUTPUT_TIMEOUT_MS = 60_000;
const NOTIFY_TAIL_LINES = 15;
const NOTIFY_TAIL_CHARS = 2_000;
/** Holder IDs of the pool slots commands hold, `exec:<job id>`. */
const EXEC_HOLDER_PREFIX = "exec:";
/**
 * How long a command's slot, or place in line, outlasts the coordinator's last
 * renewal (every CALLER_CHECK_MS), so a restart keeps it.
 */
const EXEC_HOLD_TTL_MS = 10 * 60_000;
const POOL_NAME = /^[a-z0-9][a-z0-9._:/-]*$/;
/** How long a command that got its slot waits for its machine to come back (reconnecting or updating) before failing. */
const SLOT_START_WAIT_MS = 5 * 60_000;
const SLOT_START_RETRY_MS = 2_000;

interface StoredJob extends ExecJob {
  /** The host-link process id, for taking the process over after a coordinator restart. */
  procId: string;
  /**
   * Started with the retired `--background` flag by an earlier coordinator:
   * it has no caller waiting, so it runs to the end and its session is sent
   * the outcome, as it was promised. Remove once no such command can remain.
   */
  legacyBackground?: boolean;
  /** The caller's id for the request that started it (see {@link ExecStartInput.requestId}). */
  requestId?: string;
  /**
   * Its output stays on its machine. The log here then holds only what
   * {@link KeptEnds} describes, once it ended. Absent for commands whose
   * output is sent here: on a machine whose node cannot keep it, or started by
   * an earlier coordinator.
   */
  keptOutput?: { ends: KeptEnds | null };
  /** The pools (one per machine it may run on) a command waiting for a slot is in line for. */
  poolKeys?: string[];
}

/** The two ends of an ended command's output that its log here holds: `head` bytes of the start, then the end. */
interface KeptEnds {
  bytes: number;
  lines: number;
  head: number;
}

interface StoredFile {
  nextId: number;
  jobs: StoredJob[];
}

/** A command waiting for a slot of its pool. */
interface QueuedJob {
  /** When its caller last asked about it, or it was queued or taken over. */
  callerSeenAt: number;
  /** Callers waiting for it to start or end. */
  waiters: Set<() => void>;
}

interface RunningJob {
  proc: RemoteProcess;
  log: CommandLog;
  /** The ends of its output, which stayed on its machine, are in its log here. */
  endsWritten?: Promise<void>;
  /** When it last wrote output, or started: a sign it is not hung. */
  lastOutputAt: number;
  /** When its caller last asked about it, or it started or was taken over. */
  callerSeenAt: number;
  /** Callers waiting for the job to end. */
  waiters: Set<() => void>;
}

/**
 * `takode exec`: commands sessions run on any machine with a `takode node`
 * (registered hosts and the coordinator's own machine). Every call is recorded
 * with its session, quest, machine, command, outcome and times. Its output
 * stays on its machine, which sends only the two ends shown to the caller;
 * {@link readLog} fetches more when someone asks. A command is a host-link
 * process, so it survives link drops and a restarted coordinator takes running
 * ones over. Its caller waits for it to end, like for a local command; a
 * command whose caller went away is stopped.
 */
export class HostExec {
  private readonly jobs = new Map<string, StoredJob>();
  private readonly running = new Map<string, RunningJob>();
  private readonly queued = new Map<string, QueuedJob>();
  /** Requests to start a command that are not answered yet, by session and request id. */
  private readonly starting = new Map<string, Promise<ExecJob>>();
  /** The server is stopping, so nothing waits for a machine any more. */
  private stopping = false;
  private readonly startedAt: number;
  private callerCheck: ReturnType<typeof setInterval> | null = null;
  private nextId = 1;
  /** Commands sessions run on their own machine with `takode run --notify-after` (see {@link startLocalRun}). */
  private readonly localRuns = new Map<
    string,
    { taskId: string; sessionId: string; command: string; startedAt: number; expectedMs: number }
  >();
  private nextLocalRunId = 1;
  private pendingSave: Promise<void> = Promise.resolve();
  /** The save that has not started writing yet, which later saves join (see {@link save}). */
  private queuedSave: Promise<void> | null = null;
  /** Serialized records of finished commands, which no longer change. */
  private readonly finishedRecords = new WeakMap<StoredJob, Buffer>();
  /** Finished commands whose output was read since they ended (see {@link pruneFinished}). */
  private readonly read = new WeakSet<StoredJob>();
  private readonly now: () => number;

  constructor(private readonly deps: HostExecDeps) {
    this.now = deps.now ?? Date.now;
    this.startedAt = this.now();
    mkdirSync(this.logDir, { recursive: true }); // sync-ok: cold path, once during construction
    deps.leases?.registerSystemOwner(EXEC_HOLDER_PREFIX, (lease) => {
      void this.onSlot(lease).catch((error) => console.error(`[host-exec] Could not start ${lease.holderId}:`, error));
    });
  }

  /** Load the records and take over the commands a previous coordinator left running. Call before hosts connect. */
  async restore(): Promise<void> {
    await this.removeLeftoverSaves();
    const file = await readStoredFile(this.recordsPath);
    this.nextId = file.nextId;
    for (const stored of file.jobs) {
      const { background, ...job } = stored as StoredJob & { background?: boolean };
      if (background && job.status === "running") job.legacyBackground = true;
      this.jobs.set(job.id, job);
      // In line before any lease call, so a slot promoted while restoring finds its command.
      if (job.status === "queued") this.queued.set(job.id, { callerSeenAt: this.now(), waiters: new Set() });
    }
    for (const job of this.jobs.values()) {
      if (job.status !== "running") continue;
      const logged = await stat(this.logPath(job.id)).then(
        (info) => info.size,
        () => 0,
      );
      this.attach(job, this.deps.links.adopt(job.hostId, job.procId), logged);
    }
    await this.restorePoolSlots();
  }

  /** Temporary files of saves a previous coordinator did not finish: it stopped mid-write. */
  private async removeLeftoverSaves(): Promise<void> {
    const names = await readdir(this.deps.dir).catch(() => [] as string[]);
    for (const name of names) {
      if (!name.startsWith("jobs.json.") || !name.endsWith(".tmp")) continue;
      await unlink(join(this.deps.dir, name)).catch((error) =>
        console.warn(`[host-exec] Could not remove the unfinished save ${name}:`, error),
      );
    }
  }

  /** A machine by name or id (`LOCAL_HOST_ID` for the coordinator's own), or null when none has it. */
  findMachine(nameOrId: string): Promise<{ id: string; name: string } | null> {
    return this.deps.resolveHost(nameOrId);
  }

  /** Files on the machines, for `takode cp`. */
  get files(): HostLinkManager["files"] {
    return this.deps.links.files;
  }

  /** The machine to copy files on, which must allow commands; throws why it cannot be used now. */
  async machineForFiles(nameOrId: string, signal?: AbortSignal): Promise<{ id: string; name: string }> {
    const machine = await this.machine(nameOrId);
    await this.waitOutDrop(machine, signal);
    const unusable = this.unusable(machine, null);
    if (unusable) throw unusable;
    if (this.deps.links.supports(machine.id, "on_demand")) return machine;
    throw new HostExecError(
      404,
      `The Takode node on ${machine.name} cannot copy files yet; it updates itself once its sessions are idle`,
    );
  }

  async start(input: ExecStartInput): Promise<ExecJob> {
    const { requestId, sessionId } = input;
    if (!requestId) return this.startNew(input);
    const key = `${sessionId}:${requestId}`;
    while (this.starting.has(key)) await this.starting.get(key)!.catch(() => {});
    const known = [...this.jobs.values()].find((job) => job.requestId === requestId && job.sessionId === sessionId);
    if (known) return publicJob(known);
    const starting = this.startNew(input);
    this.starting.set(key, starting);
    try {
      return await starting;
    } finally {
      this.starting.delete(key);
    }
  }

  private async startNew(input: ExecStartInput): Promise<ExecJob> {
    const command = input.command.trim();
    if (!command) throw new HostExecError(400, "Give the command to run after --");
    if (command.length > MAX_COMMAND_LENGTH) throw new HostExecError(400, "The command is too long");
    const memoryLimitBytes = input.memoryLimitBytes ?? null;
    const pool = input.pool?.trim().toLowerCase() || null;
    if (pool) return this.startPooled(input, command, pool, memoryLimitBytes);
    const machine = await this.machine(input.host.trim());
    await this.waitOutDrop(machine, input.signal);
    const unusable = this.unusable(machine, memoryLimitBytes);
    if (unusable) throw unusable;
    const job = this.newJob(input, command, memoryLimitBytes, machine, null);
    this.launch(job, machine);
    this.pruneFinished();
    await this.save();
    this.deps.onSessionChange?.(job.sessionId);
    return publicJob(job);
  }

  /**
   * Run a short command on a machine without recording it, for a timer's
   * check: its exit code and output (stdout and stderr together, shortened in
   * the middle), or why it could not run. Past `timeoutMs` it is stopped.
   * `env` adds to the machine's environment: the session's Takode identity,
   * since a check is the session's own command (unlike `takode exec`).
   */
  async check(input: {
    host: string;
    command: string;
    cwd?: string | null;
    timeoutMs: number;
    env?: Record<string, string>;
  }): Promise<CheckRun> {
    let proc: RemoteProcess;
    try {
      const machine = await this.machine(input.host.trim());
      const unusable = this.unusable(machine, null);
      if (unusable) throw unusable;
      proc = this.spawnShell(machine, input.command.trim(), input.cwd?.trim() || null, null, {
        env: input.env,
        keepOutput: this.keepsOutput(machine),
      });
    } catch (error) {
      return { exitCode: null, output: "", error: error instanceof Error ? error.message : String(error) };
    }
    const chunks: Buffer[] = [];
    let kept = 0;
    const output = (chunk: Buffer) => {
      if (kept >= CHECK_READ_BYTES) return;
      chunks.push(chunk);
      kept += chunk.length;
    };
    proc.stdout.on("data", output);
    proc.stderr.on("data", output);
    proc.on("outputEnds", (ends: CommandOutputEnds) => {
      for (const part of [ends.head, ends.tail]) output(Buffer.from(part, "base64"));
    });
    let error: string | undefined;
    proc.on("error", (e: Error) => {
      error ??= e.message;
    });
    let timedOut = false;
    const limit = setTimeout(() => {
      timedOut = true;
      proc.kill("SIGTERM");
    }, input.timeoutMs);
    const code = await new Promise<number | null>((resolve) => proc.once("exit", (exitCode) => resolve(exitCode)));
    clearTimeout(limit);
    await Promise.all([ended(proc.stdout), ended(proc.stderr)]);
    if (timedOut) error = `stopped after ${formatDuration(input.timeoutMs)}, its time limit`;
    return {
      exitCode: error ? null : code,
      output: middleTruncate(Buffer.concat(chunks).toString("utf8"), CHECK_OUTPUT_CHARS),
      ...(error ? { error } : {}),
    };
  }

  get(id: string): ExecJob | null {
    const job = this.jobs.get(id);
    return job ? publicJob(job) : null;
  }

  /** The command running as host-link process `procId`, if it is one. */
  forProcess(procId: string): ExecJob | null {
    const job = [...this.jobs.values()].find((candidate) => candidate.procId === procId);
    return job ? publicJob(job) : null;
  }

  /**
   * The node's memory guard killed the command running as host-link process
   * `procId`: kept for its outcome. Returns the command, or null when the
   * process is not one.
   */
  memoryKilled(procId: string, kill: Extract<HostProcessEvent, { kind: "memory_kill" }>): ExecJob | null {
    const job = [...this.jobs.values()].find((candidate) => candidate.procId === procId);
    if (!job) return null;
    job.memoryKill = { reason: kill.reason ?? "machine", bytes: kill.bytes, programs: kill.programs };
    this.finishedRecords.delete(job); // in case the kill is reported after the end
    return publicJob(job);
  }

  /** Records newest first, optionally only one session's. */
  list(options: { sessionId?: string; limit?: number } = {}): ExecJob[] {
    const jobs = [...this.jobs.values()]
      .filter((job) => !options.sessionId || job.sessionId === options.sessionId)
      .sort((a, b) => b.startedAt - a.startedAt);
    return jobs.slice(0, options.limit ?? jobs.length).map(publicJob);
  }

  /**
   * The session's running commands, for its waits and the board's stall check:
   * work in progress even while the session is idle, as when its agent runs
   * the call in its own background shell or terminal. A command counts as
   * live for as long after its latest output as a job after its start;
   * `changedAt` is when one of its commands last started or ended.
   * `notifyingOnly` keeps only commands whose end sends the session a message,
   * which are the only ones that start its next turn.
   */
  backgroundTasks(sessionId: string, options: { notifyingOnly?: boolean } = {}): BackgroundTaskSnapshot | null {
    const own = [...this.jobs.values()].filter(
      (job) => job.sessionId === sessionId && (!options.notifyingOnly || job.legacyBackground),
    );
    const localRuns = options.notifyingOnly ? [] : this.localRunTasks(sessionId);
    if (own.length === 0 && localRuns.length === 0) return null;
    const jobTasks = own.flatMap((job): BackgroundTaskInfo[] => {
      const command = job.command.length > 80 ? `${job.command.slice(0, 80)}...` : job.command;
      if (this.queued.has(job.id)) {
        return [
          {
            taskId: job.id,
            description: `takode exec waiting for a slot of ${job.pool}: ${command}`,
            startedAt: job.startedAt,
            activeAt: job.startedAt,
          },
        ];
      }
      const running = this.running.get(job.id);
      // One that has ended stays there until that is recorded.
      if (!running || job.status !== "running") return [];
      return [
        {
          taskId: job.id,
          description: `takode exec on ${job.host}: ${command}`,
          startedAt: job.startedAt,
          activeAt: running.lastOutputAt,
          ...(job.notifyAfterMs ? { expectedMs: job.notifyAfterMs } : {}),
        },
      ];
    });
    return {
      tasks: [...jobTasks, ...localRuns],
      changedAt: Math.max(...own.map((job) => job.endedAt ?? job.startedAt), ...localRuns.map((run) => run.startedAt)),
    };
  }

  /**
   * A session started a command on its own machine with a soft time limit
   * (`takode run --notify-after`): until it ends ({@link endLocalRun}) it is
   * one of the session's background jobs, expected to take that long, so the
   * stall check waits for it (a Codex terminal reports no background jobs of
   * its own). Kept in memory only; one whose caller died without ending it
   * stops counting once its wait is over.
   */
  startLocalRun(sessionId: string, command: string, expectedMs: number): string {
    const id = `run-${this.nextLocalRunId++}`;
    this.localRuns.set(id, { taskId: id, sessionId, command, startedAt: this.now(), expectedMs });
    return id;
  }

  /** The command {@link startLocalRun} reported has ended; only its session can say so. */
  endLocalRun(sessionId: string, id: string): void {
    if (this.localRuns.get(id)?.sessionId === sessionId) this.localRuns.delete(id);
  }

  private localRunTasks(sessionId: string): BackgroundTaskInfo[] {
    const now = this.now();
    const tasks: BackgroundTaskInfo[] = [];
    for (const run of this.localRuns.values()) {
      const task = {
        taskId: run.taskId,
        description: `takode run: ${run.command.length > 80 ? `${run.command.slice(0, 80)}...` : run.command}`,
        startedAt: run.startedAt,
        expectedMs: run.expectedMs,
      };
      if (backgroundJobWaitEndsAt(task) <= now) this.localRuns.delete(run.taskId);
      else if (run.sessionId === sessionId) tasks.push(task);
    }
    return tasks;
  }

  /**
   * Where a command waiting for a slot of its pool stands: its place in line,
   * who holds the slots (`sessionLabel` names a session) and how long since one
   * changed hands. Null unless it waits.
   */
  slotWait(id: string, sessionLabel: (sessionId: string) => string): string | null {
    if (this.jobs.get(id)?.status !== "queued") return null;
    return this.deps.leases?.describeHoldWait(`${EXEC_HOLDER_PREFIX}${id}`, this.now(), sessionLabel) ?? null;
  }

  /** Whether a command runs on the machine; restarting its node would end it. */
  runningOn(hostId: string): boolean {
    return [...this.running.keys()].some((id) => this.jobs.get(id)?.hostId === hostId);
  }

  /** Wait up to `ms` for the job to end, and return it. */
  async wait(id: string, ms: number): Promise<ExecJob | null> {
    const running = this.running.get(id) ?? this.queued.get(id);
    if (running) {
      running.callerSeenAt = this.now();
      await new Promise<void>((resolve) => {
        const timer = setTimeout(done, ms);
        function done() {
          clearTimeout(timer);
          running!.waiters.delete(done);
          resolve();
        }
        running.waiters.add(done);
      });
      running.callerSeenAt = this.now();
    }
    return this.get(id);
  }

  /**
   * Answers every caller waiting on a command now, with its current state, as the server shuts
   * down. A shutdown waits for requests it already accepted, and a wait could hold it 30 s. The
   * commands keep running and the next server takes them over, so callers simply ask again;
   * so do callers whose command waits for a machine to come back ({@link waitOutDrop}).
   */
  releaseWaits(): void {
    this.stopping = true;
    for (const running of [...this.running.values(), ...this.queued.values()]) {
      for (const done of [...running.waiters]) done();
    }
  }

  /**
   * Stop a running command and everything it started. The host sends SIGTERM,
   * then SIGKILL to whatever still runs after a grace period, including
   * processes the command's shell left behind when it exited.
   */
  kill(id: string): ExecJob | null {
    const job = this.jobs.get(id);
    if (!job) return null;
    if (job.status === "queued") this.stopQueued(job, `stopped while it waited for a slot of ${job.pool}`);
    this.running.get(id)?.proc.kill("SIGTERM");
    return publicJob(job);
  }

  /** Take a command that has no slot yet out of line and end it. */
  private stopQueued(job: StoredJob, error: string): void {
    const waiters = [...(this.queued.get(job.id)?.waiters ?? [])];
    this.end(job, error);
    void this.deps.leases
      ?.releaseHold(`${EXEC_HOLDER_PREFIX}${job.id}`)
      .catch((err) => console.error(`[host-exec] Could not take ${job.id} out of line:`, err));
    void this.save();
    for (const done of waiters) done();
    this.deps.onSessionChange?.(job.sessionId);
  }

  /**
   * The job's output as a foreground run shows it: all of it when short,
   * else both ends with a note on reading the rest ({@link readLog});
   * `tailLines` for its last lines.
   */
  async readOutput(id: string, options: { tailLines?: number } = {}): Promise<ExecOutput | null> {
    const job = this.jobs.get(id);
    if (!job) return null;
    if (job.endedAt !== null) this.read.add(job);
    if (options.tailLines !== undefined) {
      const log = await this.openLog(job, { tail: options.tailLines });
      const chunks: Buffer[] = [];
      for await (const chunk of log.stream) chunks.push(chunk as Buffer);
      const output = Buffer.concat(chunks).toString("utf-8");
      return {
        output: output === "" || output.endsWith("\n") ? output : `${output}\n`,
        bytes: log.total,
        truncated: log.length < log.total,
        ...(log.partial ? { note: log.partial } : {}),
      };
    }
    const ends = await this.outputEnds(job);
    return { output: describeLogEnds(ends, id), bytes: ends.bytes, truncated: ends.head.length < ends.bytes };
  }

  /**
   * The job's output as a stream: all of it, or only a 1-based inclusive range
   * of its lines or bytes. What stayed on the job's machine is fetched as the
   * stream is read. While that machine cannot give all of it, it is the two
   * ends kept here (`partial`), except for a `resume`, which wants the bytes
   * right after ones it has: that fails with 503 for the caller to ask again.
   */
  async readLog(
    id: string,
    options: { lines?: [number, number]; bytes?: [number, number]; resume?: boolean } = {},
  ): Promise<ExecLog | null> {
    const job = this.jobs.get(id);
    if (!job) return null;
    if (job.endedAt !== null) this.read.add(job);
    const { resume, ...part } = options;
    try {
      return await this.openLog(job, part, { exact: resume === true });
    } catch (error) {
      if (!resume || !(error instanceof OutputOfflineError)) throw error;
      throw new HostExecError(503, error.message);
    }
  }

  /** The two ends of a job's output: the ones it reported at its end, or what there is so far. */
  private async outputEnds(job: StoredJob): Promise<LogEnds> {
    const path = this.logPath(job.id);
    const kept = job.keptOutput?.ends;
    if (kept) {
      await this.running.get(job.id)?.endsWritten;
      const ends = kept.bytes === 0 ? Buffer.alloc(0) : await readFile(path);
      return {
        bytes: kept.bytes,
        lines: kept.lines,
        head: ends.subarray(0, kept.head),
        tail: ends.subarray(kept.head),
      };
    }
    if (!job.keptOutput) {
      await this.running.get(job.id)?.log.flush();
      return readLogEnds(path);
    }
    // Still running, or its machine lost it before it could report.
    try {
      const { ends } = await this.locateOnHost(job, { ends: true });
      if (!ends) return shortLogEnds(Buffer.alloc(0));
      return { ...ends, head: Buffer.from(ends.head, "base64"), tail: Buffer.from(ends.tail, "base64") };
    } catch (error) {
      // The caller still gets the command's outcome, with why its output is missing.
      return shortLogEnds(Buffer.from(`[${error instanceof Error ? error.message : String(error)}]\n`));
    }
  }

  /** The asked part of a job's output, from its machine or from the log here. */
  private async openLog(
    job: StoredJob,
    part: LogPart,
    options: { exact?: boolean } = {},
  ): Promise<ExecLog & { total: number }> {
    const kept = job.keptOutput;
    const onHost = kept && !(kept.ends && kept.ends.head === kept.ends.bytes);
    let found: LogRange & { path: string; total: number };
    try {
      found = onHost ? await this.locateOnHost(job, part) : await this.locateHere(job, part);
    } catch (error) {
      if (options.exact || !(error instanceof HostExecError)) throw error;
      const ends = await this.endsAsLog(job, part, error.message);
      if (!ends) throw error;
      return ends;
    }
    const { path, total } = found;
    let { offset, length } = found;
    if (part.bytes) {
      offset = Math.min(part.bytes[0] - 1, total);
      length = Math.min(part.bytes[1], total) - offset;
    }
    if (length <= 0) return { total, offset, length: 0, stream: Readable.from([]) };
    const stream = onHost
      ? Readable.from(this.deps.links.files.read(job.hostId, path, offset, length))
      : Readable.from(fileChunks(path, offset, length));
    return { total, offset, length, stream };
  }

  /**
   * An ended command's output as far as the two ends kept here can give it,
   * when its machine cannot (`reason`): the last lines, or both ends. Null
   * when they cannot stand in for what was asked.
   */
  private async endsAsLog(
    job: StoredJob,
    part: LogPart,
    reason: string,
  ): Promise<(ExecLog & { total: number }) | null> {
    if (!job.keptOutput?.ends || part.lines || part.bytes) return null;
    const ends = await this.outputEnds(job);
    let output = Buffer.from(describeLogEnds(ends, job.id));
    let partial: string | undefined = `${reason}; this is only the start and end of it`;
    if (part.tail) {
      const lines = ends.tail.toString("utf-8").match(/[^\n]*\n|[^\n]+$/g) ?? [];
      output = Buffer.from(lines.slice(-part.tail).join(""));
      // Without a line break anywhere, the tail is a piece of a line.
      if (lines.length >= part.tail && ends.head.at(-1) === 0x0a) partial = undefined;
      else partial = `${reason}; this is only the end of it kept here`;
    }
    return {
      total: ends.bytes,
      offset: 0,
      length: output.length,
      stream: Readable.from([output]),
      ...(partial ? { partial } : {}),
    };
  }

  private async locateHere(job: StoredJob, part: { lines?: [number, number]; tail?: number }) {
    await this.running.get(job.id)?.log.flush();
    const path = this.logPath(job.id);
    const total = await logSize(path);
    if (total === 0) return { path, total, offset: 0, length: 0 };
    if (part.lines) return { path, total, ...(await locateLines(path, ...part.lines)) };
    if (part.tail) return { path, total, ...(await locateTail(path, part.tail)) };
    return { path, total, offset: 0, length: total };
  }

  private async locateOnHost(
    job: StoredJob,
    part: { lines?: [number, number]; tail?: number; ends?: boolean },
  ): Promise<LogRange & { path: string; total: number; ends?: CommandOutputEnds }> {
    const { output } = await this.deps.links
      .request(
        job.hostId,
        {
          kind: "command_output",
          procId: job.procId,
          ...(part.lines ? { lines: part.lines } : {}),
          ...(part.tail ? { tail: part.tail } : {}),
          ...(part.ends ? { ends: true } : {}),
        },
        LOCATE_OUTPUT_TIMEOUT_MS,
      )
      .catch((error: Error) => {
        if (!(error instanceof HostUnavailableError)) throw error;
        throw new OutputOfflineError(`The output of ${job.id} is on ${job.host}, which is offline now`);
      });
    if (output) return output;
    if (job.outputBytes === 0) return { path: "", total: 0, offset: 0, length: 0 };
    throw new HostExecError(409, `${job.host} no longer has the output of ${job.id}; only its start and end were kept`);
  }

  /**
   * `--pool`: hold a slot of the pool while the command runs. It starts at
   * once on the machine with the most free slots, or waits in line on every
   * machine it may run on and starts on the first whose slot frees up.
   */
  private async startPooled(
    input: ExecStartInput,
    command: string,
    pool: string,
    memoryLimitBytes: number | null,
  ): Promise<ExecJob> {
    const leases = this.deps.leases;
    if (!leases) throw new HostExecError(400, "Lease pools are not available on this server");
    const [name, pinned] = pool.split("@", 2) as [string, string | undefined];
    if (!POOL_NAME.test(name)) {
      throw new HostExecError(400, "A pool name uses letters, numbers, dot, underscore, colon, slash or hyphen");
    }
    const host = pinned ?? input.host.trim();
    let candidates: Array<{ id: string; name: string }>;
    if (host) {
      const machine = await this.machine(host);
      await this.waitOutDrop(machine, input.signal);
      const unusable = this.unusable(machine, memoryLimitBytes);
      if (unusable) throw unusable;
      candidates = [machine];
    } else {
      candidates = await this.poolMachines(name, memoryLimitBytes);
    }
    const job = this.newJob(input, command, memoryLimitBytes, null, name);
    const capacities = await leases.capacities();
    job.poolKeys = candidates.map((machine) => poolKey(name, machine, capacities));
    job.host = candidates.map((machine) => machine.name).join(" or ");
    this.queued.set(job.id, { callerSeenAt: this.now(), waiters: new Set() });
    this.startCallerCheck();
    this.pruneFinished();
    // Its slot may be on a machine that is still coming back; without the answer nobody could stop it.
    const callerGone = () => {
      if (job.status !== "queued") return;
      job.requestId = undefined; // a caller that asks again gets a new one
      job.callerGone = true;
      this.stopQueued(job, "its caller went away before it started");
    };
    input.signal?.addEventListener("abort", callerGone, { once: true });
    if (input.signal?.aborted) callerGone();
    const state = await leases
      .hold({
        resourceKeys: job.poolKeys,
        holderId: `${EXEC_HOLDER_PREFIX}${job.id}`,
        callerSessionId: job.sessionId,
        ...(job.questId ? { questId: job.questId } : {}),
        purpose: commandLeasePurpose(`takode exec ${job.id}`, command),
        metadata: { exec: job.id },
        ttlMs: EXEC_HOLD_TTL_MS,
      })
      .catch((error: Error) => {
        this.end(job, error.message);
        throw new HostExecError(400, error.message);
      });
    if (state.status === "held") await this.onSlot(state.lease);
    else {
      await this.save();
      console.log(`[host-exec] ${job.id} waits for a slot of ${job.poolKeys?.join(", ")}`);
    }
    input.signal?.removeEventListener("abort", callerGone);
    this.deps.onSessionChange?.(job.sessionId);
    return publicJob(job);
  }

  /** Machines where the pool has a configured capacity and commands can start now. */
  private async poolMachines(
    name: string,
    memoryLimitBytes: number | null,
  ): Promise<Array<{ id: string; name: string }>> {
    const capacities = await this.deps.leases!.capacities();
    const machines: Array<{ id: string; name: string }> = [];
    const skipped: string[] = [];
    for (const machineName of await this.deps.machineNames()) {
      const machine = await this.deps.resolveHost(machineName);
      if (!machine || !Object.hasOwn(capacities, poolKey(name, machine, capacities))) continue;
      const unusable = this.unusable(machine, memoryLimitBytes);
      if (unusable) skipped.push(unusable.message);
      else machines.push(machine);
    }
    if (machines.length > 0) return machines;
    if (skipped.length > 0)
      throw new HostExecError(409, `No machine of pool ${name} can run it: ${skipped.join("; ")}`);
    throw new HostExecError(
      404,
      `No machine has a ${name} pool; a leader sets one up with takode lease configure ${name}@<machine> --capacity <n>, or name the machine with --host`,
    );
  }

  private async machine(nameOrId: string): Promise<{ id: string; name: string }> {
    const machine = await this.deps.resolveHost(nameOrId);
    if (machine) return machine;
    const names = await this.deps.machineNames();
    // Pool keys are lowercase, so a machine they name may differ in case.
    const named = names.find((name) => name.toLowerCase() === nameOrId.toLowerCase());
    const found = named ? await this.deps.resolveHost(named) : null;
    if (found) return found;
    throw new HostExecError(404, `No machine named ${nameOrId}; machines: ${names.join(", ") || "none"}`);
  }

  /**
   * Links drop for seconds at a time (a relay reconnects, a node updates) and
   * all of them with the server, which should not fail a new command: wait for
   * a machine that was there a moment ago, unless the caller goes away.
   */
  private async waitOutDrop(machine: { id: string }, signal: AbortSignal | undefined): Promise<void> {
    const deadline = Date.now() + (this.deps.dropWaitMs ?? DROP_WAIT_MS);
    for (;;) {
      if (signal?.aborted) throw new HostExecError(409, "The caller went away");
      if (this.deps.execDisabled(machine.id) || !this.deps.links.startBlocker(machine.id)) return;
      // Not seen since this server started: it was there before, as far as anyone knows.
      const seenAt = this.deps.links.status(machine.id).lastSeenAt ?? this.startedAt;
      if (this.now() - seenAt >= RECENTLY_ONLINE_MS || Date.now() > deadline) return;
      if (this.stopping) throw new HostExecError(503, "The server is restarting");
      await new Promise((resolve) => setTimeout(resolve, DROP_RETRY_MS));
    }
  }

  /** Why a command cannot start on the machine now, or null when it can. */
  private unusable(machine: { id: string; name: string }, memoryLimitBytes: number | null): HostExecError | null {
    if (this.deps.execDisabled(machine.id)) {
      return new HostExecError(403, `Running commands on ${machine.name} is turned off in Settings → Hosts`);
    }
    const blocker = this.deps.links.startBlocker(machine.id);
    if (blocker) return new HostExecError(409, `Host ${machine.name} ${blocker}`);
    if (memoryLimitBytes !== null && !this.deps.links.supports(machine.id, "memory_limit")) {
      return new HostExecError(
        409,
        `The Takode node on ${machine.name} cannot enforce --memory-limit yet; it updates itself once its sessions are idle`,
      );
    }
    return null;
  }

  private newJob(
    input: ExecStartInput,
    command: string,
    memoryLimitBytes: number | null,
    machine: { id: string; name: string } | null,
    pool: string | null,
  ): StoredJob {
    const job: StoredJob = {
      id: `x-${this.nextId++}`,
      procId: "",
      hostId: machine?.id ?? "",
      host: machine?.name ?? "",
      command,
      cwd: input.cwd?.trim() || null,
      sessionId: input.sessionId,
      sessionNum: input.sessionNum,
      questId: input.questId,
      status: machine ? "running" : "queued",
      startedAt: this.now(),
      endedAt: null,
      exitCode: null,
      signal: null,
      error: null,
      outputBytes: 0,
      memoryLimitBytes,
      memoryKill: null,
      ...(input.notifyAfterMs ? { notifyAfterMs: input.notifyAfterMs } : {}),
      ...(pool ? { pool, slot: null, runningAt: null } : {}),
      ...(input.requestId ? { requestId: input.requestId } : {}),
    };
    this.jobs.set(job.id, job);
    return job;
  }

  /** Start the job's process on the machine. */
  private launch(job: StoredJob, machine: { id: string; name: string }): void {
    // Like `takode lease run`, a command holding a slot is told which, so a
    // pool request it makes itself (a nested slot, which can deadlock) is warned about.
    const slotEnv: Record<string, string> = job.slot
      ? { TAKODE_LEASE_RESOURCE: job.slot.resourceKey, TAKODE_LEASE_SLOT: String(job.slot.slot) }
      : {};
    const keepOutput = this.keepsOutput(machine);
    if (keepOutput) job.keptOutput = { ends: null };
    const proc = this.spawnShell(machine, job.command, job.cwd, job.memoryLimitBytes ?? null, {
      env: { ...slotEnv, [TAKODE_EXEC_JOB_ENV]: job.id },
      keepOutput,
    });
    job.procId = proc.procId;
    job.hostId = machine.id;
    job.host = machine.name;
    job.status = "running";
    this.finishedRecords.delete(job);
    this.attach(job, proc, 0);
    console.log(`[host-exec] ${job.id} started on ${job.host} for session ${job.sessionNum ?? job.sessionId}`);
  }

  /** Whether the machine's node can keep a command's output there; an older one sends all of it here. */
  private keepsOutput(machine: { id: string }): boolean {
    return this.deps.links.supports(machine.id, "on_demand");
  }

  /** Run a command as the machine user's login shell (see {@link LOGIN_SHELL_SCRIPT}). */
  private spawnShell(
    machine: { id: string; name: string },
    command: string,
    cwd: string | null,
    memoryLimitBytes: number | null,
    options: { env?: Record<string, string>; keepOutput: boolean },
  ): RemoteProcess {
    const extraEnv = options.env ?? {};
    const proc = this.deps.links.spawn(machine.id, {
      command: "/bin/sh",
      args: ["-c", LOGIN_SHELL_SCRIPT, "takode-exec", command, cwd ?? ""],
      // This machine's own node takes a complete environment; other hosts add these to their own.
      env:
        machine.id === LOCAL_HOST_ID
          ? { ...inheritedLaunchEnv(process.env), PATH: getEnrichedPath(), ...extraEnv }
          : extraEnv,
      group: true,
      ...(memoryLimitBytes ? { memoryLimitBytes } : {}),
      ...(options.keepOutput ? { keepOutput: true } : {}),
    });
    // Like `ssh -n`: a command waiting for input would otherwise hang.
    proc.stdin.end();
    return proc;
  }

  /** A queued command got its slot: start it on the slot's machine, or give the slot back. */
  private async onSlot(lease: ResourceLease): Promise<void> {
    const job = this.jobs.get(lease.holderId?.slice(EXEC_HOLDER_PREFIX.length) ?? "");
    // A restart can report the same slot twice: once promoted, once found held.
    if (job?.slot?.resourceKey === lease.resourceKey && job.slot.slot === lease.slot) return;
    const queued = job && this.queued.get(job.id);
    if (!job || !queued) {
      await this.deps.leases?.releaseHold(lease.holderId!);
      return;
    }
    // Claimed before any wait, so a second report of the slot is recognized above.
    job.slot = { resourceKey: lease.resourceKey, slot: lease.slot };
    job.poolKeys = undefined;
    const machine = await this.machineForPoolKey(lease.resourceKey);
    if (job.status !== "queued") return; // stopped meanwhile, which gave the slot back
    let unusable = machine ? this.unusable(machine, job.memoryLimitBytes ?? null) : null;
    // A machine that is reconnecting (after a coordinator restart) or updating its node is waited for.
    const deadline = this.now() + (this.deps.slotStartWaitMs ?? SLOT_START_WAIT_MS);
    while (machine && unusable && this.deps.links.startBlocker(machine.id) && this.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, SLOT_START_RETRY_MS));
      if (job.status !== "queued") return; // stopped meanwhile, which gave the slot back
      unusable = this.unusable(machine, job.memoryLimitBytes ?? null);
    }
    this.queued.delete(job.id);
    if (!machine || unusable) {
      await this.deps.leases?.releaseHold(lease.holderId!);
      this.end(job, unusable?.message ?? `No machine for ${lease.resourceKey} any more`);
    } else {
      job.runningAt = this.now();
      this.launch(job, machine);
      const running = this.running.get(job.id);
      if (running) running.callerSeenAt = queued.callerSeenAt;
    }
    await this.save();
    for (const done of [...queued.waiters]) done();
    this.deps.onSessionChange?.(job.sessionId);
  }

  /** The machine a pool key's slots are on: `name@machine`, or the coordinator's own for a bare name. */
  private async machineForPoolKey(resourceKey: string): Promise<{ id: string; name: string } | null> {
    const at = resourceKey.indexOf("@");
    if (at === -1) return this.deps.resolveHost(LOCAL_HOST_ID);
    return this.machine(resourceKey.slice(at + 1)).catch(() => null);
  }

  /** End a job that never ran: stopped before it got a slot, or its machine could not take it. */
  private end(job: StoredJob, error: string): void {
    this.queued.delete(job.id);
    job.status = "failed";
    job.error = error;
    job.endedAt = this.now();
    console.log(`[host-exec] ${job.id}: ${describeExecOutcome(job)}`);
  }

  /**
   * After a restart: renew the slots and places in line of pooled commands,
   * put back in line a waiting command whose place expired while the
   * coordinator was down, and start one whose slot came free meanwhile.
   */
  private async restorePoolSlots(): Promise<void> {
    const leases = this.deps.leases;
    if (!leases) return;
    for (const job of this.jobs.values()) {
      if (!job.pool || (job.status !== "queued" && job.status !== "running")) continue;
      const holderId = `${EXEC_HOLDER_PREFIX}${job.id}`;
      let state = await leases.renewHold(holderId);
      if (job.status === "running") {
        if (state.status !== "held")
          console.warn(`[host-exec] ${job.id} runs without its ${job.pool} slot, which expired`);
        continue;
      }
      this.startCallerCheck();
      if (state.status === "gone" && job.poolKeys?.length) {
        state = await leases.hold({
          resourceKeys: job.poolKeys,
          holderId,
          callerSessionId: job.sessionId,
          purpose: commandLeasePurpose(`takode exec ${job.id}`, job.command),
          metadata: { exec: job.id },
          ttlMs: EXEC_HOLD_TTL_MS,
        });
      }
      if (state.status === "held")
        void this.onSlot(state.lease).catch((error) => console.error(`[host-exec] Could not start ${job.id}:`, error));
      else if (state.status === "gone") this.stopQueued(job, `its place in line for ${job.pool} was lost`);
    }
  }

  /** Keep pooled commands' slots and places in line while they run or wait. */
  private renewPoolSlots(): void {
    const leases = this.deps.leases;
    if (!leases) return;
    for (const job of this.jobs.values()) {
      if (!job.pool || (job.status !== "queued" && job.status !== "running")) continue;
      void leases.renewHold(`${EXEC_HOLDER_PREFIX}${job.id}`).catch((error) => {
        console.warn(`[host-exec] Could not renew the ${job.pool} slot of ${job.id}:`, error);
      });
    }
  }

  private startCallerCheck(): void {
    if (this.callerCheck) return;
    this.callerCheck = setInterval(() => {
      this.stopAbandoned();
      this.renewPoolSlots();
    }, this.deps.callerCheckMs ?? CALLER_CHECK_MS);
    this.callerCheck.unref?.();
  }

  private get logDir(): string {
    return join(this.deps.dir, "logs");
  }

  private get recordsPath(): string {
    return join(this.deps.dir, "jobs.json");
  }

  private logPath(id: string): string {
    return join(this.logDir, `${id}.log`);
  }

  private attach(job: StoredJob, proc: RemoteProcess, logged: number): void {
    const log = new CommandLog(this.logPath(job.id), logged, Math.max(job.outputBytes, logged));
    const running: RunningJob = { proc, log, lastOutputAt: this.now(), callerSeenAt: this.now(), waiters: new Set() };
    this.running.set(job.id, running);
    this.startCallerCheck();
    const output = (chunk: Buffer) => {
      running.lastOutputAt = this.now();
      log.write(chunk);
    };
    proc.stdout.on("data", output);
    proc.stderr.on("data", output);
    proc.on("outputProgress", (total: number) => {
      running.lastOutputAt = this.now();
      job.outputBytes = total;
    });
    proc.on("outputEnds", (ends: CommandOutputEnds) => {
      const head = Buffer.from(ends.head, "base64");
      // Written whole: a coordinator that takes the command over may get its ends again.
      running.endsWritten = writeFile(log.path, Buffer.concat([head, Buffer.from(ends.tail, "base64")])).catch(
        (error) => console.error(`[host-exec] Could not write ${log.path}:`, error),
      );
      job.outputBytes = ends.total;
      job.keptOutput = { ends: { bytes: ends.bytes, lines: ends.lines, head: head.length } };
    });
    // A process the host could not start or lost reports why before it ends.
    proc.on("error", (error: Error) => {
      job.error ??= error.message;
      this.finishedRecords.delete(job);
    });
    proc.once("exit", (code: number | null, signal: string | null) => {
      void this.finish(job, running, code, signal).catch((error) =>
        console.error(`[host-exec] Could not record the end of ${job.id}:`, error),
      );
    });
  }

  private async finish(job: StoredJob, running: RunningJob, code: number | null, signal: string | null): Promise<void> {
    await Promise.all([ended(running.proc.stdout), ended(running.proc.stderr)]);
    await running.log.close();
    await running.endsWritten;
    const now = this.now();
    if (job.pool) {
      await this.deps.leases
        ?.releaseHold(`${EXEC_HOLDER_PREFIX}${job.id}`)
        .catch((error) => console.error(`[host-exec] Could not free the ${job.pool} slot of ${job.id}:`, error));
    }
    job.status = job.error ? "failed" : "exited";
    job.exitCode = code;
    job.signal = job.error ? null : signal;
    job.endedAt = now;
    if (!job.keptOutput) job.outputBytes = running.log.total;
    await this.save();
    // Only now, so callers hear of the end once it is recorded.
    this.running.delete(job.id);
    if (this.running.size === 0 && this.queued.size === 0 && this.callerCheck) {
      clearInterval(this.callerCheck);
      this.callerCheck = null;
    }
    for (const done of [...running.waiters]) done();
    this.deps.onSessionChange?.(job.sessionId);
    console.log(`[host-exec] ${job.id} on ${job.host}: ${describeExecOutcome(job)}`);
    if (job.legacyBackground)
      this.deps.notify(job.sessionId, await this.finishedMessage(job), HOST_EXEC_MESSAGE_SOURCE);
  }

  /**
   * Stop commands nobody has asked about for CALLER_GONE_MS: their caller died
   * without stopping them. Their sessions are told, since nobody is left to see
   * the outcome, and lose the timers that watched them.
   */
  private stopAbandoned(): void {
    const cutoff = this.now() - (this.deps.callerGoneMs ?? CALLER_GONE_MS);
    const stopped: ExecJob[] = [];
    for (const [id, running] of this.running) {
      const job = this.jobs.get(id);
      if (!job || job.status !== "running" || job.legacyBackground || job.callerGone) continue;
      if (running.waiters.size > 0 || running.callerSeenAt > cutoff) continue;
      job.callerGone = true;
      console.log(`[host-exec] Stopping ${id} on ${job.host}: its caller stopped asking about it`);
      running.proc.kill("SIGTERM");
      stopped.push(publicJob(job));
    }
    for (const [id, queued] of this.queued) {
      const job = this.jobs.get(id);
      if (!job || queued.waiters.size > 0 || queued.callerSeenAt > cutoff) continue;
      job.callerGone = true;
      this.stopQueued(job, "its caller went away while it waited for a slot");
      stopped.push(publicJob(job));
    }
    if (stopped.length === 0) return;
    void reportCallerGoneStops(stopped, {
      timers: this.deps.timers ?? null,
      liveCommands: (sessionId) =>
        this.list({ sessionId }).filter((job) => job.status === "running" || job.status === "queued"),
      inject: this.deps.notify,
      now: this.now,
    }).catch((error) => console.error("[host-exec] Could not report stopped commands:", error));
  }

  private async finishedMessage(job: StoredJob): Promise<string> {
    const took = formatDuration((job.endedAt ?? job.startedAt) - job.startedAt);
    const tail = (await this.readOutput(job.id, { tailLines: NOTIFY_TAIL_LINES }))?.output ?? "";
    const shownTail = tail.length > NOTIFY_TAIL_CHARS ? `...${tail.slice(-NOTIFY_TAIL_CHARS)}` : tail;
    const command = job.command.length > 500 ? `${job.command.slice(0, 500)}...` : job.command;
    const body = `$ ${command}\n${shownTail}`.trimEnd();
    const fence = codeFence(body);
    return [
      `${HOST_EXEC_MESSAGE_TAG} ${job.id} on ${job.host}: ${describeExecOutcome(job)} after ${took}.`,
      "",
      `${fence}text`,
      body,
      fence,
      "",
      `All of its output: \`takode exec logs ${job.id}\`.`,
    ].join("\n");
  }

  /**
   * Keep the records that finished last, dropping earlier ones with their logs.
   * A command that ran while hundreds of others started and ended is as new as
   * its end, and its caller still has to read it: dropped by its start, it was
   * gone the moment it finished ("No command x-12").
   */
  private pruneFinished(): void {
    const unreadSince = this.now() - KEEP_UNREAD_MS;
    const finished = [...this.jobs.values()]
      .filter((job) => job.status !== "running" && job.status !== "queued")
      .sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0));
    for (const job of finished.slice(MAX_FINISHED_RECORDS)) {
      if (!this.read.has(job) && (job.endedAt ?? 0) > unreadSince) continue;
      this.jobs.delete(job.id);
      unlink(this.logPath(job.id)).catch(() => {});
    }
  }

  /**
   * Write the records. Busy machines start and end several commands a second, and the file keeps
   * up to MAX_FINISHED_RECORDS commands, some tens of KB long (13 MB of them on one coordinator):
   * serializing all of it on every start and end held the event loop ~40 ms each time and made
   * 13 MB of garbage. So a finished record, which no longer changes, is serialized once
   * ({@link recordBytes}), the file is written from those bytes without joining them, and the
   * saves asked for while one is written share the next write, which records the state then.
   */
  private save(): Promise<void> {
    if (this.queuedSave) return this.queuedSave;
    const save = this.pendingSave
      .then(() => {
        this.queuedSave = null;
        const chunks: Buffer[] = [Buffer.from(`{"nextId":${this.nextId},"jobs":[`)];
        for (const job of this.jobs.values()) {
          if (chunks.length > 1) chunks.push(RECORD_SEPARATOR);
          chunks.push(this.recordBytes(job));
        }
        chunks.push(Buffer.from("]}"));
        return replaceFileWithChunks(this.recordsPath, chunks);
      })
      .catch((error) => console.error("[host-exec] Could not save the command records:", error));
    this.queuedSave = save;
    this.pendingSave = save;
    return save;
  }

  private recordBytes(job: StoredJob): Buffer {
    const cached = this.finishedRecords.get(job);
    if (cached) return cached;
    const bytes = Buffer.from(JSON.stringify(job));
    if (job.status === "exited" || job.status === "failed") this.finishedRecords.set(job, bytes);
    return bytes;
  }
}

function publicJob(stored: StoredJob): ExecJob {
  const {
    procId: _procId,
    legacyBackground: _legacy,
    poolKeys: _poolKeys,
    keptOutput: _kept,
    requestId: _request,
    ...job
  } = stored;
  return { ...job };
}

function ended(stream: Readable): Promise<void> {
  if (stream.readableEnded || stream.destroyed) return Promise.resolve();
  return new Promise((resolve) => {
    stream.once("end", resolve);
    stream.once("close", resolve);
  });
}

async function readStoredFile(path: string): Promise<StoredFile> {
  try {
    const parsed = JSON.parse(await readFile(path, "utf-8")) as Partial<StoredFile>;
    const jobs = Array.isArray(parsed.jobs) ? parsed.jobs.filter((job) => typeof job?.id === "string") : [];
    return { nextId: Number.isSafeInteger(parsed.nextId) ? parsed.nextId! : jobs.length + 1, jobs };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      console.warn("[host-exec] Could not read the command records:", error);
    }
    return { nextId: 1, jobs: [] };
  }
}

/** A Markdown fence longer than any backtick run in `text`. */
function codeFence(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  return "`".repeat(Math.max(3, longest + 1));
}

/**
 * The lease pool holding a command's slots on a machine: `name@machine`. On the
 * coordinator's own machine, where a lease key without `@` already means that
 * machine, it is the bare name unless a leader configured `name@machine`.
 */
function poolKey(name: string, machine: { id: string; name: string }, capacities: Record<string, number>): string {
  const qualified = `${name}@${machine.name.toLowerCase()}`;
  if (machine.id !== LOCAL_HOST_ID || Object.hasOwn(capacities, qualified)) return qualified;
  return name;
}

let configured: HostExec | null = null;

/** Called once at server startup, so session waits and the board read each session's commands. */
export function configureHostExec(exec: HostExec | null): void {
  configured = exec;
}

/** A session's running `takode exec` commands as background jobs (see {@link HostExec.backgroundTasks}). */
export function execBackgroundTasks(
  sessionId: string,
  options: { notifyingOnly?: boolean } = {},
): BackgroundTaskSnapshot | null {
  return configured?.backgroundTasks(sessionId, options) ?? null;
}
