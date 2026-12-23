// @vitest-environment jsdom
/**
 * The runner the living scenes share: its clock hushes while you work, frames come at the scene's own
 * rate and slow or stop when nobody watches, a weak GPU gets less to draw, and a scene that cannot
 * start says whether trying again may help. Scenes here are stand-ins that record their frames.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useStore } from "../../store.js";
import { noteSceneOnScreen, setLookingAtScene } from "../scene-look.js";
import { SCENIC_REVEAL_EVENT } from "../scenic-styles.js";
import {
  SceneClock,
  type SceneFrame,
  type SceneRecipe,
  SceneUnsupportedError,
  startLivingScene,
} from "./living-scene.js";

const PANE = { width: 1000, height: 800 };
let frames: SceneFrame[] = [];
let focused = true;
let hidden = false;
const stops: Array<() => void> = [];

beforeEach(() => {
  vi.useFakeTimers();
  frames = [];
  focused = true;
  hidden = false;
  vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("devicePixelRatio", 2);
});

afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const scene = (overrides: Partial<SceneRecipe> = {}): SceneRecipe => ({
  sharpness: 1,
  fps: 20,
  celebration: 4,
  create: async () => ({
    resize() {},
    draw(frame) {
      frames.push(frame);
    },
    dispose() {},
  }),
  ...overrides,
});

async function start(recipe: SceneRecipe, motion = true) {
  const canvas = document.createElement("canvas");
  canvas.getBoundingClientRect = () => new DOMRect(0, 0, PANE.width, PANE.height);
  const onFail = vi.fn();
  const stop = startLivingScene(canvas, recipe, { dark: false, motion, onFail });
  stops.push(stop);
  await vi.advanceTimersByTimeAsync(0);
  return { canvas, onFail, stop };
}

/** Frames drawn in the next `seconds`. */
async function framesIn(seconds: number) {
  const before = frames.length;
  await vi.advanceTimersByTimeAsync(seconds * 1000);
  return frames.length - before;
}

describe("SceneClock", () => {
  it("slows while you work, without stopping, and recovers after a pause", () => {
    // A scene that slows too far looks frozen, since most of the day is spent working.
    const clock = new SceneClock();
    const run = (from: number, to: number) => {
      const start = clock.time;
      for (let at = from; at <= to; at += 0.05) clock.update(at);
      return (clock.time - start) / (to - from);
    };
    expect(run(0, 5)).toBeCloseTo(1, 1);
    clock.noteActivity("typing", 5);
    run(5, 8);
    const hushed = run(8, 10.5);
    expect(hushed).toBeGreaterThan(0.5);
    expect(hushed).toBeLessThan(0.65);
    run(11, 25);
    expect(run(25, 30)).toBeCloseTo(1, 1);
  });

  it("picks up where it left off after a hidden tab or a stall", () => {
    const clock = new SceneClock();
    clock.update(0);
    clock.update(600);
    expect(clock.time).toBeLessThan(0.5);
  });
});

describe("startLivingScene", () => {
  it("draws at the scene's rate, slowly behind another window and not at all in a hidden tab", async () => {
    await start(scene());
    const full = await framesIn(4);
    expect(full).toBeGreaterThan(50);
    expect(full).toBeLessThanOrEqual(90);
    focused = false;
    await framesIn(1);
    expect(await framesIn(4)).toBeLessThanOrEqual(24);
    hidden = true;
    expect(await framesIn(4)).toBe(0);
  });

  it("draws one still frame with reduced motion, and nothing once stopped", async () => {
    const still = await start(scene(), false);
    expect(frames).toHaveLength(1);
    expect(await framesIn(5)).toBe(0);
    still.stop();
    const moving = await start(scene());
    expect(await framesIn(1)).toBeGreaterThan(5);
    moving.stop();
    expect(await framesIn(2)).toBe(0);
  });

  it("tells the scene when you type and when a reply arrives", async () => {
    await start(scene());
    await framesIn(1);
    expect(frames.at(-1)!.busy).toBe(false);
    window.dispatchEvent(new KeyboardEvent("keydown"));
    await framesIn(1);
    expect(frames.at(-1)!.busy).toBe(true);
    await framesIn(7);
    expect(frames.at(-1)!.busy).toBe(false);
    useStore.setState({ messages: new Map() });
    await framesIn(1);
    expect(frames.at(-1)!.busy).toBe(true);
  });

  it("celebrates a finished quest for as long as the scene asks, at full rate in any window", async () => {
    // Quests often finish while another window is in front; the show should still be smooth.
    focused = false;
    await start(scene());
    expect(frames.at(-1)!.celebrating).toBeNull();
    await framesIn(1);
    window.dispatchEvent(new Event(SCENIC_REVEAL_EVENT));
    expect(await framesIn(3)).toBeGreaterThan(35);
    expect(frames.at(-1)!.celebrating).toBeGreaterThan(2.5);
    await framesIn(2);
    expect(frames.at(-1)!.celebrating).toBeNull();
  });

  it("keeps the canvas within the scene's sharpness and pixel budget", async () => {
    // A 5K screen would otherwise have millions of pixels repainted at every frame.
    const sharp = await start(scene({ sharpness: 1.5 }));
    expect([sharp.canvas.width, sharp.canvas.height]).toEqual([1500, 1200]);
    const capped = await start(scene({ maxPixels: 200_000 }));
    expect(capped.canvas.width * capped.canvas.height).toBeCloseTo(200_000, -3);
  });

  it("gives a GPU that cannot keep up less to draw", async () => {
    // Drawing that blocks the page would make typing lag, so the scene steps down and stays there.
    let clock = 0;
    const now = vi.spyOn(performance, "now").mockImplementation(() => clock);
    const { canvas } = await start(
      scene({
        create: async () => ({
          resize() {},
          draw(frame) {
            frames.push(frame);
            clock += 40;
          },
          dispose() {},
        }),
      }),
    );
    await framesIn(3);
    expect(canvas.width).toBeLessThan(PANE.width);
    now.mockRestore();
  });

  it("draws again at once when it steps down, since resizing leaves the canvas empty", async () => {
    let clock = 0;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    let empty = false;
    let resizes = 0;
    const slow = scene({
      create: async () => ({
        resize() {
          empty = true;
          resizes += 1;
        },
        draw() {
          empty = false;
          clock += 40;
        },
        dispose() {},
      }),
    });
    await start(slow);
    const before = resizes;
    for (let tick = 0; tick < 200; tick++) {
      await vi.advanceTimersByTimeAsync(16);
      // What the visitor sees whenever the page has drawn.
      expect(empty).toBe(false);
    }
    expect(resizes).toBeGreaterThan(before);
  });

  it("says whether trying again may help when a scene cannot start", async () => {
    // A picture that did not load may load later; a browser without WebGL 2 never gets it.
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const failing = (error: Error) => scene({ create: () => Promise.reject(error) });
    expect((await start(failing(new Error("could not load")))).onFail).toHaveBeenCalledWith(true);
    expect((await start(failing(new SceneUnsupportedError("no WebGL 2")))).onFail).toHaveBeenCalledWith(false);
  });

  it("reports a lost WebGL context as worth another try", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { canvas, onFail } = await start(scene());
    canvas.dispatchEvent(new Event("webglcontextlost"));
    expect(onFail).toHaveBeenCalledWith(true);
  });
});

/** While you look at the scenery nothing is held back, and afterwards the scene is as cheap as before. */
describe("a scene looked at", () => {
  let leave: () => void = () => {};
  beforeEach(() => {
    leave = noteSceneOnScreen();
  });
  afterEach(() => leave());

  const framesIn = async (seconds: number) => {
    frames = [];
    await vi.advanceTimersByTimeAsync(seconds * 1000);
    return frames.length / seconds;
  };

  it("draws at up to 60 frames a second and the screen's sharpness, comes alive, and settles again", async () => {
    const { canvas } = await start(scene({ fps: 15 }));
    expect(canvas.width).toBe(PANE.width);
    expect(await framesIn(3)).toBeLessThan(17);
    expect(frames.at(-1)!.look).toBe(0);

    setLookingAtScene(true);
    expect(canvas.width).toBe(2 * PANE.width);
    // Working in Takode slows a scene; nothing slows this one.
    window.dispatchEvent(new KeyboardEvent("keydown"));
    expect(await framesIn(4)).toBeGreaterThan(50);
    expect(frames.at(-1)).toMatchObject({ look: 1, busy: false });

    setLookingAtScene(false);
    expect(canvas.width).toBe(PANE.width);
    await vi.advanceTimersByTimeAsync(2000);
    expect(await framesIn(3)).toBeLessThan(17);
    expect(frames.at(-1)!.look).toBe(0);
  });

  it("stays quiet when a scene of its own is drawn for the look", async () => {
    const { canvas } = await start(scene({ fps: 15, look: scene({ fps: 60 }) }));
    setLookingAtScene(true);
    expect(canvas.width).toBe(PANE.width);
    expect(await framesIn(3)).toBeLessThan(17);
  });

  it("shows the look's still picture with reduced motion", async () => {
    await start(scene(), false);
    frames = [];
    setLookingAtScene(true);
    await vi.advanceTimersByTimeAsync(3000);
    expect(frames.map(({ look }) => look)).toEqual([1]);
  });
});
