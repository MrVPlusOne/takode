import { leaderMessageThreadKey, leaderResponseOriginalThreadKey } from "../shared/leader-thread-response-routing.js";
import { threadAddress } from "../shared/topic-thread-key.js";
import { authoritativeMessageOwner } from "./authoritative-message-owner.js";
import { buildLeaderThreadResponseStates } from "./leader-thread-response.js";
import { buildLeaderUserMessageIdentities, type LeaderUserMessageIdentity } from "./leader-user-message-id.js";
import { isResultAnswer } from "./leader-history-messages.js";
import { questSources } from "./quest-source-index.js";
import { isRootAgentHistoryMessage } from "./root-agent-feed-message.js";
import type { ActiveTurnRoute, BoardRow, BrowserIncomingMessage } from "./session-types.js";
import { findSideQuestAnswer, sideQuestNoteFor } from "./side-quest.js";
import { isActualHumanUserMessage } from "./user-message-classification.js";

/**
 * Helps leaders record where a quest came from (`--source-message uN`) without guessing for them.
 * A quest filed without a source is its own conversation, and its completion makes its thread
 * unread even when that thread holds nothing but the Quest complete card. Takode says so in three
 * places the leader already reads: the `quest create` output, the quest's first worker event (shell
 * pipes often hide the create output) and the event that reports it done. It names a request the
 * quest probably answers only from narrow, trustworthy places (see findSourceCandidates); it never
 * records one itself. What it remembers lives in memory: after a restart it simply stays quiet.
 */

/** A user's request a quest filed without a source probably helps answer. */
export interface SourceCandidate {
  /** The request's session-scoped ID (uN). */
  userMessageId: string;
  /** The thread that owns the request now. */
  threadKey: string;
  /** The first words of the request, so a wrong suggestion shows at a glance. */
  quote: string;
}

/** The leader session fields the hints read. */
export interface QuestSourceHintSession {
  id: string;
  messageHistory: BrowserIncomingMessage[];
  /** History indexes of the inputs the running turn received. */
  userMessageIdsThisTurn?: ReadonlyArray<number>;
  /** The thread the leader is writing in. */
  activeTurnRoute?: ActiveTurnRoute | null;
  board?: ReadonlyMap<string, Pick<BoardRow, "createdAt" | "completedAt">>;
  completedBoard?: ReadonlyMap<string, Pick<BoardRow, "createdAt" | "completedAt">>;
}

/** A quest a leader filed without a source, and what Takode suggested for it. */
interface SourcelessQuest {
  leaderId: string;
  createdAt: number;
  candidates: SourceCandidate[];
  /** Its first worker event came (the create line is repeated there at most once). */
  repeated: boolean;
}

/** At most this many candidates are named. */
const MAX_CANDIDATES = 2;
/** Unanswered requests older than this are not suggested. */
const CANDIDATE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const QUOTE_CHARS = 32;
/** A completion's note rides on news about the quest within this time. */
const COMPLETION_NOTE_WINDOW_MS = 24 * 60 * 60 * 1000;
const HERD_SOURCE_ID = "herd-events";
/** Bounds for the in-memory records below. */
const MAX_REMEMBERED = 500;

const sourceless = new Map<string, SourcelessQuest>();
/** The sources of quests leaders filed recently: sibling quests filed in one turn share them. */
const filings = new Map<string, Array<{ userMessageId: string; at: number }>>();
/** Completions the leader was already told about (leader, quest, completion time). */
const completionsTold = new Set<string>();

/**
 * Called when a leader files a quest. A quest filed with a source is remembered for its siblings
 * filed in the same turn; one filed without is remembered with the requests it probably answers.
 */
export function recordLeaderQuestFiling(
  session: QuestSourceHintSession,
  quest: { questId: string; createdAt: number; followUpOf?: ReadonlyArray<string> },
  sourceUserMessageId: string | undefined,
  now = Date.now(),
): void {
  if (sourceUserMessageId) {
    const list = filings.get(session.id) ?? [];
    list.push({ userMessageId: sourceUserMessageId, at: now });
    filings.set(session.id, list.slice(-50));
    return;
  }
  if (sourceless.size >= MAX_REMEMBERED) sourceless.delete(sourceless.keys().next().value!);
  sourceless.set(quest.questId.toLowerCase(), {
    leaderId: session.id,
    createdAt: quest.createdAt,
    candidates: findSourceCandidates(session, quest.followUpOf ?? [], now),
    repeated: false,
  });
}

/**
 * The line `quest create` prints last for a quest its leader filed without a source: what the quest
 * is, and the request it probably helps answer with the command that records it. Null when the
 * quest was not filed that way by this leader, or got a source since.
 */
export function ownConversationLine(leaderId: string, questId: string): string | null {
  const key = questId.toLowerCase();
  const filed = sourceless.get(key);
  if (!filed || filed.leaderId !== leaderId || questSources.get(key)) return null;
  return formatOwnConversationLine(key, filed.candidates);
}

/**
 * What a leader's news about a quest's thread (a worker event, a landing notice) adds about where
 * the quest's result belongs: the side-quest note; else, on the quest's first worker event, the
 * create line again when a suggested request is still open; else, once its completion made its
 * thread unread with nothing in it for the user, how to fix that.
 */
export function questThreadNote(session: QuestSourceHintSession, threadKey: string, now = Date.now()): string | null {
  const questId = threadKey.toLowerCase();
  const row = session.board?.get(questId) ?? session.completedBoard?.get(questId);
  const sideQuest = sideQuestNoteFor(session.messageHistory, session.id, questId, row?.createdAt);
  if (sideQuest || !/^q-\d+$/.test(questId)) return sideQuest;
  const filed = sourceless.get(questId);
  const mine = filed?.leaderId === session.id && !questSources.get(questId) ? filed : undefined;
  const candidates = mine ? stillOpenCandidates(session, questId, mine.candidates, mine.createdAt) : [];
  const completedAt = session.board?.has(questId) ? undefined : session.completedBoard?.get(questId)?.completedAt;
  if (completedAt !== undefined) {
    // Only a fresh completion: a long-done quest's thread getting news after a restart is not one.
    if (now - completedAt > COMPLETION_NOTE_WINDOW_MS) return null;
    return emptyCompletionNote(session, questId, row!.createdAt, completedAt, candidates);
  }
  if (!mine || mine.repeated) return null;
  mine.repeated = true;
  return candidates.length ? formatOwnConversationLine(questId, candidates) : null;
}

/**
 * The requests a quest filed without a source probably helps answer, newest first and at most two:
 * the user's messages the running turn received; the sources of other quests filed in this turn;
 * then requests from the last week still unanswered in a thread the turn works with (where a user
 * message or worker event arrived, where the leader writes, a `--follow-up-of` quest's thread;
 * never Main). Turns started only by timers or other sessions suggest nothing: those quests rightly
 * have no source here. IDs quoted in a quest's text and a parent quest's own source are never used.
 */
export function findSourceCandidates(
  session: QuestSourceHintSession,
  followUpOf: ReadonlyArray<string>,
  now = Date.now(),
): SourceCandidate[] {
  const identities = buildLeaderUserMessageIdentities(session.messageHistory);
  const byIndex = new Map(identities.map((entry) => [entry.historyIndex, entry]));
  const byId = new Map(identities.map((entry) => [entry.userMessageId, entry]));
  const found: SourceCandidate[] = [];
  const add = (entry: LeaderUserMessageIdentity | undefined) => {
    if (entry && !found.some((candidate) => candidate.userMessageId === entry.userMessageId))
      found.push(candidate(entry));
  };
  const threads = new Set<string>();
  let turnStartedAt = Number.POSITIVE_INFINITY;
  let asked = false;
  for (const index of session.userMessageIdsThisTurn ?? []) {
    const input = session.messageHistory[index];
    if (input?.type !== "user_message") continue;
    turnStartedAt = Math.min(turnStartedAt, input.timestamp ?? turnStartedAt);
    const userMessage = byIndex.get(index);
    if (!userMessage && input.agentSource?.sessionId !== HERD_SOURCE_ID) continue;
    asked = true;
    add(userMessage);
    threads.add(userMessage ? authoritativeMessageOwner(userMessage.message).threadKey : leaderMessageThreadKey(input));
  }
  if (!asked) return [];
  for (const filing of filings.get(session.id) ?? [])
    if (filing.at >= turnStartedAt) add(byId.get(filing.userMessageId));
  if (session.activeTurnRoute?.threadKey) threads.add(session.activeTurnRoute.threadKey.toLowerCase());
  for (const questId of followUpOf) threads.add(questId.toLowerCase());
  threads.delete("main");
  const stateOf = buildLeaderThreadResponseStates(session);
  const open = [...threads].flatMap((threadKey) => stateOf(threadKey).projection.pendingMessages);
  for (const pending of open.sort((a, b) => b.askedAt - a.askedAt)) {
    if (now - pending.askedAt <= CANDIDATE_MAX_AGE_MS) add(byId.get(pending.userMessageId));
  }
  return found.slice(0, MAX_CANDIDATES);
}

/** The create line: the quest is its own conversation, and the requests it may belong to. */
export function formatOwnConversationLine(questId: string, candidates: ReadonlyArray<SourceCandidate>): string {
  const what = `${questId} is its own conversation (no --source-message): its completion makes its thread unread`;
  if (candidates.length === 0) return `${what}, so post its results there.`;
  return `${what}. If it helps answer ${describeCandidates(candidates)}, record that request: ${recordCommands(questId, candidates)}.`;
}

/**
 * Whether a quest's thread holds nothing written for the user since `since` (its board row's
 * start, which is also a reopened quest's new round): no message of the user's in it (written
 * there, or handed off to it), no leader answer and no report.
 */
export function threadHoldsNothingForUser(
  history: ReadonlyArray<BrowserIncomingMessage>,
  questId: string,
  since: number,
): boolean {
  for (const message of history) {
    if (!isRootAgentHistoryMessage(message)) continue;
    if (message.type === "user_message") {
      if (!isActualHumanUserMessage(message) || authoritativeMessageOwner(message).threadKey !== questId) continue;
      if ((message.timestamp ?? 0) >= since || leaderResponseOriginalThreadKey(message) !== questId) return false;
    } else if (isResultAnswer(message) || message.type === "markdown_report") {
      if ((message.timestamp ?? 0) >= since && leaderMessageThreadKey(message) === questId) return false;
    }
  }
  return true;
}

/** Forgets everything remembered, for tests. */
export function resetQuestSourceHintsForTest(): void {
  sourceless.clear();
  filings.clear();
  completionsTold.clear();
}

function emptyCompletionNote(
  session: QuestSourceHintSession,
  questId: string,
  startedAt: number,
  completedAt: number,
  candidates: ReadonlyArray<SourceCandidate>,
): string | null {
  const key = `${session.id}\u0000${questId}\u0000${completedAt}`;
  if (completionsTold.has(key)) return null;
  if (completionsTold.size >= MAX_REMEMBERED) completionsTold.clear();
  completionsTold.add(key);
  if (!threadHoldsNothingForUser(session.messageHistory, questId, startedAt)) return null;
  const record = candidates.length
    ? `record the request it answers (${describeCandidates(candidates)}): ${recordCommands(questId, candidates)}`
    : `record the request it answers: \`quest edit ${questId} --source-message uN\``;
  return (
    `${questId} is done, and its completion made its thread unread with nothing in it written for the user, only the Quest complete card. ` +
    `If its result is reported in another thread, ${record}; its unread completion is then withdrawn. ` +
    `Otherwise post its result in ${questId} as an answer.`
  );
}

/** The suggested requests nobody has answered since the quest was filed (a "filed it" answer in the filing turn doesn't count). */
function stillOpenCandidates(
  session: QuestSourceHintSession,
  questId: string,
  candidates: ReadonlyArray<SourceCandidate>,
  createdAt: number,
): SourceCandidate[] {
  if (candidates.length === 0) return [];
  const identities = new Map(
    buildLeaderUserMessageIdentities(session.messageHistory).map((entry) => [entry.userMessageId, entry]),
  );
  return candidates.flatMap((suggested) => {
    const entry = identities.get(suggested.userMessageId);
    if (!entry) return [];
    const source = {
      threadKey: authoritativeMessageOwner(entry.message).threadKey,
      userMessageId: entry.userMessageId,
      historyIndex: entry.historyIndex,
      timestamp: entry.message.timestamp,
    };
    return findSideQuestAnswer(session.messageHistory, source, questId, createdAt)
      ? []
      : [{ ...suggested, threadKey: source.threadKey }];
  });
}

function candidate(entry: LeaderUserMessageIdentity): SourceCandidate {
  const text = entry.message.content.replace(/\s+/g, " ").trim();
  return {
    userMessageId: entry.userMessageId,
    threadKey: authoritativeMessageOwner(entry.message).threadKey,
    quote: text.length > QUOTE_CHARS ? `${text.slice(0, QUOTE_CHARS).trimEnd()}…` : text,
  };
}

function describeCandidates(candidates: ReadonlyArray<SourceCandidate>): string {
  return candidates
    .map((entry) => `${entry.userMessageId} ("${entry.quote}" in ${threadAddress(entry.threadKey)})`)
    .join(" or ");
}

function recordCommands(questId: string, candidates: ReadonlyArray<SourceCandidate>): string {
  return candidates.map((entry) => `\`quest edit ${questId} --source-message ${entry.userMessageId}\``).join(" or ");
}
