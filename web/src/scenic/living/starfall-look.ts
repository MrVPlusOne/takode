/**
 * Starfall while you look at it: the painting itself comes alive. Sheets made from each painting say
 * how near everything is (`-maps`) and how far it moves (`-lean`), hold the clouds of its sky (`-sky`) and
 * its dome unrolled, so it can turn (`-dome`). With them painted clouds cross the sky and the sea of
 * clouds drifts between the peaks, the observatory goes about its night, every light in the valley
 * keeps its own hours, trees and twigs give in gusts, snow falls among them at every distance, and now
 * and then a car takes the winding road, birds rise or a bough drops its snow. At night an aurora
 * hangs behind the peaks.
 */
import { windowIsTall } from "../scenic-styles.js";
import { GlKit, loadImage, openGl, type Program, SPRITE_STRIDE, seededRandom } from "./gl-kit.js";
import type { LivingScene, SceneFrame, SceneRecipe } from "./living-scene.js";
import { drawShapes } from "./snowfall.js";
import { Birds } from "./starfall-birds.js";
import { domeFacts } from "./starfall-dome.js";
import { Lights, nearestLights } from "./starfall-lights.js";
import { AT_REST, Observatory } from "./starfall-observatory.js";
import { type Place, STARFALL_PLACES } from "./starfall-places.js";
import { EYE, SCENE, SNOW, SNOW_VERTEX, SPRITES } from "./starfall-shaders.js";
import { Weather } from "./starfall-weather.js";

const { PI, sin, cos, min, max } = Math;

export const STARFALL_LOOK: SceneRecipe = {
  sharpness: 2,
  maxPixels: 9_000_000,
  fps: 60,
  celebration: 5,
  async create(canvas, { dark, seed }) {
    const name = `${dark ? "night" : "day"}${windowIsTall() ? "-portrait" : ""}` as const;
    const [painting, maps, lean, sky, dome, domeLight] = await Promise.all(
      [".v1", "-maps.v1", "-lean.v1", "-sky.v2", "-dome.v2", "-dome-light.v2"].map((sheet) =>
        loadImage(`/scenic/starfall-look-${name}${sheet}.webp`),
      ),
    );
    return new StarfallLook(
      canvas,
      { painting: painting!, maps: maps!, lean: lean!, sky: sky!, dome: dome!, domeLight: domeLight! },
      STARFALL_PLACES[name],
      dark,
      seed,
    );
  },
};

const MOST_FLAKES = 5200;
const MOST_SPRITES = 900;
/** Birds fly behind the near trees and in front of the mountains. */
const BIRDS_NEAR = 0.17;
const RADIANS = Math.PI / 180;

type Sheet = "painting" | "maps" | "lean" | "sky" | "dome" | "domeLight";

class StarfallLook implements LivingScene {
  private readonly kit: GlKit;
  private readonly scene: Program;
  private readonly snow: Program;
  private readonly sprites: Program;
  private readonly textures: Record<Sheet | "shapes" | "lampIds", WebGLTexture>;
  private readonly values = new Float32Array(MOST_SPRITES * SPRITE_STRIDE);
  private readonly weather: Weather;
  private readonly lights: Lights;
  private readonly observatory: Observatory;
  private readonly birds: Birds;
  private readonly skyWidth: number;
  private pane = { width: 1, height: 1 };

  constructor(
    canvas: HTMLCanvasElement,
    sheets: Record<Sheet, HTMLImageElement>,
    private readonly place: Place,
    private readonly dark: boolean,
    seed: number,
  ) {
    const random = seededRandom(seed);
    this.kit = new GlKit(openGl(canvas));
    this.scene = this.kit.full(SCENE);
    this.snow = this.kit.quads(SNOW_VERTEX, SNOW);
    this.sprites = this.kit.sprites(SPRITES);
    const nearest = nearestLights(place);
    this.textures = {
      painting: this.kit.texture(sheets.painting),
      maps: this.kit.texture(sheets.maps),
      lean: this.kit.texture(sheets.lean),
      sky: this.kit.texture(sheets.sky),
      dome: this.kit.texture(sheets.dome),
      domeLight: this.kit.texture(sheets.domeLight),
      shapes: this.kit.texture(shapeStrip(random)),
      lampIds: this.kit.texture(new ImageData(nearest.ids, nearest.width, nearest.height)),
    };
    // No mipmaps for the sheets: averaging would mix the maps that share one.
    const { gl } = this.kit;
    for (const sheet of ["maps", "lean", "sky", "dome", "domeLight"] as const) {
      gl.bindTexture(gl.TEXTURE_2D, this.textures[sheet]);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    }
    // What the wind bends in from beyond the painting's edge is its mirror image.
    gl.bindTexture(gl.TEXTURE_2D, this.textures.painting);
    for (const way of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, way, gl.MIRRORED_REPEAT);
    // The clouds go round and round.
    gl.bindTexture(gl.TEXTURE_2D, this.textures.sky);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    this.skyWidth = sheets.sky.naturalWidth;
    this.weather = new Weather(place, dark, random);
    this.lights = new Lights(place, random);
    this.observatory = new Observatory(place.dome, random);
    this.birds = new Birds(place.roosts ?? [], place.size.width, random);
    this.scene.use();
    this.setWhatStays();
  }

  resize(width: number, height: number) {
    this.pane = { width, height };
  }

  draw(frame: SceneFrame) {
    const { kit, pane, weather, textures, lights, observatory, birds } = this;
    const { size } = this.place;
    const { gl } = kit;
    const look = frame.look;
    weather.step(frame);
    observatory.step(frame.dt);
    lights.step(frame.dt, (x) => weather.gustAt(x / size.width), observatory.climbing);
    birds.step(frame.dt);
    // As CSS shows the quiet painting: covering the pane, held to its right edge.
    const cover = max(pane.width / size.width, pane.height / size.height);
    const seen = { width: pane.width / cover / size.width, height: pane.height / cover / size.height };
    const view = [1 - seen.width, (1 - seen.height) / 2, seen.width, seen.height] as const;
    // A slow push in and out, leaning a little to each side.
    const t = weather.time;
    const push = 0.052 * (0.5 - 0.5 * cos((2 * PI * min(t, 1e6)) / 150)) * look;
    const pan = [0.009 * sin(t * 0.047) * min(1, push / 0.02), 0.004 * sin(t * 0.031) * min(1, push / 0.02)];

    kit.into(null);
    gl.disable(gl.BLEND);
    const { scene, snow, sprites } = this;
    scene.use();
    scene.sampler("uPainting", 0, textures.painting);
    scene.sampler("uMaps", 1, textures.maps);
    scene.vec4("uView", view);
    scene.vec2("uSize", size.width, size.height);
    scene.vec4("uCamera", [push, pan[0]!, pan[1]!, look]);
    scene.float("uTime", t);
    scene.float("uDark", this.dark ? 1 : 0);
    scene.vec4("uWind", [weather.breeze, weather.gust, weather.drift / 220, weather.gathered]);
    scene.vec4("uBough", weather.spring);
    scene.vec4("uCar", [weather.headlights[0], weather.headlights[1], weather.headlights[2] * look, 0]);
    scene.float("uFlash", weather.flash);
    scene.sampler("uSky", 2, textures.sky);
    scene.sampler("uDome", 3, textures.dome);
    scene.sampler("uLampIds", 4, textures.lampIds);
    scene.vec4("uClouds", [weather.clouds, weather.clouds * 0.45, this.place.sky.meet, t]);
    scene.vec4("uLamps", lights.values);
    scene.sampler("uDomeLight", 5, textures.domeLight);
    scene.sampler("uLean", 6, textures.lean);
    // Settling down, the dome and the telescope are back where they were painted by the time you are.
    const up = AT_REST.up + (observatory.up - AT_REST.up) * look;
    scene.vec4("uDomeNow", [observatory.turn * look * RADIANS, up * RADIANS, observatory.lamp * look, 0]);
    kit.drawFull();

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    const window_ = { width: max(pane.width, window.innerWidth), height: max(pane.height, window.innerHeight) };
    const flakes = Math.floor(min(MOST_FLAKES, (window_.width * window_.height) / (this.dark ? 620 : 420)));
    snow.use();
    snow.sampler("uPainting", 0, textures.painting);
    snow.sampler("uMaps", 1, textures.maps);
    snow.sampler("uShapes", 2, textures.shapes);
    snow.vec4("uView", view);
    snow.vec2("uPane", pane.width, pane.height);
    snow.vec2("uBox", window_.width + 120, window_.height + 120);
    const at = (gl.canvas as HTMLCanvasElement).getBoundingClientRect();
    snow.vec2("uAt", at.left, at.top);
    snow.float("uTime", t);
    snow.float("uDrift", weather.drift);
    // As much as the everyday scene has, and more as you look.
    snow.float("uMany", (0.3 + 0.7 * look) * weather.snowing * 1.08);
    snow.float("uCount", flakes);
    snow.float("uGrow", min(1.35, max(0.95, window_.height / 1000)));
    snow.float("uDark", this.dark ? 1 : 0);
    kit.drawQuads(flakes);

    sprites.use();
    sprites.sampler("uMaps", 1, textures.maps);
    sprites.vec4("uView", view);
    sprites.vec2("uPane", pane.width, pane.height);
    sprites.vec2("uPixels", gl.canvas.width, gl.canvas.height);
    const project = (x: number, y: number, near: number): [number, number, number] => {
      // The inverse of what the scene's shader does to a point this near.
      const zoom = 1 - push * (0.25 + near);
      const px = (x / size.width - EYE.x * (1 - zoom) - pan[0]! * (near - 0.2)) / zoom;
      const py = (y / size.height - EYE.y * (1 - zoom) - pan[1]! * (near - 0.2)) / zoom;
      return [((px - view[0]) / view[2]) * pane.width, ((py - view[1]) / view[3]) * pane.height, cover];
    };
    let count = weather.write(this.values, MOST_SPRITES, project);
    for (const { x, y, size, wings, strength } of birds.inTheAir()) {
      if (count === MOST_SPRITES) break;
      const [px, py, scale] = project(x, y, BIRDS_NEAR);
      const r = max(3.4, size * scale);
      this.values.set([px, py, r, r, 0, wings, 0, 0, BIRDS_NEAR, 3, strength * 0.85, 0], count++ * SPRITE_STRIDE);
    }
    kit.drawSprites(this.values, count);
  }

  /** What about the dome and the sky never changes. */
  private setWhatStays() {
    const { scene, place, skyWidth } = this;
    const { dome, sky, size } = place;
    for (const [name, value] of Object.entries(domeFacts(dome))) scene.vec4(name, value);
    scene.vec4("uSkySheet", [skyWidth, sky.band, sky.mask, size.width]);
    scene.vec2("uSkyBand", sky.from, sky.squeeze);
  }

  dispose() {
    this.kit.dispose();
    // Each look has a canvas of its own, and browsers keep only a few WebGL contexts (an iPhone the
    // fewest), so it is given back at once rather than whenever the canvas is collected.
    const { gl } = this.kit;
    window.setTimeout(() => {
      if (!(gl.canvas as HTMLCanvasElement).isConnected) gl.getExtension("WEBGL_lose_context")?.loseContext();
    });
  }
}

/** The near flakes' shapes side by side, for the snow's shader. */
function shapeStrip(random: () => number): HTMLCanvasElement {
  const shapes = drawShapes(random, false, 64);
  const strip = document.createElement("canvas");
  strip.width = 64 * shapes.length;
  strip.height = 64;
  const brush = strip.getContext("2d")!;
  for (const [index, shape] of shapes.entries()) brush.drawImage(shape, index * 64, 0);
  return strip;
}
