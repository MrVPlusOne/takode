import { useCallback } from "react";
import type { ThreadWindowState } from "../types.js";
import { getThreadWindowItemCount } from "../../shared/thread-window.js";
import { getCachedThreadWindowHash } from "../utils/history-window-cache.js";
import { sendToSession } from "../ws.js";
import { useStore } from "../store.js";
import { DEFAULT_VISIBLE_SECTION_COUNT } from "./message-feed-sections.js";

export function useThreadWindowRequester({
  activeThreadWindow,
  normalizedThreadKey,
  sectionTurnCount,
  sessionId,
  secondary = false,
  onWindowRequest,
  setPendingInitialThreadWindowKey,
}: {
  /** A feed beside the main one: its windows don't become the view the server refreshes. */
  secondary?: boolean;
  activeThreadWindow: ThreadWindowState | null;
  normalizedThreadKey: string;
  sectionTurnCount: number;
  sessionId: string;
  onWindowRequest: (window: ThreadWindowState | null) => void;
  setPendingInitialThreadWindowKey: (threadKey: string) => void;
}) {
  return useCallback(
    (fromItem: number, requestedItemCount?: number, targetMessageId?: string) => {
      const store = useStore.getState();
      // A partial window (a thread loaded ahead, a jump's first messages) doesn't say how much to ask for.
      const sizedWindow = activeThreadWindow?.partial ? null : activeThreadWindow;
      // A request for this thread's latest window is already in flight (for
      // example the one a session subscribe carries), so asking again would
      // only fetch the same window twice.
      const latestWindowRequest = !sizedWindow || (fromItem < 0 && !targetMessageId);
      if (
        !secondary &&
        latestWindowRequest &&
        store.pendingThreadWindowRequests?.get(sessionId) === normalizedThreadKey
      ) {
        return true;
      }
      const itemCount = sizedWindow
        ? requestedItemCount ||
          sizedWindow.item_count ||
          getThreadWindowItemCount(sizedWindow.visible_item_count, sizedWindow.section_item_count)
        : getThreadWindowItemCount(DEFAULT_VISIBLE_SECTION_COUNT, sectionTurnCount);
      const sectionItemCount = activeThreadWindow?.section_item_count ?? sectionTurnCount;
      const visibleItemCount = activeThreadWindow?.visible_item_count ?? DEFAULT_VISIBLE_SECTION_COUNT;
      const cachedWindowHash =
        fromItem < 0 && activeThreadWindow?.window_hash
          ? activeThreadWindow.window_hash
          : getCachedThreadWindowHash(sessionId, {
              threadKey: normalizedThreadKey,
              fromItem,
              itemCount,
              sectionItemCount,
              visibleItemCount,
            });
      const delivered = sendToSession(sessionId, {
        type: "thread_window_request",
        thread_key: normalizedThreadKey,
        from_item: fromItem,
        item_count: itemCount,
        section_item_count: sectionItemCount,
        visible_item_count: visibleItemCount,
        activate_view: !secondary,
        ...(targetMessageId ? { target_message_id: targetMessageId } : {}),
        // A targeted window identical to the held one comes back as a cache hit, not resent in full.
        ...(cachedWindowHash ? { cached_window_hash: cachedWindowHash } : {}),
      });
      if (delivered) onWindowRequest(activeThreadWindow);
      if (delivered && !sizedWindow && !secondary) {
        store.setPendingThreadWindowRequest?.(sessionId, normalizedThreadKey);
        if (!activeThreadWindow) setPendingInitialThreadWindowKey(normalizedThreadKey);
      }
      return delivered;
    },
    [
      activeThreadWindow,
      normalizedThreadKey,
      onWindowRequest,
      secondary,
      sectionTurnCount,
      sessionId,
      setPendingInitialThreadWindowKey,
    ],
  );
}
