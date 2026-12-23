/**
 * The landing page's scenery (`site/`): which paintings are in view as the page scrolls, the misty edge
 * between two, and that the page asks only for themes and scripts it gets. How the scenes draw is
 * tested with the scenes themselves (`scenic/living`).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { bankAt, mistAt } from "./mist-edge.js";
import { edgeAt, standing } from "./standing.js";
import { THEMES } from "./stage.js";

const HEIGHT = 900;
const ZONE = edgeAt(HEIGHT);
/** Where four paintings stand when the page, whose parts begin at `starts`, is scrolled to `scrolled`. */
const at = (scrolled: number, starts = [0, 3000, 6000, 9000]) =>
  standing(
    starts.map((start) => start - scrolled),
    HEIGHT,
    ZONE,
  );

describe("which paintings are in view", () => {
  it("shows and loads only the first at the top of the page", () => {
    const [first, second, third] = at(0);
    expect(first).toMatchObject({ seen: true, whole: true, near: true });
    expect(second).toMatchObject({ seen: false, near: false });
    expect(third).toMatchObject({ seen: false, near: false });
  });

  it("loads the next one before any of it can be seen", () => {
    const next = at(3000 - ZONE / 2 - HEIGHT * 1.5)[1]!;
    expect(next).toMatchObject({ seen: false, near: true });
  });

  it("shows both while the edge between them crosses the window, and one alone after", () => {
    const crossing = at(3000 - HEIGHT / 2);
    expect(crossing.map(({ seen }) => seen)).toEqual([true, true, false, false]);
    expect(crossing[1]!.whole).toBe(false);
    const after = at(3000 + ZONE / 2);
    expect(after.map(({ seen }) => seen)).toEqual([false, true, false, false]);
    expect(after[1]!.whole).toBe(true);
  });

  // The property a visitor would notice: some painting covers every line of the window, all the way down.
  it("never leaves the window bare, and never holds more than two at once in view", () => {
    for (let scrolled = 0; scrolled <= 11_000; scrolled += 37) {
      const all = at(scrolled);
      const seen = all.filter((one) => one.seen);
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.length).toBeLessThanOrEqual(2);
      expect(seen[0]!.whole).toBe(true);
      for (const one of seen) expect(one.near).toBe(true);
    }
  });

  it("gives back paintings far behind and far ahead", () => {
    const last = at(9500);
    expect(last[0]!.far).toBe(true);
    expect(last[3]!.far).toBe(false);
    expect(at(0)[3]!.far).toBe(true);
  });
});

it("the mist is clear at its top and solid at its bottom, so its edges never show", () => {
  for (let x = 0; x < 1; x += 0.01) {
    expect(mistAt(x, 0)).toBe(0);
    expect(mistAt(x, 1)).toBe(1);
    expect(bankAt(x, 0)).toBe(0);
    expect(bankAt(x, 1)).toBe(0);
  }
});

// Two landscapes showing through each other look broken: a koi swam through a mountain pine.
it("a bank of mist covers the join wherever both paintings would show", () => {
  for (let x = 0; x < 1; x += 0.01) {
    for (let y = 0; y <= 1; y += 0.01) {
      const next = mistAt(x, y);
      if (next > 0.1 && next < 0.9) expect(bankAt(x, y)).toBeGreaterThan(0.75);
    }
  }
});

describe("the page", () => {
  const page = readFileSync(resolve(__dirname, "../../../site/index.html"), "utf8");

  it("names only themes there are, and loads what the build writes", () => {
    const named = [...page.matchAll(/data-scene="([^"]+)"/g)].map(([, name]) => name!);
    expect(named.length).toBeGreaterThan(1);
    for (const name of named) expect(Object.keys(THEMES)).toContain(name);
    expect(page).toContain('src="./demo/scenes/scenes.js"');
  });
});
