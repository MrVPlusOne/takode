/**
 * Looking at the scenery: Takode steps aside, the scene behind it takes the whole window and comes
 * fully alive, and one action brings everything back as it was. Whether you are looking is state of
 * this window alone. The scenes' runners read it to choose between their two levels: quiet and cheap
 * behind the conversation, everything they have while you look.
 */
import { useSyncExternalStore } from "react";

let looking = false;
/** How many scenes are on screen; without one there is nothing to look at. */
let scenes = 0;
const listeners = new Set<() => void>();

/** Whether the scenery has the window to itself right now. */
export function lookingAtScene(): boolean {
  return looking;
}

/** Opens or closes the look. It cannot open while no scene is on screen. */
export function setLookingAtScene(next: boolean): void {
  if (next === looking || (next && scenes === 0)) return;
  looking = next;
  tell();
}

/** A scene notes that it is on screen until it calls the returned function; without one the look ends. */
export function noteSceneOnScreen(): () => void {
  scenes += 1;
  tell();
  return () => {
    scenes -= 1;
    if (scenes === 0) looking = false;
    tell();
  };
}

export function useSceneOnScreen(): boolean {
  return useSyncExternalStore(onSceneLookChange, () => scenes > 0);
}

/**
 * Whether a conversation can be read right now: the page shows, and Takode has not stepped aside for
 * the scenery. What arrives while it cannot stays unread.
 */
export function conversationReadable(): boolean {
  return document.visibilityState === "visible" && !looking;
}

/** Calls back whenever `conversationReadable` may have changed. */
export function onConversationReadableChange(listener: () => void): () => void {
  document.addEventListener("visibilitychange", listener);
  const stop = onSceneLookChange(listener);
  return () => {
    document.removeEventListener("visibilitychange", listener);
    stop();
  };
}

function tell() {
  for (const listener of [...listeners]) listener();
}

export function onSceneLookChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useLookingAtScene(): boolean {
  return useSyncExternalStore(onSceneLookChange, lookingAtScene);
}

/** How long a scene takes to come fully alive, and to settle again, in seconds. */
const WAKE_SECONDS = 1.6;
const SETTLE_SECONDS = 0.5;

/**
 * How alive a scene is, from 0 (quiet, behind the conversation) to 1 (looked at), eased both ways.
 * A runner keeps one and updates it every frame with real seconds.
 */
export class SceneLookEase {
  private progress = 0;
  private last: number | null = null;

  update(now: number): number {
    const elapsed = this.last === null ? 0 : Math.max(0, now - this.last);
    this.last = now;
    this.progress = lookingAtScene()
      ? Math.min(1, this.progress + elapsed / WAKE_SECONDS)
      : Math.max(0, this.progress - elapsed / SETTLE_SECONDS);
    return this.progress * this.progress * (3 - 2 * this.progress);
  }
}
