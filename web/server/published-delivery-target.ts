import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { isAbsolute } from "node:path";
import type {
  CompletePublishedDeliveryTarget,
  PublishedDeliveryTarget,
  QuestDeliveryTargetApproval,
} from "../shared/quest-delivery.js";
import type { QuestmasterTask } from "./quest-types.js";
import { isAncestor, readGit, resolveCommit } from "./git-commit-reader.js";

export class DeliveryEvidenceError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 409 | 503 = 409,
  ) {
    super(message);
  }
}

/** Reject malformed or oversized target specifications before touching Git or durable state. */
export function parsePublishedDeliveryTarget(value: unknown): CompletePublishedDeliveryTarget {
  const item = value as PublishedDeliveryTarget | undefined;
  if (
    !item ||
    typeof item !== "object" ||
    Array.isArray(item) ||
    Object.keys(item).some((key) => !["checkoutPath", "remote", "repositoryUrl", "refs", "commitShas"].includes(key)) ||
    typeof item.checkoutPath !== "string" ||
    !isAbsolute(item.checkoutPath) ||
    typeof item.remote !== "string" ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(item.remote) ||
    typeof item.repositoryUrl !== "string" ||
    !item.repositoryUrl ||
    /[\r\n\0]/.test(item.repositoryUrl) ||
    !Array.isArray(item.refs) ||
    item.refs.length === 0 ||
    item.refs.length > 100
  ) {
    throw new DeliveryEvidenceError(
      "Expected an absolute checkoutPath, remote, repositoryUrl and 1-100 exact published refs.",
      400,
    );
  }
  if (
    !Array.isArray(item.commitShas) ||
    item.commitShas.length === 0 ||
    item.commitShas.length > 100 ||
    item.commitShas.some((sha) => typeof sha !== "string" || !/^[a-f0-9]{40}$/.test(sha)) ||
    new Set(item.commitShas).size !== item.commitShas.length
  ) {
    throw new DeliveryEvidenceError(
      "Supply commitShas as the complete ordered set of 1-100 unique full lowercase final target commit SHAs, separately from published refs. Head-only approvals remain historical; ask the leader for a fresh complete-set approval.",
      400,
    );
  }
  const refs = new Set<string>();
  for (const entry of item.refs) {
    if (
      !entry ||
      typeof entry !== "object" ||
      Object.keys(entry).some((key) => key !== "ref" && key !== "sha") ||
      typeof entry.ref !== "string" ||
      !entry.ref.startsWith("refs/heads/") ||
      typeof entry.sha !== "string" ||
      !/^[a-f0-9]{40}$/.test(entry.sha) ||
      refs.has(entry.ref)
    ) {
      throw new DeliveryEvidenceError(
        "Published refs must be unique refs/heads/... names paired with full lowercase commit SHAs.",
        400,
      );
    }
    refs.add(entry.ref);
  }
  return {
    checkoutPath: item.checkoutPath,
    remote: item.remote,
    repositoryUrl: item.repositoryUrl,
    refs: item.refs.map(({ ref, sha }) => ({ ref, sha })),
    commitShas: [...item.commitShas],
  };
}

/** Approval identity binds the exact repository/refs to this leader, worker and Work occurrence. */
export function deliveryTargetApprovalId(
  questId: string,
  approval: Omit<QuestDeliveryTargetApproval, "id" | "approvedAt">,
): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        questId,
        approval.leaderSessionId,
        approval.workerSessionId,
        approval.phaseOccurrenceId,
        approval.target,
      ]),
    )
    .digest("hex")
    .slice(0, 32);
}

/** A worker can select an existing leader approval, never submit a target override directly. */
export function resolveDeliveryTargetApproval(input: {
  questId: string;
  leaderSessionId?: string;
  actorSessionId: string;
  phaseOccurrenceId: string;
  deliveryTargetId: string;
  existing?: Pick<QuestmasterTask, "deliveryTargetApprovals">;
  commitShas: string[];
}): QuestDeliveryTargetApproval & { target: CompletePublishedDeliveryTarget } {
  const approval = input.existing?.deliveryTargetApprovals?.find((item) => item.id === input.deliveryTargetId);
  if (
    !approval ||
    approval.leaderSessionId !== input.leaderSessionId ||
    approval.workerSessionId !== input.actorSessionId ||
    approval.phaseOccurrenceId !== input.phaseOccurrenceId
  ) {
    throw new DeliveryEvidenceError(
      "Delivery target approval does not belong to this assigned leader, worker and current Work occurrence.",
      403,
    );
  }
  const target = parsePublishedDeliveryTarget(approval.target);
  if (deliveryTargetApprovalId(input.questId, { ...approval, target }) !== approval.id)
    throw new DeliveryEvidenceError(
      "Stored delivery target approval is invalid; ask the assigned leader to record a fresh approval.",
    );
  if (JSON.stringify(input.commitShas) !== JSON.stringify(target.commitShas))
    throw new DeliveryEvidenceError(
      "Commit evidence must exactly match the complete approved commitShas in order, not merely the published branch heads.",
    );
  return { ...approval, target };
}

/**
 * Split one ordered Work commit list across repositories: each named approval takes
 * the commits it approved, and the rest belong to the inherited target. Each part
 * is then verified on its own, so the checks per repository stay as strict as with
 * a single target (an approval's part must still equal its complete commit set).
 */
export function splitDeliveryCommits(
  commitShas: string[],
  deliveryTargetIds: string[],
  approvals: QuestDeliveryTargetApproval[] = [],
): { targets: Array<{ deliveryTargetId: string; commitShas: string[] }>; inherited: string[] } {
  const claimed = new Set<string>();
  const targets = deliveryTargetIds.map((deliveryTargetId) => {
    const approved = new Set(approvals.find((item) => item.id === deliveryTargetId)?.target.commitShas);
    const part = commitShas.filter((sha) => approved.has(sha));
    for (const sha of part) {
      if (claimed.has(sha))
        throw new DeliveryEvidenceError(`Commit ${sha} belongs to more than one named delivery target.`, 400);
      claimed.add(sha);
    }
    return { deliveryTargetId, commitShas: part };
  });
  return { targets, inherited: commitShas.filter((sha) => !claimed.has(sha)) };
}

/**
 * Verify an approved publication against the live remote branches and return the heads it verified.
 * A branch that moved on after approval (others landing on a busy branch) still verifies while it
 * contains every approved commit; a missing branch or rewritten history that dropped one is refused.
 * The approved head SHAs record what the leader saw, not a pin. A moved head missing from the checkout
 * is fetched as objects only: no ref is written, moved or pushed.
 */
export async function verifyPublishedDeliveryTarget(
  target: CompletePublishedDeliveryTarget,
): Promise<PublishedDeliveryTarget["refs"]> {
  const label = `${target.checkoutPath} (${target.remote})`;
  await localCheck(label, async () => {
    const root = await readGit(target.checkoutPath, ["rev-parse", "--show-toplevel"]);
    if ((await realpath(root)) !== (await realpath(target.checkoutPath)))
      throw new DeliveryEvidenceError(
        `Published delivery checkout must name the repository's checkout root: ${target.checkoutPath}.`,
      );
    const remote = await readGit(target.checkoutPath, ["remote", "get-url", target.remote]);
    if (remote !== target.repositoryUrl)
      throw new DeliveryEvidenceError(
        `Configured remote ${target.remote} at ${target.checkoutPath} differs from the approved repository URL.`,
      );
    for (const { ref, sha } of target.refs) {
      await readGit(target.checkoutPath, ["check-ref-format", ref]);
      if ((await resolveCommit(target.checkoutPath, sha)) !== sha)
        throw new DeliveryEvidenceError(`Published commit ${sha} is unavailable in ${label}.`);
    }
    for (const sha of target.commitShas) {
      if ((await resolveCommit(target.checkoutPath, sha)) !== sha)
        throw new DeliveryEvidenceError(`Delivered commit ${sha} is unavailable in ${label}.`);
    }
  });
  const heads = await readLiveHeads(target, label);
  const moved = heads.filter(({ sha }, index) => sha !== target.refs[index]!.sha);
  const missing: string[] = [];
  for (const { ref, sha } of moved) if (!(await hasCommit(target.checkoutPath, sha))) missing.push(ref);
  if (missing.length) await fetchObjects(target, missing, label);
  await localCheck(label, async () => {
    for (const { ref, sha } of moved) {
      if (!(await hasCommit(target.checkoutPath, sha)))
        throw new DeliveryEvidenceError(`Published branch ${ref} moved again during verification; retry.`);
    }
    for (const sha of target.commitShas) {
      let published = false;
      for (const head of heads) {
        if (await isAncestor(target.checkoutPath, sha, head.sha)) {
          published = true;
          break;
        }
      }
      if (!published)
        throw new DeliveryEvidenceError(
          `Delivered commit ${sha} is not reachable from the approved published branches at ${label}${moved.length ? " (the branches were rewritten since the approved heads)" : ""}. Ask the leader to reconcile the approved commits; do not repeat a push to repair evidence metadata.`,
        );
    }
  });
  return heads;
}

/** Local Git failures other than a stated refusal mean the checkout or its objects are not as approved. */
async function localCheck(label: string, check: () => Promise<void>): Promise<void> {
  try {
    await check();
  } catch (error) {
    if (error instanceof DeliveryEvidenceError) throw error;
    throw new DeliveryEvidenceError(
      `Cannot verify local objects or configured remote for published delivery at ${label}. Restore the approved checkout/objects before recording; do not repeat a push to repair metadata.`,
    );
  }
}

async function hasCommit(cwd: string, sha: string): Promise<boolean> {
  try {
    return (await resolveCommit(cwd, sha)) === sha;
  } catch {
    return false;
  }
}

/** The approved refs' current remote heads, in approval order. */
async function readLiveHeads(target: CompletePublishedDeliveryTarget, label: string) {
  let output: string;
  try {
    output = await remoteGit(target, [
      "ls-remote",
      "--refs",
      "--",
      target.repositoryUrl,
      ...target.refs.map((e) => e.ref),
    ]);
  } catch {
    throw new DeliveryEvidenceError(
      `Cannot read published refs for ${label}. Publication is unverified, not undone; retry read-only verification after restoring remote access, without repeating publication.`,
      503,
    );
  }
  const live = new Map(
    output.split("\n").map((line) => {
      const [sha, ref] = line.split("\t");
      return [ref, sha];
    }),
  );
  return target.refs.map(({ ref }) => {
    const sha = live.get(ref);
    if (!sha)
      throw new DeliveryEvidenceError(
        `Published target mismatch for ${ref} at ${label}: the branch is missing. Ask the leader to reconcile the approved refs; do not repeat a push to repair evidence metadata.`,
      );
    return { ref, sha };
  });
}

/** Bring a moved head's commits into the checkout without writing FETCH_HEAD or any ref. */
async function fetchObjects(target: CompletePublishedDeliveryTarget, refs: string[], label: string): Promise<void> {
  try {
    await remoteGit(target, [
      "fetch",
      "--no-write-fetch-head",
      "--no-tags",
      "--no-auto-gc",
      "--recurse-submodules=no",
      "--quiet",
      "--",
      target.repositoryUrl,
      ...refs,
    ]);
  } catch {
    throw new DeliveryEvidenceError(
      `Cannot fetch the moved published branches for ${label}. Publication is unverified, not undone; retry after restoring remote access, without repeating publication.`,
      503,
    );
  }
}

/** Restrict Git transport helpers; all values are separate argv entries, and publication is only read. */
function remoteGit(target: CompletePublishedDeliveryTarget, args: string[]): Promise<string> {
  return readGit(target.checkoutPath, [
    "-c",
    "protocol.allow=never",
    "-c",
    "protocol.https.allow=always",
    "-c",
    "protocol.ssh.allow=always",
    "-c",
    "protocol.file.allow=always",
    ...args,
  ]);
}
