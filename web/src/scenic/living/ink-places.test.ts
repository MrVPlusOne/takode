import { describe, expect, it, vi } from "vitest";
import { wingbeat } from "./ink-cranes.js";
import { INK_PLACES, inkShape, routeAt, viewOf } from "./ink-places.js";

describe("viewOf", () => {
  const aspect = 16 / 9;

  it("never stretches the painting, in panes of any shape", () => {
    // Width and height shown must keep the painting's own proportions, also where the middle is left out.
    for (const [width, height] of [
      [1920, 1080],
      [2560, 1080],
      [1200, 900],
      [900, 850],
    ] as const) {
      const view = viewOf(INK_PLACES.wide, aspect, width, height);
      expect((view.width * aspect) / view.height).toBeCloseTo(width / height, 5);
      expect(view.y).toBeGreaterThanOrEqual(0);
      expect(view.x + view.width + view.cut).toBeLessThanOrEqual(1);
    }
  });

  it("keeps both sides of the wide painting in a narrow pane by leaving out its middle", () => {
    // The temple and the falls carry the picture; the misty middle lies under the conversation.
    const view = viewOf(INK_PLACES.wide, aspect, 900, 850);
    expect(view.cut).toBeGreaterThan(0.2);
    expect(view.x).toBeLessThan(0.06);
    expect(view.x + view.width + view.cut).toBeGreaterThan(0.94);
  });

  it("takes the tall painting for phones and the wide one for all else", () => {
    vi.stubGlobal("window", { innerWidth: 430, innerHeight: 932 });
    expect(inkShape()).toBe("tall");
    vi.stubGlobal("window", { innerWidth: 900, innerHeight: 900 });
    expect(inkShape()).toBe("wide");
    vi.unstubAllGlobals();
  });
});

describe("the cranes' ways", () => {
  it.each(["wide", "tall"] as const)("passes through every place of each %s flight and keeps one heading", (shape) => {
    // A bird that turned back on its way would flip over in one frame.
    for (const { way } of INK_PLACES[shape].flights) {
      way.forEach((place, index) => {
        const at = routeAt(way, index / (way.length - 1));
        at.forEach((value, axis) => expect(value).toBeCloseTo(place[axis]!, 6));
      });
      const heading = Math.sign(way[way.length - 1]![0] - way[0]![0]);
      for (let part = 0; part < 1; part += 0.01)
        expect(Math.sign(routeAt(way, part + 0.01)[0] - routeAt(way, part)[0])).toBe(heading);
    }
  });

  it("beats and glides without a jump", () => {
    // The wings are bent anew each frame, so any step in these numbers shows as a twitch.
    let glided = false;
    let beaten = false;
    for (let time = 0; time < 60; time += 1 / 60) {
      const now = wingbeat(time, 3.7);
      const next = wingbeat(time + 1 / 60, 3.7);
      expect(Math.abs(next.beat - now.beat)).toBeLessThan(0.12);
      expect(Math.abs(next.strength - now.strength)).toBeLessThan(0.05);
      glided ||= now.strength === 0;
      beaten ||= now.strength === 1;
    }
    expect(glided && beaten).toBe(true);
  });
});
