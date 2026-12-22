/** The 2D canvas pieces shared by the scenes that draw what moves over a still painting. */
import { type LivingScene, type SceneFrame, SceneUnsupportedError } from "./living-scene.js";

export type Brush = CanvasRenderingContext2D;

export function openBrush(canvas: HTMLCanvasElement): Brush {
  const brush = canvas.getContext("2d");
  if (!brush) throw new SceneUnsupportedError("this browser has no 2D canvas");
  return brush;
}

/** A scene whose `paint` draws each frame on a clear canvas, in CSS pixels. */
export function overPaintingScene(
  brush: Brush,
  paint: (brush: Brush, width: number, height: number, frame: SceneFrame) => void,
): LivingScene {
  let pane = { width: 1, height: 1 };
  return {
    resize(width, height, scale) {
      pane = { width, height };
      brush.setTransform(scale, 0, 0, scale, 0, 0);
    },
    draw(frame) {
      brush.clearRect(0, 0, pane.width, pane.height);
      paint(brush, pane.width, pane.height, frame);
    },
    dispose() {},
  };
}
