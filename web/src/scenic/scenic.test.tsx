// @vitest-environment jsdom
/**
 * Scenic backgrounds: the server-saved setting in the store, the classes on <html>, the painted
 * scene behind the conversation (day/night, wide/tall, reduced motion), the side panels' painting,
 * the fanfares, and the Settings picker. Off must add nothing, so several tests check that.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockUpdateSettings = vi.hoisted(() => vi.fn());
// The runner of every living scene. By default the real one, which finds no WebGL in jsdom.
const mockStartScene = vi.hoisted(() => vi.fn());

vi.mock("./living/living-scene.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./living/living-scene.js")>();
  mockStartScene.mockImplementation(actual.startLivingScene);
  return { ...actual, startLivingScene: (...args: unknown[]) => mockStartScene(...args) };
});

vi.mock("../api.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api.js")>();
  return { ...actual, api: { ...actual.api, updateSettings: (...args: unknown[]) => mockUpdateSettings(...args) } };
});

import { useStore } from "../store.js";
import { SettingsScenicBackgroundSection } from "../components/SettingsScenicBackgroundSection.js";
import { ScenicBackdrop, ScenicPanels } from "./ScenicBackdrop.js";
import { scenicAsset, scenicPainting } from "./scenic-pictures.js";
import { playScenicMoment } from "./scenic-moments.js";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SCENIC_REVEAL_EVENT, SCENIC_STYLES, applyScenicClass, getTypingEffectOn } from "./scenic-styles.js";

// Read from disk: Vitest turns a raw stylesheet import into an empty string, so a check on it passed
// whatever the stylesheet held.
const scenicCss = readFileSync(join(__dirname, "scenic.css"), "utf8");
const appCss = readFileSync(join(__dirname, "..", "index.css"), "utf8");

const { startLivingScene: startRealScene } =
  await vi.importActual<typeof import("./living/living-scene.js")>("./living/living-scene.js");

/** Pane size the ResizeObserver stub reports to the backdrop. */
let paneSize = { width: 1000, height: 800 };
let reducedMotion = false;

beforeEach(() => {
  paneSize = { width: 1000, height: 800 };
  reducedMotion = false;
  mockUpdateSettings.mockReset().mockResolvedValue({});
  mockStartScene.mockReset().mockImplementation(startRealScene);
  useStore.setState({ scenicBackground: "off", darkMode: false });
  globalThis.ResizeObserver = class {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(target: Element) {
      Object.defineProperty(target, "clientWidth", { configurable: true, value: paneSize.width });
      Object.defineProperty(target, "clientHeight", { configurable: true, value: paneSize.height });
      this.callback([], this as unknown as ResizeObserver);
    }
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  window.matchMedia = ((query: string) => ({
    matches: query.includes("reduced-motion") ? reducedMotion : false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  // jsdom has no canvas; the lights simply skip drawing.
  HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement["getContext"];
  HTMLElement.prototype.animate = vi.fn(() => ({ cancel() {}, finish() {} })) as unknown as HTMLElement["animate"];
});

afterEach(() => {
  cleanup();
  applyScenicClass("off");
  document.querySelectorAll("[data-scenic-moment]").forEach((layer) => layer.remove());
});

describe("scenic background setting", () => {
  it("saves a choice on the server and goes back to the previous one when saving fails", async () => {
    // The store updates at once so the scene appears immediately; a failed save must not leave
    // the browser showing a background the server never stored.
    useStore.getState().setScenicBackground("starfall");
    expect(useStore.getState().scenicBackground).toBe("starfall");
    expect(mockUpdateSettings).toHaveBeenCalledWith({ scenicBackground: "starfall" });

    mockUpdateSettings.mockRejectedValueOnce(new Error("offline"));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    useStore.getState().setScenicBackground("ink");
    await vi.waitFor(() => expect(useStore.getState().scenicBackground).toBe("starfall"));
  });

  it("puts one style's classes on <html> and removes them all for Off", () => {
    applyScenicClass("pond");
    expect(document.documentElement.classList.contains("scenic")).toBe(true);
    expect(document.documentElement.classList.contains("scenic-pond")).toBe(true);
    applyScenicClass("ink");
    expect(document.documentElement.classList.contains("scenic-pond")).toBe(false);
    expect(document.documentElement.classList.contains("scenic-ink")).toBe(true);
    applyScenicClass("off");
    expect([...document.documentElement.classList].some((name) => name.startsWith("scenic"))).toBe(false);
  });
});

describe("typing effect setting", () => {
  it("plays the typing feel by its setting: never, with a scenic background, or always", () => {
    // With Background (the default) keeps the old behaviour; Always plays on the plain theme too.
    const on = (typingEffect: "off" | "scenic" | "always", scenicBackground: "off" | "ink") => {
      useStore.setState({ typingEffect, scenicBackground });
      return getTypingEffectOn();
    };
    expect(useStore.getState().typingEffect).toBe("scenic");
    expect([on("scenic", "ink"), on("scenic", "off")]).toEqual([true, false]);
    expect([on("always", "ink"), on("always", "off")]).toEqual([true, true]);
    expect([on("off", "ink"), on("off", "off")]).toEqual([false, false]);
  });

  it("saves a choice on the server and goes back to the previous one when saving fails", async () => {
    useStore.setState({ typingEffect: "scenic" });
    useStore.getState().setTypingEffect("always");
    expect(mockUpdateSettings).toHaveBeenCalledWith({ typingEffect: "always" });
    mockUpdateSettings.mockRejectedValueOnce(new Error("offline"));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    useStore.getState().setTypingEffect("off");
    await act(async () => {});
    expect(useStore.getState().typingEffect).toBe("always");
  });
});

describe("ScenicBackdrop", () => {
  it("renders nothing when the setting is Off", () => {
    const { container } = render(<ScenicBackdrop />);
    expect(container).toBeEmptyDOMElement();
  });

  it("paints the day painting in the light theme and the night one in the dark theme", () => {
    useStore.setState({ scenicBackground: "starfall" });
    render(<ScenicBackdrop />);
    expect(screen.getByTestId("scenic-painting").style.backgroundImage).toContain(
      scenicPainting("starfall", false, false),
    );
    expect(screen.getByTestId("scenic-living-scene")).toBeInTheDocument();

    act(() => useStore.setState({ darkMode: true }));
    expect(screen.getByTestId("scenic-painting").style.backgroundImage).toContain("/scenic/starfall-night.v2.webp");
  });

  it("uses the tall painting in a tall window such as a phone's, whatever shape the pane has", () => {
    // Were it the pane's shape, a narrow pane in a wide window would swap paintings as the scenery opens.
    useStore.setState({ scenicBackground: "pond" });
    paneSize = { width: 400, height: 800 };
    render(<ScenicBackdrop />);
    expect(screen.getByTestId("scenic-painting").style.backgroundImage).toContain("/scenic/pond-day.v1.webp");
    cleanup();

    vi.stubGlobal("innerWidth", 400);
    vi.stubGlobal("innerHeight", 850);
    paneSize = { width: 400, height: 420 };
    render(<ScenicBackdrop />);
    expect(screen.getByTestId("scenic-painting").style.backgroundImage).toContain("/scenic/pond-day-portrait.v1.webp");
    vi.unstubAllGlobals();
  });

  it("brings a living painting back after a failure that may pass", () => {
    // On a Mac a WebGL context is lost after sleep or a GPU reset, and a picture fails to load while
    // the server restarts. That used to leave the still painting until the tab was reloaded.
    vi.useFakeTimers();
    let fail = () => {};
    mockStartScene.mockImplementation((_canvas, _recipe, options: { onFail: (retry: boolean) => void }) => {
      fail = () => options.onFail(true);
      return () => {};
    });
    useStore.setState({ scenicBackground: "ink" });
    render(<ScenicBackdrop />);
    const first = screen.getByTestId("scenic-living-scene");

    act(() => fail());
    expect(screen.queryByTestId("scenic-living-scene")).toBeNull();
    expect(screen.getByTestId("scenic-painting")).toBeInTheDocument();
    // A little later it starts again, on a fresh canvas, which gets a fresh context.
    act(() => vi.advanceTimersByTime(5_000));
    expect(screen.getByTestId("scenic-living-scene")).not.toBe(first);
    expect(screen.queryByTestId("scenic-painting")).toBeNull();

    // Each failure waits longer, but showing the tab again tries at once.
    act(() => fail());
    act(() => vi.advanceTimersByTime(5_000));
    expect(screen.queryByTestId("scenic-living-scene")).toBeNull();
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    expect(screen.getByTestId("scenic-living-scene")).toBeInTheDocument();
    vi.useRealTimers();
  });

  it("does not keep trying where the living painting cannot run at all", () => {
    // No WebGL (or a shader that does not compile on this GPU) fails the same way every time.
    vi.useFakeTimers();
    mockStartScene.mockImplementation((_canvas, _recipe, options: { onFail: (retry: boolean) => void }) => {
      options.onFail(false);
      return () => {};
    });
    useStore.setState({ scenicBackground: "ink" });
    render(<ScenicBackdrop />);
    act(() => vi.advanceTimersByTime(10 * 60_000));
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    expect(screen.queryByTestId("scenic-living-scene")).toBeNull();
    expect(mockStartScene).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("asks for the repainted Ink & Paper thumbnails by their new version", () => {
    // Scenic files are cached for good, so a repainted file must change its name.
    expect(scenicAsset("ink-day-thumb")).toBe("/scenic/ink-day-thumb.v4.webp");
    expect(scenicAsset("starfall-day-thumb")).toBe("/scenic/starfall-day-thumb.v1.webp");
  });

  it.each([
    ["ink", "/scenic/ink-wide-day.v1.webp"],
    ["rain", "/scenic/rain-day.v1.webp"],
    ["pond", "/scenic/pond-day.v1.webp"],
    ["starfall", "/scenic/starfall-day.v2.webp"],
  ] as const)("shows %s's still painting where its scene cannot run", async (scenicBackground, file) => {
    // jsdom has neither WebGL nor a 2D canvas, so every scene reports that it cannot run at all.
    useStore.setState({ scenicBackground });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    render(<ScenicBackdrop />);
    await act(async () => {});
    expect(screen.queryByTestId("scenic-living-scene")).toBeNull();
    expect(screen.getByTestId("scenic-painting").style.backgroundImage).toContain(file);
  });

  it("gives another style its chance after one could not run", async () => {
    // Jade Pond needs less of a browser than Ink & Paper: failing in one must not leave the other still.
    vi.spyOn(console, "warn").mockImplementation(() => {});
    useStore.setState({ scenicBackground: "ink" });
    render(<ScenicBackdrop />);
    await act(async () => {});
    expect(screen.queryByTestId("scenic-living-scene")).toBeNull();
    mockStartScene.mockImplementation(() => () => {});
    await act(async () => useStore.setState({ scenicBackground: "pond" }));
    expect(screen.getByTestId("scenic-living-scene")).toBeInTheDocument();
  });
});

describe("ScenicPanels", () => {
  it("gives the side panels the painting while a style is on and clears it for Off", () => {
    useStore.setState({ scenicBackground: "ink", darkMode: true });
    render(<ScenicPanels />);
    expect(document.documentElement.style.getPropertyValue("--scenic-plate")).toContain(
      "/scenic/ink-tall-night.v1.webp",
    );
    act(() => useStore.setState({ scenicBackground: "off" }));
    expect(document.documentElement.style.getPropertyValue("--scenic-plate")).toBe("");
  });
});

describe("playScenicMoment", () => {
  const quest = { kind: "quest-complete", questId: "q-1", title: "Calm water" } as const;

  it("plays nothing when the setting is Off or with reduced motion", () => {
    playScenicMoment(quest, null);
    expect(document.querySelector("[data-scenic-moment]")).toBeNull();

    useStore.setState({ scenicBackground: "starfall" });
    reducedMotion = true;
    playScenicMoment(quest, null);
    expect(document.querySelector("[data-scenic-moment]")).toBeNull();
  });

  it.each([
    "starfall",
    "pond",
  ] as const)("signals %s to celebrate behind the conversation without a second title card", (scenicBackground) => {
    useStore.setState({ scenicBackground });
    const reveal = vi.fn();
    window.addEventListener(SCENIC_REVEAL_EVENT, reveal);
    // On a narrow screen the scene still plays, even if the card has no free margin.
    const { container } = render(
      <div data-testid="main-chat">
        <section data-testid="quest-completion-summary">
          <span />
        </section>
      </div>,
    );
    const pane = container.firstElementChild!;
    const card = screen.getByTestId("quest-completion-summary");
    const label = card.firstElementChild;
    Object.defineProperty(card, "offsetWidth", { value: 380 });
    card.getBoundingClientRect = () => new DOMRect(20, 200, 380, 100);
    pane.getBoundingClientRect = () => new DOMRect(0, 0, 410, 740);
    playScenicMoment(quest, label);
    expect(reveal).toHaveBeenCalledTimes(1);
    expect(document.querySelector("[data-scenic-moment]")).toBeNull();

    // With room on the right, the entire motif sits beside the card, away from its label.
    pane.getBoundingClientRect = () => new DOMRect(0, 0, 800, 740);
    playScenicMoment(quest, label);
    window.removeEventListener(SCENIC_REVEAL_EVENT, reveal);
    expect(reveal).toHaveBeenCalledTimes(2);
    const flourish = document.querySelector("[data-scenic-moment]");
    expect(flourish?.childElementCount).toBeGreaterThan(0);
    expect(flourish?.textContent).toBe("");
    for (const piece of flourish!.children) {
      expect(Number.parseFloat((piece as HTMLElement).style.left)).toBeGreaterThanOrEqual(368);
    }
  });

  it("plays a small landing without lifting the veil", () => {
    useStore.setState({ scenicBackground: "pond" });
    const reveal = vi.fn();
    window.addEventListener(SCENIC_REVEAL_EVENT, reveal);
    playScenicMoment({ kind: "landed" }, null);
    window.removeEventListener(SCENIC_REVEAL_EVENT, reveal);
    expect(reveal).not.toHaveBeenCalled();
    expect(document.querySelector("[data-scenic-moment]")).not.toBeNull();
  });
});

it("leaves Rainy Window's celebration to its scene, with nothing over the conversation", () => {
  useStore.setState({ scenicBackground: "rain" });
  const reveal = vi.fn();
  window.addEventListener(SCENIC_REVEAL_EVENT, reveal);
  playScenicMoment({ kind: "quest-complete", questId: "q-1", title: "Calm water" }, null);
  window.removeEventListener(SCENIC_REVEAL_EVENT, reveal);
  expect(reveal).toHaveBeenCalledTimes(1);
  expect(document.querySelector("[data-scenic-moment]")).toBeNull();
});

describe("SettingsScenicBackgroundSection", () => {
  it("offers Off and each style, marks the saved one and saves a new pick", () => {
    useStore.setState({ scenicBackground: "off" });
    render(<SettingsScenicBackgroundSection />);
    const radios = screen.getAllByRole("radio");
    expect(radios.map((radio) => radio.textContent)).toEqual([
      "Off",
      "Ink & Paper",
      "Rainy Window",
      "Jade Pond",
      "Starfall",
    ]);
    expect(screen.getByRole("radio", { name: "Off" })).toHaveAttribute("aria-checked", "true");

    fireEvent.click(screen.getByRole("radio", { name: "Jade Pond" }));
    expect(mockUpdateSettings).toHaveBeenCalledWith({ scenicBackground: "pond" });
    expect(screen.getByRole("radio", { name: "Jade Pond" })).toHaveAttribute("aria-checked", "true");
  });
});

describe("message times", () => {
  // On a wide feed, message times normally sit in the left margin beside the paper column. With
  // a scenic background that margin shows the painting, where a time was hard to read, so every
  // margin placement must be limited to feeds without one; times then sit with their messages.
  it("moves message times into the feed's margin only without a scenic background", () => {
    const block = appCss.match(/@container feed \(min-width: 59rem\) \{([\s\S]*?)\n\}/)?.[1];
    expect(block).toBeTruthy();
    const selectors = [...block!.matchAll(/^\s*([^{}]+?)\s*\{/gm)].map((match) => match[1]);
    expect(selectors.length).toBeGreaterThan(0);
    for (const selector of selectors) expect(selector).toMatch(/^html:not\(\.scenic\) /);
  });
});

/** Every rule of a stylesheet (comments and keyframes removed) as its selector list and body. */
function cssRules(source: string): { selectors: string[]; body: string }[] {
  const css = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@keyframes[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, "");
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => {
    const selectors: string[] = [];
    let depth = 0;
    let current = "";
    for (const char of match[1]!) {
      if (char === "(") depth += 1;
      if (char === ")") depth -= 1;
      if (char === "," && depth === 0) {
        selectors.push(current.trim());
        current = "";
      } else {
        current += char;
      }
    }
    selectors.push(current.trim());
    return { selectors: selectors.filter(Boolean), body: match[2]! };
  });
}

describe("message sheets", () => {
  const rules = cssRules(scenicCss);

  it("styles nothing while the setting is Off", () => {
    // Off must look exactly as before: every selector needs a scenic class from <html>.
    const selectors = rules.flatMap((rule) => rule.selectors);
    expect(selectors.length).toBeGreaterThan(20);
    expect(selectors.filter((selector) => !/\.scenic\b|\.scenic-/.test(selector))).toEqual([]);
  });

  it("gives each message its own sheet and leaves the gaps between them clear", () => {
    // One opaque sheet under the whole conversation hid nearly all of the painting on a phone, so
    // the conversation column itself must have no backing; turn items and answer cards carry it.
    const columnRules = rules.filter((rule) =>
      rule.selectors.some((selector) => /\[data-feed-content-root="true"\]$/.test(selector)),
    );
    expect(columnRules.length).toBeGreaterThan(0);
    for (const rule of columnRules) expect(rule.body).not.toMatch(/background|box-shadow/);

    const sheeted = rules
      .filter((rule) => /background:\s*var\(--scenic-sheet\)/.test(rule.body))
      .flatMap((rule) => rule.selectors);
    expect(sheeted.some((selector) => /\.turn-container > :where\(:not\(/.test(selector))).toBe(true);
    expect(sheeted.some((selector) => /\.turn-container > \* > \.rounded-xl$/.test(selector))).toBe(true);
  });

  it("puts a leader's Home list on a sheet, since its phone rows have no card of their own", () => {
    // Jiayi (Dec 20): on the iPhone the Home rows sat straight on the painting and faded into its
    // mist. `LeaderHomePage` wraps the list and its links in `[data-home-sheet]` (its test checks).
    const sheeted = rules
      .filter((rule) => /background:\s*var\(--scenic-sheet\)/.test(rule.body))
      .flatMap((rule) => rule.selectors);
    expect(sheeted).toContain("html.scenic [data-home-sheet]");
  });

  it("gives every style a day and a night palette and its pictures", () => {
    // Each style's name reaches its colours and files only by spelling, which nothing else checks.
    const selectors = rules.flatMap((rule) => rule.selectors);
    for (const { id } of SCENIC_STYLES) {
      expect(selectors).toContain(`html.scenic-${id}`);
      expect(selectors).toContain(`html.dark.scenic-${id}`);
      for (const time of ["day", "night"]) {
        const paintings = [false, true].map((tall) => scenicPainting(id, time === "night", tall));
        for (const picture of [...paintings, scenicAsset(`${id}-${time}-thumb`)]) {
          const file = join(__dirname, "../../public", picture);
          expect(existsSync(file), file).toBe(true);
        }
      }
    }
  });

  it("backs the user menu with paper where it sits outside the bubble on the painting", () => {
    // On phones this trigger is always visible, even where the image is as dark as the dots.
    const menu = rules.find((rule) => rule.selectors.some((s) => s.includes("message-time-user-menu")));
    expect(menu?.body).toContain("background: var(--scenic-sheet)");
  });

  it("never changes the app's fonts", () => {
    // Jiayi found a serif on Ink & Paper's quest strip and on headings maddening: the messages with
    // headings looked foreign beside the rest. The scenic stylesheets keep every font as it is.
    const inkCss = readFileSync(join(__dirname, "ink-textures.css"), "utf8");
    for (const css of [scenicCss, inkCss]) {
      const fonts = cssRules(css).flatMap((rule) => [...rule.body.matchAll(/(?:^|[;\s])(font(?:-family)?)\s*:/g)]);
      expect(fonts.map((match) => match[1])).toEqual([]);
    }
    // The celebrations build their styles in code; their seals are drawn from outlines, not a font.
    for (const file of ["scenic-moments.ts", "ink-celebration.ts"]) {
      const code = readFileSync(join(__dirname, file), "utf8");
      expect(code.match(/fontFamily|font-family|font\s*:|font-style/g) ?? []).toEqual([]);
    }
  });

  it("gives the live-line slip only to status lines, not to pending messages", () => {
    // The slip once matched every block under the feed's footer ids, which pending messages share,
    // and wrapped a message still sending in a dark oval until it landed.
    const selectors = rules.flatMap((rule) => rule.selectors);
    expect(selectors.filter((selector) => selector.includes("data-feed-block-id"))).toEqual([]);
    expect(selectors.some((selector) => selector.includes("[data-feed-status-line]"))).toBe(true);
  });

  it("puts the activity summary on top of the turn's sheet, as its header", () => {
    // On a slip of its own the summary floated above the sheet and read as a chip hiding something
    // of its own (Jiayi), not as the header of the turn below it, as it reads without a painting.
    const bodyFor = (selector: string) => rules.find((rule) => rule.selectors.includes(selector))?.body ?? "";
    const header = "html.scenic .turn-container > :has(> [data-turn-toggle]):has(+ :not(:empty))";
    expect(bodyFor(header)).toMatch(/background:\s*var\(--scenic-sheet\)/);
    expect(bodyFor(header)).toMatch(/border-radius:\s*12px 12px 0 0/);
    // The sheet below squares its top corners to join it, whether it is a plain sheet or a card.
    expect(bodyFor("html.scenic .turn-container > :has(> [data-turn-toggle]) + :not(:empty)")).toMatch(
      /border-top-left-radius:\s*0/,
    );
    expect(bodyFor("html.scenic .turn-container > :has(> [data-turn-toggle]) + * > .rounded-xl")).toMatch(
      /border-top-left-radius:\s*0/,
    );
    expect(bodyFor("html.scenic .turn-container > :has(+ :not(:empty)) > [data-turn-toggle]")).toMatch(
      /background:\s*none/,
    );
  });

  it("keeps the label slips light enough for the summary's own rules to apply", () => {
    // The slips once shared an `:is()` with the message-time selector, which lent the summary that
    // selector's weight: the night rule meant to drop the summary's ring never applied, and a rule
    // for the summary as a header would not have either. `:where()` adds no weight.
    const slip = rules.find((rule) =>
      rule.selectors.some((selector) => selector.includes("minute-boundary-timestamp")),
    );
    expect(slip?.body).toMatch(/background:\s*var\(--scenic-sheet\)/);
    expect(slip?.selectors.find((selector) => selector.includes("[data-turn-toggle]"))).toMatch(
      /^html\.scenic :where\(/,
    );
  });

  it("gives activity holding messages from mid-turn its sheet", () => {
    // A worker's turn can hold its leader's messages, which arrive while it works. Excluding every
    // turn item with a message bubble from the sheet left that whole activity, answers included,
    // on the bare painting; only the message that opens the turn (its first item) sits on it.
    const sheet = rules.find((rule) =>
      rule.selectors.some((selector) => /^html\.scenic \.turn-container > :where\(:not\(/.test(selector)),
    );
    expect(sheet?.body).toMatch(/background:\s*var\(--scenic-sheet\)/);
    const selector = sheet!.selectors[0]!;
    expect(selector).toContain(':first-child:has([data-testid="user-message-bubble"])');
    expect(selector.match(/user-message-bubble/g)).toHaveLength(1);
  });

  it("lets the thread's status row float, with paper only under what is on it", () => {
    // A full-width sheet under the status row's one chip read as a large empty backing on the
    // phone (Jiayi). The row stays off the sheet rule; the chip carries its own slip of the sheet's
    // paper, and each see-through card under it gets a sheet of its own. The waited-on quests card
    // once had none, leaving its text on the bare painting; its amber tint lies over the sheet.
    const sheet = rules.find((rule) =>
      rule.selectors.some((selector) => /^html\.scenic \.turn-container > :where\(:not\(/.test(selector)),
    );
    expect(sheet!.selectors[0]).toContain("[data-feed-thread-status-footer]");

    const bodyFor = (selector: string) => rules.find((rule) => rule.selectors.includes(selector))?.body ?? "";
    expect(bodyFor("html.scenic [data-thread-status-chip]")).toMatch(/background:\s*var\(--scenic-sheet\)/);
    expect(bodyFor("html.scenic [data-feed-thread-status-footer] > [data-thread-status-card]")).toMatch(
      /background:\s*var\(--scenic-sheet\)/,
    );
    expect(bodyFor('html.scenic [data-feed-thread-status-footer] > [data-testid="waiting-on-quests"]')).toMatch(
      /background:[^;]*--color-cc-warning[^;]*var\(--scenic-sheet\)/,
    );
  });

  it("gives your messages on paper a deeper tone of the bubble", () => {
    // The side column's paper, and a turn's sheet, are nearly the bubble's colour (Jiayi: they
    // blended in Ink & Paper), so there the bubble and the time beside it take the deeper tone, by
    // day and by night.
    const bodiesFor = (pattern: RegExp) =>
      rules
        .filter((rule) => rule.selectors.some((selector) => pattern.test(selector)))
        .map((rule) => rule.body)
        .join("\n");
    expect(bodiesFor(/^html\.scenic$/)).toMatch(
      /--scenic-deep-bubble:\s*color-mix\(in oklab, var\(--color-cc-user-bubble\)/,
    );
    expect(bodiesFor(/^html\.dark\.scenic$/)).toContain("--scenic-deep-bubble");
    const bubbles = rules.find((rule) =>
      rule.selectors.some(
        (selector) => /\[data-testid="user-message-bubble"\]$/.test(selector) && selector.includes(":is("),
      ),
    );
    expect(bubbles?.body).toContain("--color-cc-user-bubble: var(--scenic-deep-bubble)");
    expect(bubbles?.selectors[0]).toContain('[data-testid="side-column-panel"]');
    expect(bubbles?.selectors[0]).toContain(".turn-container > :not(:first-child)");
    expect(bodiesFor(/side-column-panel"\][\s\S]*message-time-label/)).toContain("var(--scenic-deep-bubble)");
  });

  it("makes the sheet from each theme's own paper, by day and by night", () => {
    // Each theme sets its page and card colours; the sheet is mixed from
    // them rather than from a fixed colour, so every theme keeps its own paper.
    const sheetFor = (selector: string) =>
      rules.find((rule) => rule.selectors.includes(selector))?.body.match(/--scenic-sheet:\s*([^;]+);/)?.[1];
    expect(sheetFor("html.scenic")).toContain("var(--color-cc-bg)");
    expect(sheetFor("html.dark.scenic")).toContain("var(--color-cc-card)");
  });
});

describe("layering", () => {
  // Menus, popovers and hover cards rely on their z-index counting across the page. A property
  // that makes a stacking context on a styled container (the status-row bar's backdrop blur once
  // did) confines their z-index to that container, and the conversation after it then covers the
  // open menu. The keyframes only animate the backdrop's own layers, so they are left out.
  it("adds no stacking context to the page's own elements", () => {
    expect(scenicCss).toContain("html.scenic");
    const css = scenicCss
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/@keyframes[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, "");
    const stacking =
      /(?:^|[;{\s])(isolation|z-index|transform|filter|backdrop-filter|opacity|will-change|perspective|contain|mix-blend-mode|clip-path|mask(?:-image)?)\s*:/g;
    expect([...css.matchAll(stacking)].map((match) => match[1])).toEqual([]);
  });

  it("keeps the backdrop out of the stacking order so the conversation after it paints on top", () => {
    useStore.setState({ scenicBackground: "ink" });
    render(<ScenicBackdrop />);
    const backdrop = screen.getByTestId("scenic-backdrop");
    expect(backdrop.className).not.toMatch(/(?:^|\s)-?z-/);
    expect(backdrop.style.zIndex).toBe("");
  });
});
