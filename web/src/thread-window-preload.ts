import { useEffect } from "react";
import { useNextAttention } from "./hooks/useNextAttention.js";
import { useStore } from "./store.js";
import { mainViewThreadKey } from "./thread-attachment-update-handler.js";
import type { BrowserIncomingMessage } from "./types.js";
import type { NextAttentionItem } from "./utils/next-attention.js";
import { getSideViews } from "./utils/side-views.js";
import { MAIN_THREAD_KEY, normalizeThreadKey } from "./utils/thread-projection.js";
import { applyPreloadedThreadWindow } from "./ws.js";

/**
 * Loads the threads the user is likely to open next before they open them: the first ones of the
 * attention list with a question or an unread result. Pressing one then shows its result at once,
 * where it took one round trip and whatever the server was busy with (Dec 22: 1.5 s in the middle
 * case on a big leader).
 *
 * A thread never opened here gets only the messages around what it opens at, a few KB on the wire;
 * the rest comes once it is open, as after any jump. One opened before gets what changed since.
 * Threads load one at a time, at low priority, and only while the page is visible.
 */

type ThreadWindowMessage = Extract<BrowserIncomingMessage, { type: "thread_window_sync" }>;

/** Enough for the rows in sight at the top of the list. */
const PRELOADED_THREADS = 6;
/** Lets the page's own loading go first, and gathers changes that come together. */
const SETTLE_MS = 800;

interface WantedThread {
  sessionId: string;
  threadKey: string;
  /** The message opening it lands on, when this browser knows it; else the server finds it. */
  messageId: string | null;
  /** What waits there: it is loaded again only when this changes. */
  version: string;
}

/** What was last loaded of each thread (`session:thread` to its version). */
const loaded = new Map<string, string>();

export function resetThreadPreloadForTest(): void {
  loaded.clear();
}

/** Keeps the first threads of the attention list loaded. Mounted once, with the app. */
export function ThreadWindowPreloader(): null {
  const { queue } = useNextAttention();
  useEffect(() => {
    const controller = new AbortController();
    const load = () => {
      if (document.visibilityState === "visible") void preloadThreads(queue, controller.signal);
    };
    const timer = setTimeout(load, SETTLE_MS);
    document.addEventListener("visibilitychange", load);
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", load);
    };
  }, [queue]);
  return null;
}

export async function preloadThreads(queue: readonly NextAttentionItem[], signal?: AbortSignal): Promise<void> {
  for (const thread of wantedThreads(queue)) {
    const id = `${thread.sessionId}:${thread.threadKey}`;
    if (loaded.get(id) === thread.version || isShown(thread) || holdsMessage(thread)) continue;
    try {
      const message = await fetchThreadWindow(thread, signal);
      loaded.set(id, thread.version);
      if (message && !isShown(thread) && !(message.window.partial && fullWindow(thread)))
        applyPreloadedThreadWindow(thread.sessionId, message);
    } catch (error) {
      if (signal?.aborted) return;
      // Only a head start: opening the thread loads it as ever.
      console.warn(`[thread-preload] ${thread.threadKey} could not be loaded ahead:`, error);
      return;
    }
  }
}

function wantedThreads(queue: readonly NextAttentionItem[]): WantedThread[] {
  const leaders = new Set(
    useStore
      .getState()
      .sdkSessions.filter((session) => session.isOrchestrator)
      .map((session) => session.sessionId),
  );
  const wanted = new Map<string, WantedThread>();
  for (const item of queue) {
    if (wanted.size >= PRELOADED_THREADS) break;
    if (!item.threadKey || !leaders.has(item.sessionId)) continue;
    const opensAt = item.kind === "needs-input" ? item.entry.notification : item.kind === "unread" && item.notification;
    if (item.kind !== "needs-input" && item.kind !== "unread") continue;
    const threadKey = normalizeThreadKey(item.threadKey);
    const id = `${item.sessionId}:${threadKey}`;
    if (threadKey === MAIN_THREAD_KEY || wanted.has(id)) continue;
    wanted.set(id, {
      sessionId: item.sessionId,
      threadKey,
      messageId: (opensAt && opensAt.messageId) || null,
      version: `${item.key}:${item.timestamp}`,
    });
  }
  return [...wanted.values()];
}

/** The socket keeps a thread on screen up to date. */
function isShown({ sessionId, threadKey }: WantedThread): boolean {
  return mainViewThreadKey(sessionId) === threadKey || getSideViews(sessionId).includes(threadKey);
}

function holdsMessage({ sessionId, threadKey, messageId }: WantedThread): boolean {
  if (!messageId) return false;
  const messages = useStore.getState().threadWindowMessages.get(sessionId)?.get(threadKey);
  return messages?.some((message) => message.id === messageId) ?? false;
}

function fullWindow({ sessionId, threadKey }: WantedThread) {
  const window = useStore.getState().threadWindows.get(sessionId)?.get(threadKey);
  return window && !window.partial ? window : null;
}

async function fetchThreadWindow(thread: WantedThread, signal?: AbortSignal): Promise<ThreadWindowMessage | null> {
  const query = new URLSearchParams({ thread: thread.threadKey });
  if (thread.messageId) query.set("message", thread.messageId);
  const held = fullWindow(thread);
  if (held?.window_hash) {
    query.set("held", held.window_hash);
    query.set("items", String(held.item_count));
    query.set("section", String(held.section_item_count));
    query.set("visible", String(held.visible_item_count));
  }
  const response = await fetch(`/api/sessions/${encodeURIComponent(thread.sessionId)}/thread-window?${query}`, {
    signal,
    priority: "low",
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return ((await response.json()) as { message: ThreadWindowMessage | null }).message;
}
