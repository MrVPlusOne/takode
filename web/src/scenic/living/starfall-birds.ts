/**
 * A few birds in Starfall's evening: your look seems to startle them, and they rise from a tree and
 * cross the sky, each beating its wings at its own pace and gliding when it likes. Later, now and then,
 * another handful goes by.
 */
const { cos, max, min, PI, sin } = Math;

interface Bird {
  /** Where it flies in the flock, behind and beside its leader, and when it leaves the tree. */
  behind: number;
  beside: number;
  late: number;
  beat: number;
  phase: number;
  size: number;
}

/** How fast they fly, in the painting's pixels a second. */
const SPEED = 46;
/** The time between one flock and the next. */
const PAUSE = [70, 150] as const;

export class Birds {
  private flock: Bird[] = [];
  private from: readonly [number, number] = [0, 0];
  private heading = 1;
  private climb = 0.3;
  private age = 0;
  private wait = 0.9;

  constructor(
    private readonly roosts: readonly (readonly [number, number])[],
    private readonly width: number,
    private readonly random: () => number,
  ) {}

  step(dt: number) {
    const { random, roosts } = this;
    if (roosts.length === 0) return;
    this.age += dt;
    this.wait -= dt;
    if (this.wait > 0) return;
    this.wait = PAUSE[0] + random() * (PAUSE[1] - PAUSE[0]);
    this.age = 0;
    this.from = roosts[Math.floor(random() * roosts.length)]!;
    this.heading = this.from[0] < this.width / 2 ? 1 : -1;
    this.climb = 0.26 + 0.14 * random();
    this.flock = Array.from({ length: 7 + Math.floor(random() * 7) }, (_, index) => ({
      // On one side of the leader and the other in turn, so no two fly in the same place.
      behind: index * 13 + random() * 7,
      beside: (index % 2 ? 1 : -1) * (5 + index * 2.6 + random() * 9),
      late: index * 0.3 + random() * 0.2,
      beat: 7.5 + random() * 4,
      phase: random() * 2 * PI,
      size: 6.2 + random() * 2.6,
    }));
  }

  /** Each bird in the air: place, half its wingspan, how far its wings are up (-1 to 1), how solid. */
  *inTheAir(): Generator<{ x: number; y: number; size: number; wings: number; strength: number }> {
    for (const { behind, beside, late, beat, phase, size } of this.flock) {
      const flown = this.age - late;
      if (flown <= 0) continue;
      // Steep and hurried at first, then level.
      const along = SPEED * flown - behind * min(1, flown / 4);
      // They come out of the tree some way apart, and spread out as they go.
      const spread = 0.45 + 0.55 * min(1, flown / 3);
      const x = this.from[0] + this.heading * (along + 6 * sin(flown * 0.7 + phase));
      const y =
        this.from[1] -
        this.climb * 520 * (1 - Math.exp((-SPEED * flown) / 300)) +
        beside * spread +
        5 * sin(flown * 0.9 + phase * 2);
      if (x < -40 || x > this.width + 40) continue;
      // Beats, with a glide now and then, but none while climbing.
      const glide = max(0, sin(flown * 0.8 + phase * 3) - 0.35) * min(1, flown / 6);
      const wings = cos(flown * beat + phase) * (1 - min(1, glide * 2.4)) + 0.25 * min(1, glide * 2.4);
      yield { x, y, size: size * (1 - 0.35 * min(1, flown / 22)), wings, strength: min(1, flown * 3) };
    }
  }
}
