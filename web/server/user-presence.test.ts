import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { describeUserStatus, ONLINE_TAIL_MS, UserPresence, usualAwayHours } from "./user-presence.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
let dir: string | null = null;

afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = null;
});

async function presenceAt(clock: { now: number }, lastMessageAt = 0) {
  dir ??= await mkdtemp(join(tmpdir(), "user-presence-"));
  return new UserPresence({
    filePath: join(dir, "presence.json"),
    now: () => clock.now,
    getLastUserMessageAt: () => lastMessageAt,
  });
}

/** A local time on a fixed day, so hour-of-day checks hold in any time zone. */
const local = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();

describe("UserPresence", () => {
  // Each activity counts the next ten minutes as online; activity inside a stretch extends it, so
  // online time between two moments is the overlap with those stretches.
  it("measures online time from activity stretches", async () => {
    const clock = { now: local(10, 12) };
    const presence = await presenceAt(clock);
    presence.recordActivity(local(10, 9, 0), "desktop");
    presence.recordActivity(local(10, 9, 5), "desktop");
    presence.recordActivity(local(10, 11, 0), "phone");

    // 9:00-9:15 and 11:00-11:10.
    expect(presence.onlineMsBetween(local(10, 8), local(10, 12))).toBe(25 * MINUTE);
    expect(presence.onlineMsBetween(local(10, 9, 10), local(10, 12))).toBe(15 * MINUTE);
  });

  // The status reports the latest activity and its device; a message counts as activity even
  // without a browser report, and activity within ten minutes is "active".
  it("reports the latest activity, its device and whether it is recent", async () => {
    const clock = { now: local(10, 12) };
    const presence = await presenceAt(clock, local(10, 11, 55));
    presence.recordActivity(local(10, 11, 0), "phone");

    const status = presence.status();
    expect(status).toMatchObject({ lastActiveAt: local(10, 11, 55), lastDevice: "phone", active: true });
    clock.now = local(10, 12, 48);
    expect(describeUserStatus(presence.status(), clock.now)).toBe(
      "The user has been inactive for 53m (last on phone).",
    );
  });

  // A declared absence holds until its time even when the user glances at Takode at night, and ends
  // once they are active after it.
  it("keeps a declared absence until the user comes back after it", async () => {
    const clock = { now: local(10, 2) };
    const presence = await presenceAt(clock);
    presence.setAway(local(10, 10), "pick the layout");
    presence.recordActivity(local(10, 4), "phone");
    clock.now = local(10, 4, 5);

    expect(presence.status().away).toMatchObject({ until: local(10, 10), note: "pick the layout" });
    expect(describeUserStatus(presence.status(), clock.now)).toContain("though they were active 5m ago on phone");

    clock.now = local(10, 10, 30);
    expect(presence.status().away).not.toBeNull();
    presence.recordActivity(local(10, 10, 20), "desktop");
    expect(presence.status().away).toBeNull();
  });

  // Saved and read back, including whether past messages were already read in.
  it("saves the record and reads it back", async () => {
    const clock = { now: local(10, 12) };
    const presence = await presenceAt(clock);
    presence.backfill([local(9, 20), local(10, 11)]);
    await presence.flush();

    const again = await presenceAt(clock);
    await again.load();
    expect(again.needsBackfill()).toBe(false);
    expect(again.onlineMsBetween(local(9, 0), local(10, 12))).toBe(2 * ONLINE_TAIL_MS);
    expect(JSON.parse(await readFile(join(dir!, "presence.json"), "utf-8")).version).toBe(1);
  });
});

describe("usualAwayHours", () => {
  // Online every day from 10 AM to 2 AM: the usual away hours are 2 AM to 10 AM.
  it("finds the longest run of hours the user is rarely online", () => {
    const intervals: Array<[number, number]> = [];
    for (let day = 1; day <= 7; day++) intervals.push([local(day, 10), local(day + 1, 2)]);
    expect(usualAwayHours(intervals, local(9, 12))).toEqual({ fromHour: 2, toHour: 10 });
  });

  // Too little history says nothing about habits.
  it("needs at least five days of activity", () => {
    const intervals: Array<[number, number]> = [[local(1, 10), local(1, 20)]];
    expect(usualAwayHours(intervals, local(2, 12))).toBeNull();
  });
});
