// @vitest-environment jsdom
/**
 * Snow never blinks out. In the first version a flake jumped to the other side while still in view at
 * the pane's left edge, about forty a minute on a desktop, and every flake jumped when the pane
 * changed size by a pixel. These follow each flake from frame to frame through what used to do that.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Sheet } from "./paper-over-scene.js";
import { type Flake, Snowfall } from "./snowfall.js";

const LOOK = { sparseness: 2700, most: 440, small: 0.85, large: 2.45, solid: 0.7, rim: true };
const FRAME = 0.05;
/** How far a flake reaches from its middle, at most. */
const REACH = 11;

/** What the snow draws: where each flake is and how solid. */
let drawn: Array<{ x: number; y: number; alpha: number }> = [];
const brush = {
  globalAlpha: 1,
  save() {},
  restore() {},
  beginPath() {},
  fill() {},
  rotate() {},
  scale() {},
  drawImage() {},
  arc(x: number, y: number) {
    drawn.push({ x, y, alpha: this.globalAlpha });
  },
  translate(x: number, y: number) {
    drawn.push({ x, y, alpha: this.globalAlpha });
  },
};

beforeEach(() => {
  const paint = new Proxy({} as Record<string, unknown>, {
    get: (target, name: string) => target[name] ?? (() => ({ addColorStop() {} })),
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(paint as never);
});
afterEach(() => vi.restoreAllMocks());

function places(snow: Snowfall) {
  // Each on its own, since a flake that does not show draws nothing.
  return new Map(
    snow.flakes.map((flake): [Flake, (typeof drawn)[number]] => {
      drawn = [];
      snow.draw.call({ look: LOOK, shapes: [], flakes: [flake] } as never, brush as never);
      return [flake, drawn[0] ?? { x: flake.x, y: flake.y, alpha: 0 }];
    }),
  );
}

/** Steps the snow and fails if a flake in view jumps, or its look changes by more than a little. */
function follow(
  snow: Snowfall,
  pane: { width: number; height: number },
  steps: number,
  change: (step: number) => Sheet[] = () => [],
) {
  let before = places(snow);
  for (let step = 0; step < steps; step++) {
    const sheets = change(step);
    snow.step(FRAME, sheets);
    const after = places(snow);
    const inView = ({ x, y }: { x: number; y: number }) =>
      x > -REACH && x < pane.width + REACH && y > -REACH && y < pane.height + REACH;
    for (const flake of new Set([...before.keys(), ...after.keys()])) {
      const [from, to] = [before.get(flake), after.get(flake)];
      if (from && to && Math.hypot(from.x - to.x, from.y - to.y) < 4) {
        expect(Math.abs(from.alpha - to.alpha)).toBeLessThan(0.05);
        continue;
      }
      // It came, went or moved elsewhere: nobody may have seen it at either end.
      for (const end of [from, to]) if (end && inView(end)) expect(end.alpha).toBeLessThan(0.05);
    }
    before = after;
  }
}

function snowIn(width: number, height: number) {
  const snow = new Snowfall(LOOK, 7);
  snow.resize(width, height);
  return snow;
}

describe("Snowfall", () => {
  it("lets every flake drift out of view before it comes back on the other side", () => {
    follow(snowIn(700, 500), { width: 700, height: 500 }, 3000);
  });

  it("keeps the flakes where they are when the pane changes size, and fills new room slowly", () => {
    const pane = { width: 700, height: 500 };
    const snow = snowIn(pane.width, pane.height);
    const sizes = [
      [700, 499],
      [420, 499],
      [900, 800],
      [1900, 1290],
    ];
    follow(snow, pane, 800, (step) => {
      const size = step % 200 === 0 ? sizes[step / 200] : undefined;
      if (size) {
        [pane.width, pane.height] = size as [number, number];
        snow.resize(pane.width, pane.height);
      }
      return [];
    });
    // As many as the size should have, as in a pane that began that way.
    expect(snow.flakes.filter(({ leaving }) => !leaving)).toHaveLength(440);
    const right = snow.flakes.filter(({ x }) => x > 950).length;
    expect(right / snow.flakes.length).toBeGreaterThan(0.4);
  });

  it("keeps the flakes where they are in the window when the pane grows to the left and up", () => {
    // Opening the scenery used to carry the whole snowfall along with the pane's corner, as one sheet.
    const snow = new Snowfall(LOOK, 7);
    snow.resize(700, 500, 230, 40);
    const before = snow.flakes.map(({ x, y }) => ({ x: x + 230, y: y + 40 }));
    snow.resize(930, 540, 0, 0);
    expect(snow.flakes.slice(0, before.length).map(({ x, y }) => ({ x, y }))).toEqual(before);
    expect(snow.flakes.slice(before.length).every(({ x, y }) => x < 230 || y < 40)).toBe(true);
    expect(snow.flakes.length).toBeGreaterThan(before.length);
  });

  it("fades flakes before they pass behind a card, and back in below it", () => {
    // The fastest once fell to a card's edge quicker than they faded, and were cut off half visible.
    const snow = snowIn(700, 500);
    const card = { left: 150, top: 150, right: 550, bottom: 350 };
    let nearEdge = 0;
    follow(snow, { width: 700, height: 500 }, 600, (step) => {
      // The first second and a half, the card is new to the flakes.
      if (step < 1.5 / FRAME) return [card];
      for (const { x, y, alpha } of places(snow).values()) {
        if (x < 170 || x > 530 || y < 142 || y > 150) continue;
        nearEdge++;
        expect(alpha).toBeLessThan(0.25);
      }
      return [card];
    });
    expect(nearEdge).toBeGreaterThan(50);
    const below = [...places(snow).values()].filter(({ y }) => y > 410 && y < 500);
    expect(below.some(({ alpha }) => alpha > 0.5)).toBe(true);
  });

  it("brings flakes back slowly where a scrolled card uncovers them", () => {
    const snow = snowIn(700, 500);
    follow(snow, { width: 700, height: 500 }, 400, (step) =>
      step < 200 ? [{ left: 0, top: 100, right: 700, bottom: 400 }] : [],
    );
  });
});
