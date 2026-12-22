import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { apiGet, getBase } from "./takode-core.js";

/**
 * Validation lease pools can hold several slots at once. Each slot number maps
 * to its own ports, state directory and browser session, so parallel holders
 * never share a server, a HOME or a browser.
 */

export const DEV_SERVER_LEASE = "dev-server:companion";
export const AGENT_BROWSER_LEASE = "agent-browser";
/** Address a slot's backend and Vite listen on (see `validationServerEnv`). */
export const VALIDATION_LISTEN_HOST = "127.0.0.1";

export interface DevServerSlot {
  slot: number;
  backendPort: number;
  vitePort: number;
  /** Owned by the slot's current holder: HOME, logs and the running-server record. */
  stateDir: string;
  /** HOME for the validation backend and Vite. */
  home: string;
}

/**
 * Resources of a `dev-server:companion` slot. The port ranges stay clear of the
 * live server (3456) and the default `make dev` ports (3457 and 5174).
 */
export function devServerSlot(slot: number): DevServerSlot {
  const stateDir = `/tmp/takode-validation/dev-server-${slot}`;
  return { slot, backendPort: 3470 + slot, vitePort: 5180 + slot, stateDir, home: `${stateDir}/home` };
}

/**
 * Environment for a slot's backend and Vite. Agent shells inherit the live
 * server's identity (server ID, frontend snapshot, supervision, session
 * credentials), which a validation server must not adopt. Its OpenAI and Gemini
 * calls use the user's test keys; an inherited OPENAI_API_KEY or GEMINI_API_KEY
 * may be a live key, so it is dropped, and without a test key the slot has none. The backend listens on
 * loopback only: a validation server has no login, so on a machine other people
 * can reach, such as a shared cluster node, an open port would hand them
 * sessions and terminals.
 */
export function validationServerEnv(
  inherited: NodeJS.ProcessEnv,
  res: DevServerSlot,
  testKeys: { openAI: string | null; gemini: string | null },
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = Object.fromEntries(
    Object.entries(inherited).filter(
      ([key]) =>
        !key.startsWith("COMPANION_") &&
        !key.startsWith("TAKODE_") &&
        key !== "OPENAI_API_KEY" &&
        key !== "GEMINI_API_KEY",
    ),
  );
  if (testKeys.openAI) env.OPENAI_API_KEY = testKeys.openAI;
  if (testKeys.gemini) env.GEMINI_API_KEY = testKeys.gemini;
  return {
    ...env,
    HOME: res.home,
    PORT: String(res.backendPort),
    COMPANION_HOST: VALIDATION_LISTEN_HOST,
    NODE_ENV: "development",
  };
}

/**
 * Settings a slot's server starts with unless its HOME already set them: the Ink & Paper scenic
 * background, the look the user has every day, so screenshots show what they see.
 */
export const VALIDATION_SETTING_DEFAULTS = { scenicBackground: "ink" } as const;

/** Add `VALIDATION_SETTING_DEFAULTS` to the slot's settings file, keeping every value already there. */
export async function presetValidationSettings(home: string): Promise<void> {
  const path = join(home, ".companion", "settings.json");
  let settings: Record<string, unknown> = {};
  try {
    settings = JSON.parse(await readFile(path, "utf-8"));
  } catch {}
  const merged = { ...VALIDATION_SETTING_DEFAULTS, ...settings };
  if (JSON.stringify(merged) === JSON.stringify(settings)) return;
  await mkdir(join(home, ".companion"), { recursive: true });
  await writeFile(path, `${JSON.stringify(merged, null, 2)}\n`);
}

/** agent-browser session name of an `agent-browser` slot. */
export function agentBrowserSession(slot: number): string {
  return `takode-browser-${slot}`;
}

/**
 * Slot the calling Takode session holds in `resourceKey`, or null when it holds
 * none or runs outside a Takode session. Throws when the server can't be asked.
 */
export async function findHeldSlot(resourceKey: string): Promise<number | null> {
  // Only the session's own env counts: the takode CLI's auth-file fallback can
  // exit the process, which a browser wrapper used outside Takode must not do.
  const sessionId = process.env.COMPANION_SESSION_ID;
  if (!sessionId || !process.env.COMPANION_AUTH_TOKEN) return null;
  const response = (await apiGet(getBase([]), `/resource-leases/${encodeURIComponent(resourceKey)}`)) as {
    resource: { leases: Array<{ slot: number; ownerSessionId: string }> };
  };
  return response.resource.leases.find((lease) => lease.ownerSessionId === sessionId)?.slot ?? null;
}

/** Chrome switch that makes pages see `prefers-reduced-motion: reduce`. */
export const REDUCED_MOTION_ARG = "--force-prefers-reduced-motion";

/**
 * Validation browsers (a caller holding an agent-browser slot) start with reduced motion: headless
 * Chrome here paints in software, and Takode's living scenic painting kept about 4.5 CPUs busy for
 * as long as a page stayed open. With reduced motion the painting is one still frame in the same
 * colours. The switch joins the caller's own `--args` (or AGENT_BROWSER_ARGS); setting
 * TAKODE_BROWSER_MOTION=1 leaves motion on for a check that is about motion. It takes effect when
 * the slot's browser starts.
 */
export function reducedMotion(args: string[], env: NodeJS.ProcessEnv): { args: string[]; env: NodeJS.ProcessEnv } {
  if (env.TAKODE_BROWSER_MOTION === "1") return { args, env };
  const index = args.findIndex((arg) => arg === "--args" || arg.startsWith("--args="));
  if (index >= 0) {
    const next = [...args];
    if (args[index] === "--args") {
      if (index + 1 < args.length) next[index + 1] = `${args[index + 1]},${REDUCED_MOTION_ARG}`;
    } else next[index] = `${args[index]},${REDUCED_MOTION_ARG}`;
    return { args: next, env };
  }
  const inherited = env.AGENT_BROWSER_ARGS?.trim();
  return {
    args,
    env: { ...env, AGENT_BROWSER_ARGS: inherited ? `${inherited},${REDUCED_MOTION_ARG}` : REDUCED_MOTION_ARG },
  };
}
