import { readdirSync, readFileSync } from "node:fs";
import sharp from "sharp";
import { defineConfig, type Plugin } from "vite";
import { bankAt, cloudsAt, mistAt } from "./src/site-scenes/mist-edge.js";

/**
 * Builds the landing page's scenery (src/site-scenes): Takode's scenic themes as one classic script,
 * with their pictures beside it, so the page always shows the themes as the app has them.
 */

/** The scenes' runner reads the app's store only to slow down while a reply arrives; the page has none. */
const STAND_INS: Record<string, string> = {
  store: "export const useStore = Object.assign(() => undefined, { subscribe: () => () => {}, getState: () => ({}) });",
  react: "export const useSyncExternalStore = () => undefined;",
};

function standIns(): Plugin {
  const prefix = "\0site-scenes:";
  return {
    name: "site-scenes-stand-ins",
    enforce: "pre",
    resolveId(source) {
      if (source.endsWith("/store.js")) return `${prefix}store`;
      return source === "react" ? `${prefix}react` : null;
    },
    load: (id) => (id.startsWith(prefix) ? STAND_INS[id.slice(prefix.length)] : null),
  };
}

/** Draws the mist into the script (`mist-strips.ts`): masks have only their alpha, clouds are white. */
function mistStrips(): Plugin {
  const [width, height] = [512, 256];
  const strip = async (solid: (x: number, y: number) => number, shade: number) => {
    const pixels = Buffer.alloc(width * height * 4, shade);
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++)
        pixels[(y * width + x) * 4 + 3] = Math.round(255 * solid(x / width, y / (height - 1)));
    const picture = sharp(pixels, { raw: { width, height, channels: 4 } }).webp({ alphaQuality: 100 });
    return `data:image/webp;base64,${(await picture.toBuffer()).toString("base64")}`;
  };
  return {
    name: "site-scenes-mist",
    enforce: "pre",
    async load(id) {
      if (!id.endsWith("/site-scenes/mist-strips.ts")) return null;
      const strips = { edge: await strip(mistAt, 0), bank: await strip(bankAt, 0), clouds: await strip(cloudsAt, 255) };
      return `export const MIST_STRIPS = ${JSON.stringify(strips)};`;
    },
  };
}

/** The page is not served from a site's root, so its pictures lie beside it. */
function picturesBesideThePage(): Plugin {
  return {
    name: "site-scenes-pictures",
    enforce: "pre",
    transform: (code, id) => (id.includes("/scenic/") ? code.replaceAll("/scenic/", "./demo/scenes/") : null),
    generateBundle() {
      for (const name of readdirSync("public/scenic")) {
        if (name.startsWith("ink-tex-")) continue;
        this.emitFile({ type: "asset", fileName: name, source: readFileSync(`public/scenic/${name}`) });
      }
    },
  };
}

export default defineConfig({
  base: "./",
  publicDir: false,
  plugins: [standIns(), mistStrips(), picturesBesideThePage()],
  build: {
    outDir: "../site/demo/scenes",
    emptyOutDir: true,
    modulePreload: false,
    lib: {
      entry: "src/site-scenes/main.ts",
      formats: ["iife"],
      name: "TakodeScenesBundle",
      fileName: () => "scenes.js",
    },
  },
});
