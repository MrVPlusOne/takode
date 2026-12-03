import { resolve } from "node:path";
import type { CreatedWorktreeBranch } from "../worktree-branch-retirement.js";
import { onMachine } from "../remote-host/host-operations.js";
import { worktreeRootOption } from "../remote-host/machine-settings.js";
import type { CreationStepId } from "../session-types.js";
import { withProgressHeartbeat } from "./progress-heartbeat.js";
import type { SessionPreparationStatus } from "./sessions-helpers.js";

type CreationProgressStatus = "in_progress" | "done" | "error";
type EmitCreationProgress = (
  step: CreationStepId,
  label: string,
  status: CreationProgressStatus,
  detail?: string,
) => Promise<void>;

type ThrowPreparationError = (message: string, status: SessionPreparationStatus, step?: CreationStepId) => never;

export interface WorktreeSessionInfo {
  isWorktree: boolean;
  repoRoot: string;
  branch: string;
  actualBranch: string;
  disposableBranch?: CreatedWorktreeBranch;
  worktreePath: string;
  defaultBranch: string;
  portTarget?: {
    repoRoot: string;
    branch: string;
    worktreePath?: string;
    sourceSessionId?: string;
    sourceSessionNum?: number | null;
    sourceLabel?: string;
    /** Remote host the port target checkout is on; absent for the coordinator's machine. */
    hostId?: string;
    /** The track (`takode track`) whose integration branch this is; its checkout is `worktreePath`. */
    track?: string;
  };
}

export async function prepareWorktreeForSessionCreate(options: {
  body: Record<string, any>;
  cwd: string | undefined;
  /** Remote host the session runs on; the worktree is created there. */
  hostId?: string;
  isOrchestrator: boolean;
  emit: EmitCreationProgress;
  throwPreparationError: ThrowPreparationError;
}): Promise<{ cwd: string; worktreeInfo: WorktreeSessionInfo } | null> {
  const { body, cwd, hostId, isOrchestrator, emit, throwPreparationError: fail } = options;
  if (body.useWorktree !== true) return null;

  if (body.branch && !/^[a-zA-Z0-9/_.\-]+$/.test(body.branch)) {
    fail("Invalid branch name", 400, "checkout_branch");
  }
  const worktreeCwd = cwd;
  if (!worktreeCwd) {
    return fail("Worktree mode requires a cwd", 400, "creating_worktree");
  }

  await emit("creating_worktree", "Creating worktree...", "in_progress");
  const maybeRepoInfo = await onMachine(hostId, "repoInfo", worktreeCwd);
  if (!maybeRepoInfo) {
    return fail("Worktree mode requires a git repository", 400, "creating_worktree");
  }
  const repoInfo = maybeRepoInfo;

  // Always create the isolated worktree from the main repo root. When the
  // requested cwd is itself a worktree, the current branch is still the
  // user-visible source of truth; falling back to the parent/default branch
  // would silently lose the leader/worktree target context.
  // A detached checkout reports `HEAD`, which is no branch: used as one it
  // resolves to origin/HEAD, the remote's default branch.
  const namedBranch = (branch: unknown) => (typeof branch === "string" && branch !== "HEAD" ? branch : "");
  const requestedTarget =
    body.worktreePortTarget && typeof body.worktreePortTarget === "object"
      ? (body.worktreePortTarget as Record<string, unknown>)
      : null;
  const requestedPortTarget = await portTargetForRepository(requestedTarget, repoInfo.repoRoot, hostId, worktreeCwd);
  // A leader's target dropped for another repository took its branch name along: this repo uses its own.
  const requestedBranch =
    !requestedPortTarget && requestedTarget && body.branch === requestedTarget.branch ? "" : namedBranch(body.branch);
  const targetBranch = requestedBranch || namedBranch(repoInfo.currentBranch);
  if (!targetBranch) {
    fail(
      repoInfo.currentBranch === "HEAD"
        ? `${worktreeCwd} has no branch checked out (detached HEAD); check out a branch or choose one`
        : "Unable to determine branch for worktree session",
      400,
      "creating_worktree",
    );
  }

  const requestedPortTargetBranch =
    typeof requestedPortTarget?.branch === "string" && requestedPortTarget.branch.trim()
      ? requestedPortTarget.branch.trim()
      : undefined;
  const portTargetRepoRoot =
    typeof requestedPortTarget?.repoRoot === "string" && requestedPortTarget.repoRoot.trim()
      ? requestedPortTarget.repoRoot.trim()
      : repoInfo.repoRoot;
  // A requested target names its own machine (the requester's); a default one is this session's repo.
  const portTargetHostId = requestedPortTarget
    ? typeof requestedPortTarget.hostId === "string" && requestedPortTarget.hostId
      ? requestedPortTarget.hostId
      : undefined
    : hostId;
  const requestedWorktreePath =
    typeof requestedPortTarget?.worktreePath === "string" && requestedPortTarget.worktreePath.trim()
      ? requestedPortTarget.worktreePath.trim()
      : undefined;
  // A default target whose branch only this repository has lands in the checkout it was asked from.
  const portTargetWorktreePath =
    requestedPortTarget || isOrchestrator || targetBranch !== repoInfo.currentBranch
      ? requestedWorktreePath
      : await localOnlyCheckout(hostId, worktreeCwd, targetBranch);

  const result = await withProgressHeartbeat(
    emit,
    {
      step: "creating_worktree",
      label: "Creating worktree...",
      detail: `Still preparing ${targetBranch}...`,
    },
    () =>
      onMachine(hostId, "ensureWorktree", repoInfo.repoRoot, targetBranch, {
        baseBranch: repoInfo.defaultBranch,
        createBranch: body.createBranch,
        forceNew: true,
        ...worktreeRootOption(hostId),
      }),
  );

  await emit("creating_worktree", "Worktree ready", "done");
  return {
    cwd: result.worktreePath,
    worktreeInfo: {
      isWorktree: true,
      repoRoot: repoInfo.repoRoot,
      branch: targetBranch,
      actualBranch: result.actualBranch,
      ...(!isOrchestrator && result.createdBranch ? { disposableBranch: result.createdBranch } : {}),
      worktreePath: result.worktreePath,
      defaultBranch: repoInfo.defaultBranch,
      portTarget: {
        repoRoot: portTargetRepoRoot,
        branch: requestedPortTargetBranch ?? (isOrchestrator ? result.actualBranch : targetBranch),
        ...(portTargetWorktreePath ? { worktreePath: portTargetWorktreePath } : {}),
        ...(typeof requestedPortTarget?.sourceSessionId === "string" && requestedPortTarget.sourceSessionId.trim()
          ? { sourceSessionId: requestedPortTarget.sourceSessionId.trim() }
          : {}),
        ...(typeof requestedPortTarget?.sourceSessionNum === "number"
          ? { sourceSessionNum: requestedPortTarget.sourceSessionNum }
          : {}),
        ...(typeof requestedPortTarget?.sourceLabel === "string" && requestedPortTarget.sourceLabel.trim()
          ? { sourceLabel: requestedPortTarget.sourceLabel.trim() }
          : {}),
        ...(portTargetHostId ? { hostId: portTargetHostId } : {}),
        ...(typeof requestedPortTarget?.track === "string" && requestedPortTarget.track.trim()
          ? { track: requestedPortTarget.track.trim() }
          : {}),
      },
    },
  };
}

/**
 * The requested port target when it is in this session's repository, else null. A port target is
 * the branch a worker's commits are cherry-picked onto, so another repository's branch can never be
 * one. It happens when a worker is spawned with `--host` and a `--cwd` in another repository there:
 * the spawn hands it its leader's checkout, since only this side can look at the remote path.
 * Repositories are compared by shared root commits, each read on its own machine. When that cannot
 * be read (an unreachable node, or one on older code), the requested target stands, as before.
 */
async function portTargetForRepository(
  target: Record<string, unknown> | null,
  repoRoot: string,
  hostId: string | undefined,
  cwd: string,
): Promise<Record<string, unknown> | null> {
  if (!target) return null;
  const targetHostId = typeof target.hostId === "string" && target.hostId ? target.hostId : undefined;
  const targetRepoRoot = typeof target.repoRoot === "string" ? target.repoRoot.trim() : "";
  const sameCheckout = targetHostId === (hostId || undefined) && resolve(targetRepoRoot) === resolve(repoRoot);
  if (!targetRepoRoot || sameCheckout) return target;
  try {
    const [mine, theirs] = await Promise.all([
      onMachine(hostId, "rootCommits", cwd),
      onMachine(targetHostId, "rootCommits", targetRepoRoot),
    ]);
    if (!mine || !theirs) return target;
    return mine.some((sha) => theirs.includes(sha)) ? target : null;
  } catch (error) {
    console.warn(`[routes] Could not compare ${cwd} with port target ${targetRepoRoot}; keeping the target:`, error);
    return target;
  }
}

/**
 * The checkout to land a worker's commits in when its target branch is only in this repository (not
 * on origin): the checkout the session was asked from, which has that branch checked out. Without it
 * the target is remote-backed, and porting to it expects the branch on origin. Undefined when origin
 * has the branch or the checkout cannot be read.
 */
async function localOnlyCheckout(hostId: string | undefined, cwd: string, branch: string): Promise<string | undefined> {
  try {
    return (await onMachine(hostId, "localOnlyBranchCheckout", cwd, branch)) ?? undefined;
  } catch (error) {
    console.warn(`[routes] Could not check whether origin has ${branch} for ${cwd}:`, error);
    return undefined;
  }
}
