// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installAppViewportSizing, reportedHeights, roomMade, visibleSpan } from "./app-viewport.js";

class MockVisualViewport extends EventTarget {
  height: number;

  constructor(height: number) {
    super();
    this.height = height;
  }
}

let originalVisualViewport: VisualViewport | null;
let originalInnerHeight: number;

beforeEach(() => {
  originalVisualViewport = window.visualViewport;
  originalInnerHeight = window.innerHeight;
  document.documentElement.removeAttribute("style");
  document.body.removeAttribute("style");
  document.body.innerHTML = '<div id="root"></div>';
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 844 });
});

afterEach(() => {
  Object.defineProperty(window, "innerHeight", { configurable: true, value: originalInnerHeight });
  Object.defineProperty(window, "visualViewport", { configurable: true, value: originalVisualViewport });
});

describe("installAppViewportSizing", () => {
  it("sizes the root chain without shrinking to visualViewport height", () => {
    const visualViewport = new MockVisualViewport(520);
    Object.defineProperty(window, "visualViewport", { configurable: true, value: visualViewport });

    const cleanup = installAppViewportSizing(window);

    expect(document.documentElement.style.height).toBe("100dvh");
    expect(document.documentElement.style.overflow).toBe("hidden");
    expect(document.documentElement.style.width).toBe("100vw");
    expect(document.body.style.height).toBe("100%");
    expect(document.body.style.width).toBe("100%");
    expect(document.body.style.margin).toBe("0px");
    expect(document.getElementById("root")?.style.height).toBe("100%");
    expect(document.getElementById("root")?.style.width).toBe("100%");

    visualViewport.height = 480;
    visualViewport.dispatchEvent(new Event("resize"));
    visualViewport.dispatchEvent(new Event("scroll"));
    expect(document.documentElement.style.height).toBe("100dvh");

    document.dispatchEvent(new FocusEvent("focusin"));
    document.dispatchEvent(new FocusEvent("focusout"));
    window.dispatchEvent(new Event("orientationchange"));
    expect(document.documentElement.style.height).toBe("100dvh");

    cleanup();
  });
});

// The sizes are the user's iPhone's, from its UI log: 440 x 894, 468 left by a healthy keyboard; after
// the phone was turned and back, 826 on one day and a negative height on another.
describe("on an iPhone", () => {
  const TAG = "width=device-width, initial-scale=1.0, maximum-scale=1, interactive-widget=resizes-content";
  const html = document.documentElement;
  let visual: MockVisualViewport & { offsetTop: number };
  let field: HTMLTextAreaElement;
  let tag: HTMLMetaElement;
  let stop: () => void;
  let sizes: { page: number; visible: number };

  /** What iOS reports: the page's size, and what the visual viewport shows of it. */
  function report(width: number, height: number, visible = height, offsetTop = 0) {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
    sizes = { page: height, visible };
    visual.offsetTop = offsetTop;
    window.dispatchEvent(new Event("resize"));
    visual.dispatchEvent(new Event("resize"));
  }
  function turnAndBack() {
    report(832, 440);
    report(440, 894);
  }

  beforeEach(() => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)");
    vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    visual = Object.assign(new MockVisualViewport(894), { offsetTop: 0 });
    Object.defineProperty(window, "visualViewport", { configurable: true, value: visual });
    Object.defineProperty(window, "innerHeight", { configurable: true, get: () => sizes.page });
    Object.defineProperty(visual, "height", { configurable: true, get: () => sizes.visible });
    report(440, 894);
    document.head.innerHTML = `<meta name="viewport" content="${TAG}">`;
    tag = document.querySelector("meta")!;
    document.body.innerHTML = '<div id="root"><textarea></textarea></div>';
    field = document.querySelector("textarea")!;
    stop = installAppViewportSizing(window);
  });
  afterEach(() => {
    stop();
    window.sessionStorage.clear();
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.head.innerHTML = "";
    document.body.innerHTML = "";
  });

  it("leaves the keyboard to the browser while the phone was never turned", () => {
    field.focus();
    report(440, 468);
    expect(html.style.height).toBe("100dvh");
    expect(document.body.style.transform).toBe("");
    expect(tag.content).toBe(TAG);
    expect(visibleSpan().height).toBe(468);
  });

  it("makes the room itself once the phone was turned, and gives it back", async () => {
    turnAndBack();
    expect(tag.content).toBe("width=device-width, initial-scale=1.0, maximum-scale=1");
    expect(html.style.height).toBe("100dvh");

    // iOS now leaves the page alone and moves it up to show the field.
    field.focus();
    report(440, 894, 468, 300);
    expect(html.style.height).toBe("468px");
    expect(html.style.getPropertyValue("--app-height")).toBe("468px");
    expect(window.scrollTo).toHaveBeenCalledWith(0, 0);
    expect(document.body.style.transform).toBe("translateY(300px)");
    expect(visibleSpan()).toEqual({ top: 300, bottom: 768, height: 468 });

    field.blur();
    await new Promise((resolve) => setTimeout(resolve));
    expect(html.style.height).toBe("100dvh");
    expect(document.body.style.transform).toBe("");
    expect(roomMade()).toBeNull();
  });

  it.each([826, -62])("goes by the last right keyboard when the visual viewport says %i too", (wrong) => {
    vi.useFakeTimers();
    field.focus();
    report(440, 468);
    vi.advanceTimersByTime(1000);
    field.blur();
    report(440, 894);
    turnAndBack();
    field.focus();
    report(440, 894, wrong);
    expect(html.style.height).toBe("468px");
    expect(visibleSpan().height).toBe(468);
  });

  // Turned while typing, the page was 440 x 440 for a moment: the height of one way up with the width
  // of the other. Taken for a keyboard, it left the message box 28 px too high from then on, and
  // roomMade() kept saying 440 with the phone on its side.
  it("does not take the sizes in the middle of a turn for a keyboard", () => {
    vi.useFakeTimers();
    field.focus();
    report(440, 468);
    vi.advanceTimersByTime(1000);
    field.blur();
    report(440, 894);
    turnAndBack();
    field.focus();
    report(440, 440);
    report(832, 440);
    expect(roomMade()).toBeNull();
    report(440, 894, 440);
    report(440, 894);
    report(440, 894, -62);
    expect(html.style.height).toBe("468px");
  });

  // jsdom can't scroll to a caret; Safari's engine was seen to do it at every key with the body in the
  // flow, and never with it fixed. Without that, typing flickered: the page left and was put back.
  it("fixes the body while it makes room, so that typing cannot scroll the page", async () => {
    turnAndBack();
    expect(document.body.style.position).toBe("");
    field.focus();
    report(440, 894, 468);
    expect(document.body.style.position).toBe("fixed");
    // A fixed body's percentages are of the whole page, which the keyboard covers part of.
    expect(document.body.style.height).toBe("468px");

    field.blur();
    await new Promise((resolve) => setTimeout(resolve));
    expect(document.body.style.position).toBe("");
    expect(document.body.style.height).toBe("100%");
  });

  it("takes over at the first size that cannot be right, turned or not", () => {
    // The app may not see a turn, for example one that happened while it was in the background.
    field.focus();
    report(440, -120);
    expect(tag.content).not.toContain("interactive-widget");
    expect(html.style.height).toBe("447px"); // No keyboard was measured yet: half the page.
    // Told to leave the page alone, iOS reports it whole again, and what the keyboard leaves of it.
    report(440, 894, 468);
    expect(html.style.height).toBe("468px");
  });

  // The tab group menu showed two of nine rows: the height below zero had stayed after the keyboard
  // closed, and a menu limited to what is visible got its least height.
  it("gives scripts the real height where iOS keeps a wrong one after the keyboard closed", () => {
    turnAndBack();
    const heights: number[] = [];
    visual.addEventListener("resize", () => heights.push(visual.height));
    report(440, 894, -62);
    expect([window.innerHeight, visual.height]).toEqual([894, 894]);
    expect(heights.at(-1)).toBe(894);
    expect(html.style.getPropertyValue("--app-height")).toBe("100dvh");
    expect(reportedHeights()).toEqual({ page: 894, visible: -62 }); // For the UI log.
  });

  it("gives scripts the height above the keyboard while typing, and tells them when it changes", async () => {
    turnAndBack();
    field.focus();
    const heights: number[][] = [];
    window.addEventListener("resize", () => heights.push([window.innerHeight, visual.height]));
    report(440, 894, 468);
    expect(heights.at(-1)).toEqual([468, 468]);
    // The keyboard goes and iOS says nothing.
    field.blur();
    await new Promise((resolve) => setTimeout(resolve));
    expect(heights.at(-1)).toEqual([894, 894]);
  });

  it("still knows after a reload that the phone was turned, and how high its keyboard is", () => {
    vi.useFakeTimers();
    turnAndBack();
    field.focus();
    report(440, 894, 468);
    vi.advanceTimersByTime(1000);
    field.blur();
    stop();
    expect(window.innerHeight).toBe(894);

    tag.content = TAG;
    report(440, 894, -62);
    stop = installAppViewportSizing(window);
    expect(tag.content).not.toContain("interactive-widget");
    expect(visual.height).toBe(894);
    field.focus();
    report(440, 894, -62);
    expect(html.style.height).toBe("468px");
  });

  it("keeps the whole height for a field focused without the keyboard", () => {
    turnAndBack();
    field.focus();
    report(440, 894);
    expect(html.style.height).toBe("100dvh");
  });
});
