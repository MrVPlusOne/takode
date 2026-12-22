import type { ServerCheckout } from "./server-checkout.js";
import { isAncestor } from "./git-commit-reader.js";
import type { CommitLocation } from "./timer-event-reader.js";

/** How long an answer that can still change is kept, so waiting timers do not run Git at every sweep. */
const RETRY_MS = 60_000;

/**
 * Finds where a delivered change is relative to the running server. Commits on
 * neither the server's branch nor its running build are left out: a quest can
 * also deliver to other repositories, and keeps pre-landing commits. Without a
 * known running commit (a package install) nothing can be told: "absent".
 */
export function createCommitLocator(options: {
  dir: string;
  runningCommit: string | null;
  checkout: Pick<ServerCheckout, "status">;
  now?: () => number;
}): (shas: readonly string[]) => Promise<CommitLocation> {
  const { dir, runningCommit, checkout, now = Date.now } = options;
  const known = new Map<string, { location: CommitLocation; until: number }>();

  async function missingFrom(shas: readonly string[], head: string): Promise<string[]> {
    const missing: string[] = [];
    // A commit this checkout has never fetched makes Git fail; it is not in `head` either.
    for (const sha of shas) if (!(await isAncestor(dir, sha, head).catch(() => false))) missing.push(sha);
    return missing;
  }

  async function locate(shas: readonly string[]): Promise<CommitLocation> {
    if (!runningCommit || shas.length === 0) return "absent";
    const notRunning = await missingFrom(shas, runningCommit);
    if (notRunning.length === 0) return "running";
    // The status may predate a landing seconds ago, so "not on the branch" is concluded only from a fresh fetch.
    for (const refresh of [false, true]) {
      const { upstreamHead, head, fetchError } = await checkout.status({ refresh });
      const branchHead = upstreamHead ?? head;
      const notOnBranch = branchHead ? await missingFrom(notRunning, branchHead) : notRunning;
      if (notOnBranch.length < notRunning.length) return "landed";
      if (refresh && fetchError) return "unknown";
    }
    return notRunning.length < shas.length ? "running" : "absent";
  }

  return async (shas) => {
    const key = shas.join(" ");
    const cached = known.get(key);
    if (cached && now() < cached.until) return cached.location;
    const location = await locate(shas);
    // A landed change stays out of this process however long it runs; only a restart brings it in.
    known.set(key, { location, until: location === "landed" ? Infinity : now() + RETRY_MS });
    return location;
  };
}
