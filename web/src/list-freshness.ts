import { useEffect, useState } from "react";
import { recordUiLogEvent } from "./utils/ui-log-sink.js";

/**
 * Whether the session list and the Threads list show the server's current state, for the note that
 * says they are catching up. They are read again every few seconds and on coming back to the page;
 * until that read lands, what is on screen is from before.
 */

/** Without a read for this long the list may be old: several polls in a row failed. */
const MAX_READ_AGE_MS = 15_000;
/** Catching up faster than this says nothing: most returns take under a second, and a note would only blink. */
const NOTE_AFTER_MS = 1_000;
const CHECK_MS = 500;

/** When the page last came back; what was read before may have changed while it was away. */
let returnedAt = 0;
/** When the latest read that landed was sent, and the latest one that didn't leave the socket's part out. */
let readAt = 0;
let fullReadAt = 0;
/** Since when the socket may be missing updates, as it says (`ws.ts`). */
let connectionDoubt: () => number | null = () => null;
/** Leaders' and sessions' own lists being read, by when that began. */
const detailReads = new Map<string, number>();

if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "hidden") returnedAt = Date.now();
  });
}

/** The session list as of `sentAt` is on screen; `full` when it holds what the socket otherwise delivers. */
export function noteSessionListRead(sentAt: number, { full }: { full: boolean }): void {
  readAt = Math.max(readAt, sentAt);
  if (full) fullReadAt = Math.max(fullReadAt, sentAt);
}

export function setConnectionDoubt(source: () => number | null): void {
  connectionDoubt = source;
}

/** What waits in a session is being read; false once that read ended. */
export function noteDetailRead(key: string, pending: boolean): void {
  if (!pending) detailReads.delete(key);
  else if (!detailReads.has(key)) detailReads.set(key, Date.now());
}

/** Since when what is on screen may be out of date, or null while it is current. */
export function listBehindSince(now = Date.now()): number | null {
  const since: number[] = [...detailReads.values()].map((startedAt) => Math.max(startedAt, returnedAt));
  // Before the first read there is no list to be behind.
  if (readAt > 0) {
    if (readAt < returnedAt) since.push(returnedAt);
    else if (now - readAt > MAX_READ_AGE_MS) since.push(readAt + MAX_READ_AGE_MS);
  }
  const doubt = connectionDoubt();
  if (doubt !== null && fullReadAt < doubt) since.push(doubt);
  return since.length > 0 ? Math.min(...since) : null;
}

/** True while the list has been behind for a moment. Each such stretch goes into the UI log with its length. */
export function useListCatchingUp(): boolean {
  const [behind, setBehind] = useState(false);
  useEffect(() => {
    let since: number | null = null;
    const check = () => {
      if (document.visibilityState === "hidden") return;
      const now = Date.now();
      const next = listBehindSince(now);
      const shown = next !== null && now - next >= NOTE_AFTER_MS;
      if (shown) since ??= next;
      else if (since !== null) {
        recordUiLogEvent({ k: "slow", t: now, what: "list", ms: now - since });
        since = null;
      }
      setBehind(shown);
    };
    const timer = setInterval(check, CHECK_MS);
    return () => clearInterval(timer);
  }, []);
  return behind;
}

export function _resetListFreshnessForTest(): void {
  returnedAt = 0;
  readAt = 0;
  fullReadAt = 0;
  connectionDoubt = () => null;
  detailReads.clear();
}
