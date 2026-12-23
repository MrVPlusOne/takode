import type { UiControl, UiScrollBy, UiScrollEvent } from "../../shared/ui-log.js";
import { describeControl, elementOf } from "./ui-log-describe.js";

/**
 * Scroll tracking for the UI log (`ui-log-recorder.ts`): turns scroll events into stretches, each
 * moved by one mover:
 *
 * - **user**: a wheel or trackpad (momentum included: it arrives as wheel events), a touch, a
 *   scrolling key, or a pointer held in the element (a scrollbar or selection drag);
 * - **app**: Takode's own code set `scrollTop`, or called `scrollTo`, `scrollBy` or
 *   `scrollIntoView`, with the reason it gave through `noteUiScroll`;
 * - **page**: neither, such as the browser keeping content in place while heights change.
 *
 * When the mover changes mid-burst the stretch so far is recorded and a new one starts, so an
 * automatic move and the user's correction are never merged. A user stretch also records how much
 * wheel input it had: a stretch that moved much further than its wheel input was not all the user's.
 */

/** Input this recent counts as the mover of a scroll. */
const USER_INPUT_MS = 500;
/** A scroll event arrives within a frame or two of an instant programmatic scroll. */
const APP_INSTANT_MS = 250;
/** A smooth programmatic scroll can take this long. */
const APP_SMOOTH_MS = 1500;
/** A flick on a touch screen keeps scrolling this long. */
const TOUCH_MOMENTUM_MS = 3000;
/** A stretch ends after this much stillness. */
const SCROLL_IDLE_MS = 400;
/** Shorter stretches are not recorded. */
const MIN_DISTANCE_PX = 24;
const SCROLL_KEYS = new Set(["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown", " "]);

export interface ScrollTrackerHost {
  win: Window;
  record: (event: UiScrollEvent) => void;
  /** Runs a handler counted against the recorder's budget; returns the wrapped handler. */
  timed: <A extends unknown[]>(handler: (...args: A) => void) => (...args: A) => void;
  /** The last press or key, for what a page or app scroll followed. */
  lastInput: () => { kind: string; t: number; control?: UiControl } | null;
  /** Called after a user stretch ends, and after every stretch, to sample the screen. */
  onUserScroll: (t: number) => void;
  onSettled: () => void;
}

interface Stretch {
  by: UiScrollBy;
  reason?: string;
  cause?: UiControl;
  start: number;
  from: number;
  top: number;
  distance: number;
  dir: number;
  reversals: number;
  ups: boolean;
  downs: boolean;
  wheel: number;
}

/**
 * Starts tracking scrolls. Returns `stop`, which also restores the patched scroll methods,
 * `noteReason`, which `noteUiScroll` calls before Takode scrolls an element, and `userMovedAt`.
 */
export function trackScrolls(host: ScrollTrackerHost): {
  stop: () => void;
  noteReason: (scroller: Element, reason: string) => void;
  /** When the user last moved something (a scroll with its momentum, or a drag still going on). */
  userMovedAt: () => number;
} {
  const { win } = host;
  const doc = win.document;
  const cleanups: Array<() => void> = [];
  const listen = (target: EventTarget, type: string, handler: (event: Event) => void) => {
    const wrapped = host.timed(handler);
    const options = { capture: true, passive: true };
    target.addEventListener(type, wrapped, options);
    cleanups.push(() => target.removeEventListener(type, wrapped, options));
  };

  // ---- What moves things ----
  /** Recent wheel input: where it was aimed, how far (px down) and when. */
  const wheels: Array<{ target: Element; dy: number; t: number }> = [];
  let touchAt = 0;
  let keyAt = 0;
  let pointerHeld: Element | null = null;
  let movedAt = 0;
  /** Takode's own scrolls by scroller: why, when, and until when its scroll events are its doing. */
  const appScrolls = new WeakMap<Element, { reason: string; t: number; until: number }>();
  const notedReasons = new WeakMap<Element, { reason: string; t: number }>();

  listen(win, "wheel", (raw) => {
    const event = raw as WheelEvent;
    const target = elementOf(event.target);
    if (!target) return;
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? win.innerHeight : 1;
    const now = Date.now();
    wheels.push({ target, dy: event.deltaY * unit, t: now });
    while (wheels.length && now - wheels[0].t > USER_INPUT_MS) wheels.shift();
  });
  listen(win, "touchmove", () => {
    touchAt = Date.now();
  });
  listen(win, "keydown", (raw) => {
    const event = raw as KeyboardEvent;
    if (SCROLL_KEYS.has(event.key) && !isTextField(event.target)) keyAt = Date.now();
  });
  listen(win, "pointerdown", (raw) => {
    pointerHeld = elementOf(raw.target);
  });
  const release = () => {
    pointerHeld = null;
  };
  listen(win, "pointerup", release);
  listen(win, "pointercancel", release);

  /** Notes a programmatic scroll of `scroller`, with the reason Takode gave for it, if any. */
  const noteApp = (scroller: Element | null, method: string, smooth: boolean) => {
    if (!scroller) return;
    const now = Date.now();
    const noted = notedReasons.get(scroller);
    const reason = noted && now - noted.t < 1000 ? noted.reason : `code-${method}`;
    notedReasons.delete(scroller);
    appScrolls.set(scroller, { reason, t: now, until: now + (smooth ? APP_SMOOTH_MS : APP_INSTANT_MS) });
  };
  cleanups.push(
    patchScrollMethods(win, (element, method, smooth) =>
      noteApp(method === "into-view" ? scrollerOf(element, win) : element, method, smooth),
    ),
  );

  // ---- Stretches ----
  const stretches = new Map<Element, { stretch: Stretch; timer: ReturnType<typeof setTimeout> | null }>();
  /** Where each scrolled element last stood: a scroll event comes after the move. */
  const positions = new WeakMap<Element, number>();

  const close = (element: Element, now: number) => {
    const entry = stretches.get(element);
    stretches.delete(element);
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    const stretch = entry.stretch;
    if (stretch.distance < MIN_DISTANCE_PX) return;
    const page = element === doc.scrollingElement || element === doc.documentElement;
    const viewHeight = page ? win.innerHeight : element.clientHeight || 1;
    const rect = page
      ? { left: 0, top: 0, width: win.innerWidth, bottom: win.innerHeight }
      : element.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const first = describeAnchor(contentAt(doc, element, page, x, Math.max(0, rect.top) + 12));
    const last = describeAnchor(contentAt(doc, element, page, x, Math.min(win.innerHeight, rect.bottom) - 12));
    host.record({
      k: "scroll",
      t: stretch.start,
      container: page ? { id: "page" } : (describeControl(element) ?? { id: "element" }),
      by: stretch.by,
      ...(stretch.reason ? { reason: stretch.reason } : {}),
      ...(stretch.cause ? { cause: stretch.cause } : {}),
      from: Math.round(stretch.from),
      to: Math.round(stretch.top),
      height: Math.round(element.scrollHeight),
      ...(stretch.by === "user" ? { wheel: Math.round(stretch.wheel) } : {}),
      screens: Math.round((stretch.distance / viewHeight) * 10) / 10,
      reversals: stretch.reversals,
      dir: stretch.ups && stretch.downs ? "both" : stretch.ups ? "up" : "down",
      ms: now - stretch.start,
      ...(first ? { first } : {}),
      ...(last ? { last } : {}),
    });
    if (stretch.by === "user") host.onUserScroll(now);
    host.onSettled();
  };

  /** Who is moving `element` now, and the wheel input aimed at it since the last scroll event. */
  const moverOf = (element: Element, now: number): { by: UiScrollBy; reason?: string; wheel: number } => {
    let wheel = 0;
    let wheelAt = 0;
    for (let index = wheels.length - 1; index >= 0; index -= 1) {
      const entry = wheels[index];
      if (!element.contains(entry.target)) continue;
      wheel += entry.dy;
      wheelAt = Math.max(wheelAt, entry.t);
      wheels.splice(index, 1);
    }
    const lastWheel = Math.max(wheelAt, lastWheelAt.get(element) ?? 0);
    if (wheelAt) lastWheelAt.set(element, wheelAt);
    const userAt = Math.max(
      now - lastWheel < USER_INPUT_MS ? lastWheel : 0,
      now - touchAt < USER_INPUT_MS ? touchAt : 0,
      now - keyAt < USER_INPUT_MS ? keyAt : 0,
      pointerHeld && (element === pointerHeld || element.contains(pointerHeld)) ? now : 0,
    );
    const app = appScrolls.get(element);
    // Takode's move counts when it is newer than the user's input (a jump the user's click asked for).
    if (app && now <= app.until && app.t >= userAt) return { by: "app", reason: app.reason, wheel };
    if (userAt) return { by: "user", wheel };
    return { by: "page", wheel };
  };
  const lastWheelAt = new WeakMap<Element, number>();

  listen(doc, "scroll", (event) => {
    const element = event.target === doc ? (doc.scrollingElement ?? doc.documentElement) : elementOf(event.target);
    if (!element) return;
    const now = Date.now();
    const top = element.scrollTop;
    const before = positions.get(element) ?? top;
    positions.set(element, top);
    const mover = moverOf(element, now);
    // After a touch ends, its momentum arrives as scroll events alone.
    if (mover.by === "user" || (mover.by === "page" && now - touchAt < TOUCH_MOMENTUM_MS)) movedAt = now;
    let entry = stretches.get(element);
    if (entry && (entry.stretch.by !== mover.by || entry.stretch.reason !== mover.reason)) {
      close(element, now);
      entry = undefined;
    }
    if (!entry) {
      const input = host.lastInput();
      const cause =
        mover.by !== "user" &&
        input?.control &&
        (input.kind === "press" || input.kind === "key") &&
        now - input.t < 1500
          ? input.control
          : undefined;
      entry = {
        stretch: {
          by: mover.by,
          reason: mover.reason,
          cause,
          start: now,
          from: before,
          top: before,
          distance: 0,
          dir: 0,
          reversals: 0,
          ups: false,
          downs: false,
          wheel: 0,
        },
        timer: null,
      };
      stretches.set(element, entry);
    }
    const stretch = entry.stretch;
    stretch.wheel += mover.wheel;
    const delta = top - stretch.top;
    if (delta !== 0) {
      const dir = Math.sign(delta);
      if (stretch.dir && dir !== stretch.dir) stretch.reversals += 1;
      stretch.dir = dir;
      if (dir < 0) stretch.ups = true;
      else stretch.downs = true;
      stretch.distance += Math.abs(delta);
      stretch.top = top;
    }
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(
      host.timed(() => close(element, Date.now())),
      SCROLL_IDLE_MS,
    );
  });

  return {
    stop: () => {
      for (const cleanup of cleanups.splice(0)) cleanup();
      for (const entry of stretches.values()) if (entry.timer) clearTimeout(entry.timer);
      stretches.clear();
    },
    noteReason: (scroller, reason) => notedReasons.set(scroller, { reason, t: Date.now() }),
    userMovedAt: () => Math.max(movedAt, touchAt),
  };
}

/**
 * Wraps the page's scroll methods and `scrollTop` setter so each programmatic scroll is reported
 * (`method`: top, to, by or into-view; `smooth` for animated ones) before it happens. Returns the
 * function that puts the originals back.
 */
function patchScrollMethods(
  win: Window,
  report: (element: Element, method: "top" | "to" | "by" | "into-view", smooth: boolean) => void,
): () => void {
  const proto = (win as Window & typeof globalThis).Element?.prototype;
  if (!proto) return () => {};
  const restores: Array<() => void> = [];
  const smoothOf = (args: unknown[]) =>
    !!args[0] && typeof args[0] === "object" && (args[0] as ScrollToOptions).behavior === "smooth";
  for (const [name, method] of [
    ["scrollTo", "to"],
    ["scrollBy", "by"],
    ["scrollIntoView", "into-view"],
  ] as const) {
    const original = proto[name] as (...args: unknown[]) => void;
    if (typeof original !== "function") continue;
    proto[name] = function (this: Element, ...args: unknown[]) {
      try {
        report(this, method, smoothOf(args));
      } catch (error) {
        console.warn("[ui-log] Could not note a scroll:", error);
      }
      return original.apply(this, args);
    } as never;
    restores.push(() => {
      proto[name] = original as never;
    });
  }
  const descriptor = Object.getOwnPropertyDescriptor(proto, "scrollTop");
  if (descriptor?.set && descriptor.configurable) {
    const set = descriptor.set;
    Object.defineProperty(proto, "scrollTop", {
      ...descriptor,
      set(this: Element, value: number) {
        try {
          report(this, "top", false);
        } catch (error) {
          console.warn("[ui-log] Could not note a scroll:", error);
        }
        set.call(this, value);
      },
    });
    restores.push(() => Object.defineProperty(proto, "scrollTop", descriptor));
  }
  return () => {
    for (const restore of restores.reverse()) restore();
  };
}

/** The nearest element around `element` that scrolls vertically, for `scrollIntoView`. */
function scrollerOf(element: Element, win: Window): Element | null {
  for (let node = element.parentElement; node; node = node.parentElement) {
    if (node.scrollHeight <= node.clientHeight) continue;
    const overflow = win.getComputedStyle(node).overflowY;
    if (overflow === "auto" || overflow === "scroll") return node;
  }
  return win.document.scrollingElement;
}

function isTextField(target: EventTarget | null): boolean {
  const element = elementOf(target);
  if (!element) return false;
  if (element instanceof HTMLTextAreaElement) return true;
  if (element instanceof HTMLInputElement)
    return !["button", "checkbox", "radio", "submit", "reset"].includes(element.type);
  return element instanceof HTMLElement && element.isContentEditable;
}

/**
 * What is shown at a point of a scrolled element: the topmost thing there that belongs to it, so a
 * menu or popover open above the feed is not taken for the feed's content.
 */
function contentAt(doc: Document, scrolled: Element, page: boolean, x: number, y: number): Element | null {
  const stack = doc.elementsFromPoint?.(x, y) ?? [doc.elementFromPoint(x, y)].filter((entry) => entry !== null);
  return stack.find((entry) => page || scrolled.contains(entry)) ?? null;
}

/** What sits at a scroll container's edge: kept only when it is a message or list item, not a bare element. */
function describeAnchor(element: Element | null): UiControl | null {
  const control = describeControl(element);
  if (!control) return null;
  return control.message || control.item || control.quest || control.notification ? control : null;
}
