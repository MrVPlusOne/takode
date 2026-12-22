import type { AuxiliaryWorktreeRegistration, AuxiliaryWorktreeRegistry } from "./auxiliary-worktree-registry.js";
import { pathContains, pathsOverlap } from "./auxiliary-worktree-host.js";
import { onMachine } from "./remote-host/host-operations.js";
import { hostIsOnline, machineFor } from "./remote-host/session-machine.js";
import type { WorktreeTracker } from "./worktree-tracker.js";

export { canonicalWorktreePath, pathContains, pathsOverlap } from "./auxiliary-worktree-host.js";

/**
 * Why cleanup kept a temporary checkout. "in-use" (another session, registration or process uses it)
 * and "offline" (its machine) are about something else and go away on their own, so cleanup retries
 * them after later archives. The others are about the checkout itself ("changes", "commits", a changed
 * "identity", or an "error"); an archived session cannot change its checkout, so if one of these
 * clears, someone else is working there, and only a leader's explicit retry removes it.
 */
export type AuxiliaryCleanupBlock = "in-use" | "offline" | "changes" | "commits" | "identity" | "error";

const RETRIED_BLOCKS: ReadonlySet<AuxiliaryCleanupBlock> = new Set(["in-use", "offline"]);

class CleanupBlocked extends Error {
  constructor(
    readonly block: AuxiliaryCleanupBlock,
    message: string,
  ) {
    super(message);
  }
}

/** Old registrations, made before checkouts got a marker, compare inode numbers and branch instead. */
function sameLegacyIdentity(
  record: AuxiliaryWorktreeRegistration,
  current: { identity: string; branch: string | null },
): boolean {
  // Device numbers are left out: they change when a disk is mounted again.
  const inodes = (identity: string) => {
    const [, worktreeInode, , gitDirInode] = identity.split(":");
    return `${worktreeInode}:${gitDirInode}`;
  };
  return inodes(record.identity) === inodes(current.identity) && record.branch === current.branch;
}

interface WorktreeOwner {
  sessionId: string;
  cwd: string;
  archived?: boolean;
  /** Remote host of the session's primary checkout; absent for this machine. */
  hostId?: string;
}

/** Whether two paths' machines are the same: a remote host id, or this machine when absent. */
function sameMachine(a: string | undefined, b: string | undefined): boolean {
  return (a || undefined) === (b || undefined);
}

/** Selects one registration by path and, when several machines have that path, by machine. */
export interface AuxiliaryWorktreeTarget {
  path: string;
  /** The machine to pick (undefined for this machine); omit the key to accept any machine. */
  hostId?: string;
}

/** Whether a registered checkout's path still exists: "unknown" when its machine is offline or cannot tell. */
export type AuxiliaryWorktreePathState = "present" | "missing" | "unknown";

/** A session's registrations matching `target` (all of them without one); refuses an ambiguous or unknown path. */
function selectRegistrations(
  records: AuxiliaryWorktreeRegistration[],
  sessionId: string,
  target: AuxiliaryWorktreeTarget | undefined,
): AuxiliaryWorktreeRegistration[] {
  const selected = records.filter(
    (record) =>
      record.sessionId === sessionId &&
      (!target ||
        (record.worktreePath === target.path && (!("hostId" in target) || sameMachine(record.hostId, target.hostId)))),
  );
  if (target && selected.length === 0) throw new Error("Registered auxiliary worktree not found");
  if (target && selected.length > 1) {
    throw new Error("That path is registered on more than one machine; name the machine with --host");
  }
  return selected;
}

export class AuxiliaryWorktreeLifecycle {
  private readonly cleaning = new Set<string>();
  private retrying: Promise<void> | undefined;
  private retryAgain = false;

  constructor(
    readonly registry: AuxiliaryWorktreeRegistry,
    private readonly owners: () => WorktreeOwner[],
    private readonly tracker: WorktreeTracker,
  ) {}

  /**
   * Register a checkout for a session. `hostId` names the remote host it lives on
   * (absent for this machine); the path and Git checks run there.
   */
  async register(sessionId: string, path: string, retention: "temporary" | "retained", hostId?: string) {
    return this.registry.update(async (records) => {
      const owner = this.owners().find((session) => session.sessionId === sessionId);
      if (!owner || owner.archived) throw new Error("Only an unarchived session can register its auxiliary worktrees");
      const inspected = await onMachine(hostId, "inspectAuxiliaryWorktree", path);
      // The session's own directory, or a checkout holding it, is its primary checkout. A checkout inside
      // the session's directory (a session started in a home directory) is auxiliary, unless that
      // directory is a session's primary checkout: each would then block the other's cleanup.
      if (
        sameMachine(owner.hostId, hostId) &&
        pathContains(inspected.worktreePath, await onMachine(hostId, "canonicalWorktreePath", owner.cwd))
      )
        throw new Error("The session's primary checkout is not auxiliary");
      for (const mapping of this.tracker.load(true).filter((m) => sameMachine(m.hostId, hostId))) {
        if (
          pathsOverlap(await onMachine(hostId, "canonicalWorktreePath", mapping.worktreePath), inspected.worktreePath)
        )
          throw new Error("A session's primary checkout, or a checkout overlapping one, is not auxiliary");
      }
      const existing = records.find(
        (record) =>
          record.sessionId === sessionId &&
          record.worktreePath === inspected.worktreePath &&
          sameMachine(record.hostId, hostId),
      );
      const record: AuxiliaryWorktreeRegistration = {
        ...inspected,
        marker: await onMachine(hostId, "markAuxiliaryWorktree", inspected.gitDir),
        ...(hostId ? { hostId } : {}),
        sessionId,
        retention,
        createdAt: existing?.createdAt ?? Date.now(),
      };
      // Archive can race the Git inspection. Do not attach new deletion authority afterward.
      if (!this.owners().some((session) => session.sessionId === sessionId && !session.archived)) {
        throw new Error("Session retired during worktree registration");
      }
      // Registrations made before cleanup stopped using a base branch may still carry one.
      if (existing)
        Object.assign(existing, record, {
          baseBranch: undefined,
          cleanupStatus: undefined,
          cleanupReason: undefined,
          cleanupBlock: undefined,
        });
      else records.push(record);
      return record;
    });
  }

  /** Whether a registration's path still exists on its machine. */
  async pathState(record: AuxiliaryWorktreeRegistration): Promise<AuxiliaryWorktreePathState> {
    if (record.hostId && !hostIsOnline(record.hostId)) return "unknown";
    try {
      return (await machineFor(record.hostId).stat(record.worktreePath)) ? "present" : "missing";
    } catch {
      return "unknown";
    }
  }

  /**
   * Drop a session's registration, for a checkout it removed itself or no longer
   * wants tracked. Only the metadata goes; the checkout and its branch are untouched.
   */
  async unregister(sessionId: string, target: AuxiliaryWorktreeTarget): Promise<AuxiliaryWorktreeRegistration> {
    return this.registry.update(async (records) => {
      const [record] = selectRegistrations(records, sessionId, target);
      records.splice(records.indexOf(record), 1);
      return record;
    });
  }

  isCleaning(sessionId: string): boolean {
    return this.cleaning.has(sessionId);
  }

  /**
   * Retry archived sessions' temporary checkouts that cleanup kept only because of something else:
   * another session, registration or process using them, or their machine being offline. Blocks
   * recorded before cleanup recorded their kind are left for a leader's explicit retry. A cheap
   * check outside the registration lock skips checkouts still in use. Calls made while a retry runs
   * share one more pass after it, so archiving many sessions at once checks each at most twice.
   */
  retryBlocked(): Promise<void> {
    if (this.retrying) {
      this.retryAgain = true;
      return this.retrying;
    }
    this.retrying = (async () => {
      do {
        this.retryAgain = false;
        await this.retryBlockedOnce();
      } while (this.retryAgain);
    })().finally(() => {
      this.retrying = undefined;
    });
    return this.retrying;
  }

  private async retryBlockedOnce(): Promise<void> {
    const archived = new Set(
      this.owners()
        .filter((owner) => owner.archived)
        .map((owner) => owner.sessionId),
    );
    const records = await this.registry.list();
    for (const record of records) {
      if (
        record.retention !== "temporary" ||
        record.cleanupStatus !== "blocked" ||
        !record.cleanupBlock ||
        !RETRIED_BLOCKS.has(record.cleanupBlock) ||
        !archived.has(record.sessionId) ||
        this.cleaning.has(record.sessionId)
      )
        continue;
      try {
        if (await this.useBlock(record, records)) continue;
        await this.cleanup(record.sessionId, { path: record.worktreePath, hostId: record.hostId });
      } catch (error) {
        console.warn(`[worktrees] Retrying auxiliary cleanup of ${record.worktreePath} failed:`, error);
      }
    }
  }

  async cleanup(sessionId: string, target?: AuxiliaryWorktreeTarget): Promise<AuxiliaryWorktreeRegistration[]> {
    if (this.cleaning.has(sessionId)) throw new Error("Auxiliary cleanup is already running");
    this.cleaning.add(sessionId);
    try {
      return await this.registry.update(async (records) => {
        if (!this.owners().some((owner) => owner.sessionId === sessionId && owner.archived)) {
          throw new Error("Auxiliary cleanup requires an archived session");
        }
        const selected = selectRegistrations(records, sessionId, target);
        for (const record of selected) {
          if (record.retention === "retained" || record.cleanupStatus === "done") continue;
          // A checkout already removed (usually by its session) has nothing left to clean up or protect.
          if ((await this.pathState(record)) === "missing") {
            records.splice(records.indexOf(record), 1);
            record.cleanupStatus = "done";
            record.cleanupReason = undefined;
            continue;
          }
          try {
            await this.removeTemporary(record, records);
            record.cleanupStatus = "done";
            record.cleanupReason = undefined;
            record.cleanupBlock = undefined;
          } catch (error) {
            record.cleanupStatus = "blocked";
            record.cleanupReason = error instanceof Error ? error.message : String(error);
            record.cleanupBlock = error instanceof CleanupBlocked ? error.block : "error";
          }
        }
        return selected;
      });
    } finally {
      this.cleaning.delete(sessionId);
    }
  }

  private async removeTemporary(record: AuxiliaryWorktreeRegistration, records: AuxiliaryWorktreeRegistration[]) {
    const host = record.hostId;
    const use = await this.useBlock(record, records);
    if (use) throw use;
    // A different checkout at the same path has a new Git admin folder without this marker. Switching
    // branches inside the checkout is ordinary work; the keep checks below protect what it holds.
    const current = await onMachine(host, "inspectAuxiliaryWorktree", record.worktreePath);
    if (
      current.gitDir !== record.gitDir ||
      current.repoRoot !== record.repoRoot ||
      (record.marker ? current.marker !== record.marker : !sameLegacyIdentity(record, current))
    ) {
      throw new CleanupBlocked("identity", "Worktree identity changed since registration");
    }
    const keep = await onMachine(host, "auxiliaryWorktreeKeepReason", record.worktreePath);
    if (keep) throw new CleanupBlocked(keep.kind, keep.reason);
    if (!this.owners().some((owner) => owner.sessionId === record.sessionId && owner.archived)) {
      throw new Error("Session is no longer archived");
    }
    await onMachine(host, "removeAuxiliaryWorktree", record.repoRoot, record.worktreePath);
  }

  /**
   * What keeps a checkout regardless of its contents: its machine is offline, or another session,
   * registration or process uses it.
   */
  private async useBlock(
    record: AuxiliaryWorktreeRegistration,
    records: AuxiliaryWorktreeRegistration[],
  ): Promise<CleanupBlocked | null> {
    const host = record.hostId;
    if (host && !hostIsOnline(host)) {
      return new CleanupBlocked("offline", "Its machine is offline; nothing was removed");
    }
    const otherRegistration = records.some(
      (other) =>
        (other.sessionId !== record.sessionId || other.worktreePath !== record.worktreePath) &&
        other.cleanupStatus !== "done" &&
        sameMachine(other.hostId, host) &&
        pathsOverlap(other.worktreePath, record.worktreePath),
    );
    if (otherRegistration) {
      return new CleanupBlocked("in-use", "Worktree has another session's ownership or retention registration");
    }
    // Refresh the shared primary index; absent foreign sessions are not presumed retired.
    for (const mapping of this.tracker.load(true).filter((candidate) => sameMachine(candidate.hostId, host))) {
      if (pathsOverlap(await onMachine(host, "canonicalWorktreePath", mapping.worktreePath), record.worktreePath)) {
        return new CleanupBlocked("in-use", "Worktree is associated with a primary session");
      }
    }
    // A session works in the checkout when its directory is the checkout or inside it. One working in a
    // directory that merely contains the checkout, such as a home directory, does not use it.
    const primaryOwners = this.owners().filter((owner) => !owner.archived && sameMachine(owner.hostId, host));
    for (const owner of primaryOwners) {
      const cwd = await onMachine(host, "canonicalWorktreePath", owner.cwd);
      if (pathContains(record.worktreePath, cwd)) {
        return new CleanupBlocked("in-use", "Worktree is in use by an unarchived session");
      }
    }
    // Such as a dashboard or an evaluation started there, by any session or by the user.
    if ((await onMachine(host, "processesInAuxiliaryWorktree", record.worktreePath)) > 0) {
      return new CleanupBlocked("in-use", "A running process works in the worktree");
    }
    return null;
  }
}
