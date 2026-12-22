import { formatThreadMarker } from "../../shared/thread-routing.js";
import { threadAddress } from "../../shared/topic-thread-key.js";
import { topicOfViewForLeader } from "../topic-views.js";
import { ASSISTANT_MESSAGE_SOURCE } from "../../shared/assistant-source.js";
import { formatArtifactLink } from "../../shared/artifact-library.js";
import type { AdapterBrowserRoutingDeps, AdapterBrowserRoutingSessionLike } from "./adapter-browser-routing-types.js";
import type { BrowserUserMessage, IngestedUserMessage } from "./adapter-browser-routing-message-types.js";
import { isSystemSourceTag, isTimerReminderContent, isTimerSourceTag } from "./adapter-browser-routing-source-tags.js";
import { formatCompactAgentLabel } from "../../shared/takode-constants.js";
import { sideQuestEndedBy } from "../side-quest.js";
import { isTimerReminderFiring, timerReminderMatchesSource } from "./adapter-browser-routing-timer.js";

function localDateKey(ts: number): string {
  const date = new Date(ts);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** Session tags carry only the stable `#N`: names can be long and change on rename. */
function sourceSessionLabel(agentSource: NonNullable<BrowserUserMessage["agentSource"]>): string {
  return formatCompactAgentLabel(agentSource.sessionLabel) ?? agentSource.sessionId.slice(0, 8);
}

export function buildAdapterUserMessageSourcePrefix(
  session: AdapterBrowserRoutingSessionLike,
  ts: number,
  getLauncherSessionInfo: AdapterBrowserRoutingDeps["getLauncherSessionInfo"],
  agentSource?: BrowserUserMessage["agentSource"],
  content?: string,
  sourceThreadKey?: string,
  leaderUserMessageId?: string,
  noReply?: boolean,
): string {
  const date = new Date(ts);
  const time = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const dateKey = localDateKey(ts);
  const includeDate = !session.lastUserMessageDateTag || dateKey !== session.lastUserMessageDateTag;
  session.lastUserMessageDateTag = dateKey;
  const dateStr = includeDate
    ? date.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" }) + " "
    : "";
  const timeWithDate = dateStr + time;
  const sessionInfo = getLauncherSessionInfo(session.id);
  const threadTag = sessionInfo?.isOrchestrator && sourceThreadKey ? `${formatThreadMarker(sourceThreadKey)} ` : "";
  if (isTimerSourceTag(agentSource)) {
    // A coalesced held firing keeps its pause wrapper ahead of the reminder line.
    return isTimerReminderContent(content) || timerReminderMatchesSource(content, agentSource?.sessionId)
      ? `[Timer reminder ${timeWithDate}] ${threadTag}`
      : `[Timer event ${timeWithDate}] ${threadTag}`;
  }
  if (sessionInfo?.isOrchestrator) {
    if (isSystemSourceTag(agentSource)) return `[System ${timeWithDate}] ${threadTag}`;
    if (agentSource?.sessionId === "herd-events") return `[Herd ${timeWithDate}] ${threadTag}`;
    if (agentSource?.sessionId === ASSISTANT_MESSAGE_SOURCE.sessionId)
      return `[Assistant ${timeWithDate}] ${threadTag}`;
    if (agentSource) {
      const label = sourceSessionLabel(agentSource);
      const role = getLauncherSessionInfo(agentSource.sessionId)?.isOrchestrator ? "Leader" : "Agent";
      return `[${role} ${label} ${timeWithDate}] ${threadTag}`;
    }
    const idTag = leaderUserMessageId ? ` id:${leaderUserMessageId}` : "";
    return `[User ${timeWithDate}${idTag}] ${threadTag}${topicTag(sourceThreadKey)}`;
  }
  // What changed, which Takode sends the assistant by itself.
  if (agentSource?.sessionId === ASSISTANT_MESSAGE_SOURCE.sessionId) return `[Assistant ${timeWithDate}] `;
  if (sessionInfo?.herdedBy && agentSource) {
    const label = sourceSessionLabel(agentSource);
    return `[Leader ${label} ${timeWithDate}${noReply ? ", no reply needed" : ""}] `;
  }
  return `[User ${timeWithDate}] `;
}

/** Build a model envelope once, retaining the original envelope when a held firing is delivered again. */
export function buildUserMessageDeliveryPrefix(
  session: AdapterBrowserRoutingSessionLike,
  ingested: IngestedUserMessage,
  msg: BrowserUserMessage,
  contentPreview: string | undefined,
  deps: Pick<AdapterBrowserRoutingDeps, "getLauncherSessionInfo">,
): string {
  // Held firings keep their delivered content, which already starts with the
  // envelope; a reminder's own text starts with "[⏰ Timer", never "[Timer ".
  if (isTimerReminderFiring(msg) && msg.deliveryContent?.startsWith("[Timer ")) return "";
  const prefix = buildAdapterUserMessageSourcePrefix(
    session,
    ingested.timestamp,
    deps.getLauncherSessionInfo,
    msg.agentSource,
    contentPreview,
    ingested.historyEntry.threadKey,
    ingested.historyEntry.leaderUserMessageId,
    ingested.historyEntry.noReply,
  );
  return msg.agentSource ? prefix : prefix + sideQuestEndedTag(session, ingested.historyEntry);
}

/**
 * The user writing in a side quest's thread (a message, a comment, an answer to a question asked
 * there) makes it an ordinary quest. The leader is told with that message, not left to infer it.
 */
function sideQuestEndedTag(
  session: AdapterBrowserRoutingSessionLike,
  message: IngestedUserMessage["historyEntry"],
): string {
  const ended = sideQuestEndedBy(session.messageHistory, session.id, message);
  if (!ended) return "";
  const asked = threadAddress(ended.source.threadKey);
  return `[${ended.questId} was a side quest of ${asked} until this message: it is an ordinary quest now, so answer here and post its results here] `;
}

/**
 * For a message written in a topic's thread: `[topic: "<name>"; quests: q-12, q-9, …] ` after its
 * `[thread:t-N]` tag. The user wrote to the topic, not to a quest; the leader answers in
 * the topic's thread or hands the message off to one of its quests.
 */
function topicTag(threadKey: string | undefined): string {
  const topic = topicOfViewForLeader(threadKey);
  if (!topic) return "";
  const quests = [...topic.questIds, ...(topic.more ? [`${topic.more} more`] : [])].join(", ");
  // A thread the user started (New thread) is not a topic: the leader may file it under a topic and
  // starts quests from it. The assistant names it (Nov 1; leaders used to, prompted by this tag).
  if (topic.thread) {
    const from = topic.thread.startedFrom ? `; started from ${threadAddress(topic.thread.startedFrom)}` : "";
    const under = topic.thread.topicName ? `; filed under topic "${topic.thread.topicName}"` : "";
    const opened = topic.thread.byLeader ? "; you opened it" : "";
    // Started from an artifact's view: the user asks about that artifact (its comments name it too).
    const artifact = topic.thread.artifact
      ? `; about ${formatArtifactLink(topic.thread.artifact.title, topic.thread.artifact.id)}`
      : "";
    return `[user thread: "${topic.name}"${opened}${artifact}${from}${under}] `;
  }
  return `[topic: "${topic.name}"${quests ? `; quests: ${quests}` : ""}] `;
}
