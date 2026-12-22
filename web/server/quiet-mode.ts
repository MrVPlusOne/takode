/**
 * Quiet mode: one switch for this server that silences every Takode notification on every device, on
 * for a chosen time or until turned off. The user sets it in the UI, an agent with `takode quiet`, and
 * an absence the user announced (`takode user away`) turns it on until the same time.
 *
 * `maySound` is the one question every alert asks before it makes a sound, for computers and phones
 * alike: the bridge drops the sound it would send browsers (`attention_alert`), and the phone alerts
 * (`pushover.ts`) wait. A phone cannot be told to show an alert silently, so what still needs the user
 * comes as one alert when quiet mode ends, or once they leave Takode if they are in it then. Nothing else changes:
 * results and questions arrive, count and show as usual.
 *
 * Kept in `~/.companion/quiet-mode.json`, so a restart during the night stays quiet.
 */

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { isQuietAt, type QuietModeSource, type QuietModeState } from "../shared/quiet-mode.js";

/**
 * Two agents may record the same announced absence. After the user turns quiet mode off by hand, an
 * absence doesn't turn it on again this soon; later it is a new one ("going to sleep now").
 */
const TURNED_OFF_GRACE_MS = 5 * 60_000;
/** setTimeout fires at once for longer waits; the end is checked again after this. */
const MAX_TIMER_MS = 24 * 3_600_000;
const DEFAULT_FILE = join(homedir(), ".companion", "quiet-mode.json");

export interface QuietModeDeps {
  filePath?: string;
  now?: () => number;
}

type Listener = (state: QuietModeState | null) => void;

export class QuietMode {
  private state: QuietModeState | null = null;
  private turnedOffAt = -Infinity;
  /** When it last ended, by itself or by hand. */
  private endedAt = 0;
  private readonly filePath: string;
  private readonly now: () => number;
  private readonly listeners = new Set<Listener>();
  private endTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingWrite: Promise<void> = Promise.resolve();

  constructor(deps: QuietModeDeps = {}) {
    this.filePath = deps.filePath ?? DEFAULT_FILE;
    this.now = deps.now ?? Date.now;
  }

  async load(): Promise<void> {
    try {
      const parsed = JSON.parse(await readFile(this.filePath, "utf-8")) as { quiet?: unknown };
      if (isState(parsed.quiet) && isQuietAt(parsed.quiet, this.now())) this.state = parsed.quiet;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        console.warn("[quiet-mode] Unreadable state, starting with sounds on:", error);
      }
    }
    this.armEnd();
  }

  /** The state while it is on, else null. */
  current(): QuietModeState | null {
    return isQuietAt(this.state, this.now()) ? this.state : null;
  }

  /** When quiet mode last ended; 0 when it hasn't since the server started. */
  lastEndedAt(): number {
    return this.endedAt;
  }

  /** Turns it on until `until`, or until turned off without one. Replaces what was set before. */
  turnOn(until: number | undefined, by: QuietModeSource): QuietModeState {
    const state: QuietModeState = { since: this.now(), ...(until !== undefined ? { until } : {}), by };
    this.set(state);
    return state;
  }

  /** Turns it off by hand. Returns whether it was on. */
  turnOff(): boolean {
    const wasOn = this.current() !== null;
    this.turnedOffAt = this.now();
    if (this.state) this.set(null);
    return wasOn;
  }

  /**
   * The user announced an absence until `until`: quiet until then. A quiet mode someone set that lasts
   * longer stays.
   */
  followAway(until: number): void {
    if (this.now() - this.turnedOffAt < TURNED_OFF_GRACE_MS) return;
    const current = this.current();
    if (current && current.by !== "away" && (current.until === undefined || current.until >= until)) return;
    this.turnOn(until, "away");
  }

  /** The user is back early: an absence's quiet mode ends with it, one set on its own stays. */
  followBack(): void {
    if (this.current()?.by === "away") this.set(null);
  }

  /** Hears every change, with the state or null; returns how to stop. */
  onChange(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  destroy(): void {
    if (this.endTimer) clearTimeout(this.endTimer);
    this.endTimer = null;
    this.listeners.clear();
  }

  /** Waits for pending saves (tests and shutdown). */
  async flush(): Promise<void> {
    await this.pendingWrite;
  }

  private set(state: QuietModeState | null): void {
    if (this.state && !state) this.endedAt = this.now();
    this.state = state;
    this.save();
    this.armEnd();
    for (const listener of this.listeners) {
      try {
        listener(state);
      } catch (error) {
        console.error("[quiet-mode] Listener failed:", error);
      }
    }
  }

  private armEnd(): void {
    if (this.endTimer) clearTimeout(this.endTimer);
    this.endTimer = null;
    if (this.state?.until === undefined) return;
    const wait = Math.min(Math.max(0, this.state.until - this.now()), MAX_TIMER_MS);
    this.endTimer = setTimeout(() => (this.current() ? this.armEnd() : this.set(null)), wait);
    this.endTimer.unref?.();
  }

  private save(): void {
    const text = `${JSON.stringify({ version: 1, quiet: this.state })}\n`;
    this.pendingWrite = this.pendingWrite
      .then(async () => {
        await mkdir(dirname(this.filePath), { recursive: true });
        const temp = `${this.filePath}.tmp`;
        await writeFile(temp, text, "utf-8");
        await rename(temp, this.filePath);
      })
      .catch((error) => console.error("[quiet-mode] Save failed:", error));
  }
}

let active: QuietMode | null = null;

/** The server's quiet mode, which `maySound` asks; null (tests) lets everything sound. */
export function setQuietMode(quietMode: QuietMode | null): void {
  active = quietMode;
}

/** Whether a Takode notification may make a sound now, on any device. */
export function maySound(): boolean {
  return !active?.current();
}

function isState(value: unknown): value is QuietModeState {
  const state = value as QuietModeState | null | undefined;
  return (
    !!state &&
    Number.isFinite(state.since) &&
    (state.until === undefined || Number.isFinite(state.until)) &&
    (state.by === "user" || state.by === "agent" || state.by === "away")
  );
}
