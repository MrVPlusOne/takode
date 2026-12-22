import { useEffect, useState } from "react";
import { createPortal } from "./conversation-portal.js";
import { subscribeHoverPreviews } from "./HoverPreview.js";

/**
 * Every button's tooltip, drawn by Takode instead of the browser (Jiayi, Nov 2: every button should
 * say what it does on hover). Browsers show a `title` only after a long, uneven delay, in the
 * system's style, and not at all for a button named only by `aria-label`. One listener on the page
 * shows a tooltip for whatever the mouse rests on:
 *
 * - an element's `title` (the browser's own tooltip is held back while ours shows);
 * - else, for a button or link with no text of its own (an icon), its `aria-label`.
 *
 * So components keep naming buttons the usual way (`title`, `aria-label`) and get the same tooltip,
 * placed beside the element so it never covers it. Mouse only: touch keeps the accessible labels.
 *
 * A preview and a tooltip never answer the same hover (`HoverPreview`): what opened the preview gets no
 * tooltip while it shows, and a control inside a preview gets one only once the mouse moves onto it.
 * A preview that can take a moment to load also marks its trigger `data-tooltip="off"`, so no tooltip
 * comes first. Either way the browser's own tooltip is held back too.
 *
 * A tooltip only shows when it adds something: a `title` that repeats the element's visible words
 * (a menu item's "Comment") is held back and not shown, unless those words are cut off. Jiayi, Dec 18:
 * a tooltip repeating the label under the mouse is just noise.
 */
export function AppTooltips() {
  const [tip, setTip] = useState<ShownTip | null>(null);
  useEffect(() => installTooltips(setTip), []);
  if (!tip) return null;
  return createPortal(
    <div
      role="tooltip"
      className="pointer-events-none fixed z-[1000] max-w-[min(20rem,calc(100vw-16px))] whitespace-pre-line rounded-md border border-cc-border bg-cc-card px-2 py-1 text-[12px] leading-snug text-cc-fg shadow-lg"
      style={{ left: tip.left, top: tip.top, visibility: tip.measured ? "visible" : "hidden" }}
      ref={(element) => {
        if (!element || tip.measured) return;
        const box = element.getBoundingClientRect();
        setTip({
          ...tip,
          ...placeTooltip(tip.anchor, { width: box.width, height: box.height }, viewportSize()),
          measured: true,
        });
      }}
      data-testid="app-tooltip"
    >
      {tip.text}
    </div>,
    document.body,
  );
}

/** How long the mouse rests on an element before its tooltip shows. */
export const TOOLTIP_DELAY_MS = 400;
/** Space between an element and its tooltip, and the tooltip's margin from the window's edges. */
const GAP_PX = 6;

interface ShownTip {
  text: string;
  anchor: Rect;
  left: number;
  top: number;
  /** Placed once its size is known; until then it is drawn hidden to be measured. */
  measured: boolean;
}

interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * The element whose tooltip shows for a pointer over `target`, with its text, or null: the nearest
 * element with a `title` (or one whose title Takode is holding back), else the nearest button or
 * link with no text of its own that has an `aria-label`. `off` when the element shows a preview of its
 * own instead: its title is held back and not drawn.
 */
export function tooltipFor(target: Element | null): { element: Element; text: string; off?: boolean } | null {
  const titled = target?.closest("[title], [data-cc-title]");
  const text = titled?.getAttribute("title") || titled?.getAttribute("data-cc-title");
  const off = target?.closest('[data-tooltip="off"]') ? { off: true } : {};
  if (titled && text?.trim()) return { element: titled, text: text.trim(), ...off };
  const control = target?.closest('button, a, [role="button"], [role="menuitem"], [role="tab"]');
  const label = control?.getAttribute("aria-label")?.trim();
  if (control && label && !control.textContent?.trim()) return { element: control, text: label, ...off };
  return null;
}

/**
 * Whether `text` only repeats what `element` already shows in full: the same words as its visible
 * text, none of it cut off by `truncate` or a line clamp. Then a tooltip would say nothing new.
 */
export function repeatsVisibleText(element: Element, text: string): boolean {
  if (normalized(element.textContent ?? "") !== normalized(text)) return false;
  return ![element, ...element.querySelectorAll("*")].some(
    (part) => part.scrollWidth > part.clientWidth || part.scrollHeight > part.clientHeight,
  );
}

function normalized(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * Where a tooltip of `size` goes for an element at `anchor`: centred under it, or above it when
 * there is no room below, kept inside the window. It never overlaps the element.
 */
export function placeTooltip(
  anchor: Rect,
  size: { width: number; height: number },
  viewport: { width: number; height: number },
): { left: number; top: number } {
  const centred = (anchor.left + anchor.right) / 2 - size.width / 2;
  const left = Math.min(Math.max(GAP_PX, centred), viewport.width - size.width - GAP_PX);
  const below = anchor.bottom + GAP_PX;
  const top = below + size.height <= viewport.height - GAP_PX ? below : anchor.top - GAP_PX - size.height;
  return { left: Math.max(GAP_PX, left), top: Math.max(GAP_PX, top) };
}

function viewportSize() {
  return { width: window.innerWidth, height: window.innerHeight };
}

/** Less mouse travel than this since a preview opened is a resting hand, not a move onto something in it. */
const MOVED_PX = 4;

/** Listens on the page and calls `show` with the tooltip to draw, or null; returns the cleanup. */
function installTooltips(show: (tip: ShownTip | null) => void): () => void {
  let current: Element | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let mouse = { x: 0, y: 0 };
  /** The hovers that opened the previews on screen; they get no tooltip while one shows. */
  let openers = new Set<Element>();
  /** Where the mouse was when the newest preview opened, and what of it came under the resting mouse. */
  let openedAt: { x: number; y: number } | null = null;
  let cameUnderMouse: Element | null = null;

  const hide = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    show(null);
  };
  const release = () => {
    hide();
    // The title goes back unless React gave the element a new one meanwhile.
    if (current?.hasAttribute("data-cc-title")) {
      const held = current.getAttribute("data-cc-title") ?? "";
      current.removeAttribute("data-cc-title");
      if (!current.hasAttribute("title")) current.setAttribute("title", held);
    }
    current = null;
  };
  const hover = (target: Element | null, inert: boolean) => {
    const found = tooltipFor(target);
    if (found?.element === current) return;
    release();
    if (!found) return;
    current = found.element;
    // Holds back the browser's own tooltip, which would show over ours a moment later.
    const title = current.getAttribute("title");
    if (title !== null) {
      current.setAttribute("data-cc-title", title);
      current.removeAttribute("title");
    }
    const element = current;
    if (inert || found.off || openers.has(element)) return;
    timer = setTimeout(() => {
      if (current !== element || !element.isConnected) return;
      if (repeatsVisibleText(element, found.text)) return;
      const box = element.getBoundingClientRect();
      const anchor = { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
      // Measured first at the window's corner, where its width isn't squeezed by the edge.
      show({ text: found.text, anchor, left: 0, top: 0, measured: false });
    }, TOOLTIP_DELAY_MS);
  };
  const movedSinceOpening = () => !openedAt || Math.hypot(mouse.x - openedAt.x, mouse.y - openedAt.y) > MOVED_PX;
  const onOver = (event: PointerEvent) => {
    if (event.pointerType !== "mouse") return;
    mouse = { x: event.clientX, y: event.clientY };
    const target = event.target instanceof Element ? event.target : null;
    const resting = !!target?.closest("[data-hover-preview]") && !movedSinceOpening();
    cameUnderMouse = resting ? target : null;
    hover(target, resting);
  };
  const onMove = (event: PointerEvent) => {
    if (event.pointerType !== "mouse") return;
    mouse = { x: event.clientX, y: event.clientY };
    if (!cameUnderMouse || !movedSinceOpening()) return;
    const target = cameUnderMouse;
    cameUnderMouse = null;
    release();
    hover(target, false);
  };
  const onOut = (event: PointerEvent) => {
    if (!current) return;
    const next = event.relatedTarget instanceof Element ? event.relatedTarget : null;
    if (next && current.contains(next)) return;
    // Left for something else than its preview, which still shows: it was a part of what opened it
    // (an icon in a row), and explains itself when the mouse comes back to it.
    if (!next?.closest("[data-hover-preview]")) openers.delete(current);
    release();
  };
  let previews = 0;
  const onPreviews = (open: number) => {
    if (open > previews) {
      if (current) openers.add(current);
      openedAt = mouse;
      // The title stays held back until the mouse leaves.
      hide();
    } else if (open === 0) {
      openers = new Set();
      openedAt = null;
      cameUnderMouse = null;
    }
    previews = open;
  };
  const unsubscribe = subscribeHoverPreviews(onPreviews);
  document.addEventListener("pointerover", onOver, true);
  document.addEventListener("pointermove", onMove, true);
  document.addEventListener("pointerout", onOut, true);
  // Pressing, typing or scrolling ends a tooltip: it would no longer describe what is under the mouse.
  document.addEventListener("pointerdown", release, true);
  document.addEventListener("keydown", release, true);
  document.addEventListener("scroll", release, true);
  window.addEventListener("blur", release);
  return () => {
    release();
    unsubscribe();
    document.removeEventListener("pointerover", onOver, true);
    document.removeEventListener("pointermove", onMove, true);
    document.removeEventListener("pointerout", onOut, true);
    document.removeEventListener("pointerdown", release, true);
    document.removeEventListener("keydown", release, true);
    document.removeEventListener("scroll", release, true);
    window.removeEventListener("blur", release);
  };
}
