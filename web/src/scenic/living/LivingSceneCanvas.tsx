import { useEffect, useRef } from "react";
import { type SceneRecipe, startLivingScene } from "./living-scene.js";

/**
 * A living scene on a canvas filling its parent. `onUnavailable` reports when it cannot run, and
 * whether trying again later may work.
 */
export function LivingSceneCanvas({
  recipe,
  dark,
  motion,
  onFirstFrame,
  onUnavailable,
}: {
  recipe: SceneRecipe;
  dark: boolean;
  motion: boolean;
  onFirstFrame?: () => void;
  onUnavailable: (retry: boolean) => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    return startLivingScene(canvas, recipe, { dark, motion, onFirstFrame, onFail: onUnavailable });
  }, [recipe, dark, motion, onFirstFrame, onUnavailable]);
  return <canvas ref={ref} data-testid="scenic-living-scene" className="absolute inset-0 h-full w-full" />;
}
