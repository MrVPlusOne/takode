// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveUiLogEvents, type UiLogEvent } from "../../shared/ui-log.js";
import { uiLogEventSchema } from "../../server/ui-log-schema.js";
import { startUiLog } from "./ui-log-recorder.js";

/**
 * What the UI log attributes to whom, from the first real recording's findings: a control without a
 * test id of its own is never logged as the named element around it; a list moving because of what
 * the user opened is not "changed without you"; the page scrolling in answer to a click is not the
 * user scrolling, and a scroll's anchors are the scrolled content, not a menu over it; a list's
 * later offers carry only what changed.
 */

let stop: (() => void) | null = null;
const bodies: string[] = [];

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
  // jsdom lays nothing out: every element gets a box on screen so lists and controls count as shown.
  vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
    left: 0,
    top: 0,
    right: 100,
    bottom: 20,
    width: 100,
    height: 20,
  } as DOMRect);
  document.elementFromPoint = () => null;
});

afterEach(() => {
  stop?.();
  stop = null;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

/** Everything uploaded so far, after letting pending work and the 20 s upload run. */
async function uploaded(): Promise<Array<UiLogEvent & { seq: number }>> {
  await vi.advanceTimersByTimeAsync(25_000);
  return bodies.flatMap((body) => (JSON.parse(body) as { events: Array<UiLogEvent & { seq: number }> }).events);
}

async function press(element: Element) {
  element.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
  element.dispatchEvent(new MouseEvent("pointerup", { bubbles: true }));
  element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  await vi.advanceTimersByTimeAsync(500);
}

describe("UI log attribution", () => {
  it("logs a control without its own test id as around>tag, never as the element around it", async () => {
    document.body.innerHTML = `
      <div data-testid="composer-footer-toolbar">
        <button id="send">Send</button>
        <button data-testid="composer-mic-button">Mic</button>
      </div>`;
    stop = startUiLog();
    await press(document.getElementById("send")!);
    await press(document.querySelector('[data-testid="composer-mic-button"]')!);
    const events = await uploaded();
    const presses = events.filter((event) => event.k === "press").map((event) => event.down.id);
    expect(presses).toEqual(["composer-footer-toolbar>button", "composer-mic-button"]);
    // "On screen" uses the same names, so both have a denominator.
    const view = resolveUiLogEvents(events).find((event) => event.k === "view");
    expect(view?.k === "view" && view.controls).toEqual(
      expect.arrayContaining(["composer-footer-toolbar>button", "composer-mic-button"]),
    );
    for (const event of events) expect(uiLogEventSchema.safeParse(event).success, JSON.stringify(event)).toBe(true);
  });

  it("counts a reorder as the user's doing when what moved up is what they opened, otherwise not", async () => {
    document.body.innerHTML = `
      <div data-ui-list="sidebar-threads">
        <button data-testid="threads-mode-row" data-ui-item="q-1" data-thread-key="q-1">1</button>
        <button data-testid="threads-mode-row" data-ui-item="q-2" data-thread-key="q-2">2</button>
        <button data-testid="threads-mode-row" data-ui-item="q-3" data-thread-key="q-3">3</button>
      </div>
      <button data-testid="thread-tab-list-row-select" data-thread-key="q-3">open q-3</button>
      <button data-testid="other" id="other">other</button>`;
    const list = document.querySelector("[data-ui-list]")!;
    const row = (id: string) => list.querySelector(`[data-ui-item="${id}"]`)!;
    stop = startUiLog();
    await vi.advanceTimersByTimeAsync(1500);
    // The user opens q-3 from elsewhere; the list then moves q-3 to the top (recency), a moment later.
    await press(document.querySelector('[data-testid="thread-tab-list-row-select"]')!);
    list.prepend(row("q-3"));
    await press(document.getElementById("other")!);
    // Then q-2 jumps up on its own (an agent answered there).
    list.prepend(row("q-2"));
    await press(document.getElementById("other")!);
    const shifts = (await uploaded()).filter((event) => event.k === "shift" && event.what === "reorder");
    expect(shifts).toHaveLength(1);
    expect(shifts[0]).toMatchObject({ list: "sidebar-threads" });
  });

  it("records a list's later offers as changes that resolve back to the whole list", async () => {
    document.body.innerHTML = `
      <div data-ui-list="sidebar-threads">
        ${Array.from({ length: 10 }, (_, index) => `<button data-testid="row" data-ui-item="q-${index}" data-ui-kind="idle">r</button>`).join("")}
      </div>
      <button data-testid="other" id="other">other</button>`;
    stop = startUiLog();
    await vi.advanceTimersByTimeAsync(1500);
    document.querySelector('[data-ui-item="q-4"]')!.setAttribute("data-ui-kind", "new-results");
    await press(document.getElementById("other")!);
    const events = await uploaded();
    const offers = events.filter((event) => event.k === "offer");
    expect(offers[0]).toMatchObject({ items: expect.any(Array) });
    const last = offers[offers.length - 1];
    expect(last).toMatchObject({ changes: [{ at: 4, item: "q-4", kind: "new-results" }] });
    expect(last).not.toHaveProperty("items");
    const resolved = resolveUiLogEvents(events).filter((event) => event.k === "offer");
    const final = resolved[resolved.length - 1];
    expect(final.k === "offer" && final.items?.[4]).toEqual({ item: "q-4", kind: "new-results" });
    expect(final.k === "offer" && final.items).toHaveLength(10);
  });

  it("tells the page scrolling after a click from the user scrolling, and anchors to the scrolled content", async () => {
    document.body.innerHTML = `
      <div data-testid="message-feed-scroll-container" id="feed">
        <div data-message-id="m-1" data-testid="message">message</div>
      </div>
      <div role="menu" data-testid="thread-tab-group-list">
        <button data-testid="thread-tab-list-row" data-thread-key="q-9" id="menu-row">row</button>
      </div>
      <button data-testid="thread-tab-group-chip" id="chip">group</button>`;
    const feed = document.getElementById("feed")!;
    let top = 0;
    Object.defineProperty(feed, "scrollTop", { get: () => top });
    Object.defineProperty(feed, "clientHeight", { value: 500 });
    // The menu sits above the feed at the anchor points; the feed's message is under it.
    document.elementsFromPoint = () => [document.getElementById("menu-row")!, feed.firstElementChild!, feed];
    stop = startUiLog();
    await vi.advanceTimersByTimeAsync(1500);
    const scroll = async (by: number, wheel: boolean) => {
      if (wheel) window.dispatchEvent(new Event("wheel"));
      top += by;
      feed.dispatchEvent(new Event("scroll"));
      await vi.advanceTimersByTimeAsync(600);
    };
    // The feed's position becomes known at its first scroll event (a tiny one, below the minimum burst).
    await scroll(0, true);
    await press(document.getElementById("chip")!);
    await scroll(3000, false);
    await scroll(400, true);
    const scrolls = (await uploaded()).filter((event) => event.k === "scroll");
    expect(scrolls[0]).toMatchObject({ auto: true, cause: { id: "thread-tab-group-chip" } });
    expect(scrolls[0]).toMatchObject({ first: { id: "message", message: "m-1" } });
    expect(scrolls[1]).not.toHaveProperty("auto");
  });
});
