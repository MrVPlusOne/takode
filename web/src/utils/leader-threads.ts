import { useCallback, useEffect, useMemo } from "react";
import { create } from "zustand";
import type { ThreadSummary } from "../../shared/leader-threads.js";
import { isTopicViewKey, rememberThreadNumbers } from "../../shared/topic-thread-key.js";
import { threadApi } from "../api/threads.js";
import { useStore } from "../store.js";
import { ALL_THREADS_KEY, MAIN_THREAD_KEY, normalizeThreadKey } from "./thread-projection.js";

/**
 * A leader's threads (New thread), as last loaded: lightweight conversations with the leader.
 * The tab bar loads them for its Threads menu; starting one adds it at once.
 */
const useLeaderThreadsStore = create<{ byLeader: Record<string, ThreadSummary[]> }>(() => ({ byLeader: {} }));

/** Records a leader's threads: the whole list, or one thread that changed. */
export function rememberThreads(leaderId: string, threads: readonly ThreadSummary[], whole = true): void {
  // So a thread's address (`t-17`) resolves here too, as in a link.
  rememberThreadNumbers(
    threads.flatMap((thread) => (thread.number === undefined ? [] : [[thread.number, thread.id] as const])),
  );
  useLeaderThreadsStore.setState((state) => {
    const loaded = state.byLeader[leaderId];
    const previous = loaded ?? [];
    const next = whole
      ? [...threads]
      : [...threads, ...previous.filter((known) => !threads.some((thread) => thread.id === known.id))];
    next.sort((a, b) => b.activityAt - a.activityAt);
    // A leader with no threads is still recorded, so its threads read as loaded.
    if (loaded && JSON.stringify(next) === JSON.stringify(previous)) return state;
    return { byLeader: { ...state.byLeader, [leaderId]: next } };
  });
}

const EMPTY_THREADS: ThreadSummary[] = [];

/**
 * A leader's threads, newest activity first; loads them (and every minute) while `enabled`. A thread
 * that became a quest's thread, or was joined onto an earlier one, is that conversation now, so it is
 * not listed (`threadDestinationOf`).
 */
export function useLeaderThreads(leaderId: string, enabled: boolean, refreshKey = ""): ThreadSummary[] {
  useEffect(() => {
    if (!enabled || !leaderId) return;
    let cancelled = false;
    const load = () =>
      threadApi
        .threads(leaderId)
        .then((response) => !cancelled && rememberThreads(leaderId, response.threads))
        .catch((error: Error) => console.warn("[library] Could not load the threads:", error.message));
    void load();
    const timer = setInterval(load, 60_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [leaderId, enabled, refreshKey]);
  const threads = useLeaderThreadsStore((state) => state.byLeader[leaderId] ?? EMPTY_THREADS);
  return useMemo(() => withoutQuestThreads(threads), [threads]);
}

/**
 * The threads of several leaders (the sessions panel's Threads view), each loaded once, again when
 * `refreshKey` changes and every minute while `enabled`; a leader's change notice reloads it too
 * (`reloadLeaderThreads`). Threads that became another conversation are left out.
 */
export function useLeadersThreads(
  leaderIds: readonly string[],
  enabled: boolean,
  refreshKey = "",
): Readonly<Record<string, ThreadSummary[]>> {
  const idsKey = enabled ? leaderIds.join(",") : "";
  useEffect(() => {
    if (!idsKey) return;
    let cancelled = false;
    const load = () => {
      for (const leaderId of idsKey.split(",")) {
        threadApi
          .threads(leaderId)
          .then((response) => !cancelled && rememberThreads(leaderId, response.threads))
          .catch((error: Error) => console.warn("[library] Could not load a leader's threads:", error.message));
      }
    };
    load();
    const timer = setInterval(load, 60_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [idsKey, refreshKey]);
  const byLeader = useLeaderThreadsStore((state) => state.byLeader);
  return useMemo(
    () =>
      Object.fromEntries(
        (idsKey ? idsKey.split(",") : []).map((leaderId) => [leaderId, withoutQuestThreads(byLeader[leaderId] ?? [])]),
      ),
    [idsKey, byLeader],
  );
}

/** The threads still conversations of their own: one that became another's is listed as that one. */
export function withoutQuestThreads(threads: readonly ThreadSummary[]): ThreadSummary[] {
  return threads.filter((thread) => !threadDestination(thread));
}

/**
 * The conversation a thread became, as last known: the quest whose thread it is (its whole request
 * was handed off there) or the earlier thread it was joined onto, followed to where that one went.
 */
export function threadDestinationOf(leaderId: string, threadKey: string): string | null {
  return conversationOf(useLeaderThreadsStore.getState().byLeader[leaderId], threadKey);
}

/** A thread became a quest's thread: known here at once, ahead of the leader's reloaded threads. */
export function noteThreadBecameQuest(leaderId: string, threadKey: string, quest: string): void {
  const thread = useLeaderThreadsStore.getState().byLeader[leaderId]?.find((known) => known.key === threadKey);
  if (thread && !thread.quest) rememberThreads(leaderId, [{ ...thread, quest }], false);
}

/**
 * The conversation a thread became, as `threadDestinationOf`, and kept current: a message written in
 * a thread handed off to a quest reads as the quest's now.
 */
export function useThreadDestination(leaderId: string, threadKey: string): string | null {
  return useLeaderThreadsStore((state) => conversationOf(state.byLeader[leaderId], threadKey));
}

/** Follows a thread through handoffs and joins: one joined onto a thread that later became a quest's is the quest's. */
function conversationOf(threads: readonly ThreadSummary[] | undefined, threadKey: string): string | null {
  let destination: string | null = null;
  const seen = new Set<string>();
  for (let key = normalizeThreadKey(threadKey); isTopicViewKey(key) && !seen.has(key); ) {
    seen.add(key);
    const thread = threads?.find((candidate) => candidate.key === key);
    const next = thread ? threadDestination(thread) : null;
    if (!next) break;
    destination = next;
    key = normalizeThreadKey(next);
  }
  return destination;
}

/** Each of a leader's threads that became another conversation: its key, and that conversation's. */
export function useThreadDestinations(leaderId: string): ReadonlyMap<string, string> {
  const threads = useLeaderThreadsStore((state) => state.byLeader[leaderId] ?? EMPTY_THREADS);
  return useMemo(
    () =>
      new Map(
        threads.flatMap((thread) => {
          const destination = threadDestination(thread);
          return destination ? [[thread.key, destination] as const] : [];
        }),
      ),
    [threads],
  );
}

/**
 * A leader's threads that became another conversation (a quest's thread, or joined onto an earlier
 * thread), as last loaded, each with the conversation it became.
 */
export function useMovedThreads(leaderId: string): readonly MovedThread[] {
  const threads = useLeaderThreadsStore((state) => state.byLeader[leaderId] ?? EMPTY_THREADS);
  return useMemo(
    () =>
      threads.flatMap((thread) => {
        const destination = threadDestination(thread);
        return destination ? [{ thread, destination }] : [];
      }),
    [threads],
  );
}

/** A thread that became another conversation, and that conversation's key. */
export interface MovedThread {
  thread: ThreadSummary;
  destination: string;
}

function threadDestination(thread: ThreadSummary): string | null {
  return thread.quest ?? thread.joinedInto ?? null;
}

/**
 * The conversation of the thread about a Library artifact, started from its view with a leader: its
 * key, or the conversation it became (a quest's thread, or an earlier thread it was joined onto);
 * null while there is none, undefined until the leader's threads have loaded. Loads them while `enabled`.
 */
export function useArtifactThread(leaderId: string, artifactId: string, enabled: boolean): string | null | undefined {
  useLeaderThreads(leaderId, enabled);
  const threads = useLeaderThreadsStore((state) => state.byLeader[leaderId]);
  if (!threads) return undefined;
  // The newest, should there be several (two devices starting one at once).
  const thread = threads.find((candidate) => candidate.artifact?.id === artifactId);
  return thread ? (threadDestination(thread) ?? thread.key) : null;
}

/** A leader's threads changed on the server: reloads them when this browser has them. */
export function reloadLeaderThreads(leaderId: string): void {
  if (!useLeaderThreadsStore.getState().byLeader[leaderId]) return;
  threadApi
    .threads(leaderId)
    .then((response) => rememberThreads(leaderId, response.threads))
    .catch((error: Error) => console.warn("[library] Could not reload the threads:", error.message));
}

const namesAsked = new Set<string>();

/**
 * Loads a leader's threads once, for names shown outside its tab bar (the attention list, a
 * message's thread label): only the tab bar loads them otherwise.
 */
export function loadLeaderNamesOnce(leaderId: string): void {
  if (namesAsked.has(leaderId)) return;
  namesAsked.add(leaderId);
  if (useLeaderThreadsStore.getState().byLeader[leaderId]) return;
  threadApi
    .threads(leaderId)
    .then((response) => rememberThreads(leaderId, response.threads))
    .catch((error: Error) => console.warn("[library] Could not load the threads:", error.message));
}

/**
 * Names a thread key (`topic:<handle>`) of any leader: the thread's name, as last known; undefined
 * for other keys and until known. (A Library topic's old conversation shares the key form and has
 * no name here.)
 */
export function useThreadKeyNamer(): (leaderId: string, threadKey: string) => string | undefined {
  const threads = useLeaderThreadsStore((state) => state.byLeader);
  return useCallback(
    (leaderId: string, threadKey: string) => {
      if (!isTopicViewKey(threadKey)) return undefined;
      const key = threadKey.toLowerCase();
      return threads[leaderId]?.find((candidate) => candidate.key === key)?.name;
    },
    [threads],
  );
}

/** The thread a thread key names, as last known for a leader; undefined for unknown keys. */
export function useKnownThreadOfKey(leaderId: string, threadKey: string): ThreadSummary | undefined {
  return useLeaderThreadsStore((state) =>
    threadKey ? state.byLeader[leaderId]?.find((thread) => thread.key === threadKey.toLowerCase()) : undefined,
  );
}

/**
 * Where a session's messages of `threadKey` are read. A leader has a Home instead of a Main
 * conversation, so Main's messages are read in its leader log (All threads); every other thread,
 * and every other session's conversation, is read where it is.
 */
export function threadForMessagesOf(sessionId: string, threadKey: string): string {
  const leader = useStore
    .getState()
    .sdkSessions.some((session) => session.sessionId === sessionId && session.isOrchestrator);
  return leader && normalizeThreadKey(threadKey) === MAIN_THREAD_KEY ? ALL_THREADS_KEY : threadKey;
}

/** For tests: forget everything. */
export function resetLeaderThreadsForTest(): void {
  useLeaderThreadsStore.setState({ byLeader: {} });
  namesAsked.clear();
}
