/**
 * The water on the rainy window: fine beads that settle everywhere on the misted glass, and larger
 * drops that swell until they are too heavy and slide down. A sliding drop drinks the beads it
 * meets, leaves a few small ones behind, and pauses and moves on as real drops do. Pure state in
 * pane pixels, stepped by the scene clock.
 */
import { seededRandom } from "./gl-kit.js";

export interface Drop {
  x: number;
  y: number;
  /** Radius now, and the one a bead settles at. */
  r: number;
  full: number;
  /** Seconds a bead takes to settle. */
  settle: number;
  seed: number;
}

export interface Runner extends Drop {
  /** Radius at which it lets go. */
  hold: number;
  running: boolean;
  speed: number;
  /** Distance to the next small drop it leaves behind. */
  untilTrail: number;
}

/** Beads and larger drops per million square pixels of glass. */
const BEADS = 1050;
const DROPS = 72;
/** Beads settling a second, per million square pixels: a wiped trail mists over in about a minute. */
const BEAD_RATE = 34;
const LARGEST = 13;

export class RainDrops {
  readonly beads: Drop[] = [];
  readonly runners: Runner[] = [];
  private readonly random: () => number;
  private width = 1;
  private height = 1;
  private at = { left: 0, top: 0 };
  private untilRun = 1;

  constructor(seed: number) {
    this.random = seededRandom(seed);
  }

  /**
   * Fits the water to the pane, whose corner is at `left`, `top` in the window; the first call covers the
   * glass, as if it had rained a while. Drops stay where they are on the glass while the pane moves and
   * grows around them, and new room gets drops of its own.
   */
  resize(width: number, height: number, left = 0, top = 0) {
    const first = this.beads.length === 0;
    const old = { left: this.at.left - left, top: this.at.top - top, width: this.width, height: this.height };
    this.at = { left, top };
    this.width = width;
    this.height = height;
    if (first) {
      while (this.beads.length < this.count(BEADS)) this.beads.push(this.bead(true));
      while (this.runners.length < this.count(DROPS)) this.runners.push(this.runner(true));
      return;
    }
    const inside = ({ x, y }: Drop) => x >= 0 && x <= width && y >= 0 && y <= height;
    const wasSeen = ({ x, y }: Drop) =>
      x >= old.left && x <= old.left + old.width && y >= old.top && y <= old.top + old.height;
    const fit = <T extends Drop>(drops: T[], perMillion: number, make: () => T) => {
      const seen = drops.length / Math.max(1, old.width * old.height);
      for (const drop of drops) {
        drop.x += old.left;
        drop.y += old.top;
      }
      drops.splice(0, drops.length, ...drops.filter(inside));
      // As many a square pixel as before, all of them in the new room.
      const wanted = Math.min(this.count(perMillion), Math.round(seen * width * height));
      for (let tries = 4 * wanted; drops.length < wanted && tries > 0; tries--) {
        const drop = make();
        if (!wasSeen(drop)) drops.push(drop);
      }
    };
    fit(this.beads, BEADS, () => this.bead(true));
    fit(this.runners, DROPS, () => this.runner(true));
  }

  /** Advances by `dt` seconds. While `busy`, no new drop starts to slide. */
  step(dt: number, busy: boolean) {
    if (dt <= 0) return;
    const { random } = this;
    const area = (this.width * this.height) / 1e6;
    let arriving = BEAD_RATE * area * dt;
    while (this.beads.length < this.count(BEADS) && (arriving >= 1 || random() < arriving)) {
      this.beads.push(this.bead(false));
      arriving -= 1;
    }
    if (this.beads.length > this.count(BEADS) * 1.1) this.beads.splice(0, 4);
    for (const bead of this.beads)
      if (bead.r < bead.full) bead.r = Math.min(bead.full, bead.r + (bead.full / bead.settle) * dt);
    if (this.runners.length < this.count(DROPS) && random() < dt * 2.5) this.runners.push(this.runner(false));

    // Drops let go one by one, a second or two apart, so a few are always on their way and the glass is
    // never busy.
    this.untilRun -= busy ? 0 : dt * Math.max(0.6, this.width / 900);
    const sliding = this.runners.filter((drop) => drop.running).length;
    if (this.untilRun <= 0 && sliding < Math.max(3, this.width / 170)) {
      const ready = this.runners.filter((drop) => !drop.running && drop.y < this.height * 0.6);
      const next = ready[Math.floor(random() * ready.length)];
      if (next) next.hold = next.r;
      this.untilRun = 0.5 + random() * 1.5;
    }
    for (const drop of this.runners) this.move(drop, dt);
    for (let index = this.runners.length - 1; index >= 0; index--) {
      const drop = this.runners[index]!;
      if (drop.y - drop.r * 3 > this.height || drop.r <= 0) this.runners.splice(index, 1);
    }
  }

  private move(drop: Runner, dt: number) {
    if (!drop.running) {
      drop.r += dt * 0.012;
      if (drop.r < drop.hold) return;
      drop.running = true;
      drop.speed = 0;
    }
    const { random } = this;
    // It creeps, catches on the glass, and slips on; heavier drops slide faster.
    const grip = 0.5 + 0.5 * Math.sin(drop.y * 0.035 + drop.seed * 9) * Math.sin(drop.y * 0.013 + drop.seed * 4);
    const wanted = (12 + drop.r * 8.5) * (0.12 + grip * grip * 1.3);
    drop.speed += (wanted - drop.speed) * Math.min(1, dt * 2.2);
    const fall = drop.speed * dt;
    drop.y += fall;
    drop.x += Math.sin(drop.y * 0.021 + drop.seed * 20) * fall * 0.13;
    drop.r -= fall * 0.0021;
    drop.untilTrail -= fall;
    if (drop.untilTrail <= 0) {
      const r = drop.r * (0.16 + random() * 0.24);
      this.beads.push({
        x: drop.x + (random() - 0.5) * drop.r * 0.7,
        y: drop.y - drop.r * 2.1,
        r: r * 0.7,
        full: r,
        settle: 0.6,
        seed: random(),
      });
      drop.untilTrail = 7 + random() * 24;
    }
    // Drinks what it touches: from just above its middle down, so it spares its own trail.
    let volume = drop.r ** 3;
    for (let index = this.beads.length - 1; index >= 0; index--) {
      const bead = this.beads[index]!;
      const dy = bead.y - drop.y;
      if (dy < -drop.r * 0.8 || dy > drop.r + bead.r || Math.abs(bead.x - drop.x) > drop.r * 1.05 + bead.r) continue;
      volume += bead.r ** 3 * 0.5;
      this.beads[index] = this.beads[this.beads.length - 1]!;
      this.beads.pop();
    }
    for (const other of this.runners) {
      if (other === drop || other.r <= 0) continue;
      if (Math.hypot(other.x - drop.x, other.y - drop.y) > (drop.r + other.r) * 0.9) continue;
      volume += other.r ** 3 * 0.8;
      other.r = 0;
    }
    drop.r = Math.min(LARGEST, Math.cbrt(volume));
    if (drop.r < 2.6) {
      drop.running = false;
      drop.hold = 4.5 + random() * 3;
    }
  }

  private count(perMillion: number) {
    return Math.round((perMillion * this.width * this.height) / 1e6);
  }

  private bead(settled: boolean): Drop {
    const { random } = this;
    // Mostly mist-fine, a few larger.
    const full = 0.8 + random() ** 2.6 * 2.9;
    return {
      x: random() * this.width,
      y: random() * this.height,
      r: settled ? full : 0.1,
      full,
      settle: 3 + random() * 9,
      seed: random(),
    };
  }

  private runner(settled: boolean): Runner {
    const { random } = this;
    const r = 3.4 + random() ** 1.8 * 6.4;
    return {
      x: random() * this.width,
      y: random() * this.height * (settled ? 1 : 0.8),
      r: settled ? r : 0.8,
      full: r,
      settle: 1,
      seed: random(),
      hold: Number.POSITIVE_INFINITY,
      running: false,
      speed: 0,
      untilTrail: 10,
    };
  }
}
