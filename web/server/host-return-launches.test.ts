import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostReturnLaunches } from "./host-return-launches.js";
import { RelaunchQueue } from "./relaunch-queue.js";
import { HostAgent } from "./remote-host/host-agent.js";
import { HostLinkManager } from "./remote-host/host-link-manager.js";
import type { SdkSessionInfo } from "./session-info.js";
import { FakeHostLink } from "./test-fixtures/fake-host-link.js";

// A session on another machine that got input while the machine was away: its
// launch must wait for the machine and then happen by itself. The launcher and
// the bridge are stand-ins; the queue is the server's own.

const HOST = "host-1";

describe("HostReturnLaunches", () => {
  /** Why the host cannot start processes, or null. */
  let blocker: string | null;
  let info: Partial<SdkSessionInfo> & { sessionId: string };
  let session: any;
  let attached: boolean;
  let running: Set<string>;
  let launch: ReturnType<typeof vi.fn<(sessionId: string) => Promise<{ ok: boolean; error?: string }>>>;
  let failures: string[];
  let queue: RelaunchQueue;
  let launches: HostReturnLaunches;

  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    blocker = null;
    info = { sessionId: "s1", hostId: HOST };
    session = {
      id: "s1",
      state: {},
      isGenerating: false,
      pendingMessages: [],
      pendingCodexInputs: [],
      pendingCodexTurns: [],
    };
    attached = false;
    running = new Set();
    failures = [];
    launch = vi.fn(async () => {
      attached = true;
      session.pendingMessages = [];
      return { ok: true };
    });
    setUp((hostId) => (hostId === HOST ? blocker : null));
  });

  afterEach(() => vi.restoreAllMocks());

  function setUp(startBlocker: (hostId: string) => string | null) {
    queue = new RelaunchQueue((sessionId) => launches.relaunch(sessionId), 20);
    launches = new HostReturnLaunches({
      sessions: () => [info as SdkSessionInfo],
      session: () => info as SdkSessionInfo,
      bridgeSession: () => session,
      isBackendAttached: () => attached,
      startBlocker,
      hasProcess: (_hostId, procId) => running.has(procId),
      launch,
      requestRelaunch: (sessionId) => queue.request(sessionId),
      failed: (_sessionId, message) => failures.push(message),
    });
  }

  const goOffline = () => {
    blocker = "is offline";
    launches.hostChanged({ hostId: HOST, online: false });
  };
  const comeBack = () => {
    blocker = null;
    launches.hostChanged({ hostId: HOST, online: true });
  };

  it("holds the launch while the machine is away and starts the session once it is back", async () => {
    goOffline();
    session.pendingMessages = ["{}"];
    queue.request("s1", { trailing: false });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(launch).not.toHaveBeenCalled();
    // Waiting is not a failure: a Codex session has only a few automatic attempts.
    expect(failures).toEqual([]);

    // Connected, but about to restart for an update.
    blocker = "is restarting for a Takode update";
    launches.hostChanged({ hostId: HOST, online: true });
    expect(launch).not.toHaveBeenCalled();

    comeBack();
    // The request just before is still cooling down in the queue.
    await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    // Later reports about the machine start nothing twice.
    launches.hostChanged({ hostId: HOST, online: true });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(launch).toHaveBeenCalledTimes(1);
  });

  it("starts the session when the machine dropped off and came back while it was being launched", async () => {
    session.pendingMessages = ["{}"];
    launch.mockImplementationOnce(async () => {
      goOffline();
      comeBack();
      return { ok: false, error: "Could not prepare the working directory: Host host-1 is offline" };
    });
    queue.request("s1", { trailing: false });
    await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(2));
    expect(failures).toEqual([]);
  });

  it("reports a launch that failed for a reason of its own, once", async () => {
    session.pendingMessages = ["{}"];
    launch.mockResolvedValue({ ok: false, error: "The folder is gone" });
    queue.request("s1", { trailing: false });
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(launch).toHaveBeenCalledTimes(1);
    expect(failures).toEqual(["The folder is gone"]);
  });

  it.each([
    ["has nothing waiting", () => {}],
    ["is archived", () => Object.assign(info, { archived: true })],
    ["was stopped as idle", () => Object.assign(info, { killedByIdleManager: true })],
    ["is paused", () => Object.assign(session.state, { pause: { pausedAt: 1, queuedMessages: [] } })],
    ["waits for a manual Resume", () => Object.assign(session.state, { backend_state: "recovery_suppressed" })],
    ["has a backend", () => void (attached = true)],
    // It gets the input itself, or is taken over after a server restart.
    ["still has its process on the machine", () => void (Object.assign(info, { hostProcId: "p1" }), running.add("p1"))],
  ])("leaves a session alone that %s", async (reason, arrange) => {
    if (reason !== "has nothing waiting") session.pendingMessages = ["{}"];
    arrange();
    goOffline();
    comeBack();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(launch).not.toHaveBeenCalled();
  });

  it("starts a Codex session with unfinished turns, also when a server restart lost the request", () => {
    session.pendingCodexTurns = [{ status: "queued" }];
    launches.hostChanged({ hostId: HOST, online: true });
    expect(launch).toHaveBeenCalledTimes(1);
  });

  // The stuck case of December 22: the restarted node says hello, the process
  // of the old one counts as ended before the machine counts as online, and the
  // notice about its background tasks asks for a launch at that very moment.
  it("starts a session whose process a restarted node turns out to have lost", async () => {
    const manager = new HostLinkManager({ build: null });
    const proc = manager.adopt(HOST, "old-process");
    info.hostProcId = "old-process";
    launch.mockImplementation(async () => {
      if (manager.startBlocker(HOST)) return { ok: false, error: `Host ${HOST} is offline` };
      attached = true;
      return { ok: true };
    });
    setUp((hostId) => manager.startBlocker(hostId));
    let onlineWhenItEnded: boolean | null = null;
    proc.once("exit", () => {
      onlineWhenItEnded = manager.status(HOST).online;
      session.pendingMessages = ["{}"];
      queue.request("s1", { trailing: false });
    });
    manager.onStatusChange((status) => launches.hostChanged(status));

    const agent = new HostAgent({
      coordinatorUrl: "http://127.0.0.1:3456",
      token: "token",
      apiProxyPort: 45_678,
      log: () => {},
      connect: () => new FakeHostLink(manager, HOST).agentSide,
    });
    agent.start();
    try {
      await vi.waitFor(() => expect(attached).toBe(true));
      expect(onlineWhenItEnded).toBe(false);
      expect(launch).toHaveBeenCalledTimes(1);
      expect(failures).toEqual([]);
    } finally {
      agent.stop();
    }
  });
});
