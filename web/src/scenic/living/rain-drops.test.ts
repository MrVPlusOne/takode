/** The water on the rainy window, stepped on its own: it never dries up, floods, or rushes. */
import { describe, expect, it } from "vitest";
import { RainDrops } from "./rain-drops.js";

function rainFor(seconds: number, busy = false) {
  const rain = new RainDrops(7);
  rain.resize(1200, 900);
  let started = 0;
  const seen = new Set<unknown>();
  for (let at = 0; at < seconds; at += 1 / 24) {
    rain.step(1 / 24, busy);
    for (const drop of rain.runners) {
      if (drop.running && !seen.has(drop)) started += 1;
      if (drop.running) seen.add(drop);
      else seen.delete(drop);
    }
  }
  return { rain, started, sliding: rain.runners.filter((drop) => drop.running).length };
}

describe("RainDrops", () => {
  it("covers the glass from the first frame and stays that way for as long as it rains", () => {
    // Beads are drunk and settle again all the time; a slow drift would empty the glass or fill it
    // with ever more drops to draw over a working day.
    const fresh = new RainDrops(7);
    fresh.resize(1200, 900);
    const { rain } = rainFor(20 * 60);
    expect(rain.beads.length).toBeGreaterThan(fresh.beads.length * 0.6);
    expect(rain.beads.length).toBeLessThan(fresh.beads.length * 1.2);
    expect(rain.runners.length).toBeGreaterThan(fresh.runners.length * 0.5);
    expect(rain.runners.length).toBeLessThanOrEqual(fresh.runners.length);
    for (const drop of [...rain.beads, ...rain.runners]) expect(Number.isFinite(drop.x + drop.y + drop.r)).toBe(true);
  });

  it("keeps a few drops sliding, never many, and starts fewer while you work", () => {
    const { started, sliding } = rainFor(120);
    expect(started).toBeGreaterThan(20);
    expect(sliding).toBeLessThan(16);
    expect(rainFor(120, true).started).toBeLessThan(started / 2);
  });

  it("keeps its drops in place on the glass when the pane changes size", () => {
    const rain = new RainDrops(7);
    rain.resize(1000, 800);
    const { x, y } = rain.beads[0]!;
    const count = rain.beads.length;
    // The pane grows to the whole window, 300 further left and 40 further up. The drops used to spread
    // out with it, as if the glass stretched.
    rain.resize(1300, 840, -300, -40);
    expect(rain.beads[0]).toMatchObject({ x: x + 300, y: y + 40 });
    // The new room is as wet as the rest.
    const inNewRoom = rain.beads.filter((bead) => bead.x < 300 || bead.y < 40);
    expect(rain.beads.length - inNewRoom.length).toBe(count);
    expect(inNewRoom.length / count).toBeCloseTo((1300 * 840) / (1000 * 800) - 1, 1);

    rain.resize(1000, 800);
    expect(rain.beads[0]).toMatchObject({ x, y });
    expect(rain.beads).toHaveLength(count);
  });
});
