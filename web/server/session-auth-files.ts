import { readdir, readFile, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Delete the session token files this server saved in `~/.companion/session-auth/`.
 *
 * Servers used to save each launched session's token there, named after its
 * working folder, and the `takode` and `quest` CLIs fell back to the file of the
 * nearest folder above them when they had no session environment. Any process
 * under such a folder (a plain terminal, a login shell, `/tmp` or the home folder
 * for sessions started there) could so act as that session, archived ones
 * included. The CLIs now take their identity only from the environment Takode
 * gives session processes, so the files are leftover copies of tokens. Files that
 * name another server are left to that server; files that name none predate
 * server ids and are left alone too, as nothing reads them any more.
 *
 * Resolves to the number of files deleted.
 */
export async function removeSessionAuthFiles(serverId: string, homeDir = homedir()): Promise<number> {
  const dir = join(homeDir, ".companion", "session-auth");
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
  let removed = 0;
  const failures: string[] = [];
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const path = join(dir, name);
    if ((await fileServerId(path)) !== serverId) continue;
    try {
      await unlink(path);
      removed++;
    } catch (error) {
      // One file that cannot go (removed meanwhile, no permission) must not keep the rest.
      failures.push(`${name}: ${(error as Error).message}`);
    }
  }
  if (failures.length > 0) {
    console.warn(`[session-auth-files] Could not delete ${failures.length} saved session token file(s):`, failures);
  }
  return removed;
}

async function fileServerId(path: string): Promise<string | undefined> {
  try {
    const data: unknown = JSON.parse(await readFile(path, "utf-8"));
    if (!data || typeof data !== "object") return undefined;
    const serverId = (data as { serverId?: unknown }).serverId;
    return typeof serverId === "string" ? serverId : undefined;
  } catch {
    // An unreadable or malformed file names no server, so it is left alone.
    return undefined;
  }
}
