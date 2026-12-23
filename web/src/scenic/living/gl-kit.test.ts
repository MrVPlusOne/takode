// @vitest-environment jsdom
/**
 * Starting a scene must not hold up the page: shaders compile in the background and nobody asks about
 * them before they are done, and large pictures become textures one at a time. WebGL here is a stand-in
 * that says what the page asked of it.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GlKit } from "./gl-kit.js";
import { SceneUnsupportedError } from "./living-scene.js";

const LINK_STATUS = 1;
const COMPLETION_STATUS_KHR = 2;
let done = false;
let links = true;
let asked: number[] = [];

/** Every call it does not know does nothing and returns an object, as WebGL's `create` calls do. */
const gl = () =>
  new Proxy({} as WebGL2RenderingContext, {
    get: (_, name) => {
      if (name === "LINK_STATUS") return LINK_STATUS;
      if (name === "isContextLost") return () => false;
      if (name === "getExtension") return () => ({ COMPLETION_STATUS_KHR });
      if (name === "getShaderInfoLog") return () => "no such function";
      if (name === "getProgramInfoLog") return () => "";
      if (name !== "getProgramParameter") return vi.fn(() => ({}));
      return (_program: WebGLProgram, what: number) => {
        asked.push(what);
        return what === LINK_STATUS ? links : done;
      };
    },
  });

beforeEach(() => {
  vi.useFakeTimers();
  done = false;
  links = true;
  asked = [];
});
afterEach(() => vi.useRealTimers());

it("waits for the compiler in the background before it asks whether a program works", async () => {
  const kit = new GlKit(gl());
  kit.full("void main() {}");
  const ready = vi.fn();
  void kit.compiled().then(ready);
  await vi.advanceTimersByTimeAsync(500);
  // Asking for the link status now would block until the compiler is done.
  expect(asked).not.toContain(LINK_STATUS);
  expect(ready).not.toHaveBeenCalled();
  done = true;
  await vi.advanceTimersByTimeAsync(50);
  expect(ready).toHaveBeenCalled();
});

it("says why a scene can never run when a shader does not compile", async () => {
  const kit = new GlKit(gl());
  kit.full("void main() {}");
  done = true;
  links = false;
  const failed = kit.compiled().catch((error) => error);
  await vi.advanceTimersByTimeAsync(50);
  expect(await failed).toBeInstanceOf(SceneUnsupportedError);
  expect((await failed).message).toContain("no such function");
});

it("gives the page a turn between large pictures, and lets go of each", async () => {
  const kit = new GlKit(gl());
  const order: string[] = [];
  const picture = (name: string) => {
    const close = () => {
      order.push(name);
      setTimeout(() => order.push("page"));
    };
    return { close } as ImageBitmap;
  };
  const made = kit.textures({ near: picture("near"), far: picture("far") });
  await vi.runAllTimersAsync();
  expect(order).toEqual(["near", "page", "far", "page"]);
  expect(Object.keys(await made)).toEqual(["near", "far"]);
});
