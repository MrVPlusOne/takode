import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { useStore } from "../store.js";
import type { FeedViewportPosition } from "../utils/thread-viewport.js";
import {
  getFeedViewportKey,
  readLeaderViewportPosition,
  restorableViewportPosition,
  type FeedEntry,
} from "../utils/thread-viewport.js";
import { useFeedKey } from "./secondary-feed.js";
import { noteViewportDeliberateActivity } from "../utils/viewport-handoff-client.js";
import { retireSessionMessageRoute } from "../utils/routing.js";
import { isRecentFeedPlace, noteFeedPlaceShown } from "../utils/recent-feed-places.js";
import { noteUiScroll } from "../utils/ui-log-sink.js";

export interface PendingExactViewportRestore {
  restoreKey: string;
  position: FeedViewportPosition;
}

export function useExactViewportRestore(
  restoredViewportRef: { current: { key: string; container: HTMLDivElement | null } | null },
  containerRef: { current: HTMLDivElement | null },
  readCurrentRestoreKey: () => string,
) {
  const pendingRef = useRef<PendingExactViewportRestore | null>(null);
  const cancel = useCallback(() => {
    const pending = pendingRef.current;
    pendingRef.current = null;
    const container = containerRef.current;
    // The feed saves its own live position (backgrounding, reconnects, thread
    // departure) without rendering. Once this feed has restored a position, a
    // deliberate navigation is newer than any saved one, so mark the current
    // save as applied; otherwise the next render, often the navigation's own,
    // would restore the older position over it.
    if (pending || restoredViewportRef.current?.container === container) {
      restoredViewportRef.current = { key: readCurrentRestoreKey(), container };
    }
  }, [containerRef, readCurrentRestoreKey, restoredViewportRef]);
  return [pendingRef, cancel] as const;
}

export function useUserViewportNavigationIntent(
  cancelPendingRestore: () => void,
  sessionId: string,
  threadKey: string,
  /** False for a feed beside the main one: the session's place, route and jumps are the main feed's. */
  ownsSessionPlace = true,
) {
  return useCallback(() => {
    cancelPendingRestore();
    if (!ownsSessionPlace) return;
    noteViewportDeliberateActivity(sessionId, threadKey);
    if (!retireSessionMessageRoute(sessionId, threadKey)) return;
    const store = useStore.getState();
    store.clearScrollToMessage(sessionId);
    store.clearPendingScrollToMessageId(sessionId);
    store.clearPendingScrollToMessageIndex(sessionId);
    store.clearExpandAllInTurn(sessionId);
  }, [cancelPendingRestore, ownsSessionPlace, sessionId, threadKey]);
}

export function useViewportBoundaryNavigation({
  cancelPendingRestore,
  containerRef,
  scrollToBottom,
}: {
  cancelPendingRestore: () => void;
  containerRef: { current: HTMLDivElement | null };
  scrollToBottom: () => void;
}) {
  const handleScrollToBottomClick = useCallback(() => {
    cancelPendingRestore();
    scrollToBottom();
  }, [cancelPendingRestore, scrollToBottom]);
  const handleScrollToTopClick = useCallback(() => {
    cancelPendingRestore();
    noteUiScroll(containerRef.current, "go-to-top");
    containerRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  }, [cancelPendingRestore, containerRef]);
  return [handleScrollToBottomClick, handleScrollToTopClick] as const;
}

export function useIdempotentState<T>(initialState: T | (() => T)): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState(initialState);
  const valueRef = useRef(value);
  valueRef.current = value;

  const setIfChanged = useCallback<Dispatch<SetStateAction<T>>>((next) => {
    const nextValue = typeof next === "function" ? (next as (current: T) => T)(valueRef.current) : next;
    if (Object.is(valueRef.current, nextValue)) return;
    valueRef.current = nextValue;
    setValue(nextValue);
  }, []);

  return [value, setIfChanged];
}

export function getSavedViewportRestoreKey(viewportKey: string, pos: FeedViewportPosition | null): string {
  if (!pos) return `${viewportKey}:latest`;
  return [
    viewportKey,
    pos.isAtBottom ? "bottom" : "position",
    pos.scrollTop,
    pos.scrollHeight,
    pos.anchorMessageId ?? "",
    pos.anchorTurnId ?? "",
    pos.anchorOffsetTop ?? "",
    pos.lastSeenContentBottom ?? "",
  ].join(":");
}

/** The position this feed restores: the one it was left at, unless that place is older (`restorableViewportPosition`). */
export function readSavedViewportPosition({
  sessionId,
  viewportKey,
  normalizedThreadKey,
  isLeaderSession,
  entry,
}: {
  sessionId: string;
  viewportKey: string;
  normalizedThreadKey: string;
  isLeaderSession: boolean;
  entry: FeedEntry;
}): FeedViewportPosition | null {
  const memoryPosition = useStore.getState().feedScrollPosition.get(viewportKey) ?? null;
  const position = isLeaderSession
    ? (readLeaderViewportPosition(sessionId, normalizedThreadKey) ?? memoryPosition)
    : memoryPosition;
  return restorableViewportPosition(position, entry);
}

/**
 * A feed's place: its viewport key, when it was opened, and its saved position. A feed beside the
 * main one (the side column, `secondary`) is not the leader's place: it keeps its reading position
 * apart (its own key, in memory only) and never saves, restores or hands to other devices the main
 * feed's, which showed as the main chat jumping while the same thread was scrolled in the side.
 */
export function useFeedPlace(
  sessionId: string,
  threadKey: string | undefined,
  normalizedThreadKey: string,
  isLeaderSession: boolean,
) {
  const feedKey = useFeedKey();
  const secondary = feedKey !== null;
  const ownsLeaderPlace = isLeaderSession && !secondary;
  const viewportKey = useMemo(
    () => `${getFeedViewportKey(sessionId, threadKey)}${secondary ? ":side" : ""}`,
    [secondary, sessionId, threadKey],
  );
  const feedEntry = useFeedEntry(viewportKey);
  const readSaved = useCallback(
    () =>
      readSavedViewportPosition({
        sessionId,
        viewportKey,
        normalizedThreadKey,
        isLeaderSession: ownsLeaderPlace,
        entry: feedEntry,
      }),
    [feedEntry, normalizedThreadKey, ownsLeaderPlace, sessionId, viewportKey],
  );
  return { secondary, feedKey, ownsLeaderPlace, viewportKey, feedEntry, readSaved };
}

/**
 * When and how this feed was opened, fixed while it stays open, and records it among the places
 * shown once it is on screen (a hidden kept conversation runs no effects, so it records nothing).
 */
export function useFeedEntry(viewportKey: string): FeedEntry {
  // Read before this feed records itself: the first recent place is the one being left.
  const entry = useMemo(() => ({ at: Date.now(), recent: isRecentFeedPlace(viewportKey) }), [viewportKey]);
  useEffect(() => noteFeedPlaceShown(viewportKey), [viewportKey]);
  return entry;
}
