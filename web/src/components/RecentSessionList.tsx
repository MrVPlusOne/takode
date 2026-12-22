import { useEffect, useRef, useState, type ReactNode } from "react";
import { createHoverPreviewPortal } from "./HoverPreview.js";
import type { RecentSessionNode } from "../utils/recent-sessions.js";
import { PENDING_TREE_GROUP_ID, type TreeViewGroupData } from "../utils/tree-grouping.js";
import type { HerdGroupBadgeTheme } from "../utils/herd-group-theme.js";
import { useOutsidePress } from "../hooks/useOutsidePress.js";
import { StatusCountDots } from "./SessionItem.js";
import { SessionSpacesEditor } from "./SessionSpacesEditor.js";
import { SessionTreeNodeCard, type SessionTreeRowProps } from "./SessionTreeNodeCard.js";
import { TOUCH_MENU_CONTAINER_CLASS, TOUCH_MENU_ITEM_CLASS } from "./ContextMenu.js";

interface RecentSessionListProps {
  nodes: RecentSessionNode[];
  currentSessionId: string | null;
  recentlyRenamed: Set<string>;
  sessionAttention: Map<string, "action" | "error" | "review" | null>;
  herdGroupBadgeThemes: Map<string, HerdGroupBadgeTheme>;
  rowProps: SessionTreeRowProps;
}

/** The Recent sidebar view: every space's cards in one list, newest interaction first. */
export function RecentSessionList({
  nodes,
  currentSessionId,
  recentlyRenamed,
  sessionAttention,
  herdGroupBadgeThemes,
  rowProps,
}: RecentSessionListProps) {
  return (
    <div className="space-y-0.5">
      {nodes.map((node) => (
        <SessionTreeNodeCard
          key={node.leader.id}
          node={node}
          currentSessionId={currentSessionId}
          recentlyRenamed={recentlyRenamed}
          sessionAttention={sessionAttention}
          herdGroupBadgeThemes={herdGroupBadgeThemes}
          spaceLabel={node.spaceName}
          rowProps={rowProps}
        />
      ))}
    </div>
  );
}

/**
 * Status totals across every Session Space, with the per-space breakdown on hover (mouse) or tap
 * (touch); a click keeps it open, where its Edit manages the spaces (`SessionSpacesEditor`).
 */
export function RecentSpacesStatus({
  spaces,
  hideUnread = false,
}: {
  spaces: TreeViewGroupData[];
  /**
   * Leave out the unread counts: in the Threads view they count sessions while the list counts
   * threads, so a leader with five unread threads showed "1" (Jiayi, Nov 23: "just confusing").
   */
  hideUnread?: boolean;
}) {
  const popover = useAnchoredPopover();
  const lastPointerType = useRef<string>("mouse");
  // Kept open by a click, so the mouse can leave the button for the menu's controls.
  const pinned = useRef(false);
  if (!popover.isOpen) pinned.current = false;
  const listed = listedSpaces(spaces);
  const statusOf = (space: TreeViewGroupData) => ({ ...spaceStatus(space), ...(hideUnread ? { unread: 0 } : {}) });
  const totals = listed.reduce(
    (sum, space) => {
      const status = statusOf(space);
      return {
        running: sum.running + status.running,
        permission: sum.permission + status.permission,
        unread: sum.unread + status.unread,
      };
    },
    { running: 0, permission: 0, unread: 0 },
  );
  const totalSessions = listed.reduce((sum, space) => sum + countSpaceSessions(space), 0);

  return (
    <>
      <button
        ref={popover.anchorRef}
        type="button"
        data-testid="recent-spaces-status"
        aria-label="Session Spaces"
        aria-expanded={popover.isOpen}
        onPointerDown={(e) => {
          lastPointerType.current = e.pointerType;
        }}
        onPointerEnter={(e) => {
          if (e.pointerType === "mouse") popover.open();
        }}
        onPointerLeave={(e) => {
          if (e.pointerType === "mouse" && !pinned.current) popover.close();
        }}
        onClick={() => {
          // A mouse already opened it on hover; its click keeps it open to manage the spaces (or
          // closes a kept one). A tap toggles it.
          if (lastPointerType.current !== "mouse") return popover.toggle();
          if (pinned.current && popover.isOpen) popover.close();
          else {
            pinned.current = true;
            popover.open();
          }
        }}
        className="shrink-0 h-7 px-1.5 inline-flex items-center gap-1.5 rounded-md hover:bg-cc-hover transition-colors cursor-pointer"
      >
        {/* The totals are the point; the session count only keeps the control visible when all is quiet. */}
        {hasAnyStatus(totals) ? (
          <StatusCountDots counts={totals} />
        ) : (
          <span className="text-[10px] text-cc-muted/60">{totalSessions}</span>
        )}
      </button>
      {popover.render(<SessionSpacesEditor spaces={listed} statusOf={statusOf} />)}
    </>
  );
}

/** "+ New" button whose menu picks the Session Space for the new session. */
export function RecentNewSessionMenuButton({
  spaces,
  onCreateSession,
}: {
  spaces: TreeViewGroupData[];
  onCreateSession: (spaceId: string) => void;
}) {
  const popover = useAnchoredPopover();
  return (
    <>
      <button
        ref={popover.anchorRef}
        type="button"
        onClick={popover.toggle}
        className="shrink-0 h-6 px-2 inline-flex items-center justify-center gap-1 rounded-md bg-cc-primary hover:bg-cc-primary-hover text-white text-[10px] font-semibold leading-none whitespace-nowrap transition-colors cursor-pointer"
        aria-label="Create session"
        aria-expanded={popover.isOpen}
      >
        <span aria-hidden="true" className="text-xs leading-none">
          +
        </span>
        <span>New</span>
      </button>
      {popover.render(
        <div role="menu" className="min-w-[160px] py-1">
          <div className="px-2.5 pt-0.5 pb-1 text-[10px] font-medium text-cc-muted">New session in</div>
          {listedSpaces(spaces).map((space) => (
            <button
              key={space.id}
              role="menuitem"
              type="button"
              onClick={() => {
                popover.close();
                onCreateSession(space.id);
              }}
              className={`w-full px-2.5 py-1.5 block truncate text-left text-[11px] text-cc-fg hover:bg-cc-hover transition-colors cursor-pointer ${TOUCH_MENU_ITEM_CLASS}`}
            >
              {space.name}
            </button>
          ))}
        </div>,
      )}
    </>
  );
}

/**
 * A panel below a trigger, right-aligned to it, closed by Escape or a press
 * outside both (the trigger counts as inside so its own toggle wins).
 */
export function useAnchoredPopover() {
  const anchorRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ top: number; right: number } | null>(null);
  const close = () => setPosition(null);
  const open = () => {
    const rect = anchorRef.current?.getBoundingClientRect();
    if (rect) setPosition({ top: rect.bottom + 4, right: Math.max(8, window.innerWidth - rect.right) });
  };
  useOutsidePress([panelRef, anchorRef], close, !!position);
  useEffect(() => {
    if (!position) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPosition(null);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [position]);

  return {
    anchorRef,
    isOpen: !!position,
    open,
    close,
    toggle: () => (position ? close() : open()),
    render: (content: ReactNode) =>
      position &&
      createHoverPreviewPortal(
        <div
          ref={(element) => {
            panelRef.current = element;
            // Right-aligned to a trigger near the left edge (the desktop panel is narrow), a wide
            // panel would start off screen: move it right until it fits.
            const left = element?.getBoundingClientRect().left ?? 8;
            if (element && left < 8) element.style.right = `${position.right - (8 - left)}px`;
          }}
          className={`fixed z-50 bg-cc-card border border-cc-border rounded-lg shadow-lg ${TOUCH_MENU_CONTAINER_CLASS}`}
          style={{ top: position.top, right: position.right }}
        >
          {content}
        </div>,
        document.body,
      ),
  };
}

/** Spaces the user can see and create in; the transient "Locating..." bucket is not one. */
export function listedSpaces(spaces: TreeViewGroupData[]): TreeViewGroupData[] {
  return spaces.filter((space) => space.id !== PENDING_TREE_GROUP_ID);
}

function hasAnyStatus(counts: { running: number; permission: number; unread: number }): boolean {
  return counts.running > 0 || counts.permission > 0 || counts.unread > 0;
}

function spaceStatus(space: TreeViewGroupData) {
  return { running: space.runningCount, permission: space.permCount, unread: space.unreadCount };
}

function countSpaceSessions(space: TreeViewGroupData): number {
  return space.nodes.reduce((sum, node) => sum + 1 + node.workers.length, 0);
}
