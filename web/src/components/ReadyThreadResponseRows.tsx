import type { ReactNode } from "react";
import { isKeptCardMessage, type FeedEntry, type Turn } from "../hooks/use-feed-model.js";
import type { QuestLinkSurface } from "./quest-link-surface.js";
import { AssistantQuestQuizContent } from "./AssistantQuestQuizContent.js";
import { OpenedFollowUpsLine } from "./FollowUpQuests.js";
import { MovedMessage } from "./MovedMessage.js";
import { HidePawContext } from "./PawTrail.js";
import { collapsedResponseEntry, type ThreadResponsePresentation } from "./thread-response-presentation.js";
import { AnsweredMessage, type AnswerChrome } from "./ThreadResponsePresentationChrome.js";
import { isBoardProposalMessage } from "../utils/takode-tool-command.js";

function presentationEntries(turn: Turn): readonly FeedEntry[] {
  return turn.presentationEntries ?? turn.allEntries;
}

function sourceDecisionEntries(
  turn: Turn,
  needsInputAnchorMessageIds: ReadonlySet<string>,
  excludedMessageIds: ReadonlySet<string>,
): Array<{ entry: Extract<FeedEntry, { kind: "message" }>; order: number }> {
  const seenMessageIds = new Set<string>();
  return presentationEntries(turn).flatMap((entry, order) => {
    if (entry.kind !== "message") return [];
    const messageId = entry.msg.id;
    // Decisions stay at their source after they are answered too: the user's
    // next message usually answers them and reads poorly without them.
    if (
      (!needsInputAnchorMessageIds.has(messageId) && !isBoardProposalMessage(entry.msg)) ||
      excludedMessageIds.has(messageId) ||
      seenMessageIds.has(messageId)
    ) {
      return [];
    }
    seenMessageIds.add(messageId);
    return [{ entry, order }];
  });
}

/** Published Markdown reports and AI councils stay visible in a collapsed turn, so an answer that
 *  points at "the report above" still has it on screen, and a council can be followed. */
function sourceCardEntries(turn: Turn): Array<Extract<FeedEntry, { kind: "message" }>> {
  return presentationEntries(turn).filter(
    (entry): entry is Extract<FeedEntry, { kind: "message" }> =>
      entry.kind === "message" && isKeptCardMessage(entry.msg),
  );
}

/** Whether the collapsed turn shows an answer, decision or report message of its own. */
export function readyThreadResponseTurnHasMessage(
  turn: Turn,
  presentation: ThreadResponsePresentation,
  needsInputAnchorMessageIds: ReadonlySet<string> = new Set(),
): boolean {
  return (
    presentation.currentResponses.some((item) => item.sourceTurnId === turn.id) ||
    sourceCardEntries(turn).some((entry) => !entry.msg.metadata?.council) ||
    sourceDecisionEntries(turn, needsInputAnchorMessageIds, presentation.currentResponseMessageIds).length > 0
  );
}

export function readyThreadResponseTurnHasContent(
  turn: Turn,
  presentation: ThreadResponsePresentation,
  needsInputAnchorMessageIds: ReadonlySet<string> = new Set(),
): boolean {
  if (readyThreadResponseTurnHasMessage(turn, presentation, needsInputAnchorMessageIds)) return true;
  if (sourceCardEntries(turn).length > 0) return true;
  if (presentation.quizGroups.some((group) => group.hostTurnId === turn.id && group.questIds.length > 0)) return true;
  return false;
}

/** A card shown among a turn's entries at the time it happened, such as the Quest complete card. */
export interface TimedCard {
  /** Stable React key, so a card keeps its element when its place among the entries changes. */
  key: string;
  node: ReactNode;
  at: number;
  /** Feed block ID of the card's slot, so a jump can land on it. */
  blockId?: string;
  /** Set on a line of opened follow-up quests: lines with nothing between them show as one. */
  openedQuestIds?: readonly string[];
}

/** The line saying a thread opened follow-up quests, where the first of them was filed. */
export function openedFollowUpsCard(questIds: readonly string[], at: number): TimedCard {
  return {
    key: `opened:${questIds[0]}`,
    at,
    openedQuestIds: questIds,
    node: <OpenedFollowUpsLine questIds={questIds} />,
  };
}

export const NO_TIMED_CARDS: readonly TimedCard[] = [];

/** Index of the first entry written after `at`, or -1; entries without a time of their own never count. */
export function firstEntryAfter(entries: readonly FeedEntry[], at: number): number {
  return entries.findIndex((entry) => entry.kind === "message" && entry.msg.timestamp > at);
}

/**
 * Where each timed card goes among `entries`: keyed by the index of the entry it precedes, with
 * the cards that follow every entry under -1. Cards keep their order (callers sort them by time).
 */
export function timedCardPlaces(entries: readonly FeedEntry[], cards: readonly TimedCard[]): Map<number, TimedCard[]> {
  const places = new Map<number, TimedCard[]>();
  for (const card of cards) {
    const index = firstEntryAfter(entries, card.at);
    const placed = places.get(index) ?? [];
    const last = placed.at(-1);
    const joined =
      last?.openedQuestIds && card.openedQuestIds
        ? [...placed.slice(0, -1), openedFollowUpsCard([...last.openedQuestIds, ...card.openedQuestIds], last.at)]
        : [...placed, card];
    places.set(index, joined);
  }
  return places;
}

/** One row of a collapsed turn's card. */
export interface CollapsedTurnRow {
  /** Keyed by entry, so a message keeps its row whichever presentation lists it. */
  key: string;
  entry: FeedEntry;
  testId?: string;
  /** Overrides the standard row padding. */
  className?: string;
  /** Present when the row is the thread's current answer. */
  answer?: AnswerChrome;
}

/** The rows a collapsed turn shows while the thread's answer presentation applies to it. */
export function readyThreadResponseRows(
  turn: Turn,
  presentation: ThreadResponsePresentation,
  needsInputAnchorMessageIds: ReadonlySet<string>,
  unansweredMessageEntry: Extract<FeedEntry, { kind: "message" }> | null,
): { rows: CollapsedTurnRow[]; quizQuestIds: readonly string[] } {
  const responses = presentation.currentResponses.filter((item) => item.sourceTurnId === turn.id);
  const responseMessageIds = new Set(responses.map((item) => item.response.currentMessageId));
  const promptEntries = sourceDecisionEntries(turn, needsInputAnchorMessageIds, responseMessageIds);
  const quizGroup = presentation.quizGroups.find((group) => group.hostTurnId === turn.id);
  const ordered = [
    ...responses.map((item, responseOrder) => ({
      row: {
        key: `entry:${item.collapsedMessageEntry.msg.id}`,
        entry: item.collapsedMessageEntry,
        testId: "thread-response-current",
        answer: {
          message: item.collapsedMessageEntry.msg,
          messageCount: item.response.answerUserMessageIds.length,
          referencedMessages: item.referencedUserMessages,
        },
      },
      order: item.response.currentHistoryIndex,
      fallbackOrder: responseOrder,
    })),
    ...promptEntries.map(({ entry, order }) => ({
      row: {
        key: `entry:${entry.msg.id}`,
        // A pinned source keeps its prose and notification, while only this
        // turn's grouped directives move into the separate Quiz row below.
        entry:
          quizGroup &&
          entry.msg.role === "assistant" &&
          Number.isInteger(entry.msg.historyIndex) &&
          entry.msg.historyIndex! >= presentation.cutoverHistoryIndex
            ? collapsedResponseEntry(entry, (questId) => quizGroup.questIds.includes(questId))
            : entry,
        testId: "thread-response-needs-input-prompt",
      },
      order: Number.isInteger(entry.msg.historyIndex) ? entry.msg.historyIndex! : Number.MAX_SAFE_INTEGER,
      fallbackOrder: order,
    })),
    ...sourceCardEntries(turn).map((entry, order) => ({
      row: {
        key: `entry:${entry.msg.id}`,
        entry,
        testId: entry.msg.metadata?.council ? "thread-response-council" : "thread-response-report",
      },
      // A card that arrived live has no history index until the next window sync.
      order: (entry.msg.historyIndex ?? -1) >= 0 ? entry.msg.historyIndex! : Number.MAX_SAFE_INTEGER,
      fallbackOrder: order,
    })),
  ].sort((left, right) => left.order - right.order || left.fallbackOrder - right.fallbackOrder);

  const rows: CollapsedTurnRow[] = ordered.map((item) => item.row);
  // An answer first in the card follows its turn's own message directly.
  const userMessageId = turn.userEntry?.kind === "message" ? turn.userEntry.msg.id : null;
  const first = rows[0];
  const firstResponse = responses.find((item) => `entry:${item.collapsedMessageEntry.msg.id}` === first?.key);
  if (
    first?.answer &&
    userMessageId &&
    firstResponse?.response.referencedUserMessageIds.length === 1 &&
    firstResponse.response.referencedUserMessageIds[0] === userMessageId
  ) {
    first.answer = { ...first.answer, answersMessageAbove: true };
  }
  if (unansweredMessageEntry) {
    rows.push({
      key: `entry:${unansweredMessageEntry.msg.id}`,
      entry: unansweredMessageEntry,
      testId: "thread-response-unanswered-message",
    });
  }
  return { rows, quizQuestIds: quizGroup?.questIds ?? [] };
}

/**
 * Renders a collapsed turn's rows. Every presentation of a collapsed turn goes
 * through this one list with entry-based keys and the same row tree: the thread's
 * answer presentation drops out briefly whenever a message is sent, and a different
 * tree would remount every earlier answer and reload its images.
 */
export function CollapsedTurnRows({
  rows,
  quizQuestIds,
  renderEntry,
  sessionId,
  currentThreadKey,
  onSelectThread,
  questLinkSurface,
  timedCards = NO_TIMED_CARDS,
}: {
  rows: readonly CollapsedTurnRow[];
  quizQuestIds: readonly string[];
  renderEntry: (entry: FeedEntry) => ReactNode;
  sessionId: string;
  currentThreadKey?: string;
  onSelectThread?: (threadKey: string) => void;
  questLinkSurface: QuestLinkSurface;
  /** Each placed before the first row written after its time, else after the rows. */
  timedCards?: readonly TimedCard[];
}) {
  const seenKeys = new Set<string>();
  const places = timedCardPlaces(
    rows.map((row) => row.entry),
    timedCards,
  );
  const cardsAt = (index: number) =>
    (places.get(index) ?? []).map((card) => (
      <div
        key={card.key}
        className="min-w-0 px-2.5 py-2 empty:hidden sm:px-3"
        data-testid="collapsed-turn-timed-card"
        data-feed-block-id={card.blockId}
      >
        {card.node}
      </div>
    ));
  const renderRow = (row: CollapsedTurnRow, index: number) => {
    if (seenKeys.has(row.key)) return null;
    seenKeys.add(row.key);
    const content = renderEntry(row.entry);
    // Answers sharing a card can be hours apart; a rule keeps each one its own message.
    const separation = index > 0 && row.answer ? " border-t border-cc-border/50" : "";
    return (
      <div
        key={row.key}
        className={`${row.className ?? "min-w-0 px-2.5 py-2 sm:px-3"}${separation}`}
        data-testid={row.testId}
      >
        <HidePawContext.Provider value={true}>
          <MaybeMoved row={row} sessionId={sessionId} currentThreadKey={currentThreadKey}>
            <AnsweredMessage
              answer={row.answer ?? null}
              sessionId={sessionId}
              currentThreadKey={currentThreadKey}
              onSelectThread={onSelectThread}
            >
              {content}
            </AnsweredMessage>
          </MaybeMoved>
        </HidePawContext.Provider>
      </div>
    );
  };
  // One flat keyed list: a row the card moves next to keeps its element (and loaded images).
  const items: ReactNode[] = [];
  rows.forEach((row, index) => {
    items.push(...cardsAt(index));
    items.push(renderRow(row, index));
  });
  items.push(...cardsAt(-1));
  return (
    <>
      {items}
      {quizQuestIds.length > 0 && (
        <div className="min-w-0 px-2.5 pb-2 sm:px-3" data-testid="thread-response-quiz">
          <AssistantQuestQuizContent
            text={quizQuestIds.map((questId) => `{[(Quest Quiz: ${questId})]}`).join("\n")}
            sessionId={sessionId}
            questLinkSurface={questLinkSurface}
          />
        </div>
      )}
    </>
  );
}

function MaybeMoved({
  row,
  children,
  ...place
}: {
  row: CollapsedTurnRow;
  sessionId: string;
  currentThreadKey?: string;
  children: ReactNode;
}) {
  if (row.entry.kind !== "message") return <>{children}</>;
  return (
    <MovedMessage message={row.entry.msg} referencedMessages={row.answer?.referencedMessages} {...place}>
      {children}
    </MovedMessage>
  );
}

export function ReadyThreadResponseRows({
  turn,
  presentation,
  renderEntry,
  sessionId,
  currentThreadKey,
  onSelectThread,
  questLinkSurface,
  needsInputAnchorMessageIds = new Set(),
  unansweredMessageEntry = null,
  timedCards = NO_TIMED_CARDS,
}: {
  turn: Turn;
  presentation: ThreadResponsePresentation;
  renderEntry: (entry: FeedEntry) => ReactNode;
  sessionId: string;
  currentThreadKey?: string;
  onSelectThread?: (threadKey: string) => void;
  questLinkSurface: QuestLinkSurface;
  needsInputAnchorMessageIds?: ReadonlySet<string>;
  /** Shown only when the turn has no answer or decision row of its own. */
  unansweredMessageEntry?: Extract<FeedEntry, { kind: "message" }> | null;
  timedCards?: readonly TimedCard[];
}) {
  const { rows, quizQuestIds } = readyThreadResponseRows(
    turn,
    presentation,
    needsInputAnchorMessageIds,
    unansweredMessageEntry,
  );
  return (
    <CollapsedTurnRows
      rows={rows}
      quizQuestIds={quizQuestIds}
      renderEntry={renderEntry}
      sessionId={sessionId}
      currentThreadKey={currentThreadKey}
      onSelectThread={onSelectThread}
      questLinkSurface={questLinkSurface}
      timedCards={timedCards}
    />
  );
}
