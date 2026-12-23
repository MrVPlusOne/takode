/**
 * The boat on the ink river: a painted hull and a boatman who works his oar, sitting in the water with
 * their broken reflection, a thin wake and, at night, a lantern that lights the bow and the ripples.
 */
import { type GlKit, loadImage, type Program, SPRITE_STRIDE } from "./gl-kit.js";
import type { View } from "./ink-places.js";

export const BOAT_PARTS = () => loadImage("/scenic/ink-boat-parts.v1.webp");

/** The picture reaches this far around the boat, in boat lengths. */
const HALF_WIDTH = 1.05;
const HALF_HEIGHT = 0.42;

const FRAGMENT = `
in vec2 at;
flat in vec4 turn;   // -, how near it is, opacity
flat in vec4 more;
out vec4 outColor;
uniform vec4 uView;
uniform float uCut;
uniform vec2 uPixels;
uniform float uDark;
uniform float uTime;
uniform sampler2D uMaps;
uniform sampler2D uBoat;

// What the low sun behind it leaves of its colours by day.
const vec3 TONE = vec3(0.62, 0.52, 0.42);

float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + 1.0), f.x), f.y);
}
vec4 part(vec4 box, vec2 cell) {
  vec2 inside = step(vec2(0.0), cell) * step(cell, vec2(1.0));
  return texture(uBoat, box.xy + clamp(cell, 0.0, 1.0) * box.zw, -0.5) * inside.x * inside.y;
}

const vec2 LANTERN = vec2(-0.266, 0.158);

/** The boat with its boatman, in boat lengths from the middle of its waterline, y up. Colour times opacity. */
vec4 boatAt(vec2 p) {
  float rock = 0.008 * sin(uTime * 0.9);
  p = vec2(p.x + rock * p.y, p.y - rock * p.x - 0.0025 * sin(uTime * 1.3));
  vec4 hull = part(vec4(0.0117, 0.0184, 0.9766, 0.3451), vec2(p.x + 0.5, (0.203 - p.y) / 0.225));
  // He leans into the oar and back, turning about his feet.
  float lean = 0.05 + 0.085 * sin(uTime * 1.7 - 0.4 * sin(uTime * 1.7));
  vec2 q = p - vec2(0.405, 0.032);
  q = vec2(q.x * cos(lean) - q.y * sin(lean), q.x * sin(lean) + q.y * cos(lean));
  vec4 man = part(vec4(0.0117, 0.3819, 0.5469, 0.5951), vec2(q.x / 0.34 + 0.223, 0.94 - q.y / 0.2356));
  man *= max(smoothstep(0.034, 0.04, p.y), smoothstep(0.49, 0.498, p.x));
  vec4 c = hull * (1.0 - man.a) + man;
  if (uDark > 0.5) {
    float light = dot(c.rgb, vec3(0.3, 0.59, 0.11));
    vec3 moonlit = mix(c.rgb, vec3(light), 0.45) * 0.46;
    // The lantern lights the bow, the table and the mouth of the canopy, and shines through the mats.
    vec2 d = p - LANTERN;
    float glow = exp(-dot(d, d) * 26.0) * 1.15;
    float within = exp(-dot((p - vec2(-0.15, 0.085)) * vec2(1.0, 1.5), (p - vec2(-0.15, 0.085)) * vec2(1.0, 1.5)) * 150.0);
    float burn = 0.94 + 0.06 * sin(uTime * 2.3 + sin(uTime * 1.1) * 2.0);
    c.rgb = moonlit + (c.rgb * vec3(1.35, 0.86, 0.46) * glow + vec3(1.0, 0.62, 0.26) * within * 0.42 * c.a) * burn;
    float silk = 1.0 - smoothstep(0.018, 0.03, length(d * vec2(1.0, 0.85)));
    c.rgb = mix(c.rgb, vec3(1.0, 0.74, 0.4) * c.a * (0.86 + 0.14 * smoothstep(0.02, 0.0, length(d))), silk * 0.94 * burn);
  } else {
    // Ink with a breath of colour, as everything else in the painting.
    c.rgb = mix(vec3(dot(c.rgb, vec3(0.3, 0.59, 0.11))), c.rgb, 0.56) * 0.9 + vec3(0.075, 0.074, 0.07) * c.a;
    // Mats weather unevenly, and the sun behind them leaves a thin line of gold along whatever stands up.
    c.rgb *= TONE * (0.84 + 0.36 * noise(p * vec2(17.0, 30.0) + 4.0));
    vec2 over = p + vec2(-0.004, 0.009);
    float open = 1.0 - part(vec4(0.0117, 0.0184, 0.9766, 0.3451), vec2(over.x + 0.5, (0.203 - over.y) / 0.225)).a;
    c.rgb += vec3(0.62, 0.42, 0.18) * c.a * open * smoothstep(0.03, 0.07, p.y) * (1.0 - man.a);
  }
  return c;
}

void main() {
  vec2 screen = vec2(gl_FragCoord.x, uPixels.y - gl_FragCoord.y) / uPixels;
  vec2 place = uView.xy + screen * uView.zw + vec2(uCut * step(0.5, screen.x), 0.0);
  float near = texture(uMaps, vec2(place.x, clamp(place.y, 0.001, 0.999) * 0.5)).r;
  float shown = turn.z * (1.0 - smoothstep(turn.y - 0.02, turn.y + 0.04, near));
  vec2 p = vec2(at.x * ${HALF_WIDTH.toFixed(2)} + 0.3, -at.y * ${HALF_HEIGHT.toFixed(2)});
  // The waterline gives a little along the hull.
  float line = 0.0035 * sin(p.x * 21.0 + uTime * 1.4) + 0.002 * sin(p.x * 47.0 - uTime * 1.9);
  float under = line - p.y;
  float soft = fwidth(p.y);
  vec4 above = boatAt(p) * smoothstep(-soft, soft, -under);

  // Below the waterline, the same boat upside down, drawn out and broken by the ripples.
  vec4 below = vec4(0.0);
  if (under > -soft) {
    float deep = max(0.0, under);
    float rows = deep * 150.0 / (1.0 + deep * 2.2);
    float swing = (noise(vec2(p.x * 5.0 + 3.0, rows * 0.8 - uTime * 0.9)) - 0.5) * 0.7 + (noise(vec2(p.x * 13.0, rows * 1.9 - uTime * 1.5)) - 0.5) * 0.3;
    vec4 image = boatAt(vec2(p.x + swing * (0.016 + 0.3 * deep), deep * 0.94 + 0.002));
    float broken = smoothstep(0.12 + deep * 1.5, 0.42 + deep * 1.7, noise(vec2(p.x * 3.4 + 9.0, rows * 0.75 - uTime * 0.8)) + 0.22 - deep * 0.2);
    float strength = mix(mix(0.46, 0.6, uDark), 0.0, smoothstep(0.0, 0.24, deep)) * mix(1.0, broken, smoothstep(0.0, 0.07, deep));
    vec3 wash = image.a > 0.01 ? image.rgb / image.a : vec3(0.0);
    // On pale water it is a grey wash; on dark water only its light shows.
    float grey = dot(wash, vec3(0.3, 0.59, 0.11));
    wash = mix(mix(vec3(grey), wash, 0.45) * 0.8 + 0.02, wash * 0.8, uDark);
    below = vec4(wash, 1.0) * image.a * strength;
    // Where the hull meets the water: a dark, soft touch, and a hair of light beneath it.
    float hull = smoothstep(0.5, 0.42, abs(p.x + 0.01));
    float touch = hull * exp(-pow((deep - 0.004) / 0.012, 2.0)) * 0.6;
    below = below * (1.0 - touch) + vec4(mix(vec3(0.13, 0.12, 0.11), vec3(0.03), uDark), 1.0) * touch;
    float gleam = hull * exp(-pow((deep - 0.026) / 0.006, 2.0)) * smoothstep(0.42, 0.75, noise(vec2(p.x * 9.0 + uTime * 0.25, uTime * 0.3)));
    below = below * (1.0 - gleam * 0.5) + vec4(mix(vec3(0.98, 0.84, 0.58), vec3(0.62, 0.61, 0.6), uDark), 1.0) * gleam * 0.5;

    // The wake: thin lines that part from bow and stern, drift outwards and die away behind.
    float wake = 0.0;
    for (int i = 0; i < 4; i++) {
      float from = i < 2 ? -0.44 : 0.4;
      float back = p.x - from;
      float spread = 0.018 + back * (i < 2 ? 0.075 : 0.13) * (1.0 + 0.45 * float(i & 1)) + 0.004 * sin(back * 26.0 - uTime * 2.2 + float(i) * 2.0);
      float thin = 0.0022 + 0.0045 * back;
      float drawn = exp(-pow((deep - spread) / thin, 2.0)) * smoothstep(0.0, 0.12, back) * (1.0 - smoothstep(0.45, i < 2 ? 1.05 : 0.85, back));
      wake = max(wake, drawn * smoothstep(0.25, 0.7, noise(vec2(back * 7.0 - uTime * 0.5, float(i) * 5.0))));
    }
    // Rings where the blade works.
    vec2 blade = vec2(p.x - 0.68, deep * 3.4);
    float far = length(blade);
    for (int i = 0; i < 2; i++) {
      float age = fract(uTime * 0.27 + float(i) * 0.5);
      wake = max(wake, exp(-pow((far - age * 0.17) / 0.008, 2.0)) * (1.0 - age) * smoothstep(0.0, 0.15, age) * 0.9);
    }
    vec3 lines = mix(vec3(0.42, 0.42, 0.41) * TONE, vec3(0.6, 0.6, 0.59), uDark);
    below = below * (1.0 - wake * 0.5) + vec4(lines, 1.0) * wake * 0.5;

    if (uDark > 0.5) {
      // The lantern's light on the water: short bright strokes, one under another, wandering.
      float apart = p.x - LANTERN.x + swing * (0.02 + 0.22 * deep);
      float column = exp(-pow(apart / (0.017 + 0.05 * deep), 2.0)) * smoothstep(0.0, 0.03, deep) * (1.0 - smoothstep(0.1, 0.36, deep));
      column *= mix(0.55, 1.0, smoothstep(0.35, 0.7, noise(vec2(p.x * 6.0, rows * 1.3 - uTime * 1.2))));
      below = below * (1.0 - column * 0.8) + vec4(1.0, 0.68, 0.33, 1.0) * column * 0.8;
      float around = exp(-dot(vec2(apart, deep) * vec2(1.0, 1.4), vec2(apart, deep) * vec2(1.0, 1.4)) * 34.0) * 0.16;
      below += vec4(vec3(1.0, 0.6, 0.26) * around, 0.0);
    }
    below *= smoothstep(-soft, soft, under);
  }
  vec4 c = above + below * (1.0 - above.a);
  if (uDark > 0.5) {
    // Light hanging in the damp air around the lantern.
    vec2 d = p - LANTERN;
    c.rgb += vec3(1.0, 0.62, 0.28) * (exp(-dot(d, d) * 60.0) * 0.16 + exp(-dot(d, d) * 420.0) * 0.16 * smoothstep(0.012, 0.03, length(d))) * step(0.0, p.y + 0.02);
  }
  c *= smoothstep(0.0, 0.08, 1.0 - max(abs(at.x), abs(at.y)));
  outColor = c * shown;
}
`;

export class InkBoat {
  private readonly program: Program;
  private readonly picture: WebGLTexture;
  private readonly values = new Float32Array(SPRITE_STRIDE);

  constructor(
    private readonly kit: GlKit,
    parts: HTMLImageElement,
    private readonly dark: boolean,
  ) {
    this.program = kit.sprites(FRAGMENT);
    const { gl } = kit;
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    this.picture = kit.texture(parts);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  }

  /** Draws it with the middle of its waterline at `x`, `y`, `long` CSS pixels from bow to stern. */
  draw(
    time: number,
    boat: { x: number; y: number; long: number; opacity: number },
    maps: WebGLTexture,
    view: View,
    pane: { width: number; height: number },
  ) {
    if (boat.opacity <= 0.004) return;
    const { kit, program, values } = this;
    const { gl } = kit;
    // Behind the rocks and branches in front, never the fields on the far bank.
    values.set([
      boat.x + 0.3 * boat.long,
      boat.y,
      HALF_WIDTH * boat.long,
      HALF_HEIGHT * boat.long,
      0,
      0.9,
      boat.opacity,
    ]);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    program.use();
    program.sampler("uBoat", 0, this.picture);
    program.sampler("uMaps", 1, maps);
    program.vec4("uView", [view.x, view.y, view.width, view.height]);
    program.float("uCut", view.cut);
    program.vec2("uPane", pane.width, pane.height);
    program.vec2("uPixels", gl.canvas.width, gl.canvas.height);
    program.float("uDark", this.dark ? 1 : 0);
    program.float("uTime", time);
    kit.drawSprites(values, 1);
    gl.disable(gl.BLEND);
  }
}
