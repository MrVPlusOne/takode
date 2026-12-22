import { useEffect, useState } from "react";
import { create } from "zustand";
import { isQuietAt, type QuietModeState, type QuietModeView } from "../../shared/quiet-mode.js";
import { fetchQuietMode, saveQuietMode } from "../api/quiet-mode.js";

/**
 * Quiet mode as this browser knows it: the server owns it (`server/quiet-mode.ts`), tells every browser
 * of a change (`quiet_mode_updated`) and withholds the alert sounds itself. The browser shows it, and
 * keeps quiet what it would sound on its own: a desktop popup's system sound and Voiceback.
 */
export const useQuietModeStore = create<QuietModeView>(() => ({ quiet: null, usualReturnAt: null }));

/** Longer timeouts fire at once; the state is looked at again then. */
const MAX_TIMER_MS = 24 * 3_600_000;

export function isQuietNow(): boolean {
  return isQuietAt(useQuietModeStore.getState().quiet, Date.now());
}

/** The quiet mode that is on, or null; redrawn when it ends by itself. */
export function useQuietMode(): QuietModeState | null {
  const quiet = useQuietModeStore((state) => state.quiet);
  const [now, setNow] = useState(() => Date.now());
  const until = quiet?.until;
  useEffect(() => {
    if (until === undefined || until <= Date.now()) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(until - Date.now() + 50, MAX_TIMER_MS));
    return () => window.clearTimeout(timer);
  }, [until, now]);
  return isQuietAt(quiet, Date.now()) ? quiet : null;
}

export async function turnQuietOn(until?: number): Promise<void> {
  useQuietModeStore.setState(await saveQuietMode({ on: true, ...(until !== undefined ? { until } : {}) }));
}

export async function turnQuietOff(): Promise<void> {
  useQuietModeStore.setState(await saveQuietMode({ on: false }));
}

/** Reads the state when the app loads and comes back on screen, in case a change was missed meanwhile. */
export function installQuietMode(): () => void {
  const refresh = () => {
    if (document.visibilityState !== "visible") return;
    fetchQuietMode()
      .then((view) => useQuietModeStore.setState(view))
      .catch((error) => console.warn("[quiet-mode] Could not read quiet mode:", error));
  };
  refresh();
  window.addEventListener("focus", refresh);
  document.addEventListener("visibilitychange", refresh);
  return () => {
    window.removeEventListener("focus", refresh);
    document.removeEventListener("visibilitychange", refresh);
  };
}
