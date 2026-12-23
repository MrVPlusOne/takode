/**
 * Rainy Window: a misted window with rain on it. Behind the glass a street lies far out of focus,
 * green and pearl in the morning light by day, café and street lamps by night. Each frame draws the
 * street small (with the lamps' slow flicker), then the glass over it: mist blurs the street, the
 * drops hold it upside down and sharp as real drops do, and a sliding drop wipes a clear trail that
 * slowly mists over again.
 * A finished quest lights fireworks over the street at night, and brings out the sun and a rainbow
 * by day; both are seen through the glass, in every drop.
 */
import { GlKit, loadImage, openGl, type Program, SPRITE_STRIDE, seededRandom, type Target } from "./gl-kit.js";
import type { LivingScene, SceneFrame, SceneRecipe } from "./living-scene.js";
import { RainDrops } from "./rain-drops.js";

/** Seconds a wiped trail takes to mist over. */
const MISTS_OVER = 50;
const CELEBRATION = 6;

const STREET = `
in vec2 uv;
out vec4 outColor;
uniform sampler2D uPhoto;
uniform vec4 uCrop;      // offset and size of the part of the photo shown
uniform float uTime;
uniform float uDark;
uniform float uAspect;
uniform float uSun;      // 0 to 1: the sun coming out for a finished quest, by day

float hash(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + 1.0), f.x), f.y);
}

void main() {
  vec2 at = vec2(uCrop.x + uv.x * uCrop.z, 1.0 - (uCrop.y + uv.y * uCrop.w));
  // The street is alive: its trees stir in the wind, and the lights on the wet road shiver.
  float road = smoothstep(0.62, 0.72, at.y);
  vec2 stir = vec2(noise(at * 5.0 + vec2(uTime * 0.22, 3.0)), noise(at * 5.0 + vec2(8.0, uTime * 0.19))) - 0.5;
  vec2 shiver = vec2(noise(vec2(at.y * 46.0 - uTime * 0.7, at.x * 5.0)) - 0.5, 0.0);
  at += mix(stir * 0.022, shiver * 0.013, road);
  vec3 c = texture(uPhoto, at).rgb;
  float light = dot(c, vec3(0.3, 0.59, 0.11));
  // Lamps breathe a little, each in its own time; the leaves let the light through by turns.
  float flicker = noise(at * vec2(16.0, 11.0) + vec2(uTime * 0.17, -uTime * 0.11)) - 0.5;
  c *= 1.0 + flicker * mix(0.16, 0.7, uDark) * smoothstep(0.25, 0.7, light);
  if (uDark > 0.5) {
    // Calmer than the photo: less orange, and a warm charcoal where it was black.
    c = mix(vec3(light), c, 0.76);
    c = c * 0.79 + vec3(0.052, 0.044, 0.05) * (1.0 - light);
  } else {
    c = mix(vec3(light), c, 1.06);
    c = mix(c, vec3(0.97, 0.96, 0.92), 0.12);
    vec2 d = (uv - vec2(0.74, 0.98)) * vec2(uAspect, 1.0);
    c = mix(c, vec3(1.0, 0.972, 0.905), exp(-length(d) * 1.7) * uSun * 0.75);
    // The rainbow stands opposite the sun, wide and faint.
    vec2 b = (uv - vec2(0.3, -0.25)) * vec2(uAspect, 1.0);
    float band = (length(b) - 0.9) / 0.19;
    vec3 hue = clamp(vec3(1.5 - abs(band * 3.0 - 2.6), 1.5 - abs(band * 3.0 - 1.5), 1.5 - abs(band * 3.0 - 0.5)), 0.0, 1.0);
    float arc = smoothstep(0.0, 0.35, band) * (1.0 - smoothstep(0.6, 1.0, band)) * smoothstep(0.15, 0.6, uv.y);
    c = mix(c, c * 0.45 + (0.6 + hue * 0.4) * 0.55, arc * uSun * 0.8);
  }
  outColor = vec4(c, 1.0);
}
`;

/** A spark seen out of focus: a soft disc, a little brighter at its rim, as a lens draws it; or the flash of a burst. */
const SPARK = `
in vec2 at;
flat in vec4 turn;
flat in vec4 more;
out vec4 outColor;
void main() {
  float d = length(at);
  float disc = (1.0 - smoothstep(0.7, 1.0, d)) * (0.66 + 0.34 * d * d);
  float flash = pow(max(0.0, 1.0 - d), 2.2);
  outColor = vec4(more.rgb * more.a * (turn.y > 0.5 ? flash : disc), 0.0);
}
`;

/** One drop's lens: which way its surface leans (red, green), its thickness (blue) and coverage. */
const DROP = `
in vec2 at;
flat in vec4 turn;
flat in vec4 more;
out vec4 outColor;
void main() {
  // more: seed, how far it runs (0 a round bead, 1 a sliding drop)
  vec2 p = at * 1.25;
  float up = max(0.0, -p.y);
  p.x *= 1.0 + more.y * up * 0.75;
  float angle = atan(p.y, p.x);
  float wobble = sin(angle * 2.0 + more.x * 40.0) * 0.09 + sin(angle * 3.0 + more.x * 71.0) * 0.055;
  float d = length(p) * (1.0 + wobble * (1.0 - more.y * 0.6));
  float cover = 1.0 - smoothstep(0.72, 1.12, d);
  if (cover <= 0.002) discard;
  vec2 lean = clamp(p, -1.0, 1.0);
  outColor = vec4(vec3(lean * 0.5 + 0.5, sqrt(max(0.0, 1.0 - min(1.0, d * d)))) * cover, cover);
}
`;

/** Where a sliding drop has wiped the mist. */
const WIPE = `
in vec2 at;
out vec4 outColor;
void main() { outColor = vec4(1.0 - smoothstep(0.45, 1.0, length(at))); }
`;

/** The mist coming back everywhere by one step. */
const RETURNING = `
out vec4 outColor;
uniform float uStep;
void main() { outColor = vec4(uStep); }
`;

const GLASS = `
in vec2 uv;
out vec4 outColor;
uniform sampler2D uStreet;
uniform sampler2D uWater;
uniform sampler2D uWiped;
uniform vec2 uPane;
uniform float uDark;

// The street through mist: taps around a blurred level, which hides the blocks a plain one shows.
vec3 misted(vec2 p, float level, float reach) {
  vec2 r = reach / uPane;
  vec3 c = textureLod(uStreet, p, level).rgb * 2.0;
  c += textureLod(uStreet, p + r * vec2(1.0, 0.3), level).rgb;
  c += textureLod(uStreet, p + r * vec2(-0.3, 1.0), level).rgb;
  c += textureLod(uStreet, p + r * vec2(-1.0, -0.3), level).rgb;
  c += textureLod(uStreet, p + r * vec2(0.3, -1.0), level).rgb;
  return c / 6.0;
}

void main() {
  vec4 water = texture(uWater, uv);
  float wiped = texture(uWiped, uv).r;
  vec3 mist = misted(uv, 1.7, 7.0);
  mist = mix(mist, mix(vec3(0.965, 0.96, 0.935), vec3(0.23, 0.205, 0.2), uDark), mix(0.2, 0.2, uDark));
  vec3 color = mix(mist, textureLod(uStreet, uv, 0.0).rgb, wiped * 0.9);
  // A soft shadow under each drop lifts it off the glass.
  float above = texture(uWater, uv + vec2(0.0, 2.2) / uPane).a;
  color *= 1.0 - smoothstep(0.2, 0.9, above) * mix(0.1, 0.2, uDark);

  float drop = smoothstep(0.34, 0.6, water.a);
  if (drop > 0.0) {
    vec3 lens = water.rgb / max(water.a, 0.001);
    vec2 lean = lens.xy * 2.0 - 1.0;
    // A drop is a tiny lens: the street stands on its head in it, squeezed so small that only
    // its glow and its darks are left.
    vec2 through = uv + vec2(-lean.x * 0.24 * uPane.y / uPane.x, lean.y * 0.34);
    vec3 held = textureLod(uStreet, clamp(through, 0.01, 0.99), mix(4.2, 6.0, uDark)).rgb;
    // At night the lamps gather in its lower half, under a dark sky seen upside down.
    held *= mix(1.0, mix(0.5, 2.3, smoothstep(-0.55, 0.85, lean.y)), uDark);
    float rim = smoothstep(0.55, 1.0, length(lean));
    held *= mix(1.06, 0.72, rim * (0.5 + 0.5 * -lean.y));
    held += mix(vec3(0.1), vec3(0.12, 0.1, 0.085), uDark) * rim * max(0.0, lean.y);
    // The lamp or the sky glints near the top.
    float glint = 1.0 - smoothstep(0.08, 0.3, length(lean - vec2(-0.32, -0.42)));
    held += glint * mix(0.5, 0.34, uDark) * lens.z;
    color = mix(color, held, drop);
  }
  outColor = vec4(color, 1.0);
}
`;

export const RAIN_WINDOW: SceneRecipe = {
  // Drops are small and crisp, so they get more pixels than the soft scenes.
  sharpness: 1.5,
  fps: 24,
  // One street for panes of any shape, placed as `drawStreet` crops it.
  fit: { wide: 1536 / 1024, tall: 1536 / 1024, at: [0.2, 0.35] },
  celebration: CELEBRATION,
  async create(canvas, { dark, seed }) {
    const gl = openGl(canvas);
    const photo = await loadImage(`/scenic/rain-street-${dark ? "night" : "day"}.v1.webp`);
    const scene = new RainWindow(gl, photo, dark, seed);
    await scene.kit.compiled();
    return scene;
  },
};

class RainWindow implements LivingScene {
  readonly kit: GlKit;
  private readonly street: Program;
  private readonly spark: Program;
  private readonly drop: Program;
  private readonly wipe: Program;
  private readonly returning: Program;
  private readonly glass: Program;
  private readonly photo: WebGLTexture;
  private readonly aspect: number;
  private readonly rain: RainDrops;
  private readonly fireworks: Spark[];
  private readonly sprites = new Float32Array(SPRITE_STRIDE * 12_000);
  private small: Target | null = null;
  private water: Target | null = null;
  private wiped: Target | null = null;
  private pane = { width: 1, height: 1 };
  private fresh = true;
  private fade = 0;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    image: ImageBitmap,
    private readonly dark: boolean,
    seed: number,
  ) {
    this.kit = new GlKit(gl);
    this.street = this.kit.full(STREET);
    this.spark = this.kit.sprites(SPARK);
    this.drop = this.kit.sprites(DROP);
    this.wipe = this.kit.sprites(WIPE);
    this.returning = this.kit.full(RETURNING);
    this.glass = this.kit.full(GLASS);
    this.photo = this.kit.texture(image);
    this.aspect = image.width / image.height;
    this.rain = new RainDrops(seed);
    this.fireworks = launch(seed);
  }

  resize(width: number, height: number, scale: number) {
    const { kit } = this;
    for (const target of [this.small, this.water, this.wiped]) kit.dropTarget(target);
    const sized = (by: number, mipmaps = false) =>
      kit.target(Math.max(8, Math.round(width * by)), Math.max(8, Math.round(height * by)), mipmaps);
    this.small = sized(0.5, true);
    this.water = sized(scale);
    this.wiped = sized(0.5);
    this.pane = { width, height };
    const { left, top } = (this.gl.canvas as HTMLCanvasElement).getBoundingClientRect();
    this.rain.resize(width, height, left, top);
  }

  draw({ time, dt, busy, celebrating }: SceneFrame) {
    const { small, water, wiped } = this;
    if (!small || !water || !wiped) return;
    if (this.fresh) {
      // It has been raining for a while already: some trails are there from the first frame.
      this.fresh = false;
      for (let index = 0; index < 500; index++) {
        this.rain.step(0.08, false);
        this.wipeTrails(wiped, 0.08);
      }
    }
    this.rain.step(dt, busy);
    this.wipeTrails(wiped, dt);
    this.drawStreet(small, time, celebrating);
    this.drawWater(water);
    this.kit.into(null);
    this.glass.use();
    this.glass.sampler("uStreet", 0, small.texture);
    this.glass.sampler("uWater", 1, water.texture);
    this.glass.sampler("uWiped", 2, wiped.texture);
    this.glass.vec2("uPane", this.pane.width, this.pane.height);
    this.glass.float("uDark", this.dark ? 1 : 0);
    this.kit.drawFull();
  }

  dispose() {
    for (const target of [this.small, this.water, this.wiped]) this.kit.dropTarget(target);
    this.kit.dispose();
  }

  private drawStreet(target: Target, time: number, celebrating: number | null) {
    const { gl, kit, street, spark } = this;
    const { width, height } = this.pane;
    const pane = width / height;
    // Cover the pane; a tall one looks at the café side of the street rather than down its middle.
    const crop =
      pane > this.aspect
        ? [0, (1 - this.aspect / pane) * 0.35, 1, this.aspect / pane]
        : [(1 - pane / this.aspect) * 0.2, 0, pane / this.aspect, 1];
    kit.into(target);
    street.use();
    street.sampler("uPhoto", 0, this.photo);
    street.vec4("uCrop", crop);
    street.float("uTime", time);
    street.float("uDark", this.dark ? 1 : 0);
    street.float("uAspect", pane);
    const swell = celebrating === null ? 0 : smooth(celebrating / 1.6) * (1 - smooth((celebrating - 4.4) / 2.6));
    street.float("uSun", this.dark ? 0 : swell);
    kit.drawFull();
    if (this.dark && celebrating !== null) {
      const count = placeSparks(this.sprites, this.fireworks, celebrating, width, height);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      spark.use();
      spark.vec2("uPane", width, height);
      kit.drawSprites(this.sprites, count);
      gl.disable(gl.BLEND);
    }
    kit.blurLevels(target);
  }

  private drawWater(target: Target) {
    const { gl, kit, drop } = this;
    kit.into(target);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    let count = 0;
    for (const bead of this.rain.beads)
      this.sprite(count++, bead.x, bead.y, bead.r * 1.25, bead.r * 1.25, bead.seed, 0);
    for (const runner of this.rain.runners) {
      const slide = runner.running ? Math.min(1, runner.speed / 40) : 0;
      const r = runner.r * 1.25;
      this.sprite(count++, runner.x, runner.y, r * (1 - slide * 0.08), r * (1.08 + slide * 0.45), runner.seed, slide);
    }
    drop.use();
    drop.vec2("uPane", this.pane.width, this.pane.height);
    kit.drawSprites(this.sprites, count);
    gl.disable(gl.BLEND);
  }

  private wipeTrails(target: Target, dt: number) {
    const { gl, kit, wipe } = this;
    kit.into(target);
    gl.enable(gl.BLEND);
    // The mist returns a step at a time: one level of 255 is the least a texture can fade by.
    this.fade += (dt / MISTS_OVER) * 255;
    if (this.fade >= 4) {
      const step = Math.floor(this.fade);
      this.fade -= step;
      gl.blendEquation(gl.FUNC_REVERSE_SUBTRACT);
      gl.blendFunc(gl.ONE, gl.ONE);
      this.returning.use();
      this.returning.float("uStep", step / 255);
      kit.drawFull();
      gl.blendEquation(gl.FUNC_ADD);
    }
    let count = 0;
    for (const runner of this.rain.runners) {
      if (runner.running)
        this.sprite(count++, runner.x, runner.y - runner.r * 0.4, runner.r * 1.35, runner.r * 1.7, 0, 0);
    }
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    wipe.use();
    wipe.vec2("uPane", this.pane.width, this.pane.height);
    kit.drawSprites(this.sprites, count);
    gl.disable(gl.BLEND);
  }

  private sprite(
    index: number,
    x: number,
    y: number,
    halfWidth: number,
    halfHeight: number,
    seed: number,
    slide: number,
  ) {
    this.sprites.set([x, y, halfWidth, halfHeight, 0, 0, 0, 0, seed, slide, 0, 0], index * SPRITE_STRIDE);
  }
}

/** One spark of a firework: when it flies, from where, which way, and how it looks. */
interface Spark {
  start: number;
  x: number;
  y: number;
  angle: number;
  reach: number;
  size: number;
  color: [number, number, number];
  /** The glow that lights the air where a burst opens. */
  flash: boolean;
}

/** Honey, rose and jade, as the lamps below. */
const FIREWORKS: Array<[number, number, number]> = [
  [1, 0.72, 0.36],
  [0.98, 0.5, 0.42],
  [0.5, 0.86, 0.66],
  [1, 0.82, 0.56],
];

function launch(seed: number): Spark[] {
  const random = seededRandom(seed ^ 0x5bd1e995);
  const sparks: Spark[] = [];
  // Along both sides, where the painting shows beside the conversation.
  const places = [
    [0.1, 0.3],
    [0.9, 0.24],
    [0.2, 0.17],
    [0.82, 0.42],
  ];
  places.forEach(([x, y], burst) => {
    const color = FIREWORKS[burst % FIREWORKS.length]!;
    const start = 0.15 + burst * 0.6;
    sparks.push({ start, x: x!, y: y!, angle: 0, reach: 0, size: 0.26, color, flash: true });
    for (let index = 0; index < 84; index++) {
      // A full round of petals: most sparks near the edge, some left behind on the way out.
      const far = random() ** 0.45;
      sparks.push({
        start: start + random() * 0.04,
        x: x!,
        y: y!,
        angle: (index / 84) * Math.PI * 2 + random() * 0.2,
        reach: far * 0.2,
        size: 0.0045 + random() * 0.0075,
        color: random() < 0.25 ? [1, 0.9, 0.74] : color,
        flash: false,
      });
    }
  });
  return sparks;
}

/** Writes the sparks in the air at `at` seconds; returns how many. */
function placeSparks(values: Float32Array, sparks: Spark[], at: number, width: number, height: number): number {
  let count = 0;
  for (const spark of sparks) {
    const age = at - spark.start;
    if (age <= 0 || age > 2.8) continue;
    if (spark.flash) {
      const glow = Math.min(1, age * 7) * Math.exp(-age * 1.7) * 0.42;
      const size = spark.size * height;
      values.set(
        [spark.x * width, spark.y * height, size, size, 0, 1, 0, 0, ...spark.color, glow],
        count * SPRITE_STRIDE,
      );
      count += 1;
      continue;
    }
    // Out fast, slowing, then sinking as they fade.
    const out = 1 - Math.exp(-age * 2.4);
    const x = spark.x * width + Math.cos(spark.angle) * spark.reach * height * out;
    const y = spark.y * height + (Math.sin(spark.angle) * spark.reach * out + age * age * 0.014) * height;
    const twinkle = 0.75 + 0.25 * Math.sin(age * 9 + spark.angle * 7);
    const glow = Math.min(1, age * 8) * (1 - smooth((age - 0.6) / 1.7)) * 0.6 * twinkle;
    const size = spark.size * height * (0.7 + out * 0.6);
    values.set([x, y, size, size, 0, 0, 0, 0, ...spark.color, glow], count * SPRITE_STRIDE);
    count += 1;
  }
  return count;
}

function smooth(x: number) {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
}
