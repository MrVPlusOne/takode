/**
 * Starfall: snow over a still painting of an observatory on a ridge, with loose snow blowing across
 * the slopes by day and an aurora and a rare meteor at night. A finished quest brings a brief
 * meteor shower.
 */
import { type Brush, openBrush, overPaintingScene } from "./brush.js";
import type { SceneRecipe } from "./living-scene.js";

const { PI, cos, sin } = Math;

export const STARFALL: SceneRecipe = {
  // The observatory stands on the right, clear of the conversation.
  overPainting: "right center",
  sharpness: 1,
  maxPixels: 1_600_000,
  fps: 20,
  celebration: 4,
  async create(canvas, { dark }) {
    // The aurora is drawn small, then stretched over the sky.
    const aurora = dark ? openBrush(document.createElement("canvas")) : null;
    if (aurora) Object.assign(aurora.canvas, { width: 192, height: 80 });
    return overPaintingScene(openBrush(canvas), (brush, width, height, { time, celebrating }) =>
      drawSky(brush, width, height, time, aurora, celebrating),
    );
  },
};

/** Slow, different wind at each depth. Flakes fade in and out along their
 * paths so none pop into existence at the edge of a sheet. */
function drawSky(c: Brush, w: number, h: number, time: number, aurora: Brush | null, celebrating: number | null) {
  c.save();
  if (aurora) northernLights(c, w, h, time, aurora);
  else spindrift(c, w, h, time);
  const flakes = aurora ? Math.min(280, (w * h) / 4200) : Math.min(440, (w * h) / 2700);
  for (let i = 1; i <= flakes; i++) {
    const depth = 0.5 + 0.5 * sin(i * 17.5);
    const wind = time * (0.19 + depth * 0.12);
    const y = (i * 83.719 + ((9 + depth * 19) * time) / h) % 1;
    const x = ((((i * 39.385 - (time * 6) / w) % 1) + 1) % 1) * w + 16 * sin(i * 4.8 + wind) + 7 * cos(wind * 1.4);
    const r = aurora ? 0.55 + depth ** 3 * 1.7 : 0.85 + depth ** 3 * 2.45;
    c.globalAlpha = ((aurora ? 0.46 : 0.7) + 0.28 * cos(i * 17.59 + wind)) * Math.min(1, 10 * y, 10 * (1 - y));
    // A cool underside keeps the near flakes visible even against sunlit clouds.
    if (!aurora && depth > 0.6) {
      c.fillStyle = "#59476554";
      c.beginPath();
      c.arc(x, y * h + 0.8, r + 0.55, 0, PI * 2);
      c.fill();
    }
    c.fillStyle = "#fffaf2";
    c.beginPath();
    c.arc(x, y * h, r, 0, PI * 2);
    c.fill();
    if (depth > 0.88) {
      c.globalAlpha *= 0.24;
      c.beginPath();
      c.arc(x, y * h, r * 1.8, 0, PI * 2);
      c.fill();
    }
  }
  // A brief meteor shower marks a finished quest. Between showers a lone
  // streak can pass high above the dome once in a while.
  if (aurora) meteor(c, w, h, (time + 31) % 53, 0.32, 0.08, false);
  if (celebrating !== null) {
    for (const [i, x] of [0.32, 0.99, 0.5, 1.08, 0.23].entries()) {
      meteor(c, w, h, celebrating - i * 0.42, x, 0.02 + i * 0.028, !aurora);
    }
  }
  c.restore();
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
