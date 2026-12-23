/**
 * How one painting gives way to the next: a bank of mist lies over the join, and under it the next
 * painting comes up along a misty edge. Two scenes seen through each other look like a mistake, so the
 * bank is thick where both could show. Both are strips used as masks, drawn once and small, since mist
 * is soft.
 */

const WIDTH = 512;
const HEIGHT = 256;

/** The next painting's upper edge: clear at the strip's top, solid at its bottom. */
export function mistEdge(): string {
  return strip(mistAt);
}

/** The bank over that edge: clear at the strip's top and bottom, thick between. */
export function mistBank(): string {
  return strip(bankAt);
}

/** Paler places in the bank, so it has depth instead of being one flat color. */
export function mistClouds(): string {
  return strip((x, y) => smooth(cloud(x * 3.2 + 4.1, y * 3.4 + 2.6) * 2.6 - 0.8) * 0.7, 255);
}

function strip(solid: (x: number, y: number) => number, shade = 0): string {
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const brush = canvas.getContext("2d");
  if (!brush) return "";
  const picture = brush.createImageData(WIDTH, HEIGHT);
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const alpha = Math.round(255 * solid(x / WIDTH, y / (HEIGHT - 1)));
      picture.data.set([shade, shade, shade, alpha], (y * WIDTH + x) * 4);
    }
  }
  brush.putImageData(picture, 0, 0);
  return canvas.toDataURL();
}

/** How solid the edge is, 0 to 1, at a place in its strip. It is always clear at the top and solid at the bottom. */
export function mistAt(x: number, y: number): number {
  return smooth((y - 0.5) * 4.2 + 0.5 + drift(x, y) * 0.9 * (1 - Math.abs(2 * y - 1)));
}

/** How thick the bank is, 0 to 1, at a place in its strip. It is always clear at the top and the bottom. */
export function bankAt(x: number, y: number): number {
  const wisps = Math.sin(Math.PI * y);
  const above = smooth(y * 2.9 - 0.05 + drift(x, y) * 1.4 * wisps);
  const below = smooth((1 - y) * 2.9 - 0.05 + drift(x + 0.37, y + 0.8) * 1.1 * wisps);
  return above * below;
}

/** Long banks around 0, warped by a slower field so nothing runs straight. */
function drift(x: number, y: number): number {
  const bend = cloud(x * 3 + 7.3, y * 2.2 + 1.7) - 0.5;
  return cloud(x * 4.5 + bend * 1.6, y * 7 + bend * 2.4 + 11) - 0.5;
}

function cloud(x: number, y: number): number {
  let sum = 0;
  let weight = 0.5;
  for (let octave = 0; octave < 5; octave++) {
    sum += weight * noise(x, y);
    x = x * 2.03 + 17.1;
    y = y * 2.03 + 9.7;
    weight *= 0.5;
  }
  return sum / 0.96875;
}

function noise(x: number, y: number): number {
  const [i, j] = [Math.floor(x), Math.floor(y)];
  const [u, v] = [smooth(x - i), smooth(y - j)];
  const top = grain(i, j) * (1 - u) + grain(i + 1, j) * u;
  const bottom = grain(i, j + 1) * (1 - u) + grain(i + 1, j + 1) * u;
  return top * (1 - v) + bottom * v;
}

function grain(i: number, j: number): number {
  const value = Math.sin(i * 127.1 + j * 311.7) * 43758.5453;
  return value - Math.floor(value);
}

function smooth(value: number): number {
  const t = Math.min(1, Math.max(0, value));
  return t * t * (3 - 2 * t);
}
