import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { useStore } from "../store.js";
import { isAttentionLedgerMessageId } from "../utils/attention-records.js";
import { findReadingPlace } from "./message-feed-reading-place.js";
import { getFeedViewportScale } from "./message-feed-viewport-anchor.js";
import { useFeedKey } from "./secondary-feed.js";

/**
 * Where the user was reading in a feed: at its latest, following it, or a message at a distance from the
 * feed's top edge.
 */
export type FeedPlace = "latest" | { messageId: string; offsetTop: number };

interface FeedHandle {
  scroller: () => HTMLElement | null;
  read: () => FeedPlace | null;
  isAt: (place: FeedPlace) => boolean;
  returnTo: (place: FeedPlace) => void;
}

/** The feeds on screen, for what sits outside them (the message box's top line). */
const feeds = new Map<string, FeedHandle>();

/**
 * The message to come back to: the one being read, else, when that is only a row standing in for a question
 * asked elsewhere in the conversation, the nearest one.
 */
function findReturnMessage(container: HTMLElement): { element: HTMLElement; offsetTop: number } | null {
  const isMessage = (element: HTMLElement) => !isAttentionLedgerMessageId(element.dataset.messageId ?? "");
  const place = findReadingPlace(container);
  if (place && isMessage(place.element)) return place;
  const top = container.getBoundingClientRect().top;
  const places = [...container.querySelectorAll<HTMLElement>("[data-message-id]")]
    .filter(isMessage)
    .map((element) => ({ element, offsetTop: element.getBoundingClientRect().top - top }));
  return places.sort((a, b) => Math.abs(a.offsetTop) - Math.abs(b.offsetTop))[0] ?? null;
}

const feedId = (sessionId: string, threadKey: string, feedKey: string | null) =>
  `${feedKey ?? "main"}|${sessionId}|${threadKey}`;

/** Lets the message box under this feed ask where the user is reading, and bring them back there. */
export function useOfferWayBack({
  sessionId,
  threadKey,
  containerRef,
  followingRef,
  onUserNavigationIntent,
  scrollToLatest,
}: {
  sessionId: string;
  threadKey: string;
  containerRef: RefObject<HTMLElement | null>;
  followingRef: { current: boolean };
  onUserNavigationIntent: () => void;
  scrollToLatest: () => void;
}): void {
  const feedKey = useFeedKey();
  const read = (): FeedPlace | null => {
    if (followingRef.current) return "latest";
    const container = containerRef.current;
    const place = container && findReturnMessage(container);
    return place
      ? {
          messageId: place.element.dataset.messageId!,
          offsetTop: place.offsetTop / getFeedViewportScale(container),
        }
      : null;
  };
  const handle = useRef<FeedHandle>(null!);
  handle.current = {
    scroller: () => containerRef.current,
    read,
    isAt: (place) => {
      if (place === "latest") return followingRef.current;
      const now = read();
      return (
        now !== null &&
        now !== "latest" &&
        now.messageId === place.messageId &&
        // A long message fills several screens.
        Math.abs(now.offsetTop - place.offsetTop) < (containerRef.current?.clientHeight ?? 0) / 2
      );
    },
    returnTo: (place) => {
      onUserNavigationIntent();
      if (place === "latest") return scrollToLatest();
      const store = useStore.getState();
      store.requestScrollToMessage(sessionId, place.messageId, feedKey);
      store.setScrollToMessageLanding(sessionId, place.messageId, { offsetTop: place.offsetTop });
    },
  };
  useEffect(() => {
    const id = feedId(sessionId, threadKey, feedKey);
    const offered: FeedHandle = {
      scroller: () => handle.current.scroller(),
      read: () => handle.current.read(),
      isAt: (place) => handle.current.isAt(place),
      returnTo: (place) => handle.current.returnTo(place),
    };
    feeds.set(id, offered);
    return () => {
      if (feeds.get(id) === offered) feeds.delete(id);
    };
  }, [sessionId, threadKey, feedKey]);
}

export interface WayBack {
  /** What the user was taken to and can come back from; null when there is nowhere to go back to. */
  from: string | null;
  /**
   * Takes the user to `target` with `go`, remembering where they were reading. With `keepPlace` (still at
   * what they were taken to before) that stays the place they came from.
   */
  leaveFor: (target: string, go: () => void, keepPlace?: boolean) => void;
  goBack: () => void;
  forget: () => void;
}

/**
 * The way back to where the user was reading in the conversation above this message box. It is gone once
 * they are there again, however they got there, and when the box turns to another conversation.
 */
export function useWayBack(sessionId: string, threadKey: string): WayBack {
  const id = feedId(sessionId, threadKey, useFeedKey());
  const [saved, setSaved] = useState<{ id: string; from: string; place: FeedPlace } | null>(null);
  const trip = saved?.id === id ? saved : null;
  const forget = useCallback(() => setSaved(null), []);

  const place = trip?.place;
  useEffect(() => {
    if (!place) return;
    let left = false;
    let frame = 0;
    const check = () => {
      frame = 0;
      const there = feeds.get(id)?.isAt(place) ?? false;
      if (left && there) forget();
      left ||= !there;
    };
    // Heard at the document: a jump that loads another part of the conversation replaces the scroller.
    const onScroll = (event: Event) => {
      if (event.target === feeds.get(id)?.scroller()) frame ||= requestAnimationFrame(check);
    };
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => {
      document.removeEventListener("scroll", onScroll, true);
      cancelAnimationFrame(frame);
    };
  }, [id, place, forget]);

  return {
    from: trip?.from ?? null,
    leaveFor: (target, go, keepPlace = false) => {
      const from = (keepPlace && trip?.place) || feeds.get(id)?.read();
      setSaved(from ? { id, from: target, place: from } : null);
      go();
    },
    goBack: () => {
      if (trip) feeds.get(id)?.returnTo(trip.place);
      forget();
    },
    forget,
  };
}
