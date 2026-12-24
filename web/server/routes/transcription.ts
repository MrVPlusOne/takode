import { readAnnotationVoiceContext, type AnnotationVoiceContext } from "../../shared/annotation-voice-context.js";
import { Hono } from "hono";
import { streamSSE, type SSEStreamingApi } from "hono/streaming";
import {
  transcribeWithOpenai,
  getTranscriptionStatus,
  resolveAudioUploadFormat,
  resolveOpenAIKey,
  sanitizeTranscriptionKeywords,
} from "../transcription.js";
import {
  enhanceTranscript,
  enhanceTranscriptFromReplayContext,
  addTranscriptionLogEntry,
  addTranscriptionReplayVariant,
  attachTranscriptionFrontendTiming,
  applyVoiceEdit,
  applyVoiceAppend,
  getTranscriptionReplaySource,
  type TranscriptionClientTiming,
  type TranscriptionFrontendTimingEvent,
  type TranscriptionFrontendTimingReport,
  type TranscriptionRecordingTiming,
  type TranscriptionReplaySource,
  type TranscriptionServerTiming,
  type TranscriptionUiTiming,
} from "../transcription-enhancer.js";
import { buildSttPrompt, buildTranscriptionContext } from "../transcription-prompts.js";
import { loadDictationScreenshots, readScreenshotIds, screenshotsInTime } from "../transcription-screenshots.js";
import * as sessionNames from "../session-names.js";
import { DEFAULT_TRANSCRIPTION_ENHANCEMENT_MODEL } from "../../shared/transcription-models.js";
import { GPT_TRANSCRIBE_STT_MODEL, getSettings } from "../settings-manager.js";
import type { RouteContext } from "./context.js";
import type { BrowserIncomingMessage } from "../session-types.js";
import type { TranscriptionSttReplayContext } from "../transcription-recordings.js";
import { buildProjectedThreadEntries } from "../../shared/thread-window.js";
import { normalizeThreadTarget } from "../../shared/thread-routing.js";
import { readVoiceResultTarget, type VoiceResultTarget } from "../../shared/voice-results.js";
import { addPendingVoiceResult } from "../bridge/session-drafts-controller.js";
import { collectActivityDocuments, loadSessionSpaces } from "../activity-documents.js";
import { buildActivityStream } from "../activity-stream.js";
import { listQuests } from "../quest-store.js";
import { getQuestSessionSpaceSlug, normalizeQuestSessionSpaceSlug } from "../quest-session-space.js";
import {
  buildWorkspaceVocabulary,
  rankTermsFor,
  recentActivityLines,
  sttVocabulary,
  ACTIVITY_HOURS,
  TERM_HOURS,
  WorkspaceVocabularyCache,
  type TranscriptionWorkspaceContext,
} from "../transcription-workspace-context.js";
import { learnMisheardPhrases } from "../transcription-misheard-phrases.js";

const TRANSCRIPTION_FOCUSED_CONTEXT_MAX_CHARS = 4000;
/** The workspace terms change by about one word an hour, so a rebuild every 10 minutes is plenty. */
const VOCABULARY_CACHE_MS = 10 * 60_000;
type TranscriptionMode = "dictation" | "edit" | "append";
type TranscriptionProgressPhase =
  | "transcribing"
  | "finalizing"
  | "enhancing"
  | "editing"
  | "appending"
  | "complete"
  | "error";
type TranscriptionFrontendTimingPhase =
  | "preparing"
  | "transcribing"
  | "finalizing"
  | "enhancing"
  | "editing"
  | "appending"
  | "complete"
  | "error";

type ReplayValidationError = { error: string; status: 400 | 404 | 409 | 410 };

interface TranscriptionProgressTiming {
  uploadDurationMs?: number;
  sttDurationMs?: number;
  enhancementDurationMs?: number;
  audioSizeBytes?: number;
  audioMimeType?: string | null;
  audioFileName?: string | null;
  serverTiming?: TranscriptionServerTiming;
}

interface TranscriptionProgressResult {
  mode?: TranscriptionMode;
  text: string;
  rawText?: string;
  instructionText?: string;
  backend: string;
  enhanced: boolean;
  timing?: TranscriptionProgressTiming;
}

const FRONTEND_TIMING_MAX_EVENTS = 100;
const FRONTEND_TIMING_PHASES = new Set<TranscriptionFrontendTimingPhase>([
  "preparing",
  "transcribing",
  "finalizing",
  "enhancing",
  "editing",
  "appending",
  "complete",
  "error",
]);
const FRONTEND_TIMING_VISIBLE_PHASES = new Set<Exclude<TranscriptionFrontendTimingPhase, "complete" | "error">>([
  "preparing",
  "transcribing",
  "finalizing",
  "enhancing",
  "editing",
  "appending",
]);
const FRONTEND_TIMING_SOURCES = new Set(["client", "sse", "websocket"]);
const FRONTEND_TIMING_STATUSES = new Set(["success", "error"]);

function normalizeFiniteMs(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined;
  return Math.round(value);
}

function normalizeTimestampMs(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined;
  return Math.round(value);
}

function normalizeServerTiming(value: unknown): TranscriptionServerTiming | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const body = value as Record<string, unknown>;
  const timing: TranscriptionServerTiming = {};
  for (const key of [
    "bodyReadDurationMs",
    "contextBuildDurationMs",
    "ssePhaseWriteDurationMs",
    "sttCompleteWriteDurationMs",
    "resultReadyDurationMs",
    "resultWriteDurationMs",
    "serverTotalDurationMs",
  ] as const) {
    const normalized = normalizeFiniteMs(body[key]);
    if (normalized !== undefined) timing[key] = normalized;
  }
  const uploadFormatMimeType = normalizeStringField(body.uploadFormatMimeType);
  if (uploadFormatMimeType) timing.uploadFormatMimeType = uploadFormatMimeType;
  const uploadFormatExtension = normalizeStringField(body.uploadFormatExtension, 20);
  if (uploadFormatExtension) timing.uploadFormatExtension = uploadFormatExtension;
  return Object.keys(timing).length > 0 ? timing : undefined;
}

function normalizeFrontendTimingEvent(value: unknown): TranscriptionFrontendTimingEvent | null {
  if (!value || typeof value !== "object") return null;
  const event = value as Record<string, unknown>;
  const phase = event.phase;
  const source = event.source;
  const eventTimestamp = normalizeTimestampMs(event.eventTimestamp);
  const clientTimestamp = normalizeTimestampMs(event.clientTimestamp);
  const elapsedMs = normalizeFiniteMs(event.elapsedMs);
  if (
    typeof phase !== "string" ||
    !FRONTEND_TIMING_PHASES.has(phase as TranscriptionFrontendTimingPhase) ||
    typeof source !== "string" ||
    !FRONTEND_TIMING_SOURCES.has(source) ||
    eventTimestamp === undefined ||
    clientTimestamp === undefined ||
    elapsedMs === undefined
  ) {
    return null;
  }

  const normalized: TranscriptionFrontendTimingEvent = {
    phase: phase as TranscriptionFrontendTimingPhase,
    source: source as "client" | "sse" | "websocket",
    eventTimestamp,
    clientTimestamp,
    elapsedMs,
  };
  const uploadDurationMs = normalizeFiniteMs(event.uploadDurationMs);
  if (uploadDurationMs !== undefined) normalized.uploadDurationMs = uploadDurationMs;
  const sttDurationMs = normalizeFiniteMs(event.sttDurationMs);
  if (sttDurationMs !== undefined) normalized.sttDurationMs = sttDurationMs;
  const enhancementDurationMs = normalizeFiniteMs(event.enhancementDurationMs);
  if (enhancementDurationMs !== undefined) normalized.enhancementDurationMs = enhancementDurationMs;
  const serverTiming = normalizeServerTiming(event.serverTiming);
  if (serverTiming) normalized.serverTiming = serverTiming;
  return normalized;
}

function normalizeFrontendPhaseDurations(value: unknown): TranscriptionFrontendTimingReport["phaseDurationsMs"] | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const durations: TranscriptionFrontendTimingReport["phaseDurationsMs"] = {};
  for (const [phase, duration] of Object.entries(value)) {
    if (!FRONTEND_TIMING_VISIBLE_PHASES.has(phase as Exclude<TranscriptionFrontendTimingPhase, "complete" | "error">)) {
      continue;
    }
    const normalizedDuration = normalizeFiniteMs(duration);
    if (normalizedDuration !== undefined) {
      durations[phase as keyof TranscriptionFrontendTimingReport["phaseDurationsMs"]] = normalizedDuration;
    }
  }
  return durations;
}

function normalizeStringField(value: unknown, maxLength = 200): string | null | undefined {
  if (value === null) return null;
  if (typeof value !== "string") return undefined;
  return value.slice(0, maxLength);
}

function normalizeBooleanField(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function normalizeRecordingState(value: unknown): "inactive" | "recording" | "paused" | undefined {
  return value === "inactive" || value === "recording" || value === "paused" ? value : undefined;
}

function normalizeRecordingTiming(value: unknown): TranscriptionRecordingTiming | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const body = value as Record<string, unknown>;
  const startedAt = normalizeTimestampMs(body.startedAt);
  const blobReadyAt = normalizeTimestampMs(body.blobReadyAt);
  const chunkCount = normalizeFiniteMs(body.chunkCount);
  const chunkBytes = normalizeFiniteMs(body.chunkBytes);
  const blobBytes = normalizeFiniteMs(body.blobBytes);
  if (
    startedAt === undefined ||
    blobReadyAt === undefined ||
    chunkCount === undefined ||
    chunkBytes === undefined ||
    blobBytes === undefined
  ) {
    return undefined;
  }
  const timing: TranscriptionRecordingTiming = { startedAt, blobReadyAt, chunkCount, chunkBytes, blobBytes };
  for (const key of [
    "recorderStartedAt",
    "stopRequestedAt",
    "firstDataAvailableAt",
    "lastDataAvailableAt",
    "stopEventAt",
  ] as const) {
    const normalized = normalizeTimestampMs(body[key]);
    if (normalized !== undefined) timing[key] = normalized;
  }
  for (const key of [
    "recordingDurationMs",
    "stopToBlobReadyMs",
    "blobBuildDurationMs",
    "timesliceMs",
    "encodedBlobDurationMs",
    "audioBitsPerSecond",
    "trackEndedEventCount",
    "trackMuteEventCount",
    "trackUnmuteEventCount",
    "micOpenMs",
  ] as const) {
    const normalized = normalizeFiniteMs(body[key]);
    if (normalized !== undefined) timing[key] = normalized;
  }
  const firstTrackEventAt = normalizeTimestampMs(body.firstTrackEventAt);
  if (firstTrackEventAt !== undefined) timing.firstTrackEventAt = firstTrackEventAt;
  for (const key of ["selectedMimeType", "recorderMimeType", "blobMimeType"] as const) {
    const normalized = normalizeStringField(body[key]);
    if (normalized !== undefined) timing[key] = normalized;
  }
  for (const key of [
    "requestDataError",
    "audioTrackStatesAtStart",
    "audioTrackStatesAtStop",
    "audioInputLabel",
    "meterRestarts",
  ] as const) {
    const normalized = normalizeStringField(body[key]);
    if (normalized !== undefined && normalized !== null) timing[key] = normalized;
  }
  for (const key of ["audioTrackMutedAtStart", "audioTrackMutedAtStop", "requestDataBeforeStop"] as const) {
    const normalized = normalizeBooleanField(body[key]);
    if (normalized !== undefined) timing[key] = normalized;
  }
  if (
    body.stopReason === "manual" ||
    body.stopReason === "cancelled" ||
    body.stopReason === "unmount" ||
    body.stopReason === "error"
  ) {
    timing.stopReason = body.stopReason;
  }
  for (const key of [
    "recorderStateAtStart",
    "recorderStateAfterStart",
    "recorderStateAtStopRequest",
    "recorderStateAtStopEvent",
  ] as const) {
    const normalized = normalizeRecordingState(body[key]);
    if (normalized !== undefined) timing[key] = normalized;
  }
  if (body.micRequest === "picked" || body.micRequest === "phone" || body.micRequest === "system") {
    timing.micRequest = body.micRequest;
  }
  if (body.pageVisibility === "visible" || body.pageVisibility === "hidden" || body.pageVisibility === "prerender") {
    timing.pageVisibility = body.pageVisibility;
  }
  return timing;
}

function normalizeClientTiming(value: unknown): TranscriptionClientTiming | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const body = value as Record<string, unknown>;
  const transport = body.transport;
  const requestConstructedAt = normalizeTimestampMs(body.requestConstructedAt);
  const fetchStartAt = normalizeTimestampMs(body.fetchStartAt);
  const requestBodyBytes = normalizeFiniteMs(body.requestBodyBytes);
  if (
    (transport !== "raw" && transport !== "multipart") ||
    requestConstructedAt === undefined ||
    fetchStartAt === undefined ||
    requestBodyBytes === undefined
  ) {
    return undefined;
  }
  const timing: TranscriptionClientTiming = { transport, requestConstructedAt, fetchStartAt, requestBodyBytes };
  for (const key of [
    "responseStartAt",
    "firstChunkAt",
    "webSocketResultAt",
    "resultEventAt",
    "resultReturnedAt",
  ] as const) {
    const normalized = normalizeTimestampMs(body[key]);
    if (normalized !== undefined) timing[key] = normalized;
  }
  for (const key of ["responseStartDelayMs", "firstChunkDelayMs", "resultStreamDurationMs"] as const) {
    const normalized = normalizeFiniteMs(body[key]);
    if (normalized !== undefined) timing[key] = normalized;
  }
  const audioMimeType = normalizeStringField(body.audioMimeType);
  if (audioMimeType !== undefined) timing.audioMimeType = audioMimeType;
  const audioFileName = normalizeStringField(body.audioFileName);
  if (audioFileName !== undefined) timing.audioFileName = audioFileName;
  if (body.resultDeliverySource === "sse" || body.resultDeliverySource === "websocket") {
    timing.resultDeliverySource = body.resultDeliverySource;
  }
  return timing;
}

function normalizeUiTiming(value: unknown): TranscriptionUiTiming | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const body = value as Record<string, unknown>;
  const timing: TranscriptionUiTiming = {};
  for (const key of ["apiResolvedAt", "applyStartedAt", "applyCompletedAt", "nextPaintAt"] as const) {
    const normalized = normalizeTimestampMs(body[key]);
    if (normalized !== undefined) timing[key] = normalized;
  }
  for (const key of ["apiElapsedMs", "applyDurationMs", "applyToNextPaintMs"] as const) {
    const normalized = normalizeFiniteMs(body[key]);
    if (normalized !== undefined) timing[key] = normalized;
  }
  return Object.keys(timing).length > 0 ? timing : undefined;
}

function normalizeFrontendTimingReport(value: unknown): TranscriptionFrontendTimingReport | null {
  if (!value || typeof value !== "object") return null;
  const body = value as Record<string, unknown>;
  const requestId = typeof body.requestId === "string" ? body.requestId.trim() : "";
  const sessionId = typeof body.sessionId === "string" && body.sessionId.trim() ? body.sessionId.trim() : null;
  const mode = body.mode;
  const status = body.status;
  const startedAt = normalizeTimestampMs(body.startedAt);
  const completedAt = normalizeTimestampMs(body.completedAt);
  const totalElapsedMs = normalizeFiniteMs(body.totalElapsedMs);
  const phaseDurationsMs = normalizeFrontendPhaseDurations(body.phaseDurationsMs);
  const rawEvents = Array.isArray(body.events) ? body.events.slice(0, FRONTEND_TIMING_MAX_EVENTS) : null;

  if (
    !requestId ||
    requestId.length > 200 ||
    (mode !== undefined && mode !== "dictation" && mode !== "edit" && mode !== "append") ||
    typeof status !== "string" ||
    !FRONTEND_TIMING_STATUSES.has(status) ||
    startedAt === undefined ||
    completedAt === undefined ||
    totalElapsedMs === undefined ||
    !phaseDurationsMs ||
    !rawEvents
  ) {
    return null;
  }

  const events = rawEvents.map(normalizeFrontendTimingEvent);
  if (events.some((event) => event === null)) return null;
  const recordingTiming = normalizeRecordingTiming(body.recordingTiming);
  const clientTiming = normalizeClientTiming(body.clientTiming);
  const uiTiming = normalizeUiTiming(body.uiTiming);

  return {
    requestId,
    sessionId,
    ...(mode === "dictation" || mode === "edit" || mode === "append" ? { mode } : {}),
    status: status as "success" | "error",
    startedAt,
    completedAt,
    totalElapsedMs,
    phaseDurationsMs,
    events: events as TranscriptionFrontendTimingEvent[],
    ...(recordingTiming ? { recordingTiming } : {}),
    ...(clientTiming ? { clientTiming } : {}),
    ...(uiTiming ? { uiTiming } : {}),
  };
}

export function createTranscriptionRoutes(ctx: RouteContext) {
  const api = new Hono();
  const { launcher, wsBridge, imageStore } = ctx;

  // ─── Audio transcription ─────────────────────────────────────────────

  /**
   * Get names of recent non-archived sessions (excluding the given session).
   * Sorted by last activity (most recent first), limited to `limit` entries.
   */
  function getRecentSessionNames(excludeSessionId: string, limit: number): string[] {
    const allSessions = launcher.listSessions();
    const allNames = sessionNames.getAllNames();
    return allSessions
      .filter((s) => s.sessionId !== excludeSessionId && !s.archived && allNames[s.sessionId])
      .sort((a, b) => (b.lastActivityAt ?? b.createdAt) - (a.lastActivityAt ?? a.createdAt))
      .slice(0, limit)
      .map((s) => allNames[s.sessionId]);
  }

  function normalizeTranscriptionThreadKey(rawThreadKey: string | undefined): string | undefined {
    if (!rawThreadKey) return undefined;
    const trimmed = rawThreadKey.trim().toLowerCase();
    if (trimmed === "all") return "main";
    return normalizeThreadTarget(trimmed)?.threadKey;
  }

  function normalizeTranscriptionThreadTitle(rawThreadTitle: string | undefined): string | undefined {
    const trimmed = rawThreadTitle?.trim().replace(/\s+/g, " ");
    return trimmed ? trimmed.slice(0, 300) : undefined;
  }

  function normalizeTranscriptionFocusedContext(rawFocusedContext: string | undefined): string | undefined {
    const trimmed = rawFocusedContext
      ?.trim()
      .replace(/\r\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n");
    return trimmed ? trimmed.slice(0, TRANSCRIPTION_FOCUSED_CONTEXT_MAX_CHARS) : undefined;
  }

  function buildThreadScopedTranscriptionHistory(
    history: BrowserIncomingMessage[] | null,
    threadKey: string | undefined,
  ): BrowserIncomingMessage[] | null {
    if (!history || !threadKey) return history;

    // Let the prompt builder apply its own hint budget after filtering tool-only
    // and system-noise entries; a recent thread window can contain no hint text.
    return buildProjectedThreadEntries(history, threadKey).map((entry) => entry.message);
  }

  /**
   * The dictating session's context. A leader's conversation is cut to the dictated thread and keeps every
   * reply (each one is addressed to the user); other sessions have one conversation, whatever thread key
   * the browser sends.
   */
  function getTranscriptionSessionContext(
    sessionId: string | undefined,
    threadKey: string | undefined,
    threadTitle: string | undefined,
  ) {
    if (!sessionId) {
      return {
        messageHistory: null,
        everyReply: false,
        taskHistory: [],
        sessionName: undefined,
        threadTitle: undefined,
        activeSessionNames: undefined,
      };
    }

    const session = wsBridge.getSession(sessionId);
    const leaderThread = launcher.getSession(sessionId)?.isOrchestrator ? threadKey : undefined;
    const activeSessionNames = getRecentSessionNames(sessionId, 20);
    return {
      messageHistory: buildThreadScopedTranscriptionHistory(session?.messageHistory ?? null, leaderThread),
      everyReply: !!leaderThread,
      taskHistory: session?.taskHistory ?? [],
      sessionName: sessionNames.getName(sessionId),
      threadTitle,
      activeSessionNames: activeSessionNames.length > 0 ? activeSessionNames : undefined,
    };
  }

  /** Quest titles and key terms per session space, reused for a while: they change slowly and take the longest to build. */
  const vocabularyCache = new WorkspaceVocabularyCache(VOCABULARY_CACHE_MS);

  /**
   * Recent quests, activity and terms from the session's space. The activity is read fresh for every
   * dictation; `excludeThreadKey` drops the thread being dictated into, whose conversation the prompts
   * already carry.
   */
  async function getTranscriptionWorkspace(
    sessionId: string | undefined,
    excludeThreadKey: string | undefined,
  ): Promise<TranscriptionWorkspaceContext | undefined> {
    if (!sessionId) return undefined;
    const workspace = await loadWorkspaceVocabulary(sessionId);
    const [vocabulary, activity] = await Promise.all([workspace.vocabulary, workspace.activitySince(ACTIVITY_HOURS)]);
    const exclude = excludeThreadKey ? { sessionId, threadKey: excludeThreadKey } : undefined;
    return { ...vocabulary, activity: recentActivityLines(activity, exclude) };
  }

  /**
   * The session space's quest titles and key terms (built when missing, see WorkspaceVocabularyCache), and
   * a reader of the space's activity.
   */
  async function loadWorkspaceVocabulary(sessionId: string) {
    const { spaceOf } = await loadSessionSpaces(ctx);
    const space = spaceOf(sessionId);
    const resolveSessionSpaceSlug = (id: string) => launcher.getSession(id)?.memorySessionSpaceSlug;
    const defaultSessionSpaceSlug = launcher.getMemorySessionSpaceSlug();
    const questSpace = normalizeQuestSessionSpaceSlug(resolveSessionSpaceSlug(sessionId) ?? defaultSessionSpaceSlug);
    const now = Date.now();
    // Archived sessions come from their saved activity records; one without a record is skipped, since
    // reading its whole history would slow dictation.
    const activitySince = async (hours: number) => {
      const since = now - hours * 3600_000;
      const { documents } = await collectActivityDocuments(ctx, {
        spaceOf,
        spaces: [space],
        since,
        loadArchived: false,
      });
      return buildActivityStream({ documents, since, until: now, textLimit: 2000 });
    };

    // The terms leave out the user's vocabulary, so a Settings edit rebuilds them right away.
    const customVocabulary = getSettings().transcriptionConfig.customVocabulary ?? "";
    const vocabulary = vocabularyCache.get(`${space}\n${questSpace ?? ""}`, customVocabulary, async () => {
      const quests = (await listQuests()).filter(
        (quest) => getQuestSessionSpaceSlug(quest, { resolveSessionSpaceSlug, defaultSessionSpaceSlug }) === questSpace,
      );
      const [activity, misheard] = await Promise.all([
        activitySince(TERM_HOURS),
        learnMisheardPhrases({ now, inSpace: (id) => spaceOf(id) === space }),
      ]);
      return { ...buildWorkspaceVocabulary({ quests, activity, now, customVocabulary }), misheard };
    });
    return { vocabulary, activitySince };
  }

  function emitTranscriptionProgress({
    sessionId,
    requestId,
    phase,
    mode,
    timing,
    result,
    earlyText,
    error,
  }: {
    sessionId: string | undefined;
    requestId: string | undefined;
    phase: TranscriptionProgressPhase;
    mode?: TranscriptionMode;
    timing?: TranscriptionProgressTiming;
    result?: TranscriptionProgressResult;
    /** The raw transcript the browser shows while the cleanup runs (see showRawTranscriptFirst). */
    earlyText?: string;
    error?: string;
  }): void {
    if (!sessionId || !requestId) return;
    wsBridge.broadcastToSession(sessionId, {
      type: "transcription_progress",
      requestId,
      phase,
      mode,
      timestamp: Date.now(),
      ...(timing ? { timing } : {}),
      ...(result ? { result } : {}),
      ...(earlyText ? { earlyText } : {}),
      ...(error ? { error } : {}),
    });
  }

  function parseLogLocator(raw: string): string | number | null {
    if (/^r_[A-Za-z0-9_-]+$/.test(raw)) return raw;
    const id = Number(raw);
    return Number.isInteger(id) && id > 0 ? id : null;
  }

  function normalizeReplayModel(value: unknown): string {
    return typeof value === "string" ? value.trim() : "";
  }

  function normalizeReplayEnhancementMode(value: unknown): "default" | "bullet" {
    return value === "bullet" ? "bullet" : "default";
  }

  function buildReplayInputContext({
    threadKey,
    threadTitle,
    focusedContext,
    composerText,
    sessionContext,
  }: {
    threadKey?: string;
    threadTitle?: string;
    focusedContext?: string;
    composerText?: string;
    sessionContext: ReturnType<typeof getTranscriptionSessionContext>;
  }) {
    return {
      ...(threadKey ? { threadKey } : {}),
      ...(threadTitle ? { threadTitle } : {}),
      ...(focusedContext ? { focusedContext } : {}),
      ...(composerText ? { composerText } : {}),
      ...(sessionContext.sessionName ? { sessionName: sessionContext.sessionName } : {}),
      ...(sessionContext.activeSessionNames?.length ? { activeSessionNames: sessionContext.activeSessionNames } : {}),
      ...(sessionContext.taskHistory.length
        ? { taskTitles: sessionContext.taskHistory.map((task) => task.title) }
        : {}),
    };
  }

  function buildEnhancementReplayContext({
    mode,
    composerText,
    annotationContext,
    focusedContext,
    sessionContext,
    config,
    workspace,
    screenshotIds,
  }: {
    mode: TranscriptionMode;
    composerText?: string;
    annotationContext?: AnnotationVoiceContext;
    focusedContext?: string;
    sessionContext: ReturnType<typeof getTranscriptionSessionContext>;
    config: ReturnType<typeof getSettings>["transcriptionConfig"];
    workspace?: TranscriptionWorkspaceContext;
    screenshotIds: string[];
  }) {
    const extra = {
      mode,
      ...(composerText ? { composerText } : {}),
      ...(annotationContext ? { annotationContext } : {}),
      taskTitles: sessionContext.taskHistory.map((task) => task.title),
      ...(sessionContext.sessionName ? { sessionName: sessionContext.sessionName } : {}),
      ...(sessionContext.threadTitle ? { threadTitle: sessionContext.threadTitle } : {}),
      ...(focusedContext ? { focusedContext } : {}),
      ...(sessionContext.activeSessionNames?.length ? { activeSessionNames: sessionContext.activeSessionNames } : {}),
      ...(config.customVocabulary ? { customVocabulary: config.customVocabulary } : {}),
      ...(workspace ? { workspace } : {}),
      ...(screenshotIds.length ? { screenshotIds } : {}),
    };
    return {
      version: 1 as const,
      mode,
      enhancementMode: config.enhancementMode ?? "default",
      model: config.enhancementModel || DEFAULT_TRANSCRIPTION_ENHANCEMENT_MODEL,
      conversationContext: sessionContext.messageHistory
        ? buildTranscriptionContext(sessionContext.messageHistory, { everyReply: sessionContext.everyReply })
        : "",
      extra,
    };
  }

  // ─── Enhancement tester (debug tool) ───────────────────────────────

  /**
   * Run the enhancement pipeline on raw text without recording audio.
   * Used by the Settings page "Enhancement Tester" panel.
   */
  api.post("/transcription/test-enhance", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const text = typeof body.text === "string" ? body.text.trim() : "";
    const mode = body.mode === "bullet" ? "bullet" : "default";
    const sessionId = typeof body.sessionId === "string" ? body.sessionId : undefined;

    if (!text) {
      return c.json({ error: "text is required" }, 400);
    }

    const apiKey = resolveOpenAIKey();
    if (!apiKey) {
      return c.json(
        { error: "No OpenAI API key configured. Set it in Settings → API Keys, or set OPENAI_API_KEY." },
        400,
      );
    }

    const settings = getSettings();
    // Override config to force enhancement on with the requested mode
    const config = {
      ...settings.transcriptionConfig,
      enhancementEnabled: true,
      enhancementMode: mode as "default" | "bullet",
    };

    // Gather session context if available
    let history = sessionId ? (wsBridge.getSession(sessionId)?.messageHistory ?? null) : null;
    const extra: Parameters<typeof enhanceTranscript>[4] = {
      mode: "dictation",
      customVocabulary: settings.transcriptionConfig.customVocabulary || undefined,
    };
    if (sessionId) {
      const taskHistory = wsBridge.getSession(sessionId)?.taskHistory ?? [];
      extra.taskTitles = taskHistory.map((t) => t.title);
      extra.sessionName = sessionNames.getName(sessionId);
      const otherNames = getRecentSessionNames(sessionId, 20);
      if (otherNames.length > 0) extra.activeSessionNames = otherNames;
    }

    try {
      const result = await enhanceTranscript(text, history, config, apiKey, extra);
      return c.json({
        enhanced: result.text,
        wasEnhanced: result.enhanced,
        debug: result._debug
          ? {
              model: result._debug.model,
              systemPrompt: result._debug.systemPrompt,
              userMessage: result._debug.userMessage,
              durationMs: result._debug.durationMs,
              skipReason: result._debug.skipReason,
            }
          : null,
      });
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      return c.json({ error: `Enhancement failed: ${msg}` }, 500);
    }
  });

  // ─── Audio transcription ─────────────────────────────────────────────

  api.get("/transcribe/status", (c) => {
    return c.json(getTranscriptionStatus());
  });

  // Sent when recording starts, so the session space's terms are built while the user speaks rather
  // than after the recording ends.
  api.post("/transcribe/prepare", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const sessionId = typeof body.sessionId === "string" ? body.sessionId : undefined;
    if (sessionId) {
      loadWorkspaceVocabulary(sessionId)
        .then((workspace) => workspace.vocabulary)
        .catch((error: unknown) => console.warn("[transcription] Workspace terms could not be prepared:", error));
    }
    return c.json({ ok: true });
  });

  api.post("/transcribe/frontend-timing", async (c) => {
    const report = normalizeFrontendTimingReport(await c.req.json().catch(() => null));
    if (!report) return c.json({ error: "Invalid frontend transcription timing report" }, 400);
    const result = await attachTranscriptionFrontendTiming(report);
    return c.json({ ok: true, ...result });
  });

  async function validateReplaySource(
    locator: string | number,
  ): Promise<TranscriptionReplaySource | ReplayValidationError> {
    const source = await getTranscriptionReplaySource(locator);
    if (!source) return { error: "Transcription log entry not found", status: 404 };
    if (source.recordingDeletedAt) return { error: "Source recording was deleted", status: 410 };
    if (!source.recordingDirectoryPath) return { error: "Source recording is not available", status: 409 };
    if (source.recordingPersistenceError) return { error: source.recordingPersistenceError, status: 409 };
    if (!source.audioBytes.length) return { error: "Source audio is missing", status: 409 };
    return source;
  }

  function buildSourceSttReplayContext(source: TranscriptionReplaySource, targetModel: string) {
    const usesGptTranscribeContext = targetModel === GPT_TRANSCRIBE_STT_MODEL;
    if (source.sttReplayContext) {
      const prompt = usesGptTranscribeContext
        ? source.sttReplayContext.prompt
        : buildPromptCompatibleReplayPrompt(
            source.sttReplayContext.prompt,
            source.sttReplayContext.keywords,
            source.sttReplayContext.languageHints,
          );
      return {
        ...source.sttReplayContext,
        backend: "openai",
        model: targetModel,
        prompt,
        promptLength: prompt.length,
        usesGptTranscribeContext,
        promptIncludesCustomVocabulary: usesGptTranscribeContext
          ? source.sttReplayContext.promptIncludesCustomVocabulary
          : true,
      };
    }
    // Older failed attempts retained the prompt and language hints, but only a
    // count of vocabulary terms. Reuse saved values without inventing the terms.
    const languageHints = source.sttContext?.languageHints ?? [];
    const prompt = usesGptTranscribeContext
      ? source.sttPrompt
      : buildPromptCompatibleReplayPrompt(source.sttPrompt, [], languageHints);
    return {
      version: 1 as const,
      backend: "openai",
      model: targetModel,
      prompt,
      promptLength: prompt.length,
      usesGptTranscribeContext,
      promptIncludesCustomVocabulary: true,
      keywords: [] as string[],
      droppedKeywordCount: source.sttContext?.droppedKeywordCount ?? 0,
      languageHints,
    };
  }

  function buildPromptCompatibleReplayPrompt(prompt: string, keywords: string[], languageHints: string[]): string {
    const parts = [prompt.trim()].filter(Boolean);
    if (keywords.length > 0) {
      parts.push("Custom vocabulary: " + keywords.join(", "));
    }
    if (languageHints.length > 0) {
      parts.push("Expected input languages: " + languageHints.join(", "));
    }
    return parts.join("\n\n");
  }

  api.post("/transcription-logs/:id/retranscribe", async (c) => {
    const locator = parseLogLocator(c.req.param("id"));
    if (!locator) return c.json({ error: "Invalid ID" }, 400);
    const sourceOrError = await validateReplaySource(locator);
    if ("error" in sourceOrError) return c.json({ error: sourceOrError.error }, sourceOrError.status);
    const body = await c.req.json().catch(() => ({}));
    const settings = getSettings();
    const targetModel =
      normalizeReplayModel(body.sttModel) || settings.transcriptionConfig.sttModel || GPT_TRANSCRIBE_STT_MODEL;
    if (!targetModel) return c.json({ error: "STT model is required" }, 400);
    const apiKey = resolveOpenAIKey();
    if (!apiKey) {
      return c.json(
        { error: "No OpenAI API key configured. Set it in Settings → API Keys, or set OPENAI_API_KEY." },
        400,
      );
    }
    const sttReplayContext = buildSourceSttReplayContext(sourceOrError, targetModel);

    const sttStart = Date.now();
    try {
      const rawTranscript = await transcribeWithOpenai(
        sourceOrError.audioBytes,
        sourceOrError.audioMimeType || "",
        apiKey,
        {
          sttPrompt: sttReplayContext.prompt || undefined,
          fileName: sourceOrError.audioFileName ?? undefined,
          sttModel: targetModel,
          baseUrl: settings.transcriptionConfig.baseUrl,
          keywords: sttReplayContext.usesGptTranscribeContext ? sttReplayContext.keywords : [],
          languageHints: sttReplayContext.usesGptTranscribeContext ? sttReplayContext.languageHints : [],
        },
      );
      const sttDurationMs = Date.now() - sttStart;
      const variant = await addTranscriptionReplayVariant(locator, {
        kind: "stt_replay",
        status: "success",
        sourceLogId: sourceOrError.id,
        sourceRecordingId: sourceOrError.recordingId,
        model: targetModel,
        provider: "openai",
        sttPrompt: sttReplayContext.prompt,
        sttReplayContext,
        rawTranscript,
        timing: { sttDurationMs },
      });
      return c.json({ ok: true, variant });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const variant = await addTranscriptionReplayVariant(locator, {
        kind: "stt_replay",
        status: "error",
        sourceLogId: sourceOrError.id,
        sourceRecordingId: sourceOrError.recordingId,
        model: targetModel,
        provider: "openai",
        sttPrompt: sttReplayContext.prompt,
        sttReplayContext,
        timing: { sttDurationMs: Date.now() - sttStart },
        error: { message, phase: "transcribe" },
      });
      return c.json({ error: message, variant }, 502);
    }
  });

  api.post("/transcription-logs/:id/reenhance", async (c) => {
    const locator = parseLogLocator(c.req.param("id"));
    if (!locator) return c.json({ error: "Invalid ID" }, 400);
    const sourceOrError = await validateReplaySource(locator);
    if ("error" in sourceOrError) return c.json({ error: sourceOrError.error }, sourceOrError.status);
    if (!sourceOrError.rawTranscript.trim()) return c.json({ error: "Source raw transcript is missing" }, 409);
    if (!sourceOrError.enhancementReplayContext) {
      return c.json({ error: "Separated enhancement replay context is missing for this source recording" }, 409);
    }
    if (sourceOrError.enhancementReplayContext.mode && sourceOrError.enhancementReplayContext.mode !== "dictation") {
      return c.json({ error: "Re-enhance is supported for dictation recordings only in v1" }, 409);
    }
    const apiKey = resolveOpenAIKey();
    if (!apiKey) {
      return c.json(
        { error: "No OpenAI API key configured. Set it in Settings → API Keys, or set OPENAI_API_KEY." },
        400,
      );
    }
    const body = await c.req.json().catch(() => ({}));
    const settings = getSettings();
    const enhancementMode = normalizeReplayEnhancementMode(body.enhancementMode);
    const enhancementModel =
      normalizeReplayModel(body.enhancementModel) ||
      settings.transcriptionConfig.enhancementModel ||
      DEFAULT_TRANSCRIPTION_ENHANCEMENT_MODEL;
    const replayConfig = {
      ...settings.transcriptionConfig,
      enhancementEnabled: true,
      enhancementModel,
      enhancementMode,
    };
    const enhancementReplayContext = {
      ...sourceOrError.enhancementReplayContext,
      model: enhancementModel,
      enhancementMode,
    };
    const enhancementStart = Date.now();
    try {
      const result = await enhanceTranscriptFromReplayContext(
        sourceOrError.rawTranscript,
        sourceOrError.enhancementReplayContext.conversationContext,
        replayConfig,
        apiKey,
        {
          ...sourceOrError.enhancementReplayContext.extra,
          screenshots: await loadDictationScreenshots(
            imageStore,
            sourceOrError.sessionId,
            sourceOrError.enhancementReplayContext.extra?.screenshotIds ?? [],
          ),
        },
      );
      const enhancementDurationMs = Date.now() - enhancementStart;
      const debug = result._debug;
      if (!debug) return c.json({ error: "Enhancement replay did not return debug output" }, 500);
      const providerError = debug.skipReason?.startsWith("API error") || debug.skipReason === "Empty response from LLM";
      const variant = await addTranscriptionReplayVariant(locator, {
        kind: "enhancement_replay",
        status: providerError ? "error" : "success",
        sourceLogId: sourceOrError.id,
        sourceRecordingId: sourceOrError.recordingId,
        model: enhancementModel,
        provider: "openai",
        enhancementMode,
        enhancementReplayContext,
        rawTranscript: sourceOrError.rawTranscript,
        enhancedText: debug.enhancedText,
        systemPrompt: debug.systemPrompt,
        userMessage: debug.userMessage,
        timing: { enhancementDurationMs },
        ...(providerError ? { error: { message: debug.skipReason!, phase: "enhance" } } : {}),
      });
      if (providerError) return c.json({ error: debug.skipReason, variant }, 502);
      return c.json({ ok: true, variant });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const variant = await addTranscriptionReplayVariant(locator, {
        kind: "enhancement_replay",
        status: "error",
        sourceLogId: sourceOrError.id,
        sourceRecordingId: sourceOrError.recordingId,
        model: enhancementModel,
        provider: "openai",
        enhancementMode,
        enhancementReplayContext,
        rawTranscript: sourceOrError.rawTranscript,
        timing: { enhancementDurationMs: Date.now() - enhancementStart },
        error: { message, phase: "enhance" },
      });
      return c.json({ error: message, variant }, 502);
    }
  });

  api.post("/transcribe", async (c) => {
    const requestStart = Date.now();
    const contentType = c.req.header("content-type") || "";
    const bodyReadStartedAt = Date.now();
    let buf: Buffer;
    let audioMimeType: string | undefined;
    let audioFileName: string | undefined;
    let sessionId: string | undefined;
    let rawMode = "dictation";
    let composerText: string | undefined;
    let annotationContext: AnnotationVoiceContext | undefined;
    let rawThreadKey: string | undefined;
    let rawThreadTitle: string | undefined;
    let rawFocusedContext: string | undefined;
    let transcriptionRequestId: string | undefined;
    let rawVoiceTarget: unknown;
    let canShowEarlyText = false;
    let rawImageIds: unknown;

    if (contentType.toLowerCase().startsWith("multipart/form-data")) {
      const body = await c.req.parseBody();
      try {
        annotationContext = readAnnotationVoiceContext(
          typeof body["annotationContext"] === "string" ? JSON.parse(body["annotationContext"]) : undefined,
        );
      } catch (error) {
        return c.json({ error: error instanceof Error ? error.message : "Invalid annotation context." }, 400);
      }
      const audioFile = body["audio"];
      if (!audioFile || typeof audioFile === "string") {
        return c.json({ error: "audio field is required (multipart)" }, 400);
      }
      buf = Buffer.from(await audioFile.arrayBuffer());
      audioMimeType = audioFile.type;
      audioFileName = audioFile.name;
      sessionId = typeof body["sessionId"] === "string" ? body["sessionId"] : undefined;
      rawMode = typeof body["mode"] === "string" ? body["mode"] : "dictation";
      composerText = typeof body["composerText"] === "string" ? body["composerText"] : undefined;
      rawThreadKey = typeof body["threadKey"] === "string" ? body["threadKey"] : undefined;
      rawThreadTitle = typeof body["threadTitle"] === "string" ? body["threadTitle"] : undefined;
      rawFocusedContext = typeof body["focusedContext"] === "string" ? body["focusedContext"] : undefined;
      transcriptionRequestId = typeof body["requestId"] === "string" ? body["requestId"] : undefined;
      rawVoiceTarget = body["draftTarget"];
      canShowEarlyText = body["earlyText"] === "1";
      rawImageIds = body["imageIds"];
    } else {
      buf = Buffer.from(await c.req.arrayBuffer());
      if (buf.length === 0) {
        return c.json({ error: "audio body is required" }, 400);
      }
      audioMimeType = contentType || undefined;
      audioFileName = c.req.header("x-companion-audio-filename") || undefined;
      sessionId = c.req.query("sessionId") || undefined;
      rawMode = c.req.query("mode") || "dictation";
      composerText = c.req.query("composerText") || undefined;
      rawThreadKey = c.req.query("threadKey") || undefined;
      rawThreadTitle = c.req.query("threadTitle") || undefined;
      rawFocusedContext = c.req.query("focusedContext") || undefined;
      transcriptionRequestId = c.req.query("requestId") || undefined;
      rawVoiceTarget = c.req.query("draftTarget");
      canShowEarlyText = c.req.query("earlyText") === "1";
      rawImageIds = c.req.query("imageIds");
    }
    let voiceTarget: VoiceResultTarget | undefined;
    try {
      voiceTarget = readVoiceResultTarget(rawVoiceTarget);
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : "Invalid voice result target." }, 400);
    }

    const bodyReadCompletedAt = Date.now();
    const bodyReadDurationMs = bodyReadCompletedAt - bodyReadStartedAt;
    const uploadDurationMs = bodyReadCompletedAt - requestStart;
    const mode: TranscriptionMode = rawMode === "edit" ? "edit" : rawMode === "append" ? "append" : "dictation";
    const screenshotIds = readScreenshotIds(rawImageIds);
    const threadKey = normalizeTranscriptionThreadKey(rawThreadKey);
    const threadTitle = normalizeTranscriptionThreadTitle(rawThreadTitle);
    const focusedContext = normalizeTranscriptionFocusedContext(rawFocusedContext);
    const backend = resolveOpenAIKey() ? "openai" : undefined;
    const uploadTiming = {
      uploadDurationMs,
      audioSizeBytes: buf.length,
      audioMimeType: audioMimeType ?? null,
      audioFileName: audioFileName ?? null,
    };
    const uploadFormat = resolveAudioUploadFormat(buf, audioMimeType, audioFileName);
    const serverTiming: TranscriptionServerTiming = {
      bodyReadDurationMs,
      uploadFormatMimeType: uploadFormat.mimeType,
      uploadFormatExtension: uploadFormat.extension,
    };
    const recordFailedUpload = async (
      message: string,
      phase: string,
      details?: {
        sttModel?: string;
        sttPrompt?: string;
        sttContext?: {
          promptLength: number;
          keywordCount: number;
          droppedKeywordCount: number;
          languageHints: string[];
        };
        sttReplayContext?: {
          version: 1;
          backend: string;
          model: string;
          prompt: string;
          promptLength: number;
          usesGptTranscribeContext: boolean;
          promptIncludesCustomVocabulary: boolean;
          keywords: string[];
          droppedKeywordCount: number;
          languageHints: string[];
          inputContext?: {
            threadKey?: string;
            threadTitle?: string;
            focusedContext?: string;
            composerText?: string;
            sessionName?: string;
            activeSessionNames?: string[];
            taskTitles?: string[];
          };
        };
        rawTranscript?: string;
      },
    ) => {
      await addTranscriptionLogEntry({
        status: "error",
        sessionId: sessionId ?? null,
        requestId: transcriptionRequestId ?? null,
        mode,
        backend: backend ?? "unavailable",
        uploadDurationMs,
        sttModel: details?.sttModel ?? backend ?? "unavailable",
        sttDurationMs: 0,
        sttPrompt: details?.sttPrompt ?? "",
        sttContext: details?.sttContext,
        sttReplayContext: details?.sttReplayContext,
        rawTranscript: details?.rawTranscript ?? "",
        audioSizeBytes: buf.length,
        audioMimeType: audioMimeType ?? uploadFormat.mimeType,
        audioFileName: audioFileName ?? null,
        audioExtension: uploadFormat.extension,
        serverTiming,
        audioBytes: Buffer.from(buf),
        enhancement: null,
        inputContext: { threadKey, threadTitle, focusedContext, composerText },
        error: { message, phase },
      });
    };

    if (!backend) {
      const message =
        "No transcription backend available. Configure an OpenAI API key in Settings → API Keys, or set OPENAI_API_KEY in your environment.";
      await recordFailedUpload(message, "validation");
      return c.json(
        {
          error: message,
        },
        400,
      );
    }

    if (mode === "edit" && composerText === undefined) {
      await recordFailedUpload("composerText is required for voice edit mode.", "validation");
      return c.json({ error: "composerText is required for voice edit mode." }, 400);
    }

    if (mode === "append" && composerText === undefined) {
      await recordFailedUpload("composerText is required for voice append mode.", "validation");
      return c.json({ error: "composerText is required for voice append mode." }, 400);
    }

    if ((mode === "edit" || mode === "append") && !resolveOpenAIKey()) {
      const message =
        "Voice edit requires an OpenAI-compatible enhancement model API key in Settings → API Keys, or OPENAI_API_KEY in your environment.";
      await recordFailedUpload(message, "validation");
      return c.json(
        {
          error: message,
        },
        400,
      );
    }

    emitTranscriptionProgress({
      sessionId,
      requestId: transcriptionRequestId,
      phase: "transcribing",
      mode,
      timing: { ...uploadTiming, serverTiming },
    });

    // The browser must finish sending the request body before we can open the SSE
    // response. The raw-audio dictation path skips multipart parsing overhead,
    // but the client still treats this pre-response window as distinct from STT.
    let debugSttPrompt = "";
    let debugSttModel = backend;
    let debugSttReplayContext: TranscriptionSttReplayContext | undefined;
    let debugRawTranscript = "";
    let debugSttContext = { promptLength: 0, keywordCount: 0, droppedKeywordCount: 0, languageHints: [] as string[] };
    return streamSSE(c, async (stream: SSEStreamingApi) => {
      try {
        // Send an immediate body chunk so the client can leave its pre-STT
        // waiting state as soon as the SSE stream is actually flowing.
        const ssePhaseWriteStart = Date.now();
        await stream.writeSSE({
          event: "phase",
          data: JSON.stringify({ phase: "transcribing", mode }),
        });
        serverTiming.ssePhaseWriteDurationMs = Date.now() - ssePhaseWriteStart;

        let rawText = "";
        // The raw transcript shown in the draft until the cleaned text replaces it, when there is one.
        let earlyText: string | undefined;
        const usedBackend = backend;
        let sttModel = debugSttModel;
        const writeResultSSE = async (payload: Record<string, unknown>) => {
          serverTiming.resultReadyDurationMs = Date.now() - requestStart;
          const resultWriteStart = Date.now();
          await stream.writeSSE({ event: "result", data: JSON.stringify(payload) });
          serverTiming.resultWriteDurationMs = Date.now() - resultWriteStart;
          serverTiming.serverTotalDurationMs = Date.now() - requestStart;
        };
        // The result is kept for the draft it was recorded for until a browser claims it, so it is not
        // lost when the recording browser has moved on, reloaded or been suspended.
        const keepVoiceResult = <T extends { text: string; instructionText?: string }>(
          payload: T,
        ): T & { recoverable?: true } => {
          const session = sessionId && transcriptionRequestId && voiceTarget ? wsBridge.getSession(sessionId) : null;
          if (!session || !payload.text.trim()) return payload;
          addPendingVoiceResult(
            session,
            {
              requestId: transcriptionRequestId!,
              target: voiceTarget!,
              mode,
              text: payload.text,
              ...(mode === "edit" && payload.instructionText ? { instructionText: payload.instructionText } : {}),
              ...(earlyText ? { earlyText } : {}),
              createdAt: Date.now(),
            },
            {
              broadcastToBrowsers: (target, message) => wsBridge.broadcastToSession(target.id, message),
              persistSession: (target) => wsBridge.persistSessionById(target.id),
            },
          );
          return { ...payload, recoverable: true };
        };

        // Build context-aware STT prompt (guides vocabulary recognition)
        // Get recent non-archived session names sorted by activity (most recent first)
        const contextBuildStart = Date.now();
        const settings = getSettings();
        const transcriptionConfig = settings.transcriptionConfig;
        const configuredSttModel = transcriptionConfig.sttModel || GPT_TRANSCRIBE_STT_MODEL;
        const usesGptTranscribeContext = configuredSttModel === GPT_TRANSCRIBE_STT_MODEL;
        // Read while the speech is recognized, so the cleanup rarely waits for them.
        const hasCleanup = mode !== "dictation" || transcriptionConfig.enhancementEnabled;
        const loadingScreenshots = loadDictationScreenshots(imageStore, sessionId, hasCleanup ? screenshotIds : []);
        const sessionContext = getTranscriptionSessionContext(sessionId, threadKey, threadTitle);
        // The dictated thread is left out of the activity: its conversation is in the prompts already.
        const spaceContext = await getTranscriptionWorkspace(sessionId, threadKey ?? "main").catch((error: unknown) => {
          console.warn("[transcription] Workspace context unavailable:", error);
          return undefined;
        });
        // Terms of the current topic (the conversation, a comment's passage, the draft) come first.
        const focusText = [
          sessionContext.messageHistory
            ? buildTranscriptionContext(sessionContext.messageHistory, { everyReply: sessionContext.everyReply })
            : "",
          annotationContext?.selectedText ?? "",
          composerText ?? "",
        ].join("\n");
        const workspace = spaceContext && { ...spaceContext, terms: rankTermsFor(spaceContext.terms, focusText) };
        // The leading workspace terms join the user's own vocabulary: as keywords for gpt-transcribe, in the prompt otherwise.
        const vocabulary = sttVocabulary(transcriptionConfig.customVocabulary, workspace);
        const sanitizedKeywords = usesGptTranscribeContext
          ? sanitizeTranscriptionKeywords(vocabulary)
          : { keywords: [], droppedKeywordCount: 0 };
        const sttLanguageHints = usesGptTranscribeContext ? transcriptionConfig.sttLanguageHints || [] : [];
        let sttPrompt = "";
        if (sessionId) {
          sttPrompt = buildSttPrompt({
            mode,
            taskHistory: sessionContext.taskHistory,
            sessionName: sessionContext.sessionName,
            threadTitle: sessionContext.threadTitle,
            focusedContext,
            annotationContext,
            activeSessionNames: sessionContext.activeSessionNames?.slice(0, 10),
            composerText: mode === "edit" || mode === "append" ? composerText : undefined,
            messageHistory: sessionContext.messageHistory,
            everyReply: sessionContext.everyReply,
            customVocabulary: usesGptTranscribeContext ? undefined : vocabulary,
            workspace,
          });
        }
        const sttContext = {
          promptLength: sttPrompt.length,
          keywordCount: sanitizedKeywords.keywords.length,
          droppedKeywordCount: sanitizedKeywords.droppedKeywordCount,
          languageHints: sttLanguageHints,
        };
        const sttReplayContext = {
          version: 1 as const,
          backend: backend ?? "unavailable",
          model: configuredSttModel,
          prompt: sttPrompt,
          promptLength: sttPrompt.length,
          usesGptTranscribeContext,
          promptIncludesCustomVocabulary: !usesGptTranscribeContext,
          keywords: sanitizedKeywords.keywords,
          droppedKeywordCount: sanitizedKeywords.droppedKeywordCount,
          languageHints: sttLanguageHints,
          inputContext: buildReplayInputContext({
            threadKey,
            threadTitle: sessionContext.threadTitle,
            focusedContext,
            composerText: mode === "edit" || mode === "append" ? composerText : undefined,
            sessionContext,
          }),
        };
        const enhancementReplayContext =
          mode === "dictation"
            ? buildEnhancementReplayContext({
                mode,
                focusedContext,
                sessionContext,
                config: transcriptionConfig,
                annotationContext,
                composerText,
                workspace,
                screenshotIds,
              })
            : undefined;
        debugSttPrompt = sttPrompt;
        debugSttContext = sttContext;
        debugSttReplayContext = sttReplayContext;
        debugSttModel = configuredSttModel;
        serverTiming.contextBuildDurationMs = Date.now() - contextBuildStart;

        const sttStart = Date.now();

        const sttApiKey = resolveOpenAIKey();
        if (!sttApiKey) {
          const message =
            "No OpenAI API key configured. Set it in Settings → API Keys, or set OPENAI_API_KEY in your environment.";
          await recordFailedUpload(message, "transcribe", {
            sttModel: configuredSttModel,
            sttPrompt,
            sttContext,
            sttReplayContext,
          });
          await stream.writeSSE({
            event: "error",
            data: JSON.stringify({ error: message }),
          });
          return;
        }
        rawText = await transcribeWithOpenai(buf, uploadFormat.mimeType, sttApiKey, {
          sttPrompt: sttPrompt || undefined,
          fileName: audioFileName,
          sttModel: configuredSttModel,
          baseUrl: transcriptionConfig.baseUrl,
          keywords: sanitizedKeywords.keywords,
          languageHints: sttLanguageHints,
        });
        sttModel = configuredSttModel;

        const sttDurationMs = Date.now() - sttStart;
        debugSttModel = sttModel;
        debugRawTranscript = rawText;

        const enhancementKey = resolveOpenAIKey();
        const willEnhanceDictation = !!(sessionId && settings.transcriptionConfig.enhancementEnabled && enhancementKey);
        const willRunVoiceEdit = mode === "edit";
        const willRunVoiceAppend = mode === "append";
        const nextPhase = willRunVoiceEdit
          ? "editing"
          : willRunVoiceAppend
            ? "appending"
            : willEnhanceDictation
              ? "enhancing"
              : "finalizing";
        // Only a browser that can show it asks for it: it puts the text into its draft and swaps in the cleanup.
        if (
          canShowEarlyText &&
          settings.transcriptionConfig.showRawTranscriptFirst !== false &&
          (willRunVoiceAppend || willEnhanceDictation) &&
          rawText.trim()
        )
          earlyText = rawText;
        const sttCompleteWriteStart = Date.now();
        await stream.writeSSE({
          event: "stt_complete",
          data: JSON.stringify({
            rawText,
            backend: usedBackend,
            willEnhance: willEnhanceDictation,
            nextPhase,
            mode,
            ...(earlyText ? { earlyText } : {}),
            timing: { ...uploadTiming, sttDurationMs, serverTiming },
          }),
        });
        serverTiming.sttCompleteWriteDurationMs = Date.now() - sttCompleteWriteStart;

        if (willRunVoiceEdit) {
          const enhancementStart = Date.now();
          emitTranscriptionProgress({
            sessionId,
            requestId: transcriptionRequestId,
            phase: "editing",
            mode,
            timing: { ...uploadTiming, sttDurationMs, serverTiming },
          });
          const result = await applyVoiceEdit(
            rawText,
            composerText!,
            sessionContext.messageHistory,
            settings.transcriptionConfig,
            enhancementKey!,
            {
              mode,
              annotationContext,
              composerText,
              taskTitles: sessionContext.taskHistory.map((t) => t.title),
              sessionName: sessionContext.sessionName,
              threadTitle: sessionContext.threadTitle,
              focusedContext,
              activeSessionNames: sessionContext.activeSessionNames,
              everyReply: sessionContext.everyReply,
              customVocabulary: settings.transcriptionConfig.customVocabulary || undefined,
              workspace,
              screenshots: await screenshotsInTime(loadingScreenshots),
            },
          );
          const enhancementDurationMs = Date.now() - enhancementStart;
          const resultTiming = { ...uploadTiming, sttDurationMs, enhancementDurationMs, serverTiming };
          const resultPayload = keepVoiceResult({
            mode,
            text: result.text,
            rawText,
            instructionText: rawText,
            backend: usedBackend,
            enhanced: true,
            timing: resultTiming,
          });

          emitTranscriptionProgress({
            sessionId,
            requestId: transcriptionRequestId,
            phase: "complete",
            mode,
            timing: resultTiming,
            result: resultPayload,
          });

          await writeResultSSE(resultPayload);
          await addTranscriptionLogEntry({
            sessionId: sessionId ?? null,
            requestId: transcriptionRequestId ?? null,
            mode,
            backend: usedBackend,
            uploadDurationMs,
            sttModel,
            sttDurationMs,
            sttPrompt,
            sttReplayContext,
            sttContext,
            rawTranscript: rawText,
            audioSizeBytes: buf.length,
            audioMimeType: audioMimeType ?? uploadFormat.mimeType,
            audioFileName: audioFileName ?? null,
            audioExtension: uploadFormat.extension,
            serverTiming,
            audioBytes: Buffer.from(buf),
            result: resultPayload,
            inputContext: { threadKey, threadTitle, focusedContext, composerText },
            enhancementReplayContext,
            enhancement: {
              model: result._debug.model,
              systemPrompt: result._debug.systemPrompt,
              userMessage: result._debug.userMessage,
              enhancedText: result._debug.enhancedText,
              durationMs: result._debug.durationMs,
              skipReason: result._debug.skipReason,
            },
          });
          return;
        }

        // Voice append: clean transcribed speech for insertion at cursor position
        if (willRunVoiceAppend) {
          const enhancementStart = Date.now();
          emitTranscriptionProgress({
            sessionId,
            requestId: transcriptionRequestId,
            phase: "appending",
            mode,
            earlyText,
            timing: { ...uploadTiming, sttDurationMs, serverTiming },
          });
          const result = await applyVoiceAppend(
            rawText,
            composerText!,
            sessionContext.messageHistory,
            settings.transcriptionConfig,
            enhancementKey!,
            {
              mode,
              annotationContext,
              composerText,
              taskTitles: sessionContext.taskHistory.map((t) => t.title),
              sessionName: sessionContext.sessionName,
              threadTitle: sessionContext.threadTitle,
              focusedContext,
              activeSessionNames: sessionContext.activeSessionNames,
              everyReply: sessionContext.everyReply,
              customVocabulary: settings.transcriptionConfig.customVocabulary || undefined,
              workspace,
              screenshots: await screenshotsInTime(loadingScreenshots),
            },
          );
          const enhancementDurationMs = Date.now() - enhancementStart;
          const resultTiming = { ...uploadTiming, sttDurationMs, enhancementDurationMs, serverTiming };
          const resultPayload = keepVoiceResult({
            mode,
            text: result.text,
            rawText,
            backend: usedBackend,
            enhanced: true,
            timing: resultTiming,
          });

          emitTranscriptionProgress({
            sessionId,
            requestId: transcriptionRequestId,
            phase: "complete",
            mode,
            timing: resultTiming,
            result: resultPayload,
          });

          await writeResultSSE(resultPayload);
          await addTranscriptionLogEntry({
            sessionId: sessionId ?? null,
            requestId: transcriptionRequestId ?? null,
            mode,
            backend: usedBackend,
            uploadDurationMs,
            sttModel,
            sttDurationMs,
            sttPrompt,
            sttReplayContext,
            sttContext,
            rawTranscript: rawText,
            audioSizeBytes: buf.length,
            audioMimeType: audioMimeType ?? uploadFormat.mimeType,
            audioFileName: audioFileName ?? null,
            audioExtension: uploadFormat.extension,
            serverTiming,
            audioBytes: Buffer.from(buf),
            result: resultPayload,
            inputContext: { threadKey, threadTitle, focusedContext, composerText },
            enhancementReplayContext,
            enhancement: {
              model: result._debug.model,
              systemPrompt: result._debug.systemPrompt,
              userMessage: result._debug.userMessage,
              enhancedText: result._debug.enhancedText,
              durationMs: result._debug.durationMs,
              skipReason: result._debug.skipReason,
            },
          });
          return;
        }

        // Tier 2: Context-aware enhancement (OpenAI backend only)
        if (willEnhanceDictation) {
          const enhancementStart = Date.now();
          emitTranscriptionProgress({
            sessionId,
            requestId: transcriptionRequestId,
            phase: "enhancing",
            mode,
            earlyText,
            timing: { ...uploadTiming, sttDurationMs, serverTiming },
          });
          const result = await enhanceTranscript(
            rawText,
            sessionContext.messageHistory,
            settings.transcriptionConfig,
            enhancementKey!,
            {
              mode,
              annotationContext,
              composerText,
              taskTitles: sessionContext.taskHistory.map((t) => t.title),
              sessionName: sessionContext.sessionName,
              threadTitle: sessionContext.threadTitle,
              focusedContext,
              activeSessionNames: sessionContext.activeSessionNames,
              everyReply: sessionContext.everyReply,
              customVocabulary: settings.transcriptionConfig.customVocabulary || undefined,
              workspace,
              screenshots: await screenshotsInTime(loadingScreenshots),
            },
          );
          const enhancementDurationMs = Date.now() - enhancementStart;
          const resultTiming = { ...uploadTiming, sttDurationMs, enhancementDurationMs, serverTiming };
          const resultPayload = keepVoiceResult({
            mode,
            text: result.text,
            rawText: result.rawText,
            backend: usedBackend,
            enhanced: result.enhanced,
            timing: resultTiming,
          });

          emitTranscriptionProgress({
            sessionId,
            requestId: transcriptionRequestId,
            phase: "complete",
            mode,
            timing: resultTiming,
            result: resultPayload,
          });

          await writeResultSSE(resultPayload);
          await addTranscriptionLogEntry({
            sessionId: sessionId!,
            requestId: transcriptionRequestId ?? null,
            mode,
            backend: usedBackend,
            uploadDurationMs,
            sttModel,
            sttDurationMs,
            sttPrompt,
            sttReplayContext,
            sttContext,
            rawTranscript: rawText,
            audioSizeBytes: buf.length,
            audioMimeType: audioMimeType ?? uploadFormat.mimeType,
            audioFileName: audioFileName ?? null,
            audioExtension: uploadFormat.extension,
            serverTiming,
            audioBytes: Buffer.from(buf),
            result: resultPayload,
            inputContext: { threadKey, threadTitle, focusedContext, composerText },
            enhancementReplayContext,
            enhancement: result._debug
              ? {
                  model: result._debug.model,
                  systemPrompt: result._debug.systemPrompt,
                  userMessage: result._debug.userMessage,
                  enhancedText: result._debug.enhancedText,
                  durationMs: result._debug.durationMs,
                  skipReason: result._debug.skipReason,
                }
              : null,
          });
          return;
        }

        // STT-only call (no enhancement attempted)
        const resultTiming = { ...uploadTiming, sttDurationMs, serverTiming };
        const resultPayload = keepVoiceResult({
          mode,
          text: rawText,
          backend: usedBackend,
          enhanced: false,
          timing: resultTiming,
        });
        emitTranscriptionProgress({
          sessionId,
          requestId: transcriptionRequestId,
          phase: "finalizing",
          mode,
          timing: resultTiming,
        });
        emitTranscriptionProgress({
          sessionId,
          requestId: transcriptionRequestId,
          phase: "complete",
          mode,
          timing: resultTiming,
          result: resultPayload,
        });

        await writeResultSSE(resultPayload);
        await addTranscriptionLogEntry({
          sessionId: sessionId ?? null,
          requestId: transcriptionRequestId ?? null,
          mode,
          backend: usedBackend,
          uploadDurationMs,
          sttModel,
          sttDurationMs,
          sttPrompt,
          sttReplayContext,
          sttContext,
          rawTranscript: rawText,
          audioSizeBytes: buf.length,
          audioMimeType: audioMimeType ?? uploadFormat.mimeType,
          audioFileName: audioFileName ?? null,
          audioExtension: uploadFormat.extension,
          serverTiming,
          audioBytes: Buffer.from(buf),
          result: resultPayload,
          inputContext: { threadKey, threadTitle, focusedContext, composerText },
          enhancementReplayContext,
          enhancement: null,
        });
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : String(e);
        console.error(`[transcription] ${backend} failed:`, msg);
        emitTranscriptionProgress({
          sessionId,
          requestId: transcriptionRequestId,
          phase: "error",
          mode,
          timing: uploadTiming,
          error: msg,
        });
        await addTranscriptionLogEntry({
          status: "error",
          sessionId: sessionId ?? null,
          requestId: transcriptionRequestId ?? null,
          mode,
          backend,
          uploadDurationMs,
          sttModel: debugSttModel,
          sttDurationMs: 0,
          sttPrompt: debugSttPrompt,
          sttContext: debugSttContext,
          sttReplayContext: debugSttReplayContext,
          rawTranscript: debugRawTranscript,
          audioSizeBytes: buf.length,
          audioMimeType: audioMimeType ?? uploadFormat.mimeType,
          audioFileName: audioFileName ?? null,
          audioExtension: uploadFormat.extension,
          serverTiming,
          audioBytes: Buffer.from(buf),
          enhancement: null,
          inputContext: { threadKey, threadTitle, focusedContext, composerText },
          error: { message: msg, phase: "transcribe" },
        });
        await stream.writeSSE({ event: "error", data: JSON.stringify({ error: `Transcription failed: ${msg}` }) });
      }
    });
  });

  return api;
}
