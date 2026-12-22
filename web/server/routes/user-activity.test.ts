import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createUserActivityRoutes } from "./user-activity.js";
import { describeUserStatus, UserPresence } from "../user-presence.js";

let dir: string | null = null;

afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = null;
});

async function setup() {
  dir = await mkdtemp(join(tmpdir(), "user-activity-route-"));
  const recordUserActivity = vi.fn();
  const userPresence = new UserPresence({ filePath: join(dir, "presence.json") });
  const app = createUserActivityRoutes({
    needsInputReminders: { recordUserActivity },
    userPresence,
    userStatusLine: () => describeUserStatus(userPresence.status(), Date.now()),
  });
  return { app, recordUserActivity, userPresence };
}

const post = (body?: unknown) => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

describe("user activity routes", () => {
  // The browser reports taps and key presses here: they postpone follow-up reminders and count as
  // presence on the reported kind of device. An unknown device still counts, without a device.
  it("records a browser activity report for reminders and presence", async () => {
    const { app, recordUserActivity, userPresence } = await setup();

    const res = await app.request("/user-activity", post({ device: "phone" }));
    await app.request("/user-activity", post({ device: "toaster" }));

    expect(res.status).toBe(200);
    expect(recordUserActivity).toHaveBeenCalledTimes(2);
    expect(userPresence.status()).toMatchObject({ active: true, lastDevice: "phone" });
  });

  // Agents read the status line, and record and end an absence the user announced.
  it("reports status and records a declared absence", async () => {
    const { app } = await setup();
    const until = Date.now() + 8 * 3_600_000;

    const away = await app.request("/user/away", post({ until, note: "decide the layout when back" }));
    const status = (await (await app.request("/user/status")).json()) as { line: string; status: { away: unknown } };
    const back = (await (await app.request("/user/back", post())).json()) as { cleared: boolean };

    expect(away.status).toBe(200);
    expect(status.status.away).toMatchObject({ until, note: "decide the layout when back" });
    expect(status.line).toContain("they are away until about");
    expect(back.cleared).toBe(true);
  });

  // An absence must end in the future and within two weeks.
  it("refuses an away time in the past", async () => {
    const { app } = await setup();
    const res = await app.request("/user/away", post({ until: Date.now() - 1000 }));
    expect(res.status).toBe(400);
  });
});
