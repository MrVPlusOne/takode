/**
 * The painted scene behind the conversation. Each style is a living scene on a canvas, all run by one
 * runner (`living/`). Rainy Window and Ink & Paper fill the pane themselves; Jade Pond and Starfall
 * draw what moves over their still painting. Where a scene cannot run, its still painting shows. The
 * side panels show the same painting, faded.
 */
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useStore } from "../store.js";
import { startInkMotion } from "./ink-motion.js";
import { INK_LANDSCAPE } from "./living/ink-landscape.js";
import { JADE_POND } from "./living/jade-pond.js";
import { LivingSceneCanvas } from "./living/LivingSceneCanvas.js";
import type { SceneRecipe } from "./living/living-scene.js";
import { RAIN_WINDOW } from "./living/rain-window.js";
import { STARFALL } from "./living/starfall.js";
import { noteSceneOnScreen, useLookingAtScene } from "./scene-look.js";
import {
  SCENIC_REVEAL_EVENT,
  type ScenicStyle,
  scenicMotionAllowed,
  useScenicStyle,
  windowIsTall,
} from "./scenic-styles.js";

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

/** Each style's scene. */
const LIVING_SCENES: Record<ScenicStyle, SceneRecipe> = {
  ink: INK_LANDSCAPE,
  rain: RAIN_WINDOW,
  pond: JADE_POND,
  starfall: STARFALL,
};

/** The painting for a style, day or night, wide or tall. */
export function scenicPainting(style: ScenicStyle, dark: boolean, tall: boolean): string {
  if (style === "ink") return scenicAsset(`ink-${tall ? "tall" : "wide"}-${dark ? "night" : "day"}`);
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
    const tall = style === "rain" || style === "ink";
    root.setProperty("--scenic-plate", `url("${scenicPainting(style, dark, tall)}")`);
    return () => {
      root.removeProperty("--scenic-plate");
    };
  }, [style, dark]);
  return null;
}

/**
 * The painted scene behind the conversation. The app shell mounts one for every conversation, so
 * switching session keeps it, and its living scene, running.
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
  useEffect(() => (style ? noteSceneOnScreen() : undefined), [style]);
  const living = useLivingScene(style);
  const recipe = style ? LIVING_SCENES[style] : undefined;
  const lookingNow = useLookingAtScene();
  const tall = windowIsTall();
  const full = useFullWindow(
    ref,
    style !== null,
    recipe?.fit && { ...recipe.fit, aspect: tall ? recipe.fit.tall : recipe.fit.wide },
  );
  const [fullScene, setFullScene] = useState<"none" | "loading" | "shown">("none");
  useEffect(() => setFullScene(full && recipe?.look ? "loading" : "none"), [full, recipe]);
  const showFullScene = useCallback(() => setFullScene("shown"), []);
  if (!style) return null;
  const alive = !living.failed;
  const motion = scenicMotionAllowed();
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
      {/* The scene made for looking, over the quiet one, once its first frame is there. */}
      {alive && fullScene !== "none" && recipe?.look && (
        <div
          className="absolute inset-0"
          // Both show the same painting when they change places: this one starts as the everyday scene
          // left it, and on the way back it has settled there again (SETTLE_SECONDS) before it goes.
          style={{
            opacity: fullScene === "shown" && lookingNow ? 1 : 0,
            transition: lookingNow ? "opacity 900ms ease-in-out" : "opacity 600ms ease-in-out 300ms",
          }}
        >
          <LivingSceneCanvas
            recipe={recipe.look}
            dark={dark}
            motion={motion}
            onFirstFrame={showFullScene}
            onUnavailable={noFullScene}
          />
        </div>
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
      {style === "ink" && <Veil width={size.width} strength={alive ? 0 : 1} />}
    </div>
  );
}

/** Where the scene made for looking cannot run, the quiet one shows; the look works all the same. */
function noFullScene() {
  console.warn("[scenic] the scene made for looking is unavailable; the everyday one stays");
}

/**
 * How long the scene takes to grow from its pane to the whole window, and back. It moves behind
 * Takode's panels, which hide its edge: they leave once it has filled the window, and are back
 * before it sets off again (`scene-look.css`).
 */
const GROW_MS = 750;
const SHRINK_MS = 750;
const PANELS_BACK_MS = 140;
/** Slow to start and to stop, like a camera. */
const GLIDE = "cubic-bezier(0.45, 0, 0.2, 1)";

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Width over height of the painting, and where it lies in its box, from 0 (left, top) to 1. */
interface Painting {
  aspect: number;
  at: readonly [x: number, y: number];
}

const px = ({ left, top, width, height }: Box) => ({
  left: `${left}px`,
  top: `${top}px`,
  width: `${width}px`,
  height: `${height}px`,
});

/**
 * The steps from one box to another that move the painting in it along a straight line. A painting
 * covers its box and loses what is too much, at its sides in a narrow one, above and below in a wide one.
 * Going straight from one to the other it would first drift one way and then the other, so halfway the
 * box takes in all of it, behind the panels and past the window's edge.
 */
export function glide(from: Box, to: Box, { aspect, at: [x, y] }: Painting): Box[] {
  const whole = (box: Box): Box => {
    const width = Math.max(box.width, box.height * aspect);
    const height = width / aspect;
    return { left: box.left + (box.width - width) * x, top: box.top + (box.height - height) * y, width, height };
  };
  const losesSides = (box: Box) => box.width < box.height * aspect;
  if (losesSides(from) === losesSides(to)) return [from, to];
  const [a, b] = [whole(from), whole(to)];
  const between = (side: keyof Box) => (a[side] + b[side]) / 2;
  return [from, { left: between("left"), top: between("top"), width: between("width"), height: between("height") }, to];
}

/**
 * Grows the backdrop to the whole window while you look at the scenery and back to its pane after,
 * one box all the way, so its canvas keeps running. True from the look's start until it is back.
 */
function useFullWindow(ref: RefObject<HTMLDivElement | null>, shown: boolean, lies: Painting | undefined): boolean {
  const looking = useLookingAtScene();
  const [full, setFull] = useState(false);
  if (looking && !full) setFull(true);
  const painting = useRef(lies);
  painting.current = lies;
  /** Ends whatever is still under way. */
  const stop = useRef(() => {});
  useLayoutEffect(() => {
    const scene = ref.current;
    const pane = scene?.parentElement;
    const app = scene?.closest<HTMLElement>("[data-scene-holder]:not([data-scene-holder] *)");
    if (!full) return;
    if (!shown || !scene || !pane || !app) {
      if (!looking) setFull(false);
      return;
    }
    const inApp = (element: Element): Box => {
      const zoom = app.getBoundingClientRect().width / app.offsetWidth || 1;
      const from = app.getBoundingClientRect();
      const at = element.getBoundingClientRect();
      return {
        left: (at.left - from.left) / zoom,
        top: (at.top - from.top) / zoom,
        width: at.width / zoom,
        height: at.height / zoom,
      };
    };
    const from = inApp(scene);
    const to = looking ? { left: 0, top: 0, width: app.offsetWidth, height: app.offsetHeight } : inApp(pane);
    stop.current();
    delete app.dataset.sceneFills;
    Object.assign(scene.style, { position: "fixed", inset: "auto", ...px(from) });
    scene.dataset.sceneFull = "";
    /** Puts the box where it stays: over the window, or back in its pane. */
    const land = () =>
      Object.assign(scene.style, {
        position: looking ? "fixed" : "",
        inset: looking ? "0" : "",
        width: "",
        height: "",
      });
    const done = () => {
      stop.current = () => {};
      if (looking) return;
      delete scene.dataset.sceneFull;
      setFull(false);
    };
    // From here the panels leave once the scene has had time to fill the window; they come back by themselves.
    if (looking) app.dataset.sceneFills = "";
    if (!scenicMotionAllowed()) {
      land();
      return done();
    }
    const steps = painting.current ? glide(from, to, painting.current) : [from, to];
    const move = scene.animate(steps.map(px), {
      duration: looking ? GROW_MS : SHRINK_MS,
      delay: looking ? 0 : PANELS_BACK_MS,
      easing: GLIDE,
      fill: "both",
    });
    stop.current = () => move.cancel();
    move.onfinish = () => {
      land();
      move.cancel();
      done();
    };
  }, [ref, shown, looking, full]);
  return full;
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
