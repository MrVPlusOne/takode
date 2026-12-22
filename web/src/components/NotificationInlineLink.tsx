import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { createHoverPreviewPortal } from "./HoverPreview.js";
import { useStore } from "../store.js";
import { useSdkSessionRow } from "../hooks/useSdkSessionRow.js";
import { navigateToNotification } from "../utils/notification-navigation.js";
import { getNotificationTitle } from "../utils/notification-source-context.js";
import { navigateToSession, sessionHash } from "../utils/routing.js";
import { useHoverCardsSuppressed } from "./hover-card-suppression-context.js";
import {
  loadLinkedNotification,
  notificationLinkState,
  notificationLinkStatusLabel,
  NOTIFICATION_LINK_STATE_LABELS,
  useLinkedNotification,
  type LinkedNotification,
  type NotificationLinkState,
} from "../utils/question-link-state.js";
import { LinkStatusMarker, type LinkMarkerLook } from "./LinkStatusMarker.js";

/**
 * Inline link for `session:<num>:notification:<n>` hrefs. The notification comes, live, from the
 * store when that session is loaded, else from the server. A bell before the words and a word after them
 * say whether the question still waits on the user or has been answered, so a list of questions can be
 * read without opening each. Clicking opens the notification card in its owner thread.
 */
export function NotificationInlineLink({
  sessionNum,
  notificationId,
  children,
  className,
  stopPropagation = false,
  onNavigate,
}: {
  sessionNum: number;
  notificationId: string;
  children: ReactNode;
  className?: string;
  stopPropagation?: boolean;
  onNavigate?: () => void;
}) {
  const hoverCardsSuppressed = useHoverCardsSuppressed();
  const sessionInfo = useSdkSessionRow(null, sessionNum);
  const sessionId = sessionInfo?.sessionId ?? null;
  const lookup = useLinkedNotification(sessionId, notificationId, sessionInfo?.notificationStatusVersion);
  const [hoverRect, setHoverRect] = useState<DOMRect | null>(null);
  const hideHoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (hideHoverTimerRef.current) clearTimeout(hideHoverTimerRef.current);
    },
    [],
  );

  function handleMouseEnter(e: MouseEvent<HTMLAnchorElement>) {
    if (!sessionId) return;
    if (hideHoverTimerRef.current) clearTimeout(hideHoverTimerRef.current);
    setHoverRect(e.currentTarget.getBoundingClientRect());
  }

  function handleMouseLeave() {
    if (hideHoverTimerRef.current) clearTimeout(hideHoverTimerRef.current);
    hideHoverTimerRef.current = setTimeout(() => setHoverRect(null), 100);
  }

  async function handleClick(e: MouseEvent<HTMLAnchorElement>) {
    e.preventDefault();
    if (stopPropagation) e.stopPropagation();
    if (!sessionId) return;
    const linked = lookup ?? (await loadLinkedNotification(sessionId, notificationId));
    if (linked && linked !== "missing") navigateToNotification(sessionId, linked, useStore.getState().sdkSessions);
    else navigateToSession(sessionId);
    onNavigate?.();
  }

  return (
    <>
      <a
        href={sessionId ? sessionHash(sessionNum) : undefined}
        onClick={(e) => void handleClick(e)}
        onMouseEnter={hoverCardsSuppressed ? undefined : handleMouseEnter}
        onMouseLeave={hoverCardsSuppressed ? undefined : handleMouseLeave}
        className={sessionId ? (className ?? "text-cc-primary hover:underline") : "text-cc-muted"}
        title={sessionId ? `Open notification in session #${sessionNum}` : `Session #${sessionNum} not found`}
        // Its hover card says more than a tooltip would, and in the same place.
        data-tooltip={hoverCardsSuppressed ? undefined : "off"}
        data-testid="notification-inline-link"
      >
        {sessionId ? <LinkedNotificationStatus notification={lookup}>{children}</LinkedNotificationStatus> : children}
      </a>
      {!hoverCardsSuppressed && sessionId && hoverRect && (
        <NotificationLinkHoverCard
          anchorRect={hoverRect}
          sessionLabel={sessionInfo?.name ? `#${sessionNum} ${sessionInfo.name}` : `#${sessionNum}`}
          lookup={lookup}
          onMouseEnter={() => hideHoverTimerRef.current && clearTimeout(hideHoverTimerRef.current)}
          onMouseLeave={() => setHoverRect(null)}
        />
      )}
    </>
  );
}

const STATE_LOOKS: Record<NotificationLinkState, LinkMarkerLook> = {
  waiting: { shape: "waiting", color: "text-cc-attention" },
  later: { shape: "later", color: "text-cc-muted" },
  answered: { shape: "done", color: "text-emerald-500" },
  dismissed: { shape: "done", color: "text-cc-muted" },
  replaced: { shape: "missing", color: "text-cc-muted" },
  unread: { shape: "started", color: "text-cc-info" },
  read: { shape: "done", color: "text-cc-muted" },
};

/** The link's words between its state's symbol and its name: amber while it waits on the user, else quiet. */
function LinkedNotificationStatus({
  notification,
  children,
}: {
  notification: LinkedNotification | null;
  children: ReactNode;
}) {
  const state = notification && notification !== "missing" ? notificationLinkState(notification) : null;
  const look = state ? STATE_LOOKS[state] : notification === "missing" ? STATE_LOOKS.replaced : null;
  return (
    <>
      <LinkStatusMarker
        {...look}
        testId="notification-link-marker"
        status={state ?? (notification ? "missing" : "loading")}
      />
      {children}
      {/* While it loads, room for the usual word ("Your turn" and "Answered" are equally wide), so nothing moves. */}
      <span className="select-none">
        {/* Keeps the word on the line its link ends on. */}
        {"\u2060"}
        <span
          className={`ml-[0.4em] whitespace-nowrap text-[0.8em] font-normal ${
            notification ? "" : "inline-block min-w-[4.6em]"
          } ${state === "waiting" ? "text-cc-attention" : "text-cc-muted"}`}
          data-testid="notification-link-state"
        >
          {state ? NOTIFICATION_LINK_STATE_LABELS[state] : notification === "missing" ? "Not found" : ""}
        </span>
      </span>
    </>
  );
}

function NotificationLinkHoverCard({
  anchorRect,
  sessionLabel,
  lookup,
  onMouseEnter,
  onMouseLeave,
}: {
  anchorRect: DOMRect;
  sessionLabel: string;
  lookup: LinkedNotification | null;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  const zoomLevel = useStore((state) => state.zoomLevel ?? 1);
  const cardWidth = 320;
  const gap = 4;

  useLayoutEffect(() => {
    const el = cardRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.right > window.innerWidth - 8) el.style.left = `${Math.max(8, anchorRect.left - cardWidth - gap)}px`;
    if (rect.bottom > window.innerHeight - 8) el.style.top = `${Math.max(8, window.innerHeight - rect.height - 8)}px`;
  }, [anchorRect, lookup]);

  const notification = lookup === "missing" ? null : lookup;
  const status = notification ? notificationLinkStatusLabel(notification) : null;
  const questionPrompts = notification?.questions?.map((question) => question.prompt) ?? [];

  return createHoverPreviewPortal(
    <div
      ref={cardRef}
      className="fixed z-50 pointer-events-auto hidden-on-touch"
      style={{
        left: anchorRect.right + gap,
        top: anchorRect.top,
        width: cardWidth,
        transform: `scale(${zoomLevel})`,
        transformOrigin: "top left",
      }}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      data-testid="notification-link-hover-card"
    >
      <div className="rounded-xl border border-cc-border bg-cc-card px-4 py-3 shadow-xl">
        <div className="flex items-center justify-between gap-3 text-[11px] text-cc-muted">
          <span className="truncate">
            {notification?.category === "review" ? "Review" : "Needs input"} · {sessionLabel}
          </span>
          {status && (
            <span
              className={`shrink-0 rounded-full px-2 py-0.5 ${
                notification && notificationLinkState(notification) === "waiting"
                  ? "bg-cc-warning/15 text-cc-warning"
                  : "bg-cc-hover text-cc-muted"
              }`}
            >
              {status}
            </span>
          )}
        </div>
        {!lookup ? (
          <div className="mt-2 text-[12px] italic text-cc-muted/70">Loading notification…</div>
        ) : !notification ? (
          <div className="mt-2 text-[12px] italic text-cc-muted/70">Notification unavailable.</div>
        ) : (
          <>
            <div className="mt-1.5 text-[13px] font-semibold leading-snug text-cc-fg">
              {getNotificationTitle(notification)}
            </div>
            {questionPrompts.length > 0 && (
              <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-[12px] text-cc-fg/80">
                {questionPrompts.map((prompt) => (
                  <li key={prompt}>{prompt}</li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}
