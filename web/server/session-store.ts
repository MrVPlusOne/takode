import { markdownWithVisualFallbacks } from "../shared/visual-block.js";
import {
  captureJson,
  estimateJsonBytes,
  HISTORY_THRESHOLD_BYTES,
  valueDigest,
  type JsonValue,
} from "./session-history-codec.js";
import {
  SessionHistoryJournal,
  SessionHistoryError,
  readSessionHistory,
  type HistoryReference,
  type RowSpan,
  type UnchangedHistoryPrefix,
} from "./session-history-journal.js";
import { formatAnnotatedMessage } from "../shared/conversation-annotations.js";
import { mkdirSync } from "node:fs";
import { readFileLines, replaceSessionFile, writeFrozenHistory } from "./session-persistence-io.js";
import { settleFrozenLog, type FrozenLog } from "./session-frozen-log.js";
import { captureGrowingLists, jsonWithLists, withoutGrowingLists, type CapturedLists } from "./session-saved-lists.js";
import { mkdir, readdir, readFile, writeFile, unlink, truncate } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import { isReplayableBufferedEvent } from "./bridge/replay-buffer-policy.js";
import type { RecoveryDeliveryTransfer } from "./bridge/recovery-delivery-transfer.js";
import { isModelProvenanceMigrationAcknowledgementStateFile } from "./model-provenance-migration-acknowledgement-store.js";
import { SESSION_NUMBERS_FILE } from "./constants.js";
import { LauncherStateFile } from "./launcher-state-file.js";
import {
  buildCodexAutoPauseRecoverySearchText,
  CODEX_AUTO_PAUSE_RECOVERY_SEARCH_MAX_LENGTH,
  isCodexAutoPauseRecoverySummaryFinal,
} from "./codex-auto-pause-types.js";
import { deriveCodexNativeSubagentSnapshot } from "./codex-native-subagent-state.js";
import { repairRestoredCodexNativeSubagentAuthority } from "./codex-native-subagent-ownership-repair.js";
import { isRootAgentHistoryMessage } from "./root-agent-feed-message.js";
import {
  buildSessionActivityRecord,
  SESSION_ACTIVITY_RECORD_VERSION,
  type SessionActivityRecord,
} from "./activity-stream.js";
import { restoreUnpersistedHandoffRefs } from "./leader-thread-handoff.js";
import { dropRetiredTimerAnswerIds } from "./leader-thread-response.js";
import type {
  SessionState,
  BrowserIncomingMessage,
  PermissionRequest,
  BufferedBrowserEvent,
  SessionTaskEntry,
  CodexOutboundTurn,
  PendingCodexInput,
  BoardRow,
  SessionNotification,
  SessionAttentionRecord,
  CodexPendingDeliveryProofSignal,
  ContextUsageHistoryEntry,
  LeaderThreadAnswerMetadata,
  LegacyLeaderThreadResponseRevisionMetadata,
  ThreadRef,
} from "./session-types.js";
import { ObjectMemo } from "../shared/object-memo.js";

/** Subfolder of the sessions folder holding archived sessions' activity records. */
const ACTIVITY_RECORD_DIR = "activity-records";

export interface SearchExcerpt {
  type: "user_message" | "assistant" | "compact_marker" | "recovery_summary";
  content: string;
  timestamp: number;
  id?: string;
  markerKind?: "compaction" | "session_recycled";
  threadKey?: string;
  questId?: string;
  threadRefs?: ThreadRef[];
  threadAnswer?: LeaderThreadAnswerMetadata;
  threadResponse?: LegacyLeaderThreadResponseRevisionMetadata;
}

// ─── Two-Tier Persistence Design ────────────────────────────────────────────
//
// Problem: JSON.stringify(entireSession) blocked the event loop for 50-75ms on
// large sessions (8,700+ messages, 14.8MB). With 150ms debounce, this consumed
// 33-50% of event loop time during streaming, causing WebSocket disconnects.
//
// Solution: Split persistence into two files per session:
//
//   {id}.json            Hot state — session config + current turn's messages.
//                        Written every 150ms (debounced). Serialize cost is
//                        O(active payload), which has no intrinsic byte bound.
//
//   {id}.history.jsonl   Frozen log — completed turns, append-only JSONL.
//                        Appended once per turn completion. Each message is
//                        serialized exactly once when frozen.
//
// Freeze boundary: Everything up to and including the last `result` message.
// Messages after that are the current in-progress turn and stay "hot".
//
// Why append-only works despite in-place mutations:
//
// Messages in messageHistory are mutated after insertion in 6 places:
//   1. assistant content.push(block)  — CLI sends same msg ID in parts
//   2. assistant stop_reason update   — subsequent part arrives
//   3. assistant usage update         — subsequent part arrives
//   4. assistant timestamp update     — each part arrival
//   5. assistant turn_duration_ms     — set when result message arrives
//   6. compact_marker summary         — injected async after compact_boundary
//
// All mutations resolve before or at the `result` message that triggers the
// freeze. The compact marker summary always arrives before the next user
// message (CLI protocol guarantee). So by the time we freeze a completed
// turn, every message is in its final form.
//
// Edits made after a turn froze, such as thread handoffs and attachments that
// add refs to older messages, must use saveHistoryEdits(), which rewrites the
// frozen log; an ordinary save would never write them, in either history format.
// In the large-session format an ordinary save also reuses rows of the unfinished
// turn that are still the objects the previous save was given (a Codex turn can
// stay open for days); see reusedOpenRows() for how their edits are still saved.
//
// Tool results are frozen at the same boundary. They only arrive via
// buildToolResultPreviews() inside handleResultMessage() — the same moment
// that triggers the freeze. So all tool results at freeze time belong to
// completed turns.
//
// Crash safety: JSONL is appended before the hot JSON is written. On load,
// overlap detection handles the case where JSONL has more data than the hot
// JSON expects (crash between the two writes).
//
// The in-memory session.messageHistory array is unchanged. ws-bridge.ts has
// zero changes — the split is entirely inside SessionStore.
//
// ─────────────────────────────────────────────────────────────────────────────

// ─── Serializable session shape ─────────────────────────────────────────────

export interface PersistedSession {
  id: string;
  state: SessionState;
  messageHistory: BrowserIncomingMessage[];
  /** Server-only native Codex child registry, including provider identity needed for replay/history lookup. */
  codexNativeSubagents?: import("./codex-native-subagent-state.js").CodexNativeSubagentRegistry;
  pendingMessages: string[];
  forceCompactPending?: boolean;
  pendingCodexTurns?: CodexOutboundTurn[];
  /** Server-only unresolved terminal recovery audit; never grants replay authority. */
  codexTerminalRecoveries?: import("./session-types.js").CodexTurnRecoveryState[];
  pendingCodexInputs?: PendingCodexInput[];
  recoveryDeliveryTransfers?: RecoveryDeliveryTransfer[];
  pendingCodexRollback?: { numTurns: number; truncateIdx: number; clearCodexState: boolean } | null;
  pendingCodexRollbackError?: string | null;
  codexLeaderRecycleContinuation?: import("./session-types.js").CodexLeaderRecycleContinuation | null;
  pendingStartupMemoryCatalogInjection?: boolean;
  compactionMemoryCatalog?: import("./bridge/memory-catalog-prelude.js").CompactionMemoryCatalogState;
  /** Memory corrections waiting for the session's next ordinary input. */
  pendingMemoryCorrections?: import("./memory-correction-notices.js").MemoryCorrectionNotice[];
  /** Codex-only: active turn id that must finish before follow-up input may start a fresh turn. */
  codexFreshTurnRequiredUntilTurnId?: string | null;
  /** One-shot guard for suppressing expected low/normal-usage Codex model-switch migration recovery. */
  codexModelSwitchCompactionGuard?: import("./session-types.js").CodexModelSwitchCompactionGuard | null;
  /** Bounded, payload-free breadcrumbs for pending-delivery blockage diagnostics. */
  codexPendingDeliveryProofSignals?: CodexPendingDeliveryProofSignal[];
  /** Bounded, payload-free reported context usage samples for diagnostics. */
  contextUsageHistory?: ContextUsageHistoryEntry[];
  pendingPermissions: [string, PermissionRequest][];
  eventBuffer?: BufferedBrowserEvent[];
  nextEventSeq?: number;
  lastAckSeq?: number;
  processedClientMessageIds?: string[];
  archived?: boolean;
  /** Epoch ms when this session was archived */
  archivedAt?: number;
  /** Serialized Map entries for full tool results (tool_use_id → result) */
  toolResults?: [string, { content: string; is_error: boolean; timestamp: number }][];
  /** Epoch ms when the user last viewed this session (server-authoritative) */
  lastReadAt?: number;
  /** Current attention reason: why this session needs the user's attention */
  attentionReason?: "action" | "error" | "review" | null;
  /** Explicit user-owned unread marker, distinct from notification-derived review attention. */
  manualUnread?: boolean;
  /** High-level task history recognized by the session auto-namer */
  taskHistory?: SessionTaskEntry[];
  /** Accumulated search keywords from the session auto-namer */
  keywords?: string[];
  /** Leader work board rows, keyed by quest ID */
  board?: BoardRow[];
  /** Completed board items (moved from board on rm/advance) */
  completedBoard?: BoardRow[];
  /** Per-session notification inbox entries */
  notifications?: SessionNotification[];
  /** Unsent composer and needs-input drafts shared by the user's browsers. */
  drafts?: import("../shared/session-drafts.js").SessionDraftsState;
  /** History length after the latest leader-thread outcome validation pass. */
  leaderThreadOutcomeValidatedHistoryLength?: number;
  /** Recovered Ready rejections awaiting the next normal outcome-validation boundary. */
  pendingLeaderRejectedReadyThreadKeys?: string[];
  /** Server-authoritative attention records for Main ledger rows and top chips */
  attentionRecords?: SessionAttentionRecord[];
  /** Monotonic status version for ordering notification summary updates. */
  notificationStatusVersion?: number;
  /** Epoch ms for the latest notification status mutation. */
  notificationStatusUpdatedAt?: number;

  /** Lightweight bounded excerpts extracted at archive time for user, assistant,
   *  compact-marker, and server-authored recovery-summary search. */
  _searchExcerpts?: SearchExcerpt[];

  /** Set when this session was loaded with only search-relevant data (archived
   *  sessions at startup). Full messageHistory was not loaded from disk. A save
   *  of such a session writes back only SEARCH_DATA_ONLY_FIELDS; see
   *  writeSearchDataOnlySnapshot. Never written to disk. */
  _searchDataOnly?: boolean;
  /** Why this session's saved history could not be read at startup; nothing is saved for it until it can. */
  _unreadableHistory?: string;

  // ── Append-only history bookkeeping (managed by SessionStore) ───────────
  /**
   * Number of messages from the beginning of the full messageHistory that
   * are persisted in the append-only JSONL frozen log. The hot JSON only
   * stores messages[_frozenCount..]. On load, frozen + hot are concatenated.
   */
  _historyRef?: HistoryReference;
  _frozenCount?: number;
  /**
   * Number of toolResults entries persisted in the frozen log.
   * The hot JSON only stores toolResults[_frozenToolResultCount..].
   */
  _frozenToolResultCount?: number;
}

function repairRestoredCodexAuthority(session: PersistedSession): { session: PersistedSession; changed: boolean } {
  if (session.state.backend_type !== "codex") return { session, changed: false };
  const repair = repairRestoredCodexNativeSubagentAuthority(
    session.id,
    session.codexNativeSubagents,
    session.messageHistory,
    session.eventBuffer,
  );
  return {
    session: {
      ...session,
      state: {
        ...session.state,
        codex_native_subagents: deriveCodexNativeSubagentSnapshot(repair.registry),
      },
      codexNativeSubagents: repair.registry,
    },
    changed: repair.changed,
  };
}

// ─── Store ──────────────────────────────────────────────────────────────────

const DEFAULT_BASE_DIR = join(homedir(), ".companion", "sessions");
/** How often, and how far apart, a frozen log that gives fewer rows than recorded is read before giving up. */
const FROZEN_LOG_READ_ATTEMPTS = 3;
const FROZEN_LOG_RETRY_MS = 200;

/**
 * The saved fields an archived session loaded with search data only holds (buildSearchDataOnlySession); the
 * runtime gets defaults for every other field, its history above all. A save of such a session therefore writes
 * back exactly these fields and keeps the rest of the saved file.
 */
const SEARCH_DATA_ONLY_FIELDS = [
  "state",
  "codexNativeSubagents",
  "lastReadAt",
  "attentionReason",
  "manualUnread",
  "taskHistory",
  "keywords",
  "board",
  "completedBoard",
  "notifications",
  "attentionRecords",
] as const satisfies readonly (keyof PersistedSession)[];

function pickSearchDataOnlyFields(session: PersistedSession): Partial<PersistedSession> {
  const fields: Partial<Record<(typeof SEARCH_DATA_ONLY_FIELDS)[number], unknown>> = {};
  for (const field of SEARCH_DATA_ONLY_FIELDS) {
    if (session[field] !== undefined) fields[field] = session[field];
  }
  return fields as Partial<PersistedSession>;
}

/**
 * Work a session loaded with search data only must never hold: it was not loaded, so a save of it could not keep
 * it. A runtime that gets a backend or input must load its history first (loadFullHistory).
 */
function searchDataOnlyWork(session: PersistedSession): string[] {
  const work: Record<string, unknown[] | undefined> = {
    messageHistory: session.messageHistory,
    toolResults: session.toolResults,
    pendingMessages: session.pendingMessages,
    pendingPermissions: session.pendingPermissions,
    pendingCodexInputs: session.pendingCodexInputs,
    pendingCodexTurns: session.pendingCodexTurns,
  };
  return Object.entries(work).flatMap(([field, rows]) => (rows?.length ? [`${field}=${rows.length}`] : []));
}

interface SessionRestoreMetrics {
  startedAt: number;
  totalSessions: number;
  activeSessions: number;
  searchOnlySessions: number;
  skippedSessions: number;
  activeHotJsonBytes: number;
  searchOnlyHotJsonBytes: number;
  frozenLogBytes: number;
  restoredHistoryMessages: number;
  restoredToolResults: number;
  eventBufferBeforeCount: number;
  eventBufferAfterCount: number;
  eventBufferBeforeBytes: number;
  eventBufferAfterBytes: number;
  sanitizedSessions: number;
  droppedEventCount: number;
  droppedEventBytes: number;
  droppedEventTypes: Map<string, { count: number; bytes: number }>;
  launcherStateCounts: Map<string, number>;
}

interface EventBufferSanitizeResult {
  eventBuffer: BufferedBrowserEvent[] | undefined;
  changed: boolean;
}

interface LauncherRestoreInfo {
  sessionId?: unknown;
  state?: unknown;
  archived?: unknown;
  archivedAt?: unknown;
}

interface LauncherRestoreState {
  archived: boolean;
  archivedAt?: number;
}

function formatBytes(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
}

/**
 * A save step holding the event loop this long is logged with the session it saved. It matches the
 * server's "Event loop blocked" warnings, so each one a save causes is named. Ordinary saves of the
 * largest leaders peak around 70 ms, and their first save after a restart around 160 ms.
 */
const SLOW_SAVE_BLOCK_MS = 200;

/**
 * Returns a function to call wherever a save resumes after waiting. It times the synchronous stretch
 * that follows, up to the save's next await, so a save that blocks the server names itself. A turn's
 * other callbacks are not counted, so another slow task is never blamed on a save.
 */
function watchSaveTurns(session: PersistedSession): () => void {
  const turn = () => {
    const start = performance.now();
    queueMicrotask(() => {
      const ms = performance.now() - start;
      if (ms <= SLOW_SAVE_BLOCK_MS) return;
      console.warn(
        `[session-store] Slow save blocked the event loop for ${Math.round(ms)}ms: session=${session.id.slice(0, 8)}, ` +
          `messages=${session.messageHistory.length}, toolResults=${session.toolResults?.length ?? 0}`,
      );
    });
  };
  turn();
  return turn;
}

/**
 * Rows of a chunked-format session as its last successful save was given them, so the next save can reuse
 * rows of an unfinished turn that are still the same objects instead of reading the whole turn again.
 */
interface SavedRows {
  messages: readonly unknown[];
  toolIds: readonly string[];
  tools: readonly unknown[];
  /** Rows the last save read as new or changed. The next save reads them again: a row still being built changes. */
  fresh: { messages: number; tools: number };
  /** Where the next rolling recheck of reused unfinished-turn rows starts. */
  sweep: { messages: number; tools: number };
  /** Unfinished-turn rows were reused without being read since they last were, so shutdown reads them once. */
  unread: boolean;
  /** The last saved payload, for that shutdown read. */
  payload: PersistedSession;
}

/**
 * Reused rows of an unfinished turn that each save reads anyway, in a window that moves on every save. A row
 * edited in place without being reported (see saveHistoryEdits) is thereby saved within a few saves; the whole
 * turn is read again when it finishes and at shutdown.
 */
const RECHECK_ROWS = 512;

/** The reusable prefix extended over an unfinished turn, with the reused rows this save reads anyway. */
interface ReusedRows extends UnchangedHistoryPrefix {
  recheck: { messages: RowSpan[]; tools: RowSpan[] };
  sweep: SavedRows["sweep"];
  /** Every reused unfinished-turn row is read by this save. */
  allRead: boolean;
}

/**
 * Extends the frozen prefix over unfinished-turn rows that are still the objects the last save was given, and
 * picks which of those this save reads anyway. A replaced row is a new object, so it is read; an edit made in
 * place is caught by the rechecks or reported through saveHistoryEdits.
 */
function reusedOpenRows(
  session: PersistedSession,
  frozen: UnchangedHistoryPrefix,
  saved: SavedRows,
  edited: Iterable<number> = [],
): ReusedRows {
  const tools = session.toolResults ?? [];
  let messages = frozen.messages;
  const messageEnd = Math.min(session.messageHistory.length, saved.messages.length);
  while (messages < messageEnd && session.messageHistory[messages] === saved.messages[messages]) messages++;
  for (const index of edited) if (index >= frozen.messages) messages = Math.min(messages, index);
  let toolCount = frozen.tools;
  const toolEnd = Math.min(tools.length, saved.tools.length);
  while (
    toolCount < toolEnd &&
    tools[toolCount][0] === saved.toolIds[toolCount] &&
    tools[toolCount][1] === saved.tools[toolCount]
  )
    toolCount++;
  const message = recheckSpans(frozen.messages, messages, saved.fresh.messages, saved.sweep.messages);
  const tool = recheckSpans(frozen.tools, toolCount, saved.fresh.tools, saved.sweep.tools);
  return {
    messages,
    tools: toolCount,
    recheck: { messages: message.spans, tools: tool.spans },
    sweep: { messages: message.next, tools: tool.next },
    allRead: message.allRead && tool.allRead,
  };
}

/** Rows `[start, end)` are reused: read again the ones the last save found new, and a moving window of the rest. */
function recheckSpans(start: number, end: number, fresh: number, sweep: number) {
  if (end - start <= RECHECK_ROWS) return { spans: [[start, end]] as RowSpan[], next: start, allRead: true };
  const from = sweep >= start && sweep < end ? sweep : start;
  const to = Math.min(end, from + RECHECK_ROWS);
  return {
    spans: [
      [Math.max(start, fresh), end],
      [from, to],
    ] as RowSpan[],
    next: to >= end ? start : to,
    allRead: false,
  };
}

/** The tool of a preview row's first result; undefined for a row without one. */
function firstPreviewedTool(message: BrowserIncomingMessage): string | undefined {
  return message.type === "tool_result_preview" ? message.previews?.[0]?.tool_use_id : undefined;
}

/** Replay keys of preview rows, by row object. Copies made for a save are new objects and get their own entry. */
const previewReplayKeys = new ObjectMemo<string>("previewReplayKeys");

/** Captures a session for saving, sharing (not copying) the given leading history and tool-result rows. */
function captureSession(
  session: PersistedSession,
  shared: UnchangedHistoryPrefix,
): { session: PersistedSession; lists: CapturedLists["texts"] } {
  const { messageHistory, toolResults } = session;
  const lists = captureGrowingLists(session);
  const captured = captureJson({
    ...withoutGrowingLists(session),
    messageHistory: messageHistory.slice(shared.messages),
    toolResults: toolResults?.slice(shared.tools),
  });
  Object.assign(captured, lists.copies);
  captured.messageHistory = messageHistory.slice(0, shared.messages).concat(captured.messageHistory);
  if (toolResults) captured.toolResults = toolResults.slice(0, shared.tools).concat(captured.toolResults ?? []);
  return { session: captured, lists: lists.texts };
}

function serializedJsonArrayBytes(itemBytes: number, itemCount: number): number {
  if (itemCount === 0) return 2;
  return itemBytes + itemCount + 1;
}

interface SessionWriteRequest {
  run: () => Promise<void>;
  coalescible: boolean;
  done: Promise<boolean>;
  resolve: (success: boolean) => void;
  error?: unknown;
}

/**
 * Session persistence with two-tier storage:
 *
 * 1. **Hot state** (`{id}.json`) — small JSON with session state + only the
 *    current turn's messages and tool results. Written every 150ms (debounced).
 *    Serialization scales with active payload bytes; writer admission bounds simultaneous copies.
 *
 * 2. **Frozen log** (`{id}.history.jsonl`) — append-only JSONL with all
 *    completed turns. Appended once per turn completion. Each message is
 *    serialized exactly once when frozen.
 *
 * This eliminates the O(total history) serialization that previously blocked
 * the event loop for 50-75ms on large sessions (8,700+ messages, 14.8MB).
 */
export class SessionStore {
  private dir: string;
  private historyJournal: SessionHistoryJournal;
  private historyReferences = new Map<string, HistoryReference>();
  private diskHistoryHints?: Promise<Set<string>>;
  private debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private pendingSaves = new Map<string, PersistedSession>();
  /** Track in-flight async writes so flushAll can await them. */
  private inflightWrites = new Set<Promise<unknown>>();
  private persistenceFailures = new Map<string, unknown>();
  private launcherFile: LauncherStateFile;
  private writeQueues = new Map<string, SessionWriteRequest[]>();
  private activeWriters = new Set<string>();
  private readyWriters = new Set<string>();
  private requestedHistoryLengths = new Map<string, number>();
  /** Failed snapshots stay owned until a successful save or explicit removal. */
  private failedSaves = new Map<string, PersistedSession>();
  private static readonly MAX_ACTIVE_WRITERS = 2;

  /**
   * How many messages from the start of each session's messageHistory are
   * already in the frozen JSONL. Set on load(), updated on freeze.
   */
  private frozenCounts = new Map<string, number>();
  /** Sessions startup restored without their history, because it could not be read whole, and why. */
  private readonly unreadable = new Map<string, string>();
  /** Same for tool results — how many entries are in the frozen JSONL. */
  private frozenToolResultCounts = new Map<string, number>();
  /**
   * How many bytes of each small session's frozen JSONL those counts are; the next append goes right there.
   * `leftover`: a process that died left more after them, which the next save takes away.
   */
  private frozenLogs = new Map<string, { bytes: number; leftover: boolean }>();
  private savedRows = new Map<string, SavedRows>();
  /** Estimated size of each small session's saved rows, so format checks need not re-read them. */
  private savedHistorySizes = new Map<string, { messages: number; tools: number; bytes: number }>();
  /** Archive fields of loaded archived sessions, kept for saves that do not carry them (see archiveFieldsFor). */
  private archiveFields = new Map<string, Pick<PersistedSession, "archived" | "archivedAt" | "_searchExcerpts">>();

  constructor(dir?: string, port?: number) {
    if (dir) {
      this.dir = dir;
    } else {
      this.dir = port ? join(DEFAULT_BASE_DIR, String(port)) : DEFAULT_BASE_DIR;
    }
    mkdirSync(this.dir, { recursive: true });
    this.historyJournal = new SessionHistoryJournal(this.dir);
    this.launcherFile = new LauncherStateFile(this.dir);
  }

  private filePath(sessionId: string): string {
    return join(this.dir, `${sessionId}.json`);
  }

  private frozenLogPath(sessionId: string): string {
    return join(this.dir, `${sessionId}.history.jsonl`);
  }

  private createRestoreMetrics(): SessionRestoreMetrics {
    return {
      startedAt: performance.now(),
      totalSessions: 0,
      activeSessions: 0,
      searchOnlySessions: 0,
      skippedSessions: 0,
      activeHotJsonBytes: 0,
      searchOnlyHotJsonBytes: 0,
      frozenLogBytes: 0,
      restoredHistoryMessages: 0,
      restoredToolResults: 0,
      eventBufferBeforeCount: 0,
      eventBufferAfterCount: 0,
      eventBufferBeforeBytes: 0,
      eventBufferAfterBytes: 0,
      sanitizedSessions: 0,
      droppedEventCount: 0,
      droppedEventBytes: 0,
      droppedEventTypes: new Map(),
      launcherStateCounts: new Map(),
    };
  }

  private recordDroppedBufferedEvent(metrics: SessionRestoreMetrics | undefined, event: unknown, bytes: number): void {
    if (!metrics) return;
    const type =
      event && typeof event === "object" && "message" in event
        ? ((event as { message?: { type?: unknown } }).message?.type ?? "malformed")
        : "malformed";
    const key = typeof type === "string" ? type : "malformed";
    const current = metrics.droppedEventTypes.get(key) ?? { count: 0, bytes: 0 };
    current.count++;
    current.bytes += bytes;
    metrics.droppedEventTypes.set(key, current);
  }

  private sanitizePersistedEventBuffer(
    eventBuffer: PersistedSession["eventBuffer"],
    context?: { isLeaderSession?: boolean },
    metrics?: SessionRestoreMetrics,
  ): EventBufferSanitizeResult {
    if (!Array.isArray(eventBuffer)) return { eventBuffer, changed: false };

    const sanitized: BufferedBrowserEvent[] = [];
    let beforeItemBytes = 0;
    let afterItemBytes = 0;
    let droppedBytes = 0;
    let droppedCount = 0;

    for (const event of eventBuffer) {
      const bytes = metrics ? Buffer.byteLength(JSON.stringify(event)) : 0;
      if (metrics) beforeItemBytes += bytes;
      if (isReplayableBufferedEvent(event, context)) {
        sanitized.push(event);
      } else {
        if (metrics) droppedBytes += bytes;
        droppedCount++;
        this.recordDroppedBufferedEvent(metrics, event, bytes);
      }
    }

    if (metrics) {
      afterItemBytes = beforeItemBytes - droppedBytes;
      metrics.eventBufferBeforeCount += eventBuffer.length;
      metrics.eventBufferAfterCount += sanitized.length;
      metrics.eventBufferBeforeBytes += serializedJsonArrayBytes(beforeItemBytes, eventBuffer.length);
      metrics.eventBufferAfterBytes += serializedJsonArrayBytes(afterItemBytes, sanitized.length);
      metrics.droppedEventCount += droppedCount;
      metrics.droppedEventBytes += droppedBytes;
      if (droppedCount > 0) metrics.sanitizedSessions++;
    }

    return {
      eventBuffer: sanitized,
      changed: droppedCount > 0,
    };
  }

  private async loadLauncherRestoreState(metrics: SessionRestoreMetrics): Promise<Map<string, LauncherRestoreState>> {
    const index = new Map<string, LauncherRestoreState>();
    const launcherSessions = await this.launcherFile.loadList<LauncherRestoreInfo[]>();
    if (!Array.isArray(launcherSessions)) return index;

    for (const session of launcherSessions) {
      const state = typeof session?.state === "string" ? session.state : "unknown";
      metrics.launcherStateCounts.set(state, (metrics.launcherStateCounts.get(state) ?? 0) + 1);
      if (typeof session?.sessionId !== "string") continue;
      index.set(session.sessionId, {
        archived: session.archived === true,
        ...(typeof session.archivedAt === "number" ? { archivedAt: session.archivedAt } : {}),
      });
    }
    return index;
  }

  private buildSearchDataOnlySession(hot: PersistedSession, launcherState?: LauncherRestoreState): PersistedSession {
    const archivedAt = typeof hot.archivedAt === "number" ? hot.archivedAt : launcherState?.archivedAt;
    return {
      ...pickSearchDataOnlyFields(hot),
      id: hot.id,
      state: hot.state,
      messageHistory: [],
      pendingMessages: [],
      pendingPermissions: [],
      toolResults: [],
      eventBuffer: [],
      archived: true,
      ...(typeof archivedAt === "number" ? { archivedAt } : {}),
      _searchExcerpts:
        Array.isArray(hot._searchExcerpts) && hot._searchExcerpts.length > 0
          ? hot._searchExcerpts
          : SessionStore.extractSearchExcerpts(hot.messageHistory),
      _searchDataOnly: true,
      _frozenCount: 0,
      _frozenToolResultCount: 0,
    };
  }

  /**
   * A session whose saved history cannot be read whole: what else is saved of it, marked so that nothing is
   * saved for it until the history can be read. Skipping it instead would let it start over empty.
   */
  private withoutHistory(hot: PersistedSession, sessionId: string, error: unknown): PersistedSession {
    const reason = error instanceof SessionHistoryError ? error.message : `its saved history cannot be read: ${error}`;
    console.error(`[session-store] Restoring session ${sessionId} without its history: ${reason}`);
    this.unreadable.set(sessionId, reason);
    const { archived: _, _searchExcerpts: __, ...session } = this.buildSearchDataOnlySession(hot);
    return { ...session, id: sessionId, _unreadableHistory: reason };
  }

  private formatCountMap(counts: Map<string, number>): string {
    return [...counts.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([key, value]) => `${key}:${value}`)
      .join(", ");
  }

  private logRestoreMetrics(metrics: SessionRestoreMetrics): void {
    const elapsedMs = performance.now() - metrics.startedAt;
    const memory = process.memoryUsage();
    const droppedTypes = [...metrics.droppedEventTypes.entries()]
      .sort((a, b) => b[1].bytes - a[1].bytes)
      .slice(0, 8)
      .map(([type, value]) => `${type}:${value.count}/${formatBytes(value.bytes)}`)
      .join(", ");
    const launcherStates = this.formatCountMap(metrics.launcherStateCounts);

    console.info(
      `[session-store] Restored ${metrics.totalSessions} session(s) in ${elapsedMs.toFixed(0)}ms ` +
        `(active=${metrics.activeSessions}, searchOnly=${metrics.searchOnlySessions}, skipped=${metrics.skippedSessions}); ` +
        `${launcherStates ? `launcherStates=[${launcherStates}]; ` : ""}` +
        `loaded hot=${formatBytes(metrics.activeHotJsonBytes)}, searchOnlyHot=${formatBytes(metrics.searchOnlyHotJsonBytes)}, ` +
        `frozen=${formatBytes(metrics.frozenLogBytes)}, historyMsgs=${metrics.restoredHistoryMessages}, ` +
        `toolResults=${metrics.restoredToolResults}; eventBuffer ${metrics.eventBufferBeforeCount}->${metrics.eventBufferAfterCount} ` +
        `(${formatBytes(metrics.eventBufferBeforeBytes)}->${formatBytes(metrics.eventBufferAfterBytes)}), ` +
        `dropped=${metrics.droppedEventCount}/${formatBytes(metrics.droppedEventBytes)} ` +
        `across ${metrics.sanitizedSessions} session(s)${droppedTypes ? ` [${droppedTypes}]` : ""}; ` +
        `rss=${formatBytes(memory.rss)}, heapUsed=${formatBytes(memory.heapUsed)}, external=${formatBytes(memory.external)}`,
    );
  }

  // ─── Freeze logic ───────────────────────────────────────────────────────

  /**
   * Find the freeze boundary in messageHistory. Returns the number of
   * messages from the start that belong to completed turns (everything
   * up to and including the last `result` message). Messages after that
   * are the current in-progress turn and stay "hot". The first `final` messages are known to be final.
   */
  private computeFreezeCutoff(messages: BrowserIncomingMessage[], final: number): number {
    let cutoff = 0;
    for (let i = messages.length - 1; i >= 0; i--) {
      if ((messages[i] as { type: string }).type === "result") {
        cutoff = i + 1;
        break;
      }
    }
    for (let i = final; i < cutoff; i++) {
      const message = messages[i];
      if (
        message?.type === "codex_auto_pause_recovery_summary" &&
        !isCodexAutoPauseRecoverySummaryFinal(message.recovery)
      ) {
        return i;
      }
    }
    return cutoff;
  }

  private static toolResultPreviewReplayKey(message: BrowserIncomingMessage): string | null {
    if (message.type !== "tool_result_preview" || !Array.isArray(message.previews) || message.previews.length === 0) {
      return null;
    }
    // Saves after a tool result check the tail against every earlier preview; hashing them all again on each
    // such save blocked the event loop for hundreds of ms on large sessions. Previews are never edited in place.
    let key = previewReplayKeys.get(message);
    if (key === undefined) {
      key = SessionStore.computeToolResultPreviewReplayKey(message);
      previewReplayKeys.set(message, key);
    }
    return key;
  }

  private static computeToolResultPreviewReplayKey(
    message: Extract<BrowserIncomingMessage, { type: "tool_result_preview" }>,
  ): string {
    return valueDigest(
      captureJson(
        message.previews.map((preview) => ({
          tool_use_id: preview.tool_use_id,
          content: preview.content,
          is_error: preview.is_error,
          total_size: preview.total_size,
          is_truncated: preview.is_truncated,
        })),
      ),
    );
  }

  private trimDuplicateReplayPreviewTail(messages: BrowserIncomingMessage[]): {
    messages: BrowserIncomingMessage[];
    removedCount: number;
    /** Where the first one left out was. */
    firstRemoved: number;
  } {
    let suffixStart = messages.length;
    while (suffixStart > 0 && messages[suffixStart - 1]?.type === "tool_result_preview") {
      suffixStart--;
    }
    if (suffixStart === messages.length) return { messages, removedCount: 0, firstRemoved: messages.length };

    // Only an earlier preview of the same first tool can be the same preview. Hashing every one of a big
    // leader's previews, as the first such save after a restart did, held the server for up to 1.5 s.
    const tailTools = new Set(messages.slice(suffixStart).map(firstPreviewedTool));
    const seen = new Set<string>();
    for (let i = 0; i < suffixStart; i++) {
      const message = messages[i];
      if (message.type !== "tool_result_preview" || !tailTools.has(firstPreviewedTool(message))) continue;
      const key = SessionStore.toolResultPreviewReplayKey(message);
      if (key) seen.add(key);
    }

    const cleaned = messages.slice(0, suffixStart);
    let removedCount = 0;
    let firstRemoved = messages.length;
    for (let i = suffixStart; i < messages.length; i++) {
      const key = SessionStore.toolResultPreviewReplayKey(messages[i]);
      if (!key) {
        cleaned.push(messages[i]);
        continue;
      }
      if (seen.has(key)) {
        firstRemoved = Math.min(firstRemoved, i);
        removedCount++;
        continue;
      }
      seen.add(key);
      cleaned.push(messages[i]);
    }

    return removedCount > 0
      ? { messages: cleaned, removedCount, firstRemoved }
      : { messages, removedCount, firstRemoved };
  }

  /** Whether the session's history is known to be in the large-session (chunked) format. */
  private isChunked(session: PersistedSession): boolean {
    return !!session._historyRef || this.historyReferences.has(session.id);
  }

  /**
   * Whether a small session's history reached the chunked-format size. Saved rows change only through
   * repairs, which share none, so their size is estimated when they freeze and remembered, keeping an
   * ordinary save from re-reading them.
   */
  private reachesChunkedSize(
    sessionId: string,
    messages: unknown[],
    toolResults: unknown[],
    unchanged: UnchangedHistoryPrefix,
    frozen: UnchangedHistoryPrefix,
  ): boolean {
    const known = this.savedHistorySizes.get(sessionId);
    const limit = HISTORY_THRESHOLD_BYTES;
    const saved =
      known && known.messages === unchanged.messages && known.tools === unchanged.tools
        ? known.bytes
        : estimateJsonBytes([messages.slice(0, unchanged.messages), toolResults.slice(0, unchanged.tools)], limit);
    const freezing =
      saved +
      estimateJsonBytes(
        [messages.slice(unchanged.messages, frozen.messages), toolResults.slice(unchanged.tools, frozen.tools)],
        limit - saved,
      );
    const remaining = limit - freezing;
    const large =
      remaining <= 0 ||
      estimateJsonBytes([messages.slice(frozen.messages), toolResults.slice(frozen.tools)], remaining) >= remaining;
    // Remembered for the next save, whose unshared prefix will be exactly these rows if this save succeeds.
    if (!large) this.savedHistorySizes.set(sessionId, { ...frozen, bytes: freezing });
    return large;
  }

  private enqueueWrite(sessionId: string, run: () => Promise<void>, coalescible = false): SessionWriteRequest {
    const queue = this.writeQueues.get(sessionId) ?? [];
    const last = queue.at(-1);
    // Never merge through an ownership barrier or change the running snapshot.
    if (coalescible && last?.coalescible && !(queue.length === 1 && this.activeWriters.has(sessionId))) {
      last.run = run;
      return last;
    }
    let resolve!: (success: boolean) => void;
    const done = new Promise<boolean>((settle) => {
      resolve = settle;
    });
    const request: SessionWriteRequest = { run, coalescible, done, resolve };
    queue.push(request);
    this.writeQueues.set(sessionId, queue);
    this.inflightWrites.add(done);
    if (!this.activeWriters.has(sessionId)) this.readyWriters.add(sessionId);
    this.pumpWrites();
    return request;
  }

  private pumpWrites(): void {
    while (this.activeWriters.size < SessionStore.MAX_ACTIVE_WRITERS && this.readyWriters.size > 0) {
      const sessionId = this.readyWriters.values().next().value!;
      this.readyWriters.delete(sessionId);
      const queue = this.writeQueues.get(sessionId)!;
      const request = queue[0]!;
      this.activeWriters.add(sessionId);
      void (async () => {
        try {
          await request.run();
          request.resolve(true);
        } catch (error) {
          request.error = error;
          console.error(`[session-store] Failed to persist session ${sessionId}:`, error);
          request.resolve(false);
        } finally {
          this.inflightWrites.delete(request.done);
          queue.shift();
          this.activeWriters.delete(sessionId);
          if (queue.length) this.readyWriters.add(sessionId);
          else this.writeQueues.delete(sessionId);
          // Rotate sessions after each commit so a busy writer cannot starve others.
          this.pumpWrites();
        }
      })();
    }
  }

  /**
   * Parse a JSONL frozen log into messages and tool results.
   * Skips the header line and gracefully handles corrupt/truncated lines. Public for offline history recovery,
   * which reads a log the session's saved state no longer points at.
   */
  async readFrozenLog(sessionId: string): Promise<FrozenLog & { rawBytes: number; fileBytes: number }> {
    const messages: BrowserIncomingMessage[] = [];
    const toolResults: [string, { content: string; is_error: boolean; timestamp: number }][] = [];

    const lines: FrozenLog["lines"] = [];
    let damaged = false;
    let rawBytes = 0;
    let fileBytes = 0;
    let isFirstNonEmpty = true;
    try {
      for await (const { line, end } of readFileLines(this.frozenLogPath(sessionId))) {
        rawBytes += line.length;
        fileBytes = end ?? fileBytes + line.length;
        const trimmed = line.toString("utf8").trim();
        if (!trimmed) continue;
        try {
          const parsed = JSON.parse(trimmed);
          if (isFirstNonEmpty && parsed.v !== undefined) {
            isFirstNonEmpty = false;
            continue;
          }
          isFirstNonEmpty = false;
          if (parsed._toolResults) {
            for (const result of parsed._toolResults) toolResults.push(result);
          } else messages.push(parsed as BrowserIncomingMessage);
          if (end !== undefined) lines.push({ messages: messages.length, toolResults: toolResults.length, bytes: end });
        } catch {
          // Half a record at the end is what an interrupted append leaves; every row before it is whole.
          if (end !== undefined) damaged = true;
          console.warn(`[session-store] Skipping corrupt line in frozen log for ${sessionId}`);
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    return { messages, toolResults, rawBytes, fileBytes, lines, damaged };
  }

  /**
   * The frozen log of a session whose saved state records `expected` rows in it. Fewer rows, whatever the cause
   * (a file cut short, missing or damaged, or a read that failed quietly), are never taken as the history: the
   * next save would replace the file with what is left. It is read again in case that was passing, then this
   * throws and the files stay as they are, so a later load can still find everything.
   */
  private async readRecordedFrozenLog(sessionId: string, expected: { messages: number; toolResults: number }) {
    for (let attempt = 1; ; attempt++) {
      const frozen = await this.readFrozenLog(sessionId);
      if (frozen.messages.length >= expected.messages && frozen.toolResults.length >= expected.toolResults) {
        return frozen;
      }
      const problem =
        `the saved history of session ${sessionId} is incomplete: ${this.frozenLogPath(sessionId)} gave ` +
        `${frozen.messages.length} of ${expected.messages} messages and ` +
        `${frozen.toolResults.length} of ${expected.toolResults} tool results`;
      if (attempt === FROZEN_LOG_READ_ATTEMPTS) {
        console.error(
          `[session-store] Not loading a session: ${problem}. Its files were left as they are; put the whole file ` +
            `back to use the session again.`,
        );
        throw new SessionHistoryError(problem);
      }
      console.warn(`[session-store] Reading again: ${problem}`);
      await new Promise((resolve) => setTimeout(resolve, FROZEN_LOG_RETRY_MS));
    }
  }

  // ─── Public API ─────────────────────────────────────────────────────────

  private static extractAssistantText(msg: BrowserIncomingMessage): string {
    if (msg.type !== "assistant" || !msg.message?.content) return "";
    const blocks = msg.message.content;
    if (!Array.isArray(blocks)) return "";
    const texts: string[] = [];
    for (const block of blocks) {
      if (block.type === "text" && typeof block.text === "string") {
        texts.push(block.text);
      }
    }
    // Search reads a visual block as its plain-text version, not its HTML.
    return markdownWithVisualFallbacks(texts.join(" ").trim());
  }

  static extractSearchExcerpts(messages: BrowserIncomingMessage[]): SearchExcerpt[] {
    const excerpts: SearchExcerpt[] = [];
    const MAX_CONTENT_LEN = 500;
    for (const msg of messages) {
      if (!isRootAgentHistoryMessage(msg)) continue;
      if (msg.type === "user_message") {
        const content = formatAnnotatedMessage(msg.content || "", msg.annotations).trim();
        if (!content) continue;
        excerpts.push({
          type: "user_message",
          content: content.slice(0, MAX_CONTENT_LEN),
          timestamp: typeof msg.timestamp === "number" ? msg.timestamp : 0,
          id: msg.id,
        });
      } else if (msg.type === "markdown_report" || (msg.type === "leader_user_message" && msg.threadResponse)) {
        const content = (msg.content || "").trim();
        if (!content) continue;
        excerpts.push({
          type: "assistant",
          content: content.slice(0, MAX_CONTENT_LEN),
          timestamp: typeof msg.timestamp === "number" ? msg.timestamp : 0,
          id: msg.id,
          ...(msg.threadKey ? { threadKey: msg.threadKey } : {}),
          ...(msg.questId ? { questId: msg.questId } : {}),
          ...(msg.threadRefs?.length ? { threadRefs: msg.threadRefs } : {}),
          threadResponse: msg.threadResponse,
        });
      } else if (msg.type === "compact_marker") {
        const summary = (msg.summary || (msg.markerKind === "session_recycled" ? "Session recycled" : "")).trim();
        if (!summary) continue;
        excerpts.push({
          type: "compact_marker",
          content: summary.slice(0, MAX_CONTENT_LEN),
          timestamp: typeof msg.timestamp === "number" ? msg.timestamp : 0,
          id: msg.id,
          markerKind: msg.markerKind,
        });
      } else if (msg.type === "codex_auto_pause_recovery_summary") {
        const content = (msg.searchText || buildCodexAutoPauseRecoverySearchText(msg.recovery)).trim();
        if (!content) continue;
        excerpts.push({
          type: "recovery_summary",
          content: content.slice(0, CODEX_AUTO_PAUSE_RECOVERY_SEARCH_MAX_LENGTH),
          timestamp: typeof msg.timestamp === "number" ? msg.timestamp : 0,
          id: msg.id,
        });
      } else if (msg.type === "assistant") {
        const text = SessionStore.extractAssistantText(msg);
        if (!text) continue;
        excerpts.push({
          type: "assistant",
          content: text.slice(0, MAX_CONTENT_LEN),
          timestamp: typeof msg.timestamp === "number" ? msg.timestamp : 0,
          id: msg.message?.id,
          ...(msg.threadKey ? { threadKey: msg.threadKey } : {}),
          ...(msg.questId ? { questId: msg.questId } : {}),
          ...(msg.threadRefs?.length ? { threadRefs: msg.threadRefs } : {}),
          ...(msg.threadAnswer ? { threadAnswer: msg.threadAnswer } : {}),
          ...(msg.threadResponse ? { threadResponse: msg.threadResponse } : {}),
        });
      }
    }
    return excerpts;
  }

  /** Debounced write — batches rapid changes (e.g. multiple stream events). */
  save(session: PersistedSession): void {
    if (this.isHistoryRevert(session)) {
      // Do not let a subsequent append hide a shortened history inside debounce.
      this.saveSync(session);
      return;
    }
    this.requestedHistoryLengths.set(session.id, session.messageHistory.length);
    const existing = this.debounceTimers.get(session.id);
    if (existing) clearTimeout(existing);

    this.pendingSaves.set(session.id, session);
    const timer = setTimeout(() => {
      this.debounceTimers.delete(session.id);
      this.pendingSaves.delete(session.id);
      this.saveSync(session);
    }, 150);
    this.debounceTimers.set(session.id, timer);
  }

  /** Queue the latest ordinary state immediately, coalescing only pending ordinary saves. */
  saveSync(session: PersistedSession): Promise<boolean> {
    this.cancelDebouncedSave(session.id);
    return this.queueSnapshot(session, true).done;
  }

  /** Persist this revision before its caller may transfer or remove pending ownership. */
  async saveImmediate(session: PersistedSession): Promise<void> {
    this.cancelDebouncedSave(session.id);
    const request = this.queueSnapshot(session, false);
    if (!(await request.done)) throw request.error;
  }

  /**
   * Persist in-place edits to existing history entries. The frozen log is
   * append-only, so an edited entry it already holds requires a rewrite;
   * otherwise this is an ordinary immediate save.
   */
  saveHistoryEdits(session: PersistedSession, editedIndices: readonly number[]): Promise<boolean> {
    this.cancelDebouncedSave(session.id);
    return this.queueSnapshot(session, false, editedIndices).done;
  }

  /** Queue an ordered metadata repair; reject if its frozen prefix has since advanced. */
  async rewriteFrozenHistoryMetadata(session: PersistedSession, expectedFrozenCount: number): Promise<void> {
    const request = this.enqueueWrite(session.id, () => this.writeSnapshot(session, expectedFrozenCount));
    if (!(await request.done)) throw request.error;
  }

  private cancelDebouncedSave(sessionId: string): void {
    const timer = this.debounceTimers.get(sessionId);
    if (timer) clearTimeout(timer);
    this.debounceTimers.delete(sessionId);
    this.pendingSaves.delete(sessionId);
  }

  private isHistoryRevert(session: PersistedSession): boolean {
    return (
      session.messageHistory.length <
      (this.requestedHistoryLengths.get(session.id) ?? this.frozenCounts.get(session.id) ?? session._frozenCount ?? 0)
    );
  }

  private queueSnapshot(
    session: PersistedSession,
    coalescible: boolean,
    edits: readonly number[] = [],
  ): SessionWriteRequest {
    const reverted = this.isHistoryRevert(session);
    this.requestedHistoryLengths.set(session.id, session.messageHistory.length);
    // A revert is an ordered operation, including when new input immediately
    // grows the same live array back past the old frozen count.
    const snapshot = reverted
      ? { ...session, messageHistory: session.messageHistory.slice(), toolResults: session.toolResults?.slice() }
      : session;
    return this.enqueueWrite(
      session.id,
      () => this.writeSnapshot(snapshot, undefined, { edits }),
      coalescible && !reverted,
    );
  }

  private async writeSnapshot(
    session: PersistedSession,
    repairCount?: number,
    { readAll: readEverything = false, edits = [] }: { readAll?: boolean; edits?: readonly number[] } = {},
  ): Promise<void> {
    // What is on disk is all there is of it: whatever the session holds now must not replace that.
    if (this.unreadable.has(session.id)) return;
    if (session._searchDataOnly) return this.writeSearchDataOnlySnapshot(session, repairCount);
    if (Object.hasOwn(session, "archived")) this.rememberArchiveFields(session);
    const previous = this.frozenCounts.get(session.id) ?? session._frozenCount ?? 0;
    const previousTools = this.frozenToolResultCounts.get(session.id) ?? session._frozenToolResultCount ?? 0;
    // The large-session format replaces single rows, so it reads just the edited ones: reading the whole
    // history for each handoff or attachment held the server for 1 to 4 s on the biggest leader. The small
    // format's log only grows, so an edit of a finished turn rewrites it.
    const editsFinished = edits.some((index) => index < previous);
    const rewritesLog = editsFinished && !this.isChunked(session);
    // Saved frozen rows change only through repairs (saveHistoryEdits), so an ordinary save shares
    // them uncaptured; copying and re-reading a large history on every save blocked the event loop.
    const finished: UnchangedHistoryPrefix = {
      messages: Math.min(previous, session.messageHistory.length),
      tools: Math.min(previousTools, session.toolResults?.length ?? 0),
    };
    let unchanged: UnchangedHistoryPrefix =
      repairCount === undefined && !this.persistenceFailures.has(`frozen:${session.id}`)
        ? finished
        : { messages: 0, tools: 0 };
    const payload = session;
    const saved = this.savedRows.get(session.id);
    this.savedRows.delete(session.id);
    // A turn can stay open for days (Codex steers new input into the running turn), so the unfinished
    // turn's rows are reused too while they are still the objects the last save was given.
    let open =
      saved && unchanged.messages === previous && unchanged.tools === previousTools
        ? reusedOpenRows(session, unchanged, saved, edits)
        : undefined;
    if (open) unchanged = { messages: open.messages, tools: open.tools };
    const editedRows = edits.filter((index) => index < unchanged.messages);
    const live = {
      messages: session.messageHistory.slice(),
      toolIds: (session.toolResults ?? []).map(([id]) => id),
      tools: (session.toolResults ?? []).map(([, value]) => value),
    };
    const turn = watchSaveTurns(session);
    // Admission captures nested payload and pending ownership before any await.
    let lists: CapturedLists["texts"];
    try {
      ({ session, lists } = captureSession(session, unchanged));
      // Reported edits of finished turns, which are shared with the live history otherwise.
      for (const index of editedRows) session.messageHistory[index] = captureJson(session.messageHistory[index]!);
    } catch (error) {
      this.failedSaves.set(session.id, session);
      this.persistenceFailures.set(editsFinished ? `frozen:${session.id}` : `hot:${session.id}`, error);
      throw error;
    }
    const cleaned = this.trimDuplicateReplayPreviewTail(session.messageHistory);
    const messages = cleaned.messages.slice();
    const toolResults = (session.toolResults ?? []).slice();
    if (
      repairCount !== undefined &&
      (!Number.isSafeInteger(repairCount) ||
        repairCount < 0 ||
        repairCount !== previous ||
        repairCount > messages.length)
    ) {
      throw new Error(
        `Frozen history metadata repair guard failed for ${session.id}: expected=${repairCount}, known=${previous}, history=${messages.length}`,
      );
    }
    const replaces =
      previous > messages.length ||
      // A small session's log loses results only by being written again, as it is when its end is not known.
      (!this.isChunked(session) &&
        previous > 0 &&
        (previousTools > toolResults.length || !this.frozenLogs.has(session.id))) ||
      this.persistenceFailures.has(`frozen:${session.id}`);
    const rewrite = repairCount !== undefined || rewritesLog || replaces;
    if (rewrite || cleaned.removedCount > 0) {
      // A rewrite reads the shared rows, and leaving out replayed previews moves the unfinished turn's. Those rows
      // are captured now, before any await, so a later edit cannot be saved in part. Finished turns stay shared
      // when only previews after them are left out: reading them all held the server on a big leader.
      const shared = rewrite || cleaned.firstRemoved < finished.messages ? { messages: 0, tools: 0 } : finished;
      for (let i = shared.messages; i < unchanged.messages && i < messages.length; i++)
        messages[i] = captureJson(messages[i]);
      for (let i = shared.tools; i < unchanged.tools; i++) toolResults[i] = captureJson(toolResults[i]);
      unchanged = { ...shared };
      open = undefined;
    }
    // Rows below the frozen count were final when they froze.
    // Rewriting them for a repair or an edit finishes no further turn.
    const sameTurns = repairCount !== undefined || (rewritesLog && !replaces);
    const cutoff = sameTurns ? previous : this.computeFreezeCutoff(messages, rewrite ? 0 : previous);
    const frozenCount = rewrite ? cutoff : Math.max(previous, cutoff);
    let frozenTools = Math.min(previousTools, toolResults.length);
    if (!sameTurns && (rewrite || cutoff > previous)) {
      frozenTools = frozenCount > 0 ? toolResults.length : 0;
    }
    // A finished turn's rows are trusted for good once frozen, so they are all read once more as it freezes.
    const readAll = !open || open.allRead || readEverything || frozenCount > previous;
    if (unchanged.messages + unchanged.tools > 0) {
      const recheck = !open
        ? { messages: [], tools: [] }
        : readAll
          ? {
              messages: [[previous, unchanged.messages]] as RowSpan[],
              tools: [[previousTools, unchanged.tools]] as RowSpan[],
            }
          : open.recheck;
      const edited = editedRows.flatMap((index): RowSpan[] => (index < unchanged.messages ? [[index, index + 1]] : []));
      unchanged.recheck = { messages: [...recheck.messages, ...edited], tools: recheck.tools };
    }
    // After a save that changed finished turns fails, the next one reads the whole history again: an ordinary
    // save would trust the old rows, which a history that grew back past them would then keep.
    let failureKey = rewrite || editsFinished ? `frozen:${session.id}` : `hot:${session.id}`;
    try {
      // A caller can save an existing session without loading it through this
      // store first. A sidecar is only a hint: the hot head remains authoritative.
      const hints = await (this.diskHistoryHints ??= readdir(this.dir)
        .then(
          (files) =>
            new Set(
              files.flatMap((name) => {
                const match = /^(.*)\.history-[0-9a-f-]{36}\.data$/.exec(name);
                return match ? [match[1]] : [];
              }),
            ),
        )
        .catch((error) => {
          this.diskHistoryHints = undefined;
          throw error;
        }));
      turn();
      if (hints.has(session.id) && !this.historyReferences.has(session.id)) {
        try {
          const text = await readFile(this.filePath(session.id), "utf8");
          turn();
          const hot = JSON.parse(text) as PersistedSession;
          if (Object.hasOwn(hot, "_historyRef")) {
            if (!hot._historyRef || hot.id !== session.id)
              throw new SessionHistoryError("Invalid existing history head");
            this.historyReferences.set(session.id, hot._historyRef);
          }
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
        hints.delete(session.id);
      }
      if (
        this.isChunked(session) ||
        this.reachesChunkedSize(session.id, messages, toolResults, unchanged, {
          messages: frozenCount,
          tools: frozenTools,
        })
      ) {
        const head = await this.historyJournal.write(
          session.id,
          messages as unknown as JsonValue[],
          toolResults as unknown as JsonValue[],
          frozenCount,
          frozenTools,
          async (head) => {
            await replaceSessionFile(
              this.filePath(session.id),
              this.encodeHotJson({ ...session, _historyRef: head }, [], [], frozenCount, frozenTools, lists),
            );
          },
          this.historyReferences.get(session.id) ?? session._historyRef,
          { unchanged, onTurn: turn },
        );
        turn();
        this.historyReferences.set(session.id, head);
        this.frozenCounts.set(session.id, frozenCount);
        this.frozenToolResultCounts.set(session.id, frozenTools);
        if (cleaned.removedCount === 0 && !session.archived) {
          this.savedRows.set(session.id, {
            ...live,
            fresh: { messages: unchanged.messages, tools: unchanged.tools },
            sweep: open?.sweep ?? { messages: 0, tools: 0 },
            unread: !readAll,
            payload,
          });
        }
        this.persistenceFailures.delete(`hot:${session.id}`);
        this.persistenceFailures.delete(`frozen:${session.id}`);
        this.failedSaves.delete(session.id);
        if (session.archived) this.historyJournal.release(session.id);
        return;
      }
      // Capture active state before the first await. Pending updates get their own
      // later admitted snapshot; completed records retain their existing finality contract.
      const data = this.encodeHotJson(
        session,
        messages.slice(frozenCount),
        toolResults.slice(frozenTools),
        frozenCount,
        frozenTools,
        lists,
      );
      if (rewrite || (cutoff > previous && !this.frozenCounts.has(session.id))) {
        // First commit a self-contained hot snapshot, so a crash cannot pair the
        // old hot JSON with a log written for the new one. A session this store
        // neither loaded nor saved before may have both.
        await replaceSessionFile(
          this.filePath(session.id),
          this.encodeHotJson(session, messages, toolResults, 0, 0, lists),
        );
        turn();
        this.frozenCounts.set(session.id, 0);
        this.frozenToolResultCounts.set(session.id, 0);
      }
      if (rewrite || cutoff > previous) {
        failureKey = `frozen:${session.id}`;
        const size = await writeFrozenHistory(
          this.frozenLogPath(session.id),
          session.id,
          messages.slice(rewrite ? 0 : previous, frozenCount),
          toolResults.slice(rewrite ? 0 : previousTools, frozenTools),
          !rewrite && previous > 0 ? this.frozenLogs.get(session.id)?.bytes : undefined,
        );
        turn();
        // These counts describe successfully synced history, even if the following
        // hot replacement fails. A retry must not append that prefix twice.
        this.frozenCounts.set(session.id, frozenCount);
        this.frozenToolResultCounts.set(session.id, frozenTools);
        this.frozenLogs.set(session.id, { bytes: size, leftover: false });
        this.persistenceFailures.delete(failureKey);
      }
      failureKey = `hot:${session.id}`;
      const log = this.frozenLogs.get(session.id);
      if (log?.leftover && frozenCount > 0) {
        // Later loads must not take the rows of an interrupted append for newer ones than this save.
        await truncate(this.frozenLogPath(session.id), log.bytes);
        log.leftover = false;
      }
      await replaceSessionFile(this.filePath(session.id), data);
      this.persistenceFailures.delete(failureKey);
      this.failedSaves.delete(session.id);
    } catch (error) {
      this.persistenceFailures.set(failureKey, error);
      this.failedSaves.set(session.id, session);
      throw error;
    }
  }

  /**
   * Saves an archived session that was loaded with search data only. Its history was never loaded, so saving
   * its empty placeholder would replace the saved history with nothing; instead the fields it holds are written
   * over the saved file, and history, search excerpts and everything else stay as saved.
   */
  private async writeSearchDataOnlySnapshot(session: PersistedSession, repairCount?: number): Promise<void> {
    const work = searchDataOnlyWork(session);
    const error =
      repairCount !== undefined
        ? `cannot repair the history of ${session.id}: it was loaded with search data only`
        : work.length > 0
          ? `cannot save ${session.id}, loaded with search data only, with work it did not load: ${work.join(", ")}`
          : undefined;
    if (error) {
      // Saving it would lose that work; fail loudly, as an unsaved session does, instead.
      this.persistenceFailures.set(`hot:${session.id}`, new Error(error));
      this.failedSaves.set(session.id, session);
      throw new Error(error);
    }
    // Captured before the first await, like every other save.
    const captured = captureJson(pickSearchDataOnlyFields(session));
    const path = this.filePath(session.id);
    try {
      let saved: Record<string, unknown>;
      try {
        saved = JSON.parse(await readFile(path, "utf8"));
      } catch (error) {
        // The session's files were removed meanwhile; there is nothing to update.
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
        throw error;
      }
      for (const field of SEARCH_DATA_ONLY_FIELDS) delete saved[field];
      await replaceSessionFile(path, [JSON.stringify({ ...saved, ...captured })]);
      this.persistenceFailures.delete(`hot:${session.id}`);
      this.failedSaves.delete(session.id);
    } catch (error) {
      this.persistenceFailures.set(`hot:${session.id}`, error);
      this.failedSaves.set(session.id, session);
      throw error;
    }
  }

  /**
   * Only setArchived and loads know a session's archive fields (the archived flag, its time and the search
   * excerpts that archived-session search reads); the bridge's saves carry none. A saved file without them keeps
   * the ones the session was last archived or loaded with, so opening an archived session never drops them. They
   * go into the written file only: whether the save itself is an archiving save is the caller's to say.
   */
  private archiveFieldsFor(session: PersistedSession): Partial<PersistedSession> | undefined {
    return Object.hasOwn(session, "archived") ? undefined : this.archiveFields.get(session.id);
  }

  private rememberArchiveFields({ id, archived, archivedAt, _searchExcerpts }: PersistedSession): void {
    if (archived === true) this.archiveFields.set(id, { archived, archivedAt, _searchExcerpts });
    else this.archiveFields.delete(id);
  }

  /** The session file's JSON, with `lists` (captured by this save) as already serialized. */
  private encodeHotJson(
    session: PersistedSession,
    hotMessages: BrowserIncomingMessage[],
    hotToolResults: PersistedSession["toolResults"],
    frozenMsgCount: number,
    frozenToolResultCount: number,
    lists: CapturedLists["texts"] = new Map(),
  ): Iterable<string> {
    const start = performance.now();
    const data = JSON.stringify({
      ...(lists.size > 0 ? withoutGrowingLists(session) : session),
      ...this.archiveFieldsFor(session),
      messageHistory: hotMessages,
      toolResults: hotToolResults,
      _frozenCount: frozenMsgCount,
      _frozenToolResultCount: frozenToolResultCount,
    });
    const elapsed = performance.now() - start;
    if (elapsed > 50)
      console.warn(
        `[session-store] Slow JSON.stringify: ${elapsed.toFixed(1)}ms, session=${session.id.slice(0, 8)}, hotMsgs=${hotMessages.length}, len=${data.length}`,
      );
    return jsonWithLists(data, lists);
  }

  private async writeHotJson(
    session: PersistedSession,
    messages: BrowserIncomingMessage[],
    toolResults: PersistedSession["toolResults"],
    frozenCount: number,
    frozenTools: number,
  ): Promise<boolean> {
    try {
      await replaceSessionFile(
        this.filePath(session.id),
        this.encodeHotJson(session, messages, toolResults, frozenCount, frozenTools),
      );
      this.persistenceFailures.delete(`hot:${session.id}`);
      return true;
    } catch (error) {
      this.persistenceFailures.set(`hot:${session.id}`, error);
      this.failedSaves.set(session.id, session);
      throw error;
    }
  }

  private async withSession<T>(sessionId: string, run: () => Promise<T>): Promise<T> {
    let result!: T;
    const request = this.enqueueWrite(sessionId, async () => {
      result = await run();
    });
    if (!(await request.done)) throw request.error;
    return result;
  }

  /** Load a single session from disk, combining frozen log + hot state. */
  async load(sessionId: string, restoreMetrics?: SessionRestoreMetrics): Promise<PersistedSession | null> {
    return this.withSession(sessionId, () => this.loadOwned(sessionId, restoreMetrics));
  }

  /**
   * Loads a session only to read it, such as an agent reading an archived session that stays unloaded. Unlike
   * load, it keeps nothing for later saves (the saved rows' index, archive fields), so reading many large
   * histories frees them all.
   */
  async loadForReading(sessionId: string): Promise<PersistedSession | null> {
    return this.withSession(sessionId, () => this.loadOwned(sessionId, undefined, false));
  }

  private async loadOwned(
    sessionId: string,
    restoreMetrics?: SessionRestoreMetrics,
    keepSaveState = true,
  ): Promise<PersistedSession | null> {
    // Loaded rows are new objects; none of them is the row a previous save was given.
    this.savedRows.delete(sessionId);
    let hot: PersistedSession;
    let raw: string;
    try {
      raw = await readFile(this.filePath(sessionId), "utf-8");
      hot = JSON.parse(raw) as PersistedSession;
    } catch {
      return null;
    }

    const rawBytes = Buffer.byteLength(raw);
    raw = "";
    try {
      if (Object.hasOwn(hot, "_historyRef") && hot.id !== sessionId)
        throw new SessionHistoryError("Session history head identity mismatch");
      return await this.restoreSession(hot, rawBytes, restoreMetrics, keepSaveState);
    } catch (error) {
      if (Object.hasOwn(hot, "_historyRef"))
        throw new SessionHistoryError(`Cannot restore committed history session ${sessionId}`, { cause: error });
      throw error;
    }
  }

  private async restoreSession(
    hot: PersistedSession,
    rawBytes: number,
    restoreMetrics?: SessionRestoreMetrics,
    keepSaveState = true,
  ): Promise<PersistedSession> {
    const sessionId = hot.id;
    if (restoreMetrics) {
      restoreMetrics.activeSessions++;
      restoreMetrics.activeHotJsonBytes += rawBytes;
    }

    const sanitizedBuffer = this.sanitizePersistedEventBuffer(
      hot.eventBuffer,
      { isLeaderSession: hot.state.isOrchestrator === true },
      restoreMetrics,
    );
    if (sanitizedBuffer.changed) {
      hot = { ...hot, eventBuffer: sanitizedBuffer.eventBuffer };
    }

    if (keepSaveState) this.rememberArchiveFields(hot);
    const expectedFrozenMsgs = hot._frozenCount ?? 0;
    const expectedFrozenToolResults = hot._frozenToolResultCount ?? 0;

    if (Object.hasOwn(hot, "_historyRef")) {
      if (!hot._historyRef) throw new SessionHistoryError(`Invalid committed history reference for ${sessionId}`);
      const history = await readSessionHistory(this.dir, sessionId, hot._historyRef, {
        ...(keepSaveState
          ? { onCommittedRows: (rows) => this.historyJournal.adoptCommittedRows(sessionId, rows) }
          : {}),
      });
      this.historyReferences.set(sessionId, hot._historyRef);
      this.frozenCounts.set(sessionId, hot._historyRef.frozenCount);
      this.frozenToolResultCounts.set(sessionId, hot._historyRef.frozenToolCount);
      const restored = repairRestoredCodexAuthority({
        ...hot,
        messageHistory: history.messages as unknown as BrowserIncomingMessage[],
        toolResults: history.tools as unknown as PersistedSession["toolResults"],
        _frozenCount: hot._historyRef.frozenCount,
        _frozenToolResultCount: hot._historyRef.frozenToolCount,
      });
      const answerRepairs = this.repairLeaderAnswers(sessionId, restored.session.messageHistory);
      if ((sanitizedBuffer.changed || restored.changed || answerRepairs > 0) && !this.failedSaves.has(sessionId)) {
        try {
          await this.writeSnapshot(restored.session, hot._historyRef.frozenCount);
        } catch (error) {
          // Same policy as the frozen-log path: keep the in-memory repair and retry on the next load.
          console.error(`[session-store] Failed to persist restored history repair for ${sessionId}:`, error);
        }
      }
      if (restoreMetrics) {
        restoreMetrics.restoredHistoryMessages += history.messages.length;
        restoreMetrics.restoredToolResults += history.tools.length;
      }
      return restored.session;
    }

    // No frozen data — either legacy format (full history in JSON) or a
    // brand-new session with no completed turns yet. Return as-is.
    if (expectedFrozenMsgs === 0) {
      this.frozenCounts.set(sessionId, 0);
      this.frozenToolResultCounts.set(sessionId, 0);
      const authorityRepair = repairRestoredCodexAuthority(hot);
      hot = authorityRepair.session;
      if (restoreMetrics) {
        restoreMetrics.restoredHistoryMessages += hot.messageHistory.length;
        restoreMetrics.restoredToolResults += hot.toolResults?.length ?? 0;
      }
      if ((sanitizedBuffer.changed || authorityRepair.changed) && !this.failedSaves.has(sessionId)) {
        await this.writeHotJson(hot, hot.messageHistory, hot.toolResults ?? [], 0, expectedFrozenToolResults);
      }
      return hot;
    }

    const frozen = await this.readRecordedFrozenLog(sessionId, {
      messages: expectedFrozenMsgs,
      toolResults: expectedFrozenToolResults,
    });
    if (restoreMetrics) {
      restoreMetrics.frozenLogBytes += frozen.rawBytes;
    }

    const settled = settleFrozenLog(frozen, hot);
    const { hotMessages: hotTail, hotToolResults: hotTailToolResults } = settled;

    // Merge tool results: frozen first, then hot
    const mergedToolResults: PersistedSession["toolResults"] = [...settled.toolResults, ...hotTailToolResults];

    const mergedHistory = [...settled.messages, ...hotTail];
    const cleanedHistory = this.trimDuplicateReplayPreviewTail(mergedHistory);
    // A row left out of the log's own rows moves the ones after it, so the count ends before it.
    const actualFrozenMsgs = Math.min(settled.messages.length, cleanedHistory.firstRemoved);
    const cleanedHotTail = cleanedHistory.messages.slice(actualFrozenMsgs);
    if (settled.bytes === undefined || actualFrozenMsgs < settled.messages.length) this.frozenLogs.delete(sessionId);
    else this.frozenLogs.set(sessionId, { bytes: settled.bytes, leftover: settled.bytes < frozen.fileBytes });

    if (cleanedHistory.removedCount > 0) {
      console.warn(
        `[session-store] Repaired ${cleanedHistory.removedCount} duplicate replay-generated tool_result_preview messages ` +
          `from persisted hot tail for session ${sessionId.slice(0, 8)}`,
      );
    }
    let restored: PersistedSession = {
      ...hot,
      messageHistory: cleanedHistory.messages,
      toolResults: mergedToolResults,
      _frozenCount: actualFrozenMsgs,
      _frozenToolResultCount: settled.toolResults.length,
    };
    const authorityRepair = repairRestoredCodexAuthority(restored);
    restored = authorityRepair.session;
    const answerRepairs = this.repairLeaderAnswers(sessionId, restored.messageHistory);

    this.frozenCounts.set(sessionId, actualFrozenMsgs);
    this.frozenToolResultCounts.set(sessionId, settled.toolResults.length);
    if (this.failedSaves.has(sessionId)) {
      // A newer state is waiting to be saved again; a repair of the older one must not take its place.
    } else if (authorityRepair.changed || answerRepairs > 0) {
      try {
        await this.writeSnapshot(restored, actualFrozenMsgs);
      } catch (error) {
        // Keep the in-memory repair even if persistence fails. The same
        // repair will retry on the next load before browser subscribe.
        console.error(`[session-store] Failed to persist restored history repair for ${sessionId}:`, error);
      }
    } else if (cleanedHistory.removedCount > 0 || sanitizedBuffer.changed) {
      await this.writeHotJson(
        restored,
        cleanedHotTail,
        hotTailToolResults,
        actualFrozenMsgs,
        settled.toolResults.length,
      );
    }
    if (restoreMetrics) {
      restoreMetrics.restoredHistoryMessages += cleanedHistory.messages.length;
      restoreMetrics.restoredToolResults += mergedToolResults.length;
    }
    return restored;
  }

  /**
   * Bring leader answer state saved by older servers up to date, in place.
   * Returns the number of repairs, which the caller persists.
   */
  private repairLeaderAnswers(sessionId: string, history: BrowserIncomingMessage[]): number {
    const timerAnswers = dropRetiredTimerAnswerIds(history);
    if (timerAnswers > 0) {
      console.warn(`[session-store] Dropped retired timer IDs from ${timerAnswers} answer(s) for ${sessionId}`);
    }
    // Offline-converted histories can predate persisted handoff edits.
    const handoffRefs = restoreUnpersistedHandoffRefs(history);
    if (handoffRefs > 0) {
      console.warn(`[session-store] Restored ${handoffRefs} unpersisted handoff ref(s) for ${sessionId}`);
    }
    return timerAnswers + handoffRefs;
  }

  /** Load only search-relevant data for an archived session (skips JSONL frozen log). */
  async loadSearchDataOnly(sessionId: string): Promise<PersistedSession | null> {
    let hot: PersistedSession;
    try {
      const raw = await readFile(this.filePath(sessionId), "utf-8");
      hot = JSON.parse(raw) as PersistedSession;
    } catch {
      return null;
    }

    return this.buildSearchDataOnlySession(hot);
  }

  /** Why nothing is saved for a session: its history could not be read at startup. */
  unreadableHistory(sessionId: string): string | undefined {
    return this.unreadable.get(sessionId);
  }

  /** The session was restored with its whole history after all, so it is saved again. */
  historyReadable(sessionId: string): void {
    this.unreadable.delete(sessionId);
    this.requestedHistoryLengths.delete(sessionId);
  }

  /** Load all sessions from disk. */
  async loadAll(): Promise<PersistedSession[]> {
    const sessions: PersistedSession[] = [];
    const metrics = this.createRestoreMetrics();
    try {
      const launcherRestoreState = await this.loadLauncherRestoreState(metrics);
      const files = (await readdir(this.dir)).filter(
        (f) =>
          f !== "launcher.json" &&
          f !== SESSION_NUMBERS_FILE &&
          !isModelProvenanceMigrationAcknowledgementStateFile(f) &&
          f.endsWith(".json"),
      );
      for (const file of files) {
        const sessionId = file.replace(/\.json$/, "");
        try {
          await this.withSession(sessionId, async () => {
            // Peek at hot JSON to check archived flag before deciding load path
            let raw: string;
            try {
              raw = await readFile(this.filePath(sessionId), "utf-8");
            } catch {
              metrics.skippedSessions++;
              return;
            }
            let hot: PersistedSession;
            try {
              hot = JSON.parse(raw) as PersistedSession;
            } catch (error) {
              // Truncated or corrupt hot JSON cannot be restored. Leave the file untouched for manual
              // recovery; this is a read, so it must not surface as a failed persist.
              console.warn(
                `[session-store] Skipping unreadable session file ${this.filePath(sessionId)}: ${error instanceof Error ? error.message : String(error)}`,
              );
              metrics.skippedSessions++;
              return;
            }
            // Server records such as the build record and restart plans share this folder. Only a
            // file with a session's id and state is a session; leave anything else untouched.
            if (typeof hot?.id !== "string" || typeof hot.state !== "object" || hot.state === null) return;
            const rawBytes = Buffer.byteLength(raw);
            raw = "";
            metrics.totalSessions++;
            if (Object.hasOwn(hot, "_historyRef") && hot.id !== sessionId) {
              const error = new SessionHistoryError(`${this.filePath(sessionId)} belongs to session ${hot.id}`);
              sessions.push(this.withoutHistory(hot, sessionId, error));
              return;
            }

            const launcherState = launcherRestoreState.get(hot.id);
            if (hot.archived || launcherState?.archived) {
              metrics.searchOnlySessions++;
              metrics.searchOnlyHotJsonBytes += rawBytes;
              // Search-data-only: skip JSONL frozen log entirely
              sessions.push(this.buildSearchDataOnlySession(hot, launcherState));
            } else {
              const session = await this.restoreSession(hot, rawBytes, metrics).catch((error: unknown) => {
                if (Object.hasOwn(hot, "_historyRef") || error instanceof SessionHistoryError)
                  return this.withoutHistory(hot, sessionId, error);
                throw error;
              });
              sessions.push(session);
            }
          });
        } catch {
          // Skip corrupt files
          metrics.skippedSessions++;
        }
      }
    } catch {
      // Dir doesn't exist yet
    }
    if (metrics.totalSessions > 0 || metrics.skippedSessions > 0) {
      this.logRestoreMetrics(metrics);
    }
    return sessions;
  }

  /**
   * Set the archived flag on a persisted session. Archiving also extracts search excerpts and
   * saves the session's activity record, while the full history is loaded anyway.
   */
  async setArchived(sessionId: string, archived: boolean): Promise<boolean> {
    const change = (session: PersistedSession) => {
      session.archived = archived;
      session.archivedAt = archived ? Date.now() : undefined;
      if (archived) session._searchExcerpts = SessionStore.extractSearchExcerpts(session.messageHistory);
    };
    const session = await this.updateSaved(sessionId, change, async (session) => {
      if (!archived) return;
      const record = buildSessionActivityRecord(session.messageHistory, session.state.isOrchestrator === true);
      await this.saveActivityRecord(sessionId, record).catch((error) =>
        console.warn(`[session-store] Failed to save the activity record of ${sessionId}:`, error),
      );
    });
    return session !== null;
  }

  /**
   * Changes a session's saved copy, for a change that needs more of it than the server holds. Loading, changing and
   * saving it are one step in the session's order of saves, so no older copy replaces a newer save. `change` returns
   * false to leave the file as it is; `afterSave` is part of the step. Resolves to the saved session, or null when
   * there is none to change.
   */
  async updateSaved(
    sessionId: string,
    change: (session: PersistedSession) => void | false,
    afterSave?: (session: PersistedSession) => Promise<void>,
  ): Promise<PersistedSession | null> {
    // Commit already accepted debounced state first. A later timer must not restore an older snapshot.
    const pending = this.pendingSaves.get(sessionId);
    if (pending) this.saveSync(pending);
    return this.withSession(sessionId, async () => {
      // The files of a session whose history cannot be read stay as they are.
      if (this.unreadable.has(sessionId)) return null;
      // A save that failed is newer than the file. Without it, this change would save the older state over it.
      const failed = this.failedSaves.get(sessionId);
      if (failed) await this.writeSnapshot(failed);
      const session = await this.loadOwned(sessionId);
      if (!session || change(session) === false) return session;
      await this.writeSnapshot(session);
      // A session held without its history counts none; its next save must still notice when this one gets shorter.
      const requested = this.requestedHistoryLengths.get(sessionId) ?? 0;
      this.requestedHistoryLengths.set(sessionId, Math.max(requested, session.messageHistory.length));
      await afterSave?.(session);
      return session;
    });
  }

  /** The activity record saved when the session was archived, or null when there is none. */
  async loadActivityRecord(sessionId: string): Promise<SessionActivityRecord | null> {
    let raw: string;
    try {
      raw = await readFile(this.activityRecordPath(sessionId), "utf-8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    const record = JSON.parse(raw) as SessionActivityRecord;
    return record.version === SESSION_ACTIVITY_RECORD_VERSION ? record : null;
  }

  async saveActivityRecord(sessionId: string, record: SessionActivityRecord): Promise<void> {
    await mkdir(join(this.dir, ACTIVITY_RECORD_DIR), { recursive: true });
    await replaceSessionFile(this.activityRecordPath(sessionId), [JSON.stringify(record)]);
  }

  private activityRecordPath(sessionId: string): string {
    // A subfolder, because startup reads every `.json` file in the sessions folder as a session.
    return join(this.dir, ACTIVITY_RECORD_DIR, `${sessionId}.json`);
  }

  /** Flush accepted state, including writes queued while earlier saves settle. Reject on unsaved data. */
  async flushAll(): Promise<void> {
    do {
      for (const timer of this.debounceTimers.values()) clearTimeout(timer);
      const pending = [...this.pendingSaves.values()];
      this.debounceTimers.clear();
      this.pendingSaves.clear();
      for (const session of pending) this.saveSync(session);
      await Promise.allSettled([...this.inflightWrites]);
      // Saves reuse unfinished-turn rows without reading every one, so an edit nobody reported could still be
      // unsaved; read them all once before the process ends.
      for (const [sessionId, saved] of this.savedRows) {
        if (!saved.unread || this.failedSaves.has(sessionId)) continue;
        this.enqueueWrite(sessionId, async () => {
          // A newer save may have been waiting ahead of this one; what it saved is what is read again.
          const latest = this.savedRows.get(sessionId);
          if (latest?.unread) await this.writeSnapshot(latest.payload, undefined, { readAll: true });
        });
      }
      await Promise.allSettled([...this.inflightWrites]);
    } while (this.pendingSaves.size > 0 || this.inflightWrites.size > 0);
    if (this.persistenceFailures.size > 0) {
      throw new AggregateError(
        [...this.persistenceFailures.values()],
        `Unsaved session state: ${[...this.persistenceFailures.keys()].join(", ")}`,
      );
    }
  }

  /** Remove a session's files from disk (hot JSON + frozen log). */
  remove(sessionId: string): void {
    this.cancelDebouncedSave(sessionId);
    this.enqueueWrite(sessionId, async () => {
      const generations = (await readdir(this.dir)).filter(
        (name) =>
          name.startsWith(`${sessionId}.history-`) &&
          /^[0-9a-f-]{36}\.data$/.test(name.slice(`${sessionId}.history-`.length)),
      );
      for (const path of [
        this.filePath(sessionId),
        this.frozenLogPath(sessionId),
        this.activityRecordPath(sessionId),
        ...generations.map((name) => join(this.dir, name)),
      ]) {
        try {
          await unlink(path);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      }
      this.historyJournal.release(sessionId);
      this.historyReferences.delete(sessionId);
      (await this.diskHistoryHints)?.delete(sessionId);
      this.frozenCounts.delete(sessionId);
      this.frozenToolResultCounts.delete(sessionId);
      this.frozenLogs.delete(sessionId);
      this.savedHistorySizes.delete(sessionId);
      this.unreadable.delete(sessionId);
      this.archiveFields.delete(sessionId);
      this.savedRows.delete(sessionId);
      this.requestedHistoryLengths.delete(sessionId);
      this.failedSaves.delete(sessionId);
      this.persistenceFailures.delete(`hot:${sessionId}`);
      this.persistenceFailures.delete(`frozen:${sessionId}`);
    });
  }

  /** Persist launcher state (`launcher.json`, see `LauncherStateFile`). */
  saveLauncher(data: unknown): void {
    const p = this.launcherFile
      .save(data)
      .then(() => {
        this.persistenceFailures.delete("launcher");
      })
      .catch((err) => {
        this.persistenceFailures.set("launcher", err);
        console.error("[session-store] Failed to save launcher state:", err);
      })
      .finally(() => {
        this.inflightWrites.delete(p);
      });
    this.inflightWrites.add(p);
  }

  /** Load launcher state. */
  async loadLauncher<T>(): Promise<T | null> {
    return this.launcherFile.load<T>();
  }

  /**
   * The lowest number a new session may take; 0 when unset. Sessions that
   * moved here from another coordinator without their archived predecessors
   * keep counting from the old maximum, so no #N is reused.
   */
  async loadSessionNumberFloor(): Promise<number> {
    try {
      const { next } = JSON.parse(await readFile(join(this.dir, SESSION_NUMBERS_FILE), "utf-8")) as { next?: unknown };
      return Number.isInteger(next) ? (next as number) : 0;
    } catch {
      return 0;
    }
  }

  get directory(): string {
    return this.dir;
  }
}
