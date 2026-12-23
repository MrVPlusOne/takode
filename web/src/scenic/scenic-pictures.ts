/** Where each scenic style's pictures are, for the app and for the landing page (`src/site-scenes`). */
import type { ScenicStyle } from "./scenic-styles.js";

/** A bundled scenic image by name. The version in the name lets browsers keep it for good. */
export function scenicAsset(name: string): string {
  return `/scenic/${name}.v${ASSET_VERSIONS[name] ?? 1}.webp`;
}

/** Files repainted since they first shipped; a new version makes browsers fetch the new image. */
const ASSET_VERSIONS: Record<string, number> = {
  "ink-day-thumb": 4,
  "ink-night-thumb": 3,
  "starfall-day": 2,
  "starfall-night": 2,
  "starfall-day-portrait": 2,
  "starfall-night-portrait": 2,
};

/** The painting for a style, day or night, wide or tall. */
export function scenicPainting(style: ScenicStyle, dark: boolean, tall: boolean): string {
  if (style === "ink") return scenicAsset(`ink-${tall ? "tall" : "wide"}-${dark ? "night" : "day"}`);
  return scenicAsset(`${style}-${dark ? "night" : "day"}${tall ? "-portrait" : ""}`);
}
