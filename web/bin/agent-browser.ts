#!/usr/bin/env bun
// Must stay the first import: it restores the caller's working directory.
import "./caller-cwd.js";
import { type ChildProcess, spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, open } from "node:fs/promises";
import { delimiter, resolve } from "node:path";
import { INSTALLED_CLI_WRAPPER_MARKER } from "../server/cli-wrapper-paths.js";
import { optimizeAgentImageFile } from "../server/image-optimizer.js";
import { AGENT_BROWSER_LEASE, agentBrowserSession, findHeldSlot, reducedMotion } from "./validation-slots.js";

const TAKODE_ORIGINAL_FLAG = "--takode-original";
const SCREENSHOT_COMMAND = "screenshot";
const GLOBAL_OPTIONS_WITH_VALUES = new Set([
  "--base-url",
  "--browser",
  "--host",
  "--port",
  "--profile",
  "--session",
  "--storage-state",
  "--target",
  "--timeout",
  "--url",
  "--user-data-dir",
  "--viewport",
]);

async function main(): Promise<void> {
  const delegate = await findDelegate();
  if (!delegate) {
    console.error("agent-browser: real agent-browser binary not found on PATH (only Takode wrappers)");
    process.exit(127);
  }
  const slotted = await slotSessionEnv(process.argv.slice(2));
  const { args, env } =
    slotted.slot === null
      ? { args: process.argv.slice(2), env: slotted.env }
      : reducedMotion(process.argv.slice(2), slotted.env);

  const screenshotIndex = findScreenshotCommandIndex(args);
  if (screenshotIndex === null) {
    const code = await runDelegate(delegate, args, env);
    process.exit(code);
  }

  wakeDisplayForCapture();
  const cleanedArgs = args.filter((arg) => arg !== TAKODE_ORIGINAL_FLAG);
  if (args.includes(TAKODE_ORIGINAL_FLAG) || process.env.TAKODE_AGENT_BROWSER_ORIGINAL === "1") {
    const code = await runDelegate(delegate, cleanedArgs, env);
    process.exit(code);
  }

  const callerRequestedJson = hasJsonFlag(cleanedArgs);
  const delegateArgs = callerRequestedJson ? cleanedArgs : [...cleanedArgs, "--json"];
  const result = await runDelegateCaptured(delegate, delegateArgs, env);
  if (result.code !== 0) {
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    process.exit(result.code);
  }

  let payload: AgentBrowserScreenshotPayload;
  try {
    payload = JSON.parse(result.stdout.trim()) as AgentBrowserScreenshotPayload;
  } catch {
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    console.error("agent-browser: screenshot delegate did not return JSON, cannot optimize output path");
    process.exit(1);
  }

  const screenshotPath = payload?.data?.path;
  if (!screenshotPath) {
    if (result.stderr) process.stderr.write(result.stderr);
    console.error("agent-browser: screenshot JSON did not include data.path, cannot optimize output path");
    process.exit(1);
  }

  const optimized = await optimizeAgentImageFile(screenshotPath);
  const outputPayload = {
    ...payload,
    data: {
      ...payload.data,
      path: optimized.outputPath,
      originalPath: optimized.inputPath,
      takodeOptimized: {
        outputPath: optimized.outputPath,
        alreadyOptimized: optimized.alreadyOptimized,
        resized: optimized.resized,
        reencoded: optimized.reencoded,
        before: optimized.before,
        after: optimized.after,
      },
    },
  };

  if (result.stderr) process.stderr.write(result.stderr);
  if (callerRequestedJson) {
    process.stdout.write(`${JSON.stringify(outputPayload)}\n`);
    return;
  }

  process.stdout.write(`${optimized.outputPath}\n`);
}

interface AgentBrowserScreenshotPayload {
  success?: boolean;
  data?: {
    path?: string;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/**
 * Find the real agent-browser on PATH, skipping every Takode wrapper rather than
 * only this home's: a validation slot's sessions have both the live and the
 * slot's `~/.companion/bin` on PATH, and two wrappers that each skip only
 * themselves call each other forever.
 */
async function findDelegate(): Promise<string | null> {
  const entries = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  for (const entry of entries) {
    const candidate = resolve(entry, "agent-browser");
    try {
      await access(candidate, constants.X_OK);
    } catch {
      continue;
    }
    if (!(await isTakodeWrapper(candidate))) return candidate;
  }
  return null;
}

async function isTakodeWrapper(path: string): Promise<boolean> {
  const file = await open(path, "r");
  try {
    const head = Buffer.alloc(256);
    const { bytesRead } = await file.read(head, 0, head.length, 0);
    return head.subarray(0, bytesRead).toString("utf-8").includes(INSTALLED_CLI_WRAPPER_MARKER);
  } finally {
    await file.close();
  }
}

/**
 * Parallel lease holders must not share a browser, so a caller holding an
 * agent-browser slot drives that slot's session unless it chose one itself.
 */
async function slotSessionEnv(args: string[]): Promise<{ env: NodeJS.ProcessEnv; slot: number | null }> {
  const choseSession = args.some((arg) => arg === "--session" || arg.startsWith("--session="));
  if (choseSession || process.env.AGENT_BROWSER_SESSION) return { env: process.env, slot: null };
  try {
    const slot = await findHeldSlot(AGENT_BROWSER_LEASE);
    return slot === null
      ? { env: process.env, slot }
      : { env: { ...process.env, AGENT_BROWSER_SESSION: agentBrowserSession(slot) }, slot };
  } catch (err) {
    console.error(`agent-browser: could not look up your agent-browser lease slot: ${(err as Error).message}`);
    return { env: process.env, slot: null };
  }
}

function hasJsonFlag(args: string[]): boolean {
  return args.some((arg) => arg === "--json" || arg.startsWith("--json="));
}

function findScreenshotCommandIndex(args: string[]): number | null {
  for (let index = 0; index < args.length; ) {
    const arg = args[index];
    if (!arg) return null;
    if (arg === SCREENSHOT_COMMAND) return index;
    if (arg === "--") {
      return args[index + 1] === SCREENSHOT_COMMAND ? index + 1 : null;
    }
    if (arg === TAKODE_ORIGINAL_FLAG) {
      index += 1;
      continue;
    }
    if (!arg.startsWith("-")) return null;
    if (optionTakesValue(arg) && args[index + 1]) {
      index += 2;
      continue;
    }
    index += 1;
  }
  return null;
}

function optionTakesValue(arg: string): boolean {
  if (arg.includes("=")) return false;
  return GLOBAL_OPTIONS_WITH_VALUES.has(arg);
}

/**
 * Headless Chrome on macOS paces frames from the display, so while the display
 * sleeps a screenshot waits forever for a frame. Declaring user activity wakes
 * the display (the lock screen is enough) and lets the capture complete.
 */
function wakeDisplayForCapture(): void {
  if (process.platform !== "darwin") return;
  const child = spawn("caffeinate", ["-u", "-t", "2"], { stdio: "ignore" });
  child.on("error", (err) => {
    console.error(`agent-browser: could not wake the display before the screenshot: ${err.message}`);
  });
  child.unref();
}

/** Pass termination signals on, so killing the wrapper does not orphan a hung delegate. */
function forwardTerminationSignals(child: ChildProcess): void {
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => child.kill(signal));
  }
}

function runDelegate(delegate: string, args: string[], env: NodeJS.ProcessEnv): Promise<number> {
  return new Promise((resolveCode) => {
    const child = spawn(delegate, args, { stdio: "inherit", env });
    forwardTerminationSignals(child);
    child.on("error", (err) => {
      console.error(`agent-browser: failed to run ${delegate}: ${(err as Error).message}`);
      resolveCode(127);
    });
    child.on("close", (code, signal) => {
      if (signal) resolveCode(128);
      else resolveCode(code ?? 0);
    });
  });
}

function runDelegateCaptured(
  delegate: string,
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolveResult) => {
    const child = spawn(delegate, args, { stdio: ["ignore", "pipe", "pipe"], env });
    forwardTerminationSignals(child);
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr?.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", (err) => {
      resolveResult({ code: 127, stdout, stderr: `agent-browser: failed to run ${delegate}: ${err.message}\n` });
    });
    child.on("close", (code, signal) => {
      resolveResult({ code: signal ? 128 : (code ?? 0), stdout, stderr });
    });
  });
}

main().catch((err) => {
  console.error(`agent-browser: ${(err as Error).message}`);
  process.exit(1);
});
