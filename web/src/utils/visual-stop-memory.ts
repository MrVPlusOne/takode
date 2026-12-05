/**
 * Remembers, on this device, the visuals the frame supervisor stopped (they hung, crashed or
 * kept the processor busy), so they show as a still picture instead of running again.
 *
 * Running a visual again with Run forgets its entry; if it fails again, it is remembered again.
 */
import { setLocalStorageItem } from "./scoped-storage.js";

const FAILED_KEY = "takode:visual-failed-v2";
const MAX_REMEMBERED = 100;

type FailedEntry = { hash: string; reason: string };

function readJson<T>(key: string, valid: (value: unknown) => value is T): T[] {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "[]") as unknown;
    return Array.isArray(value) ? value.filter(valid) : [];
  } catch {
    return [];
  }
}

// Storage full or blocked: the guard degrades to this page load only.
function writeJson(key: string, list: unknown[]): void {
  setLocalStorageItem(key, JSON.stringify(list.slice(-MAX_REMEMBERED)));
}

const isEntry = (value: unknown): value is FailedEntry =>
  !!value && typeof (value as FailedEntry).hash === "string" && typeof (value as FailedEntry).reason === "string";

const memory = new Map<string, string>();

function failed(): FailedEntry[] {
  return readJson(FAILED_KEY, isEntry);
}

function remember(hash: string, reason: string): void {
  memory.set(hash, reason);
  writeJson(FAILED_KEY, [...failed().filter((entry) => entry.hash !== hash), { hash, reason }]);
}

/** Why this visual was stopped on this device, or null when it may run. */
export function visualStopReason(hash: string): string | null {
  return memory.get(hash) ?? failed().find((entry) => entry.hash === hash)?.reason ?? null;
}

/** Remember a visual Takode stopped, so this device shows it as a still picture from now on. */
export function rememberVisualStopped(hash: string, reason: string): void {
  remember(hash, reason);
}

/** The user tapped Run: forget the earlier failure. */
export function forgetVisualFailure(hash: string): void {
  memory.delete(hash);
  writeJson(
    FAILED_KEY,
    failed().filter((entry) => entry.hash !== hash),
  );
}
