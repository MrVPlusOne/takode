import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type DiskSpace, DiskSpaceWatch, type LeaderActivity, leadersActiveOn } from "./disk-space-watch.js";
import type { SdkSessionInfo } from "./session-info.js";

const GB = 2 ** 30;
const HOUR = 3_600_000;

/**
 * One machine's disk filled from 46% to 95% in two days before anyone looked.
 * These tests pin down when a leader and the phone hear of it, and that nobody
 * hears it over and over.
 */
describe("DiskSpaceWatch", () => {
  let dir: string;
  let now: number;
  let disks: Record<string, DiskSpace | null>;
  let leaders: LeaderActivity[];
  let quiet: boolean;
  const told = vi.fn((_sessionId: string, _message: string) => {});
  const rang = vi.fn((_alert: { title: string; body: string; path: string }) => {});

  const createWatch = () =>
    new DiskSpaceWatch({
      machines: async () => Object.keys(disks),
      machineName: (hostId) => `${hostId}-name`,
      readSpace: async (hostId) => {
        if (!disks[hostId]) throw new Error("offline");
        return disks[hostId];
      },
      readGrowth: async () => [{ folder: "~/film/cuts", bytes: 40 * GB }],
      leaders: () => leaders,
      tellLeader: told,
      ringPhone: rang,
      maySound: () => !quiet,
      filePath: join(dir, "warnings.json"),
      now: () => now,
    });
  const free = (freeGb: number, totalGb = 1000) => ({ totalBytes: totalGb * GB, freeBytes: freeGb * GB });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "disk-space-watch-"));
    now = Date.parse("2026-12-25T10:00:00Z");
    disks = {};
    leaders = [
      { sessionId: "film-leader", sessionNum: 12, sessions: 30 },
      { sessionId: "other-leader", sessionNum: 7, sessions: 4 },
    ];
    quiet = false;
    told.mockClear();
    rang.mockClear();
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  it("tells the busiest leader once below 20% free, and rings the phone only below 10%", async () => {
    const watch = createWatch();
    disks.local = free(210);
    await watch.check();
    expect(told).not.toHaveBeenCalled();

    disks.local = free(190);
    await watch.check();
    await watch.check();
    expect(told).toHaveBeenCalledTimes(1);
    const [sessionId, message] = told.mock.calls[0]!;
    expect(sessionId).toBe("film-leader");
    expect(message).toContain("`local-name`: 190 of 1000 GB left (81% full)");
    expect(message).toContain("40.0 GB `~/film/cuts`");
    expect(message).toContain("#7 (4)");
    expect(rang).not.toHaveBeenCalled();

    disks.local = free(90);
    await watch.check();
    await watch.check();
    expect(told).toHaveBeenCalledTimes(2);
    expect(rang).toHaveBeenCalledTimes(1);
    expect(rang.mock.calls[0]![0].path).toBe("/#/session/film-leader");
  });

  it("warns early when the pace of the last hours fills the disk within a day", async () => {
    // 20 GB an hour with 400 GB left: full in 20 h. An hour of it is not a pace yet.
    const watch = createWatch();
    for (const [hour, freeGb] of [
      [0, 480],
      [1, 460],
      [4, 400],
    ] as const) {
      expect(told).not.toHaveBeenCalled();
      now = Date.parse("2026-12-25T10:00:00Z") + hour * HOUR;
      disks.local = free(freeGb);
      await watch.check();
    }
    expect(told.mock.calls[0]![1]).toContain("full in about 20 h");
    expect(rang).not.toHaveBeenCalled();
  });

  it("does not call a huge disk low by its share alone, and skips a machine it can't ask", async () => {
    disks = { big: free(700, 7000), away: null };
    await createWatch().check();
    expect(told).not.toHaveBeenCalled();
    disks.big = free(150, 7000);
    await createWatch().check();
    expect(told).toHaveBeenCalledTimes(1);
  });

  it("rings after quiet mode ends if the disk is still that full", async () => {
    const watch = createWatch();
    quiet = true;
    disks.local = free(50);
    await watch.check();
    expect(told).toHaveBeenCalledTimes(1);
    expect(rang).not.toHaveBeenCalled();
    quiet = false;
    await watch.check();
    expect(rang).toHaveBeenCalledTimes(1);
    expect(told).toHaveBeenCalledTimes(1);
  });

  it("rings the phone at the first warning when there is no leader", async () => {
    leaders = [];
    disks.local = free(190);
    await createWatch().check();
    expect(told).not.toHaveBeenCalled();
    expect(rang).toHaveBeenCalledTimes(1);
  });

  it("does not repeat a warning after a restart, but warns again once the disk recovered for half a day", async () => {
    disks.local = free(190);
    await createWatch().check();
    await createWatch().check();
    expect(told).toHaveBeenCalledTimes(1);

    // Hovering around the limit is not news.
    const watch = createWatch();
    now += HOUR;
    disks.local = free(205);
    await watch.check();
    disks.local = free(195);
    await watch.check();
    expect(told).toHaveBeenCalledTimes(1);

    now += 12 * HOUR;
    disks.local = free(500);
    await watch.check();
    disks.local = free(190);
    await watch.check();
    expect(told).toHaveBeenCalledTimes(2);
  });
});

describe("leadersActiveOn", () => {
  const now = Date.parse("2026-12-25T10:00:00Z");
  const session = (sessionId: string, extra: Partial<SdkSessionInfo>) =>
    ({
      sessionId,
      state: "connected",
      cwd: "/w",
      createdAt: 0,
      lastActivityAt: now - HOUR,
      ...extra,
    }) as SdkSessionInfo;

  it("counts a machine's recent sessions for the leader behind them, batch items and archived ones included", () => {
    const sessions = [
      session("film", { isOrchestrator: true, hostId: "away" }),
      session("course", { isOrchestrator: true, hostId: "away" }),
      session("worker", { herdedBy: "film" }),
      session("item", { archived: true, batchItem: { ownerSessionId: "worker" } as SdkSessionInfo["batchItem"] }),
      session("course-worker", { herdedBy: "course" }),
      session("old", { herdedBy: "course", lastActivityAt: now - 48 * HOUR }),
      session("elsewhere", { herdedBy: "course", hostId: "away" }),
    ];
    expect(leadersActiveOn("local", sessions, now)).toEqual([
      { sessionId: "film", sessions: 2 },
      { sessionId: "course", sessions: 1 },
    ]);
    // Nobody works on that machine: any active leader can look.
    expect(leadersActiveOn("idle-host", sessions, now)[0]).toMatchObject({ sessionId: "film" });
  });

  it("leaves out archived leaders", () => {
    const sessions = [
      session("gone", { isOrchestrator: true, archived: true }),
      session("worker", { herdedBy: "gone" }),
    ];
    expect(leadersActiveOn("local", sessions, now)).toEqual([]);
  });
});
