/**
 * Falling snow that never blinks out. Each flake has a place of its own, kept when the pane changes
 * size, and leaves only by drifting past the pane's edge or by fading slowly: beside a sheet of the
 * conversation it is about to pass behind, or when there are more flakes than the pane should have.
 */
import type { Brush } from "./brush.js";
import { openBrush } from "./brush.js";
import { seededRandom } from "./gl-kit.js";
import type { Sheet } from "./paper-over-scene.js";

export interface Flake {
  x: number;
  y: number;
  /** 0 far away to 1 near: near ones are larger and fall faster. */
  depth: number;
  /** Where it is in its swaying and turning. */
  phase: number;
  /** Which of the near flakes' shapes it has. */
  shape: number;
  /** How much of it shows, 0 to 1. It only ever changes slowly. */
  shown: number;
  leaving: boolean;
}

export interface SnowLook {
  /** Pane pixels per flake, and the most flakes. */
  sparseness: number;
  most: number;
  /** Radius of the farthest flakes, and what the nearest have on top. */
  small: number;
  large: number;
  /** How solid flakes are on average; it wavers around that. */
  solid: number;
  /** A cool rim that keeps near flakes visible against bright clouds. */
  rim: boolean;
}

const { PI, cos, sin, max, min } = Math;
/** Flakes live this far beyond the pane: more than they sway plus their size, so none is seen to end. */
const MARGIN = 44;
/** Seconds a flake takes to fade fully in or out. */
const FADE_SECONDS = 1.5;
/** Flakes have faded by the edge of a sheet, starting this far from it: the fastest take 1.7 s for it. */
const NEAR_SHEET = 48;
/** Flakes nearer than this are large enough to show a shape. */
const SHAPED = 0.62;
/** A loose clump is this much wider than a ball of as much snow. */
const RAGGED = 1.45;
const SNOW = "#fffaf2";

export class Snowfall {
  readonly flakes: Flake[] = [];
  private readonly random: () => number;
  private readonly shapes: HTMLCanvasElement[];
  private width = 0;
  private height = 0;
  private at = { left: 0, top: 0 };

  constructor(
    private readonly look: SnowLook,
    seed: number,
  ) {
    this.random = seededRandom(seed);
    this.shapes = drawShapes(this.random, look.rim);
  }

  /**
   * Fits the snow to the pane, whose corner is at `left`, `top` in the window. Flakes in view stay where
   * they are in the window, also while the pane moves; new room gets flakes of its own.
   */
  resize(width: number, height: number, left = 0, top = 0) {
    const first = this.width === 0;
    const [dx, dy] = [this.at.left - left, this.at.top - top];
    const from = { x: max(0, dx), y: max(0, dy) };
    const to = { x: min(width, dx + this.width), y: min(height, dy + this.height) };
    const kept = { width: max(0, to.x - from.x), height: max(0, to.y - from.y) };
    const inKept = ({ x, y }: Flake) =>
      x > from.x - MARGIN && x < to.x + MARGIN && y > from.y - MARGIN && y < to.y + MARGIN;
    const room = (size: { width: number; height: number }) => (size.width + 2 * MARGIN) * (size.height + 2 * MARGIN);
    this.at = { left, top };
    this.width = width;
    this.height = height;
    if (first) {
      while (this.flakes.length < this.wanted()) this.add(1);
      return;
    }
    for (const flake of this.flakes) {
      flake.x += dx;
      flake.y += dy;
    }
    keep(this.flakes, inKept);
    // As dense as the rest: `step` then slowly brings the number to what the new size should have.
    const fresh = Math.round(this.flakes.length * (room({ width, height }) / room(kept) - 1));
    for (let i = 0; i < fresh; i++) {
      const flake = this.add(0);
      while (inKept(flake)) this.place(flake);
    }
  }

  step(dt: number, sheets: readonly Sheet[]) {
    const { width, height, flakes } = this;
    const staying = flakes.reduce((count, flake) => count + (flake.leaving ? 0 : 1), 0);
    const wanted = this.wanted();
    for (let i = staying; i < wanted; i++) this.add(0);
    for (let i = wanted; i < staying; i++) this.pickStaying().leaving = true;
    const fade = dt / FADE_SECONDS;
    for (const flake of flakes) {
      flake.y += (9 + flake.depth * 19) * dt;
      flake.x -= 6 * dt;
      flake.phase += (0.19 + flake.depth * 0.12) * dt;
      // Past an edge it comes back on the far side, both out of view.
      if (flake.y > height + MARGIN) flake.y -= height + 2 * MARGIN;
      if (flake.x < -MARGIN) flake.x += width + 2 * MARGIN;
      const target = flake.leaving ? 0 : clearOf(sheets, swayed(flake), flake.y);
      flake.shown += max(-fade, min(fade, target - flake.shown));
    }
    keep(flakes, (flake) => !flake.leaving || flake.shown > 0);
  }

  draw(brush: Brush) {
    const { small, large, solid } = this.look;
    brush.save();
    brush.fillStyle = SNOW;
    for (const flake of this.flakes) {
      const { depth, phase, y } = flake;
      const alpha = (solid + 0.28 * cos(phase + flake.shape * 2.4)) * flake.shown;
      if (alpha <= 0.004) continue;
      const x = swayed(flake);
      const r = small + depth ** 3 * large;
      brush.globalAlpha = min(1, alpha);
      if (depth < SHAPED) {
        brush.beginPath();
        brush.arc(x, y, r, 0, PI * 2);
        brush.fill();
        continue;
      }
      // Near flakes turn and tilt as they come down.
      brush.save();
      brush.translate(x, y);
      brush.rotate(phase * 1.7 + flake.shape);
      brush.scale(1, 0.78 + 0.22 * cos(phase * 2.3));
      const half = r * RAGGED * SHAPE_SPAN;
      brush.drawImage(this.shapes[flake.shape]!, -half, -half, 2 * half, 2 * half);
      brush.restore();
    }
    brush.restore();
  }

  private wanted() {
    return Math.floor(min(this.look.most, (this.width * this.height) / this.look.sparseness));
  }

  private add(shown: number): Flake {
    const flake: Flake = {
      x: 0,
      y: 0,
      depth: 0.5 + 0.5 * sin(this.random() * PI * 2),
      phase: this.random() * 100,
      shape: Math.floor(this.random() * this.shapes.length),
      shown,
      leaving: false,
    };
    this.place(flake);
    this.flakes.push(flake);
    return flake;
  }

  private place(flake: Flake) {
    flake.x = this.random() * (this.width + 2 * MARGIN) - MARGIN;
    flake.y = this.random() * (this.height + 2 * MARGIN) - MARGIN;
  }

  private pickStaying(): Flake {
    const from = Math.floor(this.random() * this.flakes.length);
    for (let i = 0; ; i++) {
      const flake = this.flakes[(from + i) % this.flakes.length]!;
      if (!flake.leaving) return flake;
    }
  }
}

/** Where the wind has a flake, side to side of its own way down. */
function swayed({ x, phase }: Flake): number {
  return x + 16 * sin(phase) + 7 * cos(phase * 1.4);
}

/** 0 behind a sheet, 1 well clear of all of them. */
function clearOf(sheets: readonly Sheet[], x: number, y: number): number {
  let nearest = NEAR_SHEET ** 2;
  for (const { left, top, right, bottom } of sheets) {
    const across = x < left ? left - x : x > right ? x - right : 0;
    const down = y < top ? top - y : y > bottom ? y - bottom : 0;
    nearest = min(nearest, across * across + down * down);
  }
  return Math.sqrt(nearest) / NEAR_SHEET;
}

function keep<T>(list: T[], wanted: (item: T) => boolean) {
  let kept = 0;
  for (const item of list) if (wanted(item)) list[kept++] = item;
  list.length = kept;
}

/** A shape's canvas reaches this many flake radii each way from its middle. */
const SHAPE_SPAN = 2.2;
const SHAPE_PIXELS = 32;
const SHAPES = 8;

/**
 * What near flakes look like: loose clumps, uneven and soft at the edges with a few needles sticking
 * out. Single six-armed crystals looked like clip art at this size.
 */
export function drawShapes(random: () => number, rim: boolean, pixels = SHAPE_PIXELS): HTMLCanvasElement[] {
  return Array.from({ length: SHAPES }, () => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = pixels;
    const brush = openBrush(canvas);
    const unit = pixels / 2 / SHAPE_SPAN;
    brush.setTransform(unit, 0, 0, unit, pixels / 2, pixels / 2);
    brush.lineCap = "round";
    if (rim) puff(brush, 0, 0, 1.9, "#594765", 0.3);
    drawClump(brush, random);
    return canvas;
  });
}

/** Fluff caught together off centre, so no two sides are alike. */
function drawClump(brush: Brush, random: () => number) {
  puff(brush, 0, 0, 1.05, SNOW, 0.6);
  for (let i = 0; i < 7; i++) {
    const around = random() * PI * 2;
    const out = 0.35 + random() * 0.6;
    puff(brush, cos(around) * out, sin(around) * out, 0.4 + random() * 0.4, SNOW, 0.75);
  }
  for (let i = 0; i < 6; i++) {
    const around = random() * PI * 2;
    const end = 1.1 + random() * 0.4;
    line(brush, cos(around) * 0.3, sin(around) * 0.3, cos(around + 0.3) * end, sin(around + 0.3) * end, 0.13, 0.4);
  }
}

/** A soft round patch, most solid in the middle. */
function puff(brush: Brush, x: number, y: number, r: number, colour: string, alpha: number) {
  const soft = brush.createRadialGradient(x, y, 0, x, y, r);
  soft.addColorStop(0, colour);
  soft.addColorStop(0.45, `${colour}b0`);
  soft.addColorStop(1, `${colour}00`);
  brush.globalAlpha = alpha;
  brush.fillStyle = soft;
  brush.fillRect(x - r, y - r, 2 * r, 2 * r);
}

function line(brush: Brush, x1: number, y1: number, x2: number, y2: number, wide: number, alpha: number) {
  brush.globalAlpha = alpha;
  brush.strokeStyle = SNOW;
  brush.lineWidth = wide;
  brush.beginPath();
  brush.moveTo(x1, y1);
  brush.lineTo(x2, y2);
  brush.stroke();
}
