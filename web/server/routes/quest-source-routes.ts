import { threadAddress } from "../../shared/topic-thread-key.js";
import { markNotificationDone } from "../bridge/session-registry-controller.js";
import { buildLeaderThreadResponseState } from "../leader-thread-response.js";
import { recordLeaderQuestFiling } from "../quest-source-hints.js";
import type { QuestmasterTask } from "../quest-types.js";
import { findSideQuestAnswer, findSideQuestSource, indexLeaderRequests } from "../side-quest.js";
import type { WsBridge } from "../ws-bridge.js";
import type { OptionalAuthResult } from "./context.js";

export { QUEST_SOURCE_NOTE_HEADER } from "../quest-source-index.js";

/**
 * After a leader files a quest: remember it for the source reminders (quest-source-hints), with
 * the request it was filed from, if any.
 */
export function recordLeaderFiling(
  wsBridge: Pick<WsBridge, "getSession">,
  auth: OptionalAuthResult,
  quest: QuestmasterTask,
  sourceUserMessageId: unknown,
): void {
  if (!auth || "response" in auth || !auth.caller.isOrchestrator) return;
  const session = wsBridge.getSession(auth.callerId);
  if (!session) return;
  const source = quest.relationships?.startedFrom ? String(sourceUserMessageId).trim() : undefined;
  const followUpOf = quest.relationships?.followUpOf;
  recordLeaderQuestFiling(session, { questId: quest.questId, createdAt: quest.createdAt, followUpOf }, source);
}

/**
 * `quest edit q-N --source-message uN` made a finished quest a side quest: the result belongs in the
 * answer to that request, so its completion, still unread in the quest's own thread, is withdrawn.
 * Only when the request is still waiting for an answer or was answered after the quest was filed: an
 * answer from before cannot hold its result. Returns what happened, for the leader, or null when
 * there was no unread completion to withdraw.
 */
export function withdrawSideQuestCompletionUnread(
  wsBridge: Pick<WsBridge, "getSession" | "broadcastToSession" | "persistSessionById">,
  quest: QuestmasterTask,
): string | null {
  const startedFrom = quest.relationships?.startedFrom;
  if (quest.status !== "done" || !startedFrom) return null;
  const session = wsBridge.getSession(startedFrom.sessionId);
  if (!session) return null;
  const questId = quest.questId.toLowerCase();
  const unread = session.notifications.filter(
    (notification) =>
      notification.unreadReason === "quest-complete" && !notification.done && notification.threadKey === questId,
  );
  if (unread.length === 0) return null;
  const history = session.messageHistory;
  const source = findSideQuestSource(indexLeaderRequests(history), session.id, questId, startedFrom);
  if (!source) return null;
  const waiting = buildLeaderThreadResponseState(session, source.threadKey).projection.pendingMessages.some(
    (pending) => pending.userMessageId === source.userMessageId,
  );
  if (!waiting && !findSideQuestAnswer(history, source, questId, quest.createdAt)) {
    return `${questId}'s completion stays unread in its thread: ${source.userMessageId} was answered before ${questId} was filed, so that answer cannot hold its result.`;
  }
  const deps = {
    broadcastToBrowsers: (target: { id: string }, message: unknown) =>
      wsBridge.broadcastToSession(target.id, message as never),
    persistSession: (target: { id: string }) => wsBridge.persistSessionById(target.id),
  };
  for (const notification of unread) markNotificationDone(session, notification.id, true, deps);
  return `${questId}'s unread completion was withdrawn: its result belongs in the answer to ${source.userMessageId} in ${threadAddress(source.threadKey)}.`;
}
