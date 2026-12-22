import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { maySound, QuietMode, setQuietMode } from "./quiet-mode.js";
import { createQuietModeRoutes } from "./routes/quiet-mode.js";

const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 11, 23, 7, 0);
let dir: string;
const made: QuietMode[] = [];

function quietMode() {
  const quiet = new QuietMode({ filePath: join(dir, "quiet-mode.json") });
  made.push(quiet);
  return quiet;
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "quiet-mode-"));
  vi.useFakeTimers({ now: NOW, toFake: ["setTimeout", "clearTimeout", "Date"] });
});

afterEach(async () => {
  vi.useRealTimers();
  setQuietMode(null);
  for (const quiet of made.splice(0)) {
    quiet.destroy();
    await quiet.flush();
  }
  await rm(dir, { recursive: true, force: true });
});

describe("quiet mode", () => {
  // The one switch every alert asks: on for a time it ends by itself, telling whoever listens (the
  // browsers, the phone alerts), and sounds are back.
  it("silences everything until its time, then ends by itself", () => {
    const quiet = quietMode();
    setQuietMode(quiet);
    const heard: Array<number | null | undefined> = [];
    quiet.onChange((state) => heard.push(state && state.until));
    expect(maySound()).toBe(true);
    quiet.turnOn(NOW + 8 * HOUR, "user");
    expect(maySound()).toBe(false);
    vi.advanceTimersByTime(8 * HOUR);
    expect(maySound()).toBe(true);
    expect(quiet.lastEndedAt()).toBe(NOW + 8 * HOUR);
    expect(heard).toEqual([NOW + 8 * HOUR, null]);
  });

  // Without a time it stays on for days, past the longest wait one timer can hold.
  it("stays on until turned off when it has no time", () => {
    const quiet = quietMode();
    quiet.turnOn(undefined, "user");
    vi.advanceTimersByTime(60 * 24 * HOUR);
    expect(quiet.current()).not.toBeNull();
    expect(quiet.turnOff()).toBe(true);
    expect(quiet.current()).toBeNull();
  });

  it("ends an end time further off than one timer can wait at that time", () => {
    const quiet = quietMode();
    quiet.turnOn(NOW + 40 * HOUR, "agent");
    vi.advanceTimersByTime(39 * HOUR);
    expect(quiet.current()).not.toBeNull();
    vi.advanceTimersByTime(HOUR);
    expect(quiet.current()).toBeNull();
  });

  // A server restart in the night must not bring the sounds back; one after its end must not revive it.
  it("survives a restart until its time", async () => {
    const quiet = quietMode();
    quiet.turnOn(NOW + 8 * HOUR, "away");
    await quiet.flush();
    expect(JSON.parse(await readFile(join(dir, "quiet-mode.json"), "utf-8")).quiet.by).toBe("away");
    const restarted = quietMode();
    await restarted.load();
    expect(restarted.current()?.until).toBe(NOW + 8 * HOUR);
    vi.setSystemTime(NOW + 9 * HOUR);
    const later = quietMode();
    await later.load();
    expect(later.current()).toBeNull();
  });

  // An announced absence sets it, and being back early ends it, but neither overrules what someone set
  // for longer. Two agents may record the same absence: one the user just turned off stays off.
  it("follows an announced absence without overruling the user", () => {
    const quiet = quietMode();
    quiet.followAway(NOW + 8 * HOUR);
    expect(quiet.current()).toMatchObject({ until: NOW + 8 * HOUR, by: "away" });
    quiet.followAway(NOW + 9 * HOUR);
    expect(quiet.current()?.until).toBe(NOW + 9 * HOUR);

    quiet.turnOff();
    vi.advanceTimersByTime(60_000);
    quiet.followAway(NOW + 9 * HOUR);
    expect(quiet.current()).toBeNull();
    vi.advanceTimersByTime(HOUR);
    quiet.followAway(NOW + 9 * HOUR);
    expect(quiet.current()?.by).toBe("away");
    quiet.followBack();
    expect(quiet.current()).toBeNull();

    quiet.turnOn(undefined, "user");
    quiet.followAway(NOW + 9 * HOUR);
    quiet.followBack();
    expect(quiet.current()).toMatchObject({ by: "user" });
  });
});

describe("quiet mode routes", () => {
  const post = (body: unknown) => ({
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  // The UI and `takode quiet` set it here; the UI's "Until 10:00 AM" is the end of the user's usual
  // away hours, next time the clock shows it.
  it("sets, reads and ends it, and says when the user is usually back", async () => {
    const quiet = quietMode();
    const app = createQuietModeRoutes({
      quietMode: quiet,
      userPresence: { status: () => ({ usualAway: { fromHour: 3, toHour: 10 } }) as any },
    });
    const on = await (await app.request("/quiet", post({ on: true, until: NOW + HOUR, by: "agent" }))).json();
    expect(on.quiet).toMatchObject({ until: NOW + HOUR, by: "agent" });
    const usual = new Date(on.usualReturnAt);
    expect(usual.getHours()).toBe(10);
    expect(on.usualReturnAt).toBeGreaterThan(NOW);
    expect(on.usualReturnAt - NOW).toBeLessThanOrEqual(24 * HOUR);
    expect((await (await app.request("/quiet")).json()).quiet.until).toBe(NOW + HOUR);
    expect((await (await app.request("/quiet", post({ on: false }))).json()).quiet).toBeNull();
    expect((await app.request("/quiet", post({ on: true, until: NOW - 1 }))).status).toBe(400);
    expect((await app.request("/quiet", post({}))).status).toBe(400);
  });
});
