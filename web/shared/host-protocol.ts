/**
 * Wire protocol between a Takode coordinator and the `takode node` helper on a
 * remote host. The host dials out to the coordinator over one WebSocket and runs
 * that host's session processes; the coordinator keeps the adapters and all
 * shared state.
 *
 * Both directions are reliable across link drops:
 * - Commands (coordinator to host) carry a per-host sequence number. The host
 *   applies each command once, acknowledges the highest one it applied, and the
 *   coordinator resends unacknowledged commands after a reconnect.
 * - Process events (host to coordinator) carry a per-process sequence number.
 *   The host keeps events until the coordinator acknowledges them and replays
 *   the rest after a reconnect, so output produced while the link was down is
 *   delivered in order exactly once.
 *
 * Processes survive a coordinator restart but not a host restart. The
 * `instanceId` in `hello` and `welcome` lets each side detect the other's
 * restart. A new host instance has lost its processes, so the coordinator ends
 * them. A new coordinator names in `welcome` the processes it takes over (it
 * saved their ids); the host keeps those, ends the rest, and replays each kept
 * process's unacknowledged output, starting with any partial stdout line the
 * old coordinator only saw part of, numbered from 1.
 *
 * Messages are JSON in text frames. Optional link features, which the host
 * offers in `hello` and the coordinator accepts in `welcome`, make them
 * smaller on slow links; each side uses only the ones accepted on the current
 * connection, so hosts and coordinators on different builds keep working:
 * - `text`: process input and output that is valid UTF-8 travels as `text`
 *   instead of base64 `data`.
 * - `deflate`: after the welcome, messages may also be sent as binary frames
 *   holding raw deflate data compressed against the previous 32 KiB of that
 *   direction's compressed messages on this connection (see `host-link-codec.ts`).
 *
 * A feature may also name something a host can do that older ones would
 * silently skip:
 * - `memory_limit`: the host enforces a command's `memoryLimitBytes`.
 */

import type { AgentHelperProcess } from "./session-helpers.js";

import type { CrowdedDirectory } from "./crowded-directories.js";

export const HOST_PROTOCOL_VERSION = 3;

/** Path the host connects to, with `Authorization: Bearer <host token>`. */
export const HOST_LINK_PATH = "/ws/host";

/** A host is reported offline when no message arrives for this long. */
export const HOST_LINK_STALE_MS = 30_000;

/** Interval at which each side sends a heartbeat. */
export const HOST_HEARTBEAT_MS = 10_000;

/** Host id of the coordinator's own machine, which always exists and is not registered. */
export const LOCAL_HOST_ID = "local";

/** Optional link features, negotiated per connection (see above). */
export type HostLinkFeature = "text" | "deflate" | "memory_limit";

/**
 * Request header with which a `takode node` API proxy says it relays response
 * bodies as the coordinator encoded them, so the coordinator may compress its
 * answers to agent CLIs on that host. Older proxies decode compressed bodies
 * but keep the `Content-Encoding` header, which would corrupt them.
 */
export const API_PROXY_RELAYS_ENCODING_HEADER = "x-takode-proxy-relays-encoding";

/** Bytes of process input or output: base64 `data`, or `text` when the link accepted the `text` feature. */
export type ProcessData = { data: string; text?: never } | { text: string; data?: never };

/** Programs the coordinator names by role; each host resolves them to its own installation. */
export type HostProgramRole = "claude" | "codex";

/** Settings of one machine, stored on the coordinator. Empty values mean the defaults. */
export interface HostMachineSettings {
  /** Claude Code program; empty means `claude` on the machine's PATH. */
  claudeBinary: string;
  /** Codex program; empty means `codex` on the machine's PATH. */
  codexBinary: string;
  /**
   * Absolute folder for session worktrees on the machine; empty means
   * `~/.companion/worktrees`. A folder on storage that outlives the machine
   * keeps uncommitted work when the host moves to another machine.
   */
  worktreeRoot?: string;
  /**
   * How the user's own computer opens this machine's files in VS Code or Cursor: "local" when this
   * machine is that computer, "ssh" over Remote-SSH as `sshHost`; empty when not set up.
   */
  editorAccess?: EditorAccess;
  /** The SSH host name the user's computer reaches this machine by, for Remote-SSH editor links. */
  sshHost?: string;
  /** The user turned off `takode exec` for this machine: sessions may not run commands on it. */
  execDisabled?: boolean;
  /**
   * The user's note about this machine for agents, such as its real CPU and
   * memory limits and where heavy work should go instead; Takode adds it to the
   * Machine section of the instructions of every session that runs there.
   */
  note?: string;
  /**
   * How many sessions may keep a live process on this machine; when more do,
   * the longest-idle ones there are stopped. Absent means the server's default
   * (Settings > Performance & Power); 0 means no limit.
   */
  maxKeepAlive?: number;
  /** A Mac stays awake while one of its sessions is mid-turn; absent means on. */
  keepAwake?: boolean;
}

export type EditorAccess = "" | "local" | "ssh";

export type HostCommand =
  | {
      kind: "spawn";
      procId: string;
      command: string;
      args: string[];
      cwd?: string;
      /** Session-specific variables; the host merges them over its own environment. */
      env: Record<string, string>;
      /**
       * `env` is the process's complete environment, which the host uses as
       * is apart from pointing agent CLIs at its API proxy. Sent to a node on
       * the coordinator's own machine, where the coordinator prepares launches
       * exactly as for a process it starts itself.
       */
      fullEnv?: boolean;
      /**
       * Start a launch the host prepared itself (`prepare_codex`) instead of
       * `command`/`args`/`cwd`, which are then ignored.
       */
      preparedLaunchId?: string;
      /**
       * Start it in a session and process group of its own, and send signals
       * to every process it started, so stopping it stops them all; the host
       * follows SIGTERM with SIGKILL to survivors (`takode exec`).
       */
      group?: boolean;
      /**
       * With `group`: once the processes it started use more memory than
       * this together, the host kills them all and reports `memory_kill`.
       * Only for hosts that offered `memory_limit`; others ignore it.
       */
      memoryLimitBytes?: number;
    }
  /**
   * Write a file on the host, in order with the other commands, e.g. an image
   * attachment that a later stdin message refers to. `data` is base64.
   */
  | { kind: "write_file"; path: string; data: string }
  /**
   * Start the host user's login shell in a pseudo-terminal, for the terminal
   * feature. Its output arrives as `stdout` events; `stdin`, `resize` and
   * `kill` drive it like any other process.
   */
  | { kind: "spawn_terminal"; procId: string; cwd: string; cols: number; rows: number }
  | ({ kind: "stdin"; procId: string } & ProcessData)
  | { kind: "stdin_end"; procId: string }
  | { kind: "resize"; procId: string; cols: number; rows: number }
  | { kind: "kill"; procId: string; signal: string };

export type HostProcessEvent =
  | { kind: "spawned"; pid?: number }
  | ({ kind: "stdout" } & ProcessData)
  | ({ kind: "stderr" } & ProcessData)
  | { kind: "exit"; code: number | null; signal: string | null }
  | { kind: "error"; message: string }
  /**
   * The host's memory guard killed this process's tree, or what it started,
   * because the machine was nearly out of memory, or killed a command that
   * used more than its own limit (see `memory-guard.ts`). Coordinators that
   * predate it ignore it.
   */
  | {
      kind: "memory_kill";
      /** `command_limit` for a command over its `memoryLimitBytes`; absent (`machine`) from older hosts. */
      reason?: "machine" | "command_limit";
      /** How many processes it killed. */
      processes: number;
      /** Their memory, not counting shared file mappings. */
      bytes: number;
      /** Their program names, largest first, such as `lean ×93`. */
      programs: string[];
      /**
       * Memory in use on the machine (or its container) and its limit when it
       * acted; for `command_limit`, the command's use and its own limit.
       */
      usedBytes: number;
      limitBytes: number;
    };

/**
 * One-shot operations the coordinator asks a host to perform on its machine,
 * such as Git queries for a session's diff or reading a file for a preview.
 * Unlike process commands they are not replayed: if the link drops first, the
 * coordinator reports the host as unavailable and the caller may retry.
 */
export type HostRequest =
  | {
      kind: "exec";
      /** Shell command, run with `/bin/sh -c`. */
      command: string;
      cwd: string;
      timeoutMs: number;
      maxOutputBytes: number;
    }
  | { kind: "read_file"; path: string; maxBytes: number }
  | { kind: "stat"; path: string }
  /** `data` is base64; missing parent directories are created. */
  | { kind: "write_file"; path: string; data: string; mode?: number }
  /**
   * Prepare a Codex launch with the host's own Codex installation, home and
   * configuration. `info` and `options` are the coordinator's launch inputs
   * (see `prepareCodexSpawn`); the host keeps the resulting command and returns
   * an id for a later `spawn` plus the settings the coordinator's adapter needs.
   */
  | { kind: "prepare_codex"; sessionId: string; info: unknown; options: unknown }
  /**
   * Run one of the named operations a session's machine performs on its own
   * repos and files (see `host-operations.ts`), with JSON arguments.
   */
  | { kind: "operation"; name: string; args: unknown[] }
  /**
   * The agent CLIs (`codex exec`, `claude -p`) running among the processes the
   * host process `procId` (a session's backend) started: the helpers its
   * commands run, for the quest UI.
   */
  | { kind: "agent_helpers"; procId: string }
  /**
   * Get the host's Takode checkout ready to switch to `commit` without
   * changing what it runs (see `update`). Without `bundle` the host uses the
   * commit it has or fetches from its own remote; if it still lacks it, it
   * answers with commits it has, and the coordinator asks again with `bundle`:
   * a base64 Git bundle of the commit holding only what those commits lack.
   */
  | { kind: "prepare_update"; commit: string; bundle?: string };

export type HostResponse =
  | { kind: "exec"; code: number | null; signal: string | null; stdout: string; stderr: string; truncated: boolean }
  /** `data` is base64. */
  | { kind: "read_file"; data: string; truncated: boolean }
  | { kind: "stat"; stat: { size: number; isFile: boolean; isDirectory: boolean; mtimeMs: number } | null }
  | { kind: "write_file" }
  | { kind: "prepare_codex"; launchId: string; adapterSettings: Record<string, unknown> }
  | { kind: "operation"; result: unknown }
  | { kind: "agent_helpers"; helpers: AgentHelperProcess[] }
  /** `ready`: the checkout has the commit and can switch to it. Otherwise `haves` are commits it has. */
  | { kind: "prepare_update"; ready: true }
  | { kind: "prepare_update"; ready: false; haves: string[] };

export type HostToCoordinator =
  | {
      t: "hello";
      protocol: number;
      /** Changes every time the `takode node` process starts. */
      instanceId: string;
      /** Highest command sequence this host instance has applied from `appliedFrom`. */
      appliedCommandSeq: number;
      /** Coordinator instance whose numbering `appliedCommandSeq` uses; null before the first welcome. */
      appliedFrom: string | null;
      /**
       * Git commit of the Takode checkout this `takode node` process started
       * from; absent when it is not a Git checkout or from older hosts.
       */
      build?: string;
      /**
       * Fingerprint of the code this `takode node` process loaded when it
       * started (`nodeCodeFingerprint`); absent from older hosts. This
       * machine's own node is restarted only when it changes.
       */
      codeFingerprint?: string;
      /**
       * Whether this host accepts `update`: the coordinator may switch it to the
       * coordinator's own commit (`takode node` without `--no-auto-update`).
       */
      autoUpdate?: boolean;
      /**
       * Whether this host answers `prepare_update`, so the coordinator makes
       * sure it has the commit before stopping its sessions for `update`.
       * Absent from older hosts, which are sent `update` straight away.
       */
      preparesUpdates?: boolean;
      /**
       * Programs this node was told to run by role on its command line
       * (`--claude`, `--codex`); they win over the coordinator's `settings`.
       */
      commandOverrides?: Partial<Record<HostProgramRole, string>>;
      /** The host user's home directory, for host paths the coordinator writes (attachments). */
      homeDir?: string;
      /**
       * The name this machine keeps for itself (`~/.companion/machine.json`),
       * or null when it has none yet. Absent from older hosts.
       */
      machineName?: string | null;
      /** `process.platform` and user name of the host, which sessions are told about. */
      platform?: string;
      user?: string;
      /**
       * Processes this host instance still has, including exited ones whose
       * output is not yet acknowledged. A coordinator taking over processes
       * after its restart ends the ones missing here. Absent from older hosts,
       * which keep no processes across a coordinator restart.
       */
      processes?: string[];
      /** Link features this host can use; absent from older hosts. */
      features?: HostLinkFeature[];
      /** Folders that slow Bun starts on this host, found when the node started; absent from older hosts. */
      crowdedDirectories?: CrowdedDirectory[];
    }
  | { t: "event"; procId: string; seq: number; event: HostProcessEvent }
  | { t: "command_ack"; seq: number }
  | { t: "response"; id: string; ok: true; response: HostResponse }
  | { t: "response"; id: string; ok: false; error: string }
  /** `network`: whether this host has a usable network interface (see `network-availability.ts`). */
  | { t: "heartbeat"; network?: boolean }
  /** The host could not switch to the commit an `update` named; it keeps running its current build. */
  | { t: "update_failed"; commit: string; error: string };

export type CoordinatorToHost =
  | {
      t: "welcome";
      /** Changes every time the coordinator starts. */
      instanceId: string;
      /**
       * Start counter of this coordinator's state. A host refuses a coordinator
       * whose epoch is lower than one it has seen: that process was replaced.
       */
      epoch: number;
      /**
       * Highest event sequence the coordinator has received, per process it
       * still tracks. The host ends processes missing here. After a coordinator
       * restart, the processes it takes over appear with 0.
       */
      received: Record<string, number>;
      /** The name this coordinator knows the host by; a host without a name of its own keeps it. */
      machineName?: string;
      /** The features of the host's `hello` that both sides use on this connection from now on. */
      features?: HostLinkFeature[];
    }
  | { t: "command"; seq: number; command: HostCommand }
  | { t: "event_ack"; procId: string; seq: number }
  | { t: "request"; id: string; request: HostRequest }
  | { t: "heartbeat" }
  | { t: "rejected"; reason: string }
  /**
   * This host's machine settings, sent after every `welcome` and whenever
   * they change; the host resolves the programs it runs with them.
   */
  | { t: "settings"; settings: HostMachineSettings }
  /**
   * One of the host's sessions is mid-turn: keep the machine from sleeping for
   * this long (seconds), restarting the countdown. Sent about every minute while
   * that lasts; the host does it only where it can (macOS `caffeinate`).
   */
  | { t: "keep_awake"; seconds: number }
  /** The user renamed this machine; the host keeps the new name. */
  | { t: "machine_name"; name: string }
  /**
   * Switch to this commit and restart, sent only to hosts that offered
   * `autoUpdate`, after a `prepare_update` that answered `ready` (for hosts
   * that offer `preparesUpdates`) and after the coordinator stopped the host's
   * sessions. Restarting ends the host's processes; their sessions relaunch
   * with their resume ids.
   */
  | { t: "update"; commit: string };
