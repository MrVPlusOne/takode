/**
 * The lights of Starfall's valley while you look, each with a life of its own. Lamps along the road
 * burn all night, a little unevenly, and the few that stand in the wind gutter when a gust reaches them. Windows of houses keep a
 * room's hours: lit for minutes, dark for minutes, and often the next window lights just after one
 * goes out, as someone walks through the house. The observatory's windows stay lit, and brighten one
 * after another when the watchman climbs past with a lantern.
 */
import { type LampKind, type Place, points } from "./starfall-places.js";

const { exp, hypot, max, min, sin } = Math;

/** The most lights a painting has, and one more for "none", which the shader's list is made for. */
export const MOST_LAMPS = 128;
/** How far a light is its own bright spot, and how far it can light what is around it. */
const SIZES: Record<LampKind, { core: number; reach: number }> = {
  street: { core: 7, reach: 28 },
  home: { core: 4.5, reach: 26 },
  lantern: { core: 15, reach: 100 },
  watch: { core: 26, reach: 120 },
};
const outdoors = new Set<LampKind>(["street", "lantern"]);
/** How long a window stays lit and dark, on average, in seconds. */
const LIT_SECONDS = 420;
const DARK_SECONDS = 150;

interface Light {
  kind: LampKind;
  x: number;
  y: number;
  /** Whether it is lit, how bright that has become, and when it changes; never, for some. */
  lit: boolean;
  glow: number;
  changesAt: number;
  /** Its own pace and place in its flicker, and how unevenly it burns. */
  pace: number;
  phase: number;
  unsteady: number;
  /** How much a gust gets at it: most stand sheltered. */
  exposed: number;
}

export class Lights {
  /** For the shader, four numbers a light: its place, the size of its bright spot, and how bright it is (1 as painted). */
  readonly values = new Float32Array(MOST_LAMPS * 4);
  private readonly lights: Light[] = [];
  private readonly windows: Light[];
  private time = 0;

  constructor(
    place: Place,
    private readonly random: () => number,
  ) {
    for (const kind of Object.keys(SIZES) as LampKind[]) {
      for (const [x, y] of points(place.lamps[kind] ?? "")) {
        if (!x || !y || this.lights.length === MOST_LAMPS - 1) continue;
        const home = kind === "home";
        const lit = !home || random() < 0.86;
        this.lights.push({
          kind,
          x,
          y,
          lit,
          glow: Number(lit),
          // As if you came by at any moment of its hours.
          changesAt: home ? this.wait(lit) : Number.POSITIVE_INFINITY,
          pace: 0.7 + 0.9 * random(),
          phase: random() * 1000,
          // Most are quite steady; a hearth or an old lamp here and there is not.
          unsteady: kind === "watch" ? 0.02 : random() < 0.2 ? 0.1 : 0.035,
          exposed: outdoors.has(kind) && random() < 0.3 ? 0.1 + 0.12 * random() : 0,
        });
      }
    }
    // From the door up.
    this.windows = this.lights.filter(({ kind }) => kind === "watch").sort((a, b) => b.y - a.y);
    this.values.set([-9999, -9999, 1, 1]);
    for (const [index, { x, y, kind }] of this.lights.entries())
      this.values.set([x, y, SIZES[kind].core, 1], (index + 1) * 4);
  }

  /** `gust`: the wind's strength where a lamp stands. `climb`: how far up the watchman is, 0 to 1. */
  step(dt: number, gust: (x: number) => number, climb: number | null) {
    this.time += dt;
    const { time, windows } = this;
    for (const [index, light] of this.lights.entries()) {
      if (time > light.changesAt) this.change(light);
      // A lamp takes a moment to burn up, and less to go out.
      light.glow += (Number(light.lit) - light.glow) * (1 - exp(-dt / (light.lit ? 0.7 : 0.25)));
      const t = time * light.pace + light.phase;
      const waver = sin(t * 1.9 + 2 * sin(t * 0.37)) * 0.5 + sin(t * 4.3 + 1.7 * sin(t * 0.83)) * 0.5;
      let level = 1 + light.unsteady * waver;
      if (light.exposed) level -= gust(light.x) * light.exposed * max(0, sin(t * 6.1 + 2.5 * sin(t * 1.7)));
      if (climb !== null && light.kind === "watch") {
        const away = climb * (windows.length + 1) - 1 - windows.indexOf(light);
        level += 0.5 * exp(-(away * away) / 0.18);
      }
      this.values[(index + 1) * 4 + 3] = level * light.glow;
    }
  }

  private wait(lit: boolean) {
    return this.time + -Math.log(1 - this.random() * 0.98) * (lit ? LIT_SECONDS : DARK_SECONDS);
  }

  private change(light: Light) {
    light.lit = !light.lit;
    light.changesAt = this.wait(light.lit);
    if (light.lit) return;
    const next = this.lights.find(
      (other) =>
        other.kind === "home" && !other.lit && other !== light && hypot(other.x - light.x, other.y - light.y) < 24,
    );
    if (next) next.changesAt = min(next.changesAt, this.time + 1.5 + 2 * this.random());
  }
}

/**
 * For every second pixel of the painting, the two lights nearest to it, as numbers in the list (0 for
 * none), so the shader can blend what they give without looking through all of them.
 */
export function nearestLights({ size, lamps }: Place): {
  width: number;
  height: number;
  ids: Uint8ClampedArray<ArrayBuffer>;
} {
  const width = size.width / 2;
  const height = size.height / 2;
  const ids = new Uint8ClampedArray(width * height * 4);
  const near = new Float32Array(width * height * 2).fill(Number.POSITIVE_INFINITY);
  let id = 0;
  for (const kind of Object.keys(SIZES) as LampKind[]) {
    const reach = SIZES[kind].reach / 2;
    for (const [lampX, lampY] of points(lamps[kind] ?? "")) {
      if (!lampX || !lampY || id === MOST_LAMPS - 1) continue;
      id += 1;
      const [cx, cy] = [lampX / 2, lampY / 2];
      for (let y = max(0, Math.floor(cy - reach)); y < min(height, cy + reach); y++) {
        for (let x = max(0, Math.floor(cx - reach)); x < min(width, cx + reach); x++) {
          const away = hypot(x + 0.5 - cx, y + 0.5 - cy);
          if (away > reach) continue;
          const at = y * width + x;
          if (away < near[at * 2]!) {
            near[at * 2 + 1] = near[at * 2]!;
            ids[at * 4 + 1] = ids[at * 4]!;
            near[at * 2] = away;
            ids[at * 4] = id;
          } else if (away < near[at * 2 + 1]!) {
            near[at * 2 + 1] = away;
            ids[at * 4 + 1] = id;
          }
        }
      }
    }
  }
  for (let at = 3; at < ids.length; at += 4) ids[at] = 255;
  return { width, height, ids };
}
