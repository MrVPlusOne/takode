import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  HOST_PROTOCOL_VERSION,
  type CoordinatorToHost,
  type HostCommand,
  type HostToCoordinator,
} from "../../shared/host-protocol.js";
import { HostAgent, type AgentSocket } from "./host-agent.js";
import { processBytes } from "./host-link-codec.js";

type SentEvent = Extract<HostToCoordinator, { t: "event" }>;

async function waitFor(condition: () => boolean | Promise<boolean>, timeoutMs = 8_000): Promise<void> {
  const started = Date.now();
  while (!(await condition())) {
    if (Date.now() - started > timeoutMs) throw new Error("Timed out waiting for condition");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

/**
 * How a host paces its processes' output. The test plays the coordinator and
 * decides when output is acknowledged, as over a link that is slower than the
 * processes. Before, a host sent whatever its processes wrote at once: two
 * commands writing 500 MB each kept its node encoding for over a minute, the
 * coordinator heard nothing meanwhile, declared the host offline and started
 * the whole backlog over on the next connection.
 */
describe("host link flow control", () => {
  let agent: HostAgent;
  let socket: AgentSocket;
  let events: SentEvent[];
  let nextCommand: number;
  let dir: string;

  const toHost = (message: CoordinatorToHost) => socket.onmessage?.({ data: JSON.stringify(message) });
  const command = (value: HostCommand) => toHost({ t: "command", seq: nextCommand++, command: value });
  const shell = (procId: string, script: string) =>
    command({ kind: "spawn", procId, command: "/bin/sh", args: ["-c", script], env: {} });
  const of = (procId: string) => events.filter((event) => event.procId === procId);
  const outputOf = (procId: string) =>
    Buffer.concat(
      of(procId).flatMap(({ event }) =>
        event.kind === "stdout" || event.kind === "stderr" ? [processBytes(event)] : [],
      ),
    );
  const ack = (procId: string) => toHost({ t: "event_ack", procId, seq: of(procId).at(-1)!.seq });
  const exited = (procId: string) => of(procId).some(({ event }) => event.kind === "exit");
  /** Acknowledge everything as it arrives, until the process has ended. */
  const drain = (procId: string) =>
    waitFor(() => {
      if (of(procId).length > 0) ack(procId);
      return exited(procId);
    }, 20_000);

  /** Open the host's next connection as coordinator `instanceId`, which has received `received`. */
  function welcome(instanceId: string, received: Record<string, number> = {}): void {
    socket.readyState = 1;
    socket.onopen?.({});
    toHost({ t: "welcome", instanceId, epoch: 1, received });
  }

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "host-link-flow-"));
    events = [];
    nextCommand = 1;
    agent = new HostAgent({
      coordinatorUrl: "http://coordinator.test",
      token: "token",
      apiProxyPort: 45_678,
      reconnectDelayMs: 10,
      hostOperations: false,
      log: () => {},
      connect: () => {
        const created: AgentSocket = {
          readyState: 0,
          onopen: null,
          onmessage: null,
          onclose: null,
          onerror: null,
          send: (data) => {
            const message = JSON.parse(String(data)) as HostToCoordinator;
            if (message.t === "hello") expect(message.protocol).toBe(HOST_PROTOCOL_VERSION);
            if (message.t === "event") events.push(message);
          },
          close: () => {},
        };
        socket = created;
        return created;
      },
    });
    agent.start();
    welcome("coordinator-1");
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await agent.stop();
    await rm(dir, { recursive: true, force: true });
  });

  // A flood fills only the small window, and another process's output still goes out while the
  // flood waits: a session's output and a command's exit are never stuck behind it. All of the
  // flood arrives, in order, once the coordinator keeps up.
  it("keeps little output on the way and lets other processes through", async () => {
    // Not a million: macOS's seq prints that as 1e+06, twice.
    shell("flood", "seq 1 999999");
    await waitFor(() => outputOf("flood").length > 256 * 1024);
    await settle();
    expect(outputOf("flood").length).toBeLessThan(600 * 1024);

    shell("small", "echo hello");
    await waitFor(() => outputOf("small").toString() === "hello\n");
    ack("small");
    await waitFor(() => exited("small"));

    await drain("flood");
    const lines = outputOf("flood").toString().trimEnd().split("\n");
    expect(lines).toHaveLength(999_999);
    expect(lines.at(-1)).toBe("999999");
  });

  // After a drop, what was sent but not received is sent again, paced as before, and nothing goes
  // out before the coordinator's welcome says what it has.
  it("sends unreceived output again after a reconnect, within the window", async () => {
    shell("flood", "seq 1 300000");
    await waitFor(() => outputOf("flood").length > 256 * 1024);
    const received = of("flood")[0]!.seq;
    const kept = of("flood").filter(({ seq }) => seq <= received);
    const dropped = socket;
    dropped.readyState = 3;
    dropped.onclose?.({});
    await waitFor(() => socket !== dropped);
    events = [];
    socket.readyState = 1;
    socket.onopen?.({});
    await settle();
    expect(events).toEqual([]);

    toHost({ t: "welcome", instanceId: "coordinator-1", epoch: 1, received: { flood: received } });
    await settle();
    expect(of("flood")[0]!.seq).toBe(received + 1);
    expect(outputOf("flood").length).toBeLessThan(600 * 1024);
    await drain("flood");
    events = [...kept, ...events];
    expect(outputOf("flood").toString().trimEnd().split("\n")).toHaveLength(300_000);
  });

  // A terminal cannot be paused, so of a flood nobody takes only the newest part is kept, with a
  // note where the rest was, and the terminal goes on working.
  it("skips the middle of a terminal's flood", async () => {
    // A login zsh in the tests' empty home opens its first-run questions, which swallow input.
    vi.stubEnv("SHELL", "/bin/sh");
    command({ kind: "spawn_terminal", procId: "tty", cwd: dir, cols: 80, rows: 24 });
    const printed = join(dir, "printed");
    const line = `seq 1 800000; touch ${printed}; exit\n`;
    command({ kind: "stdin", procId: "tty", data: Buffer.from(line).toString("base64") });
    await waitFor(() => stat(printed).then(Boolean, () => false), 20_000);
    await drain("tty");
    const output = outputOf("tty").toString();
    expect(output).toContain("[... output skipped ...]");
    expect(output).toContain("800000");
    // seq printed 6.3 MB with its line endings.
    expect(output.length).toBeLessThan(5_000_000);
  }, 60_000);
});
