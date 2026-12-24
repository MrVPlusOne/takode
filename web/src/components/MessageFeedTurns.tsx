import { dividersAboveStrips } from "./feed-strip-dividers.js";
import { MinuteBoundaryTimestamp } from "./MinuteBoundaryTimestamp.js";
import { MainQuestStrip, MainQuestStripsContext, mainQuestStrips } from "./MainQuestStrip.js";
import { StartedQuestsContext } from "./QuestForkLinks.js";
import { Fragment, memo, useContext, useMemo, type ComponentProps, type CSSProperties, type ReactNode } from "react";
import type { ChatMessage, PendingCodexInput, PendingUserUpload } from "../types.js";
import type { LeaderThreadStatus } from "../../shared/thread-status-marker.js";
import { getEntryId, isUserBoundaryEntry, type FeedEntry, type Turn } from "../hooks/use-feed-model.js";
import { FeedEntries, isCompactableHerdEventEntry } from "./MessageFeedEntries.js";
import { CodexSubagentTurnSegment } from "./CodexSubagentTurnSegment.js";
import { TurnActivityDisclosure } from "./TurnActivitySummary.js";
import { extractQuestQuizMarkerIds } from "./AssistantQuestQuizContent.js";
import {
  appendTimedMessagesFromEntries,
  buildMinuteBoundaryLabelMap,
  getQuestCompletionFeedBlockId,
  getQuestRoundChangesFeedBlockId,
  getTurnFeedBlockId,
  isTimedChatMessage,
} from "./message-feed-utils.js";
import type { FeedSection } from "./message-feed-sections.js";
import { PawTrailAvatar, HidePawContext } from "./PawTrail.js";
import { getAssistantVisibleMarkdown } from "../utils/assistant-message-renderability.js";
import { CompactFeedActivity } from "./CompactFeedActivity.js";
import {
  collapsedResponseEntry,
  readyThreadResponseAppliesToTurn,
  type ThreadResponsePresentation,
} from "./thread-response-presentation.js";
import {
  collapsedPresentationForTurn,
  finalFoldTail,
  readyResponsePresentation,
  type TurnFinalFold,
} from "./turn-final-fold.js";
import {
  CollapsedTurnRows,
  readyThreadResponseRows,
  readyThreadResponseTurnHasContent,
  readyThreadResponseTurnHasMessage,
  NO_TIMED_CARDS,
  openedFollowUpsCard,
  timedCardPlaces,
  type CollapsedTurnRow,
  type TimedCard,
} from "./ReadyThreadResponseRows.js";
import { getTurnSummaryDurationMs } from "./message-feed-turn-duration.js";
import { InlineMessageTimingVisibilityContext } from "./MessageTimestamp.js";
import { CouncilsBelowContext } from "./CouncilCard.js";
import { TurnThreadStatusFooter } from "./MessageFeedThreadStatus.js";
import type { WaitingWorkerTarget } from "./WaitingWorkerPreview.js";
import type { QuestLinkSurface } from "./quest-link-surface.js";
import { QuestCompletionSummaryCard } from "./QuestCompletionSummaryCard.js";
import { QuestRoundChangesCard, useQuestRoundChangesSlots } from "./QuestRoundChanges.js";
import { AnswerReferencesContext, answerChromeFor, type AnswerReferenceData } from "./answer-references.js";
import { QuestDescriptionSummaryCard } from "./QuestDescriptionSummaryCard.js";
import { useQuestRecord } from "./QuestSummaryCard.js";
import { openedFollowUps, useFollowUpsAfterReconnect } from "./FollowUpQuests.js";
import { isQuestThreadKey } from "../../shared/thread-routing.js";
import { normalizeThreadKey } from "../../shared/leader-projection.js";
import { JoinedThreadMarker } from "./ThreadJoinMarker.js";
import { PendingMessages } from "./PendingMessages.js";

const NO_RUNNING_COUNCILS: readonly string[] = [];

function entryHasModelActivity(entry: FeedEntry): boolean {
  if (entry.kind !== "message") return true;
  return entry.msg.role === "assistant";
}

function turnPresentationEntries(turn: Turn): FeedEntry[] {
  return turn.presentationEntries ?? turn.allEntries;
}

function turnHasModelActivity(turn: Turn): boolean {
  return turnPresentationEntries(turn).some(entryHasModelActivity);
}

function latestStatusHostTurnId(sections: FeedSection[]): string | null {
  let latestTurnId: string | null = null;
  for (let sectionIndex = sections.length - 1; sectionIndex >= 0; sectionIndex--) {
    const turns = sections[sectionIndex].turns;
    for (let turnIndex = turns.length - 1; turnIndex >= 0; turnIndex--) {
      const turn = turns[turnIndex];
      latestTurnId ??= turn.id;
      if (turnHasModelActivity(turn)) return turn.id;
    }
  }
  return latestTurnId;
}

/**
 * The newest assistant message a collapsed turn card shows, so an answer that
 * arrives live in a collapsed turn moves the feed's paw onto that card.
 */
function collapsedPawMessageId(turn: Turn, unansweredMessageEntry: FeedEntry | null): string | undefined {
  if (unansweredMessageEntry?.kind === "message") return unansweredMessageEntry.msg.id;
  const rows = turn.collapsedEntries ?? [];
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index];
    if (row.kind === "entry" && row.entry.kind === "message" && row.entry.msg.role === "assistant") {
      return row.entry.msg.id;
    }
  }
  return turn.responseEntry?.kind === "message" ? turn.responseEntry.msg.id : undefined;
}

function turnQuestQuizIds(turn: Turn): string[] {
  return turnPresentationEntries(turn).flatMap((entry) =>
    entry.kind === "message" && entry.msg.role === "assistant"
      ? extractQuestQuizMarkerIds(getAssistantVisibleMarkdown(entry.msg))
      : [],
  );
}

/** When a turn began: its boundary message, or its first message when it has none. */
function turnStartTimestamp(turn: Turn): number | null {
  const first = [turn.userEntry, ...turn.allEntries].find((entry) => entry?.kind === "message");
  return first?.kind === "message" ? first.msg.timestamp : null;
}

/**
 * The turn a timed card belongs in, such as a completed quest's summary: the one that was
 * running or latest when the quest completed. Inside it the card sits at the completion time,
 * so later answers in the same turn render below it. Leader turns start only at
 * human messages, so that turn also holds the herd events reporting the completion.
 * A host that may sit in an unloaded section gives no card.
 */
function questCompletionSummaryHost(
  turns: readonly Turn[],
  completedAt: number | null,
  hasOlderSections: boolean,
  hasNewerSections: boolean,
): string | null {
  if (completedAt === null || turns.length === 0) return null;
  const nextIndex = turns.findIndex((turn) => (turnStartTimestamp(turn) ?? -Infinity) > completedAt);
  if (nextIndex === -1) return hasNewerSections ? null : turns[turns.length - 1].id;
  if (nextIndex === 0) return hasOlderSections ? null : turns[0].id;
  return turns[nextIndex - 1].id;
}

/** Card border (1px) and row padding (12px): see the collapsed answer card below. */
const CARD_TIME_SHIFT = { "--message-time-card-shift": "13px" } as CSSProperties;
/** The same with the paw (14px) and its gap (12px) before the card. */
const PAW_CARD_TIME_SHIFT = { "--message-time-card-shift": "39px" } as CSSProperties;

function CollapsedTurnContent({
  turn,
  sessionId,
  currentThreadKey,
  minuteBoundaryLabels,
  isCodexSession,
  activeCodexTerminalIds,
  onOpenCodexTerminal,
  onSelectThread,
  questLinkSurface,
  threadResponsePresentation,
  needsInputAnchorMessageIds,
  preserveHostQuestQuiz,
  unansweredMessageEntry,
  timedCards,
  quizShownBelow = [],
}: {
  turn: Turn;
  sessionId: string;
  currentThreadKey: string;
  minuteBoundaryLabels: Map<string, string>;
  isCodexSession: boolean;
  activeCodexTerminalIds: Set<string>;
  onOpenCodexTerminal: (toolUseId: string) => void;
  onSelectThread?: (threadKey: string) => void;
  questLinkSurface: QuestLinkSurface;
  threadResponsePresentation?: ThreadResponsePresentation | null;
  needsInputAnchorMessageIds: ReadonlySet<string>;
  preserveHostQuestQuiz: boolean;
  unansweredMessageEntry: Extract<FeedEntry, { kind: "message" }> | null;
  timedCards: readonly TimedCard[];
  /** Quizzes the open part of a folded turn below the card renders where they were posted. */
  quizShownBelow?: readonly string[];
}) {
  const answerReferences = useContext(AnswerReferencesContext);
  const renderEntry = (entry: FeedEntry) =>
    isCompactableHerdEventEntry(entry) ? (
      <CompactFeedActivity
        segments={[{ kind: "worker_event", messages: [entry.msg] }]}
        sessionId={sessionId}
        isCodexSession={isCodexSession}
        activeCodexTerminalIds={activeCodexTerminalIds}
        onOpenCodexTerminal={onOpenCodexTerminal}
        questLinkSurface={questLinkSurface}
      />
    ) : (
      <FeedEntries
        entries={[entry]}
        sessionId={sessionId}
        currentThreadKey={currentThreadKey}
        minuteBoundaryLabels={minuteBoundaryLabels}
        isCodexSession={isCodexSession}
        activeCodexTerminalIds={activeCodexTerminalIds}
        onOpenCodexTerminal={onOpenCodexTerminal}
        onSelectThread={onSelectThread}
        suppressThreadSystemMarkers
        questLinkSurface={questLinkSurface}
      />
    );
  // Both presentations render through the same row list, so a message keeps its
  // row (and its loaded images) when the answer presentation comes and goes.
  const { rows, quizQuestIds } = threadResponsePresentation
    ? readyThreadResponseRows(turn, threadResponsePresentation, needsInputAnchorMessageIds, unansweredMessageEntry)
    : fallbackCollapsedRows(turn, preserveHostQuestQuiz, unansweredMessageEntry, answerReferences);
  return (
    <CollapsedTurnRows
      rows={rows}
      quizQuestIds={quizQuestIds.filter((questId) => !quizShownBelow.includes(questId))}
      renderEntry={renderEntry}
      sessionId={sessionId}
      currentThreadKey={currentThreadKey}
      onSelectThread={onSelectThread}
      questLinkSurface={questLinkSurface}
      timedCards={timedCards}
    />
  );
}

/** A collapsed turn's rows when no answer presentation applies: its visible entries. */
function fallbackCollapsedRows(
  turn: Turn,
  preserveHostQuestQuiz: boolean,
  unansweredMessageEntry: Extract<FeedEntry, { kind: "message" }> | null,
  answerReferences: ReadonlyMap<string, AnswerReferenceData> | null,
): { rows: CollapsedTurnRow[]; quizQuestIds: string[] } {
  const rows: CollapsedTurnRow[] = [
    // Sub-conclusions lead the card, set slightly apart from the rows below.
    ...turn.subConclusions.map((item, index) => ({
      key: `entry:${getEntryId(item.entry)}`,
      entry: item.entry,
      className: `min-w-0 px-3 ${index === 0 ? "pt-2" : "pt-1.5"}`,
    })),
    ...(turn.collapsedEntries ?? []).flatMap((row) =>
      row.kind === "entry" ? [{ key: `entry:${getEntryId(row.entry)}`, entry: row.entry }] : [],
    ),
  ];
  // All Threads has no thread projection; its answers carry the same chrome from their own metadata.
  const turnMessageId = turn.userEntry?.kind === "message" ? turn.userEntry.msg.id : undefined;
  rows.forEach((row, index) => {
    if (row.entry.kind !== "message") return;
    const answer = answerChromeFor(row.entry.msg, answerReferences, index === 0 ? turnMessageId : undefined);
    if (answer) row.answer = answer;
  });
  if (unansweredMessageEntry) {
    rows.push({
      key: `entry:${unansweredMessageEntry.msg.id}`,
      entry: unansweredMessageEntry,
      testId: "collapsed-turn-unanswered-message",
    });
  }
  if (!preserveHostQuestQuiz) return { rows, quizQuestIds: [] };
  // This path has no response presentation to carry a separate Quiz row. Rebuild
  // only directives already owned by this turn, and skip any a visible row renders itself.
  const visibleQuizIds = new Set(
    rows.flatMap((row) =>
      row.entry.kind === "message" ? extractQuestQuizMarkerIds(getAssistantVisibleMarkdown(row.entry.msg)) : [],
    ),
  );
  return {
    rows,
    quizQuestIds: [...new Set(turnQuestQuizIds(turn))].filter((questId) => !visibleQuizIds.has(questId)),
  };
}

interface TurnEntryRun {
  key: string;
  activity: boolean;
  entries: FeedEntry[];
  /** Index of the run's first entry in the turn's entries, where timed cards may go before it. */
  firstIndex: number;
}

function groupTurnActivity(
  turn: Turn,
  presentation: ThreadResponsePresentation | null | undefined,
  cardIndices: ReadonlySet<number>,
): TurnEntryRun[] {
  // System events' separate collapse policy must not split the surrounding
  // activity guide. Retained answers and decisions remain layout boundaries.
  const guidedEntryIds = new Set([...turn.agentEntries, ...turn.systemEntries].map(getEntryId));
  const retainedIds = new Set(turn.subConclusions.map((item) => getEntryId(item.entry)));
  for (const response of presentation?.currentResponses ?? []) retainedIds.add(response.response.currentMessageId);
  const runs: TurnEntryRun[] = [];
  const entries = turnPresentationEntries(turn);

  // Group only adjacent activity; an answer or decision breaks the guide without
  // moving any entry across it. Existing feed classification owns visibility.
  entries.forEach((entry, index) => {
    const key = getEntryId(entry);
    const activity = guidedEntryIds.has(key) && !retainedIds.has(key);
    const previous = runs.at(-1);
    if (previous && previous.activity === activity && !cardIndices.has(index)) previous.entries.push(entry);
    else runs.push({ key, activity, entries: [entry], firstIndex: index });
  });
  return runs;
}

const NO_PENDING_UPLOADS: PendingUserUpload[] = [];
const NO_PENDING_CODEX_INPUTS: PendingCodexInput[] = [];

export const TurnEntriesExpanded = memo(function TurnEntriesExpanded({
  turn,
  threadStatusFooter,
  timedCards = NO_TIMED_CARDS,
  isLatestTurn = false,
  ...feedProps
}: {
  turn: Turn;
  threadStatusFooter?: ReactNode;
  /** Each placed before the first entry written after its time, else after the entries. */
  timedCards?: readonly TimedCard[];
  /** The feed's last turn, whose trailing activity group is still active. */
  isLatestTurn?: boolean;
} & Omit<ComponentProps<typeof FeedEntries>, "entries" | "endsFeed" | "followsMessageId">) {
  const places = useMemo(() => timedCardPlaces(turnPresentationEntries(turn), timedCards), [turn, timedCards]);
  const runs = useMemo(
    () => groupTurnActivity(turn, feedProps.threadResponsePresentation, new Set(places.keys())),
    [turn, feedProps.threadResponsePresentation, places],
  );
  const cardsAt = (index: number) =>
    (places.get(index) ?? []).map((card) => (
      <div
        key={card.key}
        className="min-w-0 pl-9 empty:hidden"
        data-testid="expanded-turn-timed-card"
        data-feed-block-id={card.blockId}
      >
        {card.node}
      </div>
    ));
  const turnMessageId = turn.userEntry?.kind === "message" ? turn.userEntry.msg.id : undefined;
  // One flat keyed list, so the card and every run keep their elements when the card's place changes.
  const items: ReactNode[] = [];
  runs.forEach((run, runIndex) => {
    const content = (
      <FeedEntries
        {...feedProps}
        entries={run.entries}
        endsFeed={isLatestTurn && runIndex === runs.length - 1}
        followsMessageId={runIndex === 0 ? turnMessageId : undefined}
      />
    );
    const runElement = (
      <div
        key={run.key}
        className={
          run.activity
            ? // The rail's border and padding indent its messages; their margin times allow for it.
              "space-y-2 border-l border-cc-border/70 pl-7 [--message-time-activity-shift:29px] sm:space-y-3 sm:pl-9 sm:[--message-time-activity-shift:37px]"
            : "space-y-2 sm:space-y-3"
        }
        data-turn-activity={run.activity ? "true" : undefined}
      >
        {run.activity ? <HidePawContext.Provider value={true}>{content}</HidePawContext.Provider> : content}
      </div>
    );
    items.push(...cardsAt(run.firstIndex));
    items.push(runElement);
  });
  items.push(...cardsAt(-1));
  return (
    <>
      {items}
      {threadStatusFooter}
    </>
  );
});

/** A thread joined onto the conversation on screen, and where the assistant had first joined it by mistake. */
export interface JoinedThreadStart {
  joinedFrom: string;
  movedFrom?: string;
}

/**
 * The first turn of each thread joined onto `threadKey` (see `server/thread-join.ts`): its messages
 * carry a ref to `threadKey` naming the thread they were written in. Turn ID -> that thread.
 */
export function joinedThreadStarts(turns: readonly Turn[], threadKey: string): Map<string, JoinedThreadStart> | null {
  const key = normalizeThreadKey(threadKey);
  const starts = new Map<string, JoinedThreadStart>();
  const seen = new Set<string>();
  for (const turn of turns) {
    const start = turnJoinedFrom(turn, key);
    if (!start || seen.has(start.joinedFrom)) continue;
    seen.add(start.joinedFrom);
    starts.set(turn.id, start);
  }
  return starts.size ? starts : null;
}

function turnJoinedFrom(turn: Turn, threadKey: string): JoinedThreadStart | undefined {
  for (const entry of [turn.userEntry, ...turnPresentationEntries(turn)]) {
    if (entry?.kind !== "message") continue;
    const ref = entry.msg.metadata?.threadRefs?.find(
      (candidate) => candidate.joinedFrom && normalizeThreadKey(candidate.threadKey) === threadKey,
    );
    if (ref?.joinedFrom) return { joinedFrom: ref.joinedFrom, ...(ref.movedFrom ? { movedFrom: ref.movedFrom } : {}) };
  }
  return undefined;
}

export const TurnEntries = memo(function TurnEntries({
  sections,
  sessionId,
  currentThreadKey,
  leaderSession = false,
  showInlineMessageTiming,
  isCodexSession,
  activeCodexTerminalIds,
  onOpenCodexTerminal,
  onSelectThread,
  turnStates,
  toggleTurn,
  userBoundarySourceSessionId,
  questLinkSurface,
  threadResponsePresentation,
  needsInputAnchorMessageIds,
  visibleThreadStatuses,
  footerThreadStatuses = visibleThreadStatuses,
  workerPreviewTarget = null,
  runningCouncils = NO_RUNNING_COUNCILS,
  onThreadStatusLayoutContributionChange,
  hasOlderSections = false,
  hasNewerSections = false,
  newerSectionControl = null,
  pendingUploads = NO_PENDING_UPLOADS,
  pendingCodexInputs = NO_PENDING_CODEX_INPUTS,
}: {
  sections: FeedSection[];
  sessionId: string;
  currentThreadKey: string;
  /** Collapsed turns without an answer show their last message (leader feeds only). */
  leaderSession?: boolean;
  showInlineMessageTiming: boolean;
  isCodexSession: boolean;
  activeCodexTerminalIds: Set<string>;
  onOpenCodexTerminal: (toolUseId: string) => void;
  onSelectThread?: (threadKey: string) => void;
  turnStates: Array<
    { defaultExpanded: boolean; isActivityExpanded: boolean; finalFold?: TurnFinalFold | null } | undefined
  >;
  toggleTurn: (turnId: string) => void;
  userBoundarySourceSessionId?: string | null;
  questLinkSurface: QuestLinkSurface;
  threadResponsePresentation?: ThreadResponsePresentation | null;
  needsInputAnchorMessageIds: ReadonlySet<string>;
  visibleThreadStatuses: LeaderThreadStatus[];
  /** The statuses its footer shows: without Ready while the thread is the user's move. */
  footerThreadStatuses?: LeaderThreadStatus[];
  /** Worker the thread waits on; its live preview renders under the status footer. */
  workerPreviewTarget?: WaitingWorkerTarget | null;
  /** The AI councils the thread waits on, by ID; their cards show in the footer until they are over. */
  runningCouncils?: readonly string[];
  onThreadStatusLayoutContributionChange?: (height: number) => void;
  /** The loaded window starts after the thread's first section. */
  hasOlderSections?: boolean;
  /** The loaded window ends before the thread's newest section. */
  hasNewerSections?: boolean;
  /** "Load newer section", shown after the turns and before any pending messages. */
  newerSectionControl?: ReactNode;
  /** Messages sent but not yet delivered; they follow the turns where the delivered message lands. */
  pendingUploads?: PendingUserUpload[];
  pendingCodexInputs?: PendingCodexInput[];
}) {
  const turns = useMemo(() => sections.flatMap((section) => section.turns), [sections]);
  const sectionStartTurnIds = useMemo(
    () => new Set(sections.flatMap((section) => section.turns.slice(0, 1).map((turn) => turn.id))),
    [sections],
  );
  const threadQuestId =
    leaderSession && isQuestThreadKey(currentThreadKey.toLowerCase()) ? currentThreadKey.toLowerCase() : null;
  // A leader's Main names the quest each request went to with a strip, as topic conversations do.
  const startedQuests = useContext(StartedQuestsContext);
  const mainStrips = useMemo(
    () => (leaderSession && currentThreadKey.toLowerCase() === "main" ? mainQuestStrips(turns, startedQuests) : null),
    [leaderSession, currentThreadKey, turns, startedQuests],
  );
  const threadQuest = useQuestRecord(threadQuestId);
  const followUps = useMemo(() => openedFollowUps(threadQuest), [threadQuest]);
  useFollowUpsAfterReconnect(threadQuestId, sessionId);
  // Where each thread the assistant joined onto this one begins (leader threads only).
  const joinStarts = useMemo(
    () => (leaderSession ? joinedThreadStarts(turns, currentThreadKey) : null),
    [leaderSession, turns, currentThreadKey],
  );
  const completedAt = threadQuest?.status === "done" ? threadQuest.completedAt : null;
  const roundChangesSlots = useQuestRoundChangesSlots(threadQuestId);
  // The timed cards each turn hosts, in time order: the Quest complete card, each finished round's
  // changes, and the follow-up quests opened from the thread.
  const timedCardHosts = useMemo(() => {
    const hosts = new Map<string, Array<{ at: number; round?: number; opened?: string }>>();
    if (!threadQuestId) return hosts;
    const slots = [...(completedAt !== null ? [{ at: completedAt }] : []), ...roundChangesSlots];
    for (const slot of slots) {
      const hostId = questCompletionSummaryHost(turns, slot.at, hasOlderSections, hasNewerSections);
      if (hostId) hosts.set(hostId, [...(hosts.get(hostId) ?? []), slot]);
    }
    for (const { questId, at, startedFromMessageId } of followUps) {
      const hostId = questCompletionSummaryHost(turns, at, hasOlderSections, hasNewerSections);
      const asked = turns.find((turn) => turn.id === hostId)?.userEntry;
      // Filed from the message that began the turn: that message says "Continued in ..." right above.
      if (!hostId || (asked?.kind === "message" && asked.msg.id === startedFromMessageId)) continue;
      hosts.set(hostId, [...(hosts.get(hostId) ?? []), { at, opened: questId }]);
    }
    // Stable, so at the same moment the Quest complete card stays above its round's changes.
    for (const list of hosts.values()) list.sort((a, b) => a.at - b.at);
    return hosts;
  }, [threadQuestId, completedAt, roundChangesSlots, followUps, hasOlderSections, hasNewerSections, turns]);
  const readyThreadResponsePresentation = readyResponsePresentation(threadResponsePresentation, visibleThreadStatuses);
  const hasThreadStatusFooter =
    footerThreadStatuses.length > 0 || workerPreviewTarget !== null || runningCouncils.length > 0;
  const threadStatusFooterTurnId = useMemo(
    () => (hasThreadStatusFooter ? latestStatusHostTurnId(sections) : null),
    [sections, hasThreadStatusFooter],
  );
  const { minuteBoundaryLabels, firstTimedMessageIds, lastTimedTimestamp } = useMemo(() => {
    const visibleTimedMessages: ChatMessage[] = [];
    const firstTimed: Array<string | undefined> = [];

    for (let index = 0; index < turns.length; index++) {
      const turn = turns[index];
      const isActivityExpanded = turnStates[index]?.isActivityExpanded ?? false;
      const before = visibleTimedMessages.length;

      if (turn.userEntry?.kind === "message" && isTimedChatMessage(turn.userEntry.msg)) {
        visibleTimedMessages.push(turn.userEntry.msg);
      }

      if (isActivityExpanded) {
        appendTimedMessagesFromEntries(turnPresentationEntries(turn), visibleTimedMessages);
      } else if (
        !readyThreadResponsePresentation ||
        !readyThreadResponseAppliesToTurn(turn, readyThreadResponsePresentation)
      ) {
        appendTimedMessagesFromEntries(turn.systemEntries, visibleTimedMessages);
      }
      firstTimed[index] = visibleTimedMessages.length > before ? visibleTimedMessages[before]!.id : undefined;
    }

    return {
      minuteBoundaryLabels: buildMinuteBoundaryLabelMap(visibleTimedMessages),
      firstTimedMessageIds: firstTimed,
      lastTimedTimestamp: visibleTimedMessages.at(-1)?.timestamp ?? null,
    };
  }, [readyThreadResponsePresentation, turns, turnStates]);
  const { entryBoundaryLabels, dividerAboveStrip } = useMemo(
    () => dividersAboveStrips(turns, (index) => !!mainStrips?.[index], firstTimedMessageIds, minuteBoundaryLabels),
    [minuteBoundaryLabels, firstTimedMessageIds, turns, mainStrips],
  );
  return (
    <InlineMessageTimingVisibilityContext.Provider value={showInlineMessageTiming}>
      <MainQuestStripsContext.Provider value={!!mainStrips}>
        <CouncilsBelowContext.Provider value={threadStatusFooterTurnId ? runningCouncils : NO_RUNNING_COUNCILS}>
          {/* Opens the thread with what the quest is about, once its first section is loaded. */}
          {threadQuestId && !hasOlderSections && (
            <QuestDescriptionSummaryCard
              questId={threadQuestId}
              sessionId={sessionId}
              questLinkSurface={questLinkSurface}
            />
          )}
          {/* One flat list keyed by turn: section boundaries move whenever the latest
          window slides, and a turn re-parented into another section wrapper would
          remount, reloading every visible message and image. */}
          {turns.map((turn, turnIndex) => {
            const turnState = turnStates[turnIndex];
            const isActivityExpanded = turnState?.isActivityExpanded ?? false;
            // Folded before its newest final message: the collapsed card, then everything after that final.
            const fold = !isActivityExpanded && turnState?.finalFold?.turnId === turn.id ? turnState.finalFold : null;
            const foldTail = fold ? finalFoldTail(turn, fold) : null;
            const tailEntries = foldTail ? turnPresentationEntries(foldTail) : [];
            const preserveHostQuestQuiz = turnIndex === turns.length - 1 && turnState?.defaultExpanded === false;
            const answers = threadResponsePresentation;
            const turnResponsePresentation =
              answers && readyThreadResponseAppliesToTurn(turn, answers) ? answers : null;
            const collapsedThreadResponsePresentation = collapsedPresentationForTurn(
              turn,
              threadResponsePresentation,
              readyThreadResponsePresentation,
            );
            const collapsedShowsMessage = collapsedThreadResponsePresentation
              ? readyThreadResponseTurnHasMessage(turn, collapsedThreadResponsePresentation, needsInputAnchorMessageIds)
              : turn.subConclusions.length > 0 ||
                (turn.collapsedEntries?.some(
                  (row) => row.kind === "entry" && row.entry.kind === "message" && row.entry.msg.role === "assistant",
                ) ??
                  false);
            // Display only: a handed-off or dispatch-only turn keeps its last note
            // visible, while answer coverage and Ready state stay unchanged.
            // A folded turn's open part already shows its own messages.
            const unansweredMessageEntry =
              leaderSession &&
              !isActivityExpanded &&
              !collapsedShowsMessage &&
              turn.lastMessageEntry &&
              !tailEntries.includes(turn.lastMessageEntry)
                ? collapsedResponseEntry(turn.lastMessageEntry)
                : null;
            const hasCollapsedContent =
              unansweredMessageEntry !== null ||
              (collapsedThreadResponsePresentation
                ? readyThreadResponseTurnHasContent(
                    turn,
                    collapsedThreadResponsePresentation,
                    needsInputAnchorMessageIds,
                  )
                : (turn.collapsedEntries?.some((row) => row.kind === "entry") ?? false) ||
                  turn.subConclusions.length > 0);
            const hasCollapsedCurrentAnswer =
              collapsedThreadResponsePresentation?.currentResponses.some((item) => item.sourceTurnId === turn.id) ??
              false;
            const turnSummaryDuration = getTurnSummaryDurationMs(turn);
            const showThreadStatusFooter = turn.id === threadStatusFooterTurnId;
            const timedCards: TimedCard[] =
              threadQuestId && timedCardHosts.has(turn.id)
                ? timedCardHosts.get(turn.id)!.map(({ at, round, opened }) => {
                    if (opened !== undefined) return openedFollowUpsCard([opened], at);
                    return round === undefined
                      ? {
                          key: "quest-complete",
                          at,
                          blockId: getQuestCompletionFeedBlockId(threadQuestId),
                          node: (
                            <QuestCompletionSummaryCard
                              questId={threadQuestId}
                              sessionId={sessionId}
                              questLinkSurface={questLinkSurface}
                            />
                          ),
                        }
                      : {
                          key: `round-changes:${round}`,
                          at,
                          blockId: getQuestRoundChangesFeedBlockId(threadQuestId, round),
                          node: <QuestRoundChangesCard questId={threadQuestId} round={round} />,
                        };
                  })
                : [];
            // Each card goes with the part of a folded turn it happened in.
            const inTail = (card: TimedCard) => fold !== null && tailEntries.length > 0 && card.at > fold.foldAt;
            const headCards = timedCards.filter((card) => !inTail(card));
            const tailCards = timedCards.filter(inTail);
            // Without entries or collapsed rows to sit among, the cards end the turn.
            const hasEntryRows = isActivityExpanded ? turnPresentationEntries(turn).length > 0 : hasCollapsedContent;
            const endingCards =
              timedCards.length > 0 && !hasEntryRows
                ? timedCardPlaces([], timedCards)
                    .get(-1)!
                    .map((card) => (
                      <div key={card.key} className="min-w-0 pl-9" data-feed-block-id={card.blockId}>
                        {card.node}
                      </div>
                    ))
                : null;
            const threadStatusFooter =
              showThreadStatusFooter || endingCards ? (
                <>
                  {endingCards}
                  {showThreadStatusFooter && (
                    <TurnThreadStatusFooter
                      statuses={footerThreadStatuses}
                      workerPreviewTarget={workerPreviewTarget}
                      runningCouncils={runningCouncils}
                      currentThreadKey={currentThreadKey}
                      onSelectThread={onSelectThread}
                      onLayoutContributionChange={onThreadStatusLayoutContributionChange}
                    />
                  )}
                </>
              ) : null;

            return (
              <Fragment key={turn.id}>
                {dividerAboveStrip.has(turnIndex) && (
                  <MinuteBoundaryTimestamp
                    timestamp={dividerAboveStrip.get(turnIndex)!.timestamp}
                    label={dividerAboveStrip.get(turnIndex)!.label}
                  />
                )}
                {joinStarts?.has(turn.id) && (
                  <JoinedThreadMarker
                    sessionId={sessionId}
                    threadKey={currentThreadKey}
                    {...joinStarts.get(turn.id)!}
                  />
                )}
                {mainStrips?.[turnIndex] && sessionId && (
                  <MainQuestStrip sessionId={sessionId} quest={mainStrips[turnIndex]!.quest} />
                )}
                <div data-feed-section-id={sectionStartTurnIds.has(turn.id) ? turn.id : undefined}>
                  <div
                    data-turn-id={turn.id}
                    data-feed-block-id={getTurnFeedBlockId(turn.id)}
                    className="turn-container space-y-2 sm:space-y-3"
                    data-user-turn={
                      isUserBoundaryEntry(turn.userEntry, userBoundarySourceSessionId) ? "true" : undefined
                    }
                  >
                    {turn.userEntry && (
                      <FeedEntries
                        entries={[turn.userEntry]}
                        sessionId={sessionId}
                        currentThreadKey={currentThreadKey}
                        minuteBoundaryLabels={entryBoundaryLabels}
                        isCodexSession={isCodexSession}
                        activeCodexTerminalIds={activeCodexTerminalIds}
                        onOpenCodexTerminal={onOpenCodexTerminal}
                        onSelectThread={onSelectThread}
                        questLinkSurface={questLinkSurface}
                      />
                    )}

                    {turnPresentationEntries(turn).length > 0 && (
                      <div className="min-w-0">
                        <TurnActivityDisclosure
                          stats={turn.stats}
                          durationMs={turnSummaryDuration}
                          expanded={isActivityExpanded}
                          onToggle={() => toggleTurn(turn.id)}
                        />
                      </div>
                    )}
                    {!isActivityExpanded && !collapsedThreadResponsePresentation && (
                      <CodexSubagentTurnSegment sessionId={sessionId} turnId={turn.id} />
                    )}
                    {isActivityExpanded ? (
                      turnPresentationEntries(turn).length > 0 && (
                        <TurnEntriesExpanded
                          turn={turn}
                          isLatestTurn={turnIndex === turns.length - 1}
                          sessionId={sessionId}
                          currentThreadKey={currentThreadKey}
                          threadStatusFooter={threadStatusFooter}
                          timedCards={timedCards}
                          minuteBoundaryLabels={entryBoundaryLabels}
                          isCodexSession={isCodexSession}
                          activeCodexTerminalIds={activeCodexTerminalIds}
                          onOpenCodexTerminal={onOpenCodexTerminal}
                          onSelectThread={onSelectThread}
                          questLinkSurface={questLinkSurface}
                          threadResponsePresentation={turnResponsePresentation}
                        />
                      )
                    ) : (
                      <>
                        {!collapsedThreadResponsePresentation && turn.systemEntries.length > 0 && (
                          <FeedEntries
                            entries={
                              foldTail
                                ? turn.systemEntries.filter((entry) => !tailEntries.includes(entry))
                                : turn.systemEntries
                            }
                            sessionId={sessionId}
                            currentThreadKey={currentThreadKey}
                            minuteBoundaryLabels={entryBoundaryLabels}
                            isCodexSession={isCodexSession}
                            activeCodexTerminalIds={activeCodexTerminalIds}
                            onOpenCodexTerminal={onOpenCodexTerminal}
                            onSelectThread={onSelectThread}
                            suppressThreadSystemMarkers
                            questLinkSurface={questLinkSurface}
                          />
                        )}
                        {hasCollapsedContent && (
                          <div
                            className={
                              hasCollapsedCurrentAnswer
                                ? "flex min-w-0 items-start"
                                : "flex min-w-0 items-start gap-2 sm:gap-3"
                            }
                            data-testid={hasCollapsedCurrentAnswer ? "thread-response-collapsed-shell" : undefined}
                          >
                            {!hasCollapsedCurrentAnswer && (
                              <PawTrailAvatar messageId={collapsedPawMessageId(turn, unansweredMessageEntry)} />
                            )}
                            {/* Not clipped: message times sit outside the card, in the feed's left margin. The
                            shift is how far the card's text starts right of the column's edge (the paw
                            and its gap, then the card's border and padding), so those times line up
                            with the rest of the feed's. */}
                            <div
                              className="flex-1 min-w-0 rounded-xl border border-cc-border/20 bg-cc-card/20"
                              style={hasCollapsedCurrentAnswer ? CARD_TIME_SHIFT : PAW_CARD_TIME_SHIFT}
                            >
                              <CollapsedTurnContent
                                turn={turn}
                                sessionId={sessionId}
                                currentThreadKey={currentThreadKey}
                                minuteBoundaryLabels={entryBoundaryLabels}
                                isCodexSession={isCodexSession}
                                activeCodexTerminalIds={activeCodexTerminalIds}
                                onOpenCodexTerminal={onOpenCodexTerminal}
                                onSelectThread={onSelectThread}
                                questLinkSurface={questLinkSurface}
                                threadResponsePresentation={collapsedThreadResponsePresentation}
                                needsInputAnchorMessageIds={needsInputAnchorMessageIds}
                                preserveHostQuestQuiz={preserveHostQuestQuiz}
                                unansweredMessageEntry={unansweredMessageEntry}
                                timedCards={headCards}
                                quizShownBelow={foldTail ? turnQuestQuizIds(foldTail) : undefined}
                              />
                            </div>
                          </div>
                        )}
                        {foldTail && tailEntries.length > 0 && (
                          <TurnEntriesExpanded
                            turn={foldTail}
                            isLatestTurn={turnIndex === turns.length - 1}
                            sessionId={sessionId}
                            currentThreadKey={currentThreadKey}
                            threadStatusFooter={threadStatusFooter}
                            timedCards={tailCards}
                            minuteBoundaryLabels={entryBoundaryLabels}
                            isCodexSession={isCodexSession}
                            activeCodexTerminalIds={activeCodexTerminalIds}
                            onOpenCodexTerminal={onOpenCodexTerminal}
                            onSelectThread={onSelectThread}
                            questLinkSurface={questLinkSurface}
                            threadResponsePresentation={turnResponsePresentation}
                          />
                        )}
                      </>
                    )}
                    {(isActivityExpanded
                      ? turnPresentationEntries(turn).length === 0
                      : !foldTail || tailEntries.length === 0) && threadStatusFooter}
                  </div>
                </div>
              </Fragment>
            );
          })}
          {newerSectionControl}
          {/* Rendered with the turns' context (thread, time labels, timing), so a pending message
            already has the shape, times and day divider it will have once delivered. */}
          <PendingMessages
            sessionId={sessionId}
            uploads={pendingUploads}
            codexInputs={pendingCodexInputs}
            currentThreadKey={currentThreadKey}
            onSelectThread={onSelectThread}
            previousTimestamp={lastTimedTimestamp}
            questLinkSurface={questLinkSurface}
          />
        </CouncilsBelowContext.Provider>
      </MainQuestStripsContext.Provider>
    </InlineMessageTimingVisibilityContext.Provider>
  );
});
