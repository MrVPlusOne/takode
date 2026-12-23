/**
 * What goes on by itself in Starfall while you look (its lights, its observatory and its birds),
 * followed frame by frame for a long time. The first version had every lamp of the road brighten and
 * dim together, so above all these check that things keep their own time.
 */
import { describe, expect, it } from "vitest";
import { seededRandom } from "./gl-kit.js";
import { Birds } from "./starfall-birds.js";
import { Lights, nearestLights } from "./starfall-lights.js";
import { Observatory } from "./starfall-observatory.js";
import { points, STARFALL_PLACES } from "./starfall-places.js";

const FRAME = 1 / 20;
const names = Object.keys(STARFALL_PLACES) as (keyof typeof STARFALL_PLACES)[];

/** How bright each light is, by its number in the list, sampled twice a second. */
function watchLights(name: keyof typeof STARFALL_PLACES, seconds: number, windy = 0) {
  const lights = new Lights(STARFALL_PLACES[name], seededRandom(3));
  const count = Object.values(STARFALL_PLACES[name].lamps).flatMap(points).length;
  const levels = Array.from({ length: count }, () => [] as number[]);
  for (let frame = 0; frame < seconds / FRAME; frame++) {
    lights.step(FRAME, () => windy, null);
    if (frame % 10 === 0) for (const [i, seen] of levels.entries()) seen.push(lights.values[(i + 1) * 4 + 3]!);
  }
  return levels;
}

function correlation(a: number[], b: number[]) {
  const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const [ma, mb] = [mean(a), mean(b)];
  const spread = (values: number[], m: number) => Math.sqrt(mean(values.map((value) => (value - m) ** 2)));
  return mean(a.map((value, i) => (value - ma) * (b[i]! - mb))) / (spread(a, ma) * spread(b, mb));
}

describe("the lights", () => {
  it.each(names)("of %s's road burn on steadily, and no two of them waver together", (name) => {
    const road = watchLights(name, 240).slice(0, points(STARFALL_PLACES[name].lamps.street!).length);
    expect(road.length).toBeGreaterThan(5);
    for (const [i, one] of road.entries()) {
      expect(Math.min(...one)).toBeGreaterThan(0.85);
      expect(Math.max(...one)).toBeLessThan(1.15);
      for (const other of road.slice(i + 1)) expect(Math.abs(correlation(one, other))).toBeLessThan(0.5);
    }
  });

  it("of houses go on and off by themselves, minutes apart", () => {
    const all = watchLights("day", 1800);
    const street = points(STARFALL_PLACES.day.lamps.street!).length;
    const homes = all.slice(street, street + points(STARFALL_PLACES.day.lamps.home!).length);
    const changes = homes.map((seen) => seen.filter((level, i) => i > 0 && level > 0.5 !== seen[i - 1]! > 0.5).length);
    const total = changes.reduce((sum, count) => sum + count, 0);
    // In half an hour a window changes a few times; somewhere in the village it is every few seconds.
    expect(total / homes.length).toBeGreaterThan(2);
    expect(total / homes.length).toBeLessThan(14);
    // Never many at the same moment.
    for (let i = 1; i < homes[0]!.length; i++)
      expect(homes.filter((seen) => seen[i]! > 0.5 !== seen[i - 1]! > 0.5).length).toBeLessThan(6);
  });

  it("know the two nearest to each place, and none far from all", () => {
    const place = STARFALL_PLACES.day;
    const { width, ids } = nearestLights(place);
    const [x, y] = points(place.lamps.street!)[4]!;
    expect(ids[(Math.floor(y! / 2) * width + Math.floor(x! / 2)) * 4]).toBe(5);
    expect(ids[(100 * width + 300) * 4]).toBe(0);
  });
});

describe("the observatory", () => {
  it.each(names)("of %s starts turning at once, always points its telescope at the sky, and never jumps", (name) => {
    const { dome } = STARFALL_PLACES[name];
    const observatory = new Observatory(dome, seededRandom(9));
    const seen = { turned: 0, moves: 0, climbs: 0 };
    // The extremes over a quarter of an hour, checked once: a check in every frame takes seconds.
    const most = { left: 0, right: 0, low: 90, high: 0, turned: 0, tipped: 0, lamp: 0 };
    for (let time = 0; time < 900; time += FRAME) {
      const before = { turn: observatory.turn, up: observatory.up, lamp: observatory.lamp };
      observatory.step(FRAME);
      const { turn, up, lamp, climbing } = observatory;
      if (time < 3) seen.turned = Math.abs(turn);
      most.left = Math.min(most.left, turn);
      most.right = Math.max(most.right, turn);
      most.low = Math.min(most.low, up);
      most.high = Math.max(most.high, up);
      most.turned = Math.max(most.turned, Math.abs(turn - before.turn));
      most.tipped = Math.max(most.tipped, Math.abs(up - before.up));
      most.lamp = Math.max(most.lamp, Math.abs(lamp - before.lamp));
      if (lamp > 0.99 && before.lamp <= 0.99) seen.moves += 1;
      if (climbing !== null && climbing > 0.5) seen.climbs += 1;
    }
    expect(most.left).toBeGreaterThanOrEqual(dome.aims[0] - 0.01);
    expect(most.right).toBeLessThanOrEqual(dome.aims[1] + 0.01);
    expect(most.low).toBeGreaterThan(40);
    expect(most.high).toBeLessThan(70);
    expect(most.turned).toBeLessThan(12 * FRAME);
    expect(most.tipped).toBeLessThan(12 * FRAME);
    expect(most.lamp).toBeLessThan(0.05);
    expect(seen.turned).toBeGreaterThan(1);
    expect(seen.moves).toBeGreaterThan(12);
    expect(seen.climbs).toBeGreaterThan(0);
  });
});

describe("the birds", () => {
  it("rise soon after you look, cross the sky and are gone, each beating its own wings", () => {
    const { roosts, size } = STARFALL_PLACES.day;
    const birds = new Birds(roosts!, size.width, seededRandom(4));
    let most = 0;
    const wings: number[][] = [];
    for (let time = 0; time < 60; time += FRAME) {
      birds.step(FRAME);
      const flying = [...birds.inTheAir()];
      most = Math.max(most, flying.length);
      if (time > 10 && time < 14) wings.push(flying.slice(0, 3).map((bird) => bird.wings));
      for (const { size: span, strength } of flying) expect(span > 0 && strength > 0 && strength <= 1).toBe(true);
    }
    expect(most).toBeGreaterThan(6);
    expect([...birds.inTheAir()]).toEqual([]);
    expect(
      Math.abs(
        correlation(
          wings.map((w) => w[0]!),
          wings.map((w) => w[1]!),
        ),
      ),
    ).toBeLessThan(0.6);
  });

  it("stay away where none live", () => {
    const birds = new Birds([], 1440, seededRandom(4));
    for (let time = 0; time < 20; time += FRAME) birds.step(FRAME);
    expect([...birds.inTheAir()]).toEqual([]);
  });
});
