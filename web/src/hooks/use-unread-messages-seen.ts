import { useEffect, useRef, useState } from "react";
import { conversationReadable } from "../scenic/scene-look.js";
import type { SessionNotification } from "../types.js";
import { fetchUnseenMessages, reportSeenMessages } from "../utils/messages-seen.js";
import { resolveNotificationOwnerThreadKey } from "../utils/notification-thread.js";

/**
 * A leader's unread answers and reports are read once they have actually been on screen, as in
 * Slack: opening a topic or a quest no longer reads everything in it. Each is read the moment its
 * beginning shows (its first line), in whichever view shows it (its quest, its topic's
 * conversation, Main, All).
 *
 * Each message that is new to the user gets a short blue bar in the margin beside its first line:
 * an unread answer or report, and any other text of the leader's the user hasn't had on screen on any
 * device, such as commentary or a question's explanation. Those never count as unread, but without
 * a bar they looked like messages already read (Jiayi, Dec 22); the server keeps which were seen
 * (`utils/messages-seen.ts`). When the message is seen the bar turns grey with a short animation and
 * stays, so the user sees what just got read; the read marks go when the chat loses focus (another
 * chat focused, or the window losing focus). The bar takes no room, so nothing in the feed moves
 * when it appears or goes; the earlier "New" line and tags above the answer pushed the feed down
 * (Jiayi, Nov 2).
 *
 * The marker shows what the user did not watch arrive. A message that comes in while the view is
 * open and is read within its first seconds (`MARK_GRACE_MS`) gets none, as a reply arriving while
 * you chat in Slack gets none (Jiayi, Nov 1). One the view already had unread when it opened, or
 * when the page came back into view, is marked at once; one that arrives where the user isn't
 * looking (a chat that isn't focused, scrolled away) is marked once its grace runs out unread.
 *
 * Finished quests (their result is the Quest complete card, not the anchored message) and
 * results an agent sent still read when their thread is on screen (`readsWhenSeen`).
 *
 * It also reports the unread messages above the view, so a conversation opened at its latest
 * messages can say how many wait above and step up to them one at a time, nearest first.
 *
 * Only the focused chat reads (`focused`, see chat-focus.ts): an answer arriving in another chat
 * while the user works elsewhere stays unread (Jiayi, Oct 31). Scrolling a chat focuses it, so one
 * the user scrolls to reads as usual.
 */

const POLL_MS = 400;
/** A thread just opened is looked at more often, so its result reads as the user sees it. */
const OPENING_POLL_MS = 100;
const OPENING_MS = 3_000;
/** How much of a message's start must show for it to count as seen: about its first line. */
const BEGINNING_PX = 24;
/** A message counts as on screen when this much of it shows (or half of a short one). */
const MIN_VISIBLE_PX = 160;
/** Set on the element of each message with text the leader wrote: when it was written. */
const LEADER_TEXT_ATTRIBUTE = "data-leader-text-at";
/**
 * How long a message that arrives while the view is open may stay unread before it is marked: long
 * enough for one that lands on screen in the focused chat to be read first.
 */
export const MARK_GRACE_MS = 3_000;
/** Server timestamps this much older than the view count as already there when it opened. */
const ARRIVAL_CLOCK_SLACK_MS = 10_000;
/**
 * The attribute that marks a new message's element; CSS draws the bar. "true" while unread; "read" when
 * it was just read (the bar animates to grey); "seen" for a read mark put back on a re-rendered
 * element, without the animation.
 */
const MARK_ATTRIBUTE = "data-unread-answer";

/** Unread messages of the feed on screen that sit above the view. */
export interface UnreadAbove {
  count: number;
  /** The nearest of them: where a jump to the unread lands, skipping read messages in between. */
  next: SessionNotification;
}

/** Whether a notification is read by seeing its message rather than by opening its thread. */
export function readsWhenSeen(notification: SessionNotification): boolean {
  return (
    notification.category === "review" &&
    !notification.done &&
    !!notification.messageId &&
    (notification.unreadReason === "answer" || notification.unreadReason === "report")
  );
}

export function useUnreadMessagesSeen({
  sessionId,
  threadKey,
  feedKey = null,
  notifications,
  enabled,
  focused = true,
  inFeed,
  onSeen,
}: {
  sessionId: string;
  /** The thread key of the feed on screen (a quest, Main, All or a topic conversation). */
  threadKey: string;
  /**
   * The feed's own key (`SecondaryFeedContext`): null for the main view's feed, set for one beside
   * it, such as a side pane. A thread open in the main view and a side pane at once has two feeds
   * with the same session and thread; each view reads, marks and measures its own.
   */
  feedKey?: string | null;
  notifications: ReadonlyArray<SessionNotification> | undefined;
  enabled: boolean;
  /** Whether the chat is the focused one: only then does a message on screen count. */
  focused?: boolean;
  /**
   * Whether a message of this thread (a quest, or Main) shows in the feed. Without it, nothing is
   * counted above (a feed that cannot jump to it, such as one in the side column).
   */
  inFeed?: (ownerThreadKey: string) => boolean;
  onSeen: (notificationId: string) => void;
}): UnreadAbove | null {
  const latest = useRef({ notifications, onSeen, inFeed, focused });
  latest.current = { notifications, onSeen, inFeed, focused };
  const [unreadAbove, setUnreadAbove] = useState<UnreadAbove | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const reported = new Set<string>();
    // Marked messages by message ID, unread or read. Marked elements are marked again whenever the
    // feed re-renders them (a window update can replace an element).
    const marked = new Map<string, { element: HTMLElement | null; read: boolean }>();
    const mark = (id: string, element: HTMLElement | null, state: "true" | "read" | "seen") => {
      element?.setAttribute(MARK_ATTRIBUTE, state);
      marked.set(id, { element, read: state !== "true" });
    };
    const remark = (feed: HTMLElement) => {
      const stale = [...marked].filter(([, { element }]) => !element?.isConnected).map(([id]) => id);
      if (!stale.length) return;
      const found = messageElements(feed, new Set(stale));
      for (const id of stale) mark(id, found.get(id) ?? null, marked.get(id)!.read ? "seen" : "true");
    };
    // The read marks show what was just read: they go when the chat stops being the one in use.
    let inUse = false;
    const clearReadMarks = () => {
      for (const [id, { element, read }] of marked) {
        if (!read) continue;
        element?.removeAttribute(MARK_ATTRIBUTE);
        marked.delete(id);
      }
    };
    // What the view had unread when it opened, or when the page last came back into view: marked at
    // once. Anything later arrived while the user was here, and is marked only if it stays unread
    // past its grace. The server timestamp also catches answers that were there before the view
    // opened but reached this browser after (notifications loading on a fresh page).
    let openedAt = 0;
    let atOpen: Set<string> | null = null;
    // Both by message ID, as `leaderText` is.
    const arrivedAt = new Map<string, number>();
    const markable = (id: string, timestamp: number, now: number) =>
      atOpen!.has(id) ||
      timestamp < openedAt - ARRIVAL_CLOCK_SLACK_MS ||
      now - (arrivedAt.get(id) ?? now) >= MARK_GRACE_MS;
    // The leader's messages the feed has shown: whether the user has had each on screen, as the
    // server says ("asked" until it answers).
    let closed = false;
    const leaderText = new Map<string, "asked" | "unseen" | "seen">();
    const askAbout = async (messages: Map<string, number>) => {
      for (const id of messages.keys()) leaderText.set(id, "asked");
      const unseen = await fetchUnseenMessages(sessionId, messages);
      for (const id of messages.keys()) leaderText.set(id, unseen.has(id) ? "unseen" : "seen");
      if (!closed && unseen.size) poll();
    };

    const poll = () => {
      const inUseNow = conversationReadable() && latest.current.focused && document.hasFocus();
      if (inUse && !inUseNow) clearReadMarks();
      inUse = inUseNow;
      if (!conversationReadable()) {
        // Coming back is like opening the view: what arrived meanwhile wasn't watched.
        atOpen = null;
        return;
      }
      const feed = visibleFeed(sessionId, threadKey, feedKey);
      if (!feed) {
        // Its messages are still loading, or the view is off screen: it opens once the feed shows.
        atOpen = null;
        return;
      }
      const now = Date.now();
      const unread = (latest.current.notifications ?? []).filter(readsWhenSeen);
      const written = leaderTextTimes(feed);
      // What may be new to the user, by message ID, with when it was written.
      const candidates = new Map([
        ...unread.map((notification) => [notification.messageId!, notification.timestamp] as const),
        ...written,
      ]);
      if (!atOpen) {
        atOpen = new Set(candidates.keys());
        openedAt = now;
      }
      for (const id of candidates.keys()) if (!arrivedAt.has(id)) arrivedAt.set(id, now);
      const unknown = new Map([...written].filter(([id]) => !leaderText.has(id)));
      if (unknown.size) void askAbout(unknown);
      remark(feed);
      const unreadIds = new Set(
        unread.filter((notification) => !reported.has(notification.id)).map((notification) => notification.messageId!),
      );
      const isNew = (id: string) => unreadIds.has(id) || leaderText.get(id) === "unseen";
      // Answers read elsewhere (replying, another browser) show as read too.
      for (const [id, { element, read }] of marked) if (!read && !isNew(id)) mark(id, element, "read");
      const elements = messageElements(feed, new Set([...candidates.keys()].filter(isNew)));
      for (const [id, element] of elements)
        if (!marked.has(id) && markable(id, candidates.get(id)!, now)) mark(id, element, "true");
      const view = feed.getBoundingClientRect();
      const seen = new Map<string, number>();
      for (const [id, element] of latest.current.focused ? elements : []) {
        if (!beginningOnScreen(element, view)) continue;
        for (const notification of unread) {
          if (notification.messageId !== id || reported.has(notification.id)) continue;
          reported.add(notification.id);
          latest.current.onSeen(notification.id);
        }
        if (leaderText.get(id) === "unseen") {
          leaderText.set(id, "seen");
          seen.set(id, candidates.get(id)!);
        }
        // An answer read before the server said it was unseen already has its read mark.
        const markedNow = marked.get(id);
        if (markedNow && !markedNow.read) mark(id, markedNow.element, "read");
      }
      if (seen.size) reportSeenMessages(sessionId, seen);
      const unseen = unread.filter((notification) => !reported.has(notification.id));
      const inFeed = latest.current.inFeed;
      const above = inFeed ? findUnreadAbove(feed, view, elements, unseen, inFeed) : null;
      setUnreadAbove((current) =>
        current?.count === above?.count && current?.next.id === above?.next.id ? current : above,
      );
    };
    const mountedAt = Date.now();
    let timer: ReturnType<typeof setTimeout>;
    const pollAgain = () => {
      timer = setTimeout(pollAgain, Date.now() - mountedAt < OPENING_MS ? OPENING_POLL_MS : POLL_MS);
      poll();
    };
    pollAgain();
    return () => {
      closed = true;
      clearTimeout(timer);
      for (const { element } of marked.values()) element?.removeAttribute(MARK_ATTRIBUTE);
      setUnreadAbove(null);
    };
  }, [enabled, feedKey, sessionId, threadKey]);

  return unreadAbove;
}

function findUnreadAbove(
  feed: HTMLElement,
  view: DOMRect,
  elements: Map<string, HTMLElement>,
  unread: SessionNotification[],
  inFeed: (ownerThreadKey: string) => boolean,
): UnreadAbove | null {
  // A message not in the loaded window is older than it, unless a newer section is unloaded.
  const newerUnloaded = feed.dataset.feedHasNewer === "true";
  const above = unread
    .filter((notification) => inFeed(resolveNotificationOwnerThreadKey(notification)))
    .filter((notification) => {
      const element = elements.get(notification.messageId!);
      if (!element) return !newerUnloaded;
      return !onScreen(element, view) && element.getBoundingClientRect().top < view.top;
    });
  if (!above.length) return null;
  // The nearest: the lowest loaded one, else (all above the loaded window) the newest.
  const loaded = above.filter((notification) => elements.has(notification.messageId!));
  const next = loaded.length
    ? loaded.reduce((a, b) =>
        elements.get(a.messageId!)!.getBoundingClientRect().top >=
        elements.get(b.messageId!)!.getBoundingClientRect().top
          ? a
          : b,
      )
    : above.reduce((a, b) => (a.timestamp >= b.timestamp ? a : b));
  return { count: above.length, next };
}

function visibleFeed(sessionId: string, threadKey: string, feedKey: string | null): HTMLElement | null {
  const key = threadKey.toLowerCase();
  for (const feed of document.querySelectorAll<HTMLElement>('[data-testid="message-feed-scroll-container"]')) {
    if (feed.dataset.feedSessionId !== sessionId || feed.dataset.feedThreadKey?.toLowerCase() !== key) continue;
    // Matching the session and thread alone found the main view's feed for a side pane showing the
    // same thread: the pane then never read its own answers, and kept their marks and "N new".
    if ((feed.dataset.feedKey ?? null) !== feedKey) continue;
    if (feed.offsetParent || feed.getClientRects().length > 0) return feed;
  }
  return null;
}

/** The messages with text the leader wrote that the feed shows, by ID, with when each was written. */
function leaderTextTimes(feed: HTMLElement): Map<string, number> {
  const times = new Map<string, number>();
  for (const element of feed.querySelectorAll<HTMLElement>(`[${LEADER_TEXT_ATTRIBUTE}]`)) {
    const id = element.dataset.messageId;
    if (id) times.set(id, Number(element.getAttribute(LEADER_TEXT_ATTRIBUTE)));
  }
  return times;
}

/**
 * The feed's elements for these message IDs (the first element of each). A message shown only as a
 * note that it continued in another thread (`MovedMessage`) is not on screen itself.
 */
function messageElements(feed: HTMLElement, ids: ReadonlySet<string>): Map<string, HTMLElement> {
  const found = new Map<string, HTMLElement>();
  for (const element of feed.querySelectorAll<HTMLElement>("[data-message-id]")) {
    const id = element.dataset.messageId;
    if (!id || !ids.has(id) || found.has(id)) continue;
    if (!element.querySelector('[data-moved-message="folded"]')) found.set(id, element);
  }
  return found;
}

/** Whether a message's beginning (about its first line) shows in the view. */
function beginningOnScreen(element: HTMLElement, view: DOMRect): boolean {
  const rect = element.getBoundingClientRect();
  return (
    rect.height > 0 && rect.top >= view.top - 1 && rect.top + Math.min(BEGINNING_PX, rect.height) <= view.bottom + 1
  );
}

function onScreen(element: HTMLElement, view: DOMRect): boolean {
  const rect = element.getBoundingClientRect();
  const shown = Math.min(rect.bottom, view.bottom) - Math.max(rect.top, view.top);
  return shown > 0 && shown >= Math.min(MIN_VISIBLE_PX, rect.height * 0.5);
}
