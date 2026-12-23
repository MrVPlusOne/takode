import type { ServerWebSocket } from "bun";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { TerminalServerMessage } from "../shared/terminal-protocol.js";
import type { SocketData } from "./ws-bridge.js";
import type { TerminalSocketData } from "./bridge/ws-bridge-session.js";
import {
  machineFor,
  openTerminal,
  takeOverTerminal,
  type MachineTerminal,
  type TerminalNodeProcess,
} from "./remote-host/session-machine.js";
import type { TerminalOutput } from "./terminal-process.js";

type TerminalSocket = ServerWebSocket<SocketData>;

interface TerminalInstance {
  id: string;
  key: string;
  cwd: string;
  /** Remote host the shell runs on; null for this machine. */
  hostId: string | null;
  process: MachineTerminal;
  /** The shell's process ID saved by the server that started it; later ones cannot ask. */
  savedPid: number | null;
  browserSockets: Set<TerminalSocket>;
  /** Ends the terminal once no page has shown it for long enough. */
  orphanTimer: ReturnType<typeof setTimeout> | null;
  /** Pages that said they are closing, and the page that left last. */
  closingClients: Set<string>;
  lastClient: string | null;
  outputChunks: Uint8Array[];
  outputBytes: number;
  /** Bytes of output since the terminal started, and how many of them reached a page. */
  totalBytes: number;
  deliveredBytes: number;
  /** Whether a command runs in the foreground, for the warning before its window closes. */
  busy: boolean;
  busyCheck: ReturnType<typeof setTimeout> | null;
  busyCheckedAt: number;
}

/** A terminal as kept for the next server. */
interface StoredTerminal {
  id: string;
  key: string;
  cwd: string;
  hostId: string | null;
  node: TerminalNodeProcess;
  pid: number | null;
  totalBytes: number;
  /** The latest output, base64; only a server that shut down in order leaves it. */
  output?: string;
}

const GLOBAL_TERMINAL_KEY = "__global__";
const MAX_OUTPUT_BUFFER_BYTES = 256 * 1024;
/**
 * How long a shell outlives the last page showing it. Long, because a sleeping laptop, a phone app
 * in the background or a dropped connection looks the same from here as a page that is gone.
 */
export const UNATTENDED_TERMINAL_MS = 3 * 24 * 60 * 60_000;
/** The same for a page that said it is closing: time for a reload to come back. */
export const CLOSED_TERMINAL_MS = 30_000;
const BUSY_CHECK_DELAY_MS = 400;
const BUSY_CHECK_INTERVAL_MS = 2_000;

function toKey(key?: string | null): string {
  return key?.trim() || GLOBAL_TERMINAL_KEY;
}

/**
 * The shells behind Takode's terminal windows and pages. A shell belongs to a key: a window's own, or
 * the session whose terminal page shows it. It keeps running while no page shows it (see
 * {@link UNATTENDED_TERMINAL_MS}) and through a server restart when a `takode node` runs it. A page
 * that reconnects gets only the output it missed.
 */
export class TerminalManager {
  private instancesById = new Map<string, TerminalInstance>();
  private idByKey = new Map<string, string>();
  private storePath: string | null = null;
  private saving: Promise<void> = Promise.resolve();

  /** Take over the shells the previous server left running, and keep this server's in the same file. */
  async restore(storePath: string): Promise<void> {
    this.storePath = storePath;
    const stored = await readFile(storePath, "utf-8").then(
      (text) => (JSON.parse(text) as { terminals: StoredTerminal[] }).terminals,
      (error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") console.warn("[terminal] Could not read the saved terminals:", error);
        return [];
      },
    );
    for (const terminal of stored) {
      const { id, key, cwd, hostId, node, pid } = terminal;
      const inst = this.add({ id, key, cwd, hostId, savedPid: pid }, (output) => takeOverTerminal(node, output));
      const output = Buffer.from(terminal.output ?? "", "base64");
      if (output.length > 0) this.keepOutput(inst, output);
      inst.totalBytes = terminal.totalBytes;
      inst.deliveredBytes = terminal.totalBytes;
      this.armOrphanTimer(inst, UNATTENDED_TERMINAL_MS);
    }
    // Without the output, which is only kept from one server to the next.
    if (stored.length > 0) this.save();
  }

  /** Keep the running shells and their latest output for the next server. */
  async flush(): Promise<void> {
    this.save({ withOutput: true });
    await this.saving;
  }

  private save({ withOutput = false } = {}): void {
    const path = this.storePath;
    if (!path) return;
    this.saving = this.saving.then(async () => {
      const terminals = [...this.instancesById.values()].flatMap((inst): StoredTerminal[] => {
        const { id, key, cwd, hostId, totalBytes } = inst;
        const { node, pid } = inst.process;
        if (!node) return [];
        const output = withOutput ? { output: Buffer.concat(inst.outputChunks).toString("base64") } : {};
        return [{ id, key, cwd, hostId, node, pid: pid ?? inst.savedPid, totalBytes, ...output }];
      });
      try {
        await mkdir(dirname(path), { recursive: true });
        // The output can hold what the user typed into a sign-in.
        await writeFile(`${path}.tmp`, JSON.stringify({ terminals }), { mode: 0o600 });
        await rename(`${path}.tmp`, path);
      } catch (error) {
        console.error("[terminal] Could not save the terminals:", error);
      }
    });
  }

  private add(
    terminal: Pick<TerminalInstance, "id" | "key" | "cwd" | "hostId" | "savedPid">,
    start: (output: TerminalOutput) => MachineTerminal,
  ): TerminalInstance {
    const { id } = terminal;
    const process = start({
      onData: (data) => {
        const inst = this.instancesById.get(id);
        if (inst) this.handleOutput(inst, data);
      },
      onExit: (exitCode) => {
        const inst = this.instancesById.get(id);
        if (!inst) return;
        console.log(`[terminal] Terminal ${id} exited with code ${exitCode}`);
        this.send(inst, { type: "exit", exitCode });
        this.remove(inst);
      },
    });
    const inst: TerminalInstance = {
      ...terminal,
      process,
      browserSockets: new Set(),
      orphanTimer: null,
      closingClients: new Set(),
      lastClient: null,
      outputChunks: [],
      outputBytes: 0,
      totalBytes: 0,
      deliveredBytes: 0,
      busy: false,
      busyCheck: null,
      busyCheckedAt: 0,
    };
    this.instancesById.set(id, inst);
    this.idByKey.set(inst.key, id);
    return inst;
  }

  private remove(inst: TerminalInstance): void {
    if (inst.orphanTimer) clearTimeout(inst.orphanTimer);
    if (inst.busyCheck) clearTimeout(inst.busyCheck);
    this.instancesById.delete(inst.id);
    if (this.idByKey.get(inst.key) === inst.id) this.idByKey.delete(inst.key);
    this.save();
  }

  private byKey(key?: string | null): TerminalInstance | undefined {
    return this.instancesById.get(this.idByKey.get(toKey(key)) ?? "");
  }

  private keepOutput(inst: TerminalInstance, data: Uint8Array): Uint8Array {
    const chunk = new Uint8Array(data);
    inst.outputChunks.push(chunk);
    inst.outputBytes += chunk.byteLength;
    inst.totalBytes += chunk.byteLength;
    while (inst.outputBytes > MAX_OUTPUT_BUFFER_BYTES && inst.outputChunks.length > 1) {
      inst.outputBytes -= inst.outputChunks.shift()!.byteLength;
    }
    return chunk;
  }

  private handleOutput(inst: TerminalInstance, data: Uint8Array): void {
    const chunk = this.keepOutput(inst, data);
    for (const ws of inst.browserSockets) sendChunk(ws, chunk);
    if (inst.browserSockets.size > 0) inst.deliveredBytes = inst.totalBytes;
    this.scheduleBusyCheck(inst);
  }

  private send(inst: TerminalInstance, message: TerminalServerMessage): void {
    for (const ws of inst.browserSockets) sendMessage(ws, message);
  }

  /**
   * Start the terminal of a key, in place of the one it had. The shell runs on
   * the remote host `hostId` when given, otherwise on this machine.
   */
  spawn(key: string | undefined, cwd: string, cols = 80, rows = 24, hostId?: string | null): string {
    this.kill(key);
    const id = randomUUID();
    this.add({ id, key: toKey(key), cwd, hostId: hostId ?? null, savedPid: null }, (output) =>
      openTerminal(hostId, cwd, cols, rows, output),
    );
    this.save();
    console.log(
      `[terminal] Spawned terminal ${id} for ${toKey(key)} in ${cwd}${hostId ? ` on host ${hostId}` : ""} (${cols}x${rows})`,
    );
    return id;
  }

  /** Handle a message from a browser WebSocket */
  handleBrowserMessage(terminalId: string, ws: TerminalSocket, msg: string | Buffer): void {
    const inst = this.instancesById.get(terminalId);
    let parsed: { type?: unknown; data?: unknown; cols?: unknown; rows?: unknown };
    try {
      parsed = JSON.parse(msg.toString());
    } catch (error) {
      console.warn("[terminal] Ignored a malformed browser message:", error);
      return;
    }
    if (parsed.type === "ping") return sendMessage(ws, { type: "pong" });
    if (!inst) return;
    if (parsed.type === "input" && typeof parsed.data === "string") {
      inst.process.write(parsed.data);
      if (parsed.data.includes("\r")) this.scheduleBusyCheck(inst);
    } else if (parsed.type === "resize" && typeof parsed.cols === "number" && typeof parsed.rows === "number") {
      inst.process.resize(parsed.cols, parsed.rows);
    }
  }

  /** End the terminal of a key. */
  kill(key?: string | null): void {
    const inst = this.byKey(key);
    if (!inst) return;
    this.remove(inst);

    try {
      inst.process.kill("SIGTERM");
    } catch {
      // process may have already exited
    }
    // Interactive shells ignore SIGTERM.
    setTimeout(() => {
      try {
        inst.process.kill("SIGKILL");
      } catch {
        // already dead, good
      }
    }, 2_000);

    console.log(`[terminal] Killed terminal ${inst.id} for ${inst.key}`);
  }

  /** The running terminal of a key, if it has one. */
  getInfo(key?: string | null): { id: string; cwd: string; hostId: string | null } | null {
    const inst = this.byKey(key);
    return inst ? { id: inst.id, cwd: inst.cwd, hostId: inst.hostId } : null;
  }

  /** A page that shows the terminal in a window of its own is closing or reloading. */
  closePage(terminalId: string, client: string): void {
    const inst = this.instancesById.get(terminalId);
    if (!inst) return;
    // The page's socket can close before this arrives.
    if (inst.browserSockets.size > 0) inst.closingClients.add(client);
    else if (inst.lastClient === client) this.armOrphanTimer(inst, CLOSED_TERMINAL_MS);
  }

  /** Attach a browser WebSocket to a terminal and send it the output it doesn't have. */
  addBrowserSocket(terminalId: string, ws: TerminalSocket): void {
    const inst = this.instancesById.get(terminalId);
    if (!inst) {
      sendMessage(ws, { type: "gone" });
      ws.close();
      return;
    }
    const { client, from, takesOver } = ws.data as TerminalSocketData;
    if (inst.orphanTimer) clearTimeout(inst.orphanTimer);
    inst.orphanTimer = null;
    inst.closingClients.delete(client);
    for (const other of inst.browserSockets) {
      const sameClient = (other.data as TerminalSocketData).client === client;
      if (!sameClient && !takesOver) continue;
      // A socket the page gave up on can look open here for a long time.
      if (!sameClient) sendMessage(other, { type: "moved" });
      inst.browserSockets.delete(other);
      other.close();
    }
    inst.browserSockets.add(ws);

    // A server that crashed left no record of its latest output: go on from what the page has.
    if (from !== null && from > inst.totalBytes) inst.totalBytes = from + inst.outputBytes;
    const keptFrom = inst.totalBytes - inst.outputBytes;
    const resumes = from !== null && from >= keptFrom && from <= inst.totalBytes;
    const offset = resumes ? from : keptFrom;
    sendMessage(ws, { type: "attached", offset, reset: !resumes, shownBefore: inst.deliveredBytes });
    let position = keptFrom;
    for (const chunk of inst.outputChunks) {
      const skip = Math.max(0, offset - position);
      if (skip < chunk.byteLength) sendChunk(ws, chunk.subarray(skip));
      position += chunk.byteLength;
    }
    inst.deliveredBytes = inst.totalBytes;
    sendMessage(ws, { type: "busy", busy: inst.busy });
    this.scheduleBusyCheck(inst);
  }

  /** Remove a browser WebSocket from the terminal. */
  removeBrowserSocket(terminalId: string, ws: TerminalSocket): void {
    const inst = this.instancesById.get(terminalId);
    if (!inst?.browserSockets.delete(ws)) return;
    const { client } = ws.data as TerminalSocketData;
    const closing = inst.closingClients.delete(client);
    inst.lastClient = client;
    if (inst.browserSockets.size === 0) {
      this.armOrphanTimer(inst, closing ? CLOSED_TERMINAL_MS : UNATTENDED_TERMINAL_MS);
    }
  }

  private armOrphanTimer(inst: TerminalInstance, delayMs: number): void {
    if (inst.orphanTimer) clearTimeout(inst.orphanTimer);
    inst.orphanTimer = setTimeout(() => {
      if (inst.browserSockets.size > 0 || !this.instancesById.has(inst.id)) return;
      console.log(`[terminal] No page shows terminal ${inst.id} any more`);
      this.kill(inst.key);
    }, delayMs);
    inst.orphanTimer.unref?.();
  }

  /**
   * Ask soon whether a command runs: after Enter or output, since a command starts with the one and
   * the prompt that ends it is the other. Only while a page shows the terminal.
   */
  private scheduleBusyCheck(inst: TerminalInstance): void {
    if (inst.busyCheck || inst.browserSockets.size === 0) return;
    const sinceLast = Date.now() - inst.busyCheckedAt;
    inst.busyCheck = setTimeout(
      () => {
        inst.busyCheckedAt = Date.now();
        inst.busyCheck = null;
        void this.checkBusy(inst);
      },
      Math.max(BUSY_CHECK_DELAY_MS, BUSY_CHECK_INTERVAL_MS - sinceLast),
    );
  }

  private async checkBusy(inst: TerminalInstance): Promise<void> {
    const pid = inst.process.pid ?? inst.savedPid;
    if (!pid) return;
    // The terminal's foreground process group is the shell's own while it waits at its prompt.
    const foreground = await machineFor(inst.hostId)
      .exec(`ps -o tpgid= -p ${pid}`, { cwd: "/", timeout: 5_000 })
      .then(
        ({ stdout }) => Number(stdout.trim()),
        () => null, // The shell or its machine is gone; its exit is reported by itself.
      );
    const busy = foreground !== null && foreground > 0 && foreground !== pid;
    if (busy === inst.busy) return;
    inst.busy = busy;
    this.send(inst, { type: "busy", busy });
  }
}

function sendChunk(ws: TerminalSocket, chunk: Uint8Array): void {
  try {
    ws.sendBinary(chunk);
  } catch {
    // socket may have closed
  }
}

function sendMessage(ws: TerminalSocket, message: TerminalServerMessage): void {
  try {
    ws.send(JSON.stringify(message));
  } catch {
    // socket may have closed
  }
}
