import { useLayoutEffect, useRef, type ReactNode } from "react";
import { useStore } from "../store.js";
import { CodexSubagentFeedControl } from "./CodexSubagentFeedControl.js";
import { BackgroundChip, type LiveBackgroundWork } from "./BackgroundChip.js";

/**
 * The chips floating at the feed's top: what agents do without the user (`BackgroundChip`, the Codex sub-agents,
 * a quest's phase and batches), small, in one frame on one line at the right, where they cover least. What the
 * user acts on or navigates with floats at the feed's bottom instead (`FeedStatusPill`), and so does what is
 * wrong with a session. What its running turn is doing shows under the newest message (`TurnLine`). The one exception is the "N unread" pill, which shows here, where what it leads to is.
 *
 * The feed's day pill sits centered at the top too, under a quest's chips and else on the row.
 */
/** Space between the chips and the feed's first content. */
const TOP_ROOM_GAP_PX = 8;
/**
 * The room every feed keeps at its top, one row of chips (the row's offset, a chip and the gap), even
 * without chips: chips that come and go during a turn would otherwise move a short conversation down
 * and back each time (Jiayi, Nov 14: one extra line of overscroll).
 */
export const ONE_ROW_TOP_ROOM_PX = 44;

export function MessageFeedTopControls({
  sessionId,
  threadKey,
  live,
  showCodexSubagents = true,
  dayPill,
  screenPreview,
  questChips,
  onTopRoomChange,
  belowPinnedStrip = false,
}: {
  sessionId: string;
  threadKey?: string;
  live?: LiveBackgroundWork;
  showCodexSubagents?: boolean;
  /** The feed's day pill (`MessageFeedDayPill`), which renders nothing when it has no day to show. */
  dayPill?: ReactNode;
  screenPreview?: ReactNode;
  /**
   * A leader's quest thread: its quest's phase, worker and waits, floating at the feed's top right
   * (Jiayi, Nov 1: the right edge covers less, and the phase chip ends the group there).
   */
  questChips?: ReactNode;
  /**
   * The room the feed keeps above its earliest content (px): one row of chips, or the chips' height
   * when they are taller, so scrolled to the top no chip covers the first line. 0 below a pinned
   * strip, where the controls start under the strip instead.
   */
  onTopRoomChange?: (px: number) => void;
  /**
   * In a topic conversation: start below the quest strip pinned at the feed's top (its height is
   * the overlay's `--feed-pinned-top`), also below the first strip where it sits at the top of the
   * feed before it pins, one feed padding and the strip's top margin lower. In any feed the controls also start below a
   * pinned report collapse bar (`--feed-pinned-bar`); see `useFeedPinnedTop`.
   */
  belowPinnedStrip?: boolean;
}) {
  const hasCodexSubagentData = useStore(
    (state) => (state.sessions.get(sessionId)?.codex_native_subagents?.children.length ?? 0) > 0,
  );
  const hasCodexSubagents = showCodexSubagents && hasCodexSubagentData;
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const rowRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (!onTopRoomChange) return;
    const overlay = overlayRef.current;
    const row = rowRef.current;
    if (belowPinnedStrip || !overlay || !row) {
      onTopRoomChange(belowPinnedStrip ? 0 : ONE_ROW_TOP_ROOM_PX);
      return;
    }
    // Measured without a pinned report bar the controls moved below: that is room while scrolling
    // through a report, not at the feed's top.
    const report = () => {
      const bar = Number.parseFloat(getComputedStyle(overlay).getPropertyValue("--feed-pinned-bar")) || 0;
      onTopRoomChange(Math.max(ONE_ROW_TOP_ROOM_PX, overlay.offsetTop - bar + row.offsetHeight + TOP_ROOM_GAP_PX));
    };
    report();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(report);
    observer.observe(row);
    return () => observer.disconnect();
  }, [belowPinnedStrip, onTopRoomChange]);

  // Quest chips can be as wide as the pill's place, so the pill goes under them.
  const pillOnOwnLine = !!questChips;

  const row = (
    <div ref={rowRef} className="flex min-w-0 justify-end" data-testid="message-feed-top-controls">
      <div
        className="pointer-events-auto inline-flex min-w-0 max-w-full items-center gap-1 rounded-lg border border-cc-border/60 bg-cc-bg/90 px-1 py-0.5 text-xs shadow-sm backdrop-blur empty:hidden"
        data-testid="feed-background-chips"
      >
        <BackgroundChip sessionId={sessionId} {...(threadKey ? { threadKey } : {})} {...(live ? { live } : {})} />
        {hasCodexSubagents && <CodexSubagentFeedControl sessionId={sessionId} />}
        {questChips}
      </div>
    </div>
  );

  return (
    <div
      className={`pointer-events-none absolute inset-x-2 z-20 flex min-w-0 flex-col gap-1.5 sm:inset-x-3 ${
        belowPinnedStrip
          ? "top-[calc(var(--feed-pinned-top)+var(--feed-pinned-bar,0px)+1.5rem)] sm:top-[calc(var(--feed-pinned-top)+var(--feed-pinned-bar,0px)+2rem)]"
          : // Close under the strip above (Jiayi, Nov 1): a small gap, not a feed padding's worth.
            "top-[calc(var(--feed-pinned-bar,0px)+0.25rem)] sm:top-[calc(var(--feed-pinned-bar,0px)+0.375rem)]"
      }`}
      ref={overlayRef}
      data-testid="message-feed-top-overlay"
    >
      {row}
      {screenPreview && <div className={"absolute inset-x-0 top-full mt-1"}>{screenPreview}</div>}
      {dayPill && (
        <div className={`flex justify-center ${pillOnOwnLine ? "" : "absolute inset-x-0 top-0"}`}>{dayPill}</div>
      )}
    </div>
  );
}
