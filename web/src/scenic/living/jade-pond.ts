/**
 * Jade Pond: koi, ripples and broken sunlight over a still painting of a lily pond seen from above.
 * A finished quest sends two wide rings out, one on each side of the conversation.
 */
import { type Brush, openBrush, overPaintingScene } from "./brush.js";
import type { SceneRecipe } from "./living-scene.js";

const { PI, cos, sin } = Math;
/** How long the finished-quest rings spread, in seconds. */
const CELEBRATION = 4;

export const JADE_POND: SceneRecipe = {
  overPainting: "center",
  fit: { wide: 1536 / 1152, tall: 896 / 1728, at: [0.5, 0.5] },
  sharpness: 1,
  maxPixels: 1_600_000,
  fps: 20,
  celebration: CELEBRATION,
  async create(canvas, { dark }) {
    return overPaintingScene(openBrush(canvas), (brush, width, height, { time, celebrating }) =>
      drawPond(brush, width, height, time, dark, celebrating),
    );
  },
};

/** Koi turn through the open water between the two beds of lilies. Their
 * spines follow the heading and carry a travelling wave into the forked tail. */
function drawPond(c: Brush, w: number, h: number, time: number, night: boolean, celebrating: number | null) {
  const narrow = w < 780;
  const length = Math.min(150, w * 0.155, h * 0.174);
  // Draw the water first so a bright crest never bisects a passing fish.
  c.save();
  for (let i = 0; i < 4; i++) {
    const phase = (time * 0.115 + i * 0.37) % 1;
    const x = (i % 2 ? 0.86 : 0.12) + 0.035 * sin(i * 7.42 + time * 0.17);
    const y = [0.53, 0.34, 0.72, 0.61][i]!;
    rings(c, x * w, y * h, phase, length * 0.61, 0.43);
  }
  if (celebrating !== null) {
    for (const side of [0.11, 0.89]) rings(c, side * w, 0.5 * h, celebrating / CELEBRATION, length * 1.45, 0.9);
  }
  c.restore();
  for (const [index, offset] of [0.04, PI + 0.12, -0.55, PI - 0.36].entries()) {
    const a = time * (index % 2 ? 0.048 : 0.053) + offset;
    const rx = (narrow ? 0.464 : index > 1 ? 0.354 : 0.394) * w;
    const ry = (index > 1 ? 0.134 : 0.17) * h;
    // A flatter turn on phones keeps a koi in the slim strip beside the cards.
    const bend = narrow ? 2.5 : 1.18;
    const x = w * 0.5 - (rx * Math.tanh(bend * cos(a))) / Math.tanh(bend);
    const dx = (rx * bend * sin(a)) / (Math.cosh(bend * cos(a)) ** 2 * Math.tanh(bend));
    const y = h * 0.51 + ry * sin(a) + 0.068 * h * cos(a);
    const angle = Math.atan2(ry * cos(a) - 0.068 * h * sin(a), dx);
    const size = (length * [1, 0.92, 0.62, 0.58][index]!) / 100;
    c.save();
    c.globalAlpha = index > 1 ? 0.79 : 0.93;
    c.translate(x, y);
    c.rotate(angle + PI);
    c.scale(size, size);
    c.translate(-36, 0);
    fish(c, time * (2.45 + index * 0.19) + index * 3, night, index);
    c.restore();
  }
  // Broken sunlight on the little wavelets. Each reflection grows and dies
  // where it is, so nothing races from one end of the pond to the other.
  c.save();
  c.fillStyle = night ? "#ffdc89" : "#fffbe6";
  for (let i = 1; i < 108; i++) {
    const pulse = Math.max(0, sin(i * 38.7 + time * (0.72 + 0.31 * sin(i)))) ** 4;
    if (pulse < 0.02) continue;
    const x = w * (0.5 + 0.38 * cos(i * 13.46) + 0.04 * sin(i * 451.7));
    const y = h * (0.5 + 0.36 * sin(38.72 * i)) + 3 * cos(i + time);
    c.globalAlpha = pulse * 0.76;
    c.beginPath();
    c.ellipse(x, y, 1.6 + 3 * pulse, 0.9, -0.23, 0, 2 * PI);
    c.fill();
  }
  c.restore();
}

function rings(c: Brush, x: number, y: number, t: number, r: number, strength: number) {
  // The shadow and the glint follow the entire crest. A dark lower
  // semicircle alone vanished against deep water, leaving a stack of arcs.
  for (const lag of [0, 0.095, 0.155]) {
    const age = (t - lag) / (1 - lag);
    if (age <= 0) continue;
    const radius = r * age ** 0.84;
    c.globalAlpha = strength * sin(PI * Math.sqrt(age)) ** 2 * (1 - lag * 3.6);
    for (const shadow of [true, false]) {
      c.beginPath();
      c.ellipse(x, y + (shadow ? 1.4 : 0), radius, radius * 0.88, 0, 0, 2 * PI);
      c.strokeStyle = shadow ? "#082f2d9c" : "#fff7c9";
      c.lineWidth = shadow ? 1.7 : 1.15;
      c.stroke();
    }
  }
}

function fish(c: Brush, t: number, night: boolean, index: number) {
  const wave = (x: number) => 0.00132 * x * x * sin(t - x * 0.058);
  const gold = index === 1 || index === 2;
  const pale = night ? "#ded8b9" : "#fff7db";
  const ink = night ? "#b9431c" : "#cf3915";
  const tip = wave(99);
  const root = wave(72);
  const body = new Path2D();
  body.moveTo(0, 0);
  body.bezierCurveTo(1, 6, 13, 10, 27, 9.5 + wave(27));
  body.bezierCurveTo(45, 9 + wave(45), 57, 4 + wave(57), 73, root + 2.3);
  body.lineTo(73, root - 2.3);
  body.bezierCurveTo(57, wave(57) - 4, 45, wave(45) - 9, 27, wave(27) - 9.5);
  body.bezierCurveTo(13, -10, 1, -6, 0, 0);
  c.save();
  c.translate(3, 5);
  c.fillStyle = "#082f2b58";
  c.fill(body);
  c.restore();
  // Each pair of fins opens against the water and folds back on the return stroke.
  for (const side of [-1, 1]) {
    c.save();
    c.scale(1, side);
    c.translate(21, 7 + side * wave(21));
    c.rotate(0.22 * sin(t - 0.65));
    c.fillStyle = gold ? "#ffcd79cd" : "#f9efcfbd";
    c.beginPath();
    c.moveTo(0, 0);
    c.bezierCurveTo(2, 8, 12, 13, 17, 10);
    c.quadraticCurveTo(15, 3, 6, -2);
    c.fill();
    c.strokeStyle = "#9c742e88";
    c.lineWidth = 0.5;
    for (let k = 0; k < 4; k++) {
      c.beginPath();
      c.moveTo(1 + k, 0);
      c.quadraticCurveTo(5 + k * 2, 7, 10 + k * 2, 10 - k * 0.52);
      c.stroke();
    }
    c.restore();
    c.beginPath();
    c.moveTo(69, root);
    c.bezierCurveTo(79, root + side * 3, 90, tip + side * 10, 101, tip + side * 8);
    c.quadraticCurveTo(94, tip + side * 7, 88, wave(88));
    c.quadraticCurveTo(78, root - side * 2, 69, root);
    c.fillStyle = gold ? "#ffc257da" : "#f5ecd1d9";
    c.fill();
    c.beginPath();
    c.moveTo(72, root);
    c.quadraticCurveTo(85, wave(85) + side * 5, 97, tip + side * 8);
    c.strokeStyle = "#ba783388";
    c.lineWidth = 0.6;
    c.stroke();
  }
  c.save();
  c.clip(body);
  const sheen = c.createLinearGradient(0, -10, 0, 10);
  sheen.addColorStop(0, gold ? "#a75e1b" : "#b49273");
  sheen.addColorStop(0.45, gold ? "#ffcf58" : pale);
  sheen.addColorStop(1, gold ? "#ac4c0f" : "#bcad91");
  c.fillStyle = sheen;
  c.fill(body);
  // Uneven pools of vermilion pigment, with a few dark scales on the smaller Sanke.
  for (const x of [11, 31, 53, 62]) {
    if (gold && x !== 31) continue;
    c.fillStyle = gold ? "#ffe9a1" : ink;
    c.beginPath();
    for (let i = 0; i <= 20; i++) {
      const a = (i * PI) / 10;
      const r = (x < 40 ? 7 : 4) * (1 + 0.19 * cos(i * 2 + x));
      c.lineTo(x + 1.3 * r * cos(a), wave(x) + r * sin(a) + 3 * sin(x + index));
    }
    c.fill();
  }
  for (let k = 1; k < 63; k++) {
    const x = 15 + ((k * 7.382) % 49);
    const y = wave(x) + sin(7 * k) * 7;
    c.fillStyle = index === 3 && k % 4 === 0 ? "#342e2c" : "#fff7d762";
    c.beginPath();
    c.arc(x, y, index === 3 && k % 4 === 0 ? 2 : 0.65, 0, PI * 2);
    c.fill();
  }
  c.restore();
  for (const side of [-1, 1]) {
    c.fillStyle = "#241c16";
    c.beginPath();
    c.arc(8, 5.9 * side, 1.25, 0, PI * 2);
    c.fill();
    c.fillStyle = pale;
    c.fillRect(7.45, 5.9 * side - 0.58, 0.75, 0.75);
  }
  c.beginPath();
  c.moveTo(22, wave(22));
  c.quadraticCurveTo(40, wave(40) - 1, 55, wave(55));
  c.strokeStyle = "#fff9d6ad";
  c.lineWidth = 1.25;
  c.stroke();
}
