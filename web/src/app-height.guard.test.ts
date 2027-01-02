/**
 * Guard: heights that are a share of the screen come from `--app-height` (`max-h-app-60`, or
 * `var(--app-height)` in calc()), never from `vh`, `dvh` or Tailwind's `h-screen`.
 *
 * On an iPhone that was turned, those units miss the keyboard, so a sheet sized with them goes past
 * the top of the screen while the user types in it. Scripts may ask `innerHeight` and `visualViewport`
 * as usual: `utils/app-viewport.ts` corrects what they answer.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Where the app's height is set, and pages that are not the app. */
const ALLOWED = [/^app-height\.css$/, /^utils\/app-viewport\.ts$/, /^site-/, /^components\/playground\//, /\.test[.-]/];
const SCREEN_HEIGHT = /(?<![\w.])\d+(?:\.\d+)?[dsl]?vh\b|\b(?:min-|max-)?h-(?:screen|[dsl]vh)\b/;

describe("heights that are a share of the screen", () => {
  it("come from the app's own height, not from viewport units", () => {
    const violations = readdirSync(__dirname, { recursive: true, encoding: "utf8" })
      .filter((path) => /\.(tsx?|css)$/.test(path) && !ALLOWED.some((allowed) => allowed.test(path)))
      .flatMap((path) =>
        readFileSync(join(__dirname, path), "utf8")
          .split("\n")
          .flatMap((line, index) => (SCREEN_HEIGHT.test(line) ? [`${path}:${index + 1} ${line.trim()}`] : [])),
      );
    expect(violations, "Use h-app-N, min-h-app-N, max-h-app-N or var(--app-height)").toEqual([]);
  });

  it("recognizes viewport units in classes and styles", () => {
    for (const bad of ["max-h-[60dvh]", "h-[calc(100vh-2rem)]", "height: 100dvh;", "min-h-screen"]) {
      expect(SCREEN_HEIGHT.test(bad)).toBe(true);
    }
    for (const fine of ["max-h-app-60", "calc(var(--app-height) - 2rem)", "max-w-[90vw]", "on screen"]) {
      expect(SCREEN_HEIGHT.test(fine)).toBe(false);
    }
  });
});
