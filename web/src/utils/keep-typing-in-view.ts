/**
 * Keeps the text field being typed in above a phone's on-screen keyboard, whichever field it is.
 *
 * The keyboard takes about half the screen: the page shrinks to what is left, every scroller in it
 * shrinks from the bottom, and a field in the lower half of one ends up below its edge. Safari
 * reveals the field while the keyboard slides in, but the page shrinks only afterwards and undoes
 * that. The message box sits at the bottom of the page and rises with it; every other field (an
 * answer in the feed, a comment, a search, a form in Settings) needs its scrollers moved.
 *
 * So while the keyboard is up, this scrolls whatever scrolls around the focused field as little as
 * it takes to show the field with the buttons that finish it (Send, Save, the microphone), or, when
 * those do not fit together, the field, or the line being typed. It does so when the keyboard opens
 * or changes height, when the field or what is around it changes size (text growing, voice text
 * landing), and as the user types; never after they scrolled elsewhere themselves, until they type
 * again. When the keyboard closes, the view goes back to where it was, unless the press that closed
 * it was on one of those buttons (the microphone), which must stay under the finger.
 *
 * One set of listeners on the document, so a new field needs nothing. A surface that positions
 * itself (a dialog that does not scroll) has to fit the visible height on its own.
 */
import { isTouchDevice } from "./mobile.js";
import { noteUiScroll } from "./ui-log-sink.js";

/** A page this much shorter than before typing has the keyboard over it; browser bars take less. */
const KEYBOARD_MIN_PX = 120;
/** Room kept between the field, or its buttons, and the edge of what is visible. */
const MARGIN_PX = 10;
/** Buttons this far below a field still belong to it. */
const ACTIONS_WITHIN_PX = 120;
/** How much a scroller's end moves as its content settles after a resize. */
const END_SHIFT_PX = 40;
/** The part of a tall field shown when nothing says where its caret is. */
const LINE_PX = 44;

const FIELD_SELECTOR =
  'textarea, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"], input:not([type="button"], [type="checkbox"], [type="color"], [type="file"], [type="radio"], [type="range"], [type="reset"], [type="submit"])';
/** What a field and its buttons sit in: buttons outside it finish something else. */
const GROUP_SELECTOR = 'form, section, li, [role="dialog"], [data-message-id], [data-typing-group]';
const ACTION_SELECTOR = 'button, [role="button"], input[type="submit"]';

interface Span {
  top: number;
  bottom: number;
}

interface Typing {
  field: HTMLElement;
  /** Where the press that focused the field landed, from its top: the caret, for a plain field. */
  pressedAt: number | null;
  /** The scrollers moved for it, with where they were before and where they were put. */
  moved: Map<HTMLElement, { from: number; to: number }>;
  /** The user scrolled elsewhere; the view stays theirs until they type again. */
  lookedAway: boolean;
}

let typing: Typing | null = null;
let keyboardOpen = false;

/**
 * Whether `scroller` is being held at the field the user types in. Meanwhile it must not be scrolled
 * for anything else, such as following new messages, and its moves are not the reader's.
 */
export function isHeldForTyping(scroller: HTMLElement | null): boolean {
  return keyboardOpen && !!typing && !typing.lookedAway && !!scroller?.contains(typing.field);
}

/** Starts keeping the field being typed in in view; returns a stop function. */
export function installKeepTypingInView(): () => void {
  let fullHeight = visibleSpan().height;
  let width = window.innerWidth;
  let press: { target: Node; y: number; at: number } | null = null;
  const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => reveal());

  const watch = () => {
    sizes?.disconnect();
    if (!typing) return;
    sizes?.observe(typing.field);
    const group = typing.field.closest(GROUP_SELECTOR);
    if (group) sizes?.observe(group);
    for (const scroller of scrollersAround(typing.field)) sizes?.observe(scroller);
  };

  const onFocusIn = (event: FocusEvent) => {
    const field = event.target instanceof HTMLElement && event.target.matches(FIELD_SELECTOR) ? event.target : null;
    if (!field || !isTouchDevice()) return;
    const pressed = press && field.contains(press.target) && performance.now() - press.at < 1000 ? press : null;
    typing = {
      field,
      pressedAt: pressed ? pressed.y - field.getBoundingClientRect().top : null,
      // Going from field to field keeps where the view was before the first.
      moved: typing?.moved ?? new Map(),
      lookedAway: false,
    };
    watch();
    reveal();
  };

  const onResize = () => {
    const { height } = visibleSpan();
    if (window.innerWidth !== width) {
      width = window.innerWidth;
      fullHeight = height;
    }
    fullHeight = typing ? Math.max(fullHeight, height) : height;
    const open = !!typing && fullHeight - height >= KEYBOARD_MIN_PX;
    if (keyboardOpen && !open) onKeyboardClosed();
    keyboardOpen = open;
    reveal();
  };

  const onKeyboardClosed = () => {
    const done = typing;
    if (!done) return;
    if (!pressedItsButtons(done.field, press)) putBack(done);
    done.moved.clear();
    // A field that keeps its focus without the keyboard is typed in again once the keyboard returns.
    if (document.activeElement !== done.field) {
      typing = null;
      watch();
    }
  };

  const onInput = (event: Event) => {
    if (!typing || event.target !== typing.field) return;
    typing.lookedAway = false;
    typing.pressedAt = null;
    reveal();
  };
  const onPointerDown = (event: PointerEvent) => {
    press = event.target instanceof Node ? { target: event.target, y: event.clientY, at: performance.now() } : null;
  };
  const onTouchMove = (event: TouchEvent) => {
    if (!keyboardOpen || !typing || (event.target instanceof Node && typing.field.contains(event.target))) return;
    typing.lookedAway = true;
    typing.moved.clear();
  };

  const quiet = { capture: true, passive: true };
  document.addEventListener("focusin", onFocusIn);
  document.addEventListener("input", onInput);
  document.addEventListener("pointerdown", onPointerDown, quiet);
  document.addEventListener("touchmove", onTouchMove, quiet);
  window.addEventListener("resize", onResize);
  window.visualViewport?.addEventListener("resize", onResize);
  return () => {
    document.removeEventListener("focusin", onFocusIn);
    document.removeEventListener("input", onInput);
    document.removeEventListener("pointerdown", onPointerDown, quiet);
    document.removeEventListener("touchmove", onTouchMove, quiet);
    window.removeEventListener("resize", onResize);
    window.visualViewport?.removeEventListener("resize", onResize);
    sizes?.disconnect();
    typing = null;
    keyboardOpen = false;
  };
}

/**
 * Keeps a field that voice text is about to land in in view as it grows, on a phone: the microphone
 * closed the keyboard, so nothing else holds it. A field the user has scrolled away from stays where
 * it is. Call it before the text changes.
 */
export function keepGrowingFieldInView(field: HTMLElement): void {
  if (!isTouchDevice() || keyboardOpen) return;
  const visible = visibleSpan();
  const showing = [visible, ...scrollersAround(field).map(spanOf)].every(
    ({ top, bottom }) => spanOf(field).top < bottom && spanOf(field).bottom > top,
  );
  if (!showing) return;
  // The text lands with the next render; the frame after it, the field has its new size.
  requestAnimationFrame(() =>
    requestAnimationFrame(() => bringIntoView({ field, pressedAt: null, moved: new Map(), lookedAway: false })),
  );
}

function reveal(): void {
  if (keyboardOpen && typing && !typing.lookedAway) bringIntoView(typing);
}

/** Scrolls what scrolls around the field, innermost first, by the least that shows what is needed of it. */
function bringIntoView(typing: Typing): void {
  const { field, moved } = typing;
  if (!field.isConnected) return;
  const visible = visibleSpan();
  for (const scroller of scrollersAround(field)) {
    const box = scroller.getBoundingClientRect();
    const padding = Number.parseFloat(getComputedStyle(scroller).scrollPaddingBottom) || 0;
    const room = {
      top: Math.max(box.top, visible.top) + MARGIN_PX,
      bottom: Math.min(box.bottom, visible.bottom) - MARGIN_PX - padding,
    };
    const distance = distanceInto(room, [withItsButtons(field), spanOf(field), typedLine(typing)]);
    if (Math.abs(distance) < 1) continue;
    const from = scroller.scrollTop;
    noteUiScroll(scroller, "keep-typing-in-view");
    // Under the app's zoom, distances on screen are scaled.
    scroller.scrollTop = from + distance / (box.height / scroller.offsetHeight || 1);
    moved.set(scroller, { from: moved.get(scroller)?.from ?? from, to: scroller.scrollTop });
  }
}

/** Puts the scrollers moved for a field back, except one that something else has moved since. */
function putBack({ moved }: Typing): void {
  for (const [scroller, { from, to }] of moved) {
    const { scrollTop } = scroller;
    // Growing back can leave a scroller past its new end, and the browser then moved it there. The end
    // itself can shift a little meanwhile, as the content settles into the new height.
    const atItsEnd = scrollTop < to && scroller.scrollHeight - scroller.clientHeight - scrollTop <= END_SHIFT_PX;
    if (Math.abs(scrollTop - to) > 2 && !atItsEnd) continue;
    noteUiScroll(scroller, "restore-after-typing");
    scroller.scrollTop = from;
  }
}

/** How far down the content has to move up (negative: down) so that the first of `spans` that fits `room` is in it. */
function distanceInto(room: Span, spans: Span[]): number {
  const height = room.bottom - room.top;
  const span = spans.find((candidate) => candidate.bottom - candidate.top <= height) ?? spans[spans.length - 1]!;
  if (span.bottom > room.bottom) return Math.min(span.bottom - room.bottom, span.top - room.top);
  return Math.min(0, span.top - room.top);
}

function scrollersAround(field: HTMLElement): HTMLElement[] {
  const scrollers: HTMLElement[] = [];
  for (let element = field.parentElement; element && element !== document.body; element = element.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(element).overflowY)) scrollers.push(element);
  }
  return scrollers;
}

/** The buttons after the field, close below it and in the same group. */
function itsButtons(field: HTMLElement): HTMLElement[] {
  const { bottom } = field.getBoundingClientRect();
  return [...(field.closest(GROUP_SELECTOR)?.querySelectorAll<HTMLElement>(ACTION_SELECTOR) ?? [])].filter((button) => {
    if (!(field.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING)) return false;
    const box = button.getBoundingClientRect();
    return box.height > 0 && box.bottom <= bottom + ACTIONS_WITHIN_PX;
  });
}

function withItsButtons(field: HTMLElement): Span {
  const { top, bottom } = spanOf(field);
  return { top, bottom: Math.max(bottom, ...itsButtons(field).map((button) => spanOf(button).bottom)) };
}

function pressedItsButtons(field: HTMLElement, press: { target: Node } | null): boolean {
  return !!press && itsButtons(field).some((button) => button.contains(press.target));
}

/** The line being typed: at the caret where the page can tell, else where the field was pressed, else its start. */
function typedLine({ field, pressedAt }: Typing): Span {
  const selection = document.getSelection();
  if (selection?.rangeCount && field.contains(selection.focusNode) && field.isContentEditable) {
    const caret = selection.getRangeAt(0).getClientRects()[0];
    if (caret) return caret;
  }
  const { top, bottom } = spanOf(field);
  const line = Math.max(top, Math.min(top + (pressedAt ?? 0) - LINE_PX / 2, bottom - LINE_PX));
  return { top: line, bottom: Math.min(bottom, line + LINE_PX) };
}

function spanOf(element: HTMLElement): Span {
  const { top, bottom } = element.getBoundingClientRect();
  return { top, bottom };
}

/** The part of the page above the keyboard, in the coordinates of `getBoundingClientRect`. */
function visibleSpan(): Span & { height: number } {
  const top = window.visualViewport?.offsetTop ?? 0;
  const height = window.visualViewport?.height ?? window.innerHeight;
  return { top, bottom: top + height, height };
}
