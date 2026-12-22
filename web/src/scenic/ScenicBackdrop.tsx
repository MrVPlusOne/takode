/**
 * The painted scene behind the conversation. Each style is a living scene on a canvas; Ink & Paper
 * has its own runner, and the others share one (`living/`). Rainy Window and Ink & Paper fill the
 * pane themselves; Jade Pond and Starfall draw what moves over their still painting. Where a scene
 * cannot run, its still painting shows. The side panels show the same painting, faded.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useStore } from "../store.js";
import { InkAliveCanvas } from "./ink-alive/InkAliveCanvas.js";
import { startInkMotion } from "./ink-motion.js";
import { JADE_POND } from "./living/jade-pond.js";
import { LivingSceneCanvas } from "./living/LivingSceneCanvas.js";
import type { SceneRecipe } from "./living/living-scene.js";
import { RAIN_WINDOW } from "./living/rain-window.js";
import { STARFALL } from "./living/starfall.js";
import { SCENIC_REVEAL_EVENT, type ScenicStyle, scenicMotionAllowed, useScenicStyle } from "./scenic-styles.js";

/** A bundled scenic image by name. The version in the name lets browsers keep it for good. */
export function scenicAsset(name: string): string {
  return `/scenic/${name}.v${ASSET_VERSIONS[name] ?? 1}.webp`;
}

/** Files repainted since they first shipped; a new version makes browsers fetch the new image. */
const ASSET_VERSIONS: Record<string, number> = { "ink-day-thumb": 3, "ink-night-thumb": 2 };

/** The scenes run by the shared runner; Ink & Paper has its own. */
const LIVING_SCENES: Record<Exclude<ScenicStyle, "ink">, SceneRecipe> = {
  rain: RAIN_WINDOW,
  pond: JADE_POND,
  starfall: STARFALL,
};

/** The painting for a style, day or night, wide or tall. */
export function scenicPainting(style: ScenicStyle, dark: boolean, tall: boolean): string {
  return scenicAsset(`${style}-${dark ? "night" : "day"}${tall ? "-portrait" : ""}`);
}

/** Lays the active painting, faded, under the sessions panel and the side column. */
export function ScenicPanels() {
  const style = useScenicStyle();
  const dark = useStore((state) => state.darkMode);
  useEffect(() => {
    if (!style) return;
    const root = document.documentElement.style;
    // The panels are tall and narrow. Rainy Window never loads its still painting otherwise, so it
    // takes the tall one; the others reuse the wide one that the pane usually has already.
    const tall = style === "rain";
    root.setProperty("--scenic-plate", `url("${scenicPainting(style, dark, tall)}")`);
    return () => {
      root.removeProperty("--scenic-plate");
    };
  }, [style, dark]);
  return null;
}

/**
 * The painted scene behind the conversation. The app shell mounts one for every conversation, so
 * switching session keeps it, and Ink & Paper's living scene, running.
 */
export function ScenicBackdrop() {
  const style = useScenicStyle();
  const dark = useStore((state) => state.darkMode);
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setSize({ width: element.clientWidth, height: element.clientHeight }));
    observer.observe(element);
    return () => observer.disconnect();
  }, [style]);
  // New answers arrive like ink soaking into paper.
  useEffect(() => {
    const pane = ref.current?.parentElement;
    if (!style || !pane) return;
    return startInkMotion(pane);
  }, [style]);
  const living = useLivingScene(style);
  if (!style) return null;
  const recipe = style === "ink" ? null : LIVING_SCENES[style];
  const alive = !living.failed;
  const motion = scenicMotionAllowed();
  // Panes taller than wide (phones, narrow windows) get the tall painting, composed for them.
  const tall = size.height > size.width * 1.15;
  const painting = `url("${scenicPainting(style, dark, tall)}")`;
  // No z-index: the backdrop paints first among the pane's positioned children, and the feed's
  // `relative` layout after it paints on top. A z-index here would need an isolated (stacking
  // context) pane, which traps the menus inside it under the content around it.
  return (
    <div
      ref={ref}
      aria-hidden="true"
      data-testid="scenic-backdrop"
      data-scenic-style={style}
      className="pointer-events-none absolute inset-0 overflow-hidden"
    >
      {recipe?.overPainting && size.width > 0 && (
        <div
          data-testid="scenic-painting"
          className="absolute inset-0 bg-cover"
          style={{ backgroundImage: painting, backgroundPosition: recipe.overPainting }}
        />
      )}
      {alive && recipe && (
        <LivingSceneCanvas
          key={`${style}-${living.attempt}`}
          recipe={recipe}
          dark={dark}
          motion={motion}
          onUnavailable={living.onUnavailable}
        />
      )}
      {alive && !recipe && (
        <InkAliveCanvas key={living.attempt} dark={dark} motion={motion} onUnavailable={living.onUnavailable} />
      )}
      {!alive && !recipe?.overPainting && (
        <div className="absolute inset-0">
          <div
            data-testid="scenic-painting"
            className="absolute inset-[-3%]"
            style={{
              backgroundImage: painting,
              backgroundSize: "cover",
              backgroundPosition: "center bottom",
              transformOrigin: "50% 100%",
              animation: motion ? "scenic-camera 90s ease-in-out infinite alternate" : undefined,
            }}
          />
        </div>
      )}
      {style === "ink" && !alive && (
        <div className="absolute inset-0">
          <div
            data-testid="scenic-drift"
            className="absolute left-[-15%] right-[-15%]"
            style={{
              bottom: 0,
              height: "58%",
              backgroundImage: `url("${scenicAsset("ink-mist")}")`,
              backgroundSize: "100% 100%",
              opacity: dark ? 0.5 : 0.6,
              maskImage: "linear-gradient(transparent, black 45%)",
              animation: motion ? "scenic-float 140s ease-in-out infinite alternate" : undefined,
            }}
          />
        </div>
      )}
      {style === "ink" && <Veil width={size.width} strength={alive ? (dark ? 0 : 0.4) : 1} />}
    </div>
  );
}

/** First wait before starting the living scene again after a failure that may pass; it doubles each time. */
const RETRY_MS = 5_000;
const MAX_RETRY_MS = 5 * 60_000;

/**
 * Whether the living scene has failed, and which attempt is running. A failure that may pass
 * (on a Mac a WebGL context is lost after sleep or a GPU reset, and a layer fails to load while
 * the server restarts) starts it again on a fresh canvas: after a wait that doubles with each
 * failure, up to five minutes, or at once when the tab is shown again or the network comes back.
 * Without it one such moment left the still painting until the tab was reloaded.
 */
function useLivingScene(style: ScenicStyle | null) {
  const [state, setState] = useState({
    failure: null as { style: ScenicStyle | null; retry: boolean } | null,
    attempt: 0,
  });
  const onUnavailable = useCallback(
    (retry: boolean) => setState((current) => ({ ...current, failure: { style, retry } })),
    [style],
  );
  // A failure counts only for its own style: another one needs other things from the browser.
  const failed = state.failure?.style === style;
  const retry = failed && state.failure!.retry;
  const { attempt } = state;
  useEffect(() => {
    if (!failed || !retry) return;
    const again = () => setState((current) => ({ failure: null, attempt: current.attempt + 1 }));
    const timer = window.setTimeout(again, Math.min(RETRY_MS * 2 ** attempt, MAX_RETRY_MS));
    const shown = () => {
      if (!document.hidden) again();
    };
    document.addEventListener("visibilitychange", shown);
    window.addEventListener("online", again);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", shown);
      window.removeEventListener("online", again);
    };
  }, [failed, retry, attempt]);
  return { failed, attempt, onUnavailable };
}

/**
 * Keeps the text readable: a soft band of the page colour where the conversation column sits,
 * thinner at the top and bottom so the sky and the land stay vivid there. Narrow panes get it
 * across their whole width.
 */
function Veil({ width, strength }: { width: number; strength: number }) {
  const ref = useRef<HTMLDivElement>(null);
  // While a quest-finishing fanfare plays, the veil lifts and the whole painting shows.
  useEffect(() => {
    const reveal = () => {
      const base = Number(ref.current?.style.opacity || 1);
      ref.current?.animate?.(
        [{ opacity: base }, { opacity: 0.12, offset: 0.2 }, { opacity: 0.12, offset: 0.75 }, { opacity: base }],
        { duration: 3600, easing: "ease-in-out" },
      );
    };
    window.addEventListener(SCENIC_REVEAL_EVENT, reveal);
    return () => window.removeEventListener(SCENIC_REVEAL_EVENT, reveal);
  }, []);
  const half = Math.min(width / 2, 430);
  const feather = 120;
  const background =
    width < 760
      ? "var(--scenic-veil)"
      : `linear-gradient(90deg, transparent calc(50% - ${half + feather}px), var(--scenic-veil) calc(50% - ${half}px), var(--scenic-veil) calc(50% + ${half}px), transparent calc(50% + ${half + feather}px))`;
  return (
    <div
      ref={ref}
      data-testid="scenic-veil"
      className="absolute inset-0"
      style={{
        background,
        opacity: strength,
        maskImage:
          // Stops stay in order on short panes too, so the veil never shows a hard edge.
          "linear-gradient(to bottom, rgba(0,0,0,0.3) 0px, rgba(0,0,0,0.92) min(190px, 25%), black 50%, rgba(0,0,0,0.94) max(calc(100% - 200px), 75%), rgba(0,0,0,0.55) 100%)",
      }}
    />
  );
}
