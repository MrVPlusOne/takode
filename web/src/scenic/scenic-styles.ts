/**
 * Scenic backgrounds: an optional appearance setting that sets Takode's views inside a
 * hand-painted scene without changing what any control does. Each style is a class on <html>
 * (`scenic scenic-<style>`) that re-tints the theme variables in light and dark and softens a few
 * stable surfaces, plus the painted scene behind the conversation and its own fanfares for a quest
 * finishing and a change landing. Off adds nothing.
 */
import type { ScenicBackground } from "../../shared/scenic-background.js";
import { useStore } from "../store.js";
import { reportedHeights } from "../utils/app-viewport.js";

export type ScenicStyle = Exclude<ScenicBackground, "off">;

export const SCENIC_STYLES: ReadonlyArray<{ id: ScenicStyle; label: string; blurb: string }> = [
  {
    id: "ink",
    label: "Ink & Paper",
    blurb: "An ink landscape washed in light ochre and blue, with a sea of clouds; ink by moonlight.",
  },
  {
    id: "rain",
    label: "Rainy Window",
    blurb: "A green street through rain-beaded glass; café lamps and fireworks at night.",
  },
  {
    id: "pond",
    label: "Jade Pond",
    blurb: "Koi among water lilies, seen from above; gold leaves on dark water at night.",
  },
  {
    id: "starfall",
    label: "Starfall",
    blurb: "A copper observatory on a snowy ridge at sunset; aurora and meteors at night.",
  },
];

/** Fired when a quest finishes, so the scene can celebrate it and lift its reading veil. */
export const SCENIC_REVEAL_EVENT = "scenic-reveal";

/** The active scenic style, or null when the setting is Off. */
export function useScenicStyle(): ScenicStyle | null {
  return useStore((state) => (state.scenicBackground === "off" ? null : state.scenicBackground));
}

export function getScenicStyle(): ScenicStyle | null {
  const background = useStore.getState().scenicBackground;
  return background === "off" ? null : background;
}

/**
 * Whether chat inputs get the typing feel: the Typing Effect setting, which by default plays it only
 * while a scenic background is on.
 */
export function useTypingEffectOn(): boolean {
  return useStore((state) => typingEffectOn(state));
}

export function getTypingEffectOn(): boolean {
  return typingEffectOn(useStore.getState());
}

function typingEffectOn({ typingEffect, scenicBackground }: { typingEffect: string; scenicBackground: string }) {
  return typingEffect === "always" || (typingEffect === "scenic" && scenicBackground !== "off");
}

/** What each typed key throws in the light or the dark theme (Settings > Appearance > Typing Effect). */
export function getTypingThrow(dark: boolean): import("../../shared/typing-effect.js").TypingThrow {
  return useStore.getState().typingThrows[dark ? "dark" : "light"];
}

/** Puts the classes for `background` on <html>, removing any other style's. */
export function applyScenicClass(background: ScenicBackground): void {
  const root = document.documentElement;
  for (const { id } of SCENIC_STYLES) root.classList.toggle(`scenic-${id}`, background === id);
  root.classList.toggle("scenic", background !== "off");
}

/**
 * Whether scenes show their tall painting, composed for phones and narrow windows, or the wide one. The
 * window decides, not the pane: the scenery can then grow from any pane over the whole window as one
 * picture, and resizing the panels never swaps it.
 */
export function windowIsTall(): boolean {
  // Not the height above a keyboard: typing must not swap the painting.
  return reportedHeights().page > window.innerWidth * 1.15;
}

/** Whether effects may move: never with reduced motion. */
export function scenicMotionAllowed(): boolean {
  return !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}
