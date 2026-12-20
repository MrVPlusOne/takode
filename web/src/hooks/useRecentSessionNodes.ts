import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { useStore } from "../store.js";
import { buildSidebarVisibleSessions } from "../utils/sidebar-visible-sessions.js";

/**
 * Every session card, newest interaction first, as the sessions panel's Recent and Threads views
 * list them: the Threads list's leaders outside the panel (the attention count's card, a leader's Home).
 */
export function useRecentSessionNodes() {
  const source = useStore(
    useShallow((s) => ({
      sdkSessions: s.sdkSessions,
      treeGroups: s.treeGroups,
      treeAssignments: s.treeAssignments,
      treeNodeOrder: s.treeNodeOrder,
      collapsedTreeGroups: s.collapsedTreeGroups,
      expandedHerdNodes: s.expandedHerdNodes,
      sessionAttention: s.sessionAttention,
      sessionSortMode: s.sessionSortMode,
    })),
  );
  return useMemo(() => buildSidebarVisibleSessions({ ...source, sidebarViewMode: "threads" }).recentNodes, [source]);
}
