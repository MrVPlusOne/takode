// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { showVoiceTextChange, voiceTextChanges } from "./voice-text-swap.js";

describe("voiceTextChanges", () => {
  it("changes Chinese character by character and keeps the rest", () => {
    // Only the dropped filler character and the changed full stop differ; the text between stays.
    expect(voiceTextChanges("这一版问题有点大呀，有点松。", "这一版问题有点大，有点松？")).toEqual([
      { kind: "same", text: "这一版问题有点大" },
      { kind: "removed", text: "呀" },
      { kind: "same", text: "，有点松" },
      { kind: "removed", text: "。" },
      { kind: "added", text: "？" },
    ]);
  });

  it("changes English by whole words, not scattered letters", () => {
    expect(voiceTextChanges("so ship et now", "Ship it now")).toEqual([
      { kind: "removed", text: "so ship et " },
      { kind: "added", text: "Ship it " },
      { kind: "same", text: "now" },
    ]);
  });

  it("splits Chinese from English words next to it", () => {
    // "cover的" is a word and a character: changing the character leaves the word alone.
    expect(voiceTextChanges("cover的", "cover了")).toEqual([
      { kind: "same", text: "cover" },
      { kind: "removed", text: "的" },
      { kind: "added", text: "了" },
    ]);
  });

  it("has nothing to show for identical text and gives up on very long text", () => {
    expect(voiceTextChanges("same", "same")).toEqual([{ kind: "same", text: "same" }]);
    const long = "词".repeat(5000);
    expect(voiceTextChanges(long, `${long}了`)).toBeNull();
  });
});

describe("the raw transcript's look while it waits", () => {
  it("sweeps its band by repainting, never by opacity, transforms or filters", () => {
    // voice-text.css draws the waiting raw transcript dim with a bright band sweeping across the box.
    // On an iPhone (Dec 19, 2026) an opacity fade on this text box was followed by backgrounds
    // vanishing until reload, so the band may only move its background (a repaint, no layer).
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "voice-text.css"), "utf8").replace(
      /\/\*[\s\S]*?\*\//g,
      "",
    );
    const rules = [...css.matchAll(/[^{}]*(?:data-voice-raw|cc-voice-raw-sweep)[^{]*\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}/g)]
      .map((match) => match[0])
      .join("\n");
    expect(rules).toContain("background-position");
    expect(rules).toContain("background-clip: text");
    expect(rules).not.toMatch(/\b(opacity|transform|filter|will-change)\s*:/);
  });
});

describe("the Markdown box under the raw transcript's band", () => {
  it("paints the band on each line, never on the scrolling box itself", () => {
    // Once a long transcript made the box scroll, an iPhone drew its lines in a scrolling layer apart
    // from the box's background, and a band clipped to text across those layers made all the text
    // flicker (Dec 20, 2026). Each line clips the band to its own text; the box only keeps the clock.
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "voice-text.css"), "utf8").replace(
      /\/\*[\s\S]*?\*\//g,
      "",
    );
    const clipped = [...css.matchAll(/([^{}]*)\{([^{}]*background-clip:\s*text[^{}]*)\}/g)].map(([, selector]) =>
      selector!.trim(),
    );
    expect(clipped).toContain(".rt-box[data-voice-raw] > .rt-line");
    expect(clipped.filter((selector) => selector.includes(".rt-box") && !selector.includes(".rt-line"))).toEqual([]);
  });

  it("keeps its lines unpositioned, so WebKit includes their text in the band", () => {
    // WebKit leaves the text of positioned descendants out of a background clipped to text, so with
    // every line positioned the waiting raw transcript drew no text at all on iPhone (Dec 20, 2026).
    // Only an empty box's first line may be positioned, for its placeholder.
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "index.css"), "utf8").replace(
      /\/\*[\s\S]*?\*\//g,
      "",
    );
    const positionedLines = [...css.matchAll(/([^{}]*\.rt-line[^{}]*)\{([^{}]*)\}/g)]
      .filter(([, , body]) => /(^|;|\s)position\s*:/.test(body!))
      .map(([, selector]) => selector!.trim());
    // Pseudo-elements (the placeholder itself) may be positioned; the lines themselves only when empty.
    const lines = positionedLines.filter((selector) => !/::(before|after)/.test(selector));
    expect(lines).toEqual([".rt-box[data-empty] > .rt-line:first-child"]);
  });
});

describe("showVoiceTextChange", () => {
  // jsdom has no Web Animations, so each animation is a stub whose `finished` the test settles.
  let animations: Array<{
    element: Element;
    keyframes: Keyframe[];
    options: KeyframeAnimationOptions;
    finish: () => void;
    cancel: ReturnType<typeof vi.fn>;
  }>;
  let host: HTMLDivElement;
  let box: HTMLTextAreaElement;

  beforeEach(() => {
    animations = [];
    Element.prototype.animate = function (
      this: Element,
      keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
      options?: number | KeyframeAnimationOptions,
    ) {
      let finish!: () => void;
      const finished = new Promise<void>((resolve) => (finish = resolve));
      const animation = {
        element: this,
        keyframes: keyframes as Keyframe[],
        options: options as KeyframeAnimationOptions,
        finish,
        cancel: vi.fn(),
      };
      animations.push(animation);
      return { finished, cancel: animation.cancel } as unknown as Animation;
    };
    window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia;
    host = document.createElement("div");
    host.style.position = "relative";
    box = document.createElement("textarea");
    box.style.color = "rgb(236, 231, 219)";
    host.append(box);
    document.body.append(host);
    Object.defineProperty(box, "offsetParent", { configurable: true, get: () => host });
  });

  afterEach(() => {
    host.remove();
    delete (Element.prototype as Partial<Element>).animate;
  });

  const copy = () => host.querySelector<HTMLElement>("[data-testid=voice-text-swap]");

  it("draws the change in a copy behind the box, animating only colours and font sizes", async () => {
    showVoiceTextChange(box, "ship et\n[transcribed]", "Ship it.\n[transcribed]");

    // The copy comes before the box, so the box (made positioned) paints over it with its caret.
    expect(box.previousElementSibling).toBe(copy());
    expect(box.style.position).toBe("relative");
    expect(box.hasAttribute("data-voice-swap")).toBe(true);
    const runs = [...copy()!.children].map((span) => [(span as HTMLElement).dataset.voiceChange, span.textContent]);
    expect(runs).toEqual([
      ["removed", "ship et"],
      ["added", "Ship it."],
      ["same", "\n[transcribed]"],
    ]);
    // On an iPhone, opacity animations around the text box lost backgrounds until reload (Dec 19, 2026),
    // so a change may only animate colour and font size: properties that repaint without a layer.
    const properties = new Set(animations.flatMap((animation) => animation.keyframes.flatMap(Object.keys)));
    expect([...properties].sort()).toEqual(["color", "fontSize"]);

    for (const animation of animations) animation.finish();
    await vi.waitFor(() => expect(copy()).toBeNull());
    expect(box.hasAttribute("data-voice-swap")).toBe(false);
    expect(box.style.position).toBe("");
  });

  it("moves a replaced word straight from the old width to the new one", () => {
    // The user saw the text after a replaced word pulled left, then pushed right: the old text
    // closed up before the new text opened. Both now resize in one move with the same timing and
    // easing, so their widths add up to a steady blend from the old width to the new.
    showVoiceTextChange(box, "这一版问题大呀。", "这一版问题有点大。");
    const sizeMove = (kind: string) =>
      animations
        .filter((animation) => (animation.element as HTMLElement).dataset.voiceChange === kind)
        .find((animation) => "fontSize" in animation.keyframes[0]!)!;
    const shrink = sizeMove("removed");
    const grow = sizeMove("added");
    expect(shrink.keyframes.map((frame) => frame.fontSize)).toEqual([expect.any(String), "0px"]);
    expect(grow.keyframes.map((frame) => frame.fontSize)).toEqual(["0px", expect.any(String)]);
    const timing = ({ delay, duration, easing }: KeyframeAnimationOptions) => ({ delay, duration, easing });
    expect(timing(grow.options)).toEqual(timing(shrink.options));
  });

  it("dims the raw transcript by colour and brightens unchanged text when the cleanup replaces it", () => {
    // The raw transcript waits dimmed (data-voice-raw, a colour). The arriving text fades in to the
    // dim colour and text already there dims with it; at the cleanup, unchanged text brightens back.
    const sheet = document.createElement("style");
    sheet.textContent = "[data-voice-raw] { color: rgb(10, 20, 30) !important; }";
    document.head.append(sheet);
    try {
      const fadesOf = (kind: string) =>
        animations
          .filter((animation) => (animation.element as HTMLElement).dataset.voiceChange === kind)
          .filter((animation) => "color" in animation.keyframes[0]!)
          .map((animation) => animation.keyframes.map((frame) => frame.color));

      showVoiceTextChange(box, "Draft. ", "Draft. ship et", true);
      expect(fadesOf("added")).toEqual([["transparent", "rgb(10, 20, 30)"]]);
      expect(fadesOf("same")).toEqual([["rgb(236, 231, 219)", "rgb(10, 20, 30)"]]);

      animations = [];
      box.setAttribute("data-voice-raw", "");
      showVoiceTextChange(box, "Draft. ship et", "Draft. Ship it.", false);
      expect(fadesOf("removed")).toEqual([["rgb(10, 20, 30)", "transparent"]]);
      expect(fadesOf("added")).toEqual([["transparent", "rgb(236, 231, 219)"]]);
      expect(fadesOf("same")).toEqual([["rgb(10, 20, 30)", "rgb(236, 231, 219)"]]);
    } finally {
      sheet.remove();
    }
  });

  it("ends at once when the user types, and a newer change replaces a running one", () => {
    showVoiceTextChange(box, "a", "a b");
    box.dispatchEvent(new Event("input"));
    expect(copy()).toBeNull();
    expect(box.hasAttribute("data-voice-swap")).toBe(false);

    showVoiceTextChange(box, "a", "a b");
    showVoiceTextChange(box, "a b", "a c");
    expect(host.querySelectorAll("[data-testid=voice-text-swap]")).toHaveLength(1);
    expect(copy()!.textContent).toBe("a bc");
  });

  it("shows nothing for unchanged text, reduced motion or a box drawing transparent text", () => {
    showVoiceTextChange(box, "same", "same");
    expect(copy()).toBeNull();

    window.matchMedia = vi.fn().mockReturnValue({ matches: true }) as unknown as typeof window.matchMedia;
    showVoiceTextChange(box, "a", "b");
    expect(copy()).toBeNull();

    window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia;
    box.style.color = "transparent";
    showVoiceTextChange(box, "a", "b");
    expect(copy()).toBeNull();
  });
});
