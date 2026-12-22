import type { LeaderActivePhaseSummarySegment } from "./leader-active-phase-summary.js";
import { LEADER_OPEN_THREAD_TABS_VERSION } from "./leader-open-thread-tabs.js";
import type { QuestJourneyDurationSummary, QuestJourneyLifecycleMode, QuestJourneyPhaseId } from "./quest-journey.js";
import { THREAD_STATUS_MESSAGE_ID_HASH_LENGTH, type LeaderThreadStatus } from "./thread-status-marker.js";
import {
  isBoundedNullableString,
  isBoundedString,
  isNonNegativeInteger,
  isNonNegativeNumber,
  jsonUtf8ByteLength,
} from "./synced-projection-codec.js";
import { isYourTurnMarks, yourTurnMarksEqual, type YourTurnMark } from "./your-turn.js";
import { attentionTriageMapsEqual, isAttentionTriageMap, type AttentionTriage } from "./attention-triage.js";
import { isReminderOnlyThreadKey } from "./thread-monitoring.js";
import {
  arraysEqual,
  reconcileArray,
  reconcileKeyedArray,
  reconcileRecord,
  reuseIfEqual,
} from "./stable-reconciliation.js";

export const LEADER_THREAD_TABS_PROJECTION = "leader-thread-tabs" as const;
/**
 * Room for 50 threads with everything their rows show. Busy leaders came to 57 to 66 KB once labels and
 * marks had joined the tabs (Dec 22), and with every label and mark in use one can reach about 105 KB.
 * Compressed on the wire that is about a fifth. A value over the limit sheds parts, which the server logs.
 */
export const LEADER_THREAD_TABS_PROJECTION_MAX_VALUE_BYTES = 128 * 1024;
export const LEADER_THREAD_TABS_PROJECTION_MAX_TABS = 50;
export const LEADER_THREAD_TABS_PROJECTION_MAX_STATUSES = LEADER_THREAD_TABS_PROJECTION_MAX_TABS + 1;
export const LEADER_THREAD_TABS_PROJECTION_MAX_ACTIVE_PHASE_SEGMENTS = 16;
export const LEADER_THREAD_TABS_PROJECTION_MAX_THREAD_KEY_LENGTH = 80;
export const LEADER_THREAD_TABS_PROJECTION_MAX_TITLE_LENGTH = 160;
export const LEADER_THREAD_TABS_PROJECTION_MAX_STATUS_LENGTH = 80;
export const LEADER_THREAD_TABS_PROJECTION_MAX_STATUS_SUMMARY_LENGTH = 200;
export const LEADER_THREAD_TABS_PROJECTION_MAX_MESSAGE_ID_LENGTH = 200;
export const LEADER_THREAD_TABS_DURATION_SUMMARY_OMITTED = 0 as const;

export interface LeaderThreadTabsProjectionTabState {
  version: typeof LEADER_OPEN_THREAD_TABS_VERSION;
}

export interface LeaderThreadTabsProjectionAttention {
  needsInput: boolean;
  mutedNeedsInput: boolean;
  reviewUnread: boolean;
  updatedAt: number;
  /** Latest time a prompt or result for this thread appeared or was answered, read or dismissed. */
  changedAt: number;
  /** What the newest unread result is, such as "Answer in q-12 | ..."; absent when nothing is unread. */
  reviewSummary?: string;
}

export interface LeaderThreadTabsProjectionJourney {
  mode: QuestJourneyLifecycleMode | null;
  phaseIds: readonly QuestJourneyPhaseId[];
  currentPhaseId: string | null;
  activePhaseIndex: number | null;
  phaseCount: number;
  /** Compact authoritative timing evidence; null means unavailable and 0 means wire-budget compaction. */
  durationSummary: QuestJourneyDurationSummary | null | typeof LEADER_THREAD_TABS_DURATION_SUMMARY_OMITTED;
}

/**
 * Whose work board holds a quest tab, relative to the leader viewing it:
 * "own" when this leader's board or completed board holds the quest,
 * "other-leader" when only another leader's board does (for example after a
 * leader-to-leader handoff), and "off-board" when no leader's board holds it.
 * Null for threads that are not quests.
 */
export type LeaderThreadTabsProjectionOwnership = "own" | "other-leader" | "off-board";

export interface LeaderThreadTabsProjectionTab {
  threadKey: string;
  questId: string | null;
  /** Best bounded server-local title input. Canonical Quest title hydration remains a separate authority. */
  title: string | null;
  boardStatus: string | null;
  journey: LeaderThreadTabsProjectionJourney | null;
  /** Leader session that owns the current visual board row, not necessarily this projected thread. */
  sourceLeaderSessionId: string | null;
  /** Creation identity of the current visual board row, used to fence historical Journey detail. */
  sourceRowCreatedAt: number | null;
  /** Worker assigned by the current visual board row. */
  workerSessionId: string | null;
  workerSessionNum: number | null;
  /** Lifecycle flags describe this leader's own work, so tabs led elsewhere are never active or scheduled. */
  ownership: LeaderThreadTabsProjectionOwnership | null;
  active: boolean;
  queued: boolean;
  proposed: boolean;
  /** True only when the current queued/proposed run has never entered active execution. */
  neverStartedScheduled: boolean;
  completed: boolean;
  canClose: boolean;
  attention: LeaderThreadTabsProjectionAttention;
  updatedAt: number;
  /**
   * Orders the tab inside its status group (prompt, unread result, in progress, finished): the
   * latest of its attention change, its board row's creation, its completion, the user's last
   * message in the tab and the leader's last answer to the user shown in it.
   */
  groupChangedAt: number;
  /**
   * Set for a side quest: a quest filed from one of this leader's requests that is still
   * answered where it was asked. The thread that owns that request ("main" or a quest ID).
   */
  sideQuestOf?: string;
}

export interface LeaderThreadTabsProjectionValue {
  currentQuestStateVersion: 1;
  /** Null means no durable tab state exists yet; derived visual candidates may still populate tabs. */
  tabState: LeaderThreadTabsProjectionTabState | null;
  tabs: LeaderThreadTabsProjectionTab[];
  mainAttention: LeaderThreadTabsProjectionAttention;
  threadStatuses: Record<string, LeaderThreadStatus>;
  activePhaseSummary: LeaderActivePhaseSummarySegment[];
  /**
   * The leader's running quests on its board (`isRunningBoardRow`: in a Journey phase, not queued,
   * proposed or at a User Checkpoint), for running counts outside its tabs (the sessions panel's
   * Topics mode). Absent from older servers.
   */
  runningQuestIds?: string[];
  /**
   * The phase dots of the leader's Overview button, `questId:phaseId` each in board order
   * (`activePhaseDotKeys`). Here so that a quest changing phase redraws the leader's navigation once,
   * with the rest of this projection, rather than again when the board detail arrives.
   */
  activePhaseDots?: string[];
  /** "Remind me later" wake times by thread key ("main" or a quest ID), including closed tabs. */
  threadReminders?: Record<string, LeaderThreadReminderProjection>;
  /**
   * When the user last dealt with each thread (`threadUserInteractionTimes` on the server: their own
   * messages there and the results and questions they read or dismissed), by thread key: `main`, the
   * tabs' threads, and the leader's other most recent ones. The sessions panel's Threads view lists
   * threads in this order.
   */
  userInteractionAt?: Record<string, number>;
  /** Threads whose next step is the user's ("Your turn", set by the assistant), by thread key; snoozed ones too. */
  yourTurn?: Record<string, YourTurnMark>;
  /**
   * The assistant's labels and the user's Not now on what waits on the user, by ref: a question's
   * notification ID or a thread's key (`shared/attention-triage.ts`). For the assistant order.
   */
  triage?: Record<string, AttentionTriage>;
}

/** The most entries `userInteractionAt` holds. */
export const LEADER_THREAD_TABS_PROJECTION_MAX_INTERACTIONS = 2 * LEADER_THREAD_TABS_PROJECTION_MAX_TABS + 1;

function isUserInteractionTimes(value: unknown): value is Record<string, number> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return (
    entries.length <= LEADER_THREAD_TABS_PROJECTION_MAX_INTERACTIONS &&
    entries.every(
      ([key, at]) =>
        isBoundedString(key, LEADER_THREAD_TABS_PROJECTION_MAX_THREAD_KEY_LENGTH) &&
        key === key.trim().toLowerCase() &&
        isNonNegativeNumber(at),
    )
  );
}

function numberRecordsEqual(left: Record<string, number> | undefined, right: Record<string, number> | undefined) {
  const leftKeys = Object.keys(left ?? {});
  if (leftKeys.length !== Object.keys(right ?? {}).length) return false;
  return leftKeys.every((key) => right?.[key] === left![key]);
}

export interface LeaderThreadReminderProjection {
  remindAt: number;
  /** The message the reminder was set from, if any. */
  messageId?: string;
}

function isThreadReminders(value: unknown): value is Record<string, LeaderThreadReminderProjection> {
  if (!value || typeof value !== "object") return false;
  const entries = Object.entries(value);
  return (
    entries.length <= LEADER_THREAD_TABS_PROJECTION_MAX_STATUSES &&
    entries.every(
      ([key, reminder]) =>
        (isReminderOnlyThreadKey(key) || /^q-\d+$/.test(key)) &&
        !!reminder &&
        typeof reminder === "object" &&
        isNonNegativeNumber((reminder as LeaderThreadReminderProjection).remindAt) &&
        ((reminder as LeaderThreadReminderProjection).messageId === undefined ||
          isBoundedString(
            (reminder as LeaderThreadReminderProjection).messageId,
            LEADER_THREAD_TABS_PROJECTION_MAX_MESSAGE_ID_LENGTH,
          )),
    )
  );
}

function normalizedThreadKey(value: unknown): value is string {
  return (
    isBoundedString(value, LEADER_THREAD_TABS_PROJECTION_MAX_THREAD_KEY_LENGTH) &&
    value.length > 0 &&
    value === value.trim().toLowerCase() &&
    value !== "main" &&
    value !== "all"
  );
}

function isAttention(value: unknown): value is LeaderThreadTabsProjectionAttention {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<LeaderThreadTabsProjectionAttention>;
  return (
    typeof candidate.needsInput === "boolean" &&
    typeof candidate.mutedNeedsInput === "boolean" &&
    typeof candidate.reviewUnread === "boolean" &&
    isNonNegativeNumber(candidate.updatedAt) &&
    isNonNegativeNumber(candidate.changedAt) &&
    (candidate.reviewSummary === undefined ||
      isBoundedString(candidate.reviewSummary, LEADER_THREAD_TABS_PROJECTION_MAX_STATUS_SUMMARY_LENGTH))
  );
}

function isDurationSummary(
  value: unknown,
  phaseCount: number,
  activePhaseIndex: number | null | undefined,
): value is QuestJourneyDurationSummary {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Partial<QuestJourneyDurationSummary>;
  if (
    Object.keys(value).length !== 2 ||
    !Object.hasOwn(candidate, "phaseDurationsMs") ||
    !Object.hasOwn(candidate, "activePhaseStartedAt") ||
    !Array.isArray(candidate.phaseDurationsMs) ||
    candidate.phaseDurationsMs.length > phaseCount ||
    candidate.phaseDurationsMs.some((durationMs) => durationMs !== null && !isNonNegativeNumber(durationMs)) ||
    candidate.phaseDurationsMs.at(-1) === null ||
    (candidate.activePhaseStartedAt !== null &&
      (!isNonNegativeNumber(candidate.activePhaseStartedAt) || candidate.activePhaseStartedAt <= 0))
  ) {
    return false;
  }
  if (candidate.activePhaseStartedAt === null) return true;
  return (
    activePhaseIndex !== null &&
    activePhaseIndex !== undefined &&
    activePhaseIndex < phaseCount &&
    candidate.phaseDurationsMs[activePhaseIndex] == null
  );
}

function isJourney(value: unknown): value is LeaderThreadTabsProjectionJourney {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<LeaderThreadTabsProjectionJourney>;
  const phaseIds = candidate.phaseIds;
  return (
    Array.isArray(phaseIds) &&
    phaseIds.length <= 100 &&
    phaseIds.every((phaseId) => isBoundedString(phaseId, LEADER_THREAD_TABS_PROJECTION_MAX_STATUS_LENGTH)) &&
    (candidate.mode === null || candidate.mode === "active" || candidate.mode === "proposed") &&
    isBoundedNullableString(candidate.currentPhaseId, LEADER_THREAD_TABS_PROJECTION_MAX_STATUS_LENGTH) &&
    (candidate.activePhaseIndex === null || isNonNegativeInteger(candidate.activePhaseIndex)) &&
    isNonNegativeInteger(candidate.phaseCount) &&
    candidate.phaseCount <= 100 &&
    phaseIds.length === candidate.phaseCount &&
    (candidate.activePhaseIndex === null || candidate.activePhaseIndex < candidate.phaseCount) &&
    Object.hasOwn(candidate, "durationSummary") &&
    (candidate.durationSummary === null ||
      candidate.durationSummary === LEADER_THREAD_TABS_DURATION_SUMMARY_OMITTED ||
      isDurationSummary(candidate.durationSummary, candidate.phaseCount, candidate.activePhaseIndex))
  );
}

function isTabState(value: unknown): value is LeaderThreadTabsProjectionTabState {
  if (!value || typeof value !== "object") return false;
  return (value as Partial<LeaderThreadTabsProjectionTabState>).version === LEADER_OPEN_THREAD_TABS_VERSION;
}

function isTab(value: unknown): value is LeaderThreadTabsProjectionTab {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<LeaderThreadTabsProjectionTab>;
  return (
    normalizedThreadKey(candidate.threadKey) &&
    isBoundedNullableString(candidate.questId, LEADER_THREAD_TABS_PROJECTION_MAX_THREAD_KEY_LENGTH) &&
    isBoundedNullableString(candidate.title, LEADER_THREAD_TABS_PROJECTION_MAX_TITLE_LENGTH) &&
    isBoundedNullableString(candidate.boardStatus, LEADER_THREAD_TABS_PROJECTION_MAX_STATUS_LENGTH) &&
    (candidate.journey === null || isJourney(candidate.journey)) &&
    Object.hasOwn(candidate, "sourceLeaderSessionId") &&
    isBoundedNullableString(candidate.sourceLeaderSessionId, LEADER_THREAD_TABS_PROJECTION_MAX_THREAD_KEY_LENGTH) &&
    Object.hasOwn(candidate, "sourceRowCreatedAt") &&
    (candidate.sourceRowCreatedAt === null || isNonNegativeNumber(candidate.sourceRowCreatedAt)) &&
    Object.hasOwn(candidate, "workerSessionId") &&
    isBoundedNullableString(candidate.workerSessionId, LEADER_THREAD_TABS_PROJECTION_MAX_THREAD_KEY_LENGTH) &&
    Object.hasOwn(candidate, "workerSessionNum") &&
    (candidate.workerSessionNum === null || isNonNegativeInteger(candidate.workerSessionNum)) &&
    (candidate.ownership === null ||
      candidate.ownership === "own" ||
      candidate.ownership === "other-leader" ||
      candidate.ownership === "off-board") &&
    typeof candidate.active === "boolean" &&
    typeof candidate.queued === "boolean" &&
    typeof candidate.proposed === "boolean" &&
    typeof candidate.neverStartedScheduled === "boolean" &&
    typeof candidate.completed === "boolean" &&
    Number(candidate.active) + Number(candidate.queued) + Number(candidate.proposed) + Number(candidate.completed) <=
      1 &&
    typeof candidate.canClose === "boolean" &&
    isAttention(candidate.attention) &&
    isNonNegativeNumber(candidate.updatedAt) &&
    isNonNegativeNumber(candidate.groupChangedAt) &&
    (candidate.sideQuestOf === undefined ||
      isBoundedString(candidate.sideQuestOf, LEADER_THREAD_TABS_PROJECTION_MAX_THREAD_KEY_LENGTH))
  );
}

function isThreadStatus(value: unknown, key: string): value is LeaderThreadStatus {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<LeaderThreadStatus>;
  return (
    (candidate.kind === "waiting" || candidate.kind === "ready") &&
    candidate.label === (candidate.kind === "waiting" ? "Thread Waiting" : "Thread Ready") &&
    candidate.threadKey === key &&
    isBoundedString(candidate.threadKey, LEADER_THREAD_TABS_PROJECTION_MAX_THREAD_KEY_LENGTH) &&
    (candidate.questId === undefined ||
      isBoundedString(candidate.questId, LEADER_THREAD_TABS_PROJECTION_MAX_THREAD_KEY_LENGTH)) &&
    isBoundedString(candidate.summary, LEADER_THREAD_TABS_PROJECTION_MAX_STATUS_SUMMARY_LENGTH) &&
    isBoundedString(candidate.messageId, LEADER_THREAD_TABS_PROJECTION_MAX_MESSAGE_ID_LENGTH) &&
    (candidate.messageIdHash === undefined ||
      (isBoundedString(candidate.messageIdHash, THREAD_STATUS_MESSAGE_ID_HASH_LENGTH) &&
        candidate.messageIdHash.length === THREAD_STATUS_MESSAGE_ID_HASH_LENGTH &&
        /^[0-9a-f]+$/.test(candidate.messageIdHash))) &&
    isNonNegativeNumber(candidate.timestamp) &&
    isNonNegativeNumber(candidate.updatedAt)
  );
}

function isActivePhaseSummary(value: unknown): value is LeaderActivePhaseSummarySegment[] {
  if (!Array.isArray(value) || value.length > LEADER_THREAD_TABS_PROJECTION_MAX_ACTIVE_PHASE_SEGMENTS) return false;
  return value.every((segment) => {
    if (!segment || typeof segment !== "object") return false;
    const candidate = segment as Partial<LeaderActivePhaseSummarySegment>;
    return (
      isBoundedString(candidate.label, LEADER_THREAD_TABS_PROJECTION_MAX_STATUS_LENGTH) &&
      isNonNegativeInteger(candidate.count) &&
      candidate.count > 0 &&
      (candidate.tone === "phase" || candidate.tone === "status" || candidate.tone === "unknown") &&
      (candidate.color === undefined ||
        isBoundedString(candidate.color, LEADER_THREAD_TABS_PROJECTION_MAX_STATUS_LENGTH)) &&
      (candidate.colorName === undefined ||
        isBoundedString(candidate.colorName, LEADER_THREAD_TABS_PROJECTION_MAX_STATUS_LENGTH))
    );
  });
}

export function isLeaderThreadTabsProjectionValue(value: unknown): value is LeaderThreadTabsProjectionValue {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<LeaderThreadTabsProjectionValue>;
  if (candidate.currentQuestStateVersion !== 1) return false;
  if (candidate.tabState !== null && !isTabState(candidate.tabState)) return false;
  if (!Array.isArray(candidate.tabs) || candidate.tabs.length > LEADER_THREAD_TABS_PROJECTION_MAX_TABS) return false;
  if (!candidate.tabs.every(isTab)) return false;
  if (!isAttention(candidate.mainAttention)) return false;
  if (!candidate.threadStatuses || typeof candidate.threadStatuses !== "object") return false;
  const statusEntries = Object.entries(candidate.threadStatuses);
  if (statusEntries.length > LEADER_THREAD_TABS_PROJECTION_MAX_STATUSES) return false;
  if (
    statusEntries.some(
      ([key, status]) =>
        !isBoundedString(key, LEADER_THREAD_TABS_PROJECTION_MAX_THREAD_KEY_LENGTH) ||
        key !== key.trim().toLowerCase() ||
        (key !== "main" && !/^q-\d+$/.test(key)) ||
        !isThreadStatus(status, key),
    )
  ) {
    return false;
  }
  if (!isActivePhaseSummary(candidate.activePhaseSummary)) return false;
  if (
    candidate.runningQuestIds !== undefined &&
    (!Array.isArray(candidate.runningQuestIds) ||
      candidate.runningQuestIds.length > LEADER_THREAD_TABS_PROJECTION_MAX_TABS ||
      candidate.runningQuestIds.some((questId) => typeof questId !== "string" || !/^q-\d+$/.test(questId)))
  ) {
    return false;
  }
  if (
    candidate.activePhaseDots !== undefined &&
    (!Array.isArray(candidate.activePhaseDots) ||
      candidate.activePhaseDots.length > LEADER_THREAD_TABS_PROJECTION_MAX_TABS ||
      candidate.activePhaseDots.some((key) => typeof key !== "string" || !/^q-\d+:[a-z-]+$/.test(key)))
  ) {
    return false;
  }
  if (candidate.threadReminders !== undefined && !isThreadReminders(candidate.threadReminders)) return false;
  if (candidate.userInteractionAt !== undefined && !isUserInteractionTimes(candidate.userInteractionAt)) return false;
  if (candidate.yourTurn !== undefined && !isYourTurnMarks(candidate.yourTurn)) return false;
  if (candidate.triage !== undefined && !isAttentionTriageMap(candidate.triage)) return false;

  const tabKeys = candidate.tabs.map((tab) => tab.threadKey);
  if (new Set(tabKeys).size !== tabKeys.length) return false;
  const serializedBytes = jsonUtf8ByteLength(candidate);
  return serializedBytes !== null && serializedBytes <= LEADER_THREAD_TABS_PROJECTION_MAX_VALUE_BYTES;
}

/** Compact keyed live-update fields; terse keys keep narrow deltas below the retained control. */
type LeaderThreadStatusPatch = Partial<LeaderThreadStatus> & {
  questId?: string | null;
  messageIdHash?: string | null;
};

export interface LeaderThreadTabsProjectionPatch {
  d?: LeaderThreadTabsProjectionTabState | null;
  t?: Record<string, LeaderThreadTabsProjectionTab | null>;
  o?: string[];
  a?: LeaderThreadTabsProjectionAttention;
  s?: Record<string, LeaderThreadStatusPatch | null>;
  p?: LeaderActivePhaseSummarySegment[];
  /** The whole reminder map when it changed (small: at most one entry per thread). */
  r?: Record<string, LeaderThreadReminderProjection>;
  /** The whole list of quests in motion when it changed. */
  q?: string[];
  /** The whole list of phase dots when it changed. */
  b?: string[];
  /** The whole map of user interaction times when it changed. */
  u?: Record<string, number>;
  /** The whole map of Your turn marks when it changed (small: at most one per thread). */
  m?: Record<string, YourTurnMark>;
  /** The whole map of labels and Not now when it changed (bounded by `ATTENTION_TRIAGE_MAX_ITEMS`). */
  g?: Record<string, AttentionTriage>;
}

const STATUS_FIELDS = new Set([
  "kind",
  "label",
  "threadKey",
  "questId",
  "summary",
  "messageId",
  "messageIdHash",
  "timestamp",
  "updatedAt",
]);

function statusDelta(previous: LeaderThreadStatus | undefined, next: LeaderThreadStatus): LeaderThreadStatusPatch {
  if (!previous) return next;
  const delta: LeaderThreadStatusPatch = {};
  for (const key of STATUS_FIELDS as Set<keyof LeaderThreadStatus>) {
    if (previous[key] !== next[key]) (delta as Record<string, unknown>)[key] = next[key] ?? null;
  }
  return delta;
}

export function createLeaderThreadTabsProjectionPatch(
  previous: LeaderThreadTabsProjectionValue,
  next: LeaderThreadTabsProjectionValue,
): LeaderThreadTabsProjectionPatch | undefined {
  const patch: LeaderThreadTabsProjectionPatch = {};
  if (!tabStateEqual(previous.tabState, next.tabState)) patch.d = next.tabState;
  const previousTabs = new Map(previous.tabs.map((tab) => [tab.threadKey, tab]));
  const nextTabs = new Map(next.tabs.map((tab) => [tab.threadKey, tab]));
  const tabs: Record<string, LeaderThreadTabsProjectionTab | null> = {};
  for (const tab of previous.tabs) if (!nextTabs.has(tab.threadKey)) tabs[tab.threadKey] = null;
  for (const tab of next.tabs) {
    const prior = previousTabs.get(tab.threadKey);
    if (!prior || !leaderThreadTabsProjectionTabEqual(prior, tab)) tabs[tab.threadKey] = tab;
  }
  if (Object.keys(tabs).length) patch.t = tabs;
  const order = next.tabs.map((tab) => tab.threadKey);
  if (!arraysEqual(previous.tabs, next.tabs, (left, right) => left.threadKey === right.threadKey)) patch.o = order;
  if (!leaderThreadTabsProjectionAttentionEqual(previous.mainAttention, next.mainAttention))
    patch.a = next.mainAttention;
  const statuses: Record<string, LeaderThreadStatusPatch | null> = {};
  for (const key of new Set([...Object.keys(previous.threadStatuses), ...Object.keys(next.threadStatuses)])) {
    const prior = previous.threadStatuses[key];
    const current = next.threadStatuses[key];
    if (!current) statuses[key] = null;
    else if (!prior || !shallowEqual(prior, current)) statuses[key] = statusDelta(prior, current);
  }
  if (Object.keys(statuses).length) patch.s = statuses;
  if (!arraysEqual(previous.activePhaseSummary, next.activePhaseSummary, shallowEqual)) {
    patch.p = next.activePhaseSummary;
  }
  if (!threadRemindersEqual(previous.threadReminders, next.threadReminders)) patch.r = next.threadReminders ?? {};
  if (!arraysEqual(previous.runningQuestIds ?? [], next.runningQuestIds ?? [], (left, right) => left === right)) {
    patch.q = next.runningQuestIds ?? [];
  }
  if (!arraysEqual(previous.activePhaseDots ?? [], next.activePhaseDots ?? [], (left, right) => left === right)) {
    patch.b = next.activePhaseDots ?? [];
  }
  if (!numberRecordsEqual(previous.userInteractionAt, next.userInteractionAt)) patch.u = next.userInteractionAt ?? {};
  if (!yourTurnMarksEqual(previous.yourTurn, next.yourTurn)) patch.m = next.yourTurn ?? {};
  if (!attentionTriageMapsEqual(previous.triage, next.triage)) patch.g = next.triage ?? {};
  const patchBytes = jsonUtf8ByteLength(patch);
  const valueBytes = jsonUtf8ByteLength(next);
  return Object.keys(patch).length && patchBytes !== null && valueBytes !== null && patchBytes < valueBytes
    ? patch
    : undefined;
}

export function applyLeaderThreadTabsProjectionPatch(
  previous: LeaderThreadTabsProjectionValue,
  input: unknown,
): LeaderThreadTabsProjectionValue | undefined {
  if (
    !isLeaderThreadTabsProjectionValue(previous) ||
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    (jsonUtf8ByteLength(input) ?? Infinity) > LEADER_THREAD_TABS_PROJECTION_MAX_VALUE_BYTES
  ) {
    return undefined;
  }
  const patch = input as LeaderThreadTabsProjectionPatch;
  const keys = Object.keys(patch);
  if (!keys.length || keys.some((key) => key.length !== 1 || !"dtoasprqbumg".includes(key))) return undefined;

  const tabMap = new Map(previous.tabs.map((tab) => [tab.threadKey, tab]));
  if (patch.t !== undefined) {
    if (!patch.t || typeof patch.t !== "object" || Array.isArray(patch.t)) return undefined;
    for (const [key, tab] of Object.entries(patch.t)) tab === null ? tabMap.delete(key) : tabMap.set(key, tab);
  }
  let tabs = [...tabMap.values()];
  if (patch.o !== undefined) {
    if (!Array.isArray(patch.o) || patch.o.length !== tabs.length || patch.o.some((key) => !tabMap.has(key))) {
      return undefined;
    }
    tabs = patch.o.map((key) => tabMap.get(key)!);
  }

  const threadStatuses = { ...previous.threadStatuses };
  if (patch.s !== undefined) {
    if (!patch.s || typeof patch.s !== "object" || Array.isArray(patch.s)) return undefined;
    for (const [key, delta] of Object.entries(patch.s)) {
      if (delta === null) {
        delete threadStatuses[key];
      } else {
        if (Object.keys(delta).some((field) => !STATUS_FIELDS.has(field))) return undefined;
        const status = { ...(threadStatuses[key] ?? {}), ...delta } as LeaderThreadStatus & Record<string, unknown>;
        if (delta.questId === null) delete status.questId;
        if (delta.messageIdHash === null) delete status.messageIdHash;
        threadStatuses[key] = status;
      }
    }
  }

  const next: LeaderThreadTabsProjectionValue = {
    ...previous,
    ...(Object.hasOwn(patch, "d") ? { tabState: patch.d! } : {}),
    ...(patch.a !== undefined ? { mainAttention: patch.a } : {}),
    ...(patch.p !== undefined ? { activePhaseSummary: patch.p } : {}),
    ...(patch.r !== undefined ? { threadReminders: patch.r } : {}),
    ...(patch.q !== undefined ? { runningQuestIds: patch.q } : {}),
    ...(patch.b !== undefined ? { activePhaseDots: patch.b } : {}),
    ...(patch.u !== undefined ? { userInteractionAt: patch.u } : {}),
    ...(patch.m !== undefined ? { yourTurn: patch.m } : {}),
    ...(patch.g !== undefined ? { triage: patch.g } : {}),
    tabs,
    threadStatuses,
  };
  return isLeaderThreadTabsProjectionValue(next) ? reconcileLeaderThreadTabsProjectionValue(previous, next) : undefined;
}

export function leaderThreadTabsProjectionAttentionEqual(
  left: LeaderThreadTabsProjectionAttention,
  right: LeaderThreadTabsProjectionAttention,
): boolean {
  return shallowEqual(left, right);
}

export function leaderThreadTabsProjectionTabEqual(
  left: LeaderThreadTabsProjectionTab,
  right: LeaderThreadTabsProjectionTab,
): boolean {
  return (
    shallowEqual(left, right, ["journey", "attention"]) &&
    journeyEqual(left.journey, right.journey) &&
    leaderThreadTabsProjectionAttentionEqual(left.attention, right.attention)
  );
}

export function leaderThreadTabsProjectionEqual(
  left: LeaderThreadTabsProjectionValue,
  right: LeaderThreadTabsProjectionValue,
): boolean {
  return reconcileLeaderThreadTabsProjectionValue(left, right) === left;
}

/** Preserve stable slices and per-tab/status identities when only part of the projection changes. */
export function reconcileLeaderThreadTabsProjectionValue(
  previous: LeaderThreadTabsProjectionValue | undefined,
  next: LeaderThreadTabsProjectionValue,
): LeaderThreadTabsProjectionValue {
  if (!previous) return next;
  const tabState = reuseIfEqual(previous.tabState, next.tabState, tabStateEqual);
  const tabs = reconcileKeyedArray(
    previous.tabs,
    next.tabs,
    (tab) => tab.threadKey,
    leaderThreadTabsProjectionTabEqual,
  );
  const mainAttention = reuseIfEqual(
    previous.mainAttention,
    next.mainAttention,
    leaderThreadTabsProjectionAttentionEqual,
  );
  const threadStatuses = reconcileRecord(previous.threadStatuses, next.threadStatuses, shallowEqual);
  const activePhaseSummary = reconcileArray(previous.activePhaseSummary, next.activePhaseSummary, shallowEqual);
  const threadReminders = threadRemindersEqual(previous.threadReminders, next.threadReminders)
    ? previous.threadReminders
    : next.threadReminders;
  const runningQuestIds =
    previous.runningQuestIds &&
    next.runningQuestIds &&
    arraysEqual(previous.runningQuestIds, next.runningQuestIds, (left, right) => left === right)
      ? previous.runningQuestIds
      : next.runningQuestIds;
  const activePhaseDots =
    previous.activePhaseDots &&
    next.activePhaseDots &&
    arraysEqual(previous.activePhaseDots, next.activePhaseDots, (left, right) => left === right)
      ? previous.activePhaseDots
      : next.activePhaseDots;
  const userInteractionAt = numberRecordsEqual(previous.userInteractionAt, next.userInteractionAt)
    ? previous.userInteractionAt
    : next.userInteractionAt;
  const yourTurn = yourTurnMarksEqual(previous.yourTurn, next.yourTurn) ? previous.yourTurn : next.yourTurn;
  const triage = attentionTriageMapsEqual(previous.triage, next.triage) ? previous.triage : next.triage;
  if (
    tabState === previous.tabState &&
    tabs === previous.tabs &&
    mainAttention === previous.mainAttention &&
    threadStatuses === previous.threadStatuses &&
    activePhaseSummary === previous.activePhaseSummary &&
    threadReminders === previous.threadReminders &&
    runningQuestIds === previous.runningQuestIds &&
    activePhaseDots === previous.activePhaseDots &&
    userInteractionAt === previous.userInteractionAt &&
    yourTurn === previous.yourTurn &&
    triage === previous.triage
  ) {
    return previous;
  }
  return {
    currentQuestStateVersion: 1,
    tabState,
    tabs,
    mainAttention,
    threadStatuses,
    activePhaseSummary,
    ...(runningQuestIds ? { runningQuestIds } : {}),
    ...(activePhaseDots ? { activePhaseDots } : {}),
    ...(threadReminders ? { threadReminders } : {}),
    ...(userInteractionAt ? { userInteractionAt } : {}),
    ...(yourTurn ? { yourTurn } : {}),
    ...(triage ? { triage } : {}),
  };
}

function threadRemindersEqual(
  left: Record<string, LeaderThreadReminderProjection> | undefined,
  right: Record<string, LeaderThreadReminderProjection> | undefined,
): boolean {
  const leftKeys = Object.keys(left ?? {});
  if (leftKeys.length !== Object.keys(right ?? {}).length) return false;
  return leftKeys.every((key) => !!right?.[key] && shallowEqual(left![key]!, right[key]!));
}

function durationSummaryEqual(
  left: LeaderThreadTabsProjectionJourney["durationSummary"],
  right: LeaderThreadTabsProjectionJourney["durationSummary"],
): boolean {
  if (
    left === null ||
    right === null ||
    left === LEADER_THREAD_TABS_DURATION_SUMMARY_OMITTED ||
    right === LEADER_THREAD_TABS_DURATION_SUMMARY_OMITTED
  ) {
    return left === right;
  }
  return (
    left.activePhaseStartedAt === right.activePhaseStartedAt &&
    arraysEqual(left.phaseDurationsMs, right.phaseDurationsMs, (a, b) => a === b)
  );
}

function journeyEqual(
  left: LeaderThreadTabsProjectionJourney | null,
  right: LeaderThreadTabsProjectionJourney | null,
): boolean {
  if (!left || !right) return left === right;
  return (
    shallowEqual(left, right, ["phaseIds", "durationSummary"]) &&
    arraysEqual(left.phaseIds, right.phaseIds, (a, b) => a === b) &&
    durationSummaryEqual(left.durationSummary, right.durationSummary)
  );
}

function tabStateEqual(
  left: LeaderThreadTabsProjectionTabState | null,
  right: LeaderThreadTabsProjectionTabState | null,
): boolean {
  if (!left || !right) return left === right;
  return left.version === right.version;
}

function shallowEqual<T extends object>(left: T, right: T, ignored: readonly string[] = []): boolean {
  const leftKeys = Object.keys(left).filter((key) => !ignored.includes(key));
  const rightKeys = Object.keys(right).filter((key) => !ignored.includes(key));
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every((key) => (left as Record<string, unknown>)[key] === (right as Record<string, unknown>)[key])
  );
}
