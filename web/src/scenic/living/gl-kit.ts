/**
 * The few WebGL 2 pieces the living scenes share: programs with named uniforms, a full-pane
 * triangle, instanced soft quads, and textures that can be drawn into.
 */

import { SceneUnsupportedError } from "./living-scene.js";

/** Fills the pane; the fragment shader gets `uv` with the origin at the bottom left. */
const FULL_VERTEX = `#version 300 es
in vec2 aCorner;
out vec2 uv;
void main() { uv = aCorner; gl_Position = vec4(aCorner * 2.0 - 1.0, 0.0, 1.0); }
`;

/**
 * One quad per instance: centre (pane pixels, origin at the top left), half size, rotation, and
 * four values for the fragment shader. `at` runs from -1 to 1 across the quad.
 */
const SPRITE_VERTEX = `#version 300 es
in vec2 aCorner;
in vec4 aBox;   // centre x, y, half width, half height
in vec4 aTurn;  // rotation, then three values passed on
in vec4 aMore;
uniform vec2 uPane;
out vec2 at;
flat out vec4 turn;
flat out vec4 more;
void main() {
  at = aCorner * 2.0 - 1.0;
  turn = aTurn;
  more = aMore;
  float c = cos(aTurn.x);
  float s = sin(aTurn.x);
  vec2 d = at * aBox.zw;
  vec2 p = aBox.xy + vec2(c * d.x - s * d.y, s * d.x + c * d.y);
  gl_Position = vec4(p.x / uPane.x * 2.0 - 1.0, 1.0 - p.y / uPane.y * 2.0, 0.0, 1.0);
}
`;

const HEADER = `#version 300 es
precision highp float;
`;

/** Values per sprite: centre x and y, half width and height, rotation, and seven for the shader. */
export const SPRITE_STRIDE = 12;

export interface Target {
  texture: WebGLTexture;
  framebuffer: WebGLFramebuffer;
  width: number;
  height: number;
}

export interface Program {
  use(): void;
  float(name: string, value: number): void;
  vec2(name: string, x: number, y: number): void;
  vec3(name: string, value: readonly [number, number, number]): void;
  /** One, or a whole array of them when `value` holds more. */
  vec4(name: string, value: readonly number[] | Float32Array): void;
  sampler(name: string, unit: number, texture: WebGLTexture): void;
}

/** The canvas's WebGL 2, for scenes that fill the pane. */
export function openGl(canvas: HTMLCanvasElement): WebGL2RenderingContext {
  const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, powerPreference: "low-power" });
  if (!gl) throw new SceneUnsupportedError("this browser has no WebGL 2");
  return gl;
}

export class GlKit {
  private readonly corners: WebGLBuffer;
  private readonly instances: WebGLBuffer;
  private readonly fullArray: WebGLVertexArrayObject;
  private readonly spriteArray: WebGLVertexArrayObject;
  private readonly owned: Array<() => void> = [];
  private readonly uncompiled: Array<{ program: WebGLProgram; shaders: WebGLShader[] }> = [];

  constructor(readonly gl: WebGL2RenderingContext) {
    this.corners = gl.createBuffer()!;
    this.instances = gl.createBuffer()!;
    this.fullArray = gl.createVertexArray()!;
    this.spriteArray = gl.createVertexArray()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.corners);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    for (const array of [this.fullArray, this.spriteArray]) {
      gl.bindVertexArray(array);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.corners);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instances);
    for (let index = 0; index < 3; index++) {
      gl.enableVertexAttribArray(index + 1);
      gl.vertexAttribPointer(index + 1, 4, gl.FLOAT, false, SPRITE_STRIDE * 4, index * 16);
      gl.vertexAttribDivisor(index + 1, 1);
    }
    gl.bindVertexArray(null);
    this.owned.push(() => {
      gl.deleteBuffer(this.corners);
      gl.deleteBuffer(this.instances);
      gl.deleteVertexArray(this.fullArray);
      gl.deleteVertexArray(this.spriteArray);
    });
  }

  /**
   * Settles once every program made so far can draw, and rejects when one cannot. Asking earlier, or
   * drawing, would hold up the page until the GPU's compiler is done.
   */
  async compiled(): Promise<void> {
    const { gl, uncompiled } = this;
    const background = gl.getExtension("KHR_parallel_shader_compile");
    const busy = () =>
      background !== null &&
      !gl.isContextLost() &&
      uncompiled.some(({ program }) => !gl.getProgramParameter(program, background.COMPLETION_STATUS_KHR));
    while (busy()) await new Promise((resolve) => setTimeout(resolve, 15));
    for (const { program, shaders } of uncompiled.splice(0)) {
      if (gl.getProgramParameter(program, gl.LINK_STATUS) || gl.isContextLost()) continue;
      const reasons = [...shaders.map((shader) => gl.getShaderInfoLog(shader)), gl.getProgramInfoLog(program)];
      throw new SceneUnsupportedError(`shaders failed to compile: ${reasons.filter(Boolean).join(" ")}`);
    }
  }

  /** A program that fills the pane with `fragment` (it reads `in vec2 uv` and writes `outColor`). */
  full(fragment: string): Program {
    return this.program(FULL_VERTEX, fragment);
  }

  /** A program for `drawSprites` (it reads `at`, `turn` and `more`). */
  sprites(fragment: string): Program {
    return this.program(SPRITE_VERTEX, fragment);
  }

  /** A program for `drawQuads`: its vertex shader places each quad by `gl_InstanceID` and `aCorner`. */
  quads(vertex: string, fragment: string): Program {
    return this.program(HEADER + vertex, fragment);
  }

  /** Draws `count` quads that the program places by itself, so nothing is sent per frame. */
  drawQuads(count: number) {
    const { gl } = this;
    gl.bindVertexArray(this.fullArray);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
  }

  drawFull() {
    const { gl } = this;
    gl.bindVertexArray(this.fullArray);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  drawSprites(values: Float32Array, count: number) {
    if (count === 0) return;
    const { gl } = this;
    gl.bindVertexArray(this.spriteArray);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instances);
    gl.bufferData(gl.ARRAY_BUFFER, values.subarray(0, count * SPRITE_STRIDE), gl.STREAM_DRAW);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
  }

  /** A texture to draw into, starting clear. With `mipmaps`, call `blurLevels` after each drawing. */
  target(width: number, height: number, mipmaps = false): Target {
    const { gl } = this;
    const texture = this.texture(null);
    if (mipmaps) gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const framebuffer = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    return { texture, framebuffer, width, height };
  }

  /** Refreshes the smaller copies of `target` that blurred reads use. */
  blurLevels(target: Target) {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, target.texture);
    gl.generateMipmap(gl.TEXTURE_2D);
  }

  dropTarget(target: Target | null) {
    if (!target) return;
    this.gl.deleteFramebuffer(target.framebuffer);
    this.gl.deleteTexture(target.texture);
  }

  /** Draws the following calls into `target`, or onto the canvas when null. */
  into(target: Target | null) {
    const { gl } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target?.framebuffer ?? null);
    gl.viewport(0, 0, target?.width ?? gl.canvas.width, target?.height ?? gl.canvas.height);
  }

  /** A clamped, linear texture; with an image it holds it, with mipmaps for blurred reads. */
  texture(image: TexImageSource | null): WebGLTexture {
    const { gl } = this;
    const texture = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    if (image) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
      gl.generateMipmap(gl.TEXTURE_2D);
      this.owned.push(() => gl.deleteTexture(texture));
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, image ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return texture;
  }

  /** Textures of large pictures, made one at a time so the page can answer in between; uses up `images`. */
  async textures<Name extends string>(images: Record<Name, ImageBitmap>): Promise<Record<Name, WebGLTexture>> {
    const made = {} as Record<Name, WebGLTexture>;
    for (const name of Object.keys(images) as Name[]) {
      await new Promise((resolve) => setTimeout(resolve));
      made[name] = this.texture(images[name]);
      images[name].close();
    }
    return made;
  }

  dispose() {
    for (const release of this.owned) release();
  }

  private program(vertex: string, fragment: string): Program {
    const { gl } = this;
    const program = gl.createProgram()!;
    const shaders = (
      [
        [gl.VERTEX_SHADER, vertex],
        [gl.FRAGMENT_SHADER, HEADER + fragment],
      ] as const
    ).map(([type, source]) => {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
      return shader;
    });
    for (const [index, name] of ["aCorner", "aBox", "aTurn", "aMore"].entries())
      gl.bindAttribLocation(program, index, name);
    gl.linkProgram(program);
    this.uncompiled.push({ program, shaders });
    this.owned.push(() => gl.deleteProgram(program));
    const locations = new Map<string, WebGLUniformLocation | null>();
    const at = (name: string) => {
      if (!locations.has(name)) locations.set(name, gl.getUniformLocation(program, name));
      return locations.get(name) ?? null;
    };
    return {
      use: () => gl.useProgram(program),
      float: (name, value) => gl.uniform1f(at(name), value),
      vec2: (name, x, y) => gl.uniform2f(at(name), x, y),
      vec3: (name, value) => gl.uniform3f(at(name), ...value),
      vec4: (name, value) => gl.uniform4fv(at(name), value as number[]),
      sampler: (name, unit, texture) => {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.uniform1i(at(name), unit);
      },
    };
  }
}

/**
 * Loads an image, or rejects naming it. It is decoded in the background: an image element would be
 * decoded as its texture is made, which holds up the page for as long as a large painting takes.
 * `colors` are multiplied by the image's alpha for textures that are blended as they are.
 */
export async function loadImage(url: string, colors: "plain" | "premultiplied" = "plain"): Promise<ImageBitmap> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`could not load ${url}`);
  const premultiplyAlpha = colors === "premultiplied" ? "premultiply" : "none";
  return createImageBitmap(await response.blob(), { premultiplyAlpha });
}

/** Small, fast, seeded random numbers in [0, 1), so a preview can replay the same scene. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
}
