// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installKeepTypingInView, isHeldForTyping, keepGrowingFieldInView } from "./keep-typing-in-view.js";

// jsdom has no layout, so a small page stands in for an iPhone's: an 894 px screen whose top 100 px
// is bars, then a feed filling the rest. The keyboard shrinks the page, and the feed with it, as
// iOS does (from the user's log: 894 to 468). Things in the feed keep their place in its content.
const SCREEN = 894;
const WITH_KEYBOARD = 468;
const FEED_TOP = 100;

let height = SCREEN;
let contentHeight = 3000;
let stop: () => void;
let feed: HTMLElement;
let field: HTMLElement;
let microphone: HTMLElement;
let send: HTMLElement;
const places = new Map<Element, { top: number; height: number }>();

function place(element: Element, top: number, tall: number) {
  places.set(element, { top, height: tall });
}

/** Where a thing in the feed is on the screen. */
function shown(element: Element) {
  const { top, bottom } = element.getBoundingClientRect();
  return { top, bottom };
}

function resizeTo(next: number) {
  height = next;
  window.dispatchEvent(new Event("resize"));
}

function press(element: Element) {
  element.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientY: shown(element).top + 5 }));
  if (element === field) field.focus();
}

beforeEach(() => {
  height = SCREEN;
  contentHeight = 3000;
  places.clear();
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  vi.spyOn(window, "innerHeight", "get").mockImplementation(() => height);
  document.body.innerHTML = `
    <div id="feed" style="overflow-y: auto">
      <article data-message-id="m1">
        <textarea></textarea><button id="mic"></button>
        <div><button id="send"></button></div>
      </article>
    </div>`;
  feed = document.querySelector("#feed")!;
  field = document.querySelector("textarea")!;
  microphone = document.querySelector("#mic")!;
  send = document.querySelector("#send")!;
  let scrollTop = 0;
  Object.defineProperties(feed, {
    clientHeight: { get: () => height - FEED_TOP },
    offsetHeight: { get: () => height - FEED_TOP },
    scrollHeight: { get: () => contentHeight },
    scrollTop: {
      get: () => Math.min(scrollTop, contentHeight - (height - FEED_TOP)),
      set: (top: number) => {
        scrollTop = Math.max(0, Math.min(top, contentHeight - (height - FEED_TOP)));
      },
    },
  });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (this === feed) return new DOMRect(0, FEED_TOP, 440, height - FEED_TOP);
    const { top, height: tall } = places.get(this) ?? { top: 0, height: 0 };
    return new DOMRect(0, FEED_TOP + top - feed.scrollTop, 300, tall);
  });
  // An answer box low on the screen, its microphone beside it and Send below, as in a question card.
  feed.scrollTop = 1000;
  place(field, 1420, 30);
  place(microphone, 1420, 30);
  place(send, 1470, 30);
  stop = installKeepTypingInView();
});

afterEach(() => {
  stop();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("keeping the field being typed in above the keyboard", () => {
  it("scrolls the field and its Send button into view when the keyboard opens, and back when it closes", () => {
    press(field);
    expect(feed.scrollTop).toBe(1000); // Nothing moves until the keyboard takes its room.
    resizeTo(WITH_KEYBOARD);
    expect(shown(send).bottom).toBe(WITH_KEYBOARD - 10);
    expect(shown(field).top).toBeGreaterThan(FEED_TOP);
    expect(isHeldForTyping(feed)).toBe(true);

    field.blur();
    resizeTo(SCREEN);
    expect(feed.scrollTop).toBe(1000);
    expect(isHeldForTyping(feed)).toBe(false);
  });

  it("follows a taller keyboard and an answer that grows", () => {
    press(field);
    resizeTo(WITH_KEYBOARD);
    resizeTo(420); // Chinese input adds a bar of candidates.
    expect(shown(send).bottom).toBe(410);
    place(field, 1420, 120);
    place(send, 1560, 30);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    expect(shown(send).bottom).toBe(410);
  });

  it("leaves the view alone when the field is already in view, or the keyboard is not up", () => {
    feed.scrollTop = 1350;
    press(field);
    resizeTo(WITH_KEYBOARD);
    expect(feed.scrollTop).toBe(1350);
    field.blur();
    resizeTo(SCREEN);

    feed.scrollTop = 1000;
    press(field);
    resizeTo(SCREEN - 60); // A browser bar, not a keyboard.
    expect(feed.scrollTop).toBe(1000);
  });

  it("shows the field when it does not fit together with its buttons, and the pressed line of a tall one", () => {
    place(field, 1420, 340);
    place(send, 1800, 30);
    press(field);
    resizeTo(WITH_KEYBOARD);
    expect(shown(field)).toEqual({ top: 118, bottom: 458 });
    field.blur();
    resizeTo(SCREEN);

    // An editor taller than what is left, pressed near its end.
    place(field, 1420, 900);
    field.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientY: shown(field).top + 350 }));
    field.focus();
    resizeTo(WITH_KEYBOARD);
    const pressedLine = shown(field).top + 350;
    expect(pressedLine).toBeGreaterThan(FEED_TOP);
    expect(pressedLine).toBeLessThan(WITH_KEYBOARD);
  });

  it("does not pull the user back after they scroll elsewhere, until they type again", () => {
    press(field);
    resizeTo(WITH_KEYBOARD);
    feed.dispatchEvent(new Event("touchmove", { bubbles: true }));
    feed.scrollTop = 200;
    expect(isHeldForTyping(feed)).toBe(false);
    resizeTo(420);
    expect(feed.scrollTop).toBe(200);

    field.dispatchEvent(new Event("input", { bubbles: true }));
    expect(shown(send).bottom).toBe(410);
  });

  it("stays put when the microphone closes the keyboard, so Stop is where the finger is", () => {
    press(field);
    resizeTo(WITH_KEYBOARD);
    const before = shown(microphone).top;
    press(microphone);
    field.blur();
    resizeTo(SCREEN);
    expect(shown(microphone).top).toBe(before);
  });

  it("keeps a box in view as voice text grows it, unless the user scrolled away from it", () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
    const land = () => {
      keepGrowingFieldInView(field);
      place(field, 1700, 145);
      place(send, 1900, 30);
      while (frames.length) frames.shift()!(0);
    };
    place(field, 1700, 30);
    land();
    expect(shown(send).bottom).toBe(SCREEN - 10);

    feed.scrollTop = 0;
    place(field, 1700, 30);
    land();
    expect(feed.scrollTop).toBe(0);
  });

  it("does not undo a move something else made since, such as going to the sent answer", () => {
    press(field);
    resizeTo(WITH_KEYBOARD);
    feed.scrollTop = 2000;
    field.blur();
    resizeTo(SCREEN);
    expect(feed.scrollTop).toBe(2000);
  });
});
