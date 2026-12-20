import type { QuestStartedFrom, QuestmasterTask } from "./quest-types.js";

/** What recording a quest's source did beyond that, for `quest edit --source-message` to print. */
export const QUEST_SOURCE_NOTE_HEADER = "X-Takode-Quest-Source-Note";

/**
 * The user message each quest was filed from (`relationships.startedFrom`), kept in
 * memory so the leader tab projection, which is built synchronously, can tell side
 * quests apart without reading the quest store. Seeded at startup and updated by the
 * routes that record a quest's source.
 */
export class QuestSourceIndex {
  private readonly sources = new Map<string, QuestStartedFrom>();

  /** Records the quests' sources; true when any changed, so their leaders' tabs need refreshing. */
  record(quests: Iterable<Pick<QuestmasterTask, "questId" | "relationships">>): boolean {
    let changed = false;
    for (const quest of quests) {
      const source = quest.relationships?.startedFrom;
      const questId = quest.questId.toLowerCase();
      const known = this.sources.get(questId);
      const same =
        known?.sessionId === source?.sessionId &&
        known?.messageId === source?.messageId &&
        !!known?.ownThread === !!source?.ownThread;
      if (!source || same) continue;
      this.sources.set(questId, source);
      changed = true;
    }
    return changed;
  }

  get(questId: string): QuestStartedFrom | undefined {
    return this.sources.get(questId.toLowerCase());
  }

  /** The quests filed from one message of a leader's (its history message ID). */
  filedFrom(leaderId: string, messageId: string): string[] {
    return [...this.sources].flatMap(([questId, source]) =>
      source.sessionId === leaderId && source.messageId === messageId ? [questId] : [],
    );
  }

  /**
   * The quests filed from messages written in this thread, by its key (`topic:<handle>`). Main and
   * quest keys name one thread per leader, so pass `leaderId` to keep other leaders' quests out.
   */
  startedIn(threadKey: string, leaderId?: string): string[] {
    const key = threadKey.toLowerCase();
    return [...this.sources].flatMap(([questId, source]) =>
      source.threadKey?.toLowerCase() === key && (!leaderId || source.sessionId === leaderId) ? [questId] : [],
    );
  }
}

export const questSources = new QuestSourceIndex();
