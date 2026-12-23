// @vitest-environment jsdom
/**
 * Jade Pond and Starfall draw what moves over a still painting. These run their real drawing code on
 * a canvas that records it, since jsdom has none.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JADE_POND } from "./jade-pond.js";
import type { SceneRecipe } from "./living-scene.js";
import { STARFALL } from "./starfall.js";

let calls: Array<{ name: string; args: number[] }> = [];

beforeEach(() => {
  calls = [];
  const brush = new Proxy({ canvas: document.createElement("canvas") } as Record<string, unknown>, {
    get(target, name: string) {
      if (name in target) return target[name];
      return (...args: number[]) => {
        calls.push({ name, args });
        return name.endsWith("Gradient") ? { addColorStop() {} } : undefined;
      };
    },
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(brush as never);
  vi.stubGlobal(
    "Path2D",
    class {
      moveTo() {}
      lineTo() {}
      bezierCurveTo() {}
    },
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function frame(recipe: SceneRecipe, dark: boolean, celebrating: number | null) {
  calls = []; // What building this scene draws is not part of the last one's frame.
  const scene = await recipe.create(document.createElement("canvas"), { dark, seed: 1 });
  scene.resize(1000, 800, 1);
  calls = [];
  scene.draw({ time: 12, dt: 0.05, busy: false, look: 0, celebrating });
  return calls;
}

describe("scenes over a still painting", () => {
  it.each([
    ["Jade Pond", JADE_POND],
    ["Starfall", STARFALL],
  ])("%s clears the last frame, and does more for a finished quest, by day and at night", async (_name, recipe) => {
    for (const dark of [false, true]) {
      const usual = await frame(recipe, dark, null);
      expect(usual[0]).toMatchObject({ name: "clearRect", args: [0, 0, 1000, 800] });
      expect((await frame(recipe, dark, 1)).length).toBeGreaterThan(usual.length);
    }
  });

  it("draws whole ripples, and under the koi", async () => {
    // Dark water once hid the lower half of every wave, and bright crests cut across the fish.
    const drawn = await frame(JADE_POND, true, null);
    const crests = drawn.filter(({ name, args }) => name === "ellipse" && args[2]! > 5);
    expect(crests.length).toBeGreaterThan(0);
    for (const { args } of crests) expect(args[6]! - args[5]!).toBeCloseTo(Math.PI * 2);
    expect(drawn.indexOf(crests.at(-1)!)).toBeLessThan(drawn.findIndex(({ name }) => name === "clip"));
  });
});
