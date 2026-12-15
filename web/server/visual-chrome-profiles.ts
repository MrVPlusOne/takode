/**
 * Profile folders for the visual renderer's headless Chrome, and their removal.
 *
 * Each Chrome gets a fresh profile in the temp directory. On Linux, Chrome also
 * keeps its singleton socket in a folder of its own there (`org.chromium.Chromium.*`),
 * linked from the profile, and removes that folder only when it shuts down cleanly.
 * The renderer kills its Chrome instead, and a server that stops kills it on the way
 * out with no time left to delete anything, so without this both folders piled up
 * in /tmp, where every entry slows each Bun start below it.
 */
import { mkdtemp, readdir, readlink, rm, stat } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

const PROFILE_PREFIX = "takode-visual-chrome-";
const SOCKET_DIR_PREFIX = "org.chromium.Chromium.";
/** A profile without a Chrome lock this new is one whose Chrome is still starting. */
const STARTING_PROFILE_MS = 10 * 60_000;

let staleProfilesRemoved: Promise<void> | null = null;

/**
 * A new, empty profile folder in `dir`. The first call in a process first removes
 * the profiles that earlier processes' Chromes left behind.
 */
export async function createChromeProfile(dir = tmpdir()): Promise<string> {
  staleProfilesRemoved ??= removeStaleChromeProfiles(dir);
  await staleProfilesRemoved;
  return mkdtemp(join(dir, PROFILE_PREFIX));
}

/** Removes a profile folder and the socket folder its Chrome linked from it. */
export async function removeChromeProfile(profile: string): Promise<void> {
  const socket = await readlink(join(profile, "SingletonSocket")).catch(() => null);
  if (socket && basename(dirname(socket)).startsWith(SOCKET_DIR_PREFIX))
    await rm(dirname(socket), { recursive: true, force: true });
  await rm(profile, { recursive: true, force: true });
}

/**
 * Removes the renderer profiles in `dir` whose Chrome no longer runs. Several
 * servers on one machine (development and validation servers) share the temp
 * directory, so a profile is kept while its Chrome lock names a live process on
 * this machine, or, without a lock, while it is new enough that its Chrome may
 * still be starting.
 */
export async function removeStaleChromeProfiles(dir: string, now = Date.now()): Promise<void> {
  const names = await readdir(dir).catch(() => [] as string[]);
  for (const name of names) {
    if (!name.startsWith(PROFILE_PREFIX)) continue;
    const profile = join(dir, name);
    if (await chromeProfileInUse(profile, now)) continue;
    await removeChromeProfile(profile).catch((error) =>
      console.warn(`[visual-renderer] Could not remove the stale Chrome profile ${profile}:`, error),
    );
  }
}

async function chromeProfileInUse(profile: string, now: number): Promise<boolean> {
  // While Chrome runs, its lock links to "<hostname>-<pid>"; a killed Chrome leaves it behind.
  const lock = await readlink(join(profile, "SingletonLock")).catch(() => null);
  if (lock === null) {
    const stats = await stat(profile).catch(() => null);
    return stats !== null && now - stats.mtimeMs < STARTING_PROFILE_MS;
  }
  const match = /^(.+)-(\d+)$/.exec(lock);
  // A lock from another machine sharing the folder can't be checked here.
  if (!match || match[1] !== hostname()) return true;
  return processExists(Number(match[2]));
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it exists but belongs to another user.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
