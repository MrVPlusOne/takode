/**
 * Sizes the app to what is visible of the page.
 *
 * Normally CSS does it: the app is `100dvh` high, and `interactive-widget=resizes-content` in the
 * page's viewport tag makes the browser shrink the page when the on-screen keyboard opens.
 *
 * iOS 27 gets that wrong once the phone has been turned, for the rest of the app's life: turned
 * sideways and back, an iPhone shrank its page of 894 px to 826 instead of 468 when the keyboard
 * opened, and another time to less than nothing, which left only white above the keyboard. So from
 * the first turn on, or at the first size that cannot be right, iOS is told to leave the page alone
 * (the tag loses that setting) and this makes room for the keyboard itself: the app takes the height
 * the visual viewport reports, or, when that cannot be right either, what the keyboard left before.
 *
 * While the visual viewport is reported as less than nothing, no caret counts as visible, so iOS would
 * scroll the page to it at every key and the whole app would flicker. It never scrolls the page for
 * something in a fixed element, so the body is fixed for as long as room is made.
 */
import { isTouchDevice } from "./mobile.js";

/** No on-screen keyboard is lower than this; what takes less is a browser bar or a wrong size. */
export const KEYBOARD_MIN_PX = 120;
/** No keyboard leaves less of the page than this. */
const VISIBLE_MIN_PX = 150;
/** While the phone turns, sizes of both ways up are reported together; one that lasts this long is real. */
const SETTLED_MS = 500;
const APP_HEIGHT = "100dvh";
const RESIZED_BY_BROWSER = /,?\s*interactive-widget=resizes-content/;

const TYPED_IN =
  'textarea, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"], input:not([type="button"], [type="checkbox"], [type="color"], [type="file"], [type="radio"], [type="range"], [type="reset"], [type="submit"])';

let madeRoom: number | null = null;

/** Whether an element is one that brings up the on-screen keyboard. */
export function isTypedIn(element: Element | null): element is HTMLElement {
  return element instanceof HTMLElement && element.matches(TYPED_IN);
}

/** The part of the page above the keyboard, in the coordinates of `getBoundingClientRect`. */
export function visibleSpan(win: Window = window): { top: number; bottom: number; height: number } {
  const top = win.visualViewport?.offsetTop ?? 0;
  const height = madeRoom ?? win.visualViewport?.height ?? win.innerHeight;
  return { top, bottom: top + height, height };
}

/** The app's height while this module makes room for the keyboard; null while the browser does. */
export function roomMade(): number | null {
  return madeRoom;
}

export function installAppViewportSizing(win: Window): () => void {
  const html = win.document.documentElement;
  const body = win.document.body;
  const root = win.document.getElementById("root");

  html.style.overflow = "hidden";
  setAppHeight(html, APP_HEIGHT);
  html.style.width = "100vw";
  body.style.height = "100%";
  body.style.width = "100%";
  body.style.margin = "0";
  if (root) {
    root.style.height = "100%";
    root.style.width = "100%";
  }

  return isIos(win) ? makeRoomOnceTurned(win) : () => {};
}

/** `--app-height` is for sizes that are a share of the app's height; `dvh` misses the room made here. */
function setAppHeight(html: HTMLElement, height: string) {
  html.style.height = height;
  html.style.setProperty("--app-height", height);
}

function makeRoomOnceTurned(win: Window): () => void {
  const { documentElement: html, body } = win.document;
  const viewportTag = win.document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  let width = win.innerWidth;
  let fullHeight = win.innerHeight;
  /** What the keyboard took when it was last measured right, by the page's width. */
  const keyboards = new Map<number, number>();
  let turned = false;
  let settling: number | undefined;

  /** The keyboard's height by what is left of the page, or null when that cannot be right. */
  const measure = (visible: number): number | null => {
    const taken = fullHeight - visible;
    if (taken < KEYBOARD_MIN_PX || visible < VISIBLE_MIN_PX) return null;
    settling = win.setTimeout(() => keyboards.set(width, taken), SETTLED_MS);
    return taken;
  };

  const roomLeft = (): number => {
    const visible = win.visualViewport?.height ?? win.innerHeight;
    // Nothing taken at all: a field can keep its focus without the keyboard.
    if (!isTypedIn(win.document.activeElement) || Math.abs(fullHeight - visible) < 1) return fullHeight;
    return fullHeight - (measure(visible) ?? keyboards.get(width) ?? fullHeight / 2);
  };

  const makeRoom = () => {
    const height = Math.round(roomLeft());
    const open = height < fullHeight;
    if (open) win.scrollTo(0, 0); // iOS moves the page up to show the field, which has its place already.
    // The transform also makes dialogs and menus, which are fixed, fit the room instead of the screen.
    body.style.transform = open ? `translateY(${win.visualViewport?.offsetTop ?? 0}px)` : "";
    body.style.position = open ? "fixed" : "";
    body.style.height = open ? `${height}px` : "100%";
    setAppHeight(html, open ? `${height}px` : APP_HEIGHT);
    const room = open ? height : null;
    if (room === madeRoom) return;
    madeRoom = room;
    win.dispatchEvent(new Event("resize"));
  };

  const onChange = () => {
    win.clearTimeout(settling);
    const typing = isTypedIn(win.document.activeElement);
    if (win.innerWidth !== width) {
      width = win.innerWidth;
      fullHeight = win.innerHeight;
      turned = true;
    }
    fullHeight = typing ? Math.max(fullHeight, win.innerHeight) : win.innerHeight;
    if (!turned && typing && win.innerHeight !== fullHeight) turned = measure(win.innerHeight) === null;
    if (!turned) return;
    if (viewportTag && RESIZED_BY_BROWSER.test(viewportTag.content)) {
      viewportTag.content = viewportTag.content.replace(RESIZED_BY_BROWSER, "");
    }
    makeRoom();
  };
  // Focus moves from field to field through nothing: wait for where it ends up.
  const onFocusOut = () => win.setTimeout(onChange);

  win.addEventListener("resize", onChange);
  win.visualViewport?.addEventListener("resize", onChange);
  win.visualViewport?.addEventListener("scroll", onChange);
  win.document.addEventListener("focusout", onFocusOut);
  return () => {
    win.clearTimeout(settling);
    win.removeEventListener("resize", onChange);
    win.visualViewport?.removeEventListener("resize", onChange);
    win.visualViewport?.removeEventListener("scroll", onChange);
    win.document.removeEventListener("focusout", onFocusOut);
    madeRoom = null;
  };
}

/** An iPhone or iPad; an iPad's browser calls itself a Mac. */
export function isIos({ navigator }: Window = window): boolean {
  return /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && isTouchDevice());
}
