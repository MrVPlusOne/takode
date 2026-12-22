import { useEffect } from "react";
import { useThreadReadOnScreen } from "./use-thread-read-on-screen.js";
import { leaderResultsThreadKey } from "./use-thread-results-read.js";

/**
 * Tells the server that the user viewed a conversation: the chat showing it stayed focused, with the
 * page visible, for a moment (`THREAD_READ_DWELL_MS`; Jiayi, Nov 10: "focusing on a chat for more than
 * 2 seconds counts as viewing"). Every device's Recently viewed lists it, and for a leader's thread the
 * view counts as dealing with it, so it moves up in the Threads view and on Home. Each time the chat
 * takes focus again counts again.
 */
export function useThreadViewed({
  sessionId,
  viewKey,
  focused,
}: {
  /** The session the chat shows; null while it is only previewed or not known yet. */
  sessionId: string | null;
  /**
   * What a leader's chat shows: a thread, the leader log (`all`, Main's thread) or Home (`main`, not
   * counted). Null for a session without threads.
   */
  viewKey: string | null;
  focused: boolean;
}): void {
  const threadKey = viewKey === null ? null : leaderResultsThreadKey(viewKey);
  const counts = !!sessionId && (viewKey === null || threadKey !== null);
  const viewed = useThreadReadOnScreen(`${sessionId}:${threadKey}`, focused && counts);
  useEffect(() => {
    if (!viewed || !sessionId) return;
    postViewed(sessionId, threadKey).catch((error: unknown) =>
      console.warn("[thread-viewed] could not record the view:", error),
    );
  }, [sessionId, threadKey, viewed]);
}

async function postViewed(sessionId: string, threadKey: string | null): Promise<void> {
  const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/thread-viewed`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(threadKey ? { threadKey } : {}),
  });
  if (!response.ok) throw new Error(`thread-viewed returned ${response.status}`);
}
