import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "./conversation-portal.js";
import { useOutsidePress } from "../hooks/useOutsidePress.js";

/**
 * On touch screens menus behave like native iOS menus: they pop in and have
 * finger-sized rows. Desktop menus stay compact. Exported for menus that
 * cannot use ContextMenu directly.
 */
export const TOUCH_MENU_CONTAINER_CLASS =
  "pointer-coarse:min-w-44 pointer-coarse:max-h-[calc(var(--app-height)-1rem)] pointer-coarse:overflow-y-auto pointer-coarse:origin-top-left pointer-coarse:motion-safe:animate-[context-menu-pop_180ms_cubic-bezier(0.16,1,0.3,1)]";
export const TOUCH_MENU_ITEM_CLASS = "pointer-coarse:px-4 pointer-coarse:py-3 pointer-coarse:text-sm";

// Shared styles for menu containers and items, extracted to avoid duplication.
const MENU_STYLES = {
  container: `fixed z-50 bg-cc-card border border-cc-border rounded-lg shadow-lg overflow-visible ${TOUCH_MENU_CONTAINER_CLASS}`,
  submenuContainer:
    "fixed z-[60] flex flex-col w-fit min-w-[120px] max-w-[calc(100vw-1rem)] max-h-[calc(var(--app-height)-1rem)] overflow-y-auto bg-cc-card border border-cc-border rounded-lg shadow-lg py-1",
  item: `w-full max-w-[calc(100vw-1rem)] sm:max-w-80 truncate px-2.5 py-1.5 text-left text-[11px] text-cc-fg hover:bg-cc-hover transition-colors cursor-pointer whitespace-nowrap ${TOUCH_MENU_ITEM_CLASS}`,
  disabledItem:
    "w-full max-w-72 whitespace-normal break-words px-2.5 py-1.5 text-left text-[11px] text-cc-muted font-mono-code leading-relaxed",
  note: "w-full max-w-72 whitespace-normal break-words px-2.5 py-1.5 text-left text-[11px] leading-snug text-cc-muted pointer-coarse:px-4 pointer-coarse:text-[13px]",
} as const;

export interface ContextMenuItem {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  /** A line of plain explanation to read, not an action. */
  note?: boolean;
  /** Names the item for tests and the UI log, which never records its label. */
  testId?: string;
  /** Nested submenu items -- renders as a hover-expanded child menu. */
  children?: ContextMenuItem[];
  confirm?: {
    title: string;
    description: string;
    confirmLabel: string;
    destructive?: boolean;
  };
}

interface ContextMenuProps {
  x: number;
  y: number;
  items: ContextMenuItem[];
  onClose: () => void;
  /** Shown above the items, such as what the menu's actions are about. */
  header?: ReactNode;
  footer?: ReactNode;
  widthClassName?: string;
  itemClassName?: string;
  /** The button that opens and closes this menu. Presses on it are left to its own toggle. */
  anchor?: HTMLElement | null;
}

/**
 * State for a menu that a button opens and closes: pass `toggle` as the
 * button's onClick and spread `menu` into ContextMenu. The menu closes on any
 * press outside it, and a tap sends the press before the click, so the button
 * must count as inside; otherwise its click would reopen the menu the press
 * just closed. `menu` carries the button as the anchor for that.
 */
export function useMenuButton() {
  const [menu, setMenu] = useState<{ x: number; y: number; anchor: HTMLElement } | null>(null);
  const toggle = useCallback((event: { currentTarget: HTMLElement }) => {
    const anchor = event.currentTarget;
    const rect = anchor.getBoundingClientRect();
    setMenu((open) => (open ? null : { x: rect.left, y: rect.bottom + 4, anchor }));
  }, []);
  const close = useCallback(() => setMenu(null), []);
  return { menu, toggle, close };
}

export function ContextMenu({
  x,
  y,
  items,
  onClose,
  header,
  footer,
  widthClassName = "w-fit min-w-[120px]",
  itemClassName = "",
  anchor,
}: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [confirmingItem, setConfirmingItem] = useState<ContextMenuItem | null>(null);
  const [expandedSubmenu, setExpandedSubmenu] = useState<number | null>(null);

  useOutsidePress([menuRef, anchor], onClose);

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        if (confirmingItem) {
          setConfirmingItem(null);
        } else if (expandedSubmenu !== null) {
          setExpandedSubmenu(null);
        } else {
          onClose();
        }
      }
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [onClose, confirmingItem, expandedSubmenu]);

  // Clamp to viewport bounds, again when an inline submenu makes the menu taller.
  const clampToViewport = useCallback(() => {
    if (!menuRef.current) return;
    // Layout sizes, not getBoundingClientRect: the touch pop-in scales the
    // menu down while it mounts.
    const el = menuRef.current;
    const { offsetWidth, offsetHeight } = el;
    if (x + offsetWidth > window.innerWidth) {
      el.style.left = `${window.innerWidth - offsetWidth - 8}px`;
    }
    if (parseFloat(el.style.top) + offsetHeight > window.innerHeight) {
      // A button low on the screen gets its menu above it, so it stays free to close the menu.
      const above = anchor ? anchor.getBoundingClientRect().top - offsetHeight - 4 : -1;
      el.style.top = `${above >= 8 ? above : Math.max(8, window.innerHeight - offsetHeight - 8)}px`;
    }
  }, [x, anchor]);
  useEffect(clampToViewport, [x, y, confirmingItem, clampToViewport]);

  // Portal to document.body so the menu escapes overflow-hidden ancestors
  // and the CSS transform containing block on the root layout div.
  return createPortal(
    <div
      ref={menuRef}
      data-context-menu="true"
      className={`${MENU_STYLES.container} ${widthClassName}`}
      style={{ left: x, top: y }}
    >
      {confirmingItem ? (
        <div className="p-3 w-56">
          <p className="text-xs text-cc-fg mb-1 font-medium">{confirmingItem.confirm!.title}</p>
          <p className="text-[11px] text-cc-muted mb-3 leading-relaxed">{confirmingItem.confirm!.description}</p>
          <div className="flex items-center justify-end gap-2">
            <button
              onClick={() => setConfirmingItem(null)}
              className="px-2.5 py-1 text-[11px] rounded-md text-cc-muted hover:text-cc-fg hover:bg-cc-hover transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              onClick={() => {
                confirmingItem.onClick();
                onClose();
              }}
              className={`px-2.5 py-1 text-[11px] rounded-md transition-colors cursor-pointer font-medium ${
                confirmingItem.confirm!.destructive
                  ? "bg-red-500/15 text-red-500 hover:bg-red-500/25"
                  : "bg-cc-primary/15 text-cc-primary hover:bg-cc-primary/25"
              }`}
            >
              {confirmingItem.confirm!.confirmLabel}
            </button>
          </div>
        </div>
      ) : (
        <div className="py-1">
          {header}
          {items.map((item, idx) =>
            item.note ? (
              <MenuNote key={`${item.label}-${idx}`} item={item} />
            ) : item.disabled ? (
              <div key={`${item.label}-${idx}`} className={MENU_STYLES.disabledItem}>
                {item.label}
              </div>
            ) : item.children && item.children.length > 0 ? (
              <SubmenuItem
                key={`${item.label}-${idx}`}
                item={item}
                isOpen={expandedSubmenu === idx}
                onOpen={() => setExpandedSubmenu(idx)}
                onClose={() => setExpandedSubmenu(null)}
                onAction={(child) => {
                  try {
                    child.onClick();
                  } catch (e) {
                    console.error("Submenu action error:", e);
                  }
                  onClose();
                }}
                itemClassName={itemClassName}
                onInlineOpen={clampToViewport}
              />
            ) : (
              <button
                key={`${item.label}-${idx}`}
                onClick={() => {
                  if (item.confirm) {
                    setConfirmingItem(item);
                  } else {
                    try {
                      item.onClick();
                    } catch (e) {
                      console.error("Menu action error:", e);
                    }
                    onClose();
                  }
                }}
                onMouseEnter={() => setExpandedSubmenu(null)}
                className={`${MENU_STYLES.item} ${itemClassName}`}
                title={item.label}
                data-testid={item.testId}
              >
                {item.label}
              </button>
            ),
          )}
          {footer}
        </div>
      )}
    </div>,
    document.body,
  );
}

function MenuNote({ item }: { item: ContextMenuItem }) {
  return (
    <div className={MENU_STYLES.note} data-testid={item.testId}>
      {item.label}
    </div>
  );
}

/** A menu item that opens a submenu on hover/click. */
function SubmenuItem({
  item,
  isOpen,
  onOpen,
  onClose,
  onAction,
  itemClassName,
  onInlineOpen,
}: {
  item: ContextMenuItem;
  isOpen: boolean;
  onOpen: () => void;
  onClose: () => void;
  onAction: (child: ContextMenuItem) => void;
  itemClassName?: string;
  onInlineOpen: () => void;
}) {
  const rowRef = useRef<HTMLDivElement>(null);
  const subRef = useRef<HTMLDivElement>(null);
  // Whether the row's latest press was a finger or pen rather than a mouse.
  const touchPressRef = useRef(false);

  // Position from the rendered submenu dimensions so long quest titles and
  // dense target lists remain inside narrow mobile viewports.
  const [subStyle, setSubStyle] = useState<React.CSSProperties>({});
  // A tap opens the submenu inside the menu, where a second tap closes it, as native
  // touch menus do. So does a narrow screen with no room beside the menu, where the
  // submenu would cover the row that opened it (and a second tap could pick a child).
  const [inline, setInline] = useState(false);
  useLayoutEffect(() => {
    if (!isOpen) {
      setInline(false);
      return;
    }
    if (inline) {
      onInlineOpen();
      return;
    }
    if (!rowRef.current || !subRef.current) return;
    const rowRect = rowRef.current.getBoundingClientRect();
    const subRect = subRef.current.getBoundingClientRect();
    const fitsRight = rowRect.right + 2 + subRect.width <= window.innerWidth - 8;
    const fitsLeft = rowRect.left - subRect.width - 2 >= 8;
    if (touchPressRef.current || (!fitsRight && !fitsLeft)) {
      setInline(true);
      return;
    }
    const left = fitsRight ? rowRect.right + 2 : rowRect.left - subRect.width - 2;
    const top = Math.max(8, Math.min(rowRect.top, window.innerHeight - subRect.height - 8));
    setSubStyle({ position: "fixed", left, top });
  }, [isOpen, inline, item.children?.length, onInlineOpen]);

  const children = item.children?.map((child, ci) =>
    child.note ? (
      <MenuNote key={`${child.label}-${ci}`} item={child} />
    ) : (
      <button
        key={`${child.label}-${ci}`}
        onClick={() => onAction(child)}
        className={`${MENU_STYLES.item} ${itemClassName ?? ""}`}
        title={child.label}
      >
        {child.label}
      </button>
    ),
  );
  return (
    <div
      ref={rowRef}
      className="relative"
      // Mouse hover only: a tap's emulated hover would open the submenu just before its
      // click toggles it, so taps go through the click alone.
      onPointerEnter={(e) => {
        if (e.pointerType === "mouse") onOpen();
      }}
      onPointerLeave={(e) => {
        // Don't close if moving into the submenu panel
        if (e.pointerType !== "mouse" || subRef.current?.contains(e.relatedTarget as Node)) return;
        onClose();
      }}
    >
      <button
        onPointerDown={(e) => {
          touchPressRef.current = e.pointerType !== "mouse";
        }}
        // Hover opens a side submenu, so a click only opens; an inline one also closes on a second tap.
        onClick={isOpen && inline ? onClose : onOpen}
        className={`${MENU_STYLES.item} ${itemClassName ?? ""} flex items-center justify-between`}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        title={item.label}
      >
        <span>{item.label}</span>
        <svg
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          className="w-2.5 h-2.5 ml-2 opacity-50"
        >
          <path d="M6 4l4 4-4 4" />
        </svg>
      </button>
      {isOpen && item.children && inline && (
        <div ref={subRef} className="flex flex-col pl-3" data-testid="context-submenu-inline">
          {children}
        </div>
      )}
      {isOpen && item.children && !inline && (
        <div ref={subRef} className={MENU_STYLES.submenuContainer} style={subStyle} onMouseLeave={() => onClose()}>
          {children}
        </div>
      )}
    </div>
  );
}
