/**
 * Where the conversation covers the scene: the messages' sheets, the box you type in and the strip
 * above the feed. A scene can keep small moving things from being cut off at their edges.
 */

export interface Sheet {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const FEED = '[data-testid="message-feed-scroll-container"]';
/** What has paper of its own (see `scenic.css`): a turn's items, a bubble, the chips and Home's list. */
const SHEETS = [
  '.turn-container > :not(:first-child:has([data-testid="user-message-bubble"]), [data-feed-thread-status-footer])',
  '[data-testid="user-message-bubble"]',
  "[data-thread-status-chip]",
  "[data-home-sheet]",
].join(",");
const COMPOSER = '[data-testid="composer-minimizer"]';
/** Messages come and go rarely; where they are is read at every frame, since they scroll. */
const LOOK_AGAIN_SECONDS = 1;

/** Returns a reader of the sheets over `canvas`, in its pixels, whose pane holds the conversations. */
export function paperOver(canvas: HTMLElement): (now: number) => Sheet[] {
  let lookedAt = Number.NEGATIVE_INFINITY;
  let feed: Element | null = null;
  let elements: Element[] = [];
  const look = () => {
    const pane = canvas.parentElement?.parentElement;
    // Conversations viewed recently stay in the page, hidden.
    const shown = (selector: string) =>
      [...(pane?.querySelectorAll(selector) ?? [])].find(
        (element) => getComputedStyle(element).visibility !== "hidden",
      );
    feed = shown(FEED) ?? null;
    const composer = shown(COMPOSER);
    elements = [...(feed?.querySelectorAll(SHEETS) ?? []), ...(composer ? [composer] : [])];
  };
  return (now) => {
    if (now - lookedAt >= LOOK_AGAIN_SECONDS) {
      lookedAt = now;
      look();
    }
    if (!feed) return [];
    const origin = canvas.getBoundingClientRect();
    const sheets: Sheet[] = [
      // Above the feed: the tabs and the thread's title.
      { left: 0, top: -origin.height, right: origin.width, bottom: feed.getBoundingClientRect().top - origin.top },
    ];
    for (const element of elements) {
      const { left, top, right, bottom } = element.getBoundingClientRect();
      if (right <= left || bottom < origin.top || top > origin.bottom) continue;
      sheets.push({
        left: left - origin.left,
        top: top - origin.top,
        right: right - origin.left,
        bottom: bottom - origin.top,
      });
    }
    return sheets;
  };
}
