/**
 * What happens in Starfall while you look, followed for several minutes frame by frame: enough
 * happens to stay for, nothing jumps, and the number of things in the air stays bounded.
 */
import { describe, expect, it } from "vitest";
import { SPRITE_STRIDE, seededRandom } from "./gl-kit.js";
import { STARFALL_PLACES } from "./starfall-places.js";
import { Weather } from "./starfall-weather.js";

const MOST = 900;
const FRAME = 1 / 30;
const names = Object.keys(STARFALL_PLACES) as (keyof typeof STARFALL_PLACES)[];

function* minutes(name: keyof typeof STARFALL_PLACES, seconds: number) {
  const weather = new Weather(STARFALL_PLACES[name], name.startsWith("night"), seededRandom(5));
  for (let time = 0; time < seconds; time += FRAME) {
    weather.step({ time, dt: FRAME, busy: false, celebrating: null, look: 1 });
    yield weather;
  }
}

describe("Starfall's weather", () => {
  it.each(names)("brings a gust, falling snow and a car to %s within the first half minute", (name) => {
    let gusty = false;
    let sprung = false;
    let driving = false;
    for (const { gust, spring, headlights } of minutes(name, 30)) {
      gusty ||= gust > 0.7;
      sprung ||= spring[2] > 3;
      driving ||= headlights[2] === 1;
    }
    expect({ gusty, sprung, driving }).toEqual({ gusty: true, sprung: true, driving: true });
  });

  it.each(names)("keeps cars on the road of %s, without jumps while they show", (name) => {
    const { road } = STARFALL_PLACES[name];
    const [xs, ys] = [road.map(([x]) => x), road.map(([, y]) => y)];
    let before: readonly number[] = [0, 0, 0];
    for (const { headlights } of minutes(name, 240)) {
      const [x, y, bright] = headlights;
      if (bright > 0) {
        expect(x).toBeGreaterThanOrEqual(Math.min(...xs));
        expect(x).toBeLessThanOrEqual(Math.max(...xs));
        expect(y).toBeGreaterThanOrEqual(Math.min(...ys));
        expect(y).toBeLessThanOrEqual(Math.max(...ys));
        if (before[2]! > 0.1) expect(Math.hypot(x - before[0]!, y - before[1]!)).toBeLessThan(2);
      }
      before = [...headlights];
    }
  });

  it("holds a bounded amount of snow in the air, all of it drawable", () => {
    const values = new Float32Array(MOST * SPRITE_STRIDE);
    let most = 0;
    let drawable = true;
    for (const weather of minutes("day", 240)) {
      const count = weather.write(values, MOST, (x, y) => [x, y, 1]);
      most = Math.max(most, count);
      for (let i = 0; i < count; i++) {
        const at = i * SPRITE_STRIDE;
        const strength = values[at + 10]!;
        drawable &&= values[at + 2]! > 0 && values[at + 3]! > 0 && strength >= 0 && strength <= 1;
      }
    }
    // Checked once: an expect for each of a million flakes takes longer than the test may.
    expect(drawable).toBe(true);
    expect(most).toBeGreaterThan(100);
    expect(most).toBeLessThan(MOST);
  });

  it("answers a finished quest with a shower of meteors, by day too", () => {
    const weather = new Weather(STARFALL_PLACES.day, false, seededRandom(5));
    const values = new Float32Array(MOST * SPRITE_STRIDE);
    const meteors = (celebrating: number | null) => {
      weather.step({ time: 0, dt: FRAME, busy: false, celebrating, look: 1 });
      const count = weather.write(values, MOST, (x, y) => [x, y, 1]);
      return Array.from({ length: count }, (_, i) => values[i * SPRITE_STRIDE + 9]).filter((kind) => kind === 2).length;
    };
    expect(meteors(null)).toBe(0);
    expect(meteors(1.4)).toBeGreaterThan(1);
    expect(meteors(null)).toBe(0);
  });
});
