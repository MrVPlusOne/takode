import {
  canBoardStatusHoldWorkWait,
  DEFAULT_QUEST_JOURNEY_PHASE_IDS,
  FREE_WORKER_WAIT_FOR_TOKEN,
  formatWaitForRefLabel,
  getQuestJourneyPhase,
  getQuestJourneyPhaseIndices,
  getQuestJourneyPhaseForState,
  getWaitForRefKind,
  isQuestJourneyOptionalUserCheckpoint,
  isQuestWaitForBlockingState,
  normalizeQuestJourneyPlan,
  normalizeKnownQuestJourneyPhaseIds,
  type BoardQueueWarning,
  type QuestJourneyPhaseId,
  type QuestJourneyPhaseTiming,
} from "../../shared/quest-journey.js";
import {
  applyLeaderServerCandidateThreadTabEvent,
  normalizeLeaderOpenThreadTabsState,
  shouldPersistLeaderThreadTab,
} from "../../shared/leader-open-thread-tabs.js";
import {
  isInMotionLeaderThreadTabRow,
  isNeverStartedScheduledLeaderThreadTabRow,
  promoteInMotionLeaderThreadTabsBeforeScheduled,
} from "../../shared/leader-thread-tab-priority.js";
import { getWorkerSlotLimit } from "../settings-manager.js";
import type {
  BoardRow,
  BrowserIncomingMessage,
  CodexAutoPauseRecoveryLink,
  SessionAttentionRecord,
  TakodeEvent,
  TakodeHerdBatchSnapshot,
} from "../session-types.js";
import { formatRenderedHerdEventBatch } from "../herd-event-dispatcher.js";
import { markCodexAutoPauseRecoverySuppressed } from "./codex-auto-pause-recovery-summary.js";
import {
  endUserCheckpointByHand,
  keepQuestionsOpen,
  isWorkAfterAutomaticCheckpoint,
  restorePlannedCheckpointLeftOpen,
  syncAutomaticUserCheckpoint,
} from "./board-user-checkpoint.js";
import {
  assessLeaseWait,
  assessWorkRowWaits,
  backgroundWaitEndsAt,
  describeStuckLeaseWait,
  formatOverdueBackgroundJobs,
  getBoardParticipantRuntime,
  type BoardParticipantDeps,
  type BoardStallStatus,
} from "./board-stall-participants.js";

type SessionLike = any;

const BOARD_STALL_THRESHOLD_MS = 3 * 60_000;
/** For an idle worker whose leader has marked the quest's thread Waiting since it went idle: it knows, and may be wrong. */
const KNOWN_WAIT_STALL_THRESHOLD_MS = 30 * 60_000;
const WORKER_OWNED_BOARD_STAGES = new Set(["PLANNING", "USER_CHECKPOINTING", "WORKING", "MEMORY"]);

interface BoardStallCandidate {
  signature: string;
  sourceSessionId: string;
  questId: string;
  title?: string;
  stage?: string;
  workerStatus: BoardStallStatus;
  reviewerStatus: BoardStallStatus;
  stalledSince: number;
  /** The leader has said what the quest waits for since the worker went idle. */
  knownWait?: boolean;
  reason: string;
  action: string;
}

interface BoardDispatchableCandidate {
  signature: string;
  rowUpdatedAt: number;
  questId: string;
  title?: string;
  summary: string;
  action?: string;
}

interface LeaderWorkerCapacity {
  rawSlotsUsed: number;
  activeWorkerDemand: number;
  limit: number;
}

export interface BoardWatchdogDeps extends BoardParticipantDeps {
  listSessions: () => any[];
  resolveSessionId: (ref: string) => string | undefined;
  getBoard: (sessionId: string) => BoardRow[];
  getBoardRowsForQuest?: (questId: string) => BoardRow[];
  getCompletedBoardRowsForQuest?: (questId: string) => BoardRow[];
  emitTakodeEvent: (sessionId: string, type: string, data: Record<string, unknown>) => void;
  emitTakodeEventForOrchestrator?: (
    orchestratorSessionId: string,
    sourceSessionId: string,
    type: string,
    data: Record<string, unknown>,
  ) => void;
  injectLeaderBoardDispatchableReminder?: (leaderSessionId: string, candidate: BoardDispatchableCandidate) => void;
  markNotificationDone: (sessionId: string, notifId: string, done: boolean) => boolean;
  isSessionIdle: (sessionId: string) => boolean;
}

export interface WorkBoardStateDeps {
  getBoardDispatchableSignature: (session: SessionLike, questId: string) => string | null;
  markNotificationDone: (sessionId: string, notifId: string, done: boolean) => boolean;
  broadcastBoard: (session: SessionLike, board: BoardRow[], completedBoard: BoardRow[]) => void;
  invalidateLeaderThreadTabsForQuestIds?: (questIds: readonly string[]) => void;
  promoteLeaderThreadTabForQuest?: (questId: string, eventAt: number, sourceSessionId: string) => void;
  broadcastAttentionRecords?: (session: SessionLike, attentionRecords: SessionAttentionRecord[]) => void;
  persistSession: (session: SessionLike) => void;
  /** Makes each completed quest's leader thread unread (see recordQuestCompletionUnreadNotification). */
  recordQuestCompletionUnread?: (session: SessionLike, completion: QuestCompletionUnread) => void;
}

export interface QuestCompletionUnread {
  questId: string;
  summary: string;
  completedAt: number;
}

export interface AdvanceBoardRowOptions {
  skipOptionalUserCheckpointReason?: string;
}

type BoardSessionsLike = Map<string, SessionLike>;

const LEGACY_NO_CODE_COMPAT_PHASE_IDS = ["alignment", "work"] as const satisfies readonly QuestJourneyPhaseId[];

export function getBoard(session: SessionLike): BoardRow[] {
  for (const row of session.board.values() as Iterable<BoardRow>) {
    if (!row.journey) continue;
    row.journey = normalizeBoardRowJourneyPlan(row, row.status);
    session.board.set(row.questId, row);
  }
  return Array.from(session.board.values() as Iterable<BoardRow>).sort((a, b) => a.createdAt - b.createdAt);
}

export function getBoardForSession(sessions: BoardSessionsLike, sessionId: string): BoardRow[] {
  const session = sessions.get(sessionId);
  if (!session) return [];
  return getBoard(session);
}

export function getBoardRowForSession(
  sessions: BoardSessionsLike,
  sessionId: string,
  questId: string,
): BoardRow | null {
  return sessions.get(sessionId)?.board.get(questId) ?? null;
}

export function getCompletedBoard(session: SessionLike): BoardRow[] {
  for (const row of session.completedBoard.values() as Iterable<BoardRow>) {
    if (!row.journey) continue;
    row.journey = normalizeBoardRowJourneyPlan(row, row.status);
    session.completedBoard.set(row.questId, row);
  }
  return Array.from(session.completedBoard.values() as Iterable<BoardRow>).sort(
    (a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0),
  );
}

export function getCompletedBoardForSession(sessions: BoardSessionsLike, sessionId: string): BoardRow[] {
  const session = sessions.get(sessionId);
  if (!session) return [];
  return getCompletedBoard(session);
}

export function getCompletedBoardCountForSession(sessions: BoardSessionsLike, sessionId: string): number {
  return sessions.get(sessionId)?.completedBoard.size ?? 0;
}

function isQueuedBoardRowStatus(status: string | undefined): boolean {
  return (status || "").trim().toUpperCase() === "QUEUED";
}

function isProposedBoardRowStatus(status: string | undefined): boolean {
  return (status || "").trim().toUpperCase() === "PROPOSED";
}

function shouldServerSurfaceBoardRowThreadTab(row: BoardRow): boolean {
  return shouldPersistLeaderThreadTab(row.questId) && isInMotionLeaderThreadTabRow(row);
}

function applyBoardRowThreadTabEvent(
  session: SessionLike,
  row: BoardRow,
  eventAt: number,
  repositionExisting: boolean,
): boolean {
  if (!shouldServerSurfaceBoardRowThreadTab(row)) return false;
  const existingState = normalizeLeaderOpenThreadTabsState(session.state?.leaderOpenThreadTabs);
  const nextState = applyLeaderServerCandidateThreadTabEvent(existingState, row.questId, eventAt, {
    repositionExisting,
  });
  if (nextState === existingState || !nextState) return false;
  session.state = { ...(session.state ?? {}), leaderOpenThreadTabs: nextState };
  return true;
}

function surfaceBoardRowThreadTab(session: SessionLike, row: BoardRow): void {
  if (applyBoardRowThreadTabEvent(session, row, row.threadTabActivatedAt ?? row.createdAt, false)) return;
  if (!isQueuedBoardRowStatus(row.status) && !isProposedBoardRowStatus(row.status)) return;
  const existingState = normalizeLeaderOpenThreadTabsState(session.state?.leaderOpenThreadTabs);
  if (!existingState) return;
  const nextState = applyLeaderServerCandidateThreadTabEvent(
    existingState,
    row.questId,
    row.updatedAt ?? row.createdAt,
    {
      placement: "last",
      allowTombstoneReopen: false,
    },
  );
  if (nextState && nextState !== existingState) {
    session.state = { ...(session.state ?? {}), leaderOpenThreadTabs: nextState };
  }
}

function surfaceBoardRowThreadTabs(session: SessionLike): void {
  // Front insertion stacks candidates, so reverse board order preserves the
  // visible board order among rows opened during a cold/server backfill.
  for (const row of [...getBoard(session)].reverse()) {
    surfaceBoardRowThreadTab(session, row);
  }
}

function repairThreadTabPriorityForNewSchedule(session: SessionLike, updatedAt: number): void {
  const state = normalizeLeaderOpenThreadTabsState(session.state?.leaderOpenThreadTabs);
  if (!state) return;
  const rows = [...session.board.values()] as BoardRow[];
  const order = promoteInMotionLeaderThreadTabsBeforeScheduled(
    state.orderedOpenThreadKeys,
    new Set(rows.filter((row) => isInMotionLeaderThreadTabRow(row)).map((row) => row.questId)),
    new Set(rows.filter(isNeverStartedScheduledLeaderThreadTabRow).map((row) => row.questId)),
  );
  if (arraysEqual(state.orderedOpenThreadKeys, order)) return;
  session.state = { ...session.state, leaderOpenThreadTabs: { ...state, orderedOpenThreadKeys: order, updatedAt } };
}

function updateBoardRowThreadTabActivation(
  existing: BoardRow | undefined,
  next: BoardRow,
  activatedAt: number,
): number | null {
  next.threadTabActivatedAt = existing?.threadTabActivatedAt;
  if (!shouldServerSurfaceBoardRowThreadTab(next)) return null;
  if (existing && shouldServerSurfaceBoardRowThreadTab(existing)) return null;
  next.threadTabActivatedAt = activatedAt;
  return activatedAt;
}

function applyBoardRowActivationEvent(
  session: SessionLike,
  row: BoardRow,
  eventAt: number | null,
  deps: WorkBoardStateDeps,
): void {
  if (eventAt === null) return;
  applyBoardRowThreadTabEvent(session, row, eventAt, true);
  deps.promoteLeaderThreadTabForQuest?.(row.questId, eventAt, session.id);
}

function getNextBoardJourneyPhaseAdvance(
  phaseIds: readonly QuestJourneyPhaseId[],
  phaseNotes: Record<string, string> | undefined,
  currentPhaseIndex: number,
  options: AdvanceBoardRowOptions = {},
): { nextPhaseIndex: number; skippedPhaseIndex?: number; skipReason?: string } | { error: string } {
  const nextIndex = currentPhaseIndex + 1;
  const skipReason = options.skipOptionalUserCheckpointReason?.trim();
  if (skipReason && nextIndex >= phaseIds.length) {
    return { error: "Cannot skip an optional User Checkpoint because there is no next Journey phase." };
  }
  if (nextIndex < phaseIds.length - 1 && isQuestJourneyOptionalUserCheckpoint(phaseIds, phaseNotes, nextIndex)) {
    if (skipReason) return { nextPhaseIndex: nextIndex + 1, skippedPhaseIndex: nextIndex, skipReason };
    return { nextPhaseIndex: nextIndex };
  }
  if (skipReason) {
    return {
      error:
        "Cannot skip an optional User Checkpoint because the next Journey phase is not an optional User Checkpoint with an approved concrete skip-condition note.",
    };
  }
  return { nextPhaseIndex: nextIndex };
}

function normalizeBoardWaitForInput(waitForInput: string[] | undefined): string[] | undefined {
  if (!Array.isArray(waitForInput)) return undefined;
  const deduped = [...new Set(waitForInput)]
    .map((notificationId) => notificationId.trim().toLowerCase())
    .filter((notificationId) => /^n-\d+$/.test(notificationId))
    .sort((a, b) => Number.parseInt(a.slice(2), 10) - Number.parseInt(b.slice(2), 10));
  return deduped.length > 0 ? deduped : undefined;
}

function getBoardRowWaitForInputIds(row: Pick<BoardRow, "waitForInput"> | null | undefined): string[] {
  return normalizeBoardWaitForInput(row?.waitForInput) ?? [];
}

/**
 * Queued rows wait on dispatch dependencies, active rows on linked user questions.
 * A row in Work may also wait on helper sessions or quests: that wait ends when the
 * row leaves Work, and queue dependencies end when the row leaves the queue
 * (`previousStatus`), so they never turn into a Work wait.
 */
function applyBoardWaitStateInvariant(
  row: Pick<BoardRow, "status" | "waitFor" | "waitForInput">,
  previousStatus?: string,
): void {
  if (isQueuedBoardRowStatus(row.status)) {
    row.waitForInput = undefined;
    return;
  }
  if (isQueuedBoardRowStatus(previousStatus) || !canBoardStatusHoldWorkWait(row.status)) row.waitFor = undefined;
}

function clearBoardRowWaitForInputIds(row: BoardRow | null | undefined): string[] {
  const notificationIds = getBoardRowWaitForInputIds(row);
  if (row && notificationIds.length > 0) row.waitForInput = undefined;
  return notificationIds;
}

function arraysEqual<T>(left: readonly T[] | undefined, right: readonly T[] | undefined): boolean {
  if (left === right) return true;
  if (!left || !right || left.length !== right.length) return false;
  return left.every((value, index) => value === right[index]);
}

export function getBoardStallSignatureForSession(
  sessions: BoardSessionsLike,
  sessionId: string,
  questId: string,
  deps: BoardWatchdogDeps,
): string | null {
  const session = sessions.get(sessionId);
  if (!session) return null;
  return getBoardStallSignature(session, questId, deps);
}

export function getBoardDispatchableSignatureForSession(
  sessions: BoardSessionsLike,
  sessionId: string,
  questId: string,
  deps: BoardWatchdogDeps,
): string | null {
  const session = sessions.get(sessionId);
  if (!session) return null;
  return getBoardDispatchableSignature(session, questId, deps);
}

export function getBoardQueueWarningsForSession(
  sessions: BoardSessionsLike,
  sessionId: string,
  deps: BoardWatchdogDeps,
): BoardQueueWarning[] {
  const session = sessions.get(sessionId);
  if (!session) return [];
  return getBoardQueueWarnings(session, deps);
}

export function getBoardWorkerSlotUsage(
  sessionId: string,
  deps: Pick<BoardWatchdogDeps, "listSessions">,
): { used: number; limit: number } {
  const sessions = deps.listSessions();
  return {
    used: sessions.filter(
      (candidate: any) => !candidate.archived && candidate.herdedBy === sessionId && candidate.reviewerOf === undefined,
    ).length,
    limit: getWorkerSlotLimit(sessions.find((candidate: any) => candidate.sessionId === sessionId)?.backendType),
  };
}

function recordQuestCompletionsUnread(
  session: SessionLike,
  rows: readonly BoardRow[],
  deps: Pick<WorkBoardStateDeps, "recordQuestCompletionUnread">,
): void {
  for (const row of rows) {
    deps.recordQuestCompletionUnread?.(session, {
      questId: row.questId,
      summary: row.title ? `${row.questId} ready for review: ${row.title}` : `${row.questId} ready for review`,
      completedAt: row.completedAt ?? Date.now(),
    });
  }
}

function getBoardRowPhaseIds(row: Pick<BoardRow, "journey" | "noCode">, status?: string): QuestJourneyPhaseId[] {
  const explicitPhaseIds = normalizeKnownQuestJourneyPhaseIds(row.journey?.phaseIds);
  if (explicitPhaseIds.length > 0) return explicitPhaseIds;
  if (row.noCode === true) return [...LEGACY_NO_CODE_COMPAT_PHASE_IDS];
  // Old rows without an explicit plan still own their pending Alignment approval.
  return status === "PLANNING"
    ? ["alignment", ...DEFAULT_QUEST_JOURNEY_PHASE_IDS]
    : [...DEFAULT_QUEST_JOURNEY_PHASE_IDS];
}

function normalizeBoardRowJourneyPlan(
  row: Pick<BoardRow, "journey" | "noCode">,
  status?: string,
): NonNullable<BoardRow["journey"]> {
  return normalizeQuestJourneyPlan(
    {
      ...row.journey,
      phaseIds: getBoardRowPhaseIds(row, status),
    },
    status,
  );
}

function hasBoardJourneyRevision(
  existing: BoardRow["journey"] | undefined,
  incoming: BoardRow["journey"] | undefined,
): boolean {
  if (!existing || !incoming) return false;
  if (incoming.revisionReason !== undefined) return true;
  if (incoming.presetId !== undefined && incoming.presetId !== existing.presetId) return true;
  if (incoming.phaseIds && incoming.phaseIds.join("\0") !== (existing.phaseIds ?? []).join("\0")) return true;
  if (incoming.phaseNotes !== undefined) {
    return JSON.stringify(incoming.phaseNotes ?? {}) !== JSON.stringify(existing.phaseNotes ?? {});
  }
  return false;
}

function hasBoardJourneyPhasePlanRevision(
  existing: BoardRow["journey"] | undefined,
  incoming: BoardRow["journey"] | undefined,
): boolean {
  if (!existing || !incoming?.phaseIds) return false;
  return (
    normalizeKnownQuestJourneyPhaseIds(incoming.phaseIds).join("\0") !==
    normalizeKnownQuestJourneyPhaseIds(existing.phaseIds).join("\0")
  );
}

function getTimedBoardJourneyPhaseIndex(
  row: Pick<BoardRow, "journey" | "status"> | null | undefined,
): number | undefined {
  if (!row?.journey || isQueuedBoardRowStatus(row.status) || isProposedBoardRowStatus(row.status)) return undefined;
  const index = row.journey.activePhaseIndex;
  return typeof index === "number" && Number.isInteger(index) && index >= 0 ? index : undefined;
}

function isClosedQuestJourneyPhaseTiming(
  timing: QuestJourneyPhaseTiming | undefined,
): timing is Required<QuestJourneyPhaseTiming> {
  return !!timing?.startedAt && !!timing.endedAt && timing.endedAt >= timing.startedAt;
}

function isOpenQuestJourneyPhaseTiming(
  timing: QuestJourneyPhaseTiming | undefined,
): timing is QuestJourneyPhaseTiming & { startedAt: number } {
  return !!timing?.startedAt && !timing.endedAt;
}

function closeQuestJourneyPhaseTiming(
  timings: Record<string, QuestJourneyPhaseTiming>,
  phaseIndex: number,
  now: number,
): void {
  const key = String(phaseIndex);
  const timing = timings[key];
  if (!timing?.startedAt || timing.endedAt) return;
  timings[key] = { ...timing, endedAt: now };
}

function openQuestJourneyPhaseTiming(
  timings: Record<string, QuestJourneyPhaseTiming>,
  phaseIndex: number,
  now: number,
): void {
  const key = String(phaseIndex);
  const timing = timings[key] ?? {};
  const openTiming = { ...timing };
  delete openTiming.endedAt;
  timings[key] = { ...openTiming, startedAt: timing.startedAt ?? now };
}

function applyQuestJourneyPhaseTiming(row: BoardRow, previousRow: BoardRow | null | undefined, now: number): void {
  if (!row.journey) return;

  const previousJourney = previousRow?.journey
    ? normalizeBoardRowJourneyPlan(previousRow, previousRow.status)
    : undefined;
  const currentPhaseIndex = getTimedBoardJourneyPhaseIndex(row);
  const previousPhaseIndex =
    previousJourney && previousRow
      ? getTimedBoardJourneyPhaseIndex({ journey: previousJourney, status: previousRow.status })
      : undefined;
  const phaseTimings: Record<string, QuestJourneyPhaseTiming> = { ...(row.journey.phaseTimings ?? {}) };

  if (previousPhaseIndex !== undefined && previousPhaseIndex !== currentPhaseIndex) {
    closeQuestJourneyPhaseTiming(phaseTimings, previousPhaseIndex, now);
  }
  if (currentPhaseIndex !== undefined) {
    openQuestJourneyPhaseTiming(phaseTimings, currentPhaseIndex, now);
  }

  row.journey = normalizeBoardRowJourneyPlan(
    {
      noCode: row.noCode,
      journey: {
        ...row.journey,
        phaseTimings,
      },
    },
    row.status,
  );
}

function phasePrefixMatches(
  previousPhaseIds: readonly QuestJourneyPhaseId[],
  nextPhaseIds: readonly QuestJourneyPhaseId[],
  index: number,
): boolean {
  if (index >= previousPhaseIds.length || index >= nextPhaseIds.length) return false;
  return previousPhaseIds.slice(0, index + 1).every((phaseId, phaseIndex) => nextPhaseIds[phaseIndex] === phaseId);
}

function isCurrentPhaseTimingRebaseSafe(
  previousPhaseIds: readonly QuestJourneyPhaseId[],
  nextPhaseIds: readonly QuestJourneyPhaseId[],
  previousIndex: number,
  nextIndex: number,
): boolean {
  const phaseId = previousPhaseIds[previousIndex];
  if (!phaseId || nextPhaseIds[nextIndex] !== phaseId) return false;
  if (previousIndex === nextIndex && phasePrefixMatches(previousPhaseIds, nextPhaseIds, previousIndex)) return true;
  const previousMatches = previousPhaseIds.filter((candidate) => candidate === phaseId).length;
  const nextMatches = nextPhaseIds.filter((candidate) => candidate === phaseId).length;
  return previousMatches === 1 && nextMatches === 1;
}

function rebaseQuestJourneyPhaseTimingsForRevision(
  previousRow: BoardRow | undefined,
  nextRow: Pick<BoardRow, "journey" | "status" | "noCode">,
): Record<string, QuestJourneyPhaseTiming> | undefined {
  if (
    !previousRow?.journey ||
    isQueuedBoardRowStatus(previousRow.status) ||
    isProposedBoardRowStatus(previousRow.status)
  ) {
    return undefined;
  }

  const previousJourney = normalizeBoardRowJourneyPlan(previousRow, previousRow.status);
  const nextJourney = normalizeBoardRowJourneyPlan(nextRow, nextRow.status);
  const previousPhaseTimings = previousJourney.phaseTimings ?? {};
  const previousActiveIndex = getTimedBoardJourneyPhaseIndex({ journey: previousJourney, status: previousRow.status });
  const nextActiveIndex = getTimedBoardJourneyPhaseIndex({ journey: nextJourney, status: nextRow.status });
  const rebased: Record<string, QuestJourneyPhaseTiming> = {};

  if (previousActiveIndex !== undefined && nextActiveIndex !== undefined) {
    const completedPrefixLength = Math.min(previousActiveIndex, nextActiveIndex);
    for (let index = 0; index < completedPrefixLength; index += 1) {
      const timing = previousPhaseTimings[String(index)];
      if (previousJourney.phaseIds[index] === nextJourney.phaseIds[index] && isClosedQuestJourneyPhaseTiming(timing)) {
        rebased[String(index)] = timing;
      }
    }

    const currentTiming = previousPhaseTimings[String(previousActiveIndex)];
    if (
      isOpenQuestJourneyPhaseTiming(currentTiming) &&
      isCurrentPhaseTimingRebaseSafe(
        previousJourney.phaseIds,
        nextJourney.phaseIds,
        previousActiveIndex,
        nextActiveIndex,
      )
    ) {
      rebased[String(nextActiveIndex)] = currentTiming;
    }
  }

  return Object.keys(rebased).length > 0 ? rebased : undefined;
}

function cloneBoardRowForTiming(row: BoardRow): BoardRow {
  const clone: BoardRow = { ...row };
  if (row.journey) {
    clone.journey = {
      ...row.journey,
      phaseIds: [...row.journey.phaseIds],
      ...(row.journey.phaseNotes ? { phaseNotes: { ...row.journey.phaseNotes } } : {}),
      ...(row.journey.phaseSkipReasons ? { phaseSkipReasons: { ...row.journey.phaseSkipReasons } } : {}),
      ...(row.journey.phaseTimings ? { phaseTimings: { ...row.journey.phaseTimings } } : {}),
    };
  }
  return clone;
}

function isActiveJourneyBoardRow(row: Pick<BoardRow, "journey" | "status">): boolean {
  return !!row.journey && !isProposedBoardRowStatus(row.status);
}

function upsertJourneyLifecycleAttentionRecord(
  session: SessionLike,
  row: BoardRow,
  kind: "started" | "finished",
  deps: Pick<WorkBoardStateDeps, "broadcastAttentionRecords">,
  timestampOverride?: number,
): void {
  if (!isActiveJourneyBoardRow(row)) return;

  const threadKey = row.questId.toLowerCase();
  const timestamp = timestampOverride ?? (kind === "finished" ? (row.completedAt ?? row.updatedAt) : row.createdAt);
  const dedupeKey = `board-journey-${kind}:${row.questId}:${timestamp}`;
  const record: SessionAttentionRecord = {
    id: dedupeKey,
    leaderSessionId: session.id,
    type: kind === "started" ? "quest_journey_started" : "quest_completed_recent",
    source: {
      kind: "board",
      id: row.questId,
      questId: row.questId,
      signature: `${kind}:${timestamp}`,
    },
    questId: row.questId,
    threadKey,
    title: kind === "started" ? "Journey started" : "Journey finished",
    summary: row.title ?? "",
    ...(kind === "started" && row.questTldr ? { questTldr: row.questTldr } : {}),
    actionLabel: "Open",
    priority: kind === "started" ? "created" : "review",
    state: kind === "started" ? "resolved" : "unresolved",
    createdAt: timestamp,
    updatedAt: timestamp,
    ...(kind === "started" ? { resolvedAt: timestamp } : {}),
    route: { threadKey, questId: row.questId },
    chipEligible: false,
    ledgerEligible: true,
    dedupeKey,
  };
  const existingRecords: SessionAttentionRecord[] = Array.isArray(session.attentionRecords)
    ? session.attentionRecords
    : [];
  const nextRecords = existingRecords.filter((existing) => existing.dedupeKey !== dedupeKey);
  nextRecords.push(record);
  session.attentionRecords = nextRecords.sort((a, b) => {
    const timeDelta = a.createdAt - b.createdAt;
    if (timeDelta !== 0) return timeDelta;
    return a.id.localeCompare(b.id);
  });
  deps.broadcastAttentionRecords?.(session, session.attentionRecords);
}

function shouldRecordJourneyStart(existing: BoardRow | undefined, next: BoardRow): boolean {
  if (!isActiveJourneyBoardRow(next)) return false;
  if (!existing) return true;
  return isProposedBoardRowStatus(existing.status);
}

function completeBoardRow(
  session: SessionLike,
  questId: string,
  deps: WorkBoardStateDeps,
): { board: BoardRow[]; completed: BoardRow | null } {
  const row = session.board.get(questId) ?? null;
  const removedWaitForInput = clearBoardRowWaitForInputIds(row);
  const completed = moveBoardRowToCompleted(session, questId);
  if (completed) upsertJourneyLifecycleAttentionRecord(session, completed, "finished", deps);
  if (completed) clearResolvedQuestWaitFor(session, [questId]);
  for (const notificationId of removedWaitForInput) {
    deps.markNotificationDone(session.id, notificationId, true);
  }
  const board = commitBoard(session, deps, [questId]);
  if (completed) recordQuestCompletionsUnread(session, [completed], deps);
  return { board, completed };
}

export function completeQueuedBoardRowsForQuestInAllSessions(
  sessions: BoardSessionsLike,
  questId: string,
  deps: Pick<
    WorkBoardStateDeps,
    | "broadcastBoard"
    | "persistSession"
    | "markNotificationDone"
    | "invalidateLeaderThreadTabsForQuestIds"
    | "recordQuestCompletionUnread"
  >,
): string[] {
  return completeBoardRowsForQuestInAllSessions(sessions, questId, deps, { queuedOnly: true });
}

export function completeDoneBoardRowsForQuestInAllSessions(
  sessions: BoardSessionsLike,
  questId: string,
  deps: Pick<
    WorkBoardStateDeps,
    | "broadcastBoard"
    | "persistSession"
    | "markNotificationDone"
    | "invalidateLeaderThreadTabsForQuestIds"
    | "recordQuestCompletionUnread"
  >,
  options: { cancelled?: boolean } = {},
): string[] {
  return completeBoardRowsForQuestInAllSessions(sessions, questId, deps, {
    queuedOnly: false,
    cancelled: options.cancelled === true,
  });
}

function completeBoardRowsForQuestInAllSessions(
  sessions: BoardSessionsLike,
  questId: string,
  deps: Pick<
    WorkBoardStateDeps,
    | "broadcastBoard"
    | "persistSession"
    | "markNotificationDone"
    | "invalidateLeaderThreadTabsForQuestIds"
    | "recordQuestCompletionUnread"
  >,
  options: { queuedOnly: boolean; cancelled?: boolean },
): string[] {
  const completedInSessions: string[] = [];
  const syncedSessionIds = new Set<string>();
  const normalizedQuestId = questId.toLowerCase();

  for (const session of sessions.values()) {
    const boardQuestId = [...session.board.keys()].find(
      (candidate: string) => candidate.toLowerCase() === normalizedQuestId,
    );
    if (!boardQuestId) continue;

    const row = session.board.get(boardQuestId);
    if (!row || (options.queuedOnly && !isQueuedBoardRowStatus(row.status))) continue;

    const removedWaitForInput = clearBoardRowWaitForInputIds(row);
    for (const notificationId of removedWaitForInput) {
      deps.markNotificationDone(session.id, notificationId, true);
    }
    const dispatchState = session.boardDispatchStates.get(boardQuestId);
    if (dispatchState?.notificationId) {
      deps.markNotificationDone(session.id, dispatchState.notificationId, true);
    }
    session.boardDispatchStates.delete(boardQuestId);
    session.boardStallStates.delete(boardQuestId);

    const completedEntry = completedBoardRowEntry(session, boardQuestId);
    const replaceCompletedRow =
      !options.queuedOnly && !!completedEntry && isNewerActiveJourneyRow(row, completedEntry[1]);
    if (completedEntry && !replaceCompletedRow) {
      session.board.delete(boardQuestId);
    } else {
      row.waitFor = undefined;
      row.waitForInput = undefined;
      const completed = moveBoardRowToCompleted(session, boardQuestId);
      if (completedEntry && completedEntry[0] !== boardQuestId) {
        session.completedBoard.delete(completedEntry[0]);
      }
      // A cancelled quest shows no Quest complete card, so there is nothing new to read.
      if (completed && !options.cancelled) recordQuestCompletionsUnread(session, [completed], deps);
    }
    clearResolvedQuestWaitFor(session, [boardQuestId]);

    const board = getBoard(session);
    const completedBoard = getCompletedBoard(session);
    deps.broadcastBoard(session, board, completedBoard);
    deps.persistSession(session);
    syncedSessionIds.add(session.id);
    completedInSessions.push(session.id);
  }

  if (completedInSessions.length > 0) deps.invalidateLeaderThreadTabsForQuestIds?.([questId]);

  for (const session of sessions.values()) {
    const changed = clearResolvedQuestWaitFor(session, [questId]);
    if (!changed || syncedSessionIds.has(session.id)) continue;
    const board = getBoard(session);
    const completedBoard = getCompletedBoard(session);
    deps.broadcastBoard(session, board, completedBoard);
    deps.persistSession(session);
  }

  return completedInSessions;
}

function completedBoardRowEntry(session: SessionLike, questId: string): [string, BoardRow] | null {
  const normalizedQuestId = questId.toLowerCase();
  const completedQuestId = [...session.completedBoard.keys()].find(
    (candidate: string) => candidate.toLowerCase() === normalizedQuestId,
  );
  if (!completedQuestId) return null;
  const row = session.completedBoard.get(completedQuestId) as BoardRow | undefined;
  return row ? [completedQuestId, row] : null;
}

// completedBoard keeps the latest compact row; durable historical runs live in Questmaster.
// Only an activation strictly after the prior completion proves this is a later active run.
function isNewerActiveJourneyRow(row: BoardRow, completedRow: BoardRow): boolean {
  if (row.completedAt !== undefined || isQueuedBoardRowStatus(row.status) || isProposedBoardRowStatus(row.status)) {
    return false;
  }
  const activationAt = row.threadTabActivatedAt ?? row.createdAt;
  const priorCompletionAt = completedRow.completedAt ?? completedRow.createdAt;
  return activationAt > priorCompletionAt;
}

export function moveBoardRowToCompleted(session: SessionLike, questId: string): BoardRow | null {
  const row = session.board.get(questId);
  if (!row) return null;
  surfaceBoardRowThreadTab(session, row);
  const now = Date.now();
  if (row.journey) {
    const phaseTimings: Record<string, QuestJourneyPhaseTiming> = { ...(row.journey.phaseTimings ?? {}) };
    const currentPhaseIndex = getTimedBoardJourneyPhaseIndex(row);
    if (currentPhaseIndex !== undefined) {
      closeQuestJourneyPhaseTiming(phaseTimings, currentPhaseIndex, now);
      row.journey = normalizeBoardRowJourneyPlan(
        {
          noCode: row.noCode,
          journey: {
            ...row.journey,
            phaseTimings,
          },
        },
        row.status,
      );
    }
  }
  session.board.delete(questId);
  row.completedAt = now;
  session.completedBoard.set(questId, row);
  return row;
}

export function clearResolvedQuestWaitFor(session: SessionLike, resolvedQuestIds: string[]): boolean {
  const resolved = new Set(resolvedQuestIds.map((questId) => questId.toLowerCase()));
  let changed = false;
  for (const row of session.board.values()) {
    if (!row.waitFor || row.waitFor.length === 0) continue;
    const nextWaitFor = row.waitFor.filter((dep: string) => !resolved.has(dep.toLowerCase()));
    const deduped = [...new Set<string>(nextWaitFor.map((dep: string) => dep.toLowerCase()))].map((dep) =>
      dep === FREE_WORKER_WAIT_FOR_TOKEN ? FREE_WORKER_WAIT_FOR_TOKEN : dep,
    );
    const normalizedWaitFor = deduped.length > 0 ? deduped : [FREE_WORKER_WAIT_FOR_TOKEN];
    // A queued row keeps an explicit reason; a row in Work simply stops waiting.
    const nextRowWaitFor = isQueuedBoardRowStatus(row.status) ? normalizedWaitFor : deduped;
    if (arraysEqual(row.waitFor, nextRowWaitFor)) continue;
    row.waitFor = nextRowWaitFor.length > 0 ? nextRowWaitFor : undefined;
    session.board.set(row.questId, row);
    changed = true;
  }
  return changed;
}

export function commitBoard(
  session: SessionLike,
  deps: WorkBoardStateDeps,
  changedQuestIds?: readonly string[],
): BoardRow[] {
  for (const [questId] of [...session.boardDispatchStates.entries()]) {
    const row = session.board.get(questId);
    const candidateSignature = row ? deps.getBoardDispatchableSignature(session, row.questId) : null;
    if (!row || !candidateSignature) {
      const state = session.boardDispatchStates.get(questId);
      if (state?.notificationId) deps.markNotificationDone(session.id, state.notificationId, true);
      session.boardDispatchStates.delete(questId);
      continue;
    }
    const state = session.boardDispatchStates.get(questId);
    if (state && candidateSignature !== state.signature) {
      if (state.notificationId) deps.markNotificationDone(session.id, state.notificationId, true);
      session.boardDispatchStates.delete(questId);
    }
  }
  surfaceBoardRowThreadTabs(session);
  const board = getBoard(session);
  const completedBoard = getCompletedBoard(session);
  if (changedQuestIds?.length) deps.invalidateLeaderThreadTabsForQuestIds?.(changedQuestIds);
  deps.broadcastBoard(session, board, completedBoard);
  deps.persistSession(session);
  return board;
}

function getPlannedCheckpointEntryIndex(
  existing: BoardRow | undefined,
  row: Pick<BoardRow, "status" | "journey">,
): number | undefined {
  if ((row.status ?? "").trim().toUpperCase() !== "USER_CHECKPOINTING" || row.journey?.activePhaseIndex !== undefined)
    return undefined;
  if ((existing?.status ?? "").trim().toUpperCase() !== "WORKING") return undefined;
  const index = existing?.journey?.activePhaseIndex;
  const phaseIds = existing?.journey?.phaseIds ?? [];
  if (typeof index !== "number" || phaseIds[index] !== "work") return undefined;
  return phaseIds[index + 1] === "user-checkpoint" && phaseIds[index + 2] === "work" ? index + 1 : undefined;
}

export function upsertBoardRow(
  session: SessionLike,
  row: Omit<BoardRow, "updatedAt" | "createdAt"> & { updatedAt?: number },
  deps: WorkBoardStateDeps,
): BoardRow[] {
  const existing = session.board.get(row.questId);
  const mergeStr = (incoming: string | undefined, prior: string | undefined): string | undefined =>
    incoming !== undefined ? incoming || undefined : prior;
  const clearingWorker = row.worker !== undefined && !row.worker;
  const now = Date.now();
  const status = mergeStr(row.status, existing?.status);
  const noCode = row.noCode !== undefined ? row.noCode : existing?.noCode;
  const workerChanged =
    row.worker !== undefined && row.worker !== "" && row.worker !== existing?.worker && row.workerNum === undefined;
  const journeyRevised = hasBoardJourneyRevision(existing?.journey, row.journey);
  let baseJourney =
    row.journey || existing?.journey
      ? {
          ...existing?.journey,
          ...row.journey,
          ...(journeyRevised
            ? {
                revisedAt: row.journey?.revisedAt ?? now,
                revisionCount: (existing?.journey?.revisionCount ?? 0) + 1,
              }
            : {}),
        }
      : undefined;
  if (hasBoardJourneyPhasePlanRevision(existing?.journey, row.journey) && baseJourney) {
    baseJourney = {
      ...baseJourney,
      phaseTimings: rebaseQuestJourneyPhaseTimingsForRevision(existing, {
        noCode,
        journey: baseJourney,
        status,
      }),
    };
  }
  // A leader ending a checkpoint by hand keeps its questions open without blocking Work.
  const handEnded =
    existing &&
    (existing.status ?? "").trim().toUpperCase() === "USER_CHECKPOINTING" &&
    (row.status ?? "").trim().toUpperCase() === "WORKING" &&
    (row.waitForInput ?? []).length === 0
      ? { ...existing }
      : undefined;
  const handEndResumeIndex = handEnded ? endUserCheckpointByHand(handEnded) : undefined;
  if (handEndResumeIndex !== undefined && baseJourney) {
    baseJourney = { ...baseJourney, activePhaseIndex: handEndResumeIndex, currentPhaseId: "work" };
  }
  // Entering a planned checkpoint from Work makes it the current phase, so it gets its own timing.
  const plannedCheckpointIndex = getPlannedCheckpointEntryIndex(existing, row);
  if (plannedCheckpointIndex !== undefined && baseJourney) {
    baseJourney = { ...baseJourney, activePhaseIndex: plannedCheckpointIndex, currentPhaseId: "user-checkpoint" };
  }
  const mergedWaitForInput = handEnded
    ? undefined
    : row.waitForInput !== undefined
      ? normalizeBoardWaitForInput(row.waitForInput)
      : existing?.waitForInput;
  const mergedOpenQuestions = (handEnded?.openQuestions ?? row.openQuestions ?? existing?.openQuestions)?.filter(
    (id: string) => !mergedWaitForInput?.includes(id),
  );
  const mergedAutoCheckpoint = handEnded ? handEnded.autoCheckpoint : (row.autoCheckpoint ?? existing?.autoCheckpoint);
  const merged: BoardRow = {
    questId: row.questId,
    title: mergeStr(row.title, existing?.title),
    questTldr: mergeStr(row.questTldr, existing?.questTldr),
    worker: mergeStr(row.worker, existing?.worker),
    workerNum: clearingWorker || workerChanged ? undefined : (row.workerNum ?? existing?.workerNum),
    noCode,
    journey: normalizeBoardRowJourneyPlan({ journey: baseJourney, noCode }, status),
    status,
    waitFor: row.waitFor !== undefined ? (row.waitFor.length > 0 ? row.waitFor : undefined) : existing?.waitFor,
    waitForInput: mergedWaitForInput,
    ...(mergedOpenQuestions?.length ? { openQuestions: mergedOpenQuestions } : {}),
    ...(mergedAutoCheckpoint ? { autoCheckpoint: mergedAutoCheckpoint } : {}),
    createdAt: existing?.createdAt ?? now,
    threadTabActivatedAt: existing?.threadTabActivatedAt,
    updatedAt: row.updatedAt ?? now,
    landing: row.landing !== undefined ? row.landing : existing?.landing,
  };
  const activationAt = updateBoardRowThreadTabActivation(existing, merged, merged.updatedAt);
  const becameNeverStartedScheduled =
    !isNeverStartedScheduledLeaderThreadTabRow(existing) && isNeverStartedScheduledLeaderThreadTabRow(merged);
  // A wait supplied with the update belongs to the new state; an inherited one follows the transition.
  applyBoardWaitStateInvariant(merged, row.waitFor !== undefined ? undefined : existing?.status);
  // Promoting a proposal consumes the approval questions it was held on. Any other dropped link
  // leaves its question open for the user, no longer blocking: only answers and `notify resolve`
  // resolve a question.
  const mergedLinks = getBoardRowWaitForInputIds(merged);
  const droppedLinks = getBoardRowWaitForInputIds(existing).filter((id) => !mergedLinks.includes(id));
  const promoted = !!existing && isProposedBoardRowStatus(existing.status) && !isProposedBoardRowStatus(merged.status);
  if (!promoted) keepQuestionsOpen(merged, droppedLinks);
  applyQuestJourneyPhaseTiming(merged, existing, now);
  restorePlannedCheckpointLeftOpen(existing, merged, now);
  syncAutomaticUserCheckpoint(merged, now);
  session.board.set(row.questId, merged);
  if (becameNeverStartedScheduled) repairThreadTabPriorityForNewSchedule(session, merged.updatedAt);
  applyBoardRowActivationEvent(session, merged, activationAt, deps);
  if (shouldRecordJourneyStart(existing, merged)) {
    const startedAt = existing && isProposedBoardRowStatus(existing.status) ? merged.updatedAt : merged.createdAt;
    upsertJourneyLifecycleAttentionRecord(session, merged, "started", deps, startedAt);
  }
  if (promoted) {
    for (const notificationId of droppedLinks) deps.markNotificationDone(session.id, notificationId, true);
  }
  return commitBoard(session, deps, [row.questId]);
}

export function upsertBoardRowForSession(
  sessions: BoardSessionsLike,
  sessionId: string,
  row: Omit<BoardRow, "updatedAt" | "createdAt"> & { updatedAt?: number },
  deps: WorkBoardStateDeps,
): BoardRow[] | null {
  const session = sessions.get(sessionId);
  if (!session) return null;
  return upsertBoardRow(session, row, deps);
}

export function removeBoardRows(session: SessionLike, questIds: string[], deps: WorkBoardStateDeps): BoardRow[] {
  const completedRows: BoardRow[] = [];
  const removedWaitForInput = new Set<string>();
  for (const questId of questIds) {
    for (const notificationId of clearBoardRowWaitForInputIds(session.board.get(questId) ?? null)) {
      removedWaitForInput.add(notificationId);
    }
    const completed = moveBoardRowToCompleted(session, questId);
    if (completed) {
      upsertJourneyLifecycleAttentionRecord(session, completed, "finished", deps);
      completedRows.push(completed);
    }
  }
  if (completedRows.length > 0) {
    clearResolvedQuestWaitFor(
      session,
      completedRows.map((row) => row.questId),
    );
  }
  for (const notificationId of removedWaitForInput) {
    deps.markNotificationDone(session.id, notificationId, true);
  }
  const board = commitBoard(session, deps, questIds);
  recordQuestCompletionsUnread(session, completedRows, deps);
  return board;
}

export function removeBoardRowsForSession(
  sessions: BoardSessionsLike,
  sessionId: string,
  questIds: string[],
  deps: WorkBoardStateDeps,
): BoardRow[] | null {
  const session = sessions.get(sessionId);
  if (!session) return null;
  return removeBoardRows(session, questIds, deps);
}

export function removeBoardRowFromAllSessions(
  sessions: BoardSessionsLike,
  questId: string,
  deps: Pick<
    WorkBoardStateDeps,
    "broadcastBoard" | "persistSession" | "markNotificationDone" | "invalidateLeaderThreadTabsForQuestIds"
  >,
): void {
  const syncedSessionIds = new Set<string>();
  let removedAny = false;
  for (const session of sessions.values()) {
    const hadActive = session.board.has(questId);
    const hadCompleted = session.completedBoard.has(questId);
    const removedWaitForInput = new Set<string>([
      ...clearBoardRowWaitForInputIds(session.board.get(questId) ?? null),
      ...clearBoardRowWaitForInputIds(session.completedBoard.get(questId) ?? null),
    ]);
    if (hadActive) session.board.delete(questId);
    if (hadCompleted) session.completedBoard.delete(questId);
    if (hadActive || hadCompleted) {
      removedAny = true;
      clearResolvedQuestWaitFor(session, [questId]);
      for (const notificationId of removedWaitForInput) {
        deps.markNotificationDone(session.id, notificationId, true);
      }
      const board = getBoard(session);
      const completedBoard = getCompletedBoard(session);
      deps.broadcastBoard(session, board, completedBoard);
      deps.persistSession(session);
      syncedSessionIds.add(session.id);
    }
  }

  if (removedAny) deps.invalidateLeaderThreadTabsForQuestIds?.([questId]);

  for (const session of sessions.values()) {
    const changed = clearResolvedQuestWaitFor(session, [questId]);
    if (!changed || syncedSessionIds.has(session.id)) continue;
    const board = getBoard(session);
    const completedBoard = getCompletedBoard(session);
    deps.broadcastBoard(session, board, completedBoard);
    deps.persistSession(session);
  }
}

export function advanceBoardRow(
  session: SessionLike,
  questId: string,
  states: readonly string[],
  deps: WorkBoardStateDeps,
  options: AdvanceBoardRowOptions = {},
):
  | { board: BoardRow[]; removed: boolean; previousState?: string; newState?: string }
  | { error: string; previousState?: string }
  | null {
  const row = session.board.get(questId);
  if (!row) return null;

  if (isProposedBoardRowStatus(row.status)) {
    return {
      error: `Cannot advance ${questId}: proposed Journey rows must be promoted before execution. Use takode board promote ${questId}.`,
      previousState: row.status,
    };
  }
  // A deliberate optional skip is not a stale resume, so it may advance from that Work.
  if (isWorkAfterAutomaticCheckpoint(row) && !options.skipOptionalUserCheckpointReason?.trim()) {
    return {
      error: `Cannot advance ${questId}: Takode already returned it to Work after its User Checkpoint. Pass any answer on to the worker. A question in the quest's thread enters the next User Checkpoint; Work -> Memory uses takode board work-to-memory.`,
      previousState: row.status,
    };
  }

  const currentIdx = states.indexOf(row.status ?? "");
  const previousState = row.status;
  const normalizedJourney = normalizeBoardRowJourneyPlan(row, row.status);
  const plannedPhaseIds = normalizedJourney.phaseIds;
  const statusPhaseId = getQuestJourneyPhaseForState(row.status)?.id;
  const rawCurrentPhaseIndex =
    typeof row.journey?.activePhaseIndex === "number" &&
    Number.isInteger(row.journey.activePhaseIndex) &&
    row.journey.activePhaseIndex >= 0 &&
    row.journey.activePhaseIndex < plannedPhaseIds.length
      ? row.journey.activePhaseIndex
      : undefined;
  const rawCurrentPhaseId =
    rawCurrentPhaseIndex !== undefined
      ? plannedPhaseIds[rawCurrentPhaseIndex]
      : row.journey?.currentPhaseId && plannedPhaseIds.includes(row.journey.currentPhaseId)
        ? row.journey.currentPhaseId
        : undefined;
  const normalizedStatus = typeof row.status === "string" ? row.status.trim().toUpperCase() : "";
  let traversedCheckpointIndex: number | undefined;
  if (normalizedStatus === "USER_CHECKPOINTING" && (row.waitForInput ?? []).length > 0) {
    return {
      error: `Cannot advance ${questId} while its User Checkpoint is unresolved. To end it by hand, use takode board set ${questId} --status WORKING; its questions stay open without blocking.`,
      previousState,
    };
  }
  // The landing queue, not the leader, moves a quest out of Landing, unless its change bounced.
  if (normalizedStatus === "LANDING" && row.landing?.outcome !== "bounced" && row.landing?.outcome !== "withdrawn") {
    return {
      error: `Cannot advance ${questId}: it waits for its change to land. Takode completes it when the change lands, or keeps it here as bounced for you to route the fix.`,
      previousState,
    };
  }
  if (normalizedStatus === "USER_CHECKPOINTING" && rawCurrentPhaseId === "work") {
    const pausedWorkIndex = rawCurrentPhaseIndex ?? normalizedJourney.activePhaseIndex;
    if (pausedWorkIndex === undefined || plannedPhaseIds[pausedWorkIndex + 1] !== "user-checkpoint") {
      return {
        error:
          "Cannot resume this User Checkpoint because its Work phase occurrence is ambiguous. Reconcile the Journey phase position first.",
        previousState,
      };
    }
    traversedCheckpointIndex = pausedWorkIndex + 1;
  }
  if (
    (normalizedStatus === "QUEUED" && (rawCurrentPhaseId || rawCurrentPhaseIndex !== undefined)) ||
    (traversedCheckpointIndex === undefined &&
      statusPhaseId &&
      rawCurrentPhaseId &&
      statusPhaseId !== rawCurrentPhaseId)
  ) {
    const phaseLabel = rawCurrentPhaseId ?? "none";
    const statusLabel = normalizedStatus || row.status || "none";
    return {
      error: `Cannot advance ${questId}: board status ${statusLabel} disagrees with journey.currentPhaseId ${phaseLabel}. Reconcile the row with takode board set --status before advancing.`,
      previousState,
    };
  }
  const currentPhaseId =
    traversedCheckpointIndex !== undefined
      ? "user-checkpoint"
      : (statusPhaseId ?? rawCurrentPhaseId ?? normalizedJourney.currentPhaseId);
  const currentPhaseMatches = currentPhaseId ? getQuestJourneyPhaseIndices(plannedPhaseIds, currentPhaseId) : [];
  if (
    rawCurrentPhaseIndex === undefined &&
    normalizedJourney.activePhaseIndex === undefined &&
    currentPhaseId &&
    currentPhaseMatches.length > 1
  ) {
    return {
      error: `Cannot advance ${questId}: repeated journey.currentPhaseId ${currentPhaseId} lacks journey.activePhaseIndex. Reconcile the row with takode board set --active-phase-position before advancing.`,
      previousState,
    };
  }
  const currentPhaseIdx =
    traversedCheckpointIndex ??
    rawCurrentPhaseIndex ??
    normalizedJourney.activePhaseIndex ??
    (currentPhaseMatches.length === 1 ? currentPhaseMatches[0] : -1);

  if (currentPhaseIdx >= 0 && currentPhaseIdx >= plannedPhaseIds.length - 1) {
    if (options.skipOptionalUserCheckpointReason?.trim()) {
      return {
        error: "Cannot skip an optional User Checkpoint because the Journey is already at its final planned phase.",
        previousState,
      };
    }
    const { board } = completeBoardRow(session, questId, deps);
    return { board, removed: true, previousState, newState: undefined };
  }

  if (row.status === "QUEUED" || currentPhaseIdx >= 0) {
    const previousRowForTiming = cloneBoardRowForTiming(row);
    const advanceDecision =
      currentPhaseIdx >= 0
        ? getNextBoardJourneyPhaseAdvance(plannedPhaseIds, normalizedJourney.phaseNotes, currentPhaseIdx, options)
        : options.skipOptionalUserCheckpointReason?.trim()
          ? { error: "Cannot skip an optional User Checkpoint before the first Journey phase has started." }
          : { nextPhaseIndex: 0 };
    if ("error" in advanceDecision) return { error: advanceDecision.error, previousState };
    const nextPhaseIndex = advanceDecision.nextPhaseIndex;
    const nextPhaseId = plannedPhaseIds[nextPhaseIndex] ?? plannedPhaseIds[0];
    if (["WORKING", "USER_CHECKPOINTING"].includes(normalizedStatus) && nextPhaseId === "memory") {
      return {
        error:
          normalizedStatus === "USER_CHECKPOINTING"
            ? "A required or taken User Checkpoint must be followed by a later Work occurrence before Memory. Revise the Journey to insert Work after the checkpoint, then resume."
            : "Active v2 Work -> Memory must use `takode board work-to-memory` with explicit synchronized commit or no-code evidence.",
        previousState,
      };
    }
    if (nextPhaseId === "landing") {
      return {
        error:
          "Memory moves to Landing when the worker completes final Memory (`quest complete`); it cannot be advanced by hand.",
        previousState,
      };
    }
    if (traversedCheckpointIndex !== undefined && nextPhaseId !== "work") {
      return {
        error: "A resolved User Checkpoint must resume into a later Work occurrence before any other phase.",
        previousState,
      };
    }
    const nextPhase = getQuestJourneyPhase(nextPhaseId);
    if (nextPhase) {
      const now = Date.now();
      // The fix of a bounced change starts fresh; its next hand-off names the new entry.
      if (normalizedStatus === "LANDING") delete row.landing;
      row.status = nextPhase.boardState;
      const phaseSkipReasons = {
        ...(row.journey?.phaseSkipReasons ?? {}),
        ...(advanceDecision.skippedPhaseIndex !== undefined && advanceDecision.skipReason
          ? { [String(advanceDecision.skippedPhaseIndex)]: advanceDecision.skipReason }
          : {}),
      };
      row.journey = normalizeBoardRowJourneyPlan(
        {
          noCode: row.noCode,
          journey: {
            presetId: row.journey?.presetId,
            mode: "active",
            phaseIds: plannedPhaseIds,
            activePhaseIndex: nextPhaseIndex,
            currentPhaseId: nextPhase.id,
            phaseNotes: row.journey?.phaseNotes,
            phaseSkipReasons: Object.keys(phaseSkipReasons).length > 0 ? phaseSkipReasons : undefined,
            phaseTimings: row.journey?.phaseTimings,
            revisionReason: row.journey?.revisionReason,
            revisedAt: row.journey?.revisedAt,
            revisionCount: row.journey?.revisionCount,
          },
        },
        nextPhase.boardState,
      );
      applyBoardWaitStateInvariant(row, previousState);
      applyQuestJourneyPhaseTiming(row, previousRowForTiming, now);
      row.updatedAt = now;
      const activationAt = updateBoardRowThreadTabActivation(previousRowForTiming, row, now);
      session.board.set(questId, row);
      applyBoardRowActivationEvent(session, row, activationAt, deps);
      const board = commitBoard(session, deps, [questId]);
      return { board, removed: false, previousState, newState: row.status };
    }
  }

  // Rows without a usable phase plan step through the states; Landing is only ever entered by final Memory.
  if (currentIdx >= states.length - 1 || states[currentIdx + 1] === "LANDING") {
    const { board } = completeBoardRow(session, questId, deps);
    return { board, removed: true, previousState, newState: undefined };
  }

  const previousRowForTiming = cloneBoardRowForTiming(row);
  const now = Date.now();
  row.status = currentIdx === -1 ? "QUEUED" : states[currentIdx + 1];
  row.journey = normalizeBoardRowJourneyPlan(row, row.status);
  applyBoardWaitStateInvariant(row, previousState);
  applyQuestJourneyPhaseTiming(row, previousRowForTiming, now);
  row.updatedAt = now;
  const activationAt = updateBoardRowThreadTabActivation(previousRowForTiming, row, now);
  session.board.set(questId, row);
  applyBoardRowActivationEvent(session, row, activationAt, deps);
  const board = commitBoard(session, deps, [questId]);
  return { board, removed: false, previousState, newState: row.status };
}

export function advanceBoardRowNoGroom(
  session: SessionLike,
  questId: string,
  _deps: WorkBoardStateDeps,
):
  | { board: BoardRow[]; removed: boolean; previousState?: string; newState?: string; skippedStates?: string[] }
  | { error: string; previousState?: string }
  | null {
  const row = session.board.get(questId);
  if (!row) return null;

  const previousState = row.status;
  return {
    error: "The no-code board shortcut was removed. Use the active v2 Work -> Memory flow.",
    previousState,
  };
}

export function advanceBoardRowForSession(
  sessions: BoardSessionsLike,
  sessionId: string,
  questId: string,
  states: readonly string[],
  deps: WorkBoardStateDeps,
  options: AdvanceBoardRowOptions = {},
):
  | { board: BoardRow[]; removed: boolean; previousState?: string; newState?: string }
  | { error: string; previousState?: string }
  | null {
  const session = sessions.get(sessionId);
  if (!session) return null;
  return advanceBoardRow(session, questId, states, deps, options);
}

export function getBoardQueueWarnings(session: SessionLike, deps: BoardWatchdogDeps): BoardQueueWarning[] {
  return deps
    .getBoard(session.id)
    .map((row) => buildQueuedBoardWarning(session, row, deps))
    .filter((warning): warning is BoardQueueWarning => warning !== null);
}

export function getBoardDispatchableSignature(
  session: SessionLike,
  questId: string,
  deps: BoardWatchdogDeps,
): string | null {
  const row = session.board.get(questId);
  if (!row) return null;
  return buildBoardDispatchableCandidate(session, row, deps)?.signature ?? null;
}

export function getBoardStallSignature(
  session: SessionLike,
  questId: string,
  deps: BoardWatchdogDeps,
  now = Date.now(),
): string | null {
  const row = session.board.get(questId);
  if (!row) return null;
  const candidate = buildBoardStallCandidate(session, row, deps, now);
  if (!candidate) return null;
  const state = session.boardStallStates.get(questId);
  if (!state || state.signature !== candidate.signature) return candidate.signature;
  return boardStallOccurrenceSignature(state.signature, state.stalledSince);
}

export function sweepBoardStallWarnings(sessions: Iterable<SessionLike>, now: number, deps: BoardWatchdogDeps): void {
  for (const session of sessions) {
    const launcherInfo = deps.getLauncherSessionInfo(session.id);
    if (!launcherInfo?.isOrchestrator) continue;

    const activeQuestIds = new Set(session.board.keys());
    for (const questId of [...session.boardStallStates.keys()]) {
      if (!activeQuestIds.has(questId)) session.boardStallStates.delete(questId);
    }

    for (const row of session.board.values()) {
      const candidate = buildBoardStallCandidate(session, row, deps, now);
      if (!candidate) {
        session.boardStallStates.delete(row.questId);
        continue;
      }

      const existing = session.boardStallStates.get(row.questId);
      if (!existing || existing.signature !== candidate.signature) {
        session.boardStallStates.set(row.questId, {
          signature: candidate.signature,
          stalledSince: candidate.stalledSince,
          warnedAt: null,
        });
        continue;
      }

      if (existing.warnedAt) continue;
      const threshold = candidate.knownWait ? KNOWN_WAIT_STALL_THRESHOLD_MS : BOARD_STALL_THRESHOLD_MS;
      if (now - existing.stalledSince < threshold) continue;

      deps.emitTakodeEvent(candidate.sourceSessionId, "board_stalled", {
        questId: candidate.questId,
        ...(candidate.title ? { title: candidate.title } : {}),
        ...(candidate.stage ? { stage: candidate.stage } : {}),
        signature: boardStallOccurrenceSignature(existing.signature, existing.stalledSince),
        stalledSince: existing.stalledSince,
        workerStatus: candidate.workerStatus,
        reviewerStatus: candidate.reviewerStatus,
        stalledForMs: now - existing.stalledSince,
        reason: candidate.reason,
        action: candidate.action,
      });
      existing.warnedAt = now;
    }
  }
}

function boardStallOccurrenceSignature(signature: string, stalledSince: number): string {
  return `${signature}|since:${Math.max(0, Math.floor(stalledSince))}`;
}

export function sweepBoardDispatchableWarnings(
  sessions: Iterable<SessionLike>,
  now: number,
  deps: BoardWatchdogDeps,
): void {
  for (const session of sessions) {
    const launcherInfo = deps.getLauncherSessionInfo(session.id);
    if (!launcherInfo?.isOrchestrator) continue;

    const activeQuestIds = new Set(session.board.keys());
    for (const questId of [...session.boardDispatchStates.keys()]) {
      if (!activeQuestIds.has(questId)) retireBoardDispatchState(session, questId, deps);
    }

    for (const row of session.board.values()) {
      const candidate = buildBoardDispatchableCandidate(session, row, deps);
      if (!candidate) {
        retireBoardDispatchState(session, row.questId, deps);
        continue;
      }

      const existing = session.boardDispatchStates.get(row.questId);
      if (!existing || existing.signature !== candidate.signature) {
        retireBoardDispatchState(session, row.questId, deps);
        session.boardDispatchStates.set(row.questId, {
          signature: candidate.signature,
          warnedAt: null,
          notificationId: null,
        });
      }

      const current = session.boardDispatchStates.get(row.questId);
      if (!current || current.warnedAt) continue;
      const sourceSessionId = findBoardDispatchSourceSessionId(session, row, deps);
      if (sourceSessionId) {
        const data = {
          questId: candidate.questId,
          ...(candidate.title ? { title: candidate.title } : {}),
          signature: candidate.signature,
          rowUpdatedAt: candidate.rowUpdatedAt,
          summary: candidate.summary,
          ...(candidate.action ? { action: candidate.action } : {}),
        };
        if (deps.emitTakodeEventForOrchestrator) {
          deps.emitTakodeEventForOrchestrator(session.id, sourceSessionId, "board_dispatchable", data);
        } else {
          deps.emitTakodeEvent(sourceSessionId, "board_dispatchable", data);
        }
      } else {
        deps.injectLeaderBoardDispatchableReminder?.(session.id, candidate);
      }
      current.warnedAt = now;
    }
  }
}

export function pruneStalePendingCodexHerdInputs(
  session: SessionLike,
  reason: string,
  deps: Pick<BoardWatchdogDeps, "emitTakodeEvent">,
  helpers: {
    broadcastToBrowsers: (session: SessionLike, message: BrowserIncomingMessage) => void;
    broadcastPendingCodexInputs: (session: SessionLike) => void;
    rebuildQueuedCodexPendingStartBatch: (session: SessionLike) => void;
    persistSession: (session: SessionLike) => void;
  },
): boolean {
  let changed = false;
  const nextInputs: any[] = [];
  const staleSuppressedLinks: CodexAutoPauseRecoveryLink[] = [];
  const supersededSuppressedLinks: CodexAutoPauseRecoveryLink[] = [];

  for (const input of session.pendingCodexInputs) {
    const pruned = pruneStaleBoardStalledHerdBatch(session, input.takodeHerdBatch, { ...deps, ...helpers } as any);
    if (!pruned.changed) {
      nextInputs.push(input);
      continue;
    }

    changed = true;
    if (!pruned.batch || !pruned.content) {
      const target =
        pruned.suppressedReasonCode === "superseded_board_state" ? supersededSuppressedLinks : staleSuppressedLinks;
      target.push(...(input.autoPauseRecoveries ?? []));
      continue;
    }

    input.content = pruned.content;
    if (input.deliveryContent) input.deliveryContent = pruned.content;
    input.takodeHerdBatch = pruned.batch;
    nextInputs.push(input);
  }

  if (!changed) return false;

  session.pendingCodexInputs = nextInputs;
  const terminalAt = Date.now();
  markCodexAutoPauseRecoverySuppressed(session, staleSuppressedLinks, terminalAt, helpers, "stale_board_state");
  markCodexAutoPauseRecoverySuppressed(
    session,
    supersededSuppressedLinks,
    terminalAt,
    helpers,
    "superseded_board_state",
  );
  helpers.broadcastPendingCodexInputs(session);
  helpers.rebuildQueuedCodexPendingStartBatch(session);
  helpers.persistSession(session);
  console.log(`[ws-bridge] Pruned stale queued board watchdog herd input(s) for session ${session.id} (${reason})`);
  return true;
}

export function pruneStaleBoardStalledHerdBatch(
  session: SessionLike,
  batch: TakodeHerdBatchSnapshot | undefined,
  deps: BoardWatchdogDeps,
): {
  batch?: TakodeHerdBatchSnapshot;
  content?: string;
  changed: boolean;
  suppressedReasonCode?: "stale_board_state" | "superseded_board_state";
} {
  if (!batch || batch.events.length === 0) return { batch, changed: false };

  const keptEvents: TakodeEvent[] = [];
  const keptRenderedLines: string[] = [];
  const keptEventKeys: string[] = [];
  let changed = false;
  let suppressedByNewerTurn = false;
  let suppressedByStaleState = false;

  for (let i = 0; i < batch.events.length; i++) {
    const event = batch.events[i];
    const renderedLine = batch.renderedLines[i] ?? "";
    if (isBoardStalledSupersededBySameBatchTurnEnd(session, event, batch.events, deps)) {
      changed = true;
      suppressedByNewerTurn = true;
      continue;
    }
    if (!isLiveBoardWatchdogEvent(session, event, deps)) {
      changed = true;
      suppressedByStaleState = true;
      continue;
    }
    keptEvents.push(event);
    keptRenderedLines.push(renderedLine);
    const eventKey = batch.eventKeys?.[i];
    if (batch.eventKeys) keptEventKeys.push(eventKey ?? "");
  }

  if (!changed) return { batch, changed: false };
  if (keptEvents.length === 0) {
    return {
      changed: true,
      suppressedReasonCode:
        suppressedByStaleState || !suppressedByNewerTurn ? "stale_board_state" : "superseded_board_state",
    };
  }

  return {
    changed: true,
    batch: {
      events: keptEvents,
      renderedLines: keptRenderedLines,
      ...(keptEventKeys.some(Boolean) ? { eventKeys: keptEventKeys } : {}),
    },
    content: formatRenderedHerdEventBatch(keptEvents, keptRenderedLines),
  };
}

function isBoardStalledSupersededBySameBatchTurnEnd(
  session: SessionLike,
  event: TakodeEvent,
  events: TakodeEvent[],
  deps: BoardWatchdogDeps,
): boolean {
  if (event.event !== "board_stalled") return false;
  const affectedSessionIds = getBoardStalledAffectedSessionIds(session, event, deps);
  if (affectedSessionIds.size === 0) return false;
  return events.some(
    (candidate) =>
      candidate.event === "turn_end" && candidate.ts >= event.ts && affectedSessionIds.has(candidate.sessionId),
  );
}

function getBoardStalledAffectedSessionIds(
  session: SessionLike,
  event: TakodeEvent,
  deps: BoardWatchdogDeps,
): Set<string> {
  if (event.event !== "board_stalled") return new Set();
  if (isReviewerBoardStalledEvent(event)) {
    const row = session.board.get(event.data.questId);
    const reviewerSessionId = row ? resolveBoardReviewerSessionId(row.workerNum, deps) : undefined;
    if (reviewerSessionId) return new Set([reviewerSessionId]);
    if (event.data.reason.toLowerCase() === "reviewer missing") return new Set();
  }
  return new Set([event.sessionId]);
}

function isReviewerBoardStalledEvent(event: TakodeEvent): boolean {
  if (event.event !== "board_stalled") return false;
  return event.data.reason.toLowerCase().startsWith("reviewer ");
}

function retireBoardDispatchState(session: SessionLike, questId: string, deps: BoardWatchdogDeps): void {
  const state = session.boardDispatchStates.get(questId);
  if (!state) return;
  if (state.notificationId) deps.markNotificationDone(session.id, state.notificationId, true);
  session.boardDispatchStates.delete(questId);
}

function formatFreeWorkerDispatchableSummary(questId: string, capacity: LeaderWorkerCapacity): string {
  const activeUsage = `${capacity.activeWorkerDemand}/${capacity.limit}`;
  const rawUsage = `${capacity.rawSlotsUsed}/${capacity.limit}`;
  if (capacity.rawSlotsUsed >= capacity.limit) {
    return `${questId} can be dispatched now: active worker-owned board demand is ${activeUsage}; raw worker slots show ${rawUsage} because reclaimable completed/off-board/review-only workers still occupy herd slots.`;
  }
  return `${questId} can be dispatched now: worker slots are available (${rawUsage} used; active worker-owned board demand ${activeUsage}).`;
}

function formatFreeWorkerDispatchableAction(capacity: LeaderWorkerCapacity): string {
  if (capacity.rawSlotsUsed >= capacity.limit) {
    return "Archive or reuse a reclaimable completed/off-board worker, then dispatch it or replace QUEUED with the next active Quest Journey phase.";
  }
  return "Dispatch it now or replace QUEUED with the next active Quest Journey phase.";
}

function getBlockedBoardDeps(session: SessionLike, row: BoardRow, deps: BoardWatchdogDeps): string[] {
  if (!isQueuedBoardRowStatus(row.status)) return [];
  const blocked: string[] = [];
  const workerCapacity = getLeaderWorkerCapacity(session, deps);
  for (const dep of row.waitFor ?? []) {
    switch (getWaitForRefKind(dep)) {
      case "session": {
        const sessionId = deps.resolveSessionId(dep.slice(1));
        if (!sessionId || !deps.isSessionIdle(sessionId)) blocked.push(dep);
        break;
      }
      case "quest": {
        if (isQuestDependencyBlocked(session, dep, deps)) blocked.push(dep);
        break;
      }
      case "free-worker":
        if (workerCapacity.activeWorkerDemand >= workerCapacity.limit) blocked.push(dep);
        break;
      default:
        blocked.push(dep);
        break;
    }
  }
  return blocked;
}

function getMatchingBoardRow(rows: Iterable<BoardRow>, normalizedQuestId: string): BoardRow | undefined {
  for (const row of rows) {
    if (row.questId.toLowerCase() === normalizedQuestId) return row;
  }
  return undefined;
}

function isQuestDependencyBlocked(session: SessionLike, questId: string, deps: BoardWatchdogDeps): boolean {
  const normalizedQuestId = questId.toLowerCase();
  const localRow = getMatchingBoardRow(session.board.values(), normalizedQuestId);
  if (localRow) return isQuestWaitForBlockingState(localRow.status, localRow);
  for (const row of deps.getBoardRowsForQuest?.(questId) ?? []) {
    if (isQuestWaitForBlockingState(row.status, row)) return true;
  }
  return false;
}

function buildQueuedBoardWarning(
  session: SessionLike,
  row: BoardRow,
  deps: BoardWatchdogDeps,
): BoardQueueWarning | null {
  if ((row.status || "").trim() !== "QUEUED") return null;
  const waitFor = row.waitFor ?? [];
  const title = row.title?.trim() || undefined;

  if (waitFor.length === 0) {
    return {
      questId: row.questId,
      title,
      kind: "missing_wait_for",
      summary: `${row.questId} is QUEUED without an explicit wait-for reason.`,
      action: `Set --wait-for q-N, #N, or ${FREE_WORKER_WAIT_FOR_TOKEN}.`,
    };
  }

  const blockedDeps = getBlockedBoardDeps(session, row, deps);
  if (blockedDeps.length > 0) return null;

  const labels = waitFor.map((dep) => formatWaitForRefLabel(dep));
  const workerCapacity = getLeaderWorkerCapacity(session, deps);
  const hasFreeWorkerWait = waitFor.some((dep) => getWaitForRefKind(dep) === "free-worker");
  const summary = hasFreeWorkerWait
    ? formatFreeWorkerDispatchableSummary(row.questId, workerCapacity)
    : `${row.questId} can be dispatched now: wait-for resolved (${labels.join(", ")}).`;
  return {
    questId: row.questId,
    title,
    kind: "dispatchable",
    summary,
    action: hasFreeWorkerWait
      ? formatFreeWorkerDispatchableAction(workerCapacity)
      : "Dispatch it now or replace QUEUED with the next active Quest Journey phase.",
  };
}

function resolveCompletedQuestWorkerSessionId(
  session: SessionLike,
  questId: string,
  deps: BoardWatchdogDeps,
): string | undefined {
  const normalizedQuestId = questId.toLowerCase();
  const localCompletedRow = getMatchingBoardRow(session.completedBoard.values(), normalizedQuestId);
  const localCompletedSessionId = resolveBoardSessionId(localCompletedRow?.worker, localCompletedRow?.workerNum, deps);
  if (localCompletedSessionId) return localCompletedSessionId;

  for (const row of deps.getCompletedBoardRowsForQuest?.(questId) ?? []) {
    const sessionId = resolveBoardSessionId(row.worker, row.workerNum, deps);
    if (sessionId) return sessionId;
  }
  for (const row of deps.getBoardRowsForQuest?.(questId) ?? []) {
    const sessionId = resolveBoardSessionId(row.worker, row.workerNum, deps);
    if (sessionId) return sessionId;
  }
  return undefined;
}

function findBoardDispatchSourceSessionId(
  session: SessionLike,
  row: BoardRow,
  deps: BoardWatchdogDeps,
): string | undefined {
  return (row.waitFor ?? [])
    .map((dep) => {
      const kind = getWaitForRefKind(dep);
      if (kind === "session") return deps.resolveSessionId(dep.slice(1)) ?? undefined;
      if (kind === "quest") return resolveCompletedQuestWorkerSessionId(session, dep, deps);
      return undefined;
    })
    .find((sessionId): sessionId is string => typeof sessionId === "string" && sessionId.length > 0);
}

function buildBoardDispatchableCandidate(
  session: SessionLike,
  row: BoardRow,
  deps: BoardWatchdogDeps,
): BoardDispatchableCandidate | null {
  const warning = buildQueuedBoardWarning(session, row, deps);
  if (!warning || warning.kind !== "dispatchable") return null;
  const waitFor = row.waitFor ?? [];
  if (waitFor.length === 0) return null;
  const hasFreeWorkerWait = waitFor.some((dep) => getWaitForRefKind(dep) === "free-worker");
  const workerCapacity = hasFreeWorkerWait ? getLeaderWorkerCapacity(session, deps) : null;
  const capacitySignature = workerCapacity
    ? `|free-worker-capacity:${workerCapacity.activeWorkerDemand}/${workerCapacity.rawSlotsUsed}/${workerCapacity.limit}`
    : "";

  return {
    signature: `${row.questId}|dispatchable|${waitFor
      .map((dep) => dep.toLowerCase())
      .sort()
      .join(",")}${capacitySignature}`,
    rowUpdatedAt: row.updatedAt,
    questId: row.questId,
    title: row.title?.trim() || undefined,
    summary: warning.summary,
    action: warning.action,
  };
}

function buildBoardStallCandidate(
  session: SessionLike,
  row: BoardRow,
  deps: BoardWatchdogDeps,
  now: number,
): BoardStallCandidate | null {
  const stage = (row.status || "").trim();
  if (!stage || stage === "QUEUED") return null;
  if (getBoardRowWaitForInputIds(row).length > 0) return null;
  if (getBlockedBoardDeps(session, row, deps).length > 0) return null;

  const workerSessionId = resolveBoardSessionId(row.worker, row.workerNum, deps);
  const workerRuntime = getBoardParticipantRuntime(workerSessionId, deps, session);
  const reviewerSessionId = resolveBoardReviewerSessionId(row.workerNum, deps);
  const reviewerRuntime = getBoardParticipantRuntime(reviewerSessionId, deps, session);

  const stalledSinceFrom = (...times: number[]) => Math.max(row.updatedAt, ...times, 0);
  const title = row.title?.trim() || undefined;

  if (isActiveWorkerOwnedBoardRow(row)) {
    if (!workerSessionId || workerRuntime.status === "running") return null;
    // The worker waits for a helper session or another quest, whose result the leader passes on.
    // A stopped helper is flagged whatever the worker itself waits on: a worker that also helps
    // other quests keeps timers and jobs for that work, and none of them passes this result on.
    const workWait = assessWorkRowWaits(
      row,
      { ...deps, isQuestBlocking: (questId) => isQuestDependencyBlocked(session, questId, deps) },
      session,
      now,
    );
    if (workWait === "progressing") return null;
    // Every helper the worker waits on has stopped: its result (or its question) has to reach the worker.
    if (workWait) {
      const helperLabels = workWait.map((helper) => `${helper.ref} ${helper.status}`);
      return {
        signature: `${row.questId}|${stage}|helper:${workWait
          .map((helper) => helper.ref)
          .sort()
          .join(",")}`,
        sourceSessionId: workerSessionId,
        questId: row.questId,
        title,
        stage,
        workerStatus: workerRuntime.status,
        reviewerStatus: reviewerRuntime.status,
        stalledSince: stalledSinceFrom(
          workerRuntime.lastActivityAt,
          ...workWait.map((helper) => helper.lastActivityAt),
        ),
        reason: `worker waiting on ${helperLabels.length > 1 ? "helpers" : "helper"} ${helperLabels.join(", ")}`,
        action: "inspect the helper; pass its result to the worker, or clear the wait (board set --clear-wait-for)",
      };
    }
    if (workerRuntime.hasActiveTimer) return null;
    // An idle worker whose change is in an active landing run resumes on its Landing Queue message.
    if (deps.isLandingActive?.(workerSessionId)) return null;
    // An idle or disconnected worker resumes when its background job's completion notice arrives.
    if (backgroundWaitEndsAt(workerRuntime) > now) return null;
    const leaseWait =
      workerRuntime.status === "missing" ? null : assessLeaseWait(workerSessionId, deps, session, new Set(), now);
    // A queued worker resumes on the Resource Lease promotion message, so its
    // wait is legitimate while the pool's holders are still making progress.
    if (leaseWait === "progressing") return null;
    if (leaseWait) {
      const holderIds = leaseWait.holders.map((holder) => holder.sessionId);
      return {
        signature: `${row.questId}|${stage}|lease:${leaseWait.resourceKey}|${[...holderIds].sort().join(",")}`,
        sourceSessionId: workerSessionId,
        questId: row.questId,
        title,
        stage,
        workerStatus: workerRuntime.status,
        reviewerStatus: reviewerRuntime.status,
        stalledSince: stalledSinceFrom(
          workerRuntime.lastActivityAt,
          ...leaseWait.holders.flatMap((holder) => [holder.lastActivityAt, backgroundWaitEndsAt(holder)]),
        ),
        ...describeStuckLeaseWait(leaseWait, workerSessionId, deps, now),
      };
    }
    // The worker's background jobs have run implausibly long without it resuming.
    if (workerRuntime.backgroundJobs.length > 0) {
      const jobIds = workerRuntime.backgroundJobs.map((job) => job.taskId).sort();
      return {
        signature: `${row.questId}|${stage}|background:${jobIds.join(",")}`,
        sourceSessionId: workerSessionId,
        questId: row.questId,
        title,
        stage,
        workerStatus: workerRuntime.status,
        reviewerStatus: reviewerRuntime.status,
        stalledSince: stalledSinceFrom(workerRuntime.lastActivityAt, backgroundWaitEndsAt(workerRuntime)),
        reason: `worker ${workerRuntime.status} with ${formatOverdueBackgroundJobs(workerRuntime.backgroundJobs)}`,
        action: "inspect worker; check whether its background job is hung, stop it, or resume Work",
      };
    }
    return {
      signature: `${row.questId}|${stage}|${workerRuntime.status}`,
      sourceSessionId: workerSessionId,
      questId: row.questId,
      title,
      stage,
      workerStatus: workerRuntime.status,
      reviewerStatus: reviewerRuntime.status,
      stalledSince: stalledSinceFrom(workerRuntime.lastActivityAt),
      // A worker that lost its connection is reported at once, whatever the leader wrote.
      knownWait:
        workerRuntime.status === "idle" && markedWaitingSince(session, row.questId, workerRuntime.lastActivityAt),
      reason: `worker ${workerRuntime.status}`,
      action:
        stage === "PLANNING"
          ? "inspect worker; approve Alignment or re-dispatch"
          : stage === "WORKING"
            ? "if it rightly waits, record what for (--wait-for) or leave it; otherwise answer blockers or resume Work"
            : stage === "USER_CHECKPOINTING"
              ? "inspect worker; publish checkpoint, notify user, or resume Work after a decision"
              : stage === "MEMORY"
                ? "inspect worker; finish durable-state closure or re-dispatch"
                : "inspect worker; migrate or reconcile this legacy board state",
    };
  }

  return null;
}

function markedWaitingSince(session: SessionLike, questId: string, since: number): boolean {
  const status = session.state?.leaderThreadStatuses?.[questId.toLowerCase()];
  return status?.kind === "waiting" && status.timestamp > since;
}

function resolveBoardSessionId(
  sessionId: string | undefined,
  sessionNum: number | undefined,
  deps: BoardWatchdogDeps,
): string | undefined {
  if (sessionId) return sessionId;
  if (sessionNum === undefined) return undefined;
  const byRef = deps.resolveSessionId(String(sessionNum));
  if (byRef) return byRef;
  return deps.listSessions().find((candidate: any) => candidate.sessionNum === sessionNum && !candidate.archived)
    ?.sessionId;
}

function resolveBoardReviewerSessionId(workerNum: number | undefined, deps: BoardWatchdogDeps): string | undefined {
  if (workerNum === undefined) return undefined;
  return deps.listSessions().find((candidate: any) => candidate.reviewerOf === workerNum && !candidate.archived)
    ?.sessionId;
}

function getLeaderWorkerCapacity(session: SessionLike, deps: BoardWatchdogDeps): LeaderWorkerCapacity {
  const { used, limit } = getBoardWorkerSlotUsage(session.id, deps);
  return { rawSlotsUsed: used, activeWorkerDemand: getActiveWorkerOwnedBoardDemand(session), limit };
}

function getActiveWorkerOwnedBoardDemand(session: SessionLike): number {
  let activeRows = 0;
  for (const row of session.board.values() as Iterable<BoardRow>) {
    if (isActiveWorkerOwnedBoardRow(row)) activeRows += 1;
  }
  return activeRows;
}

function isActiveWorkerOwnedBoardRow(row: BoardRow): boolean {
  const stage = (row.status || "").trim().toUpperCase();
  return WORKER_OWNED_BOARD_STAGES.has(stage);
}

function isLiveBoardWatchdogEvent(session: SessionLike, event: TakodeEvent, deps: BoardWatchdogDeps): boolean {
  if (event.event !== "board_stalled" && event.event !== "board_dispatchable") return true;
  const row = session.board.get(event.data.questId);
  if (!row) return false;
  if (event.event === "board_stalled") {
    if (event.data.stage && row.status !== event.data.stage) return false;
    if (!event.data.signature) return true;
    return getBoardStallSignature(session, event.data.questId, deps) === event.data.signature;
  }
  if (typeof event.data.rowUpdatedAt === "number" && row.updatedAt !== event.data.rowUpdatedAt) return false;
  if (!event.data.signature) return true;
  return buildBoardDispatchableCandidate(session, row, deps)?.signature === event.data.signature;
}
