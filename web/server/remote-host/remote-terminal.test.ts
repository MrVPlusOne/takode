import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { coreActionLatency } from "../core-action-latency.js";
import { TerminalManager } from "../terminal-manager.js";
import { FakeHostLink } from "../test-fixtures/fake-host-link.js";
import { HostAgent } from "./host-agent.js";
import { HostLinkManager } from "./host-link-manager.js";
import { configureRemoteMachines } from "./session-machine.js";

const MB = 1024 * 1024;

async function waitFor(condition: () => boolean, timeoutMs = 10_000): Promise<void> {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > timeoutMs) throw new Error("Timed out waiting for condition");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** A browser terminal socket that records what the server sends it. */
function fakeBrowserSocket(from: number | null = null) {
  let output = "";
  const messages: Array<Record<string, unknown>> = [];
  const ws = {
    data: { client: "page", from, takesOver: false },
    close: () => {},
    sendBinary: (chunk: Uint8Array) => {
      output += new TextDecoder().decode(chunk);
    },
    send: (message: string) => messages.push(JSON.parse(message)),
  };
  return { ws: ws as any, output: () => output, messages };
}

// A session on a remote host gets its terminal on that host: the coordinator's
// terminal manager drives a real pseudo-terminal shell that `takode node` runs,
// over the same reliable link that carries the session's processes.
describe("terminals on a remote host", () => {
  const hostId = "host-1";
  let links: HostLinkManager;
  let agent: HostAgent;
  let cwd: string;
  let link: FakeHostLink;
  let memoryFull: boolean;

  beforeEach(async () => {
    // A plain shell keeps the test independent of the user's login profile.
    vi.stubEnv("SHELL", "/bin/sh");
    cwd = await mkdtemp(join(tmpdir(), "remote-terminal-"));
    links = new HostLinkManager();
    configureRemoteMachines(links);
    memoryFull = false;
    agent = new HostAgent({
      guardMemory: {
        readMemory: async () => (memoryFull ? { usedBytes: 950 * MB, limitBytes: 1000 * MB } : null),
      },
      coordinatorUrl: "http://coordinator.test",
      token: "token",
      apiProxyPort: 45_678,
      log: () => {},
      reconnectDelayMs: 10,
      connect: () => {
        link = new FakeHostLink(links, hostId);
        return link.agentSide;
      },
    });
    agent.start();
    await waitFor(() => links.status(hostId).online);
  });

  afterEach(async () => {
    agent.stop();
    configureRemoteMachines(null);
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await rm(cwd, { recursive: true, force: true });
  });

  it("runs the shell on the host and relays input, output, resize and exit", async () => {
    const record = vi.spyOn(coreActionLatency, "record");
    const terminals = new TerminalManager();
    const browser = fakeBrowserSocket();
    const terminalId = terminals.spawn("session-a", cwd, 80, 24, hostId);
    terminals.addBrowserSocket(terminalId, browser.ws);

    // The arithmetic result appears only if the host's shell ran the command, not as its echo.
    terminals.handleBrowserMessage(terminalId, browser.ws, JSON.stringify({ type: "input", data: "echo $((40+2))\n" }));
    await waitFor(() => browser.output().includes("42"));

    // Resizing reaches the host's pseudo-terminal.
    terminals.handleBrowserMessage(terminalId, browser.ws, JSON.stringify({ type: "resize", cols: 100, rows: 30 }));
    terminals.handleBrowserMessage(terminalId, browser.ws, JSON.stringify({ type: "input", data: "stty size\n" }));
    await waitFor(() => browser.output().includes("30 100"));

    terminals.handleBrowserMessage(terminalId, browser.ws, JSON.stringify({ type: "input", data: "exit 3\n" }));
    await waitFor(() => browser.messages.some((message) => message.type === "exit"));
    expect(browser.messages.at(-1)).toEqual({ type: "exit", exitCode: 3 });
    expect(terminals.getInfo("session-a")).toBeNull();
    expect(links.status(hostId).processes).toBe(0);

    // The cross-machine hops are visible in `takode latency`.
    const actions = record.mock.calls.map(([action]) => action);
    expect(actions).toContain("host-terminal start");
    expect(actions).toContain("host-terminal echo");
  });

  // The command waiting in it is why the user keeps a terminal: signing in with a pasted address.
  it("says while a command runs, and the next server takes the shell over with its screen", async () => {
    const store = join(cwd, "terminals", "server.json");
    const terminals = new TerminalManager();
    await terminals.restore(store);
    const browser = fakeBrowserSocket();
    const id = terminals.spawn("window:main", cwd, 80, 24, hostId);
    terminals.addBrowserSocket(id, browser.ws);
    const type = (manager: TerminalManager, socket: typeof browser, data: string) =>
      manager.handleBrowserMessage(id, socket.ws, JSON.stringify({ type: "input", data }));
    type(terminals, browser, `sh -c 'printf "Paste it: "; read X; echo got-$X'\r`);
    await waitFor(() => browser.messages.at(-1)?.busy === true);
    const shown = () => Buffer.byteLength(browser.output());

    // An orderly restart: a new coordinator, which the host's node connects to again.
    await terminals.flush();
    expect(((await stat(store)).mode & 0o777).toString(8)).toBe("600");
    const previous = link;
    links = new HostLinkManager();
    configureRemoteMachines(links);
    const next = new TerminalManager();
    await next.restore(store);
    // The output is kept only from one server to the next.
    await next.flush();
    expect(next.getInfo("window:main")).toEqual({ id, cwd, hostId });
    previous.drop();
    await waitFor(() => links.status(hostId).online);

    const again = fakeBrowserSocket(shown());
    next.addBrowserSocket(id, again.ws);
    expect(again.messages[0]).toMatchObject({ type: "attached", reset: false, offset: shown() });
    type(next, again, "address\r");
    await waitFor(() => again.output().includes("got-address"));
    // Nothing the page already showed came again.
    expect(again.output()).not.toContain("Paste it");
    const reloaded = fakeBrowserSocket();
    next.addBrowserSocket(id, reloaded.ws);
    expect(reloaded.output()).toContain("Paste it: ");
    expect(reloaded.output()).toContain("got-address");
    // Back at the prompt: nothing to warn about any more.
    await waitFor(() => reloaded.messages.at(-1)?.busy === false);
    next.kill("window:main");
  });

  // Linux only: the guard reads /proc, and other systems have no OOM scores.
  it.runIf(process.platform === "linux")(
    "kills a command that fills the memory, says why in the terminal and keeps the shell",
    async () => {
      const terminals = new TerminalManager();
      const browser = fakeBrowserSocket();
      const id = terminals.spawn("window:main", cwd, 80, 24, hostId);
      terminals.addBrowserSocket(id, browser.ws);
      const type = (data: string) =>
        terminals.handleBrowserMessage(id, browser.ws, JSON.stringify({ type: "input", data }));

      // What the shell starts is what the kernel would kill first, before the server and node.
      type("echo score-$(cat /proc/self/oom_score_adj)\r");
      await waitFor(() => browser.output().includes("score-1000"));

      // 200 MB of the 1000 MB limit, held until it is killed.
      await writeFile(
        join(cwd, "hog.js"),
        "globalThis.held = Buffer.alloc(200 * 1024 * 1024, 1); setInterval(() => {}, 1e6); console.log('filled');",
      );
      type(`${process.execPath} hog.js\r`);
      await waitFor(() => browser.output().includes("filled"));
      memoryFull = true;
      await waitFor(() => browser.output().includes("nearly out of memory (950 MB of 1000 MB in use)"));
      memoryFull = false;

      type("echo still-$((40+3))\r");
      await waitFor(() => browser.output().includes("still-43"));
      expect(terminals.getInfo("window:main")?.id).toBe(id);
      terminals.kill("window:main");
    },
    20_000,
  );

  it("shows why the shell could not start on the host", async () => {
    const terminals = new TerminalManager();
    const browser = fakeBrowserSocket();
    const terminalId = terminals.spawn("session-a", join(cwd, "missing"), 80, 24, hostId);
    terminals.addBrowserSocket(terminalId, browser.ws);

    await waitFor(() => browser.messages.some((message) => message.type === "exit"));
    expect(browser.output()).toContain("Cannot open a terminal");
    expect(browser.messages.at(-1)).toEqual({ type: "exit", exitCode: 0 });
  });
});
