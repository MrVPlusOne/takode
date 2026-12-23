/**
 * Runs a living scene on a canvas: sizes it, keeps its clock and draws its frames.
 * - The clock slows while you type, scroll or a reply arrives, and picks up again once you pause.
 * - Frames are scheduled with a timer at the scene's own rate rather than on every animation frame,
 *   which would wake the page at the display's rate (120 times a second on ProMotion screens). They
 *   slow down while another window is in front and stop while the page is hidden.
 * - A GPU that cannot keep up would stall the page itself, so a scene whose frames run long steps
 *   down to fewer pixels and frames, and stays there.
 * - While you look at the scenery (`scene-look.ts`) nothing is held back: every screen refresh up to
 *   60 a second, the screen's own sharpness, and no slowing down. Back behind the conversation the
 *   scene settles into its quiet level again.
 * With reduced motion a single still frame is drawn.
 */
import { useStore } from "../../store.js";
import { lookingAtScene, onSceneLookChange, SceneLookEase } from "../scene-look.js";
import { SCENIC_REVEAL_EVENT } from "../scenic-styles.js";

export interface SceneFrame {
  /** Seconds on the scene clock, which slows while you work, and since the last frame on it. */
  time: number;
  dt: number;
  /** Whether you are typing, scrolling or reading a new reply right now. */
  busy: boolean;
  /** Real seconds since the latest quest finished; null when none did lately. */
  celebrating: number | null;
  /** How alive the scene is: 0 behind the conversation, 1 while you look at it alone; eased. */
  look: number;
}

export interface LivingScene {
  /** The pane in CSS pixels, and canvas pixels per CSS pixel. */
  resize(width: number, height: number, scale: number): void;
  draw(frame: SceneFrame): void;
  dispose(): void;
}

/** Thrown when a scene cannot run in this browser at all, so trying again would not help. */
export class SceneUnsupportedError extends Error {}

export interface SceneRecipe {
  /**
   * Loads what the scene needs and builds it. Rejects when that fails, with a
   * `SceneUnsupportedError` where it can never work.
   */
  create(canvas: HTMLCanvasElement, options: { dark: boolean; seed: number }): Promise<LivingScene>;
  /**
   * Set for a scene that draws only what moves, over its still painting: where the painting sits in
   * the pane, as a CSS `background-position`. Other scenes fill the pane themselves.
   */
  overPainting?: string;
  /**
   * How its paintings cover the pane: width over height of the wide and the tall one, and where they
   * lie in it, from 0 (left, top) to 1. Left out by a scene that fits its painting in another way.
   */
  fit?: { wide: number; tall: number; at: readonly [x: number, y: number] };
  /** Most canvas pixels per CSS pixel, and in all. */
  sharpness: number;
  maxPixels?: number;
  fps: number;
  /** How long its celebration of a finished quest lasts, in seconds. */
  celebration: number;
  /**
   * What draws the scene while you look at it, over this one, when that is a scene of its own. Without
   * it, this one goes on, freed from its limits.
   */
  look?: SceneRecipe;
}

/** How long the scene stays hushed after each kind of activity, in seconds. */
const HUSH = { typing: 6, scrolling: 4, message: 12 };
const HUSHED_RATE = 0.55;
/** Frames a second while another window is in front. */
const UNFOCUSED_FPS = 6;
/** What a scene without one made for looking may do while you look at it. */
const LOOKED_AT = { sharpness: 2, maxPixels: 9_000_000, fps: 60 };

/** The scene clock: real time, slowed while the person works. */
export class SceneClock {
  private hushedUntil = Number.NEGATIVE_INFINITY;
  private last: number | null = null;
  private rate = 1;
  time = 0;

  noteActivity(kind: keyof typeof HUSH, now: number) {
    this.hushedUntil = Math.max(this.hushedUntil, now + HUSH[kind]);
  }

  /** Advances to `now` (real seconds). A hidden tab or a stall resumes where it left off. */
  update(now: number): { time: number; dt: number; busy: boolean } {
    const elapsed = this.last === null ? 0 : Math.min(0.25, Math.max(0, now - this.last));
    this.last = now;
    const busy = now < this.hushedUntil && !lookingAtScene();
    // Hush within about a second; wake gently over a few.
    this.rate += ((busy ? HUSHED_RATE : 1) - this.rate) * Math.min(1, elapsed * (busy ? 2.5 : 0.5));
    const dt = elapsed * this.rate;
    this.time += dt;
    return { time: this.time, dt, busy };
  }
}

/**
 * Starts `recipe` on `canvas` and returns a stop function. `onFail` reports that it cannot run, and
 * whether trying again later may work (a lost context, an image that did not load) or not.
 */
export function startLivingScene(
  canvas: HTMLCanvasElement,
  recipe: SceneRecipe,
  options: { dark: boolean; motion: boolean; onFirstFrame?: () => void; onFail: (retry: boolean) => void },
): () => void {
  // Looked at, a scene without one made for looking goes on by itself, freed from its limits.
  const freed = () => lookingAtScene() && !recipe.look;
  const limits = () => (freed() ? { ...recipe, ...LOOKED_AT } : recipe);
  const levels = () => [
    { scale: 1, fps: limits().fps },
    { scale: 0.75, fps: limits().fps },
    { scale: 0.5, fps: freed() ? limits().fps / 2 : 15 },
    { scale: 0.5, fps: 8 },
  ];
  // What the GPU manages is found out for each of the two on its own.
  const level = { quiet: 0, looked: 0 };
  const which = () => (freed() ? "looked" : "quiet");
  const current = () => levels()[level[which()]]!;
  let strain = 0;
  let stopped = false;
  let scene: LivingScene | null = null;
  let celebratedAt = Number.NEGATIVE_INFINITY;
  const clock = new SceneClock();
  const ease = new SceneLookEase();
  const now = () => performance.now() / 1000;

  const resize = () => {
    const { width, height } = canvas.getBoundingClientRect();
    const { sharpness, maxPixels = Number.POSITIVE_INFINITY } = limits();
    const affordable = Math.sqrt(maxPixels / Math.max(1, width * height));
    const scale = Math.min(sharpness, window.devicePixelRatio || 1, affordable) * current().scale;
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    scene?.resize(Math.max(1, width), Math.max(1, height), scale);
  };
  const draw = () => {
    if (!scene || stopped) return;
    const at = now();
    const since = at - celebratedAt;
    scene.draw({
      ...clock.update(at),
      celebrating: since < recipe.celebration ? since : null,
      look: options.motion ? ease.update(at) : Number(lookingAtScene()),
    });
  };

  let timer = 0;
  let frame = 0;
  let last = 0;
  const schedule = () => {
    const { fps } = current();
    // Too fast for a timer: every refresh, and `loop` passes over the ones that come early.
    if (fps > 30) {
      frame = requestAnimationFrame(loop);
      return;
    }
    const celebrating = now() - celebratedAt < recipe.celebration;
    const rate = document.hasFocus() || celebrating ? fps : Math.min(UNFOCUSED_FPS, fps);
    // A little early: the frame then lands on the screen refresh it is due at. Waiting the whole time
    // just misses that refresh, which turns 20 frames a second into 15 on a 60 Hz screen.
    timer = window.setTimeout(
      () => {
        frame = requestAnimationFrame(loop);
      },
      1000 / rate - 6,
    );
  };
  const loop = (stamp: number) => {
    schedule();
    if (document.hidden) return;
    const { fps } = current();
    if (fps > 30 && stamp - last < 1000 / fps - 3) return;
    const late = last > 0 && document.hasFocus() && stamp - last > 3000 / fps;
    last = stamp;
    const begin = performance.now();
    draw();
    // Drawing that blocks the page, or frames arriving far apart, means the GPU is behind.
    strain = performance.now() - begin > 12 || late ? strain + 1 : Math.max(0, strain - 1);
    if (strain > 20 && level[which()] < levels().length - 1) {
      level[which()] += 1;
      strain = 0;
      // Resizing empties the canvas, which would flash black until the next frame.
      refit();
    }
  };

  recipe
    .create(canvas, { dark: options.dark, seed: Math.floor(Math.random() * 2 ** 31) })
    .then((created) => {
      if (stopped) return created.dispose();
      scene = created;
      resize();
      draw();
      options.onFirstFrame?.();
      if (options.motion) schedule();
    })
    .catch((error) => {
      console.warn("[scenic] living scene failed to start:", error);
      if (!stopped) options.onFail(!(error instanceof SceneUnsupportedError));
    });

  const refit = () => {
    resize();
    draw();
  };
  const observer = new ResizeObserver(refit);
  observer.observe(canvas);
  const unlook = onSceneLookChange(() => {
    refit();
    if (!scene || !options.motion) return;
    window.clearTimeout(timer);
    cancelAnimationFrame(frame);
    last = 0;
    schedule();
  });
  const lost = (event: Event) => {
    event.preventDefault();
    console.warn("[scenic] living scene lost its WebGL context");
    if (!stopped) options.onFail(true);
  };
  const typing = () => clock.noteActivity("typing", now());
  const scrolling = () => clock.noteActivity("scrolling", now());
  const celebrate = () => {
    celebratedAt = now();
  };
  const passive = { capture: true, passive: true };
  canvas.addEventListener("webglcontextlost", lost);
  window.addEventListener("keydown", typing, passive);
  window.addEventListener("wheel", scrolling, passive);
  window.addEventListener("touchmove", scrolling, passive);
  window.addEventListener(SCENIC_REVEAL_EVENT, celebrate);
  const unsubscribe = useStore.subscribe((state, previous) => {
    if (state.messages !== previous.messages) clock.noteActivity("message", now());
  });

  return () => {
    stopped = true;
    window.clearTimeout(timer);
    cancelAnimationFrame(frame);
    observer.disconnect();
    unlook();
    unsubscribe();
    canvas.removeEventListener("webglcontextlost", lost);
    window.removeEventListener("keydown", typing, { capture: true });
    window.removeEventListener("wheel", scrolling, { capture: true });
    window.removeEventListener("touchmove", scrolling, { capture: true });
    window.removeEventListener(SCENIC_REVEAL_EVENT, celebrate);
    // The context stays with the canvas: losing it here would break a restart on the same canvas.
    scene?.dispose();
  };
}
