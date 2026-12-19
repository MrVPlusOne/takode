// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UiLogEvent } from "../../shared/ui-log.js";
import { uiLogEventSchema } from "../../server/ui-log-schema.js";
import { layoutShiftEvent, startUiLog } from "./ui-log-recorder.js";
import { noteUiScroll } from "./ui-log-sink.js";

/**
 * Who moved a scroll, from the q-3627 thread incident (the view crept up by itself while the user's
 * trackpad was coasting, and the log called it all the user's): each stretch has one mover (the
 * user, Takode with its reason, or the page), a change of mover mid-burst splits it, every stretch
 * says where it started and ended, and the user's says how much wheel input it had. Also: a click
 * the app carries out as a history step is not "back", and every thread switch is timed.
 */

let stop: (() => void) | null = null;
const bodies: string[] = [];
let top = 0;
let feed: HTMLElement;
const nativeScrollTop = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")!;

beforeEach(() => {
  vi.useFakeTimers();
  bodies.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: { body: string }) => {
      bodies.push(init.body);
      return { ok: true, json: async () => ({}) };
    }),
  );
  vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
    left: 0,
    top: 0,
    right: 100,
    bottom: 500,
    width: 100,
    height: 500,
  } as DOMRect);
  document.body.innerHTML = `
    <div data-testid="message-feed-scroll-container" id="feed" data-feed-session-id="s-1" data-feed-thread-key="q-1">
      <div data-message-id="m-1" data-testid="message">message</div>
    </div>
    <div role="menu" data-testid="thread-tab-group-list">
      <button data-testid="thread-tab-list-row" data-thread-key="q-9" id="menu-row">row</button>
    </div>
    <button data-testid="threads-mode-row" id="row">row</button>`;
  feed = document.getElementById("feed")!;
  top = 10_000;
  document.elementFromPoint = () => null;
  // jsdom doesn't scroll: the feed's position is this test's `top`, which the page's setter moves.
  Object.defineProperty(feed, "scrollHeight", { value: 20_000 });
  Object.defineProperty(feed, "clientHeight", { value: 500 });
  Object.defineProperty(Element.prototype, "scrollTop", {
    configurable: true,
    get(this: Element) {
      return this === feed ? top : 0;
    },
    set(this: Element, value: number) {
      if (this === feed) top = value;
    },
  });
  // The menu sits above the feed at the anchor points; the feed's message is under it.
  document.elementsFromPoint = () => [document.getElementById("menu-row")!, feed.firstElementChild!, feed];
});

afterEach(() => {
  stop?.();
  stop = null;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Object.defineProperty(Element.prototype, "scrollTop", nativeScrollTop);
  document.body.innerHTML = "";
});

async function uploaded(): Promise<UiLogEvent[]> {
  await vi.advanceTimersByTimeAsync(25_000);
  return bodies.flatMap((body) => (JSON.parse(body) as { events: UiLogEvent[] }).events);
}

/** The feed moves by `by` px; `wheel` px of wheel input on it first, when given. */
async function move(by: number, wheel?: number, wait = 150) {
  if (wheel !== undefined) feed.dispatchEvent(new WheelEvent("wheel", { deltaY: wheel, bubbles: true }));
  top += by;
  feed.dispatchEvent(new Event("scroll"));
  await vi.advanceTimersByTimeAsync(wait);
}

async function press(element: Element) {
  element.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
  element.dispatchEvent(new MouseEvent("pointerup", { bubbles: true }));
  element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  await vi.advanceTimersByTimeAsync(500);
}

describe("UI log scroll attribution", () => {
  it("splits a burst when the page takes over from the user's trackpad, with positions and wheel input", async () => {
    stop = startUiLog();
    await vi.advanceTimersByTimeAsync(1500);
    await move(0, 0, 600); // the feed's position becomes known at its first scroll event
    // The user scrolls down with the trackpad, then the feed keeps moving up without a pause:
    // the page pulling the view, over half a second after the last wheel input.
    await move(300, 300);
    await move(300, 300);
    for (let step = 0; step < 6; step += 1) await move(-500);
    await vi.advanceTimersByTimeAsync(600);
    const scrolls = (await uploaded()).filter((event) => event.k === "scroll");
    const [user, page] = scrolls;
    expect(scrolls).toHaveLength(2);
    expect(user).toMatchObject({ by: "user", from: 10_000, wheel: 600, height: 20_000 });
    // One continuous burst, recorded as two stretches that meet where the mover changed.
    expect(page).toMatchObject({ by: "page", to: 7600 });
    expect(page.k === "scroll" && user.k === "scroll" && page.from).toBe(user.k === "scroll" && user.to);
    expect(user).toMatchObject({ container: { id: "message-feed-scroll-container", feed: "main", thread: "q-1" } });
    // Anchors are the feed's content, not the menu over it.
    expect(page).toMatchObject({ first: { id: "message", message: "m-1" } });
    for (const event of scrolls) expect(uiLogEventSchema.safeParse(event).success, JSON.stringify(event)).toBe(true);
  });

  it("records Takode's own scroll with the reason it gave, and the click it followed", async () => {
    stop = startUiLog();
    await vi.advanceTimersByTimeAsync(1500);
    await move(0, 0, 600);
    await press(document.getElementById("row")!);
    noteUiScroll(feed, "restore-saved-position");
    feed.scrollTo({ top: 15_000 });
    await move(5000, undefined, 600);
    // A programmatic scroll without a reason is still Takode's, named by its method.
    feed.scrollTop = 16_000;
    feed.dispatchEvent(new Event("scroll"));
    await vi.advanceTimersByTimeAsync(600);
    const scrolls = (await uploaded()).filter((event) => event.k === "scroll");
    expect(scrolls).toEqual([
      expect.objectContaining({
        by: "app",
        reason: "restore-saved-position",
        cause: expect.objectContaining({ id: "threads-mode-row" }),
      }),
      expect.objectContaining({ by: "app", reason: "code-top" }),
    ]);
  });

  it("marks a user stretch that moved far more than its wheel input", async () => {
    // The incident's shape: the trackpad is coasting (small wheel input) while something pulls the view.
    stop = startUiLog();
    await vi.advanceTimersByTimeAsync(1500);
    await move(0, 0, 600);
    await move(-3000, 40);
    await move(-3000, 20, 600);
    const [scroll] = (await uploaded()).filter((event) => event.k === "scroll");
    expect(scroll).toMatchObject({ by: "user", from: 10_000, to: 4000, wheel: 60 });
  });
});

describe("UI log navigation", () => {
  it("credits a click the app carried out as a history step, and times the thread switch", async () => {
    stop = startUiLog();
    await vi.advanceTimersByTimeAsync(1500);
    await press(document.getElementById("row")!);
    // Takode reaches the view by stepping through history: popstate, then the new hash.
    window.dispatchEvent(new PopStateEvent("popstate"));
    window.location.hash = "#/session/s-2?thread=q-5";
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    await vi.advanceTimersByTimeAsync(200);
    const conversation = document.createElement("div");
    conversation.setAttribute("data-feed-session-id", "s-2");
    conversation.setAttribute("data-feed-thread-key", "q-5");
    conversation.innerHTML = `<div data-message-id="m-9">hi</div>`;
    document.body.append(conversation);
    await vi.advanceTimersByTimeAsync(100);
    const events = await uploaded();
    const nav = events.find((event) => event.k === "nav" && event.to.thread === "q-5");
    expect(nav).toMatchObject({ via: "press", control: { id: "threads-mode-row" } });
    const slow = events.find((event) => event.k === "slow");
    expect(slow).toMatchObject({ what: "thread", thread: "q-5" });
  });
});

describe("UI log layout shifts", () => {
  it("names the message that moved, how far, and how many elements moved", () => {
    document.body.innerHTML = `
      <div data-testid="message-feed-scroll-container" data-feed-session-id="s-1" data-feed-thread-key="q-1">
        <div id="spacer"></div>
        <div data-message-id="m-7" data-testid="report-card"><p id="inside">text</p></div>
      </div>`;
    const rect = (y: number) => ({ y }) as DOMRectReadOnly;
    const event = layoutShiftEvent(
      {
        value: 0.21,
        sources: [
          { node: document.getElementById("spacer"), previousRect: rect(0), currentRect: rect(0) },
          { node: document.getElementById("inside"), previousRect: rect(400), currentRect: rect(-300) },
        ],
      },
      1,
    );
    expect(event).toMatchObject({
      what: "layout",
      amount: 210,
      control: { id: "report-card", message: "m-7", feed: "main", thread: "q-1" },
      dy: -700,
      sources: 2,
    });
    // Shifts right after the user's input, and tiny ones, are not changes the user didn't make.
    expect(layoutShiftEvent({ value: 0.3, hadRecentInput: true }, 1)).toBeNull();
    expect(layoutShiftEvent({ value: 0.01 }, 1)).toBeNull();
  });
});
