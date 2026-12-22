import { threadInteractionTimes } from "./topic-interaction.js";
import { topicIdOfViewKey } from "../shared/topic-thread-key.js";
import type { BrowserIncomingMessage } from "./session-types.js";
import { leaderMessageThreadKey } from "../shared/leader-thread-response-routing.js";
import { isActualHumanUserMessage } from "./user-message-classification.js";
import { isRootAgentHistoryMessage } from "./root-agent-feed-message.js";
import type { TopicStore } from "./topic-store.js";
import type { LeaderThreadStatus } from "../shared/thread-status-marker.js";

/**
 * The leaders' threads: when each was last written in, read from the leaders' messages as they are
 * saved, and what the Threads lists show of them. They live in the store that once also kept the
 * Library topics quests were filed under; those are no longer kept, and their records stay on disk.
 */

export interface TopicSessionLike {
  id: string;
  messageHistory: BrowserIncomingMessage[];
  state: {
    leaderThreadStatuses?: Record<string, LeaderThreadStatus>;
  };
}

export interface TopicServiceDeps {
  getSession: (sessionId: string) => TopicSessionLike | undefined;
  /** Whether a session is a leader: only leaders have threads. */
  isLeader: (sessionId: string) => boolean;
  now?: () => number;
}

export class TopicService {
  private readonly now: () => number;
  /** Per leader: its threads' interaction times, as of a history length, extended as messages arrive. */
  private interactions = new Map<string, { length: number; times: Map<string, number> }>();

  constructor(
    readonly store: TopicStore,
    private readonly deps: TopicServiceDeps,
  ) {
    this.now = deps.now ?? Date.now;
  }

  /** The leader's current thread statuses (Thread Waiting/Ready), by thread key. */
  threadStatuses(leaderId: string): Readonly<Record<string, LeaderThreadStatus>> | undefined {
    return this.deps.getSession(leaderId)?.state.leaderThreadStatuses;
  }

  /**
   * When the user and each of a leader's threads last dealt with each other (`threadInteractionTimes`),
   * read once and then only for new messages; a shorter history (a revert) is read again.
   */
  interactionTimes(leaderId: string): ReadonlyMap<string, number> {
    const history = this.deps.getSession(leaderId)?.messageHistory ?? [];
    const cached = this.interactions.get(leaderId);
    const fresh = !cached || history.length < cached.length;
    const times = threadInteractionTimes(history, fresh ? 0 : cached.length, fresh ? new Map() : cached.times);
    this.interactions.set(leaderId, { length: history.length, times });
    return times;
  }

  /**
   * Reads a leader's new messages: the user's and the leader's own messages in one of its threads are
   * that thread's newest activity (the assistant names a thread once it has some).
   */
  sessionSaved(sessionId: string): void {
    if (!this.store.loaded || !this.deps.isLeader(sessionId)) return;
    const session = this.deps.getSession(sessionId);
    if (!session) return;
    const history = session.messageHistory;
    const start = Math.min(this.store.cursorFor(sessionId) ?? history.length, history.length);
    for (let index = start; index < history.length; index += 1) {
      const message = history[index];
      if (!message || !isRootAgentHistoryMessage(message)) continue;
      const byUser = isActualHumanUserMessage(message);
      if (!byUser && message.type !== "assistant") continue;
      const handle = topicIdOfViewKey(leaderMessageThreadKey(message as Parameters<typeof leaderMessageThreadKey>[0]));
      const thread = handle ? this.store.resolveHandle(handle) : undefined;
      if (!thread?.thread || thread.thread.leaderId !== sessionId) continue;
      const at = (message as { timestamp?: unknown }).timestamp;
      this.store.threadWritten(thread.id, typeof at === "number" ? at : this.now(), byUser);
    }
    this.store.setCursor(sessionId, history.length);
    void this.store.flush();
  }

  /** The quest or thread a thread became part of (it became a quest's thread or joined another), or null. */
  threadPartOf(threadKey: string): string | null {
    const thread = this.store.thread(threadKey)?.thread;
    return thread?.quest ?? thread?.joinedInto ?? null;
  }
}
