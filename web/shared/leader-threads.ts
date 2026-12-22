/**
 * The leaders' threads, shared by the server, the browser and the `takode thread` and
 * `takode assistant` commands. They are stored with the Library topics quests were once filed
 * under (no longer kept), whose names follow the same rule.
 */

import type { LeaderThreadStatus } from "./thread-status-marker.js";

/** Who named a thread: a name the user chose is never changed automatically. */
export type TopicNameSource = "user" | "agent";

/** The artifact a thread is about: its ID, and its title when the thread started. */
export interface ThreadArtifact {
  id: string;
  title: string;
}

/**
 * A thread the user started on purpose (New thread), or a leader opened: a lightweight
 * conversation with the leader. It is listed in its leader's Threads menu, active until you read
 * its last answer, and can start quests.
 */
export interface ThreadSummary {
  id: string;
  /** Its thread key: `topic:<handle>` (threads share the topic-thread plumbing). */
  key: string;
  /** Its number, global in the order threads started; absent only on older servers. */
  number?: number;
  /** Its short address for agents and people: `t-<number>`. */
  address?: string;
  name: string;
  leaderId: string;
  /** The leader opened it, for something it proposes or asks; the user started every other. */
  startedBy?: "leader";
  /** The quest or thread it was started from (`q-12`, `topic:<handle>`); none from Main. */
  startedFrom?: string;
  /**
   * The Library artifact it is about: started from that artifact's view, where it shows under the
   * artifact and gets the comments made there.
   */
  artifact?: ThreadArtifact;
  createdAt: number;
  activityAt: number;
  /**
   * When the user and it last dealt with each other: the user's message there, or the leader's
   * answer or question to the user there (also in threads joined onto it); its creation before that.
   * Sent with a leader's thread list.
   */
  interactionAt?: number;
  /**
   * When it settled: you read its last answer. A settled thread leaves the Threads menu's Active
   * section; writing in it makes it active again.
   */
  settledAt?: number;
  /** No message has arrived in it yet; if its first send failed it stays so, and can be removed. */
  empty?: true;
  /**
   * The quest whose thread it became (its whole request was handed off there): it is that quest's
   * conversation now, shown as the quest and left out of the thread lists.
   */
  quest?: string;
  /**
   * The earlier thread it continues (`topic:<handle>`): the assistant joined it on, so its
   * messages read after that thread's and it is that conversation now, left out of the thread lists.
   */
  joinedInto?: string;
  /** Its current Thread Waiting/Ready status, sent with a leader's thread list. */
  status?: LeaderThreadStatus;
}
