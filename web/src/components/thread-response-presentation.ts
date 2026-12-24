import type { ConversationAnnotation } from "../../shared/conversation-annotations.js";
import {
  leaderMessageThreadKey,
  leaderResponseAnswerOwnerThreadKeys,
  leaderResponseExactAnswerThreadKey,
  leaderResponseMessageIsAssociatedWithThread,
  leaderResponseProvenCurrentOwnerThreadKey,
} from "../../shared/leader-thread-response-routing.js";
import type { FeedEntry, Turn } from "../hooks/use-feed-model.js";
import type { ChatMessage, LeaderThreadResponseProjection, LeaderThreadResponseState } from "../types.js";
import { getAssistantVisibleMarkdown } from "../utils/assistant-message-renderability.js";
import { normalizeThreadKey } from "../utils/thread-projection.js";
import { extractQuestQuizMarkerIds, stripQuestQuizMarkers } from "./AssistantQuestQuizContent.js";
import type { FeedSection } from "./message-feed-sections.js";
import { isUserBoundaryEntry } from "../hooks/use-feed-model.js";
import { isTopicViewKey } from "../../shared/topic-thread-key.js";

export interface ThreadResponseReferencedUserMessage {
  historyMessageId: string;
  userMessageId: string;
  content: string;
  attachmentCount?: number;
  /** Comments sent with the message; a comment-only message has empty content. */
  annotations?: readonly ConversationAnnotation[];
  /** The thread the message was sent in, set when the viewed thread does not show it. */
  homeThreadKey?: string;
}

export interface CurrentThreadResponsePresentationItem {
  response: LeaderThreadResponseState;
  sourceTurnId: string;
  messageEntry: Extract<FeedEntry, { kind: "message" }>;
  collapsedMessageEntry: Extract<FeedEntry, { kind: "message" }>;
  referencedUserMessages?: readonly ThreadResponseReferencedUserMessage[];
}

export interface ThreadResponseQuizGroup {
  hostTurnId: string;
  questIds: readonly string[];
}

export interface ThreadResponsePresentation {
  ready: boolean;
  cutoverHistoryIndex: number;
  pendingMessageCount: number;
  currentResponses: readonly CurrentThreadResponsePresentationItem[];
  currentResponseMessageIds: ReadonlySet<string>;
  quizGroups: readonly ThreadResponseQuizGroup[];
  layoutSignature: string;
}

function presentationEntries(turn: Turn): FeedEntry[] {
  return turn.presentationEntries ?? turn.allEntries;
}

export function collapsedResponseEntry(
  entry: Extract<FeedEntry, { kind: "message" }>,
  shouldStripQuiz?: (questId: string) => boolean,
): Extract<FeedEntry, { kind: "message" }> {
  const markdown = getAssistantVisibleMarkdown(entry.msg);
  const visibleContent = stripQuestQuizMarkers(markdown, shouldStripQuiz);
  if (visibleContent === markdown) return entry;
  let contentBlocks: ChatMessage["contentBlocks"];
  if (entry.msg.contentBlocks) {
    contentBlocks = [];
    for (const block of entry.msg.contentBlocks) {
      if (block.type !== "text") {
        contentBlocks.push(block);
        continue;
      }
      const visibleText = stripQuestQuizMarkers(block.text, shouldStripQuiz);
      if (visibleText) contentBlocks.push({ ...block, text: visibleText });
    }
  }
  return {
    ...entry,
    msg: {
      ...entry.msg,
      content: visibleContent,
      ...(contentBlocks ? { contentBlocks } : {}),
    },
  };
}

/**
 * An answer as its collapsed card shows it: its prose, without the tool calls the same message went on
 * to make (Claude sends both in one message). Those calls are the turn's activity, counted in its summary.
 */
function answerWithoutToolCalls(
  entry: Extract<FeedEntry, { kind: "message" }>,
): Extract<FeedEntry, { kind: "message" }> {
  const blocks = entry.msg.contentBlocks;
  if (!blocks?.some((block) => block.type === "tool_use")) return entry;
  return { ...entry, msg: { ...entry.msg, contentBlocks: blocks.filter((block) => block.type !== "tool_use") } };
}

function stringArraysEqual(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function isAuthoritativeCurrentResponseMessage(message: ChatMessage, answer: LeaderThreadResponseState): boolean {
  const metadata = message.metadata;
  const explicitProof =
    answer.source === "explicit" &&
    metadata?.leaderThreadRole === "answer" &&
    metadata.threadAnswer?.version === answer.version &&
    stringArraysEqual(metadata.threadAnswer.answerUserMessageIds, answer.answerUserMessageIds);
  const legacyProof =
    answer.source === "legacy" &&
    (metadata?.leaderThreadRole === "response" ||
      (metadata?.leaderUserMessage === true && metadata.leaderThreadRole == null)) &&
    stringArraysEqual(metadata?.threadResponse?.coveredUserMessageIds ?? [], answer.referencedUserMessageIds);
  if (
    message.role !== "assistant" ||
    (!explicitProof && !legacyProof) ||
    metadata?.codexSubagent ||
    message.parentToolUseId != null
  ) {
    return false;
  }
  if (!Number.isInteger(message.historyIndex) || message.historyIndex !== answer.currentHistoryIndex) return false;
  return leaderResponseExactAnswerThreadKey(metadata ?? {}) === normalizeThreadKey(answer.threadKey);
}

function collectQuestQuizGroups(
  sections: readonly FeedSection[],
  cutoverHistoryIndex: number,
): ThreadResponseQuizGroup[] {
  const groups: ThreadResponseQuizGroup[] = [];
  const seen = new Set<string>();
  for (const section of sections) {
    for (const turn of section.turns) {
      const questIds: string[] = [];
      for (const entry of presentationEntries(turn)) {
        if (
          entry.kind !== "message" ||
          entry.msg.role !== "assistant" ||
          !Number.isInteger(entry.msg.historyIndex) ||
          entry.msg.historyIndex! < cutoverHistoryIndex
        )
          continue;
        for (const questId of extractQuestQuizMarkerIds(getAssistantVisibleMarkdown(entry.msg))) {
          if (seen.has(questId)) continue;
          seen.add(questId);
          questIds.push(questId);
        }
      }
      // A Quiz stays with the turn that actually carried its hidden directive.
      if (questIds.length > 0) groups.push({ hostTurnId: turn.id, questIds });
    }
  }
  return groups;
}

function entryHistoryIndex(entry: FeedEntry | null | undefined): number | null {
  return entry?.kind === "message" && Number.isInteger(entry.msg.historyIndex) ? entry.msg.historyIndex! : null;
}

export function threadResponsePresentationTouchesTurn(turn: Turn, presentation: ThreadResponsePresentation): boolean {
  return (
    presentation.currentResponses.some((item) => item.sourceTurnId === turn.id) ||
    presentation.quizGroups.some((group) => group.hostTurnId === turn.id)
  );
}

export function readyThreadResponseAppliesToTurn(turn: Turn, presentation: ThreadResponsePresentation): boolean {
  // A turn holding a current answer is answer-presented even when it began before
  // the thread's first request, as when it only holds answers nobody asked for.
  if (presentation.currentResponses.some((item) => item.sourceTurnId === turn.id)) return true;
  const boundaryHistoryIndex = entryHistoryIndex(turn.userEntry);
  if (boundaryHistoryIndex != null) return boundaryHistoryIndex >= presentation.cutoverHistoryIndex;

  const messageHistoryIndexes = turn.allEntries
    .map((entry) => entryHistoryIndex(entry))
    .filter((historyIndex): historyIndex is number => historyIndex != null);
  const firstMessageHistoryIndex = messageHistoryIndexes.length > 0 ? Math.min(...messageHistoryIndexes) : null;
  return firstMessageHistoryIndex != null && firstMessageHistoryIndex >= presentation.cutoverHistoryIndex;
}

export function resolveThreadResponses(
  sections: readonly FeedSection[],
  state: LeaderThreadResponseProjection | null | undefined,
  threadKey: string,
  enabled = true,
  proofMessages: readonly ChatMessage[] = [],
): ThreadResponsePresentation | null {
  const normalizedThreadKey = normalizeThreadKey(threadKey);
  if (!enabled || normalizedThreadKey === "all") return null;
  if (
    !state ||
    !Number.isInteger(state.cutoverHistoryIndex) ||
    state.cutoverHistoryIndex < 0 ||
    normalizeThreadKey(state.threadKey) !== normalizedThreadKey ||
    state.currentAnswers.length === 0
  ) {
    return null;
  }

  if (state.ready !== (state.pendingMessageCount === 0)) return null;
  const projectedUserMessageIds = new Map<string, string>();
  const projectedHistoryIds = new Map<string, string>();
  let conflictingProjectedUserMessageId = false;
  const registerProjectedUserMessageId = (historyMessageId: string, userMessageId: string) => {
    const existing = projectedUserMessageIds.get(historyMessageId);
    const existingHistoryId = projectedHistoryIds.get(userMessageId);
    if ((existing && existing !== userMessageId) || (existingHistoryId && existingHistoryId !== historyMessageId))
      conflictingProjectedUserMessageId = true;
    else {
      projectedUserMessageIds.set(historyMessageId, userMessageId);
      projectedHistoryIds.set(userMessageId, historyMessageId);
    }
  };
  for (const pending of state.pendingMessages) {
    registerProjectedUserMessageId(pending.historyMessageId, pending.userMessageId);
  }
  for (const response of state.currentAnswers) {
    if (response.referencedUserMessageIds.length !== response.answerUserMessageIds.length) return null;
    response.referencedUserMessageIds.forEach((historyMessageId, index) => {
      registerProjectedUserMessageId(historyMessageId, response.answerUserMessageIds[index]!);
    });
  }
  if (conflictingProjectedUserMessageId) return null;

  const visibleTargets = new Map<
    string,
    {
      turnId: string;
      order: number;
      historyIndex: number;
      userMessageId: string;
      ownerThreadKey: string;
      message: ChatMessage;
    }
  >();
  const visibleOwnedDirectUserIds = new Set<string>();
  const seenVisibleDirectUserIds = new Set<string>();
  let duplicateVisibleDirectUser = false;
  let invalidVisibleDirectUser = false;
  const responseEntries = new Map<string, { turnId: string; entry: Extract<FeedEntry, { kind: "message" }> }>();
  const duplicateResponseEntryIds = new Set<string>();
  let order = 0;
  for (const section of sections) {
    for (const turn of section.turns) {
      if (isUserBoundaryEntry(turn.userEntry) && turn.userEntry?.kind === "message") {
        const userMessage = turn.userEntry.msg;
        const ownerThreadKey = leaderResponseProvenCurrentOwnerThreadKey(userMessage.metadata ?? {});
        const projectedUserMessageId = projectedUserMessageIds.get(userMessage.id);
        const persistedUserMessageId = userMessage.metadata?.leaderUserMessageId;
        if (userMessage.metadata?.leaderResponseCoverageVersion === 1 && ownerThreadKey) {
          if (ownerThreadKey === normalizedThreadKey) visibleOwnedDirectUserIds.add(userMessage.id);
          if (!leaderResponseMessageIsAssociatedWithThread(userMessage.metadata, normalizedThreadKey)) continue;

          if (seenVisibleDirectUserIds.has(userMessage.id)) duplicateVisibleDirectUser = true;
          seenVisibleDirectUserIds.add(userMessage.id);
          if (persistedUserMessageId && projectedUserMessageId && persistedUserMessageId !== projectedUserMessageId) {
            invalidVisibleDirectUser = true;
          }
          const userMessageId = persistedUserMessageId ?? projectedUserMessageId;
          if (typeof userMessageId === "string" && typeof userMessage.historyIndex === "number") {
            visibleTargets.set(userMessage.id, {
              turnId: turn.id,
              order,
              historyIndex: userMessage.historyIndex,
              userMessageId,
              ownerThreadKey,
              message: userMessage,
            });
          }
        }
      }
      for (const entry of presentationEntries(turn)) {
        if (entry.kind !== "message") continue;
        if (responseEntries.has(entry.msg.id)) duplicateResponseEntryIds.add(entry.msg.id);
        responseEntries.set(entry.msg.id, { turnId: turn.id, entry });
      }
      order += 1;
    }
  }

  if (duplicateVisibleDirectUser || invalidVisibleDirectUser) return null;

  // The server may include every original prompt as bounded proof, while only
  // prompts associated with this tab belong in its visible conversation.
  const referencedUsers = new Map<
    string,
    { historyIndex: number; userMessageId: string; ownerThreadKey: string; message: ChatMessage }
  >(visibleTargets);
  const seenProofIds = new Set<string>();
  for (const message of proofMessages) {
    if (!projectedUserMessageIds.has(message.id)) continue;
    if (seenProofIds.has(message.id)) return null;
    seenProofIds.add(message.id);
    const ownerThreadKey = leaderResponseProvenCurrentOwnerThreadKey(message.metadata ?? {});
    const projectedId = projectedUserMessageIds.get(message.id)!;
    const persistedId = message.metadata?.leaderUserMessageId;
    if (
      message.role !== "user" ||
      message.agentSource != null ||
      message.metadata?.codexSubagent ||
      message.parentToolUseId != null ||
      message.metadata?.leaderResponseCoverageVersion !== 1 ||
      !Number.isInteger(message.historyIndex) ||
      !ownerThreadKey ||
      (persistedId && persistedId !== projectedId)
    )
      return null;
    const existing = referencedUsers.get(message.id);
    if (
      existing &&
      (existing.historyIndex !== message.historyIndex ||
        existing.ownerThreadKey !== ownerThreadKey ||
        existing.userMessageId !== projectedId)
    )
      return null;
    referencedUsers.set(message.id, {
      historyIndex: message.historyIndex!,
      userMessageId: projectedId,
      ownerThreadKey,
      message,
    });
  }

  const pendingIds = new Set<string>();
  const pendingAnswerIds = new Set<string>();
  for (const pending of state.pendingMessages) {
    const directUser = visibleTargets.get(pending.historyMessageId);
    if (
      pendingIds.has(pending.historyMessageId) ||
      pendingAnswerIds.has(pending.userMessageId) ||
      !directUser ||
      directUser.message.agentSource != null ||
      directUser.message.metadata?.leaderResponseCoverageVersion !== 1 ||
      directUser.ownerThreadKey !== normalizedThreadKey ||
      directUser.userMessageId !== pending.userMessageId
    ) {
      return null;
    }
    pendingIds.add(pending.historyMessageId);
    pendingAnswerIds.add(pending.userMessageId);
  }
  if (state.pendingMessages.length !== state.pendingMessageCount) return null;

  const coveredIds = new Set<string>();
  const seenResponseMessageIds = new Set<string>();
  const seenResponseHistoryIndexes = new Set<number>();
  const currentResponses: CurrentThreadResponsePresentationItem[] = [];
  for (const response of state.currentAnswers) {
    const responseThreadKey = normalizeThreadKey(response.threadKey);
    const associationProjection = responseThreadKey !== normalizedThreadKey;
    if (
      // Main, a quest's thread or a topic's own thread, as the server routes answers.
      (responseThreadKey !== "main" && !/^q-\d+$/.test(responseThreadKey) && !isTopicViewKey(responseThreadKey)) ||
      (associationProjection && response.source !== "explicit") ||
      // Only an explicit answer may name no messages (a result nobody asked for).
      (response.referencedUserMessageIds.length === 0 && response.source !== "explicit") ||
      response.referencedUserMessageIds.length !== response.answerUserMessageIds.length ||
      response.coveredUserMessageIds.length !== response.coveredAnswerUserMessageIds.length ||
      (response.coveredUserMessageIds.length === 0 && response.source !== "explicit") ||
      new Set(response.referencedUserMessageIds).size !== response.referencedUserMessageIds.length ||
      new Set(response.coveredUserMessageIds).size !== response.coveredUserMessageIds.length ||
      response.coveredUserMessageIds.some((messageId) => !response.referencedUserMessageIds.includes(messageId)) ||
      seenResponseMessageIds.has(response.currentMessageId) ||
      seenResponseHistoryIndexes.has(response.currentHistoryIndex) ||
      duplicateResponseEntryIds.has(response.currentMessageId)
    ) {
      return null;
    }
    seenResponseMessageIds.add(response.currentMessageId);
    seenResponseHistoryIndexes.add(response.currentHistoryIndex);
    const located = responseEntries.get(response.currentMessageId);
    if (!located || !isAuthoritativeCurrentResponseMessage(located.entry.msg, response)) return null;

    const answerMetadata = located.entry.msg.metadata?.threadAnswer;
    const ownerThreadKeys = leaderResponseAnswerOwnerThreadKeys(
      answerMetadata ?? { answerUserMessageIds: response.answerUserMessageIds },
      responseThreadKey,
    );
    if (!ownerThreadKeys) return null;
    const referencedAnchors = response.referencedUserMessageIds.map((messageId) => referencedUsers.get(messageId));
    if (
      referencedAnchors.some(
        (anchor, index) =>
          !anchor ||
          anchor.historyIndex < state.cutoverHistoryIndex ||
          anchor.ownerThreadKey !== ownerThreadKeys.get(response.answerUserMessageIds[index]!) ||
          anchor.userMessageId !== response.answerUserMessageIds[index],
      )
    ) {
      return null;
    }
    if (!answerMetadata?.ownerGroups)
      for (let index = 1; index < referencedAnchors.length; index += 1) {
        if (referencedAnchors[index - 1]!.historyIndex >= referencedAnchors[index]!.historyIndex) return null;
      }
    const visibleAnchors = response.referencedUserMessageIds.flatMap((messageId) => {
      const anchor = visibleTargets.get(messageId);
      return anchor ? [anchor] : [];
    });
    const authoredThreadKey = answerMetadata?.authoredThreadKey ?? responseThreadKey;
    if (visibleAnchors.length === 0 && authoredThreadKey !== normalizedThreadKey) return null;
    const coverageAnchors = response.coveredUserMessageIds.map((messageId) => visibleTargets.get(messageId));
    if (
      coverageAnchors.some(
        (anchor, index) =>
          !anchor ||
          anchor.historyIndex < state.cutoverHistoryIndex ||
          anchor.ownerThreadKey !== normalizedThreadKey ||
          anchor.userMessageId !== response.coveredAnswerUserMessageIds[index],
      )
    ) {
      return null;
    }
    if (!answerMetadata?.ownerGroups)
      for (let index = 1; index < coverageAnchors.length; index += 1) {
        if (coverageAnchors[index - 1]!.order >= coverageAnchors[index]!.order) return null;
      }
    for (const messageId of response.coveredUserMessageIds) {
      if (coveredIds.has(messageId) || pendingIds.has(messageId)) return null;
      coveredIds.add(messageId);
    }
    currentResponses.push({
      response,
      sourceTurnId: located.turnId,
      messageEntry: located.entry,
      collapsedMessageEntry: answerWithoutToolCalls(collapsedResponseEntry(located.entry)),
      referencedUserMessages: referencedAnchors.map((anchor) => {
        const attachmentCount = Math.max(anchor!.message.images?.length ?? 0, anchor!.message.localImages?.length ?? 0);
        const annotations = anchor!.message.metadata?.annotations;
        const homeThreadKey = visibleTargets.has(anchor!.message.id)
          ? undefined
          : leaderMessageThreadKey(anchor!.message.metadata ?? {});
        return {
          historyMessageId: anchor!.message.id,
          userMessageId: anchor!.userMessageId,
          content: anchor!.message.content,
          ...(attachmentCount > 0 ? { attachmentCount } : {}),
          ...(annotations?.length ? { annotations } : {}),
          ...(homeThreadKey ? { homeThreadKey } : {}),
        };
      }),
    });
  }

  // A request shows as soon as it lands, before the server's next answer state counts it: until then
  // one newer than everything in this state is pending. An older one missing here means the state
  // does not fit these messages.
  const stateHistoryIndex = Math.max(
    ...state.pendingMessages.map((pending) => pending.historyIndex),
    ...state.currentAnswers.map((response) => response.currentHistoryIndex),
  );
  const landed: LeaderThreadResponseProjection["pendingMessages"] = [];
  for (const messageId of visibleOwnedDirectUserIds) {
    if (coveredIds.has(messageId) || pendingIds.has(messageId)) continue;
    const target = visibleTargets.get(messageId);
    if (!target || target.historyIndex <= stateHistoryIndex) return null;
    landed.push({
      historyMessageId: messageId,
      userMessageId: target.userMessageId,
      historyIndex: target.historyIndex,
      askedAt: target.message.timestamp,
    });
  }
  const pendingMessages = [...state.pendingMessages, ...landed];
  const ready = state.ready && landed.length === 0;

  // Request references prove association and coverage, not where an answer belongs
  // in time. Keep delayed and superseded answers at their original source turn.
  currentResponses.sort((left, right) => left.response.currentHistoryIndex - right.response.currentHistoryIndex);
  const quizGroups = collectQuestQuizGroups(sections, state.cutoverHistoryIndex);
  const pendingSignature = pendingMessages
    .map((pending) => `${pending.userMessageId}:${pending.historyMessageId}:${pending.historyIndex}`)
    .join("|");
  const responseSignature = currentResponses
    .map(
      ({ response, sourceTurnId }) =>
        `${response.currentMessageId}:${sourceTurnId}:${response.threadKey}:${response.answerUserMessageIds.join(",")}:${response.coveredAnswerUserMessageIds.join(",")}:${response.source}`,
    )
    .join("|");

  const quizSignature = quizGroups.map((group) => `${group.hostTurnId}:${group.questIds.join(",")}`).join("|");

  return {
    ready,
    cutoverHistoryIndex: state.cutoverHistoryIndex,
    pendingMessageCount: pendingMessages.length,
    currentResponses,
    currentResponseMessageIds: new Set(currentResponses.map(({ response }) => response.currentMessageId)),
    quizGroups,
    layoutSignature: `${state.cutoverHistoryIndex}:${ready ? "ready" : "active"}:${pendingMessages.length}:${responseSignature}:${pendingSignature}:${quizSignature}`,
  };
}
