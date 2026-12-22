import {
  isThreadNumberKey,
  threadAddress,
  topicHandle,
  topicIdOfViewKey,
  topicViewKey,
} from "../shared/topic-thread-key.js";

/**
 * What a `topic:<handle>` key names, threads and the retired Library topics' old conversations: the
 * server's single answer, from the thread store, used to build their windows and to decide which
 * views a message belongs to. Set at startup by the topic service; without it no such views exist.
 */
export interface TopicViewSource {
  /**
   * The live thread or retired topic a handle names (following merges), or null; for a thread,
   * where it started and what became of it.
   */
  topicOf(handle: string): {
    id: string;
    name: string;
    thread?: {
      startedFrom?: string;
      quest?: string;
      /** The earlier thread it was joined onto. */
      joinedInto?: string;
      /** The leader opened it itself. */
      byLeader?: boolean;
      /** The Library artifact it is about. */
      artifact?: { id: string; title: string };
    };
  } | null;
  /** The handles of threads joined onto a thread: their messages read in its conversation. */
  threadsJoinedInto?(threadId: string): readonly string[];
  /** The handles of threads that became a quest's thread: their messages read in the quest's. */
  threadsOfQuest?(questId: string): readonly string[];
  /** The handles whose threads a topic's conversation shows: its own and those merged into it. */
  handlesOf(topicId: string): readonly string[];
  /** Every thread, most recent activity first (to suggest one for an unknown handle). */
  listThreads?(): ReadonlyArray<{ id: string; name: string }>;
}

let source: TopicViewSource | null = null;

export function setTopicViewSource(next: TopicViewSource | null): void {
  source = next;
}

/**
 * The conversations a thread key's view shows besides its own: threads joined onto a thread, and for
 * a retired Library topic only the messages once written in it (its own and those of topics merged
 * into it), not its quests, which are conversations of their own. Null for other keys or an unknown
 * topic.
 */
export function topicViewMembers(viewKey: string): string[] | null {
  const handle = topicIdOfViewKey(viewKey);
  const topic = handle && source ? source.topicOf(handle) : null;
  if (!topic || !source) return null;
  const own = topicViewKey(topic.id);
  const merged = source
    .handlesOf(topic.id)
    .map((other) => topicViewKey(other))
    .filter((key) => key !== own);
  const joined = (source.threadsJoinedInto?.(topic.id) ?? []).map((handle) => topicViewKey(handle));
  return [...merged, ...joined];
}

/** The conversation showing a topic thread: its topic's own, or that of the topic it was merged into. */
export function liveTopicKey(threadKey: string): string | null {
  const handle = topicIdOfViewKey(threadKey);
  const topic = handle && source ? source.topicOf(handle) : null;
  return topic ? topicViewKey(topic.id) : null;
}

/**
 * How a thread key is introduced to the leader with a message written there: a thread by its name and
 * where it came from, a retired Library topic by its name. Null when the key is not a known thread
 * or topic.
 */
export function topicOfViewForLeader(threadKey: string | undefined): {
  name: string;
  thread?: {
    handle: string;
    startedFrom?: string;
    byLeader?: boolean;
    artifact?: { id: string; title: string };
  };
} | null {
  const handle = threadKey ? topicIdOfViewKey(threadKey) : null;
  const topic = handle && source ? source.topicOf(handle) : null;
  if (!topic || !source) return null;
  return {
    name: topic.name,
    ...(topic.thread
      ? {
          thread: {
            handle: topicHandle(topic.id),
            ...(topic.thread.startedFrom ? { startedFrom: topic.thread.startedFrom } : {}),
            ...(topic.thread.byLeader ? { byLeader: true } : {}),
            ...(topic.thread.artifact ? { artifact: topic.thread.artifact } : {}),
          },
        }
      : {}),
  };
}

/**
 * How a topic thread key reads to the user (in search results): a thread the user started by its
 * name, a topic conversation by its topic's name. Null for other keys and unknown topics.
 */
export function topicThreadLabel(threadKey: string): string | null {
  const handle = topicIdOfViewKey(threadKey);
  const topic = handle && source ? source.topicOf(handle) : null;
  if (!topic) return null;
  return topic.thread ? `Thread "${topic.name}"` : `Topic "${topic.name}"`;
}

/**
 * The conversation a thread key's messages are read in now: a thread joined onto an earlier one, or
 * that became a quest's thread, is that conversation. Other keys come back as they are.
 */
export function threadConversationKey(threadKey: string): string {
  return conversationChain(threadKey).at(-1) ?? threadKey;
}

/**
 * The thread keys whose messages read in a quest's conversation besides the quest's own: threads
 * handed off or joined onto the quest, and threads joined onto those. Messages still routed to
 * them (sent after the handoff, or older than the attachment window) belong to the quest's view.
 */
export function questConversationThreads(questKey: string): string[] {
  if (!/^q-\d+$/.test(questKey) || !source?.threadsOfQuest) return [];
  const keys: string[] = [];
  for (const handle of source.threadsOfQuest(questKey)) {
    keys.push(topicViewKey(handle));
    for (const joined of source.threadsJoinedInto?.(handle) ?? []) keys.push(topicViewKey(joined));
  }
  return keys;
}

/** A thread key and the conversations it became part of, in order (itself first). */
function conversationChain(threadKey: string): string[] {
  const chain = [threadKey];
  // A join is onto a thread that is not itself joined, but follow a short chain to be safe.
  for (let hop = 0; hop < 3; hop++) {
    const handle = topicIdOfViewKey(chain.at(-1)!);
    const thread = handle && source ? source.topicOf(handle)?.thread : undefined;
    const next = thread?.quest ?? thread?.joinedInto;
    if (!next) break;
    chain.push(next.toLowerCase());
  }
  return chain;
}

/**
 * The views something routed to these threads belongs to: the threads themselves (a retired topic's
 * thread is its conversation, or that of the topic it was merged into) and the conversations they
 * became part of.
 */
export function viewKeysOfRoutes(routeKeys: Iterable<string>): string[] {
  const keys = new Set([...routeKeys].map((key) => key.trim().toLowerCase()).filter(Boolean));
  for (const key of [...keys]) {
    const live = liveTopicKey(key);
    if (live) keys.add(live);
    // A side chat that became a quest's thread shows in that quest, and a thread joined onto an
    // earlier one in that thread (and in the quest that thread became), even for a message still
    // routed to it.
    for (const next of conversationChain(key).slice(1)) keys.add(next);
  }
  return [...keys];
}

/**
 * Whether a thread key names no thread: a thread number no thread has, a mistyped handle, or a
 * topic's (topics are tags, nobody writes in them). A message routed there shows in no view but
 * All. False for other keys, and while topics are not loaded.
 */
export function isUnknownThreadKey(threadKey: string): boolean {
  if (!source) return false;
  const handle = topicIdOfViewKey(threadKey);
  if (!handle) return isThreadNumberKey(threadKey);
  return !source.topicOf(handle)?.thread;
}

/**
 * The threads whose handles are closest to an unknown thread key's (fewest differing characters,
 * then most recent activity), at most `limit`, for a warning that suggests the intended one.
 */
export function closestThreads(threadKey: string, limit = 3): Array<{ key: string; name: string }> {
  if (!source?.listThreads) return [];
  // A thread number is compared by its digits, a handle by its characters.
  const written = isThreadNumberKey(threadKey) ? threadKey.trim().toLowerCase() : topicIdOfViewKey(threadKey);
  if (!written) return [];
  return source
    .listThreads()
    .map((thread, order) => {
      const key = topicViewKey(thread.id);
      const address = threadAddress(key);
      const compared = isThreadNumberKey(written) ? address : key.slice("topic:".length);
      return { key: address, name: thread.name, order, distance: editDistance(written, compared) };
    })
    .sort((a, b) => a.distance - b.distance || a.order - b.order)
    .slice(0, limit)
    .map(({ key, name }) => ({ key, name }));
}

/** Levenshtein distance between two short strings. */
function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      current[j] = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    previous = current;
  }
  return previous[b.length]!;
}

/** The sentence naming the closest threads, for warnings and errors about an unknown thread key. */
export function describeClosestThreads(threadKey: string): string {
  const closest = closestThreads(threadKey);
  if (closest.length === 0) return "No threads are known.";
  return `Closest threads: ${closest.map((thread) => `\`${thread.key}\` "${thread.name}"`).join(", ")}.`;
}
