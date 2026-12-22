/** One place the user viewed: a session and, for a leader, the thread. */
export interface RecentView {
  sessionId: string;
  /** The leader's thread (`main`: its leader log); null for a session without threads. */
  threadKey: string | null;
  viewedAt: number;
}

/** The most places Recently viewed lists. */
export const MAX_RECENT_VIEWS = 40;
