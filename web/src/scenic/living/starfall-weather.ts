/**
 * What happens in Starfall while you look: gusts that come and go, boughs dropping their snow, loose
 * snow blown from ledges, a car on the winding road, and meteors at night. One thing at a time, with
 * quiet between, so there is always a reason to stay a little longer.
 */
import { SPRITE_STRIDE } from "./gl-kit.js";
import type { SceneFrame } from "./living-scene.js";
import type { Place } from "./starfall-places.js";

const { PI, sin, cos, min, max, exp, hypot, atan2 } = Math;

/** A grain or a puff of snow in the air, in the painting's pixels. */
interface Powder {
  x: number;
  y: number;
  vx: number;
  vy: number;
  near: number;
  size: number;
  grow: number;
  strength: number;
  age: number;
  life: number;
}

const GUST_SECONDS = 8;
/** How fast the high clouds go, in the painting's pixels a second. */
const CLOUD_SPEED = 9;
/** How fast a car takes the road, in the painting's pixels a second. */
const CAR_SPEED = 13;
const METEOR_SECONDS = 1.5;
/** Where a finished quest's meteors start, across and down the painting. */
const SHOWER = [
  [0.46, 0.04],
  [0.98, 0.08],
  [0.66, 0.02],
  [0.86, 0.13],
  [0.36, 0.1],
] as const;

export class Weather {
  time = 0;
  /** How far the wind has carried the air, in pane pixels. */
  drift = 0;
  /** How far the high clouds have gone, in the painting's pixels. */
  clouds = 0;
  readonly breeze = 0.35;
  /** 0 still to 1 at a gust's height. */
  gust = 0;
  /** How much snow has gathered on ledges and twigs since you started looking, 0 to 1. */
  gathered = 0.12;
  /** How thickly it snows, 0 to 1. */
  snowing = 0.8;
  /** The bough springing up after its snow slid off: place, how far, how wide. */
  readonly spring: [number, number, number, number] = [0, 0, 0, 1];
  /** The car's place, how bright, and unused. */
  readonly headlights: [number, number, number, number] = [0, 0, 0, 0];
  /** How much a meteor lights the snow. */
  flash = 0;

  private readonly powder: Powder[] = [];
  private readonly road: { at: number; x: number; y: number }[] = [];
  /** The wind rises as you look up. */
  private blowsAt = -0.8;
  private dropAt = 2.6;
  private sprungAt = Number.NEGATIVE_INFINITY;
  private carAt = 5;
  private carDown = true;
  private meteorAt = 2.2;
  private meteorFrom: readonly [number, number] = [0.62, 0.05];
  private celebrating: number | null = null;

  constructor(
    private readonly place: Place,
    private readonly dark: boolean,
    private readonly random: () => number,
  ) {
    let at = 0;
    for (const [index, [x, y]] of place.road.entries()) {
      const before = place.road[index - 1];
      if (before) at += hypot(x - before[0], y - before[1]);
      this.road.push({ at, x, y });
    }
  }

  step({ dt, celebrating }: SceneFrame) {
    this.time += dt;
    this.celebrating = celebrating;
    const { time, random } = this;
    if (time > this.blowsAt + GUST_SECONDS) this.blowsAt = time + 12 + random() * 18;
    const blowing = (time - this.blowsAt) / GUST_SECONDS;
    this.gust = blowing > 0 && blowing < 1 ? sin(PI * blowing) ** 2 * (0.8 + 0.2 * sin(time * 2.7)) : 0;
    this.drift += (9 + 74 * this.gust) * dt;
    // Clouds hurry at first, as if time had been held up behind the conversation, and then settle.
    this.clouds += (CLOUD_SPEED * (1 + 5 * exp(-time / 1.8)) + 9 * this.gust) * dt;
    this.snowing = min(1, 0.74 + 0.16 * sin(time * 0.043) + 0.3 * this.gust);
    this.gathered = min(0.92, this.gathered + dt / 170);
    this.dropSnow();
    this.blowLedges(dt);
    this.drive();
    this.stepPowder(dt);
    if (this.dark && time > this.meteorAt + METEOR_SECONDS) {
      this.meteorAt = time + 18 + random() * 26;
      this.meteorFrom = [0.45 + random() * 0.5, 0.02 + random() * 0.12];
    }
    this.flash = max(0, ...this.meteors().map(({ age }) => sin((PI * age) / METEOR_SECONDS) ** 2));
  }

  /** How hard it blows at a place across the painting, 0 to 1: a gust comes in from the right. */
  gustAt(across: number): number {
    const blowing = (this.time - this.blowsAt - 1.6 * (1 - across)) / GUST_SECONDS;
    return blowing > 0 && blowing < 1 ? sin(PI * blowing) ** 2 : 0;
  }

  /**
   * Writes what is in the air for the sprites' shader and returns how many. `project` maps a place in
   * the painting, and how near it is, to the pane, with pane pixels per painting pixel.
   */
  write(
    values: Float32Array,
    most: number,
    project: (x: number, y: number, near: number) => [x: number, y: number, scale: number],
  ): number {
    let count = 0;
    const put = (...sprite: number[]) => {
      if (count < most) values.set(sprite, count++ * SPRITE_STRIDE);
    };
    const night = this.dark ? 1 : 0;
    for (const grain of this.powder) {
      if (grain.age <= 0) continue;
      const [x, y, scale] = project(grain.x, grain.y, grain.near);
      const r = (grain.size + grain.grow * grain.age) * scale;
      const strength = grain.strength * min(1, grain.age / 0.12) * (1 - grain.age / grain.life);
      put(x, y, r, r, 0, night, 0, 0, grain.near + 0.1, 0, strength, 0);
    }
    const [carX, carY, bright] = this.headlights;
    if (bright > 0) {
      const [x, y, scale] = project(carX, carY, 0.06);
      const r = 5.2 * scale;
      put(x, y, r, r, 0, 0, 0, 0, 0.2, 1, bright, 0);
      const tail = this.carPlace(this.carWay() - (this.carDown ? 2.6 : -2.6));
      const [tx, ty] = project(tail.x, tail.y, 0.06);
      put(tx, ty, r * 0.5, r * 0.5, 0, 1, 0, 0, 0.2, 1, bright * 0.7, 0);
    }
    for (const { age, from } of this.meteors()) {
      const { width, height } = this.place.size;
      const [x, y, cover] = project(from[0] * width, from[1] * height, 0);
      const span = 1440 * cover;
      const dx = -0.2 * span * (age / METEOR_SECONDS);
      const dy = 0.105 * span * (age / METEOR_SECONDS);
      const long = span * 0.055 * min(1, age * 3);
      const turn = atan2(0.105, -0.2);
      put(
        x + dx - cos(turn) * long,
        y + dy - sin(turn) * long,
        long,
        1.7 * cover,
        turn,
        0,
        0,
        0,
        0,
        2,
        sin((PI * age) / METEOR_SECONDS) * (this.dark ? 1 : 0.8),
        0,
      );
    }
    return count;
  }

  private meteors(): { age: number; from: readonly [number, number] }[] {
    const falling = this.dark ? [{ age: this.time - this.meteorAt, from: this.meteorFrom }] : [];
    const { celebrating } = this;
    if (celebrating !== null) falling.push(...SHOWER.map((from, i) => ({ age: celebrating - i * 0.5, from })));
    return falling.filter(({ age }) => age > 0 && age < METEOR_SECONDS);
  }

  /** Every so often, sooner in a gust, a bough lets go of its snow and springs up. */
  private dropSnow() {
    const { time, random, place } = this;
    if (time > this.dropAt) {
      const [x, y, near] = place.boughs[Math.floor(random() * place.boughs.length)]!;
      const wide = 26 + near * 50;
      this.dropAt = time + 9 + random() * 14;
      this.sprungAt = time;
      this.spring[0] = x;
      this.spring[1] = y;
      this.spring[3] = wide * 1.5;
      for (let i = 0; i < 340; i++) {
        const across = (random() + random() - 1) * wide;
        const puff = i % 4 === 0;
        this.powder.push({
          x: x + across,
          y: y + 5 + 0.1 * Math.abs(across) + random() * 7,
          vx: (random() - 0.5) * 7,
          vy: 3 + random() * 14,
          near,
          // Grains, with only a breath of fine dust among them that is gone before they are.
          size: puff ? 3 + random() * 4 : 0.7 + random() ** 2 * 1.9,
          grow: puff ? 3 + random() * 3 : 0.1,
          strength: puff ? 0.07 : 0.3 + random() * 0.5,
          age: -1.6 * random() ** 2,
          life: puff ? 0.9 + random() * 0.8 : 1.6 + random() * 2.4,
        });
      }
    }
    const since = time - this.sprungAt;
    this.spring[2] = since < 6 ? 6.5 * (1 - exp(-since * 7)) * exp(-since * 0.95) * cos(since * 5.2 - 0.6) : 0;
  }

  /** A gust takes loose snow from roofs, railings and drifts. */
  private blowLedges(dt: number) {
    const { random, place, gust } = this;
    if (gust < 0.3 || this.powder.length > 600) return;
    for (let due = gust * 85 * dt; due > random(); due--) {
      const [x1, y1, x2, y2, near] = place.ledges[Math.floor(random() * place.ledges.length)]!;
      const along = random();
      const mist = random() < 0.3;
      this.powder.push({
        x: x1 + (x2 - x1) * along,
        y: y1 + (y2 - y1) * along - random() * 3,
        vx: -(26 + random() * 44) * gust,
        vy: -4 - random() * 9,
        near,
        size: mist ? 3 + random() * 3 : 0.6 + random() * 0.8,
        grow: mist ? 5 : 0.1,
        strength: mist ? 0.06 : 0.75,
        age: 0,
        life: 1.2 + random() * 1.6,
      });
    }
  }

  private stepPowder(dt: number) {
    const { powder, gust } = this;
    const drag = min(1, dt * 1.5);
    let kept = 0;
    for (const grain of powder) {
      grain.age += dt;
      if (grain.age > grain.life) continue;
      if (grain.age > 0) {
        // Powder falls slower the finer it is, and goes with the wind.
        const falls = grain.grow > 1 ? 40 : 34 + 24 * grain.size;
        grain.vx += (-(7 + 52 * gust) - grain.vx) * drag;
        grain.vy += (falls - grain.vy) * drag;
        grain.x += grain.vx * dt;
        grain.y += grain.vy * dt;
      }
      powder[kept++] = grain;
    }
    powder.length = kept;
  }

  private carWay() {
    const way = (this.time - this.carAt) * CAR_SPEED;
    return this.carDown ? way : this.road.at(-1)!.at - way;
  }

  private carPlace(way: number) {
    const { road } = this;
    const next = max(
      1,
      road.findIndex((bend) => bend.at >= way),
    );
    const a = road[next - 1]!;
    const b = road[next]!;
    const part = min(1, max(0, (way - a.at) / (b.at - a.at)));
    return { x: a.x + (b.x - a.x) * part, y: a.y + (b.y - a.y) * part };
  }

  private drive() {
    const long = this.road.at(-1)!.at;
    const gone = (this.time - this.carAt) * CAR_SPEED;
    const { x, y } = this.carPlace(this.carWay());
    this.headlights[0] = x;
    this.headlights[1] = y;
    this.headlights[2] = max(0, min(1, gone / 14, (long - gone) / 14));
    if (gone < long) return;
    this.carAt = this.time + 35 + this.random() * 70;
    this.carDown = !this.carDown;
  }
}
