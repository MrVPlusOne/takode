import { describe, it, expect, vi, beforeEach } from "vitest";
import { IdleManager, MIN_IDLE_MS } from "./idle-manager.js";
import type { CliLauncher } from "./cli-launcher.js";
import type { WsBridge } from "./ws-bridge.js";
import type { SdkSessionInfo } from "./cli-launcher.js";

function makeSession(id: string, overrides: Partial<SdkSessionInfo> = {}): SdkSessionInfo {
  return {
    sessionId: id,
    state: "running",
    cwd: "/tmp",
    createdAt: Date.now() - MIN_IDLE_MS - 60_000,
    lastActivityAt: Date.now() - MIN_IDLE_MS - 60_000,
    ...overrides,
  };
}

function createMocks(sessions: SdkSessionInfo[], busyIds: Set<string> = new Set(), maxKeepAlive = 3) {
  const launcher = {
    listSessions: vi.fn(() => sessions),
    kill: vi.fn().mockResolvedValue(true),
  } as unknown as CliLauncher;

  const wsBridge = {
    isSessionBusy: vi.fn((id: string) => busyIds.has(id)),
    killSession: vi.fn().mockResolvedValue(true),
  } as unknown as WsBridge;

  const limitFor = () => maxKeepAlive;

  return { launcher, wsBridge, limitFor };
}

describe("IdleManager", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("does nothing when maxKeepAlive is 0 (disabled)", async () => {
    const sessions = [makeSession("s1"), makeSession("s2"), makeSession("s3"), makeSession("s4")];
    const { launcher, wsBridge, limitFor } = createMocks(sessions, new Set(), 0);
    const mgr = new IdleManager(launcher, wsBridge, limitFor, async () => false);

    const killed = await mgr.sweep();
    expect(killed).toBe(0);
    expect(wsBridge.killSession).not.toHaveBeenCalled();
  });

  it("does nothing when alive count is within limit", async () => {
    const sessions = [makeSession("s1"), makeSession("s2")];
    const { launcher, wsBridge, limitFor } = createMocks(sessions, new Set(), 3);
    const mgr = new IdleManager(launcher, wsBridge, limitFor, async () => false);

    const killed = await mgr.sweep();
    expect(killed).toBe(0);
    expect(wsBridge.killSession).not.toHaveBeenCalled();
  });

  it("kills oldest idle sessions when exceeding maxKeepAlive", async () => {
    const now = Date.now() - MIN_IDLE_MS;
    const sessions = [
      makeSession("s1", { lastActivityAt: now - 3000 }), // oldest
      makeSession("s2", { lastActivityAt: now - 2000 }),
      makeSession("s3", { lastActivityAt: now - 1000 }), // most recent
    ];
    const { launcher, wsBridge, limitFor } = createMocks(sessions, new Set(), 2);
    const mgr = new IdleManager(launcher, wsBridge, limitFor, async () => false);

    const killed = await mgr.sweep();
    expect(killed).toBe(1);
    expect(wsBridge.killSession).toHaveBeenCalledWith("s1"); // oldest killed
    expect(wsBridge.killSession).not.toHaveBeenCalledWith("s3"); // most recent kept
  });

  it("leaves sessions alone that were active in the last minutes, even over the limit", async () => {
    // With most sessions busy, the only idle ones may have been active a second ago, and one was
    // stopped just as it was about to go on with the result of its background command.
    const now = Date.now();
    const sessions = [
      makeSession("just-active", { lastActivityAt: now - 1000 }),
      makeSession("minutes-ago", { lastActivityAt: now - MIN_IDLE_MS + 60_000 }),
      makeSession("long-idle", { lastActivityAt: now - MIN_IDLE_MS - 60_000 }),
      makeSession("busy"),
    ];
    const { launcher, wsBridge, limitFor } = createMocks(sessions, new Set(["busy"]), 1);
    const mgr = new IdleManager(launcher, wsBridge, limitFor, async () => false);

    expect(await mgr.sweep()).toBe(1);
    expect(wsBridge.killSession).toHaveBeenCalledTimes(1);
    expect(wsBridge.killSession).toHaveBeenCalledWith("long-idle");
  });

  it("never kills busy sessions", async () => {
    const now = Date.now() - MIN_IDLE_MS;
    const sessions = [
      makeSession("s1", { lastActivityAt: now - 3000 }), // oldest, but busy
      makeSession("s2", { lastActivityAt: now - 2000 }),
      makeSession("s3", { lastActivityAt: now - 1000 }),
    ];
    // s1 is busy — should be skipped
    const { launcher, wsBridge, limitFor } = createMocks(sessions, new Set(["s1"]), 2);
    const mgr = new IdleManager(launcher, wsBridge, limitFor, async () => false);

    const killed = await mgr.sweep();
    // s1 is busy so can't be killed; s2 is next oldest
    expect(killed).toBe(1);
    expect(wsBridge.killSession).toHaveBeenCalledWith("s2");
    expect(wsBridge.killSession).not.toHaveBeenCalledWith("s1");
  });

  // Agents are told to end their turn while a long command runs in the background, so the session
  // looks idle; stopping it killed the command (a 20-minute test run, twice in three minutes).
  it("keeps idle sessions with background work, even when the machine then stays over its limit", async () => {
    const now = Date.now() - MIN_IDLE_MS;
    const sessions = [
      makeSession("waiting-1", { lastActivityAt: now - 4000 }),
      makeSession("waiting-2", { lastActivityAt: now - 3000 }),
      makeSession("idle", { lastActivityAt: now - 2000 }),
      makeSession("recent", { lastActivityAt: now - 1000 }),
    ];
    const working = new Set(["waiting-1", "waiting-2", "recent"]);
    const { launcher, wsBridge, limitFor } = createMocks(sessions, new Set(), 1);
    const mgr = new IdleManager(launcher, wsBridge, limitFor, async (s) => working.has(s.sessionId));

    expect(await mgr.sweep()).toBe(1);
    expect(vi.mocked(wsBridge.killSession).mock.calls).toEqual([["idle"]]);
  });

  it("leaves a session alone that got a message while its background work was looked up", async () => {
    const busy = new Set<string>();
    const { launcher, wsBridge, limitFor } = createMocks([makeSession("s1"), makeSession("s2")], busy, 1);
    const mgr = new IdleManager(launcher, wsBridge, limitFor, async (s) => {
      busy.add(s.sessionId);
      return false;
    });
    expect(await mgr.sweep()).toBe(0);
    expect(wsBridge.killSession).not.toHaveBeenCalled();
  });

  it("skips exited sessions when counting alive", async () => {
    const sessions = [makeSession("s1", { state: "exited" }), makeSession("s2"), makeSession("s3")];
    // Only s2 and s3 are alive — within limit of 2
    const { launcher, wsBridge, limitFor } = createMocks(sessions, new Set(), 2);
    const mgr = new IdleManager(launcher, wsBridge, limitFor, async () => false);

    const killed = await mgr.sweep();
    expect(killed).toBe(0);
  });

  it("skips archived sessions when counting alive", async () => {
    const sessions = [makeSession("s1", { archived: true }), makeSession("s2"), makeSession("s3")];
    const { launcher, wsBridge, limitFor } = createMocks(sessions, new Set(), 2);
    const mgr = new IdleManager(launcher, wsBridge, limitFor, async () => false);

    const killed = await mgr.sweep();
    expect(killed).toBe(0);
  });

  it("falls back to createdAt when lastActivityAt is missing", async () => {
    const now = Date.now() - MIN_IDLE_MS;
    const sessions = [
      makeSession("s1", { lastActivityAt: undefined, createdAt: now - 5000 }), // oldest by createdAt
      makeSession("s2", { lastActivityAt: now - 1000 }),
      makeSession("s3", { lastActivityAt: now }),
    ];
    const { launcher, wsBridge, limitFor } = createMocks(sessions, new Set(), 2);
    const mgr = new IdleManager(launcher, wsBridge, limitFor, async () => false);

    const killed = await mgr.sweep();
    expect(killed).toBe(1);
    expect(wsBridge.killSession).toHaveBeenCalledWith("s1");
  });

  it("kills multiple sessions if needed to meet the limit", async () => {
    const now = Date.now() - MIN_IDLE_MS;
    const sessions = [
      makeSession("s1", { lastActivityAt: now - 4000 }),
      makeSession("s2", { lastActivityAt: now - 3000 }),
      makeSession("s3", { lastActivityAt: now - 2000 }),
      makeSession("s4", { lastActivityAt: now - 1000 }),
      makeSession("s5", { lastActivityAt: now }),
    ];
    const { launcher, wsBridge, limitFor } = createMocks(sessions, new Set(), 2);
    const mgr = new IdleManager(launcher, wsBridge, limitFor, async () => false);

    const killed = await mgr.sweep();
    expect(killed).toBe(3);
    expect(wsBridge.killSession).toHaveBeenCalledWith("s1");
    expect(wsBridge.killSession).toHaveBeenCalledWith("s2");
    expect(wsBridge.killSession).toHaveBeenCalledWith("s3");
    expect(wsBridge.killSession).not.toHaveBeenCalledWith("s4");
    expect(wsBridge.killSession).not.toHaveBeenCalledWith("s5");
  });

  it("cannot kill enough if too many are busy — kills what it can", async () => {
    const now = Date.now() - MIN_IDLE_MS;
    const sessions = [
      makeSession("s1", { lastActivityAt: now - 3000 }), // busy
      makeSession("s2", { lastActivityAt: now - 2000 }), // busy
      makeSession("s3", { lastActivityAt: now - 1000 }), // killable
    ];
    // Need to kill 1 to reach limit of 2, but s1 and s2 are busy — s3 is newest but killable
    const { launcher, wsBridge, limitFor } = createMocks(sessions, new Set(["s1", "s2"]), 2);
    const mgr = new IdleManager(launcher, wsBridge, limitFor, async () => false);

    const killed = await mgr.sweep();
    expect(killed).toBe(1);
    expect(wsBridge.killSession).toHaveBeenCalledWith("s3");
  });

  it("sets killedByIdleManager flag on sessions before killing", async () => {
    // The idle manager should mark sessions with killedByIdleManager=true before
    // calling killSession(), so ws-bridge can broadcast the reason to browsers.
    const now = Date.now() - MIN_IDLE_MS;
    const sessions = [
      makeSession("s1", { lastActivityAt: now - 3000 }),
      makeSession("s2", { lastActivityAt: now - 2000 }),
      makeSession("s3", { lastActivityAt: now - 1000 }),
    ];
    const { launcher, wsBridge, limitFor } = createMocks(sessions, new Set(), 2);
    const mgr = new IdleManager(launcher, wsBridge, limitFor, async () => false);

    await mgr.sweep();
    // s1 is the oldest and should be killed — verify flag was set
    expect(sessions[0].killedByIdleManager).toBe(true);
    // s2 and s3 should NOT have the flag
    expect(sessions[1].killedByIdleManager).toBeUndefined();
    expect(sessions[2].killedByIdleManager).toBeUndefined();
  });

  it("only counts successful kills (failed kills are not counted)", async () => {
    // Regression: the old idle manager counted kills unconditionally, so a
    // failed kill (e.g., SDK session with no subprocess) would still be
    // "counted" but the session would stay alive — causing an infinite loop.
    const now = Date.now() - MIN_IDLE_MS;
    const sessions = [
      makeSession("s1", { lastActivityAt: now - 3000 }),
      makeSession("s2", { lastActivityAt: now - 2000 }),
      makeSession("s3", { lastActivityAt: now - 1000 }),
    ];
    const { launcher, wsBridge, limitFor } = createMocks(sessions, new Set(), 2);
    // killSession returns false for s1 (simulating SDK session kill failure)
    (wsBridge.killSession as ReturnType<typeof vi.fn>).mockImplementation((id: string) => Promise.resolve(id !== "s1"));
    const mgr = new IdleManager(launcher, wsBridge, limitFor, async () => false);

    const killed = await mgr.sweep();
    // s1 failed to kill, s2 succeeded — only 1 actual kill
    // (the idle manager tried both since toKill=1 but s1 failed)
    // Actually toKill = 3-2 = 1, so it only tries s1 (oldest), which fails
    expect(killed).toBe(0);
    expect(wsBridge.killSession).toHaveBeenCalledWith("s1");
    expect(wsBridge.killSession).toHaveBeenCalledTimes(1);
  });

  it("enforces each machine's own limit on that machine's sessions only", async () => {
    // Every machine counts its own live sessions against its own limit. The laptop is over
    // its limit of 1, so its longest-idle session stops; this machine's three sessions are
    // within its limit of 5 and stay, even though they are older and the total is over both.
    const now = Date.now() - MIN_IDLE_MS;
    const sessions = [
      makeSession("here-1", { lastActivityAt: now - 900_000 }),
      makeSession("here-2", { lastActivityAt: now - 800_000 }),
      makeSession("here-3", { lastActivityAt: now - 700_000 }),
      makeSession("laptop-old", { hostId: "laptop", lastActivityAt: now - 500_000 }),
      makeSession("laptop-new", { hostId: "laptop", lastActivityAt: now - 10_000 }),
    ];
    const { launcher, wsBridge } = createMocks(sessions);
    const limits: Record<string, number> = { local: 5, laptop: 1 };
    const mgr = new IdleManager(
      launcher,
      wsBridge,
      (machineId) => limits[machineId] ?? 0,
      async () => false,
    );

    const killed = await mgr.sweep();
    expect(killed).toBe(1);
    expect(wsBridge.killSession).toHaveBeenCalledTimes(1);
    expect(wsBridge.killSession).toHaveBeenCalledWith("laptop-old");
  });

  it("start/stop controls the interval timer", async () => {
    vi.useFakeTimers();
    const sessions = [makeSession("s1"), makeSession("s2"), makeSession("s3"), makeSession("s4")];
    const { launcher, wsBridge, limitFor } = createMocks(sessions, new Set(), 2);
    const mgr = new IdleManager(launcher, wsBridge, limitFor, async () => false);

    mgr.start(1000);
    expect(wsBridge.killSession).not.toHaveBeenCalled();

    // sweep is async but fire-and-forget from the interval
    await vi.advanceTimersByTimeAsync(1000);
    expect(wsBridge.killSession).toHaveBeenCalled();

    mgr.stop();
    vi.clearAllMocks();
    await vi.advanceTimersByTimeAsync(2000);
    expect(wsBridge.killSession).not.toHaveBeenCalled();

    vi.useRealTimers();
  });
});
