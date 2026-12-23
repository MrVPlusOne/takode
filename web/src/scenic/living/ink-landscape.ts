/**
 * Ink & Paper: one large ink painting, brought to life; sunrise over a river valley by day, a night
 * of lanterns by dark. A sheet of maps made from the painting says how near everything is, what the wind
 * moves, where water runs and which lamp lights what (`ink-<painting>-maps`), so mist drifts between
 * the peaks, the falls run, the river shimmers, the pines give in the breeze, plum petals fall, a boat
 * takes the river and someone climbs to the temple.
 * Behind the conversation it is quiet: mist lies over the middle, where the messages are. Looked at
 * alone, the middle of the painting soaks into the paper like wet ink and everything wakes: cranes
 * cross the valley, the plum trees let go of their petals, and at night the lanterns on the stair burn
 * up one after another and fireflies rise.
 */
import { GlKit, loadImage, openGl, type Program, SPRITE_STRIDE, seededRandom, type Target } from "./gl-kit.js";
import { BOAT_PARTS, InkBoat } from "./ink-boat.js";
import { CRANE_PARTS, InkCranes } from "./ink-cranes.js";
import {
  INK_PLACES,
  type InkPlaces,
  type InkShape,
  type Place,
  along,
  inkMaps,
  inkShape,
  viewOf,
  type View,
} from "./ink-places.js";
import type { LivingScene, SceneFrame, SceneRecipe } from "./living-scene.js";

export const INK_LANDSCAPE: SceneRecipe = {
  sharpness: 2,
  maxPixels: 9_000_000,
  // The quiet level moves slowly enough for few frames; looked at, the runner goes to 60.
  fps: 15,
  celebration: 5,
  async create(canvas, { dark, seed }) {
    const kit = new GlKit(openGl(canvas));
    const [art, crane, boat, climber] = await Promise.all([
      loadArt(kit, inkShape(), dark),
      CRANE_PARTS(),
      BOAT_PARTS(),
      loadImage("/scenic/ink-climber.v1.webp", "premultiplied"),
    ]);
    const scene = new InkLandscape(kit, art, { crane, boat, climber }, dark, seed);
    await kit.compiled();
    return scene;
  },
};

interface Art {
  shape: InkShape;
  /** The painting's width and height. */
  size: [number, number];
  painting: WebGLTexture;
  maps: WebGLTexture;
}

async function loadArt(kit: GlKit, shape: InkShape, dark: boolean): Promise<Art> {
  const [painting, maps] = await Promise.all([
    loadImage(`/scenic/ink-${shape}-${dark ? "night" : "day"}.v1.webp`),
    loadImage(inkMaps(shape, dark)),
  ]);
  const size: Art["size"] = [painting.width, painting.height];
  return { shape, size, ...(await kit.textures({ painting, maps })) };
}

const NOISE = `
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + 1.0), f.x), f.y);
}
float fbm(vec2 p) {
  // Turned first, or the noise's own grid would stand upright in the picture.
  p = mat2(0.8, 0.6, -0.6, 0.8) * p;
  float sum = 0.0, part = 0.5;
  for (int i = 0; i < 5; i++) { sum += part * noise(p); p = mat2(1.62, 1.18, -1.18, 1.62) * p + 3.1; part *= 0.5; }
  return sum;
}
`;

/** Where the painting is in the pane, and what the maps say about a place in it (0 to 1 from its top left). */
const PLACE = `
uniform vec4 uView;   // the part of the painting shown: offset and size
uniform float uCut;   // how much of its middle a narrow pane leaves out
uniform sampler2D uMaps;
vec2 place(vec2 uv) {
  vec2 p = uView.xy + uv * uView.zw;
  p.x += uCut * step(0.5, uv.x);
  return p;
}
vec3 mapA(vec2 p) { return texture(uMaps, vec2(p.x, clamp(p.y, 0.001, 0.999) * 0.5)).rgb; }
vec3 mapB(vec2 p) { return texture(uMaps, vec2(p.x, 0.5 + clamp(p.y, 0.001, 0.999) * 0.5)).rgb; }
`;

/**
 * The mist, drawn small: three sheets of it at different distances (red the farthest, behind the
 * dark peaks; green among the rocks; blue in front of almost everything), and how far the middle of
 * the painting has soaked in (alpha).
 */
const MIST = `
in vec2 uv;
out vec4 outColor;
uniform float uTime;
uniform float uSoak;     // how far the middle has soaked in
uniform float uAir;      // how far the breeze has carried things, in its quiet seconds
uniform float uAspect;
uniform float uTall;
uniform vec4 uFoot;    // the foot of the falls, and the middle of the valley
${NOISE}${PLACE}

float band(float y, float top, float bottom, float soft) {
  return smoothstep(top - soft, top + soft, y) * (1.0 - smoothstep(bottom - soft, bottom + soft, y));
}

/** Rolling banks of mist: long, layered, billowing slowly as they travel. */
float bank(vec2 q, float speed, float size, float seed, float low, float high) {
  float t = uTime;
  vec2 at = vec2(q.x - uAir * speed, q.y);
  vec2 warp = vec2(fbm(at * size * 0.9 + seed + t * 0.022), fbm(at * size * 0.9 + seed + 7.7 - t * 0.019)) - 0.5;
  float n = fbm(at * vec2(size, size * 2.6) + warp * 1.5 + seed);
  n = n * 0.72 + 0.28 * fbm(at * vec2(size * 3.1, size * 6.4) + warp * 2.4 + seed * 1.7 + t * 0.035);
  return smoothstep(low, high, n);
}

void main() {
  vec2 top = vec2(uv.x, 1.0 - uv.y);
  vec2 p = place(top);
  // The banks run on across a middle that is left out, so the two sides share one mist.
  vec2 q = vec2((uView.x + top.x * uView.z) * uAspect, p.y);
  float t = uTime;
  float grow = uTall > 0.5 ? 0.62 : 1.0;
  float far = bank(q, 0.011, 1.9 / grow, 3.0, 0.4, 0.72);
  float among = bank(q, 0.018, 1.6 / grow, 11.0, 0.42, 0.74);
  float front = bank(q, 0.028, 1.15 / grow, 23.0, 0.45, 0.8);

  float swell = 0.5 + 0.5 * sin(t * 0.05 + q.x * 1.7);
  // The open sky stays clear and so does the river: mist lies among the peaks and in the valley.
  float open = uTall > 0.5 ? smoothstep(0.36, 0.56, p.x) : smoothstep(0.17, 0.33, p.x);
  if (uTall > 0.5) {
    far *= band(p.y, mix(0.13, 0.38, open), 0.5, 0.06);
    among *= band(p.y, 0.3, 0.66, 0.07) * 0.85;
    front *= band(p.y, 0.44, 0.6, 0.05) * 0.45 + band(p.y, 0.7, 0.76, 0.03) * 0.3 * swell;
  } else {
    far *= band(p.y, mix(0.16, 0.47, open), 0.62, 0.07);
    among *= band(p.y, 0.36, 0.8, 0.08) * 0.86;
    // Wisps cross the cliff beside the falls and the rocks under the hall.
    float walls = smoothstep(0.7, 0.8, p.x) * band(p.y, 0.24, 0.7, 0.08) + (1.0 - smoothstep(0.1, 0.24, p.x)) * band(p.y, 0.2, 0.36, 0.05);
    front *= max(band(p.y, 0.6, 0.78, 0.06) * 0.45 * swell + band(p.y, 0.84, 0.9, 0.03) * 0.3, walls * 0.6);
  }
  // Looked at, it thins over the far mountains, so their colour comes through, and passes them lightly:
  // peaks that pale and darken by turns look lit by a lamp.
  far = mix(far, 0.42 * band(p.y, mix(uTall > 0.5 ? 0.13 : 0.16, uTall > 0.5 ? 0.38 : 0.47, open), uTall > 0.5 ? 0.5 : 0.62, 0.07), 0.4 * uSoak * open);
  far *= mix(0.8, 0.5, uSoak);
  among *= mix(1.0, 0.72, uSoak * open);
  // Spray hanging where the falls come down.
  vec2 foot = (p - uFoot.xy) * vec2(uAspect, 1.0);
  float spray = exp(-dot(foot * vec2(1.0, 1.25), foot * vec2(1.0, 1.25)) / 0.0042) * (0.45 + 0.75 * fbm(q * 13.0 + vec2(-t * 0.05, t * 0.16)));
  front = max(front, min(0.85, spray));

  // The middle: under mist while the conversation lies over it; it soaks in from the valley outwards.
  float reach = length((p - uFoot.zw) * vec2(uAspect * 0.8, uTall > 0.5 ? 0.8 : 1.15));
  float soak = uSoak * 1.9 - reach * 1.2 - (fbm(q * 4.0 + 40.0) - 0.5) * 1.25;
  float middle = exp(-pow(abs(p.x - 0.5) / (uTall > 0.5 ? 0.42 : 0.2), 4.0)) * band(p.y, 0.3, uTall > 0.5 ? 0.66 : 0.8, 0.08);
  float veil = middle * (1.0 - smoothstep(0.0, 0.42, soak)) * (0.5 + 0.3 * among);
  // Where a narrow pane leaves out the middle, more of it lies where the two sides meet.
  float seam = exp(-pow((uv.x - 0.5) / 0.14, 2.0)) * smoothstep(0.0, 0.08, uCut) * band(p.y, uTall > 0.5 ? 0.35 : 0.42, 0.86, 0.08);
  among = max(among, max(veil * 0.92, seam * (0.3 + 0.5 * among)));
  far = max(far, max(veil * 0.8, seam * 0.35));
  outColor = vec4(far, among, front, middle * smoothstep(-0.05, 0.08, soak) * (1.0 - smoothstep(0.08, 0.36, soak)));
}
`;

const SCENE = `
in vec2 uv;
out vec4 outColor;
uniform sampler2D uPainting;
uniform sampler2D uMist;
uniform vec2 uSize;     // the painting in its own pixels
uniform vec2 uPane;     // the pane in CSS pixels
uniform vec3 uMoon;      // place in the painting, radius as a share of its height
uniform float uTime;
uniform float uLook;
uniform float uWoken;    // the lanterns waking after you came to look
uniform vec2 uFoot;      // the foot of the falls
uniform vec4 uStair;     // the lantern stair: its foot, its top, and how far right it reaches
uniform float uAir;
uniform float uDark;
uniform vec4 uSunrise;   // by day: the sun's place and width, and where along the river its light lies
${NOISE}${PLACE}

// How fast the painting passes from one pixel to the next: read inside a branch, a texture can't tell.
vec2 alongX, alongY;
vec3 paint(vec2 p) { return textureGrad(uPainting, p, alongX, alongY).rgb; }

/** Everything seen at \`p\` of the painting. */
vec3 seenAt(vec2 p) {
  float t = uTime;
  float aspect = uSize.x / uSize.y;
  alongX = dFdx(p);
  alongY = dFdy(p);
  // Looked at, the view moves in a very little, near things more than far ones.
  // How near the area is, smoothed: read sharply, it would tear needles from their sky.
  float near = textureLod(uMaps, vec2(p.x, clamp(p.y, 0.03, 0.97) * 0.5), 5.0).r;
  float push = uLook * (0.012 + 0.006 * sin(t * 0.045));
  p += (vec2(0.5, 0.56) - p) * push * (0.35 + near) * step(uCut, 0.001);
  vec3 a = mapA(p);
  vec3 b = mapB(p);
  vec2 q = vec2(p.x * aspect, p.y);

  // The breeze: each crown leans with its gust, and its needles stir.
  float gust = noise(vec2(q.x * 1.6 - uAir * 0.2, t * 0.17));
  float lean = (0.35 + 1.1 * gust) * (0.55 + 0.45 * sin(t * 0.8 + q.x * 7.0)) + 0.22 * sin(t * 1.9 + q.x * 31.0 + q.y * 23.0) * gust;
  vec2 at = p + a.g * vec2(lean, 0.35 * lean * sin(q.x * 9.0)) * mix(0.0028, 0.0036, uLook);

  // Open cloud drifts: two copies that each travel a way and are swapped while unseen.
  float turn = uAir / 26.0 + 0.4 * noise(q * 2.5);
  vec2 turns = fract(vec2(turn, turn + 0.5));
  vec2 way = vec2(0.02, 0.004 * sin(q.x * 6.0)) * b.r;
  // The painted sun stays where it is, or its light would show twice.
  if (uDark < 0.5) way *= smoothstep(1.3, 4.0, length((p - uSunrise.xy) * vec2(aspect, 1.0)) / uSunrise.z);
  vec3 c = mix(paint(at - way * (turns.x - 0.5)), paint(at - way * (turns.y - 0.5)), abs(1.0 - 2.0 * turns.x));

  // The falls run down their own brushwork, not all at once and a little elsewhere every round, so the
  // eye finds no beat in them.
  // Where they thin out at their foot, the map passes through the river's value.
  float foot = smoothstep(uFoot.x - 0.09, uFoot.x - 0.06, p.x) * (1.0 - smoothstep(uFoot.y + 0.03, uFoot.y + 0.06, p.y));
  float falls = smoothstep(mix(0.55, 0.05, foot), 0.85, a.b);
  if (falls > 0.0) {
    vec2 down = vec2(-0.05, 1.0) * 0.012;
    float strand = (p.x + p.y * 0.05) * uSize.x;
    float run = t * 0.55 + noise(vec2(strand * 0.006, 3.0)) * 0.8;
    vec2 rounds = vec2(run, run + 0.5);
    vec2 f = fract(rounds);
    vec2 beside = (vec2(hash(vec2(floor(rounds.x), 1.7)), hash(vec2(floor(rounds.y), 5.3))) - 0.5) * 0.0028;
    // Always from above, so no strand climbs back over the lip of a ledge.
    vec2 one = p - down * f.x + vec2(beside.x, 0.0);
    vec2 two = p - down * f.y + vec2(beside.y, 0.0);
    // Only bright water runs down: a branch in front and the dark ledges it breaks on stay where they are.
    vec2 bright = mix(vec2(0.36, 0.58), vec2(0.2, 0.42), uDark);
    vec3 upper = paint(one), lower = paint(two);
    float turned = abs(1.0 - 2.0 * f.x);
    float first = (1.0 - turned) * smoothstep(0.55, 0.9, mapA(one).b) * smoothstep(bright.x, bright.y, upper.g);
    float second = turned * smoothstep(0.55, 0.9, mapA(two).b) * smoothstep(bright.x, bright.y, lower.g);
    vec3 water = (upper * first + lower * second + c * 0.12) / (first + second + 0.12);
    float thread = 0.62 * noise(vec2(strand * 0.09, p.y * 16.0 - t * 2.1)) + 0.38 * noise(vec2(strand * 0.21 + 40.0, p.y * 25.0 - t * 3.7));
    float streak = smoothstep(0.44, 0.72, thread);
    float wet = smoothstep(mix(0.4, 0.2, uDark), mix(0.75, 0.42, uDark), water.g);
    // On white water only the gaps between the strands can be seen to run; brighter ledges stay as bright.
    water += streak * mix(0.1, 0.2, uDark) * wet * (1.0 - smoothstep(0.6, 0.95, water.g));
    water *= 1.0 - (1.0 - streak) * mix(0.17, 0.12, uDark) * wet;
    // Where it breaks on a ledge at night it stays silver, short of a white bar.
    water *= 1.0 - 0.1 * uDark * smoothstep(0.72, 0.95, water.g);
    // Running strands mix what lies above them: by day their colour stays that of the still water.
    if (uDark < 0.5) water = dot(water, vec3(0.3, 0.59, 0.11)) * mix(vec3(1.1, 0.95, 0.75), c / max(0.05, dot(c, vec3(0.3, 0.59, 0.11))), 0.35);
    c = mix(c, water, falls * mix(0.3, 0.9, smoothstep(bright.x - 0.08, bright.y - 0.06, c.g)));
  }

  // The river: small waves that crowd together with distance, and light walking on them.
  float river = smoothstep(0.2, 0.48, a.b) * (1.0 - smoothstep(0.52, 0.62, a.b));
  river *= 1.0 - foot;
  if (river > 0.0) {
    float depth = clamp((p.y - uView.y) / max(uView.w, 0.01), 0.0, 1.0);
    float rows = depth * (900.0 - 260.0 * depth);
    // What the water mirrors breaks into short level strokes that slide past one another; lamplight more
    // than the banks, every lamp's in its own way.
    float gold = b.g * uDark;
    float slide = noise(vec2(q.x * 9.0 + 3.0, rows * 0.42 - t * 0.75)) - 0.5;
    float quick = noise(vec2(q.x * 26.0, rows * 0.95 - t * 1.3)) - 0.5;
    float shift = (slide * 0.0032 + quick * 0.0014) * mix(1.0, 1.35, gold);
    vec3 mirrored = 0.5 * paint(p + vec2(shift, quick * 0.0011)) + 0.5 * paint(p + vec2(shift * 0.55 + quick * 0.0006, -0.0007));
    c = mix(c, mirrored, river);
    float uneven = rows + 5.0 * noise(vec2(q.x * 5.0 + 11.0, rows * 0.16 - t * 0.2));
    float strokes = 0.6 * noise(vec2(q.x * 24.0 + 7.0, uneven * 1.05 - t * 1.2)) + 0.4 * noise(vec2(q.x * 61.0, uneven * 2.1 - t * 2.1));
    // Between the strokes lamplight sinks to amber, never to olive.
    c *= pow(vec3(1.0 + river * gold * (smoothstep(0.32, 0.62, strokes) * 0.48 - 0.36)), vec3(0.8, 1.2, 1.7));
    // Long thin lines where the light lies on a ripple, fine as a dry brush leaves them.
    float line = noise(vec2(q.x * 11.0 + t * 0.12, rows * 0.55 - t * 0.42)) * 0.62 + 0.38 * noise(vec2(q.x * 47.0 - t * 0.1, rows * 0.55 - t * 0.42 + 20.0));
    float fine = pow(0.5 + 0.5 * sin(rows * 1.15 - t * 1.0 + 5.0 * noise(vec2(q.x * 6.0, t * 0.06))), 6.0);
    float glint = smoothstep(0.52, 0.8, line) * fine;
    c += river * glint * mix(0.05, 0.12, uDark) * (0.7 + 0.3 * uLook);
    c -= river * smoothstep(0.52, 0.8, 1.0 - line) * fine * 0.028;
    // The moon lies on the river in a path of broken silver; the rising sun in one of broken gold.
    float off = (p.x - mix(uSunrise.w, uMoon.x, uDark)) * aspect + slide * 0.03;
    float path = exp(-pow(off / ((0.016 + 0.075 * depth * depth) * min(1.0, aspect)), 2.0)) * river;
    vec2 pixel = vec2(uv.x, 1.0 - uv.y) * uPane;
    float glitter = 0.55 * noise(vec2(pixel.x * 0.062 + slide * 2.0, pixel.y * 0.62 - t * 1.0)) + 0.45 * noise(vec2(pixel.x * 0.15, pixel.y * 0.85 - t * 1.9));
    glitter = smoothstep(0.84 - 0.34 * path, 1.16 - 0.34 * path, glitter) * smoothstep(0.0, 0.5, path);
    if (uDark > 0.5) c += (vec3(0.78, 0.77, 0.74) - c * 0.6) * glitter * 0.42 + vec3(0.03) * path;
    else c += vec3(1.0, 0.83, 0.5) * glitter * 0.26;
  }

  if (uDark > 0.5) {
    // The moon in the open sky, behind everything painted.
    vec2 s = (p - uMoon.xy) * vec2(aspect, 1.0) / uMoon.z;
    float edge = 1.0 + 0.008 * (noise(s * 9.0) - 0.5);
    float disc = 1.0 - smoothstep(edge * 0.975, edge * 1.02, length(s));
    float sky = 1.0 - smoothstep(0.02, 0.12, a.r);
    c += vec3(0.17, 0.17, 0.16) * exp(-max(0.0, length(s) - 1.0) / 3.4) * sky;
    if (disc > 0.0) {
      // Turned against each other, so no edge of the noise's own grid shows.
      vec2 sw = s + 0.5 * vec2(fbm(s * 2.1 + 9.0), fbm(s * 2.1 + 2.0));
      float wash = 0.5 * fbm(sw * 1.3 + 5.0) + 0.5 * fbm(mat2(0.8, 0.6, -0.6, 0.8) * sw * 2.2 + 11.0);
      // Its seas: broad, faint washes, and its rim a little darker.
      float seas = smoothstep(0.36, 0.66, wash) * 0.15 + 0.05 * smoothstep(0.6, 1.0, length(s));
      c = mix(c, vec3(0.9, 0.89, 0.845) * (1.0 - seas) + (noise(p * uSize * 0.22) - 0.5) * 0.02, disc * sky);
    }
  } else {
    // The shafts of sunlight in the haze breathe: peaks and cloud far off let a little more or less through.
    vec2 ray = (p - uSunrise.xy) * vec2(aspect, 1.0);
    float turned = atan(ray.x, ray.y);
    float shaft = noise(vec2(turned * 9.0 + t * 0.035, t * 0.05)) * 0.6 + noise(vec2(turned * 23.0 - t * 0.05, t * 0.07 + 9.0)) * 0.4;
    float air = (1.0 - smoothstep(0.32, 0.62, a.r)) * smoothstep(0.02, 0.2, length(ray)) * smoothstep(-0.02, 0.1, ray.y) * exp(-length(ray) * 1.1);
    c += (vec3(1.0) - c) * smoothstep(0.45, 0.85, shaft) * air * vec3(0.24, 0.16, 0.05) * mix(0.7, 1.0, uLook);
  }

  // Lanterns: a low glow while you work; looked at, one after another they burn up.
  if (uDark > 0.5 && b.g > 0.004) {
    float warm = smoothstep(0.03, 0.2, c.r - c.b);
    // Up the stair from its foot to the temple, then the bridge, the houses and the lanterns in the tree.
    // One turns into the other over a stretch, as their light runs together.
    float stair = (1.0 - smoothstep(uStair.z - 0.05, uStair.z + 0.05, p.x)) * (1.0 - smoothstep(uStair.x, uStair.x + 0.1, p.y));
    float order = mix(0.72 + 0.28 * p.x, clamp((uStair.x - p.y) / (uStair.x - uStair.y), 0.0, 1.0) * 0.7, stair);
    float lit = 0.84 + 0.15 * smoothstep(order * 0.76, order * 0.76 + 0.24, uWoken);
    // Each flame has its own flicker; smooth between them, as their light runs together.
    float own = noise(p * vec2(38.0, 26.0));
    lit *= 0.95 + 0.065 * sin(t * 2.4 + own * 5.0) + 0.08 * (noise(vec2(t * 2.6, own * 3.0)) - 0.5);
    // What already shines, like the mist behind the hall, would only turn white.
    c = mix(c, c * lit, max(warm, b.g) * (1.0 - 0.75 * smoothstep(0.5, 0.82, c.g)));
  }

  // The mist, each sheet hidden by what stands in front of it.
  vec4 mist = texture(uMist, uv);
  vec2 up = vec2(0.0, 26.0 / uPane.y);
  vec4 over = texture(uMist, uv + up);
  // Brushwork the painter let dissolve is no longer in front of the mist.
  // A crown that leans takes its place in front of the mist with it.
  float front = a.g > 0.01 ? mapA(at).r * mapB(at).b : a.r * b.b;
  vec3 seen = vec3(1.0 - smoothstep(0.3, 0.4, front), 1.0 - smoothstep(0.56, 0.7, front), 1.0 - 0.75 * smoothstep(0.93, 0.99, front));
  vec3 cover = mist.rgb * seen * vec3(0.8, 0.86, 0.8) * mix(mix(0.86, 0.6, uLook), 1.0, uDark);
  // Under each bank a painter leaves a light grey wash; at night the moon silvers its top.
  vec3 under = clamp((over.rgb - mist.rgb) * 1.6, 0.0, 1.0) * seen;
  vec3 lit = clamp((mist.rgb - over.rgb) * 1.8, 0.0, 1.0);
  // By day the mist is as bright and as warm as the air it hangs in.
  vec3 paper = vec3(1.0);
  if (uDark < 0.5) {
    vec3 around = textureLod(uPainting, p, 7.0).rgb * 0.5 + textureLod(uPainting, p + vec2(0.0, 0.04), 7.0).rgb * 0.5;
    paper = mix(around, mix(vec3(0.87, 0.8, 0.72), vec3(1.0, 0.88, 0.62), exp(-length((p - uSunrise.xy) * vec2(aspect, 1.0)) * 2.2)), 0.42);
  }
  // At night mist takes the colour of the light it hangs in: amber by the lanterns.
  vec3 tint = vec3(1.0);
  if (uDark > 0.5) {
    vec3 low = vec3(0.0);
    for (int i = 0; i < 4; i++) {
      float turned = float(i) * 1.571 + 0.4;
      low += textureLod(uPainting, p + vec2(cos(turned) / aspect, sin(turned)) * 0.03, 6.0).rgb * 0.25;
    }
    tint = mix(vec3(1.0), low / max(0.05, dot(low, vec3(0.3, 0.59, 0.11))), 0.85);
  }
  float grain = (noise(p * uSize * 0.32) - 0.5) * 0.018;
  for (int i = 0; i < 3; i++) {
    if (uDark > 0.5) {
      vec3 silver = vec3(0.41, 0.404, 0.398) + 0.16 * lit[i] - 0.05 * float(i);
      c = mix(c, max(c * 0.95, silver * tint + grain), cover[i] * 0.82);
    } else {
      c = mix(c, paper + grain, cover[i]);
      c *= 1.0 - under[i] * vec3(0.085, 0.08, 0.068);
    }
  }
  // At night ink is still wet at the front where the painting soaks in: darker, and pooling at its edge.
  float wet = mist.a * 0.5 * uDark * (1.0 - smoothstep(0.4, 0.65, a.r));
  float ink = clamp(dot(c, vec3(0.3, 0.59, 0.11)) / 0.5, 0.0, 1.0);
  c *= mix(1.0, ink * ink, wet * 0.5);
  return c;
}

void main() {
  vec2 left = uView.xy + vec2(uv.x, 1.0 - uv.y) * uView.zw;
  vec3 c = seenAt(left);
  // A narrow pane leaves out the painting's middle: the far ranges of its two sides run into each other.
  if (uCut > 0.0) c = mix(c, seenAt(left + vec2(uCut, 0.0)), smoothstep(0.36, 0.64, uv.x));
  outColor = vec4(c, 1.0);
}
`;

/** What moves through the scene, one soft quad each; its kind is in \`more.x\`. */
const TRAVELLER = `
in vec2 at;
flat in vec4 turn;   // rotation, how near it is, opacity, a value of its own
flat in vec4 more;   // kind (2 climber, 3 firefly, 4 petal), then three values of its own
out vec4 outColor;
uniform vec2 uPixels;  // the canvas
uniform float uDark;
uniform float uTime;
uniform sampler2D uClimber;
${PLACE}

float ink(float d, float soft) { return 1.0 - smoothstep(-soft, soft, d); }

void main() {
  vec2 screen = vec2(gl_FragCoord.x, uPixels.y - gl_FragCoord.y) / uPixels;
  float hidden = smoothstep(turn.y - 0.02, turn.y + 0.04, mapA(place(screen)).r);
  float shown = turn.z * (1.0 - hidden);
  vec2 cell = clamp(at * 0.5 + 0.5, 0.004, 0.996);
  // Read everywhere, or the mip level at a sprite's edge is undefined on real GPUs.
  vec4 walker = texture(uClimber, vec2((more.y + (more.z < 0.0 ? 1.0 - cell.x : cell.x)) / 4.0, cell.y));
  float soft = fwidth(at.x) * 1.2;
  vec4 c = vec4(0.0);
  if (more.x < 2.5) {
    // Someone climbing the stair, lit by the lanterns at night.
    vec3 body = walker.a > 0.01 ? walker.rgb / walker.a : vec3(0.0);
    c = vec4(mix(body, body * vec3(1.05, 0.79, 0.52) + vec3(0.1, 0.06, 0.025), uDark), walker.a);
  } else if (more.x > 3.5) {
    // A plum petal, turning over as it falls.
    vec2 g = at * vec2(1.05 + 1.5 * abs(sin(uTime * 1.3 + more.y)), 1.12);
    // Narrow where it grew, broad above, with the small notch at its tip.
    float wide = (0.74 + 0.1 * sin(more.y * 7.0)) * sqrt(max(0.0, 1.0 - g.y * g.y)) * mix(0.42, 1.0, smoothstep(-1.0, 0.25, g.y));
    float leaf = max(abs(g.x) - wide, g.y - 0.8 - 0.6 * abs(g.x + 0.12));
    // Laid in one touch of the brush: flat, a little thicker where it lifted.
    vec3 red = mix(vec3(0.76, 0.33, 0.27), vec3(0.89, 0.55, 0.47), smoothstep(-0.7, 0.9, g.y + 0.25 * sin(more.y * 3.0) * g.x));
    float dry = 0.5 + 0.5 * sin(g.x * 11.0 + 3.0 * sin(g.y * 5.0 + more.y));
    red = mix(red, red * vec3(0.72, 0.5, 0.5), smoothstep(0.35, 0.95, dry) * 0.5);
    c = vec4(mix(red, red * vec3(0.8, 0.72, 0.68), uDark), ink(leaf, soft * 1.2));
  } else {
    // A firefly: a warm point that breathes.
    float d = length(at);
    c = vec4(1.0, 0.85, 0.48, (exp(-d * d * 26.0) + 0.24 * exp(-d * d * 5.0)) * (1.0 - smoothstep(0.8, 1.0, d)));
  }
  c.a *= shown;
  outColor = vec4(c.rgb * c.a, more.x > 2.5 && more.x < 3.5 ? c.a * 0.25 : c.a);
}
`;

class InkLandscape implements LivingScene {
  private readonly mist: Program;
  private readonly scene: Program;
  private readonly traveller: Program;
  private readonly cranes: InkCranes;
  private readonly boat: InkBoat;
  private readonly climber: WebGLTexture;
  private painting!: WebGLTexture;
  private maps!: WebGLTexture;
  private places!: InkPlaces;
  private size: [number, number] = [1, 1];
  private aspect = 1;
  /** The shape on screen, and the one a changed pane asks for while it loads. */
  private shape!: InkShape;
  private wanted!: InkShape;
  private gone = false;
  private latest: SceneFrame | null = null;
  private readonly sprites = new Float32Array(SPRITE_STRIDE * 96);
  private small: Target | null = null;
  private pane = { width: 1, height: 1 };
  private count = 0;
  /** Seconds the scene has been looked at in this look. */
  private looked = 0;
  /** How far the breeze has carried things; it blows a little stronger while you look. */
  private air = 0;
  private about = false;

  constructor(
    private readonly kit: GlKit,
    art: Art,
    images: { crane: ImageBitmap; boat: ImageBitmap; climber: ImageBitmap },
    private readonly dark: boolean,
    seed: number,
  ) {
    this.mist = this.kit.full(MIST);
    this.scene = this.kit.full(SCENE);
    this.traveller = this.kit.sprites(TRAVELLER);
    this.climber = this.kit.texture(images.climber);
    this.cranes = new InkCranes(this.kit, images.crane, dark, seededRandom(seed));
    this.boat = new InkBoat(this.kit, images.boat, dark);
    this.show(art);
  }

  private show({ shape, size, painting, maps }: Art) {
    const { gl } = this.kit;
    if (this.painting) gl.deleteTexture(this.painting);
    if (this.maps) gl.deleteTexture(this.maps);
    this.painting = painting;
    this.maps = maps;
    this.places = INK_PLACES[shape];
    this.size = size;
    this.aspect = this.size[0] / this.size[1];
    this.shape = shape;
    this.wanted = shape;
  }

  /** A window that turned tall or wide keeps its painting until the one composed for it is there. */
  private fit(shape: InkShape) {
    if (shape === this.wanted) return;
    this.wanted = shape;
    if (shape === this.shape) return;
    loadArt(this.kit, shape, this.dark)
      .then((art) => {
        if (this.gone || this.wanted !== shape) {
          for (const texture of [art.painting, art.maps]) this.kit.gl.deleteTexture(texture);
          return;
        }
        this.show(art);
        // With reduced motion no other frame would come to show it.
        if (this.latest) this.draw({ ...this.latest, dt: 0 });
      })
      .catch((error) => console.warn("[scenic] the other ink painting did not load:", error));
  }

  resize(width: number, height: number) {
    this.pane = { width, height };
    this.fit(inkShape());
    this.kit.dropTarget(this.small);
    // Mist is soft: a small picture of it is enough at any sharpness.
    const scale = Math.min(0.5, 640 / Math.max(width, height));
    this.small = this.kit.target(Math.max(8, Math.round(width * scale)), Math.max(8, Math.round(height * scale)));
  }

  draw(frame: SceneFrame) {
    const { small, kit, mist, scene, places } = this;
    if (!small) return;
    this.latest = frame;
    const { time, dt, look } = frame;
    this.looked = look > 0 ? this.looked + dt : 0;
    this.air += dt * (1 + 0.5 * look);
    const { width, height } = this.pane;
    const view = viewOf(places, this.aspect, width, height);
    kit.into(small);
    mist.use();
    this.place(mist, view);
    mist.float("uTime", time);
    mist.float("uSoak", Math.min(look, soft(this.looked / 6)));
    mist.float("uAir", this.air);
    mist.float("uAspect", this.aspect);
    mist.float("uTall", places.tall ? 1 : 0);
    mist.vec4("uFoot", [...places.fallsFoot, ...places.valley]);
    kit.drawFull();

    kit.into(null);
    scene.use();
    this.place(scene, view);
    scene.sampler("uPainting", 0, this.painting);
    scene.sampler("uMist", 2, small.texture);
    scene.vec2("uSize", ...this.size);
    scene.vec2("uPane", width, height);
    scene.vec3("uMoon", places.moon);
    scene.vec4("uSunrise", places.sunrise);
    scene.float("uTime", time);
    scene.float("uLook", look);
    scene.float("uWoken", Math.min(look, this.looked / 9));
    scene.vec2("uFoot", ...places.fallsFoot);
    const { stair } = places;
    scene.vec4("uStair", [stair[0]![1], stair[stair.length - 1]![1], places.tall ? 0.3 : 0.24, 0]);
    scene.float("uAir", this.air);
    scene.float("uDark", this.dark ? 1 : 0);
    kit.drawFull();
    this.drawTravellers(frame, view);
  }

  dispose() {
    this.gone = true;
    this.kit.dropTarget(this.small);
    this.kit.dispose();
  }

  private place(program: Program, view: View) {
    program.sampler("uMaps", 1, this.maps);
    program.vec4("uView", [view.x, view.y, view.width, view.height]);
    program.float("uCut", view.cut);
  }

  /** Everyone who is about, the farthest first: the boat, whoever is on land or in the air, then the cranes. */
  private drawTravellers({ time, dt, busy, look }: SceneFrame, view: View) {
    const { kit, traveller, places, pane } = this;
    const { gl } = kit;
    const { width, height } = pane;
    // The slow push-in while you look moves near things outwards, and whoever stands on them.
    const push = view.cut > 0 ? 0 : look * (0.012 + 0.006 * Math.sin(time * 0.045));
    const toPane = ([x, y]: Place, near = 0.65) => {
      const pushed = { x: x + (x - 0.5) * push * (0.35 + near), y: y + (y - 0.56) * push * (0.35 + near) };
      return {
        x: ((pushed.x - view.x - (x > 0.5 ? view.cut : 0)) / view.width) * width,
        y: ((pushed.y - view.y) / view.height) * height,
      };
    };
    // River and sky run on across a middle that is left out.
    const across = (place: Place) => {
      const at = toPane(place, 0.22);
      if (view.cut > 0) at.x = ((place[0] - view.x) / (1 - 2 * view.x)) * width;
      return at;
    };

    const part = (time / 190 + 0.12) % 1;
    const water = along(places.river, part);
    const end = places.river[places.river.length - 1]!;
    const nearness = (water[1] - places.horizon) / (end[1] - places.horizon);
    const long = ((2 * height) / view.height) * places.boat * nearness;
    const opacity = Math.min(1, 12 * part, 12 * (1 - part));
    this.boat.draw(time, { ...across(water), long, opacity }, this.maps, view, pane);

    this.arrange(time, look, height / view.height, toPane);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    traveller.use();
    this.place(traveller, view);
    traveller.sampler("uClimber", 3, this.climber);
    traveller.vec2("uPane", width, height);
    traveller.vec2("uPixels", gl.canvas.width, gl.canvas.height);
    traveller.float("uDark", this.dark ? 1 : 0);
    traveller.float("uTime", time);
    kit.drawSprites(this.sprites, this.count);
    gl.disable(gl.BLEND);

    // Cranes come soon after you do.
    if (look > 0 && !this.about) this.cranes.hurry();
    this.about = look > 0;
    this.cranes.draw({ time, dt, busy, look }, places, this.maps, view, pane, (x, y) => across([x, y]));
  }

  /** Writes the climber, the petals and the fireflies to the sprites. `unit` is the painting's height in CSS pixels. */
  private arrange(
    time: number,
    look: number,
    unit: number,
    toPane: (place: Place, near?: number) => { x: number; y: number },
  ) {
    const { places } = this;
    this.count = 0;
    const climb = (time / 130 + 0.3) % 1;
    const step = toPane(along(places.stair, climb));
    const next = toPane(along(places.stair, Math.min(1, climb + 0.01)));
    // His feet stand near the bottom of his picture, which is taller than wide.
    const tall = (unit * places.climber) / 0.78;
    // He sways and rises with every step.
    const stride = Math.sin(time * 5);
    this.put(
      step.x,
      step.y - tall * (0.8 + 0.06 * Math.abs(stride)),
      tall * 0.6,
      tall,
      0.08 * stride,
      0.75,
      Math.min(1, 25 * climb, 25 * (1 - climb)),
      [2, Math.floor(time * 3.2) % 4, next.x >= step.x ? 1 : -1, 0],
    );
    this.petals(time, look, toPane);
    if (look > 0 && this.dark) this.fireflies(time, look);
  }

  /** One traveller: its middle and half size in CSS pixels, its tilt, how near it is, and how much it shows. */
  private put(x: number, y: number, w: number, h: number, tilt: number, near: number, alpha: number, more: number[]) {
    if (alpha <= 0.004 || (this.count + 1) * SPRITE_STRIDE > this.sprites.length) return;
    this.sprites.set([x, y, w, h, tilt, near, alpha, 0, ...more], this.count * SPRITE_STRIDE);
    this.count += 1;
  }

  /** Plum petals: a few on the breeze behind the conversation, many while you look. */
  private petals(time: number, look: number, toPane: (place: Place) => { x: number; y: number }) {
    const { blossoms, tall } = this.places;
    const always = tall ? 6 : 9;
    const amount = always + (tall ? 10 : 24);
    const breeze = tall ? 0.6 : 1;
    for (let index = 0; index < amount; index++) {
      const own = ownValues(index + 200);
      const lasts = 17 + own(1) * 9;
      const turn = time / lasts + own(2);
      const life = turn % 1;
      // Each fall starts from another tree and another twig.
      const fall = ownValues(index * 31 + Math.floor(turn) * 7 + 500);
      const from = toPane(blossoms[Math.floor(fall(1) * blossoms.length)]!);
      const age = life * lasts;
      const x = from.x + ((fall(2) - 0.5) * 90 + age * (13 + own(3) * 14) + Math.sin(age * 0.8 + index) * 16) * breeze;
      const y = from.y + ((fall(3) - 0.5) * 50 + age * (9 + own(4) * 8) + Math.sin(age * 1.6 + index) * 5) * breeze;
      const size = (3.3 + own(5) * 2.3) * (tall ? 0.72 : 1);
      const shown = Math.min(1, life * 9, (1 - life) * 5) * (index < always ? 1 : look);
      // It comes and goes by its size: a see-through petal looks like a ghost of one.
      this.put(x, y, size * shown, size * shown, age * (0.5 + own(6) * 0.7) + index, 2, 1, [4, index * 1.7, 0, 0]);
    }
  }

  /** Fireflies over the banks at night. */
  private fireflies(time: number, look: number) {
    const { width, height } = this.pane;
    const amount = this.places.tall ? 14 : 26;
    for (let index = 0; index < amount; index++) {
      const own = ownValues(index);
      const life = (time / (9 + own(1) * 8) + own(2)) % 1;
      const x = width * (0.04 + 0.92 * own(3)) + Math.sin(time * 0.3 + index) * 26;
      const y = height * (0.77 + 0.22 * own(4)) - life * 40 + Math.sin(time * 0.47 + index * 2) * 9;
      const breath =
        Math.max(0, Math.sin(life * Math.PI)) * (0.45 + 0.55 * Math.sin(time * (1.1 + own(5)) + index) ** 2);
      const size = 5 + own(6) * 5;
      this.put(x, y, size, size, 0, 2, look * breath * 0.9, [3, 0, 0, 0]);
    }
  }
}

/** Values from 0 to 1 that are one thing's own and stay the same. */
function ownValues(index: number) {
  return (salt: number) => {
    const value = Math.sin(index * 127.1 + salt * 311.7) * 43758.5453;
    return value - Math.floor(value);
  };
}

function soft(x: number) {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
}
