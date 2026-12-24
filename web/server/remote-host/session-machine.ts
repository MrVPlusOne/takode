import { exec as execCallback } from "node:child_process";
import { mkdir, open, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { promisify } from "node:util";
import {
  LOCAL_HOST_ID,
  type HostProgramRole,
  type HostRequest,
  type HostResponse,
} from "../../shared/host-protocol.js";
import { coreActionLatency } from "../core-action-latency.js";
import {
  requireTerminalFolder,
  spawnLocalTerminal,
  type TerminalOutput,
  type TerminalProcess,
} from "../terminal-process.js";
import { fileChunks } from "./file-chunks.js";
import type { HostLinkManager, RemoteProcess } from "./host-link-manager.js";
import { machineSettingsFor } from "./machine-settings.js";

const execLocal = promisify(execCallback);

/** Node's default `exec` output cap, kept for remote commands too. */
const DEFAULT_MAX_BUFFER = 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 30_000;
/** Extra time for the round trip on top of a remote command's own timeout. */
const LINK_ALLOWANCE_MS = 10_000;

export interface MachineFileStat {
  size: number;
  isFile: boolean;
  isDirectory: boolean;
  mtimeMs: number;
}

/**
 * The machine a session's files and processes live on. Code that inspects a
 * session's working directory (Git state, diffs, file previews, attachments)
 * goes through the session's machine, so it works the same whether the
 * session runs here or on a registered remote host.
 */
export interface Machine {
  /** Run a shell command. Rejects on a non-zero exit with `code`, `stdout` and `stderr` on the error, like `exec`. */
  exec(
    command: string,
    options: { cwd: string; timeout?: number; maxBuffer?: number },
  ): Promise<{ stdout: string; stderr: string }>;
  /** Read up to `maxBytes` of a file (all of it by default). Rejects if it does not exist. */
  readFile(path: string, maxBytes?: number): Promise<Buffer>;
  /** `length` bytes of a file from `offset`; fewer only at its end. */
  readRange(path: string, offset: number, length: number): Promise<Buffer>;
  /** File metadata, or null when nothing exists at the path. */
  stat(path: string): Promise<MachineFileStat | null>;
  /** Write a file, creating missing parent directories. */
  writeFile(path: string, data: Buffer, mode?: number): Promise<void>;
}

/** A terminal's shell; one that runs under a machine's `takode node` outlives a server restart. */
export interface MachineTerminal extends TerminalProcess {
  /** What the next server takes it over by ({@link takeOverTerminal}); null for a shell of this server's own. */
  readonly node: TerminalNodeProcess | null;
}

/** The node process a terminal's shell is: which node runs it (`LOCAL_HOST_ID` for this machine's), and its ID there. */
export interface TerminalNodeProcess {
  hostId: string;
  procId: string;
}

export const localMachine: Machine = {
  async exec(command, options) {
    const { stdout, stderr } = await execLocal(command, {
      cwd: options.cwd,
      encoding: "utf-8",
      timeout: options.timeout ?? DEFAULT_TIMEOUT_MS,
      maxBuffer: options.maxBuffer ?? DEFAULT_MAX_BUFFER,
    });
    return { stdout, stderr };
  },
  async readFile(path, maxBytes) {
    const handle = await open(path, "r");
    try {
      const size = (await handle.stat()).size;
      const length = maxBytes === undefined ? size : Math.min(size, maxBytes);
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, 0);
      return buffer;
    } finally {
      await handle.close();
    }
  },
  async readRange(path, offset, length) {
    const chunks: Buffer[] = [];
    for await (const chunk of fileChunks(path, offset, length)) chunks.push(chunk);
    return Buffer.concat(chunks);
  },
  async stat(path) {
    const info = await stat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
      throw error;
    });
    return info
      ? { size: info.size, isFile: info.isFile(), isDirectory: info.isDirectory(), mtimeMs: info.mtimeMs }
      : null;
  },
  async writeFile(path, data, mode) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, data, mode === undefined ? undefined : { mode });
  },
};

let hostLinks: HostLinkManager | null = null;

/** Called once at server startup so sessions on remote hosts resolve to those hosts. */
export function configureRemoteMachines(links: HostLinkManager | null): void {
  hostLinks = links;
}

/** Whether a remote host's link is up. */
export function hostIsOnline(hostId: string): boolean {
  return hostLinks?.status(hostId).online ?? false;
}

/** Why a new process cannot start on a remote host now (see `HostLinkManager.startBlocker`), or null. */
export function hostStartBlocker(hostId: string): string | null {
  return hostLinks?.startBlocker(hostId) ?? null;
}

/** Whether a remote host is reachable and reports a usable network of its own. */
export function hostHasUsableNetwork(hostId: string): boolean {
  return hostLinks?.hasUsableNetwork(hostId) ?? false;
}

/**
 * The program a machine runs for a role: on a remote host, the program its
 * `takode node` was started with, else the machine's setting, else the role
 * name, the same order the host uses (`HostAgent.program`).
 */
export function machineProgram(hostId: string | null | undefined, role: HostProgramRole): string {
  const override = hostId ? hostLinks?.status(hostId).commandOverrides[role] : undefined;
  return override || machineSettingsFor(hostId)[`${role}Binary`] || role;
}

/** Send a one-shot request to a remote host; rejects with `HostUnavailableError` while it is offline. */
export function requestOnHost<K extends HostRequest["kind"]>(
  hostId: string,
  request: Extract<HostRequest, { kind: K }>,
  timeoutMs: number,
): Promise<Extract<HostResponse, { kind: K }>> {
  if (!hostLinks) throw new Error(`Remote hosts are not available on this server; cannot reach host ${hostId}`);
  return hostLinks.request(hostId, request, timeoutMs);
}

/** The machine for a session: its remote host when it has one, otherwise this machine. */
export function machineFor(hostId: string | null | undefined): Machine {
  if (!hostId) return localMachine;
  const links = hostLinks;
  if (!links) throw new Error(`Remote hosts are not available on this server; cannot reach host ${hostId}`);
  return remoteMachine(links, hostId);
}

function remoteMachine(links: HostLinkManager, hostId: string): Machine {
  return {
    async exec(command, options) {
      const timeoutMs = options.timeout ?? DEFAULT_TIMEOUT_MS;
      const maxOutputBytes = options.maxBuffer ?? DEFAULT_MAX_BUFFER;
      const result = await links.request(
        hostId,
        { kind: "exec", command, cwd: options.cwd, timeoutMs, maxOutputBytes },
        timeoutMs + LINK_ALLOWANCE_MS,
      );
      if (result.truncated || result.code !== 0) {
        const reason = result.truncated
          ? "output exceeded maxBuffer"
          : result.signal
            ? `killed by ${result.signal}`
            : `exit code ${result.code}`;
        throw Object.assign(new Error(`Command failed on host (${reason}): ${command}`), {
          code: result.code,
          signal: result.signal,
          stdout: result.stdout,
          stderr: result.stderr,
        });
      }
      return { stdout: result.stdout, stderr: result.stderr };
    },
    async readFile(path, maxBytes) {
      if (links.supports(hostId, "on_demand")) return links.files.readFile(hostId, path, maxBytes);
      const result = await links.request(
        hostId,
        { kind: "read_file", path, maxBytes: maxBytes ?? Number.MAX_SAFE_INTEGER },
        DEFAULT_TIMEOUT_MS,
      );
      return Buffer.from(result.data, "base64");
    },
    async readRange(path, offset, length) {
      const chunks: Buffer[] = [];
      for await (const chunk of links.files.read(hostId, path, offset, length)) chunks.push(chunk);
      return Buffer.concat(chunks);
    },
    async stat(path) {
      return (await links.request(hostId, { kind: "stat", path }, DEFAULT_TIMEOUT_MS)).stat;
    },
    async writeFile(path, data, mode) {
      await links.request(
        hostId,
        { kind: "write_file", path, data: data.toString("base64"), ...(mode === undefined ? {} : { mode }) },
        DEFAULT_TIMEOUT_MS,
      );
    },
  };
}

/**
 * Start the machine user's login shell in a pseudo-terminal, on a remote host or (null) on this
 * machine: under its own `takode node` when that is up, so the shell survives a server restart as
 * sessions do, else as this server's own process.
 */
export function openTerminal(
  hostId: string | null | undefined,
  cwd: string,
  cols: number,
  rows: number,
  output: TerminalOutput,
): MachineTerminal {
  const nodeId = hostId || (hostIsOnline(LOCAL_HOST_ID) && !hostStartBlocker(LOCAL_HOST_ID) ? LOCAL_HOST_ID : null);
  if (!nodeId) return { ...spawnLocalTerminal(cwd, cols, rows, output), node: null };
  if (!hostLinks) throw new Error(`Remote hosts are not available on this server; cannot reach host ${nodeId}`);
  // The node could only report a missing folder after the browser attached.
  if (nodeId === LOCAL_HOST_ID) requireTerminalFolder(cwd);
  return nodeTerminal(nodeId, hostLinks.spawnTerminal(nodeId, { cwd, cols, rows }), output);
}

/** Take over a shell that a previous server left running under a node. It ends if the node no longer runs it. */
export function takeOverTerminal(process: TerminalNodeProcess, output: TerminalOutput): MachineTerminal {
  if (!hostLinks) throw new Error("Remote hosts are not available on this server");
  return nodeTerminal(process.hostId, hostLinks.adopt(process.hostId, process.procId), output);
}

function nodeTerminal(hostId: string, proc: RemoteProcess, output: TerminalOutput): MachineTerminal {
  const requestedAt = Date.now();
  const record = (action: "host-terminal start" | "host-terminal echo", since: number) => {
    if (hostId !== LOCAL_HOST_ID) coreActionLatency.record(action, Date.now() - since);
  };
  proc.once("spawn", () => record("host-terminal start", requestedAt));
  // Time from a keystroke to the next output, usually its echo: the round trip
  // a remote terminal adds to typing.
  let inputAt: number | null = null;
  proc.stdout.on("data", (chunk: Buffer) => {
    if (inputAt !== null) record("host-terminal echo", inputAt);
    inputAt = null;
    output.onData(chunk);
  });
  // Show why a shell failed to start or was lost, e.g. a missing folder on the host.
  proc.on("error", (error: Error) => output.onData(Buffer.from(`\r\n[${error.message}]\r\n`)));
  let exitCode = 0;
  proc.once("exit", (code: number | null) => {
    exitCode = code ?? 0;
  });
  // Output written before the exit is still in the stream; report the exit after it.
  proc.stdout.once("end", () => output.onExit(exitCode));
  return {
    node: { hostId, procId: proc.procId },
    get pid() {
      return proc.pid;
    },
    write: (data) => {
      inputAt ??= Date.now();
      proc.stdin.write(data);
    },
    resize: (newCols, newRows) => proc.resize(newCols, newRows),
    kill: (signal) => {
      proc.kill(signal);
    },
  };
}
