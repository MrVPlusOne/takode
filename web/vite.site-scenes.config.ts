import { readdirSync, readFileSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";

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
  plugins: [standIns(), picturesBesideThePage()],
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
