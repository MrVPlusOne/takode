import type { QuestTitlePreview, QuestmasterTask } from "../quest-types.js";
import type { BrowserIncomingMessage } from "../session-types.js";
import type { WsBridge } from "../ws-bridge.js";
import { questSources } from "../quest-source-index.js";

export function buildQuestTitlePreview(quest: QuestmasterTask): QuestTitlePreview {
  return {
    questId: quest.questId,
    title: quest.title,
    version: quest.version,
    updatedAt: Math.max(quest.createdAt, quest.updatedAt ?? 0, quest.statusChangedAt ?? 0),
    commitShas: [...(quest.commitShas ?? [])],
    ...(quest.status === "done" && quest.cancelled ? { cancelled: true as const } : {}),
  };
}

/**
 * After a quest's source message was recorded: remember it for the leader tab projection
 * and refresh the tabs that show the quest, which can now read as a side quest.
 */
export function recordQuestSource(wsBridge: WsBridge, quest: QuestmasterTask): void {
  if (questSources.record([quest])) wsBridge.invalidateLeaderThreadTabsForQuestIds([quest.questId]);
}

/**
 * Tells every browser a quest changed. `followUpOf` lets one holding a followed quest notice a new
 * follow-up, which changes nothing in that quest's own version (`refreshFollowedQuests`).
 */
export function broadcastQuestUpdate(wsBridge: WsBridge, quest?: QuestmasterTask): void {
  void wsBridge.leaderWaits?.refresh();
  if (quest) wsBridge.syncBoardQuestTitles?.([quest]);
  wsBridge.broadcastGlobal({
    type: "quest_list_updated",
    ...(quest
      ? { quest: { ...buildQuestTitlePreview(quest), followUpOf: quest.relationships?.followUpOf ?? [] } }
      : {}),
  } satisfies BrowserIncomingMessage);
}
