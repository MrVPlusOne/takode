import { Hono } from "hono";
import { Readable } from "node:stream";
import { HostExecError } from "../remote-host/host-exec.js";
import type { ExecJob } from "../../shared/host-exec.js";
import { createHostExecRoutes } from "./host-exec.js";
import type { RouteContext } from "./context.js";

const job = (overrides: Partial<ExecJob> = {}): ExecJob => ({
  id: "x-1",
  hostId: "host-1",
  host: "cobalt",
  command: "make",
  cwd: null,
  sessionId: "owner",
  sessionNum: 4,
  questId: "q-9",
  status: "running",
  startedAt: 1,
  endedAt: null,
  exitCode: null,
  signal: null,
  error: null,
  outputBytes: 0,
  ...overrides,
});

/**
 * The HTTP side of `takode exec`: who the caller is decides the record's
 * session and quest, and who may stop a command. The commands
 * themselves are covered by HostExec's tests.
 */
describe("takode exec routes", () => {
  let caller: { id: string; isOrchestrator: boolean };
  let exec: {
    start: ReturnType<typeof vi.fn>;
    get: ReturnType<typeof vi.fn>;
    kill: ReturnType<typeof vi.fn>;
    readLog: ReturnType<typeof vi.fn>;
    wait: ReturnType<typeof vi.fn>;
    slotWait: ReturnType<typeof vi.fn>;
  };
  let app: Hono;
  let injected: Array<{ sessionId: string; text: string; source: unknown }>;

  beforeEach(() => {
    injected = [];
    caller = { id: "owner", isOrchestrator: false };
    exec = {
      start: vi.fn(async () => job()),
      get: vi.fn(() => job()),
      kill: vi.fn(() => job()),
      readLog: vi.fn(async () => ({ stream: Readable.from(["line 1\n", "line 2\n"]), offset: 0, length: 14 })),
      wait: vi.fn(async () => job()),
      slotWait: vi.fn(() => null),
    };
    const ctx = {
      authenticateTakodeCaller: () => ({ callerId: caller.id, caller: { isOrchestrator: caller.isOrchestrator } }),
      launcher: { getSessionNum: () => 4 },
      wsBridge: {
        getSession: () => ({ state: { claimedQuestId: "q-9" } }),
        injectUserMessage: (sessionId: string, text: string, source: unknown) => {
          injected.push({ sessionId, text, source });
          return "sent";
        },
      },
      options: { hostExec: exec },
    } as unknown as RouteContext;
    app = new Hono().route("/api", createHostExecRoutes(ctx));
  });

  const post = (path: string, body?: unknown) =>
    app.request(`/api${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  // A memory limit reaches HostExec in bytes; anything but a positive whole number is refused.
  it("passes a memory limit on and refuses a malformed one", async () => {
    const res = await post("/takode/exec", { host: "cobalt", command: "make", memoryLimitBytes: 2 ** 30 });
    expect(res.status).toBe(201);
    expect(exec.start).toHaveBeenCalledWith(expect.objectContaining({ memoryLimitBytes: 2 ** 30 }));
    for (const memoryLimitBytes of [0, -1, 1.5, "1G"]) {
      const bad = await post("/takode/exec", { host: "cobalt", command: "make", memoryLimitBytes });
      expect(bad.status).toBe(400);
    }
    expect(exec.start).toHaveBeenCalledTimes(1);
  });

  it("starts a command for the calling session with its claimed quest", async () => {
    const res = await post("/takode/exec", { host: "cobalt", command: "make", cwd: "~/repo" });
    expect(res.status).toBe(201);
    expect(exec.start).toHaveBeenCalledWith({
      sessionId: "owner",
      sessionNum: 4,
      questId: "q-9",
      host: "cobalt",
      command: "make",
      pool: null,
      cwd: "~/repo",
      signal: expect.any(AbortSignal),
    });
  });

  // With --pool the machine may be left out (the pool picks it); without a pool it is still required.
  it("passes a pool on and needs a host only without one", async () => {
    const res = await post("/takode/exec", { pool: "lean-checks", command: "make" });
    expect(res.status).toBe(201);
    expect(exec.start).toHaveBeenCalledWith(expect.objectContaining({ host: "", pool: "lean-checks" }));
    const noHost = await post("/takode/exec", { command: "make" });
    expect(noHost.status).toBe(400);
    expect(((await noHost.json()) as { error: string }).error).toBe("host is required");
    expect((await post("/takode/exec", { pool: 3, command: "make" })).status).toBe(400);
    expect(exec.start).toHaveBeenCalledTimes(1);
  });

  // A takode CLI from before --background was removed would return at once and
  // leave the command without a caller, which stops it; it is refused instead.
  it("refuses a background start from an old CLI", async () => {
    const res = await post("/takode/exec", { host: "cobalt", command: "make", background: true });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain("--background was removed");
    expect(exec.start).not.toHaveBeenCalled();
  });

  it("answers a refused start with its status and reason", async () => {
    exec.start.mockRejectedValueOnce(new HostExecError(403, "Running commands on cobalt is turned off"));
    const res = await post("/takode/exec", { host: "cobalt", command: "make" });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Running commands on cobalt is turned off" });
    expect((await post("/takode/exec", { command: "make" })).status).toBe(400);
  });

  // Stopping someone else's command is for its session or a leader only.
  it("lets only the owner or a leader stop a command", async () => {
    caller = { id: "other", isOrchestrator: false };
    expect((await post("/takode/exec/jobs/x-1/kill")).status).toBe(403);
    expect(exec.kill).not.toHaveBeenCalled();

    caller = { id: "leader", isOrchestrator: true };
    expect((await post("/takode/exec/jobs/x-1/kill")).status).toBe(200);
    expect(exec.kill).toHaveBeenCalledWith("x-1");

    caller = { id: "owner", isOrchestrator: false };
    expect((await post("/takode/exec/jobs/x-1/kill")).status).toBe(200);

    exec.get.mockReturnValueOnce(null);
    expect((await post("/takode/exec/jobs/x-9/kill")).status).toBe(404);
  });

  // A command waiting for a pool slot tells its caller where it stands, for the
  // CLI's periodic "still waiting" notes; the caller's own session is marked.
  it("adds where a waiting command stands to its record", async () => {
    exec.wait.mockResolvedValue(job({ status: "queued", pool: "checks" }));
    exec.slotWait.mockImplementation(
      (_id: string, label: (sessionId: string) => string) =>
        `checks@cobalt: place 1 in line, 1/1 slots held by ${label("owner")}`,
    );
    const body = await (await app.request("/api/takode/exec/jobs/x-1?wait=1")).json();
    expect(body).toMatchObject({
      job: { status: "queued" },
      slotWait: "checks@cobalt: place 1 in line, 1/1 slots held by #4 (yours)",
    });
    exec.wait.mockResolvedValue(job());
    exec.slotWait.mockReturnValue(null);
    expect(await (await app.request("/api/takode/exec/jobs/x-1")).json()).not.toHaveProperty("slotWait");
  });

  // `takode exec logs` streams the whole log as text, or a line or byte range.
  it("streams a command's log, whole or as a range", async () => {
    const res = await app.request("/api/takode/exec/jobs/x-1/log?lines=200-400");
    expect(await res.text()).toBe("line 1\nline 2\n");
    expect(exec.readLog).toHaveBeenCalledWith("x-1", { lines: [200, 400] });
    await app.request("/api/takode/exec/jobs/x-1/log?bytes=7");
    expect(exec.readLog).toHaveBeenLastCalledWith("x-1", { bytes: [7, 7] });
    expect((await app.request("/api/takode/exec/jobs/x-1/log?lines=9-3")).status).toBe(400);
    expect((await app.request("/api/takode/exec/jobs/x-1/log?bytes=abc")).status).toBe(400);
  });

  // A command past its notify-after limit wakes the session that ran it. One
  // run here (takode run) always does; a takode exec command only while it is
  // still the caller's and still going, so a notice racing its end is dropped.
  it("wakes the caller about a command running past its notify-after limit", async () => {
    const overrun = { command: "make bench", ranMs: 600_000, notifyAfterMs: 600_000 };
    expect(await (await post("/takode/command-overrun", overrun)).json()).toEqual({ sent: true });
    expect(injected).toHaveLength(1);
    expect(injected[0]).toMatchObject({ sessionId: "owner", source: { sessionId: "command-overrun" } });
    expect(injected[0]!.text).toContain("$ make bench");

    await post("/takode/command-overrun", { ...overrun, jobId: "x-1" });
    expect(injected[1]!.text).toContain("x-1 on cobalt");
    expect(injected[1]!.text).toContain("takode exec logs x-1");

    exec.get.mockReturnValueOnce(job({ status: "queued", pool: "builds" }));
    await post("/takode/command-overrun", { ...overrun, jobId: "x-1" });
    expect(injected[2]!.text).toContain("waiting for a slot of builds");

    exec.get.mockReturnValueOnce(job({ status: "exited", exitCode: 0, endedAt: 2 }));
    expect(await (await post("/takode/command-overrun", { ...overrun, jobId: "x-1" })).json()).toEqual({
      sent: false,
    });
    exec.get.mockReturnValueOnce(job({ sessionId: "someone-else" }));
    expect((await post("/takode/command-overrun", { ...overrun, jobId: "x-1" })).status).toBe(404);
    expect((await post("/takode/command-overrun", { ...overrun, ranMs: 0 })).status).toBe(400);
    expect(injected).toHaveLength(3);
  });
});
