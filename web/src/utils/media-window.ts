import { isTouchDevice } from "./mobile.js";

/**
 * A video or audio file in a window of its own, showing only its player, so it plays on beside the
 * conversation. It goes on where the file viewer left it (`playback-position.ts`).
 */

const MEDIA_WINDOW_PATH = "#/media";

/** A linked file as a window's address names it. */
export interface MediaWindowTarget {
  path: string;
  isRelative: boolean;
  sessionId?: string;
  /** Its contents, when known, so a film rendered again replaces the older one in an open window. */
  version?: string;
}

export function mediaWindowHash(target: MediaWindowTarget): string {
  const params = new URLSearchParams({ path: target.path });
  if (target.isRelative) params.set("relative", "1");
  if (target.sessionId) params.set("session", target.sessionId);
  if (target.version) params.set("v", target.version);
  return `${MEDIA_WINDOW_PATH}?${params}`;
}

/** The file a media window's hash names, or null for any other page. */
export function parseMediaWindowHash(hash: string): MediaWindowTarget | null {
  const [page, query = ""] = hash.split("?");
  const params = new URLSearchParams(query);
  const path = params.get("path");
  if (page !== MEDIA_WINDOW_PATH || !path) return null;
  return {
    path,
    isRelative: params.get("relative") === "1",
    sessionId: params.get("session") ?? undefined,
    version: params.get("v") ?? undefined,
  };
}

/** Whether this is a media window. */
export function inMediaWindow(): boolean {
  return parseMediaWindowHash(window.location.hash) !== null;
}

/** Whether this device has windows: a phone doesn't, and its Home Screen app would leave Takode instead. */
export function canOpenMediaWindow(): boolean {
  return !isTouchDevice();
}

/**
 * Opens the file in its own window, or brings forward the one showing it. The window takes the
 * picture's shape when known, at most as large as leaves the conversation in sight.
 */
export function openMediaWindow(target: MediaWindowTarget, picture?: { width: number; height: number }): void {
  const { width, height } = picture?.width && picture.height ? picture : { width: 1280, height: 720 };
  const scale = Math.min(1, (screen.availWidth * 0.6) / width, (screen.availHeight * 0.8) / height);
  const size = `width=${Math.round(width * scale)},height=${Math.round(height * scale)}`;
  const url = `${location.pathname}${location.search}${mediaWindowHash(target)}`;
  const name = `takode-media-${encodeURIComponent(`${target.sessionId ?? ""}:${target.path}`)}`;
  window.open(url, name, `popup,${size}`)?.focus();
}
