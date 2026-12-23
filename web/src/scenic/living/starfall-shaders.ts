/**
 * The shaders of Starfall while you look at it (`starfall-look.ts`): the painting with everything in it
 * that moves, the snow, and what flies.
 */
import { DOME } from "./starfall-dome.js";
import { MOST_LAMPS } from "./starfall-lights.js";

/** The point of the painting the camera moves towards. */
export const EYE = { x: 0.5, y: 0.55 };

const NOISE = `
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + 1.0), f.x), f.y);
}
float fbm(vec2 p) {
  float sum = 0.0, part = 0.5;
  for (int i = 0; i < 4; i++) { sum += part * noise(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p + 3.1; part *= 0.5; }
  return sum;
}
`;

/** Reads the maps. Places are in the painting, 0 to 1 from its top left. */
const MAPS = `
uniform sampler2D uMaps;
float nearness(vec2 p) { return texture(uMaps, vec2(p.x, clamp(p.y, 0.0, 0.998) * 0.5)).r; }
float half_(vec2 p, vec2 corner) {
  return texture(uMaps, vec2(clamp(p.x, 0.002, 0.998) * 0.5 + corner.x, clamp(p.y, 0.002, 0.998) * 0.25 + corner.y)).r;
}
float airAt(vec2 p) { return half_(p, vec2(0.0, 0.5)); }
float glowAt(vec2 p) { float g = half_(p, vec2(0.5, 0.75)); return g * g; }
`;

/** The sky's own sheet: the band of clouds, and below it the mask of where the sky shows. */
const SKY = `
uniform sampler2D uSky;
uniform vec4 uSkySheet;   // the sheet's width and its two heights, and the painting's width
uniform vec2 uSkyBand;    // the row the band starts from, and how much closer together it lies
float skyAt(vec2 P) {
  if (P.y > uSkySheet.z - 1.0) return 0.0;
  return textureLod(uSky, vec2(clamp(P.x, 0.5, uSkySheet.w - 1.0) / uSkySheet.x, (uSkySheet.y + max(P.y, 0.5)) / (uSkySheet.y + uSkySheet.z)), 0.0).r;
}
/** The band joins up with itself, so it can go by for ever. */
vec3 cloudsAt(vec2 P) {
  float y = clamp((P.y - uSkyBand.x) * uSkyBand.y, 0.5, uSkySheet.y - 1.5);
  return textureLod(uSky, vec2(P.x / uSkySheet.x, y / (uSkySheet.y + uSkySheet.z)), 0.0).rgb;
}
`;

export const SCENE = `
in vec2 uv;
out vec4 outColor;
uniform sampler2D uPainting;
uniform vec4 uView;       // the part of the painting in the pane: offset and size
uniform vec2 uSize;       // the painting, in its own pixels
uniform vec4 uCamera;     // push in, pan x and y, and the look: 0 as the quiet scene, 1 alive
uniform float uTime;
uniform float uDark;
uniform vec4 uWind;       // breeze, gust, how far the air has moved, snow gathered
uniform vec4 uBough;      // a bough springing up: place, how much, how wide
uniform vec4 uCar;        // place, strength, and how warm
uniform float uFlash;     // meteors lighting the snow
uniform vec4 uClouds;     // how far the two strata have gone, where they meet, and the scene's age
uniform sampler2D uLampIds;
uniform vec4 uLamps[${MOST_LAMPS}]; // place, size of the bright spot, how bright
${NOISE}${MAPS}${SKY}${DOME}

uniform sampler2D uLean;    // how far things move with the camera, and beside it with the wind
float farAlong(vec2 p) { return texture(uLean, vec2(clamp(p.x, 0.004, 0.996) * 0.5, p.y)).r; }
float swayAt(vec2 p) { return texture(uLean, vec2(clamp(p.x, 0.004, 0.996) * 0.5 + 0.5, p.y)).r; }
vec3 paint(vec2 p) { return texture(uPainting, p).rgb; }
vec3 soft(vec2 p, float level) { return textureLod(uPainting, p, level).rgb; }

/** Where the camera sees the painting's point under \`p\`: near things move more than far ones. */
vec2 seen(vec2 p) {
  vec2 q = p;
  for (int i = 0; i < 2; i++) {
    float d = farAlong(q);
    q = p + (vec2(${EYE.x}, ${EYE.y}) - p) * uCamera.x * (0.25 + d) + uCamera.yz * (d - 0.2);
  }
  return q;
}

/** Folded curtains of light: bright at their wavering lower hem, fading upward in rays. */
vec3 aurora(vec2 p) {
  vec3 light = vec3(0.0);
  for (int i = 0; i < 3; i++) {
    float k = float(i);
    float t = uTime * (0.045 + 0.012 * k) + k * 9.7;
    float x = p.x * (1.15 + 0.35 * k) + 0.16 * sin(p.y * 3.0 + t * 1.7) + k * 0.37;
    float fold = noise(vec2(x * 2.6 + t, t * 0.6 + k * 4.0)) - 0.5;
    float hem = 0.36 - 0.07 * k + 0.15 * fold + 0.03 * sin(x * 9.0 - t * 2.3);
    float up = hem - p.y;
    float ray = 0.42 + 0.58 * noise(vec2(x * 46.0 + fold * 22.0, t * 2.2)) * (0.5 + noise(vec2(x * 130.0, t * 3.1)));
    float strength = smoothstep(0.32, 0.72, noise(vec2(x * 1.5 - t * 0.8, t * 0.5 + 7.0)));
    // The hem glows a little way down too: a hard one makes dark hills of the sky under it.
    float body = smoothstep(-0.07, 0.03, up) * exp(-max(up, 0.0) * (6.5 + 3.0 * k));
    float tall = smoothstep(0.0, 0.1, up) * exp(-max(up, 0.0) * 4.2);
    light += strength * ray * (body * vec3(0.24, 0.92, 0.66) + tall * vec3(0.36, 0.2, 0.62)) * (1.0 - 0.24 * k);
  }
  return light / (1.0 + 0.55 * dot(light, vec3(0.4)));
}

void main() {
  vec2 p = uView.xy + vec2(uv.x, 1.0 - uv.y) * uView.zw;
  pixel = length(dFdx(p * uSize));
  float look = uCamera.w;
  vec2 q = seen(p);
  float aspect = uSize.x / uSize.y;
  vec2 even = vec2(q.x * aspect, q.y);

  // The wind reaches one tree after another; twigs shiver on top.
  float gust = uWind.y * (0.55 + 0.9 * noise(vec2(even.x * 2.2 + uWind.z * 0.5, uTime * 0.35)));
  // Nothing bends at the painting's sides, or what lies beyond them would show.
  float give = swayAt(q) * smoothstep(0.0, 0.035, min(q.x, 1.0 - q.x));
  float beat = (noise(vec2(even.x * 6.0 + even.y * 2.0, uTime * 0.85)) - 0.5) * 1.7 + (noise(vec2(even.x * 21.0, uTime * 1.9 + even.y * 5.0)) - 0.5) * 0.9;
  vec2 lean = vec2(-(0.35 + 0.9 * beat) * (uWind.x + gust * 1.9) - gust * 2.2, beat * gust * 0.5);
  float spring = uBough.z * exp(-dot(q * uSize - uBough.xy, q * uSize - uBough.xy) / (uBough.w * uBough.w));
  vec2 bent = q - (lean * give * 3.4 + vec2(0.0, -spring)) * look / uSize;

  // The sea of clouds drifts with the air: two copies that each travel a way and are swapped while unseen.
  vec2 P = bent * uSize;
  float sky = skyAt(P);
  float air = airAt(bent) * (1.0 - uDark) * (1.0 - sky);
  float low = smoothstep(0.3, 0.62, bent.y);
  vec2 way = vec2(-1.0, 0.05 * sin(even.x * 5.0)) * mix(0.55, 1.0, low);
  way += (vec2(noise(even * 7.0 + uTime * 0.03), noise(even * 7.0 + vec2(9.0, -uTime * 0.03))) - 0.5) * mix(0.5, 1.5, low);
  float turn = uTime / 15.0 + 0.35 * noise(even * 3.0);
  vec2 turns = fract(vec2(turn, turn + 0.5));
  vec2 far = way * air * mix(0.05, 0.078, low) * look;
  vec2 one = bent - far * (turns.x - 0.5), two = bent - far * (turns.y - 0.5);
  // What a copy would bring from a peak or a tree is left out, so nothing solid ghosts in the cloud.
  float swap = abs(1.0 - 2.0 * turns.x);
  vec2 share = vec2(1.0 - swap, swap) * smoothstep(0.1, 0.7, vec2(airAt(one), airAt(two)));
  vec3 c = paint(bent);
  vec3 moved = (paint(one) * share.x + paint(two) * share.y) / max(share.x + share.y, 0.001);
  c = mix(c, moved, smoothstep(0.0, 0.5, share.x + share.y) * smoothstep(0.0, 0.25, air) * step(0.001, look));
  if (uDark < 0.5 && sky > 0.0) {
    // Overhead the painted clouds themselves go by, the high ones faster, slowly changing shape.
    vec2 warp = (vec2(noise(P * 0.012 + uTime * 0.03), noise(P * 0.012 + vec2(7.0, -uTime * 0.03))) - 0.5) * 16.0 * smoothstep(0.0, 25.0, uClouds.w);
    vec3 gone = mix(cloudsAt(P + warp + vec2(uClouds.x, 0.0)), cloudsAt(P + 0.4 * warp + vec2(uClouds.y, 0.0)), smoothstep(uClouds.z - 22.0, uClouds.z + 22.0, P.y));
    c += (gone - cloudsAt(P)) * 0.8 * sky * look;
  }
  c = withDome(P, c);
  if (open_ >= 0.0) sky = min(sky, open_);
  float d = nearness(bent) * (1.0 - max(open_, 0.0));
  float light = dot(c, vec3(0.3, 0.59, 0.11));
  float glow = glowAt(bent);

  // Lamps: each has a brightness of its own, and lights what is around it.
  ivec4 near_ = ivec4(texelFetch(uLampIds, ivec2(clamp(bent, 0.0, 0.999) * vec2(textureSize(uLampIds, 0))), 0) * 255.0 + 0.5);
  vec4 lamp = uLamps[near_.x], other = uLamps[near_.y];
  float away = distance(P, lamp.xy), further = distance(P, other.xy);
  float level = mix(1.0, mix(other.w, lamp.w, further * further / (away * away + further * further + 0.01)), step(0.5, float(near_.x)));
  float warm = smoothstep(0.1, 0.34, c.r - c.b) * smoothstep(lamp.z * 1.35, lamp.z * 0.8, away);
  float dim = clamp(1.0 - level, 0.0, 1.0);
  vec3 unlit = mix(soft(bent, 5.0) * vec3(0.62, 0.62, 0.82), c * vec3(0.3, 0.3, 0.42), 0.35);
  c = mix(c, mix(c * max(level, 1.0), unlit, dim), warm * look);
  c *= 1.0 - dim * min(glow * 0.6, 0.2) * (1.0 - warm) * look;
  c += vec3(1.0, 0.55, 0.2) * glow * 0.12 * level * mix(0.75, 1.15, uDark) * look * (1.0 - warm);
  vec2 toCar = (bent * uSize - uCar.xy);
  c += vec3(1.0, 0.86, 0.62) * uCar.z * 0.32 * exp(-dot(toCar, toCar) / 42.0) * smoothstep(0.2, 0.1, d);

  // Mist breathes in the valley, between the far peaks and the near trees. It only ever lightens.
  float valley = smoothstep(0.5, 0.66, bent.y) * smoothstep(0.98, 0.8, bent.y) * smoothstep(0.15, 0.07, d);
  float veil = fbm(vec2(even.x * 3.2 + uWind.z * 0.32, even.y * 9.0 - uTime * 0.012) + 0.5 * noise(even * 5.0 + uTime * 0.04));
  vec3 haze = mix(vec3(0.80, 0.66, 0.78), vec3(0.42, 0.33, 0.50), uDark);
  c = mix(c, max(c, haze), smoothstep(0.42, 0.82, veil) * valley * mix(0.5, 0.42, uDark) * look * (1.0 - warm * 0.7));

  if (uDark > 0.5) {
    float stars = open_ < 0.0 ? airAt(q) : open_;
    // Stars: each point of light in the painting glimmers in its own time.
    vec3 night = soft(q, 4.5);
    float star = smoothstep(0.05, 0.22, light - dot(night, vec3(0.3, 0.59, 0.11))) * min(stars, airAt(q));
    float glint = noise(q * uSize * 0.11 + vec2(uTime * 1.1, -uTime * 0.7));
    // At its faintest a star is lost in the night around it, never darker.
    float shine = (glint * 2.6 - 0.95) * star * look;
    c = mix(c * (1.0 + max(shine, 0.0)), night, clamp(-shine, 0.0, 1.0));
    vec3 north = aurora(vec2(even.x / 1.25, q.y * (aspect < 1.0 ? 1.35 : 1.0))) * (0.4 + 0.6 * look);
    c += north * 0.88 * stars * (1.0 - 0.35 * light);
    // The snow below takes a breath of its colour.
    float snowy = smoothstep(0.24, 0.6, light) * (1.0 - stars) * (1.0 - warm);
    c += vec3(0.05, 0.16, 0.13) * snowy * look * (0.4 + 0.6 * noise(vec2(even.x * 1.4 - uTime * 0.05, uTime * 0.07))) * smoothstep(1.05, 0.35, q.y);
    // Thin clouds pass below the stars, lit from beneath by what is left of the evening.
    if (sky > 0.0) {
      vec2 warp = (vec2(noise(P * 0.012 + uTime * 0.03), noise(P * 0.012 + vec2(7.0, -uTime * 0.03))) - 0.5) * 16.0;
      float high = smoothstep(uClouds.z + 22.0, uClouds.z - 22.0, (P.y - uSkyBand.x) * uSkyBand.y);
      // The strata pass over each other; between them each only thins out.
      vec2 above = P + warp + vec2(uClouds.x, 0.0), below = P + warp + vec2(uClouds.y, 0.0), under = vec2(2.0, 9.0);
      float cover = mix(cloudsAt(below).g, cloudsAt(above).g, high);
      float rim = clamp(cover - mix(cloudsAt(below + under).g, cloudsAt(above + under).g, high), 0.0, 1.0);
      float deep = smoothstep(0.1, 0.55, bent.y);
      vec3 cloud = mix(vec3(0.17, 0.125, 0.215), vec3(0.36, 0.215, 0.33), deep) + rim * mix(vec3(0.12, 0.10, 0.15), vec3(0.3, 0.16, 0.17), deep);
      c = mix(c, cloud, cover * sky * look * smoothstep(4.0, 70.0, (P.y + warp.y - uSkyBand.x) * uSkyBand.y) * smoothstep(0.0, 6.0, uClouds.w) * mix(0.62, 0.78, deep));
    }
    c += vec3(0.10, 0.095, 0.085) * uFlash * (snowy * 0.6 + stars * 0.08);
  } else {
    // The low sun finds its way between the clouds: light crosses the peaks and the sea of clouds.
    float ray = fbm(vec2(even.x * 1.5 + uTime * 0.021, even.y * 2.4 - uTime * 0.006));
    float reach = smoothstep(0.3, 0.12, d);
    c *= 1.0 + (ray - 0.47) * 0.44 * reach * look;
    c += vec3(0.12, 0.05, 0.01) * smoothstep(0.52, 0.72, ray) * reach * smoothstep(0.5, 0.8, light) * look;
    // Copper and snow close by take the same light more gently.
    c *= 1.0 + (noise(vec2(uTime * 0.09, even.x * 1.2)) - 0.5) * 0.12 * (1.0 - reach) * look;
  }

  // Snow gathers along the upper edges of what stands near: twigs, railings, roofs.
  float above = nearness(bent - vec2(0.0, 1.6) / uSize) + nearness(bent - vec2(0.7, 3.4) / uSize) + nearness(bent - vec2(-0.7, 3.4) / uSize);
  float edge = smoothstep(0.02, 0.13, d - above / 3.0) * smoothstep(0.24, 0.36, d);
  float settled = smoothstep(0.95 - uWind.w, 1.35 - uWind.w, noise(bent * uSize * 0.09) + 0.2 * noise(bent * uSize * 0.4));
  vec3 fresh = mix(vec3(0.93, 0.86, 0.94), vec3(0.63, 0.55, 0.74), uDark) + vec3(0.35, 0.2, 0.05) * glow;
  // As uneven as painted snow.
  float heap = edge * settled * (0.2 + 0.65 * noise(bent * uSize * 0.7));
  c = mix(c, max(c, fresh), heap * 0.8 * look);
  outColor = vec4(c, 1.0);
}
`;

/** Snow at every distance. Each flake finds its own place from its number and the clock. */
export const SNOW_VERTEX = `
in vec2 aCorner;
uniform vec2 uPane;
uniform vec2 uBox;        // the space the snow fills, a little larger than the window
uniform vec2 uAt;         // where the pane's corner is in the window
uniform float uTime;
uniform float uDrift;     // how far the wind has carried things, in pane pixels
uniform float uMany;      // how many of the flakes are out, 0 to 1
uniform float uGrow;      // flakes are a little larger on a large pane
uniform float uCount;
out vec2 at;
out vec2 place;
flat out vec4 flake;      // nearness, shape, how solid, size in pixels
vec4 rolls(float n) { return fract(sin(vec4(n, n + 71.3, n + 137.9, n + 311.7) * vec4(12.9898, 78.233, 39.425, 93.989)) * 43758.5453); }
void main() {
  float id = float(gl_InstanceID);
  vec4 a = rolls(id * 0.731 + 1.0);
  vec4 b = rolls(id * 1.317 + 5.0);
  float z = 0.05 + 1.1 * pow(a.x, 1.75);
  float fall = mix(13.0, 74.0, pow(z / 1.15, 1.25)) * (0.85 + 0.3 * b.x);
  float swing = uTime * (0.5 + 0.7 * b.y) + b.z * 6.283;
  vec2 p = vec2(a.y * uBox.x - uDrift * (0.3 + 1.15 * z), a.z * uBox.y + fall * uTime);
  p.x += (6.0 + 16.0 * z) * sin(swing) + 5.0 * z * sin(swing * 2.3 + 1.0);
  // It falls in the window rather than in the pane, so it goes its way while the pane grows.
  p = mod(p, uBox) - 60.0 - uAt;
  float size = (0.55 + 3.9 * pow(z / 1.15, 2.4) * (0.7 + 0.6 * b.w)) * uGrow;
  float r = max(size, 0.8);
  float turn = swing * 1.3 + a.w * 6.283;
  at = aCorner * 2.0 - 1.0;
  vec2 d = at * r * 1.5 * vec2(1.0, 0.8 + 0.2 * cos(swing * 1.7));
  p += mat2(cos(turn), sin(turn), -sin(turn), cos(turn)) * d;
  place = p / uPane;
  float out_ = smoothstep(0.0, 0.08, uMany - id / uCount);
  flake = vec4(z, floor(a.w * 7.99), out_ * (0.62 + 0.3 * b.w) * min(1.0, size / 0.8), r);
  gl_Position = vec4(place.x * 2.0 - 1.0, 1.0 - place.y * 2.0, 0.0, 1.0);
}
`;

export const SNOW = `
in vec2 at;
in vec2 place;
flat in vec4 flake;
out vec4 outColor;
uniform sampler2D uPainting;
uniform sampler2D uShapes;
uniform vec4 uView;
uniform float uDark;
${MAPS}
void main() {
  vec2 p = uView.xy + place * uView.zw;
  // Behind what stands nearer than it.
  float before = smoothstep(-0.02, 0.02, flake.x - nearness(p));
  float a;
  if (flake.w > 2.0) a = texture(uShapes, vec2((flake.y + at.x * 0.5 + 0.5) / 8.0, at.y * 0.5 + 0.5)).a;
  else a = smoothstep(1.0, 0.25, length(at));
  a *= flake.z * before;
  if (a < 0.004) discard;
  vec3 around = textureLod(uPainting, p, 6.0).rgb;
  float bright = dot(around, vec3(0.3, 0.59, 0.11));
  // Snow takes the light it falls through: lit in front of dusk, a soft shade against a bright sky.
  vec3 c = mix(mix(vec3(0.97, 0.93, 0.98), vec3(1.0, 0.975, 0.93), bright), vec3(0.74, 0.68, 0.82) + around * 0.35, uDark);
  float lit = glowAt(p) * smoothstep(0.75, 0.35, abs(flake.x - 0.42));
  c += vec3(1.0, 0.5, 0.12) * lit * mix(0.5, 1.7, uDark);
  c = mix(c, c * vec3(1.0, 0.82, 0.55), min(1.0, lit * 1.6));
  a *= mix(1.0, 0.72 + 0.6 * lit, uDark);
  a *= 1.0 - 0.35 * smoothstep(0.6, 0.86, bright) * (1.0 - uDark);
  outColor = vec4(c * a, a);
}
`;

/** Powder, headlights, meteors and birds. `more`: nearness, kind, and how strong; `turn.y`: a tint, or how far wings are up. */
export const SPRITES = `
in vec2 at;
flat in vec4 turn;
flat in vec4 more;
out vec4 outColor;
uniform vec4 uView;
uniform vec2 uPixels;
${MAPS}
void main() {
  vec2 p = uView.xy + vec2(gl_FragCoord.x / uPixels.x, 1.0 - gl_FragCoord.y / uPixels.y) * uView.zw;
  float before = smoothstep(-0.03, 0.01, more.x - nearness(p));
  float r = length(at);
  if (more.y < 0.5) {
    float a = pow(max(0.0, 1.0 - r), 1.4) * more.z * before;
    vec3 c = mix(vec3(0.97, 0.94, 1.0), vec3(0.62, 0.55, 0.74), turn.y) + vec3(0.7, 0.36, 0.1) * glowAt(p) * turn.y;
    outColor = vec4(c * a, a);
  } else if (more.y < 1.5) {
    float a = (pow(max(0.0, 1.0 - r), 3.0) * 0.55 + smoothstep(0.24, 0.08, r)) * more.z * before;
    outColor = vec4(mix(vec3(1.0, 0.93, 0.78), vec3(1.0, 0.2, 0.1), turn.y) * a, 0.0);
  } else if (more.y > 2.5) {
    // A bird from afar: wings bent at the wrist, broad at the shoulder and pointed at the tip, whose
    // ends trail the beat, and a slim body between.
    float out_ = abs(at.x), beat = turn.y;
    float wing = 0.10 - beat * (0.95 * out_ - 0.42 * out_ * out_) - 0.20 * sin(out_ * 2.9);
    float broad = 0.13 * (1.0 - out_ * out_) + 0.01, soft_ = 0.075;
    float a = smoothstep(broad + soft_, broad - soft_, abs(at.y - wing)) * smoothstep(1.0, 0.8, out_);
    a = max(a, smoothstep(1.25, 0.75, length(vec2(at.x / 0.24, (at.y - 0.10) / 0.17)))) * more.z * before;
    outColor = vec4(vec3(0.27, 0.16, 0.24) * a, a);
  } else {
    float along = at.x * 0.5 + 0.5;
    float a = pow(along, 2.2) * smoothstep(1.0, 0.0, abs(at.y) / (0.12 + 0.88 * along)) * more.z;
    a *= airAt(p) + turn.y;
    outColor = vec4(vec3(1.0, 0.96, 0.84) * a, a * 0.3);
  }
}
`;
