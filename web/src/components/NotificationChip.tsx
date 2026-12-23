import { isQuietNotification } from "../../shared/quiet-notification.js";
import { getShortcutTitle } from "../shortcuts.js";
import { useState, useCallback, useEffect, useLayoutEffect, useMemo, useRef, type CSSProperties } from "react";
import { useStore } from "../store.js";
import type { SessionNotification } from "../types.js";
import { isActionableSessionNotification } from "../notification-status.js";
import { useSessionAttention, type SessionAttentionPreview } from "../hooks/useSessionAttention.js";
import { useOutsidePress } from "../hooks/useOutsidePress.js";
import { attentionRowKind } from "../utils/attention-threads.js";
import { navigateToNotification } from "../utils/notification-navigation.js";
import { ATTENTION_KIND_TITLE, AttentionKindIcon, BellIcon, NextChevron, attentionTone } from "./AttentionKind.js";
import { createPortal } from "./conversation-portal.js";
import { LeaderThreadsList } from "./sidebar-threads/LeaderThreadsList.js";
import { LONG_PRESS_TARGET_CLASS, useLongPress } from "../hooks/useLongPress.js";

const EMPTY: SessionNotification[] = [];
/** The list's widest and tallest, as the top bar's; inside a narrow feed it takes what fits. */
const LIST_MAX_WIDTH_PX = 448;
const LIST_MAX_HEIGHT_PX = 576;
/** Between the chip and the list, and between the list and the feed's edges. */
const LIST_GAP_PX = 8;

function useNotifications(sessionId: string) {
  const all = useStore((s) => s.sessionNotifications?.get(sessionId)) ?? EMPTY;
  const open = useMemo(
    () => all.filter((n) => isActionableSessionNotification(n) && n.category === "needs-input" && !n.done),
    [all],
  );
  const active = useMemo(() => open.filter((n) => !isQuietNotification(n)), [open]);
  const muted = useMemo(() => open.filter((n) => isQuietNotification(n)), [open]);
  return { active, muted };
}

// ─── Notification Chip (floating pill) ───────────────────────────────────────

/**
 * Dispatched by the "Next Item in This Session" keyboard shortcut, with the session on screen
 * as `detail.sessionId`; that session's chip takes the step.
 */
export const ATTENTION_NEXT_IN_SESSION_EVENT = "takode:attention-next-in-session";

/**
 * Floating attention chip: a one-tap "next" button for this session. Each tap opens the next item that
 * needs the user here, walking a leader's Your turn and To read as its lists show them and wrapping at
 * the end; the label shows the row's place, and its colour what comes next. A leader with nothing left
 * offers what waits in the others. Long-press (phone) or right-click (desktop) opens the leader's
 * threads. In a session without threads whose only questions are quiet (muted, snoozed or in Later), it
 * says how many, and a tap opens the first.
 * `attentionPreview` supplies fixed Notify Me and unread data for the Playground.
 */
export function NotificationChip({
  sessionId,
  attentionPreview,
}: {
  sessionId: string;
  attentionPreview?: SessionAttentionPreview;
}) {
  const { active, muted } = useNotifications(sessionId);
  const { next, goNext, rows, elsewhere } = useSessionAttention(sessionId, active, attentionPreview);
  const isLeader = useStore((s) => !!s.sdkSessions.find((entry) => entry.sessionId === sessionId)?.isOrchestrator);
  const [open, setOpen] = useState(false);
  const chipRef = useRef<HTMLDivElement>(null);
  const shortcutSettings = useStore((state) => state.shortcutSettings);
  const shortcutPlatform = typeof navigator === "undefined" ? undefined : navigator.platform;
  const place = next ? rows.findIndex((row) => row.items.some((item) => item.key === next.item.key)) : -1;
  const longPress = useLongPress(isLeader ? () => setOpen(true) : undefined);

  const close = useCallback(() => setOpen(false), []);
  const step = next ? goNext : elsewhere?.openFirst;
  const activate = () => {
    if (!step) {
      if (isLeader) setOpen((shown) => !shown);
      else navigateToNotification(sessionId, muted[0]!, useStore.getState().sdkSessions);
      return;
    }
    setOpen(false);
    step();
  };

  // The shortcut steps like a tap, but with nothing to step through it does nothing:
  // opening the list from the keyboard would only cover the feed.
  useEffect(() => {
    const onShortcut = (event: Event) => {
      if ((event as CustomEvent<{ sessionId?: string }>).detail?.sessionId !== sessionId || !step) return;
      setOpen(false);
      step();
    };
    window.addEventListener(ATTENTION_NEXT_IN_SESSION_EVENT, onShortcut);
    return () => window.removeEventListener(ATTENTION_NEXT_IN_SESSION_EVENT, onShortcut);
  }, [step, sessionId]);

  // A leader that is done has no chip; its open list stays when the last row clears, and says so.
  if (!step && !open && (isLeader || muted.length === 0)) return null;

  const kind = next ? attentionRowKind(rows[place]!) : (elsewhere?.kind ?? null);
  const tone = kind ? attentionTone(kind) : null;
  const listHint = isLeader ? ". Right-click or long-press for the list." : "";
  const elsewhereText =
    elsewhere && `${elsewhere.count} more ${elsewhere.leadersOnly ? "in other leaders" : "elsewhere"}`;
  return (
    <>
      <div ref={chipRef} data-testid="session-attention-chip" className="pointer-events-auto relative inline-flex">
        <button
          type="button"
          {...longPress.handlers}
          style={longPress.pressStyle}
          onClick={activate}
          aria-label={
            next
              ? `Go to the next item that needs attention in this session: ${ATTENTION_KIND_TITLE[kind!]}, ${place + 1} of ${rows.length}${listHint}`
              : elsewhereText
                ? `Nothing left here. Go on with ${elsewhereText}${listHint}`
                : isLeader
                  ? "Nothing left here"
                  : `${muted.length} quiet ${muted.length === 1 ? "question" : "questions"} here`
          }
          title={
            next
              ? getShortcutTitle(
                  `Next item that needs attention here: ${ATTENTION_KIND_TITLE[kind!].toLowerCase()}`,
                  shortcutSettings,
                  "next_attention",
                  shortcutPlatform,
                ) + listHint
              : elsewhereText
                ? `This leader is done. ${elsewhereText}: go on with the first one${listHint}`
                : "Questions you muted, snoozed or put in Later"
          }
          data-testid={next ? "session-attention-next" : elsewhere ? "session-attention-elsewhere" : undefined}
          data-kind={kind ?? undefined}
          aria-expanded={isLeader ? open : undefined}
          className={`relative inline-flex max-w-[min(18rem,calc(100vw-2.75rem))] items-center gap-1.5 overflow-hidden whitespace-nowrap rounded-[18px] border bg-cc-card/95 py-1 pl-2.5 pr-1.5 text-[11px] text-cc-muted font-mono-code shadow-[0_10px_30px_rgba(0,0,0,0.22)] backdrop-blur-md transition-colors hover:border-cc-muted/35 cursor-pointer ${LONG_PRESS_TARGET_CLASS} ${
            tone ? tone.border : "border-cc-border pr-2.5"
          }`}
        >
          <span className="pointer-events-none absolute inset-0 bg-cc-hover/20" />
          {kind ? (
            <>
              <span className="relative inline-flex">
                <AttentionKindIcon kind={kind} />
              </span>
              {next ? (
                <>
                  <span className="relative tabular-nums text-cc-fg/95" data-testid="session-attention-position">
                    {place + 1}/{rows.length}
                  </span>
                  <span className="relative text-cc-muted">·</span>
                  {/* "Next" rather than the kind ("needs input" was long); the tinted icon tells the kinds apart. */}
                  <span className={`relative ${tone!.text}`}>Next</span>
                </>
              ) : (
                <span className={`relative ${tone!.text}`}>{elsewhereText}</span>
              )}
              <span className={`relative ${tone!.text}`}>
                <NextChevron />
              </span>
            </>
          ) : (
            <span className="relative inline-flex items-center gap-1" data-testid="notification-chip-quiet">
              <BellIcon className="h-3.5 w-3.5 shrink-0" />
              <span>{isLeader ? "All caught up" : `${muted.length} later`}</span>
            </span>
          )}
        </button>
      </div>
      {open && <LeaderListAtChip leaderId={sessionId} chip={chipRef.current} onClose={close} />}
    </>
  );
}

/** The leader's threads (the Threads list for this leader alone), opening upward from its Next chip. */
function LeaderListAtChip({
  leaderId,
  chip,
  onClose,
}: {
  leaderId: string;
  chip: HTMLElement | null;
  onClose: () => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const style = useChipListPosition(chip);
  // Its row menus and hover cards open in their own layers; using them keeps it open.
  useOutsidePress([panelRef, chip, "[data-context-menu]", "[data-testid='thread-hover-card']"], onClose);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return createPortal(
    <div
      ref={panelRef}
      role="dialog"
      aria-label="This leader's threads"
      data-testid="session-attention-list"
      style={style}
      className="fixed z-50 flex flex-col overflow-hidden rounded-2xl border border-cc-border bg-cc-sidebar font-sans-ui shadow-[0_25px_60px_rgba(0,0,0,0.5)]"
    >
      {/* The rows scroll in here, not in the rounded box: Chrome then dropped part of the painting behind it. */}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5">
        <LeaderThreadsList leaderId={leaderId} onOpened={onClose} />
      </div>
    </div>,
    document.body,
  );
}

/**
 * Where the chip's list goes: inside the chat feed, right-aligned with the chip and opening
 * upward from it, no wider or taller than the feed allows, so it never covers the side column.
 * The chip sits in the feed's floating stack, whose parent is the feed's box.
 */
function useChipListPosition(chip: HTMLElement | null): CSSProperties {
  const [style, setStyle] = useState<CSSProperties>({});
  useLayoutEffect(() => {
    if (!chip) return;
    const feed = chip.closest("[data-feed-floating-stack]")?.parentElement ?? null;
    const update = () => {
      const chipBox = chip.getBoundingClientRect();
      const viewportWidth = window.innerWidth || document.documentElement.clientWidth;
      const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
      const feedBox = feed?.getBoundingClientRect() ?? { left: 0, top: 0 };
      setStyle({
        right: Math.max(LIST_GAP_PX, viewportWidth - chipBox.right),
        bottom: viewportHeight - chipBox.top + LIST_GAP_PX,
        width: Math.min(LIST_MAX_WIDTH_PX, chipBox.right - feedBox.left - LIST_GAP_PX),
        maxHeight: Math.min(LIST_MAX_HEIGHT_PX, chipBox.top - feedBox.top - 2 * LIST_GAP_PX),
      });
    };
    update();
    window.addEventListener("resize", update);
    // A page that scrolls under it (the Playground, a phone's visual viewport) moves the chip.
    window.addEventListener("scroll", update, true);
    window.visualViewport?.addEventListener("resize", update);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    observer?.observe(chip);
    if (feed) observer?.observe(feed);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
      window.visualViewport?.removeEventListener("resize", update);
      observer?.disconnect();
    };
  }, [chip]);
  return style;
}
