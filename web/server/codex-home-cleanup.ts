/**
 * Deletes what an archived Codex session's home can do without. The session's
 * next launch makes again Codex's checkout of the public plugin catalog (about
 * 120 MB per session) and the skills and vendor imports Takode and Codex put
 * there, and starts a new diagnostic log: the old one, which Codex trims only
 * while the session runs and keeps only for `/feedback` reports, is gone for
 * good. Conversations, settings and the other databases stay.
 *
 * Sessions keep their own plugin catalog instead of sharing one because Codex
 * 0.173 refuses to update a `.tmp` that links outside its home, and an update
 * replaces a linked `.tmp/plugins` with a private copy.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { resolveCompanionCodexSessionHome } from "./codex-home.js";
import type { HostLinkManager } from "./remote-host/host-link-manager.js";
import { onMachine } from "./remote-host/host-operations.js";
import { LOCAL_HOST_ID } from "./remote-host/host-registry.js";
import type { SdkSessionInfo } from "./session-info.js";

/** `logs_<schema version>.sqlite` is the diagnostic log; `-wal` and `-shm` are parts of it. */
const disposableHomeEntry = /^(skills|vendor_imports|logs_\d+\.sqlite(-wal|-shm)?)$/;
/** The plugin catalog, its version file and copies left by an interrupted update; not `plugins.sync.lock`. */
const disposableTmpEntry = /^plugins(\.sha|-clone-.+|-backup-.+)?$/;
/** Entries wait here for deletion, so a session launched meanwhile never sees half of one. */
const trashPrefix = ".takode-trash-";

/**
 * Host side: clear these sessions' homes on this machine. A home that is
 * missing or already clear is skipped. Returns how many were cleared.
 */
export async function clearDisposableCodexFiles(
  sessions: Array<{ sessionId: string; codexHome?: string }>,
): Promise<number> {
  const trashes: string[] = [];
  let cleared = 0;
  for (const { sessionId, codexHome } of sessions) {
    const home = resolveCompanionCodexSessionHome(sessionId, codexHome);
    try {
      const found = await moveToTrash(home);
      trashes.push(...found);
      if (found.length > 0) cleared++;
    } catch (error) {
      console.warn(`[codex-home] Could not clear ${home}:`, error);
    }
  }
  // Deleting many copies takes a while, so it starts only once every home is clear: a session
  // unarchived meanwhile finds its home ready to launch.
  for (const trash of trashes) {
    await rm(trash, { recursive: true, force: true }).catch((error) =>
      console.warn(`[codex-home] Could not delete ${trash}:`, error),
    );
  }
  return cleared;
}

/**
 * Clear the homes of these archived sessions on the machine they ran on; any
 * other session among them is left alone. Failures are logged: the next sweep
 * ({@link startCodexHomeCleanup}) tries again.
 */
export async function clearArchivedCodexHomes(hostId: string | undefined, sessions: SdkSessionInfo[]): Promise<void> {
  const archived = sessions.filter(
    (info) => info.archived && info.backendType === "codex" && (info.hostId ?? undefined) === hostId,
  );
  if (archived.length === 0) return;
  // A remote host keeps Codex homes in its own default place.
  const homes = archived.map(({ sessionId, codexHome }) => (hostId ? { sessionId } : { sessionId, codexHome }));
  try {
    const cleared = await onMachine(hostId, "clearDisposableCodexFiles", homes);
    if (cleared) console.log(`[codex-home] Cleared the homes of ${cleared} archived Codex session(s)`);
  } catch (error) {
    console.warn(`[codex-home] Could not clear archived Codex homes on ${hostId ?? "this machine"}:`, error);
  }
}

/**
 * Clear every archived session's home now, and a remote host's whenever it
 * comes online: this covers sessions archived while their host was offline or
 * whose clearing was cut short.
 */
export function startCodexHomeCleanup(
  launcher: { listSessions(): SdkSessionInfo[] },
  links: Pick<HostLinkManager, "onStatusChange">,
): void {
  const online = new Map<string, boolean>();
  links.onStatusChange((status) => {
    if (status.hostId === LOCAL_HOST_ID) return; // its sessions' homes are this machine's
    const was = online.get(status.hostId) ?? false;
    online.set(status.hostId, status.online);
    if (status.online && !was) void clearArchivedCodexHomes(status.hostId, launcher.listSessions());
  });
  void clearArchivedCodexHomes(undefined, launcher.listSessions());
}

/** Move a home's disposable files aside and return every folder of them to delete, earlier leftovers included. */
async function moveToTrash(home: string): Promise<string[]> {
  const [names, tmpNames] = await Promise.all([listNames(home), listNames(join(home, ".tmp"))]);
  const trashes = names.filter((name) => name.startsWith(trashPrefix)).map((name) => join(home, name));
  const disposable = [
    ...names.filter((name) => disposableHomeEntry.test(name)),
    ...tmpNames.filter((name) => disposableTmpEntry.test(name)).map((name) => join(".tmp", name)),
  ];
  if (disposable.length === 0) return trashes;
  const trash = join(home, `${trashPrefix}${randomUUID()}`);
  await mkdir(trash);
  for (const [index, name] of disposable.entries()) {
    await rename(join(home, name), join(trash, String(index))).catch(ignoreMissing);
  }
  return [...trashes, trash];
}

function listNames(dir: string): Promise<string[]> {
  return readdir(dir).catch((error) => {
    ignoreMissing(error);
    return [];
  });
}

function ignoreMissing(error: NodeJS.ErrnoException): void {
  if (error.code !== "ENOENT") throw error;
}
