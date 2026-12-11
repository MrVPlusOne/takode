import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { buildPreviewSheet } from "./takode-visual.js";

/** A flat PNG of the given device-pixel size, like a render captured at device scale 2. */
function png(width: number, height: number, colour: string): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 4, background: colour } })
    .png()
    .toBuffer();
}

describe("buildPreviewSheet", () => {
  it("puts all four renders in one image at their CSS size, phones above desktops", async () => {
    // Renders arrive as phone dark, phone light, desktop dark, desktop light, captured at twice
    // their CSS width. The sheet shows each at its CSS size so text keeps its real size, with
    // 16 px gaps and a 22 px label strip above each row.
    const sheet = await buildPreviewSheet([
      { label: "phone dark", png: await png(796, 600, "#111111"), width: 398 },
      { label: "phone light", png: await png(796, 600, "#eeeeee"), width: 398 },
      { label: "desktop dark", png: await png(1520, 400, "#111111"), width: 760 },
      { label: "desktop light", png: await png(1520, 400, "#eeeeee"), width: 760 },
    ]);
    const meta = await sharp(sheet).metadata();
    // Widest row: two desktops and three gaps. Height: two rows of label + tile + gap, after the top gap.
    expect(meta.width).toBe(16 + 760 + 16 + 760 + 16);
    expect(meta.height).toBe(16 + (22 + 300 + 16) + (22 + 200 + 16));

    // The light phone render sits right of the dark one, below its label strip.
    const { data, info } = await sharp(sheet).raw().toBuffer({ resolveWithObject: true });
    const pixel = (x: number, y: number) => data[(y * info.width + x) * info.channels];
    expect(pixel(16 + 10, 16 + 22 + 10)).toBe(0x11);
    expect(pixel(16 + 398 + 16 + 10, 16 + 22 + 10)).toBe(0xee);
  });
});
