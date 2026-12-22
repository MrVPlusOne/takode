import type { SidebarSessionItem } from "./sidebar-session-item.js";
import { resolveSessionNavigation } from "./session-navigation-resolver.js";
import { buildTreeViewGroups, type TreeNode } from "./tree-grouping.js";
import { buildRecentSessionNodes, type RecentSessionNode } from "./recent-sessions.js";
import type { TreeGroup, SessionTaskEntry, SdkSessionInfo } from "../types.js";

type SessionAttentionReason = "action" | "error" | "review" | null;

export interface SidebarVisibleSessionsInput {
  sdkSessions: SdkSessionInfo[];
  treeGroups: TreeGroup[];
  treeAssignments: Map<string, string>;
  treeNodeOrder: Map<string, string[]>;
  expandedHerdNodes: Set<string>;
  sessionAttention: Map<string, SessionAttentionReason>;
}

export interface SidebarVisibleSessionsResult {
  allSessionList: SidebarSessionItem[];
  activeSessions: SidebarSessionItem[];
  activeReviewers: SidebarSessionItem[];
  cronSessions: SidebarSessionItem[];
  archivedSessions: SidebarSessionItem[];
  orderedVisibleSessionIds: string[];
  treeViewGroups: ReturnType<typeof buildTreeViewGroups>;
  /** Every space's cards in one list, newest interaction first, for the Recent view. */
  recentNodes: RecentSessionNode[];
  sessionSetAttention: Map<string, SessionAttentionReason>;
}

export function buildSidebarVisibleSessions<TInput extends SidebarVisibleSessionsInput>(
  input: TInput,
): SidebarVisibleSessionsResult {
  const { sdkSessions, treeGroups, treeAssignments, treeNodeOrder, expandedHerdNodes, sessionAttention } = input;
  const sessionSetAttention = sessionAttention;

  const allSessionIds = new Set(
    // Batch items are opened from their quest's batch rows, not listed one by one.
    sdkSessions.filter((session) => session.hidden !== true && !session.batchItem).map((session) => session.sessionId),
  );

  const allSessionList: SidebarSessionItem[] = Array.from(allSessionIds)
    .flatMap((id) => {
      const resolved = resolveSessionNavigation({ sdkSessions }, id);
      return resolved ? [resolved.sidebarItem] : [];
    })
    .sort((a, b) => b.createdAt - a.createdAt);

  // The assistant has its own place in the panel (`AssistantPlace`), never among the sessions.
  const activeSessions = allSessionList.filter(
    (session) => !session.archived && !session.cronJobId && session.reviewerOf === undefined && !session.assistant,
  );
  const activeReviewers = allSessionList.filter((session) => !session.archived && session.reviewerOf !== undefined);
  const attachedReviewers = allSessionList.filter((session) => session.reviewerOf !== undefined && !session.cronJobId);
  const cronSessions = allSessionList.filter((session) => !session.archived && !!session.cronJobId);
  const archivedSessions = allSessionList
    .filter((session) => session.archived && session.reviewerOf === undefined)
    .sort((a, b) => (b.archivedAt ?? b.createdAt) - (a.archivedAt ?? a.createdAt));

  const treeViewGroups = buildTreeViewGroups(
    activeSessions,
    treeGroups,
    treeAssignments,
    sessionSetAttention,
    treeNodeOrder,
    attachedReviewers,
  );
  const recentNodes = buildRecentSessionNodes(treeViewGroups);
  const visibleIdsForNode = (node: TreeNode) =>
    expandedHerdNodes.has(node.leader.id)
      ? [node.leader.id, ...node.workers.map((worker) => worker.id)]
      : [node.leader.id];
  // The panel's cards in the order both views list them.
  const orderedVisibleSessionIds = recentNodes.flatMap(visibleIdsForNode);

  return {
    allSessionList,
    activeSessions,
    activeReviewers,
    cronSessions,
    archivedSessions,
    orderedVisibleSessionIds,
    treeViewGroups,
    recentNodes,
    sessionSetAttention,
  };
}
