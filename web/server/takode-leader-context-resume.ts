import type {
  BoardRow,
  BoardRowSessionStatus,
  BrowserIncomingMessage,
  CLIResultMessage,
  SessionNotification,
} from "./session-types.js";
import type { QuestmasterTask } from "./quest-types.js";
import { hasQuestReviewMetadata, isQuestReviewInboxUnread } from "./quest-types.js";
import { indexedLiveQuestFeedbackEntries } from "../shared/quest-feedback.js";
import { findTurnBoundaries } from "./takode-messages.js";
import type { LeaderWait, LeaderWaitState } from "./bridge/leader-wait-check.js";
import { threadAddress } from "../shared/topic-thread-key.js";
import {
  QUEST_JOURNEY_HINTS,
  getQuestJourneyCurrentPhaseId,
  getQuestJourneyPhase,
  getQuestJourneyPhaseForState,
  type QuestJourneyPhase,
} from "../shared/quest-journey.js";

type ParticipantRole = "worker" | "reviewer";
type ParticipantStatus = "running" | "idle" | "disconnected" | "archived" | "missing";

export interface LeaderContextResumeSessionRef {
  sessionId: string;
  sessionNum: number | null;
  name?: string | null;
}

export interface LeaderContextResumeMessageSource extends LeaderContextResumeSessionRef {
  messageIndex: number;
  timestamp: number;
}

export interface LeaderContextResumeParticipant extends LeaderContextResumeSessionRef {
  role: ParticipantRole;
  status: ParticipantStatus;
  claimedQuestId?: string | null;
  claimedQuestStatus?: string | null;
  verificationInboxUnread?: boolean;
  messageHistory: BrowserIncomingMessage[];
}

export interface LeaderContextResumeInput {
  leader: LeaderContextResumeSessionRef & {
    isOrchestrator: boolean;
    messageHistory: BrowserIncomingMessage[];
    notifications: SessionNotification[];
    board: BoardRow[];
    completedBoard?: BoardRow[];
  };
  rowSessionStatuses: Record<string, BoardRowSessionStatus>;
  participants: Map<string, LeaderContextResumeParticipant>;
  loadQuest: (questId: string) => Promise<QuestmasterTask | null>;
  /** Threads the leader marks Waiting, with what will end each wait (`describeLeaderWaits`). */
  waitingThreads?: LeaderWait[];
}

/** A thread the leader marks Waiting, and what will end the wait. */
export interface LeaderContextResumeWaitingThread {
  /** The thread's address (`q-12`, `t-34`, `main`). */
  thread: string;
  summary: string;
  since: number;
  /** "backed": something will bring news (`detail` says what); "ended" / "unbacked": settle it. */
  state: LeaderWaitState["kind"];
  detail?: string;
}

export interface LeaderContextResumeNotificationObservation {
  notificationId: string;
  category: SessionNotification["category"];
  summary: string;
  timestamp: number;
  source?: LeaderContextResumeMessageSource;
}

export interface LeaderContextResumeParticipantObservation {
  sessionId: string;
  sessionNum: number | null;
  name?: string | null;
  role: ParticipantRole;
  status: ParticipantStatus;
}

export interface LeaderContextResumeInstructionObservation {
  participantRole: ParticipantRole;
  participantSessionId: string;
  participantSessionNum: number | null;
  phaseId?: string;
  summary: string;
  source: LeaderContextResumeMessageSource;
}

export interface LeaderContextResumeResultObservation {
  participantRole: ParticipantRole;
  participantSessionId: string;
  participantSessionNum: number | null;
  phaseId?: string;
  summary: string;
  source: LeaderContextResumeMessageSource;
}

export interface LeaderContextResumeQuestObservation {
  questId: string;
  title: string;
  currentBoardPhase: string;
  worker?: LeaderContextResumeParticipantObservation;
  reviewer?: LeaderContextResumeParticipantObservation;
  questStatus?: string | null;
  questOwnerSessionId?: string | null;
  rowUpdatedAt: number;
  currentPhaseInstructionMatched: boolean;
  currentPhaseResultMatched: boolean;
  lastRelevantLeaderInstruction?: LeaderContextResumeInstructionObservation;
  latestFallbackLeaderInstruction?: LeaderContextResumeInstructionObservation;
  latestCurrentPhaseResult?: LeaderContextResumeResultObservation;
  latestSupportingResult?: LeaderContextResumeResultObservation;
}

export interface LeaderContextResumeQuestSynthesis {
  questId: string;
  whyHere: string;
  whyHereSource?: LeaderContextResumeMessageSource;
  latestMeaningfulResult?: string;
  latestMeaningfulResultSource?: LeaderContextResumeMessageSource;
  nextLeaderAction: string;
  mismatchNote?: string;
  warnings: string[];
}

export interface LeaderContextResumeReviewNotificationQuestObservation {
  questId: string;
  title: string;
  questStatus: string | null;
  verificationInboxUnread?: boolean;
  verificationCheckedCount?: number;
  verificationTotalCount?: number;
  commitCount: number;
  latestSummaryPreview?: string;
  latestNotification: LeaderContextResumeNotificationObservation;
  notificationIds: string[];
  notificationCount: number;
  activeBoardQuest: boolean;
}

export interface LeaderContextResumeReviewNotificationQuestSynthesis {
  questId: string;
  statusSummary: string;
  nextLeaderAction: string;
  warnings: string[];
}

export interface LeaderContextResumeInterruptedDirectUserWorkObservation {
  threadKey: string;
  questId?: string;
  source: LeaderContextResumeMessageSource;
  recycleMarkerSource: LeaderContextResumeMessageSource;
}

export interface LeaderContextResumeInterruptedDirectUserWorkSynthesis {
  threadKey: string;
  summary: string;
  nextLeaderAction: string;
  source: LeaderContextResumeMessageSource;
}

export interface LeaderContextResumeCompletedBoardQuestObservation {
  questId: string;
  title: string;
  status: string;
  completedAt: number;
  rowUpdatedAt: number;
}

export interface LeaderContextResumeModel {
  leader: LeaderContextResumeSessionRef;
  observed: {
    unresolvedUserDecisions: LeaderContextResumeNotificationObservation[];
    unresolvedNotifications: LeaderContextResumeNotificationObservation[];
    interruptedDirectUserWork: LeaderContextResumeInterruptedDirectUserWorkObservation[];
    reviewNotificationQuests: LeaderContextResumeReviewNotificationQuestObservation[];
    recentCompletedBoardQuests?: LeaderContextResumeCompletedBoardQuestObservation[];
    waitingThreads?: LeaderContextResumeWaitingThread[];
    activeBoardQuests: LeaderContextResumeQuestObservation[];
    warnings: string[];
  };
  synthesized: {
    interruptedDirectUserWork: LeaderContextResumeInterruptedDirectUserWorkSynthesis[];
    reviewNotificationQuests: LeaderContextResumeReviewNotificationQuestSynthesis[];
    activeBoardQuests: LeaderContextResumeQuestSynthesis[];
    warnings: string[];
    suggestedCommands: string[];
  };
}

type LeaderDirectedTurn = {
  participant: LeaderContextResumeParticipant;
  startIndex: number;
  endIndex: number;
  startTimestamp: number;
  endTimestamp: number;
  content: string;
  primaryPhaseId?: string;
  phaseIds: string[];
  resultSummary: string;
  resultSource?: LeaderContextResumeMessageSource;
  startSource: LeaderContextResumeMessageSource;
};

type MatchedPhaseMention = {
  phaseId: string;
  start: number;
  end: number;
};

type DerivedTurnResult = {
  summary: string;
  sourceIndex: number;
  sourceTimestamp: number;
};

const PHASE_PATTERNS: Record<string, RegExp[]> = {
  work: [/\bwork(?:ing)?\b/i],
  alignment: [/\balignment\b/i, /\bplanning\b/i, /\bread[\s-]?in\b/i],
  explore: [/\bexplore\b/i, /\bexploring\b/i, /\bexploration\b/i],
  implement: [/\bimplement\b/i, /\bimplementing\b/i, /\bimplementation\b/i],
  "code-review": [/\bcode[\s-]?review(?:ing)?\b/i, /\breviewer-groom\b/i, /\bskeptic-review\b/i],
  "mental-simulation": [/\bmental[\s-]?simulation\b/i],
  execute: [/\bexecute\b/i, /\bexecuting\b/i, /\bexecution\b/i],
  "outcome-review": [/\boutcome[\s-]?review(?:ing)?\b/i],
  // Work dispatches name their exit ("stop after the guarded Work-to-Memory
  // transition"); that names the end of Work, not a Memory dispatch.
  memory: [/(?<!\bwork\s*(?:-to-|->|→)\s*)\bmemory\b/i, /\bfinal[\s-]?memory\b/i, /\bdurable[\s-]?closure\b/i],
  bookkeeping: [/\bbookkeeping\b/i, /\bstate[\s-]?update\b/i, /\bstream[\s-]?update\b/i],
  port: [/\bport\b/i, /\bporting\b/i],
};

const MAX_REVIEW_NOTIFICATION_QUESTS_IN_TEXT = 8;
const MAX_RECENT_COMPLETED_BOARD_QUESTS = 10;

function truncate(text: string, max = 120): string {
  const trimmed = text.trim().replace(/\s+/g, " ");
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, Math.max(0, max - 1)).trimEnd()}...`;
}

function extractTimestamp(message: BrowserIncomingMessage | undefined): number {
  if (!message) return 0;
  switch (message.type) {
    case "user_message":
    case "compact_marker":
    case "permission_approved":
    case "permission_denied":
      return message.timestamp || 0;
    case "assistant":
      return message.timestamp || 0;
    default:
      return 0;
  }
}

function extractAssistantText(message: Extract<BrowserIncomingMessage, { type: "assistant" }>): string {
  const blocks = message.message?.content ?? [];
  return blocks
    .filter((block): block is Extract<(typeof blocks)[number], { type: "text" }> => block.type === "text")
    .map((block) => block.text)
    .join("\n")
    .trim();
}

function deriveTurnResultSummary(
  messages: BrowserIncomingMessage[],
  startIndex: number,
  endIndex: number,
  fallbackResultTimestamp: number,
): DerivedTurnResult | null {
  let lastAssistant: DerivedTurnResult | null = null;
  for (let index = startIndex; index <= endIndex; index += 1) {
    const message = messages[index];
    if (message?.type === "assistant") {
      const text = extractAssistantText(message);
      if (text) {
        lastAssistant = {
          summary: truncate(text),
          sourceIndex: index,
          sourceTimestamp: extractTimestamp(message),
        };
      }
      continue;
    }
    if (message?.type === "result") {
      const resultText = message.data.result?.trim();
      if (resultText) {
        return {
          summary: truncate(resultText),
          sourceIndex: index,
          sourceTimestamp: fallbackResultTimestamp,
        };
      }
      if (lastAssistant) return lastAssistant;
      if (message.data.is_error && message.data.errors?.length) {
        return {
          summary: truncate(message.data.errors.join("; ")),
          sourceIndex: index,
          sourceTimestamp: fallbackResultTimestamp,
        };
      }
    }
  }
  return lastAssistant;
}

function matchPhaseMentions(content: string): MatchedPhaseMention[] {
  const matches: MatchedPhaseMention[] = [];
  for (const [phaseId, patterns] of Object.entries(PHASE_PATTERNS)) {
    let earliestMatch: MatchedPhaseMention | null = null;
    for (const pattern of patterns) {
      const match = pattern.exec(content);
      if (!match || match.index == null) continue;
      const candidate = {
        phaseId,
        start: match.index,
        end: match.index + match[0].length,
      };
      if (!earliestMatch || candidate.start < earliestMatch.start) earliestMatch = candidate;
    }
    if (earliestMatch) matches.push(earliestMatch);
  }
  return matches.sort((left, right) => left.start - right.start || left.end - right.end);
}

function phaseIdsForMessage(content: string): string[] {
  return matchPhaseMentions(content).map((match) => match.phaseId);
}

function isQuestRelevant(content: string, questId: string, participant: LeaderContextResumeParticipant): boolean {
  if (content.toLowerCase().includes(questId.toLowerCase())) return true;
  return participant.claimedQuestId === questId;
}

function makeMessageSource(
  session: LeaderContextResumeSessionRef,
  messageIndex: number,
  timestamp: number,
): LeaderContextResumeMessageSource {
  return {
    sessionId: session.sessionId,
    sessionNum: session.sessionNum,
    name: session.name,
    messageIndex,
    timestamp,
  };
}

function collectLeaderDirectedTurns(
  participant: LeaderContextResumeParticipant,
  leaderSessionId: string,
  questId: string,
): LeaderDirectedTurn[] {
  const turns = findTurnBoundaries(participant.messageHistory);
  const collected: LeaderDirectedTurn[] = [];
  for (const turn of turns) {
    const startMessage = participant.messageHistory[turn.startIdx];
    if (startMessage?.type !== "user_message") continue;
    if (startMessage.agentSource?.sessionId !== leaderSessionId) continue;
    if (!isQuestRelevant(startMessage.content || "", questId, participant)) continue;
    const phaseMentions = matchPhaseMentions(startMessage.content || "");
    const phaseIds = phaseMentions.map((mention) => mention.phaseId);
    const endIndex = turn.endIdx >= 0 ? turn.endIdx : participant.messageHistory.length - 1;
    const resultMessage =
      turn.endIdx >= 0 && participant.messageHistory[turn.endIdx]?.type === "result"
        ? (participant.messageHistory[turn.endIdx] as Extract<BrowserIncomingMessage, { type: "result" }>)
        : null;
    const startTimestamp = extractTimestamp(startMessage);
    // A result's own time when stored with one; older results only give Claude's duration.
    const endTimestamp = resultMessage
      ? resultMessage.timestamp ||
        startTimestamp + (((resultMessage.data as CLIResultMessage).duration_ms as number | undefined) ?? 0)
      : startTimestamp;
    const derivedResult =
      turn.endIdx >= 0
        ? deriveTurnResultSummary(participant.messageHistory, turn.startIdx, endIndex, endTimestamp)
        : null;
    collected.push({
      participant,
      startIndex: turn.startIdx,
      endIndex: turn.endIdx,
      startTimestamp,
      endTimestamp,
      content: startMessage.content || "",
      primaryPhaseId: phaseMentions[0]?.phaseId,
      phaseIds,
      resultSummary: derivedResult?.summary ?? "",
      resultSource: derivedResult
        ? makeMessageSource(participant, derivedResult.sourceIndex, derivedResult.sourceTimestamp)
        : undefined,
      startSource: makeMessageSource(participant, turn.startIdx, startTimestamp),
    });
  }
  return collected;
}

function phaseDispatchLabel(phase: QuestJourneyPhase | null): string {
  if (!phase) return "dispatch";
  return phase.id.replace(/-/g, "_").toUpperCase();
}

function phaseDispatchLabelForPhaseId(phaseId?: string | null): string {
  if (!phaseId) return "QUEST_RELEVANT";
  const phase = getQuestJourneyPhase(phaseId);
  return phase ? phaseDispatchLabel(phase) : phaseId.replace(/-/g, "_").toUpperCase();
}

function describeMatchedInstruction(phase: QuestJourneyPhase | null): string {
  return `explicit \`${phaseDispatchLabel(phase)}\` dispatch`;
}

function describeDerivedPhaseContext(turn: LeaderDirectedTurn): string | null {
  const primaryPhaseId = turn.primaryPhaseId;
  if (!primaryPhaseId) return null;
  const primaryLabel = `\`${phaseDispatchLabelForPhaseId(primaryPhaseId)}\``;
  const secondaryLabels = turn.phaseIds
    .filter((phaseId) => phaseId !== primaryPhaseId)
    .map((phaseId) => `\`${phaseDispatchLabelForPhaseId(phaseId)}\``);
  if (secondaryLabels.length === 0) return primaryLabel;
  return `${primaryLabel} turn that also mentions ${secondaryLabels.join(" and ")}`;
}

function describeFallbackInstruction(turn: LeaderDirectedTurn): string {
  const phaseContext = describeDerivedPhaseContext(turn);
  if (phaseContext?.includes(" turn that also mentions ")) return `earlier dispatch from a ${phaseContext}`;
  if (phaseContext) return `earlier ${phaseContext} dispatch`;
  return "earlier quest-relevant leader turn";
}

function describeFallbackResult(turn: LeaderDirectedTurn): string {
  const phaseContext = describeDerivedPhaseContext(turn);
  if (phaseContext?.includes(" turn that also mentions ")) {
    return `supporting earlier ${turn.participant.role} result from a ${phaseContext} "${turn.resultSummary}"`;
  }
  if (phaseContext) return `supporting earlier ${phaseContext} ${turn.participant.role} result "${turn.resultSummary}"`;
  return `supporting earlier quest-relevant ${turn.participant.role} result "${turn.resultSummary}"`;
}

function findCurrentPhaseInstruction(
  relevantTurns: LeaderDirectedTurn[],
  phase: QuestJourneyPhase | null,
): LeaderDirectedTurn | undefined {
  if (!phase) return undefined;
  return relevantTurns.find((turn) => turn.participant.role === phase.assigneeRole && turn.phaseIds.includes(phase.id));
}

function buildParticipantObservation(
  participant: LeaderContextResumeParticipant | undefined,
  rowStatusParticipant: BoardRowSessionStatus["worker"] | BoardRowSessionStatus["reviewer"],
  role: ParticipantRole,
): LeaderContextResumeParticipantObservation | undefined {
  if (participant) {
    return {
      sessionId: participant.sessionId,
      sessionNum: participant.sessionNum,
      name: participant.name,
      role,
      status: participant.status,
    };
  }
  if (!rowStatusParticipant) return undefined;
  return {
    sessionId: rowStatusParticipant.sessionId,
    sessionNum: rowStatusParticipant.sessionNum ?? null,
    name: rowStatusParticipant.name,
    role,
    status: rowStatusParticipant.status ?? "missing",
  };
}

function linkSession(session: LeaderContextResumeSessionRef | undefined): string {
  if (!session) return "unknown session";
  if (session.sessionNum != null) return `[#${session.sessionNum}](session:${session.sessionNum})`;
  return session.name?.trim() || session.sessionId.slice(0, 8);
}

function linkMessage(source: LeaderContextResumeMessageSource | undefined): string {
  if (!source) return "unknown source";
  if (source.sessionNum != null)
    return `[#${source.sessionNum} msg ${source.messageIndex}](session:${source.sessionNum}:${source.messageIndex})`;
  return `${source.sessionId.slice(0, 8)} msg ${source.messageIndex}`;
}

function formatNotificationId(notificationId: string): string {
  const match = /^n-(\d+)$/i.exec(notificationId);
  return match ? match[1] : notificationId;
}

function parseNotificationQuestIds(summary: string): string[] {
  return [...new Set([...summary.matchAll(/\bq-\d+\b/gi)].map((match) => match[0].toLowerCase()))];
}

function formatQuestStatus(status: string | null | undefined): string {
  return status ?? "unknown";
}

function formatThreadLabel(threadKey: string, questId?: string): string {
  const normalized = threadKey.trim().toLowerCase();
  if (normalized === "main") return "main";
  if (/^q-\d+$/.test(normalized)) return `[${normalized}](quest:${questId ?? normalized})`;
  return threadKey;
}

function formatTimestamp(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return "unknown";
  return new Date(timestamp).toISOString();
}

function getVerificationProgress(
  quest: QuestmasterTask | null,
): { checked: number; total: number; inboxUnread?: boolean } | null {
  if (!quest || !("verificationItems" in quest)) return null;
  const items = quest.verificationItems ?? [];
  return {
    checked: items.filter((item) => item.checked).length,
    total: items.length,
    ...(hasQuestReviewMetadata(quest) ? { inboxUnread: isQuestReviewInboxUnread(quest) } : {}),
  };
}

function latestQuestSummaryPreview(quest: QuestmasterTask | null): string | undefined {
  const indexedFeedback = indexedLiveQuestFeedbackEntries(quest?.feedback).map(({ index, ...entry }) => ({
    entry,
    index,
  }));
  const latestAgent = [...indexedFeedback]
    .reverse()
    .find(({ entry }) => entry.author === "agent" && entry.text.trim().length > 0);
  const latestAny = latestAgent ?? [...indexedFeedback].reverse().find(({ entry }) => entry.text.trim().length > 0);
  if (latestAny) return `#${latestAny.index} ${truncate(latestAny.entry.text, 110)}`;
  if (quest && "notes" in quest && typeof quest.notes === "string" && quest.notes.trim()) {
    return truncate(quest.notes, 110);
  }
  return undefined;
}

function buildReviewNotificationStatusSummary(
  observation: LeaderContextResumeReviewNotificationQuestObservation,
): string {
  const parts = [formatQuestStatus(observation.questStatus)];
  if (isReviewPendingObservation(observation)) {
    parts.push(observation.verificationInboxUnread ? "unread review inbox" : "under review");
  }
  if (observation.verificationTotalCount != null && observation.verificationCheckedCount != null) {
    parts.push(`verification ${observation.verificationCheckedCount}/${observation.verificationTotalCount}`);
  }
  parts.push(`commits ${observation.commitCount}`);
  if (observation.notificationCount > 1) parts.push(`${observation.notificationCount} notifications`);
  if (observation.activeBoardQuest) parts.push("also active on board");
  return parts.join("; ");
}

function buildReviewNotificationNextAction(observation: LeaderContextResumeReviewNotificationQuestObservation): string {
  if (isReviewPendingObservation(observation)) {
    return observation.verificationInboxUnread
      ? "human review inbox triage"
      : "inspect review state and resolve the stale review notification if no follow-up is needed";
  }
  if (observation.questStatus === "done") {
    return "resolve the stale review notification if no follow-up is needed";
  }
  if (observation.activeBoardQuest) return "inspect the active board row before resolving the review notification";
  if (observation.questStatus === "in_progress") {
    return "inspect the notification source; the quest is still in progress";
  }
  if (observation.questStatus === null) return "inspect the notification source; quest details were unavailable";
  return "inspect quest status and decide whether the review notification is stale";
}

function buildReviewNotificationWarnings(observation: LeaderContextResumeReviewNotificationQuestObservation): string[] {
  const warnings: string[] = [];
  if (observation.questStatus === null) warnings.push("quest details unavailable");
  if (isReviewPendingObservation(observation) && observation.verificationInboxUnread !== true) {
    warnings.push("review notification remains unresolved although the review inbox is not unread");
  }
  if (observation.questStatus === "done" && !isReviewPendingObservation(observation)) {
    warnings.push("review notification remains unresolved for a final done quest");
  }
  if (observation.activeBoardQuest && observation.questStatus !== "in_progress") {
    warnings.push("quest lifecycle and active board state may be out of sync");
  }
  return warnings;
}

function rankReviewNotificationQuest(observation: LeaderContextResumeReviewNotificationQuestObservation): number {
  if (isReviewPendingObservation(observation) && observation.verificationInboxUnread === true) return 0;
  if (isReviewPendingObservation(observation)) return 1;
  if (observation.activeBoardQuest) return 2;
  if (observation.questStatus === "in_progress") return 3;
  if (observation.questStatus === "done") return 4;
  return 5;
}

function isReviewPendingObservation(observation: LeaderContextResumeReviewNotificationQuestObservation): boolean {
  return observation.questStatus === "needs_verification" || observation.verificationInboxUnread !== undefined;
}

function buildMismatchNote(
  quest: QuestmasterTask | null,
  workerParticipant: LeaderContextResumeParticipant | undefined,
  participants: Map<string, LeaderContextResumeParticipant>,
): string | undefined {
  if (!quest) return "quest details are unavailable";
  const notes: string[] = [];
  if (quest.status !== "in_progress") {
    notes.push(`quest lifecycle is \`${quest.status}\` while the board row is still active`);
  }
  if (
    "sessionId" in quest &&
    typeof quest.sessionId === "string" &&
    workerParticipant &&
    quest.sessionId !== workerParticipant.sessionId
  ) {
    const owner = participants.get(quest.sessionId);
    notes.push(
      `quest owner is ${linkSession(owner ?? { sessionId: quest.sessionId, sessionNum: null })} but board worker is ${linkSession(workerParticipant)}`,
    );
  }
  return notes.length > 0 ? notes.join("; ") : undefined;
}

function buildWhyHere(
  currentInstruction: LeaderDirectedTurn | undefined,
  fallbackInstruction: LeaderDirectedTurn | undefined,
  supportingResult: LeaderDirectedTurn | undefined,
  phase: QuestJourneyPhase | null,
): { summary: string; source?: LeaderContextResumeMessageSource } {
  if (currentInstruction && supportingResult?.resultSource && supportingResult.resultSummary) {
    return {
      summary: describeFallbackResult(supportingResult),
      source: supportingResult.resultSource,
    };
  }
  if (currentInstruction) {
    return {
      summary: describeMatchedInstruction(phase),
      source: currentInstruction.startSource,
    };
  }
  if (supportingResult?.resultSource && supportingResult.resultSummary) {
    return {
      summary: `current phase has no matched \`${phaseDispatchLabel(phase)}\` dispatch; latest context is ${describeFallbackResult(supportingResult)}`,
      source: supportingResult.resultSource,
    };
  }
  if (fallbackInstruction) {
    return {
      summary: `current phase has no matched \`${phaseDispatchLabel(phase)}\` dispatch; latest quest-relevant leader turn is ${describeFallbackInstruction(fallbackInstruction)}`,
      source: fallbackInstruction.startSource,
    };
  }
  return {
    summary: `current phase has no matched \`${phaseDispatchLabel(phase)}\` dispatch in recent participant history`,
  };
}

function buildNextLeaderAction(args: {
  row: BoardRow;
  phase: QuestJourneyPhase | null;
  currentInstructionMatched: boolean;
  fallbackInstruction?: LeaderDirectedTurn;
  latestCurrentPhaseResult?: LeaderDirectedTurn;
  worker?: LeaderContextResumeParticipantObservation;
  reviewer?: LeaderContextResumeParticipantObservation;
}): string {
  const { row, phase, currentInstructionMatched, fallbackInstruction, latestCurrentPhaseResult, worker, reviewer } =
    args;
  if ((row.waitForInput ?? []).length > 0) {
    return `wait for same-session user input ${row.waitForInput!.map((notificationId) => formatNotificationId(notificationId)).join(", ")}`;
  }
  if ((row.status || "").trim().toUpperCase() === "PROPOSED") {
    return row.journey?.nextLeaderAction ?? QUEST_JOURNEY_HINTS.PROPOSED;
  }
  if (phase?.assigneeRole === "reviewer" && !reviewer) {
    return "attach or inspect the reviewer for this row";
  }
  if (phase?.assigneeRole !== "reviewer" && !worker) {
    return "attach or inspect the worker for this row";
  }
  if (latestCurrentPhaseResult?.resultSummary) {
    if (phase?.id === "port" && /\b(sync|synced|sha|commit|ported)\b/i.test(latestCurrentPhaseResult.resultSummary)) {
      return "remove the row and send the final quest handoff";
    }
    if (phase?.assigneeRole === "reviewer") {
      return "read the reviewer result and either send rework or advance";
    }
    return "read the worker report and choose the next phase";
  }
  if (!currentInstructionMatched && phase) {
    const participant = phase.assigneeRole === "reviewer" ? reviewer : worker;
    const inspectTarget = participant
      ? linkSession(participant)
      : phase.assigneeRole === "reviewer"
        ? "the reviewer"
        : "the worker";
    const resend = `resend the \`${phaseDispatchLabel(phase)}\` instruction if it never actually went out`;
    return participant ? `inspect ${inspectTarget} and ${resend}` : `inspect the row and ${resend}`;
  }
  if (fallbackInstruction) {
    const participant = fallbackInstruction.participant;
    const sessionLabel = linkSession(participant);
    if (participant.status === "disconnected" || participant.status === "archived") {
      return `inspect ${sessionLabel}; current phase is waiting on that report`;
    }
    return `wait for the ${participant.role} report from ${sessionLabel}`;
  }
  return (
    row.journey?.nextLeaderAction ??
    (row.status ? QUEST_JOURNEY_HINTS[row.status] : "inspect the row history and decide the next orchestration step")
  );
}

function buildLatestMeaningfulResult(args: {
  currentInstructionMatched: boolean;
  latestCurrentPhaseResult?: LeaderDirectedTurn;
  supportingResult?: LeaderDirectedTurn;
}): { summary?: string; source?: LeaderContextResumeMessageSource } {
  const { currentInstructionMatched, latestCurrentPhaseResult, supportingResult } = args;
  if (latestCurrentPhaseResult?.resultSummary && latestCurrentPhaseResult.resultSource) {
    return {
      summary: latestCurrentPhaseResult.resultSummary,
      source: latestCurrentPhaseResult.resultSource,
    };
  }
  if (!currentInstructionMatched && supportingResult?.resultSummary && supportingResult.resultSource) {
    return {
      summary: describeFallbackResult(supportingResult),
      source: supportingResult.resultSource,
    };
  }
  return {};
}

function commandForSource(source: LeaderContextResumeMessageSource | undefined): string | null {
  if (!source || source.sessionNum == null) return null;
  return `takode read ${source.sessionNum} ${source.messageIndex}`;
}

function isDirectUserWorkMessage(
  message: BrowserIncomingMessage | undefined,
): message is Extract<BrowserIncomingMessage, { type: "user_message" }> {
  return message?.type === "user_message" && !message.agentSource?.sessionId && !!message.content?.trim();
}

function collectInterruptedDirectUserWork(
  leader: LeaderContextResumeInput["leader"],
): LeaderContextResumeInterruptedDirectUserWorkObservation[] {
  let markerIndex = -1;
  for (let index = leader.messageHistory.length - 1; index >= 0; index -= 1) {
    const message = leader.messageHistory[index];
    if (message?.type === "compact_marker" && message.markerKind === "session_recycled") {
      markerIndex = index;
      break;
    }
  }
  if (markerIndex < 0) return [];
  const marker = leader.messageHistory[markerIndex];
  if (!marker) return [];

  let scanStart = 0;
  for (let index = markerIndex - 1; index >= 0; index -= 1) {
    if (leader.messageHistory[index]?.type === "result") {
      scanStart = index + 1;
      break;
    }
  }

  const recycleMarkerSource = makeMessageSource(leader, markerIndex, extractTimestamp(marker));
  const observations: LeaderContextResumeInterruptedDirectUserWorkObservation[] = [];
  for (let index = scanStart; index < markerIndex; index += 1) {
    const message = leader.messageHistory[index];
    if (!isDirectUserWorkMessage(message)) continue;
    const threadKey = message.threadKey?.trim() || "main";
    observations.push({
      threadKey,
      ...(message.questId ? { questId: message.questId } : {}),
      source: makeMessageSource(leader, index, extractTimestamp(message)),
      recycleMarkerSource,
    });
  }
  return observations;
}

function peekCommandForParticipant(participant: LeaderContextResumeParticipantObservation | undefined): string | null {
  if (!participant || participant.sessionNum == null) return null;
  return `takode peek ${participant.sessionNum}`;
}

export async function buildLeaderContextResume(input: LeaderContextResumeInput): Promise<LeaderContextResumeModel> {
  if (input.leader.isOrchestrator !== true) {
    throw new Error("Session is not recognized as a leader/orchestrator session");
  }

  const leaderMessageIndexes = new Map<string, number>();
  for (let index = input.leader.messageHistory.length - 1; index >= 0; index -= 1) {
    const message = input.leader.messageHistory[index];
    if (message?.type === "assistant" && message.message?.id && !leaderMessageIndexes.has(message.message.id)) {
      leaderMessageIndexes.set(message.message.id, index);
    }
  }

  const unresolvedNotifications = input.leader.notifications
    .filter((notification) => notification.done !== true)
    .map((notification) => ({
      notificationId: notification.id,
      category: notification.category,
      summary: notification.summary?.trim() || "(no summary)",
      timestamp: notification.timestamp,
      source:
        notification.messageId && leaderMessageIndexes.has(notification.messageId)
          ? makeMessageSource(
              input.leader,
              leaderMessageIndexes.get(notification.messageId)!,
              extractTimestamp(input.leader.messageHistory[leaderMessageIndexes.get(notification.messageId)!]),
            )
          : undefined,
    }))
    .sort((left, right) => left.notificationId.localeCompare(right.notificationId, undefined, { numeric: true }));

  const questCache = new Map<string, Promise<QuestmasterTask | null>>();
  const loadQuestCached = (questId: string): Promise<QuestmasterTask | null> => {
    const cached = questCache.get(questId);
    if (cached) return cached;
    const loaded = input.loadQuest(questId);
    questCache.set(questId, loaded);
    return loaded;
  };

  const activeBoardQuestIds = new Set(input.leader.board.map((row) => row.questId));
  const reviewNotificationsByQuest = new Map<string, LeaderContextResumeNotificationObservation[]>();
  for (const notification of unresolvedNotifications) {
    if (notification.category !== "review") continue;
    for (const questId of parseNotificationQuestIds(notification.summary)) {
      const notifications = reviewNotificationsByQuest.get(questId) ?? [];
      notifications.push(notification);
      reviewNotificationsByQuest.set(questId, notifications);
    }
  }

  const observedReviewNotificationQuests: LeaderContextResumeReviewNotificationQuestObservation[] = [];
  for (const [questId, notifications] of reviewNotificationsByQuest) {
    const quest = await loadQuestCached(questId);
    const latestNotification = [...notifications].sort((left, right) => {
      const leftTimestamp = left.source?.timestamp ?? left.timestamp;
      const rightTimestamp = right.source?.timestamp ?? right.timestamp;
      return (
        rightTimestamp - leftTimestamp ||
        right.notificationId.localeCompare(left.notificationId, undefined, { numeric: true })
      );
    })[0]!;
    const verificationProgress = getVerificationProgress(quest);
    const latestSummaryPreview = latestQuestSummaryPreview(quest);
    observedReviewNotificationQuests.push({
      questId,
      title:
        quest?.title || latestNotification.summary.replace(/^\s*q-\d+\s+ready for review:\s*/i, "").trim() || questId,
      questStatus: quest?.status ?? null,
      ...(verificationProgress
        ? {
            verificationCheckedCount: verificationProgress.checked,
            verificationTotalCount: verificationProgress.total,
            ...(verificationProgress.inboxUnread != null
              ? { verificationInboxUnread: verificationProgress.inboxUnread }
              : {}),
          }
        : {}),
      commitCount: quest?.commitShas?.length ?? 0,
      ...(latestSummaryPreview ? { latestSummaryPreview } : {}),
      latestNotification,
      notificationIds: notifications.map((notification) => notification.notificationId),
      notificationCount: notifications.length,
      activeBoardQuest: activeBoardQuestIds.has(questId),
    });
  }
  observedReviewNotificationQuests.sort((left, right) => {
    const rankDelta = rankReviewNotificationQuest(left) - rankReviewNotificationQuest(right);
    if (rankDelta !== 0) return rankDelta;
    const leftTimestamp = left.latestNotification.source?.timestamp ?? left.latestNotification.timestamp;
    const rightTimestamp = right.latestNotification.source?.timestamp ?? right.latestNotification.timestamp;
    return rightTimestamp - leftTimestamp || left.questId.localeCompare(right.questId, undefined, { numeric: true });
  });

  const synthesizedReviewNotificationQuests = observedReviewNotificationQuests.map((observation) => ({
    questId: observation.questId,
    statusSummary: buildReviewNotificationStatusSummary(observation),
    nextLeaderAction: buildReviewNotificationNextAction(observation),
    warnings: buildReviewNotificationWarnings(observation),
  }));

  const interruptedDirectUserWork = collectInterruptedDirectUserWork(input.leader);
  const synthesizedInterruptedDirectUserWork = interruptedDirectUserWork.map((observation) => ({
    threadKey: observation.threadKey,
    summary: `${formatThreadLabel(observation.threadKey, observation.questId)} user message interrupted before a result`,
    nextLeaderAction:
      "inspect the message, continue it if still actionable, or explicitly report why it cannot continue",
    source: observation.source,
  }));

  const recentCompletedBoardQuests: LeaderContextResumeCompletedBoardQuestObservation[] = [];
  const sortedCompletedRows = [...(input.leader.completedBoard ?? [])]
    .filter((row) => row.questId)
    .sort(
      (left, right) =>
        (right.completedAt ?? right.updatedAt ?? 0) - (left.completedAt ?? left.updatedAt ?? 0) ||
        right.questId.localeCompare(left.questId),
    )
    .slice(0, MAX_RECENT_COMPLETED_BOARD_QUESTS);
  for (const row of sortedCompletedRows) {
    const quest = await loadQuestCached(row.questId);
    recentCompletedBoardQuests.push({
      questId: row.questId,
      title: row.title || quest?.title || row.questId,
      status: row.status || "COMPLETED",
      completedAt: row.completedAt ?? row.updatedAt ?? 0,
      rowUpdatedAt: row.updatedAt,
    });
  }

  const observedQuests: LeaderContextResumeQuestObservation[] = [];
  const synthesizedQuests: LeaderContextResumeQuestSynthesis[] = [];
  const warnings = new Set<string>();
  const suggestedCommands: string[] = [];

  for (const row of input.leader.board) {
    const rowStatus = input.rowSessionStatuses[row.questId];
    const workerId = row.worker || rowStatus?.worker?.sessionId;
    const reviewerId = rowStatus?.reviewer?.sessionId;
    const workerParticipant = workerId ? input.participants.get(workerId) : undefined;
    const reviewerParticipant = reviewerId ? input.participants.get(reviewerId) : undefined;
    const workerObservation = buildParticipantObservation(workerParticipant, rowStatus?.worker, "worker");
    const reviewerObservation = buildParticipantObservation(reviewerParticipant, rowStatus?.reviewer, "reviewer");
    const quest = await loadQuestCached(row.questId);
    const phase =
      getQuestJourneyPhase(getQuestJourneyCurrentPhaseId(row.journey, row.status)) ??
      getQuestJourneyPhaseForState(row.status);
    const relevantTurns = [workerParticipant, reviewerParticipant]
      .filter((participant): participant is LeaderContextResumeParticipant => !!participant)
      .flatMap((participant) => collectLeaderDirectedTurns(participant, input.leader.sessionId, row.questId))
      .sort((left, right) => right.startTimestamp - left.startTimestamp || right.startIndex - left.startIndex);

    const currentPhaseInstruction = findCurrentPhaseInstruction(relevantTurns, phase);
    const fallbackInstruction = currentPhaseInstruction ? undefined : relevantTurns[0];

    const latestCurrentPhaseResult =
      currentPhaseInstruction && currentPhaseInstruction.resultSource && currentPhaseInstruction.resultSummary
        ? currentPhaseInstruction
        : undefined;

    const supportingResult = relevantTurns.find((turn) => {
      if (!turn.resultSource || !turn.resultSummary) return false;
      if (
        currentPhaseInstruction &&
        turn.startIndex === currentPhaseInstruction.startIndex &&
        turn.participant.sessionId === currentPhaseInstruction.participant.sessionId
      ) {
        return false;
      }
      if (currentPhaseInstruction) return turn.endTimestamp <= currentPhaseInstruction.startTimestamp;
      return true;
    });
    const latestMeaningfulResult = buildLatestMeaningfulResult({
      currentInstructionMatched: !!currentPhaseInstruction,
      latestCurrentPhaseResult,
      supportingResult,
    });

    const mismatchNote = buildMismatchNote(quest, workerParticipant, input.participants);
    if (mismatchNote) warnings.add(`${row.questId}: ${mismatchNote}`);

    const rowWarnings: string[] = [];
    if ((row.status || "").trim().toUpperCase() !== "PROPOSED" && !currentPhaseInstruction) {
      rowWarnings.push(`no matched current-phase \`${phaseDispatchLabel(phase)}\` dispatch found`);
    }
    if (
      (row.status || "").trim().toUpperCase() !== "PROPOSED" &&
      phase?.assigneeRole === "reviewer" &&
      !reviewerObservation
    ) {
      rowWarnings.push("current review phase has no reviewer session");
    }
    if (
      (row.status || "").trim().toUpperCase() !== "PROPOSED" &&
      phase?.assigneeRole !== "reviewer" &&
      !workerObservation
    ) {
      rowWarnings.push("current worker phase has no worker session");
    }
    for (const warning of rowWarnings) warnings.add(`${row.questId}: ${warning}`);

    const whyHere = buildWhyHere(currentPhaseInstruction, fallbackInstruction, supportingResult, phase);
    const nextLeaderAction = buildNextLeaderAction({
      row,
      phase,
      currentInstructionMatched: !!currentPhaseInstruction,
      fallbackInstruction,
      latestCurrentPhaseResult,
      worker: workerObservation,
      reviewer: reviewerObservation,
    });

    observedQuests.push({
      questId: row.questId,
      title: row.title || quest?.title || row.questId,
      currentBoardPhase: row.status || phase?.boardState || "UNKNOWN",
      ...(workerObservation ? { worker: workerObservation } : {}),
      ...(reviewerObservation ? { reviewer: reviewerObservation } : {}),
      questStatus: quest?.status ?? null,
      questOwnerSessionId: quest && "sessionId" in quest ? (quest.sessionId ?? null) : null,
      rowUpdatedAt: row.updatedAt,
      currentPhaseInstructionMatched: !!currentPhaseInstruction,
      currentPhaseResultMatched: !!latestCurrentPhaseResult,
      ...(currentPhaseInstruction
        ? {
            lastRelevantLeaderInstruction: {
              participantRole: currentPhaseInstruction.participant.role,
              participantSessionId: currentPhaseInstruction.participant.sessionId,
              participantSessionNum: currentPhaseInstruction.participant.sessionNum,
              phaseId: phase?.id,
              summary: describeMatchedInstruction(phase),
              source: currentPhaseInstruction.startSource,
            },
          }
        : {}),
      ...(fallbackInstruction
        ? {
            latestFallbackLeaderInstruction: {
              participantRole: fallbackInstruction.participant.role,
              participantSessionId: fallbackInstruction.participant.sessionId,
              participantSessionNum: fallbackInstruction.participant.sessionNum,
              phaseId: fallbackInstruction.primaryPhaseId,
              summary: describeFallbackInstruction(fallbackInstruction),
              source: fallbackInstruction.startSource,
            },
          }
        : {}),
      ...(latestCurrentPhaseResult
        ? {
            latestCurrentPhaseResult: {
              participantRole: latestCurrentPhaseResult.participant.role,
              participantSessionId: latestCurrentPhaseResult.participant.sessionId,
              participantSessionNum: latestCurrentPhaseResult.participant.sessionNum,
              phaseId: phase?.id,
              summary: latestCurrentPhaseResult.resultSummary,
              source: latestCurrentPhaseResult.resultSource!,
            },
          }
        : {}),
      ...(supportingResult
        ? {
            latestSupportingResult: {
              participantRole: supportingResult.participant.role,
              participantSessionId: supportingResult.participant.sessionId,
              participantSessionNum: supportingResult.participant.sessionNum,
              phaseId: supportingResult.primaryPhaseId,
              summary: supportingResult.resultSummary,
              source: supportingResult.resultSource!,
            },
          }
        : {}),
    });

    synthesizedQuests.push({
      questId: row.questId,
      whyHere: whyHere.summary,
      ...(whyHere.source ? { whyHereSource: whyHere.source } : {}),
      ...(latestMeaningfulResult.summary && latestMeaningfulResult.source
        ? {
            latestMeaningfulResult: latestMeaningfulResult.summary,
            latestMeaningfulResultSource: latestMeaningfulResult.source,
          }
        : {}),
      nextLeaderAction,
      ...(mismatchNote ? { mismatchNote } : {}),
      warnings: rowWarnings,
    });

    const sourceCommand = commandForSource(
      latestCurrentPhaseResult?.resultSource ?? supportingResult?.resultSource ?? fallbackInstruction?.startSource,
    );
    if (sourceCommand && !suggestedCommands.includes(sourceCommand)) suggestedCommands.push(sourceCommand);
    const peekCommand = peekCommandForParticipant(
      phase?.assigneeRole === "reviewer"
        ? (reviewerObservation ?? workerObservation)
        : (workerObservation ?? reviewerObservation),
    );
    if (peekCommand && !suggestedCommands.includes(peekCommand)) suggestedCommands.push(peekCommand);
  }

  if (unresolvedNotifications.some((notification) => notification.category === "needs-input")) {
    suggestedCommands.unshift("takode notify list");
  }
  let interruptedCommandInsertIndex = suggestedCommands[0] === "takode notify list" ? 1 : 0;
  for (const observation of interruptedDirectUserWork) {
    const sourceCommand = commandForSource(observation.source);
    if (sourceCommand && !suggestedCommands.includes(sourceCommand)) {
      suggestedCommands.splice(interruptedCommandInsertIndex, 0, sourceCommand);
      interruptedCommandInsertIndex += 1;
    }
  }
  for (const observation of observedReviewNotificationQuests.slice(0, MAX_REVIEW_NOTIFICATION_QUESTS_IN_TEXT)) {
    const sourceCommand = commandForSource(observation.latestNotification.source);
    if (sourceCommand && !suggestedCommands.includes(sourceCommand)) suggestedCommands.push(sourceCommand);
    const questStatusCommand = `quest status ${observation.questId}`;
    if (!suggestedCommands.includes(questStatusCommand)) suggestedCommands.push(questStatusCommand);
  }

  return {
    leader: {
      sessionId: input.leader.sessionId,
      sessionNum: input.leader.sessionNum,
      name: input.leader.name,
    },
    observed: {
      unresolvedUserDecisions: unresolvedNotifications.filter(
        (notification) => notification.category === "needs-input",
      ),
      unresolvedNotifications,
      interruptedDirectUserWork,
      reviewNotificationQuests: observedReviewNotificationQuests,
      recentCompletedBoardQuests,
      waitingThreads: (input.waitingThreads ?? []).map(observeWaitingThread),
      activeBoardQuests: observedQuests,
      warnings: [...warnings],
    },
    synthesized: {
      interruptedDirectUserWork: synthesizedInterruptedDirectUserWork,
      reviewNotificationQuests: synthesizedReviewNotificationQuests,
      activeBoardQuests: synthesizedQuests,
      warnings: [...warnings],
      suggestedCommands: suggestedCommands.slice(0, 5),
    },
  };
}

export function renderLeaderContextResumeText(model: LeaderContextResumeModel): string {
  const lines: string[] = [];
  lines.push(`Recovery for ${linkSession(model.leader)}`);

  const unresolvedUserDecisions = model.observed.unresolvedUserDecisions;
  if (unresolvedUserDecisions.length === 0) {
    lines.push("- unresolved user decisions: none");
  } else {
    lines.push(`- unresolved user decisions: ${unresolvedUserDecisions.length}`);
    for (const notification of unresolvedUserDecisions) {
      const sourceSuffix = notification.source ? ` from ${linkMessage(notification.source)}` : "";
      lines.push(`  - ${formatNotificationId(notification.notificationId)}: ${notification.summary}${sourceSuffix}`);
    }
  }

  const interruptedDirectUserWork = model.observed.interruptedDirectUserWork ?? [];
  const synthesizedInterruptedDirectUserWork = model.synthesized.interruptedDirectUserWork ?? [];
  lines.push("");
  if (interruptedDirectUserWork.length === 0) {
    lines.push("Interrupted direct user work before latest session recycle: none");
  } else {
    lines.push(`Interrupted direct user work before latest session recycle: ${interruptedDirectUserWork.length}`);
    for (const [index, observation] of interruptedDirectUserWork.entries()) {
      const synthesized = synthesizedInterruptedDirectUserWork[index];
      const command = commandForSource(observation.source);
      lines.push(
        `- ${synthesized?.summary ?? `${formatThreadLabel(observation.threadKey, observation.questId)} user message interrupted before a result`} from ${linkMessage(observation.source)}${command ? `; inspect with \`${command}\`` : ""}`,
      );
      lines.push(
        `  next leader action: ${synthesized?.nextLeaderAction ?? "inspect the message and decide whether it is still actionable"}`,
      );
    }
    lines.push(
      "- scoped-wait reminder: unresolved quest/thread needs-input prompts block only their owner; continue unrelated direct work independently when it does not depend on that answer",
    );
  }

  const reviewNotificationQuests = model.observed.reviewNotificationQuests ?? [];
  const synthesizedReviewNotificationQuests = model.synthesized.reviewNotificationQuests ?? [];
  const reviewNotificationCount = new Set(
    reviewNotificationQuests.flatMap(
      (notificationQuest) => notificationQuest.notificationIds ?? [notificationQuest.latestNotification.notificationId],
    ),
  );
  lines.push("");
  if (reviewNotificationQuests.length === 0) {
    lines.push("Review notifications / verification-ready quests: none");
  } else {
    lines.push(
      `Review notifications / review-ready quests: ${reviewNotificationQuests.length} quest${reviewNotificationQuests.length === 1 ? "" : "s"} from ${reviewNotificationCount.size} notification${reviewNotificationCount.size === 1 ? "" : "s"}`,
    );
    const visibleReviewNotificationQuests = reviewNotificationQuests.slice(0, MAX_REVIEW_NOTIFICATION_QUESTS_IN_TEXT);
    for (const [index, observedQuest] of visibleReviewNotificationQuests.entries()) {
      const synthesizedQuest = synthesizedReviewNotificationQuests[index];
      const sourceSuffix = observedQuest.latestNotification.source
        ? ` from ${linkMessage(observedQuest.latestNotification.source)}`
        : "";
      lines.push("");
      lines.push(`[${observedQuest.questId}](quest:${observedQuest.questId}) -- ${observedQuest.title}`);
      lines.push(`- status: ${synthesizedQuest?.statusSummary ?? formatQuestStatus(observedQuest.questStatus)}`);
      lines.push(`- latest review notification: ${observedQuest.latestNotification.summary}${sourceSuffix}`);
      if (observedQuest.latestSummaryPreview) {
        lines.push(`- latest summary: ${observedQuest.latestSummaryPreview}`);
      }
      lines.push(`- next leader action: ${synthesizedQuest?.nextLeaderAction ?? "inspect quest status"}`);
      for (const warning of synthesizedQuest?.warnings ?? []) {
        lines.push(`- warning: ${warning}`);
      }
    }
    const omittedCount = reviewNotificationQuests.length - visibleReviewNotificationQuests.length;
    if (omittedCount > 0) {
      const omittedNotifications = new Set(
        reviewNotificationQuests
          .slice(visibleReviewNotificationQuests.length)
          .flatMap(
            (notificationQuest) =>
              notificationQuest.notificationIds ?? [notificationQuest.latestNotification.notificationId],
          ),
      );
      lines.push("");
      lines.push(
        `- omitted ${omittedCount} older/lower-priority review quest${omittedCount === 1 ? "" : "s"} from text output (${omittedNotifications.size} notification${omittedNotifications.size === 1 ? "" : "s"}); use \`--json\` or \`takode notify list\` for the full set`,
      );
    }
  }

  const recentCompletedBoardQuests = model.observed.recentCompletedBoardQuests ?? [];
  lines.push("");
  if (recentCompletedBoardQuests.length === 0) {
    lines.push("Recent completed workboard quests: none");
  } else {
    lines.push(
      `Recent completed workboard quests: ${recentCompletedBoardQuests.length} latest${recentCompletedBoardQuests.length === MAX_RECENT_COMPLETED_BOARD_QUESTS ? " shown" : ""}`,
    );
    for (const completedQuest of recentCompletedBoardQuests) {
      lines.push(`[${completedQuest.questId}](quest:${completedQuest.questId}) -- ${completedQuest.title}`);
      lines.push(`- completed: ${formatTimestamp(completedQuest.completedAt)}; status: ${completedQuest.status}`);
    }
  }

  lines.push("", ...renderWaitingThreads(model.observed.waitingThreads ?? []));

  const representedReviewQuestIds = new Set(reviewNotificationQuests.map((quest) => quest.questId));
  const extraNotifications = model.observed.unresolvedNotifications.filter((notification) => {
    if (notification.category === "needs-input") return false;
    if (notification.category !== "review") return true;
    const questIds = parseNotificationQuestIds(notification.summary);
    if (questIds.length === 0) return true;
    return questIds.some((questId) => !representedReviewQuestIds.has(questId));
  });
  if (extraNotifications.length > 0) {
    const visibleExtraNotifications = extraNotifications.slice(0, 5);
    lines.push("");
    lines.push(`Other unresolved same-session notifications: ${extraNotifications.length}`);
    for (const notification of visibleExtraNotifications) {
      const sourceSuffix = notification.source ? ` from ${linkMessage(notification.source)}` : "";
      lines.push(`- ${notification.category}: ${notification.summary}${sourceSuffix}`);
    }
    if (extraNotifications.length > visibleExtraNotifications.length) {
      lines.push(
        `- omitted ${extraNotifications.length - visibleExtraNotifications.length} more; use \`takode notify list\``,
      );
    }
  }

  lines.push("");
  lines.push(`Active quests: ${model.observed.activeBoardQuests.length}`);
  if (model.observed.activeBoardQuests.length === 0) {
    lines.push("- none");
  }

  for (const [index, observedQuest] of model.observed.activeBoardQuests.entries()) {
    const synthesizedQuest = model.synthesized.activeBoardQuests[index];
    const workerSummary = observedQuest.worker
      ? `${linkSession(observedQuest.worker)} ${observedQuest.worker.status}`
      : "no worker";
    const reviewerSummary = observedQuest.reviewer
      ? `${linkSession(observedQuest.reviewer)} ${observedQuest.reviewer.status}`
      : "no reviewer";
    lines.push("");
    lines.push(`[${observedQuest.questId}](quest:${observedQuest.questId}) -- ${observedQuest.currentBoardPhase}`);
    lines.push(`- worker/reviewer: ${workerSummary} / ${reviewerSummary}`);
    lines.push(
      `- why here: ${synthesizedQuest.whyHere}${synthesizedQuest.whyHereSource ? ` from ${linkMessage(synthesizedQuest.whyHereSource)}` : ""}`,
    );
    if (observedQuest.lastRelevantLeaderInstruction) {
      lines.push(
        `- last leader instruction: ${observedQuest.lastRelevantLeaderInstruction.summary} from ${linkMessage(observedQuest.lastRelevantLeaderInstruction.source)}`,
      );
    } else if (observedQuest.latestFallbackLeaderInstruction) {
      lines.push(
        `- last leader instruction: no matched current-phase dispatch; latest quest-relevant leader turn is ${observedQuest.latestFallbackLeaderInstruction.summary} from ${linkMessage(observedQuest.latestFallbackLeaderInstruction.source)}`,
      );
    } else {
      lines.push("- last leader instruction: no matched current-phase dispatch found");
    }
    if (synthesizedQuest.latestMeaningfulResult && synthesizedQuest.latestMeaningfulResultSource) {
      lines.push(
        `- latest result: ${synthesizedQuest.latestMeaningfulResult} from ${linkMessage(synthesizedQuest.latestMeaningfulResultSource)}`,
      );
    } else if (!observedQuest.currentPhaseInstructionMatched) {
      lines.push("- latest result: no matched current-phase result because the active-phase dispatch was not found");
    } else {
      lines.push("- latest result: none since that instruction");
    }
    lines.push(`- next leader action: ${synthesizedQuest.nextLeaderAction}`);
    if (synthesizedQuest.mismatchNote) {
      lines.push(`- note: ${synthesizedQuest.mismatchNote}`);
    }
  }

  lines.push("");
  lines.push("Warnings");
  if (model.synthesized.warnings.length === 0) {
    lines.push("- none");
  } else {
    for (const warning of model.synthesized.warnings) {
      lines.push(`- ${warning}`);
    }
  }

  lines.push("");
  lines.push("Suggested commands");
  if (model.synthesized.suggestedCommands.length === 0) {
    lines.push("- none");
  } else {
    for (const command of model.synthesized.suggestedCommands) {
      lines.push(`- \`${command}\``);
    }
  }

  return lines.join("\n");
}

function observeWaitingThread(wait: LeaderWait): LeaderContextResumeWaitingThread {
  const detail =
    wait.state.kind === "backed" ? wait.state.by : wait.state.kind === "ended" ? wait.state.why : undefined;
  return {
    thread: threadAddress(wait.threadKey),
    summary: wait.status.summary,
    since: wait.status.timestamp,
    state: wait.state.kind,
    ...(detail ? { detail } : {}),
  };
}

/** Waiting threads, those to settle first: after compaction the leader cannot otherwise know them. */
function renderWaitingThreads(waits: LeaderContextResumeWaitingThread[]): string[] {
  if (waits.length === 0) return ["Waiting threads: none"];
  const toSettle = waits.filter((wait) => wait.state !== "backed");
  const settleNote =
    toSettle.length > 0
      ? ` (${toSettle.length} with nothing left running: post what the user still needs there, then mark Ready, or re-mark Waiting naming what it waits on)`
      : "";
  const lines = [`Waiting threads: ${waits.length}${settleNote}`];
  for (const wait of [...toSettle, ...waits.filter((candidate) => candidate.state === "backed")]) {
    const state =
      wait.state === "backed"
        ? `waits on ${wait.detail}`
        : wait.state === "ended"
          ? `ended: ${wait.detail}`
          : "nothing tied to it";
    lines.push(`- ${wait.thread} since ${formatTimestamp(wait.since)}: "${wait.summary}" -- ${state}`);
  }
  return lines;
}
