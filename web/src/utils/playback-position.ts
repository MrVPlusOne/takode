import { scopedGetItem, scopedSetItem } from "./scoped-storage.js";

/**
 * Where each video or audio file was last left, so opening it again goes on from there: after its
 * viewer closed, in a window of its own, or later. Kept in this browser, for the newest files.
 */

const KEY = "cc-playback-positions";
const MAX_FILES = 50;
/** So near its start or end, a file starts over. */
const EDGE_SECONDS = 5;

/** Names a file's contents: a film rendered again under the same name starts over. */
export function playbackKey(path: string, version: string): string {
  return `${path}|${version}`;
}

/** Where to go on in a file, in seconds; 0 when it starts over. */
export function playbackPosition(key: string): number {
  return readPositions().find(([saved]) => saved === key)?.[1] ?? 0;
}

/** Remembers where a file is; its start and end mean starting over. */
export function savePlaybackPosition(key: string, seconds: number, duration: number): void {
  const others = readPositions().filter(([saved]) => saved !== key);
  const startsOver = seconds < EDGE_SECONDS || seconds > duration - EDGE_SECONDS;
  const positions = startsOver ? others : [[key, Math.round(seconds * 10) / 10] as const, ...others];
  scopedSetItem(KEY, JSON.stringify(positions.slice(0, MAX_FILES)));
}

function readPositions(): (readonly [string, number])[] {
  try {
    const saved: unknown = JSON.parse(scopedGetItem(KEY) ?? "[]");
    if (!Array.isArray(saved)) return [];
    return saved.filter((entry) => typeof entry?.[0] === "string" && typeof entry[1] === "number");
  } catch (error) {
    console.warn("[playback-position] Unreadable positions, starting over:", error);
    return [];
  }
}
