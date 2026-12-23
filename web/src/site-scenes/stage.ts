/**
 * The landing page's scenery (`site/`): Takode's own scenic themes behind the page, one after another
 * as the visitor scrolls. Every part of the page names its theme (`data-scene`); all paintings stand
 * still in one backdrop, and where a part with another theme begins, its painting comes up along a
 * drifting edge of mist, as far as the page has been scrolled. Only the painting in view and the next
 * one are loaded, and only those in view move. The page alone decides how alive a scene is: awake where
 * it has the screen to itself, quiet beside the page's text, everything it has when the visitor looks
 * at it alone.
 */
import { INK_LANDSCAPE } from "../scenic/living/ink-landscape.js";
import { JADE_POND } from "../scenic/living/jade-pond.js";
import { type LivingScene, type SceneRecipe, startLivingScene } from "../scenic/living/living-scene.js";
import { RAIN_WINDOW } from "../scenic/living/rain-window.js";
import { STARFALL_LOOK } from "../scenic/living/starfall-look.js";
import { scenicAsset, scenicPainting } from "../scenic/scenic-pictures.js";
import { type ScenicStyle, windowIsTall } from "../scenic/scenic-styles.js";
import { MIST_STRIPS } from "./mist-strips.js";
import { edgeAt, type Span, standing } from "./standing.js";

interface Theme {
  recipe: SceneRecipe;
  /** How its still painting lies in a pane of another shape. */
  position: string;
  /** Whether the living scene lies over the still painting or begins as it; the others show another picture. */
  overStill: boolean;
}

export const THEMES: Record<ScenicStyle, Theme> = {
  ink: { recipe: INK_LANDSCAPE, position: "50% 60%", overStill: true },
  pond: { recipe: JADE_POND, position: "center", overStill: true },
  rain: { recipe: RAIN_WINDOW, position: "center", overStill: false },
  starfall: { recipe: STARFALL_LOOK, position: "right center", overStill: true },
};

/** How a visitor's device may show the scenes: moving with this many pixels and frames, or still. */
export interface Means {
  living: boolean;
  maxPixels: number;
  fps: number;
  /**
   * Called once the first painting stands. Nothing moves until it settles, so what the page starts here
   * never holds up a moving picture.
   */
  onFirstPainting: () => Promise<void>;
}

/** One painting of the backdrop. */
class Layer {
  readonly box = document.createElement("div");
  /** The bank of mist over the painting's upper edge. */
  readonly bank = document.createElement("div");
  private readonly inner = document.createElement("div");
  private readonly still = document.createElement("div");
  private stop: (() => void) | null = null;
  private loaded = "";
  private frame = 0;
  private waited = 0;
  private look = 0;
  /** What the page asks of the scene right now. */
  seen = false;
  awake = 0;
  every = 1;

  constructor(
    readonly name: ScenicStyle,
    private readonly means: Means,
    private readonly mayMove: Promise<void>,
  ) {
    this.box.className = "scene-layer";
    this.inner.className = "scene-inner";
    this.still.className = "scene-still";
    this.still.style.backgroundPosition = THEMES[name].position;
    this.inner.append(this.still);
    this.box.append(this.inner);
    this.box.style.visibility = "hidden";
    this.bank.className = `scene-bank ${name}`;
    this.bank.style.visibility = "hidden";
  }

  /** Moves the painting's upper edge to `edge` of the window (px); null when it covers all of it. */
  place(edge: number | null, zone: number) {
    this.box.classList.toggle("whole", edge === null);
    const top = edge === null ? 0 : edge - zone / 2;
    this.box.style.transform = `translate3d(0, ${top}px, 0)`;
    this.inner.style.transform = `translate3d(0, ${-top}px, 0)`;
    this.bank.style.visibility = edge === null || !this.seen ? "hidden" : "visible";
    this.bank.style.transform = `translate3d(0, ${top}px, 0)`;
  }

  /** Loads the painting for this time of day and shape, and brings it to life where the device can. */
  open(dark: boolean, tall: boolean) {
    const key = `${dark}${tall}`;
    if (this.loaded === key) return;
    this.close();
    this.loaded = key;
    const theme = THEMES[this.name];
    // The build puts the pictures beside the page and rewrites these addresses.
    const thumb = `url("${scenicAsset(`${this.name}-${dark ? "night" : "day"}-thumb`)}")`;
    const painting = `url("${scenicPainting(this.name, dark, tall)}")`;
    this.still.style.backgroundImage = this.means.living && !theme.overStill ? thumb : `${painting}, ${thumb}`;
    if (!this.means.living) return;
    void this.mayMove.then(() => {
      if (this.loaded === key) this.enliven(dark, `${painting}, ${thumb}`);
    });
  }

  /** Brings the scene up over the still painting; `still` stays where it cannot run. */
  private enliven(dark: boolean, still: string) {
    const canvas = document.createElement("canvas");
    canvas.className = "scene-canvas";
    this.inner.append(canvas);
    const stop = startLivingScene(canvas, this.recipe(), {
      dark,
      motion: true,
      onFirstFrame: () => canvas.classList.add("on"),
      onFail: () => {
        // The painting stays, still.
        this.still.style.backgroundImage = still;
        canvas.remove();
      },
    });
    this.stop = () => {
      stop();
      canvas.remove();
      // A browser keeps only a few WebGL contexts; give this one back at once.
      canvas.getContext("webgl2")?.getExtension("WEBGL_lose_context")?.loseContext();
    };
  }

  close() {
    this.stop?.();
    this.stop = null;
    this.loaded = "";
    this.look = 0;
  }

  /** The theme's scene, drawn only while it is seen and as alive as the page asks. */
  private recipe(): SceneRecipe {
    const { recipe } = THEMES[this.name];
    return {
      ...recipe,
      look: undefined,
      fps: Math.min(this.means.fps, Math.max(recipe.fps, 30)),
      maxPixels: Math.min(this.means.maxPixels, recipe.maxPixels ?? this.means.maxPixels),
      create: async (canvas, options) => {
        const scene = await recipe.create(canvas, options);
        let drawn = false;
        const quiet: LivingScene = {
          resize: (width, height, scale) => {
            scene.resize(width, height, scale);
            drawn = false;
          },
          draw: (frame) => {
            this.waited += frame.dt;
            this.frame += 1;
            if (drawn && (!this.seen || this.frame % this.every !== 0)) return;
            drawn = true;
            const dt = Math.min(0.25, this.waited);
            this.waited = 0;
            const to = Math.max(this.awake, frame.look);
            this.look += Math.sign(to - this.look) * Math.min(Math.abs(to - this.look), dt / 1.6);
            const eased = this.look * this.look * (3 - 2 * this.look);
            scene.draw({ ...frame, dt, look: eased });
          },
          dispose: () => scene.dispose(),
        };
        return quiet;
      },
    };
  }
}

export interface Stage {
  setDark(dark: boolean): void;
  /** Gives the painting behind `part` the whole window until called with null. */
  lookAt(part: HTMLElement | null): void;
}

/** Puts the scenery behind the page: `parts` are its `data-scene` elements from top to bottom. */
export function mountStage(host: HTMLElement, parts: HTMLElement[], means: Means, dark: boolean): Stage {
  const spans: Span<Layer>[] = [];
  const layerOf = new Map<HTMLElement, Layer>();
  const first = scenicPainting(parts[0]!.dataset.scene as ScenicStyle, dark, windowIsTall());
  const mayMove = loaded(first).then(means.onFirstPainting);
  for (const part of parts) {
    const name = part.dataset.scene as ScenicStyle;
    const last = spans[spans.length - 1];
    if (last?.layer.name === name) last.parts.push(part);
    else spans.push({ layer: new Layer(name, means, mayMove), parts: [part] });
    layerOf.set(part, spans[spans.length - 1]!.layer);
  }
  for (const { layer } of spans) host.append(layer.box);
  for (const { layer } of spans) host.append(layer.bank);
  host.style.setProperty("--mist", `url(${MIST_STRIPS.edge})`);
  host.style.setProperty("--bank", `url(${MIST_STRIPS.bank})`);
  host.style.setProperty("--clouds", `url(${MIST_STRIPS.clouds})`);

  let night = dark;
  let alone: HTMLElement | null = null;
  let due = 0;
  const update = () => {
    due = 0;
    // The backdrop keeps its height while a phone's address bar comes and goes.
    const { height } = host.getBoundingClientRect();
    const zone = edgeAt(height);
    host.style.setProperty("--join", `${zone}px`);
    const tall = windowIsTall();
    // The mist runs ahead of the part it opens, which begins on a painting that has the window to itself.
    const edges = spans.map(({ parts }) => parts[0]!.getBoundingClientRect().top - zone / 2);
    const only = alone ? layerOf.get(alone) : undefined;
    for (const [index, state] of standing(edges, height, zone).entries()) {
      const { layer, parts } = spans[index]!;
      const seen = only ? layer === only : state.seen;
      layer.seen = seen;
      layer.box.style.visibility = seen ? "visible" : "hidden";
      layer.place(only || state.whole ? null : edges[index]!, zone);
      // Awake where a clearing has most of the window.
      const clear = parts.some((part) =>
        [...part.querySelectorAll("[data-clearing]")].some((clearing) => {
          const { top, bottom } = clearing.getBoundingClientRect();
          return Math.min(bottom, height) - Math.max(top, 0) > height * 0.45;
        }),
      );
      layer.awake = only || clear ? 1 : 0;
      layer.every = only || clear ? 1 : 2;
      if (state.near || seen) layer.open(night, tall);
      else if (state.far) layer.close();
    }
  };
  const soon = () => {
    due ||= requestAnimationFrame(update);
  };
  window.addEventListener("scroll", soon, { passive: true });
  window.addEventListener("resize", soon);
  // Pictures and the demo change the page's height as they load.
  new ResizeObserver(soon).observe(document.body);
  update();

  return {
    setDark(next) {
      night = next;
      update();
    },
    lookAt(part) {
      alone = part;
      update();
    },
  };
}

/** Settles once the picture is there, or cannot be had. */
function loaded(url: string): Promise<void> {
  return new Promise((resolve) => {
    const picture = new Image();
    picture.onload = picture.onerror = () => resolve();
    picture.src = url;
  });
}
