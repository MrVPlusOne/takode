import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, symlink, utimes } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { removeChromeProfile, removeStaleChromeProfiles } from "./visual-chrome-profiles.js";

// Stands in for the temp directory the renderer's Chromes share.
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "visual-chrome-profiles-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A profile laid out as a headless Chrome on Linux leaves it: a lock naming its process and a link to its socket folder. */
async function chromeProfile(name: string, lock: string | null): Promise<string> {
  const profile = join(dir, name);
  const socketDir = join(dir, `org.chromium.Chromium.${name.slice(-6)}`);
  await mkdir(profile);
  await mkdir(socketDir);
  await symlink(join(socketDir, "SingletonSocket"), join(profile, "SingletonSocket"));
  if (lock) await symlink(lock, join(profile, "SingletonLock"));
  return profile;
}

/** The pid of a process that has already exited. */
function exitedPid(): number {
  const pid = spawnSync(process.execPath, ["-e", ""]).pid;
  if (!pid) throw new Error("could not start a process");
  return pid;
}

describe("removeChromeProfile", () => {
  // Chrome removes its socket folder only on a clean shutdown, and the renderer kills it,
  // so the folder the profile links to has to go with the profile.
  it("removes the profile and the socket folder its Chrome linked from it", async () => {
    const profile = await chromeProfile("takode-visual-chrome-aaaaaa", null);
    await removeChromeProfile(profile);
    expect(await readdir(dir)).toEqual([]);
  });

  // Only Chrome's own socket folder is removed, never another folder a link may point to.
  it("leaves a linked folder that isn't Chrome's socket folder", async () => {
    const profile = join(dir, "takode-visual-chrome-bbbbbb");
    await mkdir(profile);
    await mkdir(join(dir, "keep"));
    await symlink(join(dir, "keep", "SingletonSocket"), join(profile, "SingletonSocket"));
    await removeChromeProfile(profile);
    expect(await readdir(dir)).toEqual(["keep"]);
  });
});

describe("removeStaleChromeProfiles", () => {
  // Profiles left by servers that stopped (their Chrome's lock names an exited process) go;
  // profiles of Chromes other servers on this machine still run stay.
  it("removes profiles whose Chrome exited and keeps those whose Chrome runs", async () => {
    await chromeProfile("takode-visual-chrome-stale1", `${hostname()}-${exitedPid()}`);
    await chromeProfile("takode-visual-chrome-live01", `${hostname()}-${process.pid}`);
    await removeStaleChromeProfiles(dir);
    const left = await readdir(dir);
    expect(left).not.toContain("takode-visual-chrome-stale1");
    expect(left).not.toContain("org.chromium.Chromium.stale1");
    expect(left).toEqual(expect.arrayContaining(["takode-visual-chrome-live01", "org.chromium.Chromium.live01"]));
  });

  // A lock written on another machine sharing the folder can't be checked, so it is kept.
  it("keeps a profile locked by another machine", async () => {
    await chromeProfile("takode-visual-chrome-other1", `some-other-host-${exitedPid()}`);
    await removeStaleChromeProfiles(dir);
    expect(await readdir(dir)).toContain("takode-visual-chrome-other1");
  });

  // Without a lock, a new profile may belong to a Chrome that is still starting; an old one is abandoned.
  it("removes an unlocked profile only once it is old", async () => {
    const profile = await chromeProfile("takode-visual-chrome-nolock", null);
    await removeStaleChromeProfiles(dir);
    expect(await readdir(dir)).toContain("takode-visual-chrome-nolock");

    const hourAgo = new Date(Date.now() - 60 * 60_000);
    await utimes(profile, hourAgo, hourAgo);
    await removeStaleChromeProfiles(dir);
    expect(await readdir(dir)).toEqual([]);
  });

  it("leaves folders that aren't renderer profiles", async () => {
    await mkdir(join(dir, "agent-browser-chrome-x"));
    await mkdir(join(dir, "org.chromium.Chromium.abcdef"));
    await removeStaleChromeProfiles(dir);
    expect((await readdir(dir)).sort()).toEqual(["agent-browser-chrome-x", "org.chromium.Chromium.abcdef"]);
  });
});
