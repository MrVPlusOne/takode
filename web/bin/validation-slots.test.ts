import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  agentBrowserSession,
  devServerSlot,
  presetValidationSettings,
  REDUCED_MOTION_ARG,
  reducedMotion,
  validationServerEnv,
} from "./validation-slots.js";

describe("validation slot mapping", () => {
  // Parallel lease holders rely on this mapping to never share a port, a HOME
  // or a browser, and no slot may land on the live server or `make dev` ports.
  it("gives every slot its own ports, state and browser session", () => {
    const slots = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(devServerSlot);
    const ports = slots.flatMap((slot) => [slot.backendPort, slot.vitePort]);

    expect(new Set(ports).size).toBe(ports.length);
    expect(ports).not.toContain(3456);
    expect(ports).not.toContain(3457);
    expect(ports).not.toContain(5174);
    expect(new Set(slots.map((slot) => slot.home)).size).toBe(slots.length);
    expect(new Set([1, 2, 3].map(agentBrowserSession)).size).toBe(3);
  });

  it("keeps a slot's HOME inside its own state directory", () => {
    expect(devServerSlot(2)).toEqual({
      slot: 2,
      backendPort: 3472,
      vitePort: 5182,
      stateDir: "/tmp/takode-validation/dev-server-2",
      home: "/tmp/takode-validation/dev-server-2/home",
    });
  });
});

describe("validation server environment", () => {
  const inherited = {
    PATH: "/usr/bin",
    COMPANION_SESSION_ID: "live-session",
    TAKODE_REMOTE_HOST: "1",
    OPENAI_API_KEY: "live-key",
    GEMINI_API_KEY: "live-gemini-key",
  };

  // Slots must never spend the user's live OpenAI or Gemini key: an inherited key
  // is replaced by the test key, and the live server's identity is dropped. The
  // backend listens on loopback only, since a validation server has no login.
  it("uses the test keys in place of any inherited OpenAI and Gemini keys", () => {
    const env = validationServerEnv(inherited, devServerSlot(2), { openAI: "test-key", gemini: "gemini-test-key" });
    expect(env).toEqual({
      PATH: "/usr/bin",
      OPENAI_API_KEY: "test-key",
      GEMINI_API_KEY: "gemini-test-key",
      HOME: "/tmp/takode-validation/dev-server-2/home",
      PORT: "3472",
      COMPANION_HOST: "127.0.0.1",
      NODE_ENV: "development",
    });
  });

  // Without a test key the slot gets no key at all, so its voice and Read
  // aloud fail visibly instead of quietly using the live key.
  it("leaves the slot without a key when no test key is set", () => {
    const env = validationServerEnv(inherited, devServerSlot(2), { openAI: null, gemini: null });
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.GEMINI_API_KEY).toBeUndefined();
  });
});

// Validation screenshots should show the user's everyday look (Ink & Paper), so a slot's server
// starts with it; a value the slot's HOME already has (someone switched it) stays.
describe("validation settings preset", () => {
  it("sets the Ink & Paper background unless the slot already chose one", async () => {
    const home = await mkdtemp(join(tmpdir(), "validation-home-"));
    const settingsPath = join(home, ".companion", "settings.json");
    try {
      await presetValidationSettings(home);
      expect(JSON.parse(await readFile(settingsPath, "utf-8"))).toEqual({ scenicBackground: "ink" });

      await writeFile(settingsPath, JSON.stringify({ scenicBackground: "off", serverId: "x" }));
      await presetValidationSettings(home);
      expect(JSON.parse(await readFile(settingsPath, "utf-8"))).toEqual({ scenicBackground: "off", serverId: "x" });

      await mkdir(join(home, ".companion"), { recursive: true });
      await writeFile(settingsPath, JSON.stringify({ serverId: "y" }));
      await presetValidationSettings(home);
      expect(JSON.parse(await readFile(settingsPath, "utf-8"))).toEqual({ scenicBackground: "ink", serverId: "y" });
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});

// Headless Chrome here paints in software; Takode's living scenic painting kept about 4.5 CPUs busy
// in a validation browser left open. Slot browsers start with reduced motion (a still painting),
// joined to the caller's own browser args, unless TAKODE_BROWSER_MOTION=1 asks for motion.
describe("validation browser reduced motion", () => {
  it("adds the switch to the caller's args or to AGENT_BROWSER_ARGS", () => {
    expect(reducedMotion(["open", "x"], {}).env.AGENT_BROWSER_ARGS).toBe(REDUCED_MOTION_ARG);
    expect(reducedMotion(["open", "x"], { AGENT_BROWSER_ARGS: "--no-sandbox" }).env.AGENT_BROWSER_ARGS).toBe(
      `--no-sandbox,${REDUCED_MOTION_ARG}`,
    );
    expect(reducedMotion(["--args", "--blink-settings=primaryHoverType=2", "open", "x"], {}).args).toEqual([
      "--args",
      `--blink-settings=primaryHoverType=2,${REDUCED_MOTION_ARG}`,
      "open",
      "x",
    ]);
    expect(reducedMotion(["--args=--a", "open"], {}).args[0]).toBe(`--args=--a,${REDUCED_MOTION_ARG}`);
    const motion = reducedMotion(["open", "x"], { TAKODE_BROWSER_MOTION: "1" });
    expect(motion).toEqual({ args: ["open", "x"], env: { TAKODE_BROWSER_MOTION: "1" } });
  });
});
