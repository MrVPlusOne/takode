import type { DiffFileGroupStats } from "./diff-file-groups.js";

/** A recorded, deterministic commit comparison; root commits use the empty tree. */
export interface CommitComparison {
  method: "first-parent-v1";
  baseSha: string | null;
  parentCount: number;
}

export interface CommitSummary {
  sha: string;
  shortSha: string;
  message: string;
  timestamp: number;
  additions: number;
  deletions: number;
  binaryFiles: number;
  splitStats?: DiffFileGroupStats;
  comparison?: CommitComparison;
  /** Per-file counts in Git's order. Saved with deliveries recorded since files were kept; absent on older ones. */
  files?: CommitFileStats[];
}

/** One file's lines changed in a commit's comparison; a binary file has no line counts. */
export interface CommitFileStats {
  path: string;
  additions: number;
  deletions: number;
  binary?: true;
}

export interface RetainedReviewRange {
  ref: string;
  baseSha: string;
  tipSha: string;
  commitShas: string[];
}

export interface DeliveryTarget {
  repoRoot: string;
  checkoutPath: string;
  branch: string;
  mode: "remote-backed" | "worktree" | "direct" | "published";
  publication?: PublishedDeliveryTarget & { approvalId: string };
}

/** Publication receipts and the independently selected final Work commits in one checkout. */
export interface PublishedDeliveryTarget {
  checkoutPath: string;
  remote: string;
  repositoryUrl: string;
  refs: Array<{ ref: string; sha: string }>;
  /** Complete ordered final target commits. Absent only in preserved historical head-only descriptors. */
  commitShas?: string[];
}

export type CompletePublishedDeliveryTarget = PublishedDeliveryTarget & { commitShas: string[] };

/** An immutable leader authorization scoped to one assigned worker and Work occurrence. */
export interface QuestDeliveryTargetApproval {
  id: string;
  approvedAt: number;
  leaderSessionId: string;
  workerSessionId: string;
  phaseOccurrenceId: string;
  target: PublishedDeliveryTarget;
}

/** A delivered commit's per-file counts; null when they could not be read. */
export interface DeliveryCommitFiles {
  sha: string;
  files: CommitFileStats[] | null;
}

export interface QuestDeliveredCommit extends CommitSummary {
  workerSha?: string;
  review?: RetainedReviewRange;
}

/** Immutable Git provenance; assistant messages separately own presentation time. */
export interface QuestCodeDelivery {
  id: string;
  recordedAt: number;
  actorSessionId: string;
  phaseOccurrenceId: string;
  target: DeliveryTarget;
  /** Registered remote host holding the target checkout; absent for the coordinator's machine. */
  hostId?: string;
  targetHeadSha: string;
  commits: QuestDeliveredCommit[];
  earlierReviews?: RetainedReviewRange[];
  /** The landing-queue entry these commits landed through, so the entry is recorded once. */
  landingEntryId?: string;
}

/** Browser/CLI projection deliberately omits paths, refs, and complete review ranges. */
export interface QuestDeliveryView {
  id: string;
  questId: string;
  branch: string;
  recordedAt: number;
  commits: Array<CommitSummary & { reviewCount: number }>;
  earlierReviewCount: number;
  /** Explicit Git history selection, not additional recorded delivery evidence. */
  range?: CommitRange;
}

export interface CommitRange {
  baseSha: string;
  tipSha: string;
}

export const DELIVERY_ID_PATTERN = /^[a-f0-9]{32}$/;
export const FULL_COMMIT_SHA_PATTERN = /^[a-f0-9]{40}$/;

export function deliveryCommitHref(questId: string, deliveryId: string, sha: string, range?: CommitRange): string {
  const selection = range ? `:range:${range.baseSha}:${range.tipSha}` : "";
  return `quest:${questId}:delivery:${deliveryId}${selection}:commit:${sha}`;
}

/** A delivered commit's link for an answer: its message as the title, its fixed delivery address as the target. */
export function deliveryCommitLink(
  questId: string,
  deliveryId: string,
  commit: { sha: string; message: string },
  range?: CommitRange,
): string {
  return `[${commit.message.replace(/[\\[\]]/g, "\\$&")}](${deliveryCommitHref(questId, deliveryId, commit.sha, range)})`;
}

export function commitRangeQuery(range?: CommitRange): string {
  return range ? `&base=${encodeURIComponent(range.baseSha)}&tip=${encodeURIComponent(range.tipSha)}` : "";
}

export function projectQuestDelivery(questId: string, delivery: QuestCodeDelivery): QuestDeliveryView {
  return {
    id: delivery.id,
    questId,
    branch: delivery.target.branch,
    recordedAt: delivery.recordedAt,
    commits: delivery.commits.map(({ workerSha: _worker, review, ...summary }) => ({
      ...summary,
      reviewCount: review?.commitShas.length ?? 0,
    })),
    earlierReviewCount: delivery.earlierReviews?.length ?? 0,
  };
}

/** Keep a missing historical baseline distinct from a newly verified comparison. */
export function commitComparisonLabel(comparison?: CommitComparison): string {
  if (comparison?.method !== "first-parent-v1") return "Baseline unrecorded";
  if (comparison.baseSha === null) return "Initial tree";
  return comparison.parentCount > 1 ? "Vs first parent (merge)" : "Vs parent";
}

/** Preserve old saved counts when their baseline is unknown or today's comparison differs. */
export function recordedCommitStats(recorded: CommitSummary | undefined, current: Partial<CommitSummary>) {
  if (!recorded || typeof current.additions !== "number") return undefined;
  if (
    recorded.comparison &&
    recorded.comparison.method === current.comparison?.method &&
    recorded.comparison.baseSha === current.comparison?.baseSha &&
    recorded.comparison.parentCount === current.comparison?.parentCount &&
    recorded.additions === current.additions &&
    recorded.deletions === current.deletions &&
    recorded.binaryFiles === current.binaryFiles
  )
    return undefined;
  return {
    additions: recorded.additions,
    deletions: recorded.deletions,
    binaryFiles: recorded.binaryFiles,
    comparison: recorded.comparison,
  };
}
