/**
 * A night's work at Starfall's observatory: the dome turns to another part of the sky while the
 * telescope rises or dips towards its next star, by the light of a lamp; then the lamp is turned down
 * and the two follow the star for a while. Now and then the watchman climbs up with a lantern first.
 */
import type { Dome } from "./starfall-places.js";

const { abs, max, min } = Math;

/** How fast the dome turns on average, in degrees a second, and follows a star. */
const TURN_SPEED = 3.6;
const FOLLOW_SPEED = 0.12;
/** How high the telescope points, in degrees: always up at the sky. */
const HIGHEST = 62;
const LOWEST = 44;

interface Pose {
  /** How far the dome has turned from where it was painted, in degrees. */
  turn: number;
  /** How high the telescope points, in degrees. */
  up: number;
  /** The lamp inside the dome. */
  lamp: number;
  /** How far up the watchman is. */
  climb: number;
}

/** As the still paintings show it. */
export const AT_REST: Readonly<Pose> = { turn: 0, up: 52, lamp: 0, climb: 0 };

export class Observatory implements Pose {
  turn = AT_REST.turn;
  up = AT_REST.up;
  lamp = AT_REST.lamp;
  climb = AT_REST.climb;

  private readonly acts: { seconds: number; to: Partial<Pose> }[] = [];
  private from: Pose;
  private at = 0;

  constructor(
    private readonly dome: Dome,
    private readonly random: () => number,
  ) {
    this.from = this.pose();
    // It turns as soon as you look, as far as it goes.
    const [least, most] = dome.aims;
    const first = abs(least) > abs(most) ? least : most;
    this.acts.push({ seconds: 0.3, to: {} });
    this.move(first, HIGHEST - 2);
    this.watch(first, 8);
  }

  /** Whether the watchman is on the stairs, and how far up; null otherwise. */
  get climbing(): number | null {
    return this.acts[0]?.to.climb === 1 ? this.climb : null;
  }

  step(dt: number) {
    const act = this.acts[0]!;
    this.at += dt;
    const part = min(1, this.at / max(0.001, act.seconds));
    const eased = part * part * part * (part * (part * 6 - 15) + 10);
    // Motors and lamps start and stop gently; the watchman climbs steadily.
    for (const key of Object.keys(act.to) as (keyof Pose)[])
      this[key] = this.from[key] + (act.to[key]! - this.from[key]) * (key === "climb" ? part : eased);
    if (part < 1) return;
    this.at = 0;
    this.acts.shift();
    if (this.climb === 1) this.climb = 0;
    if (this.acts.length === 0) this.plan();
    this.from = this.pose();
  }

  private pose(): Pose {
    const { turn, up, lamp, climb } = this;
    return { turn, up, lamp, climb };
  }

  /** What comes after a stretch of watching. */
  private plan() {
    const [least, most] = this.dome.aims;
    const { turn, up, random } = this;
    // Somewhere clearly else.
    let next = least + random() * (most - least);
    if (abs(next - turn) < 8) next = turn > (least + most) / 2 ? max(least, turn - 10) : min(most, turn + 10);
    const middle = (LOWEST + HIGHEST) / 2;
    const higher = up > middle ? LOWEST + random() * 6 : HIGHEST - random() * 6;
    if (random() < 0.4) this.acts.push({ seconds: 7, to: { climb: 1, lamp: 0.6 } });
    this.move(next, higher);
    this.watch(next, 14 + 22 * random());
  }

  private move(turn: number, up: number) {
    this.acts.push({ seconds: max(4, abs(turn - this.turn) / TURN_SPEED + 1), to: { turn, up, lamp: 1 } });
  }

  private watch(turn: number, seconds: number) {
    const [least, most] = this.dome.aims;
    const follow = min(most, max(least, turn + (turn > (least + most) / 2 ? -1 : 1) * seconds * FOLLOW_SPEED));
    this.acts.push({ seconds: 2.5, to: { lamp: 0.25 } }, { seconds, to: { turn: follow } });
  }
}
