/**
 * Starfall behind the conversation: snow over a still painting of an observatory on a ridge, with
 * loose snow blowing across the slopes by day and an aurora and a rare meteor at night. A finished
 * quest brings a brief meteor shower. This is the quiet scene, half still and cheap;
 * `starfall-look.ts` draws the one you get when you look at the scenery.
 */
import { type Brush, openBrush, overPaintingScene } from "./brush.js";
import type { SceneRecipe } from "./living-scene.js";
import { paperOver } from "./paper-over-scene.js";
import { Snowfall, type SnowLook } from "./snowfall.js";
import { STARFALL_LOOK } from "./starfall-look.js";

const { PI, cos, sin } = Math;

export const STARFALL: SceneRecipe = {
  // The observatory stands on the right, clear of the conversation.
  overPainting: "right center",
  fit: { wide: 1440 / 1152, tall: 896 / 1728, at: [1, 0.5] },
  sharpness: 1,
  maxPixels: 1_600_000,
  fps: 15,
  celebration: 4,
  look: STARFALL_LOOK,
  async create(canvas, { dark, seed }) {
    // The aurora is drawn small, then stretched over the sky.
    const aurora = dark ? openBrush(document.createElement("canvas")) : null;
    if (aurora) Object.assign(aurora.canvas, { width: 192, height: 80 });
    const snow = new Snowfall(dark ? NIGHT_SNOW : DAY_SNOW, seed);
    const paper = paperOver(canvas);
    const scene = overPaintingScene(openBrush(canvas), (brush, width, height, { time, dt, celebrating }) => {
      if (aurora) northernLights(brush, width, height, time, aurora);
      else spindrift(brush, width, height, time);
      snow.step(dt * PACE, paper(performance.now() / 1000));
      snow.draw(brush);
      meteors(brush, width, height, time, dark, celebrating);
    });
    return {
      ...scene,
      resize(width, height, scale) {
        scene.resize(width, height, scale);
        const { left, top } = canvas.getBoundingClientRect();
        snow.resize(width, height, left, top);
      },
    };
  },
};

/** The quiet scene's snow comes down slower, so few frames a second still look smooth. */
const PACE = 0.72;

const DAY_SNOW: SnowLook = { sparseness: 4600, most: 260, small: 0.85, large: 2.45, solid: 0.7, rim: true };
const NIGHT_SNOW: SnowLook = { sparseness: 6600, most: 180, small: 0.55, large: 1.7, solid: 0.46, rim: false };

/** A brief shower marks a finished quest. Between showers a lone streak can pass high above the dome
 * once in a while at night. */
function meteors(c: Brush, w: number, h: number, time: number, dark: boolean, celebrating: number | null) {
  if (dark) meteor(c, w, h, (time + 31) % 53, 0.32, 0.08, false);
  if (celebrating === null) return;
  for (const [i, x] of [0.32, 0.99, 0.5, 1.08, 0.23].entries()) {
    meteor(c, w, h, celebrating - i * 0.42, x, 0.02 + i * 0.028, !dark);
  }
}

/** Loose snow blowing across the slopes in overlapping, slowly drifting gusts. */
function spindrift(c: Brush, w: number, h: number, time: number) {
  c.save();
  const mist = c.createRadialGradient(0, 0, 0, 0, 0, 1);
  mist.addColorStop(0, "#fffaf4");
  mist.addColorStop(1, "#e1dff600");
  c.fillStyle = mist;
  for (let i = 0; i < 12; i++) {
    const phase = time * (0.23 + 0.05 * sin(i)) + i * 4.1;
    const x = w * (i % 2 ? 0.85 : 0.15) - 0.16 * w * sin(phase);
    const y = h * (0.39 + 0.095 * Math.floor(i / 2) + 0.022 * cos(phase * 1.6));
    c.save();
    c.translate(x, y);
    c.rotate(i % 2 ? -0.21 : 0.18);
    c.scale(w * 0.21, h * (0.045 + 0.018 * cos(i)));
    c.globalAlpha = 0.19 * cos(phase) ** 2;
    c.fillRect(-1, -1, 2, 2);
    c.restore();
  }
  c.restore();
}

function meteor(c: Brush, w: number, h: number, age: number, x: number, y: number, daylight: boolean) {
  if (age < 0 || age > 1.65) return;
  c.save();
  c.translate(w * (x - age * 0.14), h * (y + age * 0.11));
  c.rotate(-Math.atan2(h * 0.11, w * 0.14));
  c.globalAlpha = sin((PI * age) / 1.65);
  // Against a pale sky, a copper wake makes the white-hot centre legible.
  if (daylight) {
    const halo = c.createRadialGradient(0, 0, 0, 0, 0, 17);
    halo.addColorStop(0, "#fffdda");
    halo.addColorStop(0.3, "#dd7c33ad");
    halo.addColorStop(1, "#ed833500");
    c.fillStyle = halo;
    c.fillRect(-17, -17, 34, 34);
    const wake = c.createLinearGradient(0, 0, 165, 0);
    wake.addColorStop(0, "#a5522d");
    wake.addColorStop(1, "#bd653900");
    c.fillStyle = wake;
    c.beginPath();
    c.moveTo(0, -3.4);
    c.lineTo(165, 0);
    c.lineTo(0, 3.4);
    c.arc(0, 0, 3.4, PI / 2, 1.5 * PI);
    c.fill();
  }
  const light = c.createLinearGradient(0, 0, 145, 0);
  light.addColorStop(0, "#fff7c4");
  light.addColorStop(1, "#ffcb8600");
  c.fillStyle = light;
  c.beginPath();
  c.moveTo(0, -1.15);
  c.lineTo(145, 0);
  c.lineTo(0, 1.15);
  c.fill();
  c.fillStyle = "#fffde5";
  c.beginPath();
  c.arc(0, 0, 2, 0, 2 * PI);
  c.fill();
  c.restore();
}

/** A folded curtain of light. Vary the height and brightness of parallel rays
 * along a travelling lower edge. Leave the stars visible between the folds. */
function northernLights(c: Brush, w: number, h: number, time: number, rays: Brush) {
  // Draw the curtain small and shear the entire image once. Shearing
  // hundreds of tall gradient strips separately dominated software rendering.
  const { width, height } = rays.canvas;
  rays.clearRect(0, 0, width, height);
  const t = time * 0.31;
  const glow = rays.createLinearGradient(0, -1, 0, 0.15);
  glow.addColorStop(0, "#cda3ff00");
  glow.addColorStop(0.44, "#beb5fb42");
  glow.addColorStop(0.8, "#75f2d89a");
  glow.addColorStop(0.89, "#b4ffeac5");
  glow.addColorStop(1, "#95eed900");
  rays.fillStyle = glow;
  for (let x = 0; x < width; x++) {
    const u = x / width;
    const phase = u * 9 + 0.6 * sin(12 * u - t) + t;
    const base = 0.64 + 0.21 * sin(phase) + 0.08 * cos(phase * 2.3 + t * 0.6);
    const ray = 0.82 + 0.16 * cos(phase * 3.2) + 0.035 * sin(82 * u + t);
    rays.globalAlpha =
      (0.32 + 0.18 * sin(phase * 1.7 + t * 0.45)) * (0.89 + 0.08 * cos(phase * 4.23 + t) + 0.03 * sin(x * 1.72 + t));
    rays.setTransform(1, 0, 0, ray * height * 0.8, x, base * height * 0.8);
    rays.fillRect(0, -1, 1, 1.15);
  }
  rays.resetTransform();
  c.save();
  c.transform(1, 0, -0.18, 1, 0, 0);
  c.drawImage(rays.canvas, 0, 0, w + h * 0.06, h * 0.3);
  c.restore();
}
