// @vitest-environment jsdom
/** Ink & Paper's runner, on a stand-in WebGL context that accepts everything. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { startInkAlive } from "./ink-alive-gl.js";

const pictures: HTMLImageElement[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  pictures.length = 0;
  const gl = new Proxy({} as Record<string, unknown>, {
    get: (target, name: string) => target[name] ?? (/^[A-Z0-9_]+$/.test(name) ? 1 : () => ({})),
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(((kind: string) =>
    kind === "webgl" ? gl : null) as never);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  // Pictures that load only when the test says so.
  vi.stubGlobal(
    "Image",
    class {
      naturalWidth = 100;
      naturalHeight = 100;
      constructor() {
        pictures.push(this as unknown as HTMLImageElement);
      }
    },
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("starts no loop when it was stopped while its pictures were loading", async () => {
  // Switching themes quickly did this, and each time left a loop waking the page 20 times a second
  // for good, drawing nothing.
  const start = () => startInkAlive(document.createElement("canvas"), { dark: false, motion: true, onFail: vi.fn() })!;
  const loaded = async () => {
    for (const picture of pictures.splice(0)) (picture.onload as () => void)();
    await vi.advanceTimersByTimeAsync(0);
  };
  const stopEarly = start();
  stopEarly();
  await loaded();
  expect(vi.getTimerCount()).toBe(0);

  const stop = start();
  await loaded();
  expect(vi.getTimerCount()).toBe(1);
  stop();
  expect(vi.getTimerCount()).toBe(0);
});
