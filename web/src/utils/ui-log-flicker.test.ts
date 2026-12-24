// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UiFlickerEvent } from "../../shared/ui-log.js";
import { uiLogEventSchema } from "../../server/ui-log-schema.js";
import { trackFlicker, type FlickerTracker } from "./ui-log-flicker.js";

/**
 * What counts as flicker: something on screen that goes and is back within about two seconds
 * without the user. jsdom draws nothing, so the tests play the browser's part: `frame()` tells the
 * tracker what is on screen now, as an IntersectionObserver does once per painted frame.
 */

let tracker: FlickerTracker;
let recorded: UiFlickerEvent[];
let userMovedAt: number;
let observer: { callback: IntersectionObserverCallback; seen: Map<Element, boolean> };
let mutations: MutationObserver;

class FakeIntersectionObserver {
  seen = new Map<Element, boolean>();
  constructor(callback: IntersectionObserverCallback) {
    observer = { callback, seen: this.seen };
  }
  observe(element: Element) {
    if (!this.seen.has(element)) this.seen.set(element, false);
  }
  unobserve(element: Element) {
    this.seen.delete(element);
  }
  disconnect() {
    this.seen.clear();
  }
}

/** One painted frame, `ms` after the last: whatever joined, left or hid since then is reported together. */
function frame(ms = 16) {
  vi.advanceTimersByTime(ms);
  tracker.onMutations(mutations.takeRecords());
  const entries = [...observer.seen].flatMap(([target, was]) => {
    const shown = target.isConnected && !target.closest("[hidden], [data-away]");
    if (shown === was) return [];
    observer.seen.set(target, shown);
    const laidOut = target.isConnected && !target.closest("[hidden]");
    const box = laidOut ? { width: 300, height: 40 } : { width: 0, height: 0 };
    return [
      {
        target,
        time: performance.now(),
        isIntersecting: shown,
        intersectionRect: shown ? box : { width: 0, height: 0 },
        boundingClientRect: box,
      } as unknown as IntersectionObserverEntry,
    ];
  });
  if (entries.length) observer.callback(entries, observer as unknown as IntersectionObserver);
}

const feed = (thread: string, body: string) =>
  `<div data-ui-conversation><div data-testid="message-feed-scroll-container" data-feed-session-id="s-1" data-feed-thread-key="${thread}">${body}</div></div>`;
const message = (id: string) => `<div data-message-id="${id}"><button data-testid="message-copy">Copy</button></div>`;
const LOADING = `<div data-ui-conversation><div data-testid="message-feed-centered-state" data-ui-loading></div></div>`;
const root = () => document.getElementById("root")!;
/** What was recorded once everything that left together has had time to come back. */
const flickers = () => {
  vi.advanceTimersByTime(3000);
  for (const event of recorded) {
    const parsed = uiLogEventSchema.safeParse({ ...event, seq: 1 });
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
  }
  return recorded;
};

function start(body: string) {
  document.body.innerHTML = `<div id="root">${body}</div>`;
  mutations = new MutationObserver(() => {});
  mutations.observe(document.body, { childList: true, subtree: true });
  tracker = trackFlicker({
    win: window,
    record: (event) => recorded.push(event),
    timed: (handler) => handler,
    userMovedAt: () => userMovedAt,
  })!;
  frame();
  vi.advanceTimersByTime(1000);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
  recorded = [];
  userMovedAt = 0;
});

afterEach(() => {
  tracker.stop();
  mutations.disconnect();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("trackFlicker", () => {
  // The reported case: a new thread's first message vanished behind a loading state and came back
  // under the ID the server gave it, after the thread moved to its own address by itself.
  it("records a conversation that falls back to loading and returns, whatever its messages are called", () => {
    start(feed("new", message("sent-1")));
    tracker.noteStep({ what: "press", control: { id: "composer-send-button" } });
    vi.advanceTimersByTime(900);
    root().innerHTML = LOADING;
    frame();
    root().innerHTML = feed("t-9", message("m-1"));
    frame(600);
    expect(flickers()).toEqual([
      expect.objectContaining({
        k: "flicker",
        what: { id: "conversation", session: "s-1", thread: "new", feed: "main" },
        how: "removed",
        loading: true,
        ms: 600,
        after: { what: "press", control: { id: "composer-send-button" }, ms: 916 },
      }),
    ]);
  });

  it("names a single thing that blinks, and those that went with it, without counting their parts", () => {
    start(
      `<div data-testid="composer"><button data-testid="composer-send-button">Send</button></div><div data-testid="quest-banner"></div>`,
    );
    const html = root().innerHTML;
    root().innerHTML = "";
    frame();
    root().innerHTML = html;
    frame(50);
    expect(flickers()).toMatchObject([{ what: { id: "composer" }, count: 3, with: ["quest-banner"], ms: 50 }]);
    expect(recorded[0]).not.toHaveProperty("loading");
  });

  it("tells hidden and pushed out of view from taken off the page", () => {
    start(`<div data-testid="notice"></div><div data-testid="strip"></div>`);
    const [notice, strip] = root().children;
    notice!.toggleAttribute("hidden", true);
    frame();
    notice!.toggleAttribute("hidden", false);
    frame(100);
    flickers();
    strip!.toggleAttribute("data-away", true);
    frame();
    strip!.toggleAttribute("data-away", false);
    frame(100);
    expect(flickers().map(({ what, how }) => [what.id, how])).toEqual([
      ["notice", "hidden"],
      ["strip", "moved"],
    ]);
  });

  // Each of these looks the same in the DOM, but nobody sees a flicker or the user made it.
  it("records nothing when the replacement is painted at once", () => {
    start(feed("t-9", message("m-1")));
    root().innerHTML = LOADING;
    root().innerHTML = feed("t-9", message("m-1"));
    frame();
    expect(flickers()).toEqual([]);
  });

  it("records nothing when it stays away, or when the user acted or scrolled meanwhile", () => {
    const blink = (between: () => void, ms = 300) => {
      const html = root().innerHTML;
      root().innerHTML = "";
      frame();
      between();
      root().innerHTML = html;
      frame(ms);
      vi.advanceTimersByTime(1000);
    };
    start(`<div data-testid="panel"></div>`);
    blink(() => {}, 5000);
    blink(() => {
      vi.advanceTimersByTime(100);
      window.dispatchEvent(new Event("pointerdown"));
    });
    blink(() => {
      userMovedAt = Date.now();
    });
    expect(flickers()).toEqual([]);
    vi.advanceTimersByTime(1000);
    blink(() => {});
    expect(flickers()).toHaveLength(1);
  });

  it("does not miss the conversation the user left for another, but does miss what should have stayed", () => {
    const page = (thread: string, id: string, body: string) =>
      `<div data-testid="main-chat">${body || feed(thread, message(id))}<div data-testid="composer"></div></div>`;
    start(page("q-1", "m-1", ""));
    tracker.noteNavigation();
    root().innerHTML = page("", "", LOADING);
    frame();
    root().innerHTML = page("q-2", "m-2", "");
    frame(400);
    expect(flickers()).toEqual([]);

    tracker.noteNavigation();
    root().innerHTML = LOADING;
    frame();
    root().innerHTML = page("q-3", "m-3", "");
    frame(400);
    expect(flickers()).toMatchObject([{ what: { id: "composer" }, count: 1 }]);
  });

  // On a phone the keyboard and turning the screen push the bottom bars out and back while the page
  // follows; and hover cards come and go with the mouse.
  it("leaves out what a change of the screen's size pushed out of view, and hover cards", () => {
    const strip = `<div data-testid="strip"></div>`;
    const card = `<div data-hover-preview=""><div data-testid="card"></div></div>`;
    start(strip + card);
    const away = (is: boolean) => root().querySelector('[data-testid="strip"]')!.toggleAttribute("data-away", is);
    window.dispatchEvent(new Event("resize"));
    away(true);
    root().lastElementChild!.remove();
    frame();
    away(false);
    root().insertAdjacentHTML("beforeend", card);
    frame(40);
    expect(flickers()).toEqual([]);

    // Taken off the page at that moment, it still blinked.
    window.dispatchEvent(new Event("resize"));
    root().firstElementChild!.remove();
    frame();
    root().insertAdjacentHTML("afterbegin", strip);
    frame(40);
    expect(flickers()).toMatchObject([{ what: { id: "strip" }, how: "removed" }]);
  });

  it("follows list rows by item, and leaves out popups", () => {
    const rows = `<div data-ui-list="sidebar-threads"><div data-testid="row" data-ui-item="q-1"></div><div data-testid="row" data-ui-item="q-2"></div></div>`;
    start(`${rows}<div role="tooltip"><span data-testid="tip"></span></div>`);
    root().querySelector('[data-ui-item="q-2"]')!.remove();
    root().querySelector('[role="tooltip"]')!.remove();
    frame();
    root().innerHTML = `${rows}<div role="tooltip"><span data-testid="tip"></span></div>`;
    frame(200);
    expect(flickers()).toMatchObject([{ what: { id: "row", item: "q-2", list: "sidebar-threads" }, count: 1 }]);
  });
});
