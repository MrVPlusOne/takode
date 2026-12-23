// @vitest-environment jsdom
/**
 * How the landing page's scenery starts: the first painting stands at once, sharp and still, and nothing
 * moves until it has loaded and the page has done what it had to do next (starting the demo app), so a
 * visitor never watches a moving picture stutter. The living scenes are stand-ins here.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { startLivingScene } from "../scenic/living/living-scene.js";
import { mountStage } from "./stage.js";

vi.mock("../scenic/living/living-scene.js", async (original) => ({
  ...(await original<typeof import("../scenic/living/living-scene.js")>()),
  startLivingScene: vi.fn(() => () => {}),
}));

let pictures: Array<{ src: string; onload?: () => void }> = [];

beforeEach(() => {
  pictures = [];
  vi.mocked(startLivingScene).mockClear();
  vi.stubGlobal(
    "Image",
    class {
      src = "";
      constructor() {
        pictures.push(this);
      }
    },
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
    },
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

function mount(living: boolean, onFirstPainting: () => Promise<void>) {
  document.body.innerHTML = '<div id="scenery"></div><div data-scene="ink"></div>';
  const host = document.getElementById("scenery")!;
  const parts = [...document.querySelectorAll<HTMLElement>("[data-scene]")];
  mountStage(host, parts, { living, maxPixels: 1e6, fps: 30, onFirstPainting }, false);
  return host.querySelector<HTMLElement>(".scene-still")!;
}
const settle = () => new Promise((resolve) => setTimeout(resolve));

it("shows the painting still, then lets the page load what it needs, and only then moves", async () => {
  let ready = () => {};
  const next = vi.fn(() => new Promise<void>((resolve) => (ready = resolve)));
  const still = mount(true, next);
  expect(still.style.backgroundImage).toContain("ink-wide-day.v1");
  await settle();
  expect(next).not.toHaveBeenCalled();

  pictures[0]!.onload!();
  await settle();
  expect(next).toHaveBeenCalledOnce();
  expect(startLivingScene).not.toHaveBeenCalled();

  ready();
  await settle();
  expect(startLivingScene).toHaveBeenCalledOnce();
});

it("lets the page go on where nothing moves", async () => {
  const next = vi.fn(async () => {});
  mount(false, next);
  pictures[0]!.onload!();
  await settle();
  expect(next).toHaveBeenCalledOnce();
  expect(startLivingScene).not.toHaveBeenCalled();
});
