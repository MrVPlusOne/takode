import { normalizeSidebarViewMode, type SidebarViewMode } from "../shared/sidebar-view-mode.js";
import { normalizeScenicBackground, type ScenicBackground } from "../shared/scenic-background.js";
import { mkdirSync, readFileSync, existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join, dirname, basename, extname } from "node:path";
import { homedir } from "node:os";
import { randomUUID } from "node:crypto";
import { DEFAULT_PORT_DEV, DEFAULT_PORT_PROD } from "./constants.js";
import { DEFAULT_PUSHOVER_EVENT_FILTERS, type PushoverEventFilters } from "./pushover.js";
import {
  DEFAULT_LEADER_PROFILE_POOLS,
  normalizeLeaderProfileCollapsedPools,
  normalizeLeaderProfilePoolSettings,
  type LeaderProfilePoolId,
  type LeaderProfilePoolSettings,
} from "../shared/leader-profile-portraits.js";
import { DEFAULT_CHAT_MESSAGE_LINE_HEIGHT, normalizeChatMessageLineHeight } from "../shared/chat-display-settings.js";
import {
  DEFAULT_REMIND_LATER_UNIT,
  normalizeRemindLaterUnit,
  type RemindLaterUnit,
} from "../shared/remind-later-unit.js";
import { DEFAULT_SEND_KEY_SCHEME, normalizeSendKeyScheme, type SendKeyScheme } from "../shared/send-key-scheme.js";
import {
  DEFAULT_TYPING_EFFECT,
  DEFAULT_TYPING_THROWS,
  normalizeTypingEffect,
  normalizeTypingThrows,
  type TypingEffect,
  type TypingThrows,
} from "../shared/typing-effect.js";
import { parseShortcutSettings, type ShortcutSettings } from "../shared/shortcut-settings.js";
import { CODEX_LEADER_RECYCLE_FALLBACK_THRESHOLD_TOKENS } from "./codex-leader-recycle-threshold.js";
import { canonicalTimeZone } from "./server-time-zone.js";
import {
  DEFAULT_NEEDS_INPUT_REMINDER_SETTINGS,
  normalizeNeedsInputReminderSettings,
  type NeedsInputReminderSettings,
} from "../shared/needs-input-reminder-settings.js";
import {
  DEFAULT_SESSION_DEFAULTS,
  normalizeSessionDefaults,
  type SessionDefaultsSettings,
} from "../shared/session-defaults.js";
import { type CouncilMemberChoice, normalizeCouncilMembers } from "../shared/council-members.js";
import { normalizeGptTranscribeLanguageHints } from "../shared/transcription-language-hints.js";
import {
  DEFAULT_ASSISTANT_CONTEXT_LIMIT_TOKENS,
  normalizeAssistantContextLimit,
} from "../shared/assistant-context-limit.js";
import {
  DEFAULT_DIAGNOSTICS_SETTINGS,
  parseDiagnosticsSettings,
  type DiagnosticsSettings,
} from "../shared/diagnostics-settings.js";
import {
  DEFAULT_CODEX_LEADER_COMPACTION_MODE,
  normalizeCodexLeaderCompactionMode,
  type CodexLeaderCompactionMode,
} from "../shared/codex-leader-compaction-mode.js";
import {
  DEFAULT_WORKER_SLOT_LIMITS,
  normalizeWorkerSlotLimits,
  workerSlotLimitFor,
  type WorkerSlotLimits,
} from "../shared/takode-constants.js";

import {
  DEFAULT_TRANSCRIPTION_ENHANCEMENT_MODEL,
  DEFAULT_TRANSCRIPTION_STT_MODEL,
  GPT_TRANSCRIBE_STT_MODEL as SHARED_GPT_TRANSCRIBE_STT_MODEL,
  TRANSCRIPTION_STT_MODELS,
  type BuiltInTranscriptionSttModel,
} from "../shared/transcription-models.js";
import type { BackupHostTarget } from "../shared/backup-status.js";
export interface CompanionSettings {
  /** Display name for this server instance */
  serverName: string;
  /** Stable unique identifier for this server instance (auto-generated UUID) */
  serverId: string;
  /** Renameable user/model-facing slug for this server instance */
  serverSlug: string;
  /** Canonical IANA zone the server formats local times in, applied at startup; "" uses the machine's zone. Optional for backward-compatible tests/mocks. */
  serverTimeZone?: string;
  /**
   * Whether Restart Server first brings a production server's Git checkout up to
   * date with its branch (fetch, fast-forward, frozen install) and stops when it
   * cannot (default: true). Optional for backward-compatible tests/mocks.
   */
  restartUpdatesCheckout?: boolean;
  /** Development diagnostics the user turned on in Settings; all off by default. */
  diagnostics?: DiagnosticsSettings;
  /**
   * Git URL of the repository Takode backs its data up to (see docs/backups.md); empty turns
   * backups off. Optional for backward-compatible tests/mocks.
   */
  backupRepoUrl?: string;
  /**
   * A repository on a registered machine that a copy of the backup is kept in while that machine is online;
   * absent when none. Optional for backward-compatible tests/mocks.
   */
  backupHost?: BackupHostTarget | null;
  /** Pushover user key for push notifications */
  pushoverUserKey: string;
  /** Pushover API/app token */
  pushoverApiToken: string;
  /** Seconds to wait before sending a push notification (default: 30) */
  pushoverDelaySeconds: number;
  /** Whether Pushover notifications are enabled (default: true) */
  pushoverEnabled: boolean;
  /** Per-category Pushover notification preferences. */
  pushoverEventFilters?: PushoverEventFilters;
  /** Follow-up phone reminders for questions left waiting. Optional for backward-compatible tests/mocks. */
  needsInputReminders?: NeedsInputReminderSettings;
  /**
   * The assistant order of the Needs attention list (default off): the assistant labels what each
   * question and thread needs from the user, and the lists are ordered by those labels. Off, it
   * gets no labelling work and the lists keep today's order.
   */
  assistantOrderEnabled?: boolean;
  /** External base URL for deep links in push notifications */
  pushoverBaseUrl: string;
  /** Default limit of live CLI processes on each machine (0 = unlimited); a machine may set its own (`maxKeepAlive` in its settings) */
  maxKeepAlive: number;
  /** Whether session list git refreshes should run in the background for large/slow repos */
  heavyRepoModeEnabled: boolean;
  /** Session auto-namer backend configuration */
  namerConfig: NamerConfig;
  /** Whether the AI session auto-namer is enabled (default: true) */
  autoNamerEnabled: boolean;
  /** Voice transcription configuration */
  transcriptionConfig: TranscriptionConfig;
  /** Preferred local editor for clickable file: links */
  editorConfig: EditorConfig;
  /** How long a Mac stays awake after its sessions' turns end, in minutes (default: 5, minimum: 1); see each machine's keepAwake */
  sleepInhibitorDurationMinutes: number;
  /** Session sidebar layout, shared by every browser. Optional for backward-compatible tests/mocks. */
  sidebarViewMode?: SidebarViewMode;
  /** Preferred Questmaster list sort. Optional for backward-compatible tests/mocks. */
  questmasterCompactSort?: QuestmasterCompactSort;
  /** Chat/message markdown line-height multiplier. Optional for backward-compatible tests/mocks. */
  chatMessageLineHeight?: number;
  /** Painted landscape behind the conversation, or Off. Optional for backward-compatible tests/mocks. */
  scenicBackground?: ScenicBackground;
  /** When chat inputs get the typing feel. Optional for backward-compatible tests/mocks. */
  typingEffect?: TypingEffect;
  /** What each typed key throws in the light and the dark theme. Optional for backward-compatible tests/mocks. */
  typingThrows?: TypingThrows;
  /** Which keys send or save in multi-line text boxes. Optional for backward-compatible tests/mocks. */
  sendKeyScheme?: SendKeyScheme;
  /** Legacy Codex leader context override retained for settings compatibility; new launches derive this internally. */
  codexLeaderContextWindowOverrideTokens: number;
  /** Percent of each non-leader Codex model's effective window to use before auto-compact. */
  codexNonLeaderAutoCompactThresholdPercent?: number;
  /** Legacy compatibility value; new Codex leader recycle thresholds are derived per launch. */
  codexLeaderRecycleThresholdTokens: number;
  /** Legacy compatibility overrides; new Codex leader recycle thresholds are derived from model catalog metadata. */
  codexLeaderRecycleThresholdTokensByModel?: Record<string, number>;
  /** Codex leader context management mode. Missing values default to Takode-owned recycling. */
  codexLeaderCompactionMode?: CodexLeaderCompactionMode;
  /** Enabled built-in leader profile portrait pools. Optional for backward-compatible tests/mocks. */
  leaderProfilePools?: LeaderProfilePoolSettings;
  /**
   * Portrait pools the user collapsed in the leader portrait picker, kept on the server so every device matches.
   * Missing until the user toggles a group, so the picker's default collapsed groups apply until then.
   */
  leaderProfileCollapsedPools?: LeaderProfilePoolId[];
  /** The one-time offer to switch to the Animals portraits was accepted, dismissed or made moot by a pool choice. */
  leaderProfileAnimalsOfferDone?: boolean;
  /**
   * Whether the user has opened the glossary page at least once on this server; until then the
   * sidebar's Glossary link is highlighted. Kept here so every browser and device agrees.
   */
  glossaryOpened?: boolean;
  /** Remind me later's custom unit: hours until the user last chose minutes. Optional for tests/mocks. */
  remindLaterUnit?: RemindLaterUnit;
  /** User-configured keyboard shortcut settings. Undefined means no server-side shortcut preference exists yet. */
  shortcutSettings?: ShortcutSettings;
  /** Server-authoritative defaults for future manually-created and spawned sessions. Optional for backward-compatible tests/mocks. */
  sessionDefaults?: SessionDefaultsSettings;
  /** Most herded workers per leader, by the leader's backend. Optional for backward-compatible tests/mocks. */
  workerSlotLimits?: WorkerSlotLimits;
  /** The members of AI councils, the merging one first; null or missing while Takode picks them. */
  councilMembers?: CouncilMemberChoice[] | null;
  /** Backend the assistant runs on. Optional for tests/mocks. */
  assistantBackend?: AssistantBackendSetting;
  /** Context limit of the assistant, in tokens: its conversation compacts before passing it. Optional for tests/mocks. */
  assistantContextLimitTokens?: number;
  updatedAt: number;
}

function normalizeBackupHost(value: unknown): BackupHostTarget | null {
  if (!value || typeof value !== "object") return null;
  const { hostId, path } = value as Partial<BackupHostTarget>;
  return typeof hostId === "string" && hostId && typeof path === "string" && path ? { hostId, path } : null;
}

/**
 * Which backend the assistant runs on: `auto` (the default) picks the one the leaders use, so a user
 * with one backend set up never gets an assistant on the other.
 */
export type AssistantBackendSetting = "auto" | "claude" | "codex";

function normalizeAssistantBackend(value: unknown): AssistantBackendSetting {
  // The retired Scribes' "leader" (the default, same as each leader's) is `auto`.
  return value === "codex" || value === "claude" ? value : "auto";
}

/** Settings of the leaders' Scribes, retired for the assistant, as older files still hold them. */
function retiredScribeSettings(raw: unknown): { scribeBackend?: unknown; scribeContextLimitTokens?: unknown } {
  return raw && typeof raw === "object" ? (raw as { scribeBackend?: unknown; scribeContextLimitTokens?: unknown }) : {};
}

/** The context limit a session works within when it is the assistant (`assistantContextLimitTokens`). */
export function assistantContextLimitFor(session: { assistant?: boolean }): number | undefined {
  return session.assistant ? normalizeAssistantContextLimit(getSettings().assistantContextLimitTokens) : undefined;
}

/** Sessions grouped by Session Space, or one list ordered by recent interaction. */
export type { SidebarViewMode } from "../shared/sidebar-view-mode.js";
export const QUESTMASTER_COMPACT_SORT_COLUMNS = [
  "quest",
  "title",
  "owner",
  "leader",
  "status",
  "feedback",
  "updated",
] as const;
export type QuestmasterCompactSortColumn = (typeof QUESTMASTER_COMPACT_SORT_COLUMNS)[number];
export type QuestmasterCompactSortDirection = "asc" | "desc";
export interface QuestmasterCompactSort {
  column: QuestmasterCompactSortColumn;
  direction: QuestmasterCompactSortDirection;
}
export const DEFAULT_QUESTMASTER_COMPACT_SORT: QuestmasterCompactSort = { column: "updated", direction: "desc" };

/** Enhancement output style: "default" = clean prose paragraphs, "bullet" = structured bullet points. */
export type EnhancementMode = "default" | "bullet";

/** Available OpenAI STT models. */
export const GPT_TRANSCRIBE_STT_MODEL = SHARED_GPT_TRANSCRIBE_STT_MODEL;
export const STT_MODELS = TRANSCRIPTION_STT_MODELS;
export const DEFAULT_STT_MODEL = DEFAULT_TRANSCRIPTION_STT_MODEL;
export type BuiltInSttModel = BuiltInTranscriptionSttModel;
export type SttModel = string;

/** Configuration for voice transcription (STT + optional LLM enhancement). */
export interface TranscriptionConfig {
  /** OpenAI-compatible API key (used for both Whisper STT and enhancement) */
  apiKey: string;
  /**
   * Separate OpenAI key that agents use for tests and experiments (validation
   * slots, probe scripts), so their spend never draws on `apiKey`. This server
   * never calls OpenAI with it; agents fetch it through `takode openai-test-key`.
   */
  testApiKey?: string;
  /** Gemini API key for Read aloud's Gemini voices, the default voices while it is set. Present only while set. */
  geminiApiKey?: string;
  /**
   * Gemini counterpart of `testApiKey`: agents' tests and experiments use it (through
   * `takode gemini-test-key`) so their spend stays off `geminiApiKey`. This server never uses it.
   */
  geminiTestApiKey?: string;
  /** Base URL for the enhancement LLM (default: OpenAI) */
  baseUrl: string;
  /** Whether context-aware LLM enhancement is enabled */
  enhancementEnabled: boolean;
  /**
   * Put the raw transcript into the text box as soon as speech-to-text finishes and change it into the
   * cleaned text when the enhancement returns, instead of waiting for both. On unless the user turned it
   * off: unset means on (the default since Dec 19, 2026). An explicit off is saved as false; before then
   * unset meant off and an off was not kept.
   */
  showRawTranscriptFirst?: boolean;
  /** Model to use for enhancement (e.g. "gpt-5.4", "gpt-4o") */
  enhancementModel: string;
  /** Comma-separated custom vocabulary terms for STT recognition (e.g. "Takode, LiteLLM, worktree") */
  customVocabulary?: string;
  /** Enhancement output style. Optional for backward compat — undefined treated as "default". */
  enhancementMode?: EnhancementMode;
  /** Free-form user instructions appended to the enhancer's system prompt only (never the STT prompt). */
  enhancementInstructions?: string;
  /** OpenAI STT model to use for speech-to-text. */
  sttModel?: SttModel;
  /** Expected input-language hints for gpt-transcribe. */
  sttLanguageHints?: string[];
  /** Preferred voice capture mode when composer has text: "edit" (interpret as instructions) or "append" (add text). */
  voiceCaptureMode?: "edit" | "append";
}

export type EditorKind = "vscode-local" | "vscode-remote" | "cursor" | "none";

export interface EditorConfig {
  editor: EditorKind;
}

/** Discriminated union for session auto-namer backend. */
export type NamerConfig =
  | { backend: "claude"; model?: string }
  | { backend: "openai"; apiKey: string; baseUrl: string; model: string };

interface CompanionSecrets {
  namerOpenAIApiKey: string;
  transcriptionApiKey: string;
  openAITestApiKey: string;
  geminiApiKey: string;
  geminiTestApiKey: string;
}

const DEFAULT_PATH = join(homedir(), ".companion", "settings.json");
/** Shared legacy path — exported for tests only */
export const LEGACY_PATH = DEFAULT_PATH;
const DEFAULT_SECRETS_PATH = join(homedir(), ".companion", "settings-secrets.json");

let loaded = false;
let secretsLoaded = false;
let filePath = DEFAULT_PATH;
let secretsPath = DEFAULT_SECRETS_PATH;
let settingsPort: number | null = null;
/**
 * Claude/Codex binaries saved by builds where they were server settings. They
 * are now per-machine settings (the host registry), so they stay in the file
 * untouched until the server has moved them there.
 */
let legacyMachineSettings: LegacyMachineSettings | null = null;
let _pendingWrite: Promise<void> = Promise.resolve();
let _pendingSecretsWrite: Promise<void> = Promise.resolve();
let settings: CompanionSettings = {
  serverName: "",
  serverId: "",
  serverSlug: "",
  serverTimeZone: "",
  restartUpdatesCheckout: true,
  diagnostics: { ...DEFAULT_DIAGNOSTICS_SETTINGS },
  backupRepoUrl: "",
  backupHost: null,
  pushoverUserKey: "",
  pushoverApiToken: "",
  pushoverDelaySeconds: 30,
  pushoverEnabled: true,
  pushoverEventFilters: { ...DEFAULT_PUSHOVER_EVENT_FILTERS },
  needsInputReminders: { ...DEFAULT_NEEDS_INPUT_REMINDER_SETTINGS },
  assistantOrderEnabled: false,
  pushoverBaseUrl: "",
  maxKeepAlive: 0,
  heavyRepoModeEnabled: false,
  namerConfig: { backend: "claude" },
  autoNamerEnabled: true,
  transcriptionConfig: {
    apiKey: "",
    baseUrl: "https://api.openai.com/v1",
    enhancementEnabled: true,
    showRawTranscriptFirst: true,
    enhancementModel: DEFAULT_TRANSCRIPTION_ENHANCEMENT_MODEL,
    customVocabulary: "",
    enhancementMode: "default",
    enhancementInstructions: "",
    sttModel: DEFAULT_STT_MODEL,
    sttLanguageHints: [],
  },
  editorConfig: { editor: "none" },
  sleepInhibitorDurationMinutes: 5,
  sidebarViewMode: "recent",
  questmasterCompactSort: DEFAULT_QUESTMASTER_COMPACT_SORT,
  chatMessageLineHeight: DEFAULT_CHAT_MESSAGE_LINE_HEIGHT,
  scenicBackground: "off",
  typingEffect: DEFAULT_TYPING_EFFECT,
  typingThrows: DEFAULT_TYPING_THROWS,
  sendKeyScheme: DEFAULT_SEND_KEY_SCHEME,
  remindLaterUnit: DEFAULT_REMIND_LATER_UNIT,
  codexLeaderContextWindowOverrideTokens: 1_000_000,
  codexNonLeaderAutoCompactThresholdPercent: 90,
  codexLeaderRecycleThresholdTokens: CODEX_LEADER_RECYCLE_FALLBACK_THRESHOLD_TOKENS,
  codexLeaderRecycleThresholdTokensByModel: {},
  codexLeaderCompactionMode: DEFAULT_CODEX_LEADER_COMPACTION_MODE,
  leaderProfilePools: DEFAULT_LEADER_PROFILE_POOLS,
  sessionDefaults: DEFAULT_SESSION_DEFAULTS,
  workerSlotLimits: DEFAULT_WORKER_SLOT_LIMITS,
  assistantBackend: "auto",
  assistantContextLimitTokens: DEFAULT_ASSISTANT_CONTEXT_LIMIT_TOKENS,
  updatedAt: 0,
};

export const SERVER_SLUG_PATTERN_DESCRIPTION =
  "lowercase letters, numbers, dots, underscores, and hyphens; must start with a letter or number";

export function defaultServerSlugForPort(port: number | null | undefined): string {
  if (port === DEFAULT_PORT_PROD) return "prod";
  if (port === DEFAULT_PORT_DEV) return "dev";
  if (typeof port === "number" && Number.isInteger(port) && port > 0) return `port-${port}`;
  return "local";
}

export function normalizeServerSlug(slug: string): string {
  return slug.trim().toLowerCase();
}

/**
 * The server slug of the server on `port` on this machine, read from its
 * settings file without creating, migrating or saving anything. For CLIs that
 * answer reads from this machine's files when that server does not respond.
 */
export async function readServerSlugForPort(port: number, home = homedir()): Promise<string> {
  try {
    const raw = JSON.parse(await readFile(join(home, ".companion", `settings-${port}.json`), "utf-8")) as {
      serverSlug?: unknown;
    };
    const slug = typeof raw.serverSlug === "string" ? normalizeServerSlug(raw.serverSlug) : "";
    if (slug) return slug;
  } catch {
    // No settings for that port on this machine: the server would use its default.
  }
  return defaultServerSlugForPort(port);
}

export function isValidServerSlug(slug: string): boolean {
  return /^[a-z0-9][a-z0-9._-]{0,79}$/.test(slug);
}

let secrets: CompanionSecrets = {
  namerOpenAIApiKey: "",
  transcriptionApiKey: "",
  openAITestApiKey: "",
  geminiApiKey: "",
  geminiTestApiKey: "",
};

function deriveSecretsPath(settingsPath: string): string {
  const dir = dirname(settingsPath);
  const file = basename(settingsPath);
  if (file === "settings.json") return join(dir, "settings-secrets.json");
  const match = /^settings-(.+)\.json$/.exec(file);
  if (match) return join(dir, `settings-secrets-${match[1]}.json`);
  const ext = extname(file);
  const stem = ext ? file.slice(0, -ext.length) : file;
  return join(dir, `${stem}.secrets${ext || ".json"}`);
}

function resetPaths(nextFilePath: string): void {
  filePath = nextFilePath;
  secretsPath = deriveSecretsPath(nextFilePath);
}

function normalizeCodexLeaderRecycleThresholdTokensByModel(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const normalizedEntries: Array<[string, number]> = [];
  for (const [rawModelId, rawThreshold] of Object.entries(raw as Record<string, unknown>)) {
    const modelId = rawModelId.trim();
    if (!modelId) continue;
    if (typeof rawThreshold !== "number" || !Number.isFinite(rawThreshold) || rawThreshold < 1) continue;
    normalizedEntries.push([modelId, Math.floor(rawThreshold)]);
  }
  normalizedEntries.sort(([left], [right]) => left.localeCompare(right));
  return Object.fromEntries(normalizedEntries);
}

function normalizeQuestmasterCompactSort(raw: unknown): QuestmasterCompactSort {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return DEFAULT_QUESTMASTER_COMPACT_SORT;
  const candidate = raw as Record<string, unknown>;
  const column = candidate.column;
  const direction = candidate.direction;
  if (
    !QUESTMASTER_COMPACT_SORT_COLUMNS.includes(column as QuestmasterCompactSortColumn) ||
    (direction !== "asc" && direction !== "desc")
  ) {
    return DEFAULT_QUESTMASTER_COMPACT_SORT;
  }
  return { column: column as QuestmasterCompactSortColumn, direction };
}

/** Parse namerConfig from raw settings, with backward compat for old flat fields. */
function normalizeNamerConfig(raw: Record<string, unknown> | null | undefined): NamerConfig {
  // New format: namerConfig object
  const cfg = raw?.namerConfig;
  if (cfg && typeof cfg === "object" && !Array.isArray(cfg)) {
    const c = cfg as Record<string, unknown>;
    if (c.backend === "openai") {
      return {
        backend: "openai",
        apiKey: typeof c.apiKey === "string" ? c.apiKey : "",
        baseUrl: typeof c.baseUrl === "string" ? c.baseUrl : "",
        model: typeof c.model === "string" ? c.model : "",
      };
    }
    return { backend: "claude" };
  }
  // Backward compat: migrate from old flat fields (namerBackend, namerOpenaiApiKey, etc.)
  if (raw?.namerBackend === "openai") {
    return {
      backend: "openai",
      apiKey: typeof raw.namerOpenaiApiKey === "string" ? raw.namerOpenaiApiKey : "",
      baseUrl: typeof raw.namerOpenaiBaseUrl === "string" ? raw.namerOpenaiBaseUrl : "",
      model: typeof raw.namerOpenaiModel === "string" ? raw.namerOpenaiModel : "",
    };
  }
  return { backend: "claude" };
}

function normalizeTranscriptionConfig(raw: Record<string, unknown> | null | undefined): TranscriptionConfig {
  const cfg = raw?.transcriptionConfig;
  if (cfg && typeof cfg === "object" && !Array.isArray(cfg)) {
    const c = cfg as Record<string, unknown>;
    const sttModel = typeof c.sttModel === "string" && c.sttModel.trim() ? c.sttModel.trim() : DEFAULT_STT_MODEL;
    const rawEnhancementMode = typeof c.enhancementMode === "string" ? c.enhancementMode : "";
    const enhancementMode: EnhancementMode =
      rawEnhancementMode === "default" || rawEnhancementMode === "bullet" ? rawEnhancementMode : "default";
    const rawVoiceCaptureMode = typeof c.voiceCaptureMode === "string" ? c.voiceCaptureMode : "";
    const voiceCaptureMode: "edit" | "append" | undefined =
      rawVoiceCaptureMode === "edit" || rawVoiceCaptureMode === "append" ? rawVoiceCaptureMode : undefined;
    return {
      apiKey: typeof c.apiKey === "string" ? c.apiKey : "",
      ...(typeof c.testApiKey === "string" && c.testApiKey ? { testApiKey: c.testApiKey } : {}),
      ...(typeof c.geminiApiKey === "string" && c.geminiApiKey ? { geminiApiKey: c.geminiApiKey } : {}),
      ...(typeof c.geminiTestApiKey === "string" && c.geminiTestApiKey ? { geminiTestApiKey: c.geminiTestApiKey } : {}),
      baseUrl: typeof c.baseUrl === "string" ? c.baseUrl : "https://api.openai.com/v1",
      enhancementEnabled: typeof c.enhancementEnabled === "boolean" ? c.enhancementEnabled : true,
      showRawTranscriptFirst: typeof c.showRawTranscriptFirst === "boolean" ? c.showRawTranscriptFirst : true,
      enhancementModel:
        typeof c.enhancementModel === "string" ? c.enhancementModel : DEFAULT_TRANSCRIPTION_ENHANCEMENT_MODEL,
      customVocabulary: typeof c.customVocabulary === "string" ? c.customVocabulary : "",
      sttModel,
      sttLanguageHints: normalizeGptTranscribeLanguageHints(c.sttLanguageHints),
      enhancementMode,
      enhancementInstructions: typeof c.enhancementInstructions === "string" ? c.enhancementInstructions : "",
      voiceCaptureMode,
    };
  }
  return {
    apiKey: "",
    baseUrl: "https://api.openai.com/v1",
    enhancementEnabled: true,
    enhancementModel: DEFAULT_TRANSCRIPTION_ENHANCEMENT_MODEL,
    customVocabulary: "",
    sttModel: DEFAULT_STT_MODEL,
    sttLanguageHints: [],
    enhancementMode: "default",
    enhancementInstructions: "",
  };
}

function normalizeEditorConfig(raw: Record<string, unknown> | null | undefined): EditorConfig {
  const cfg = raw?.editorConfig;
  if (cfg && typeof cfg === "object" && !Array.isArray(cfg)) {
    const c = cfg as Record<string, unknown>;
    const editor = c.editor;
    if (editor === "vscode-local" || editor === "vscode-remote" || editor === "cursor" || editor === "none") {
      return { editor };
    }
    if (editor === "vscode") {
      return { editor: "vscode-local" };
    }
  }
  return { editor: "none" };
}

function normalizeSecrets(raw: Record<string, unknown> | null | undefined): CompanionSecrets {
  return {
    namerOpenAIApiKey: typeof raw?.namerOpenAIApiKey === "string" ? raw.namerOpenAIApiKey : "",
    transcriptionApiKey: typeof raw?.transcriptionApiKey === "string" ? raw.transcriptionApiKey : "",
    openAITestApiKey: typeof raw?.openAITestApiKey === "string" ? raw.openAITestApiKey : "",
    geminiApiKey: typeof raw?.geminiApiKey === "string" ? raw.geminiApiKey : "",
    geminiTestApiKey: typeof raw?.geminiTestApiKey === "string" ? raw.geminiTestApiKey : "",
  };
}

function normalizePushoverEventFilters(raw: unknown): PushoverEventFilters {
  const filters = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return {
    needsInput:
      typeof filters.needsInput === "boolean" ? filters.needsInput : DEFAULT_PUSHOVER_EVENT_FILTERS.needsInput,
    review: typeof filters.review === "boolean" ? filters.review : DEFAULT_PUSHOVER_EVENT_FILTERS.review,
    notifyMe: typeof filters.notifyMe === "boolean" ? filters.notifyMe : DEFAULT_PUSHOVER_EVENT_FILTERS.notifyMe,
    error: typeof filters.error === "boolean" ? filters.error : DEFAULT_PUSHOVER_EVENT_FILTERS.error,
    urgent: typeof filters.urgent === "boolean" ? filters.urgent : DEFAULT_PUSHOVER_EVENT_FILTERS.urgent,
    overdueTodos:
      typeof filters.overdueTodos === "boolean" ? filters.overdueTodos : DEFAULT_PUSHOVER_EVENT_FILTERS.overdueTodos,
  };
}

function mergeSecretsIntoSettings(base: CompanionSettings, nextSecrets: CompanionSecrets): CompanionSettings {
  return {
    ...base,
    namerConfig:
      base.namerConfig.backend === "openai"
        ? { ...base.namerConfig, apiKey: nextSecrets.namerOpenAIApiKey }
        : base.namerConfig,
    transcriptionConfig: withOptionalKeys(
      { ...base.transcriptionConfig, apiKey: nextSecrets.transcriptionApiKey },
      {
        testApiKey: nextSecrets.openAITestApiKey,
        geminiApiKey: nextSecrets.geminiApiKey,
        geminiTestApiKey: nextSecrets.geminiTestApiKey,
      },
    ),
  };
}

type OptionalVoiceKeys = Pick<TranscriptionConfig, "testApiKey" | "geminiApiKey" | "geminiTestApiKey">;

/** The test and Gemini keys are present only while set, so settings without them keep their old shape. */
function withOptionalKeys(config: TranscriptionConfig, keys: OptionalVoiceKeys): TranscriptionConfig {
  const { testApiKey: _test, geminiApiKey: _gemini, geminiTestApiKey: _geminiTest, ...rest } = config;
  return { ...rest, ...Object.fromEntries(Object.entries(keys).filter(([, key]) => key)) };
}

function stripSecretsFromSettings(base: CompanionSettings): CompanionSettings {
  return {
    ...base,
    namerConfig: base.namerConfig.backend === "openai" ? { ...base.namerConfig, apiKey: "" } : base.namerConfig,
    transcriptionConfig: withOptionalKeys({ ...base.transcriptionConfig, apiKey: "" }, {}),
  };
}

function hasInlineSecrets(base: CompanionSettings): boolean {
  return (
    (base.namerConfig.backend === "openai" && base.namerConfig.apiKey.length > 0) ||
    base.transcriptionConfig.apiKey.length > 0 ||
    !!base.transcriptionConfig.testApiKey ||
    !!base.transcriptionConfig.geminiApiKey ||
    !!base.transcriptionConfig.geminiTestApiKey
  );
}

function normalize(raw: Partial<CompanionSettings> | null | undefined): CompanionSettings {
  const serverSlug = typeof raw?.serverSlug === "string" ? normalizeServerSlug(raw.serverSlug) : "";
  return {
    serverName: typeof raw?.serverName === "string" ? raw.serverName : "",
    serverId: typeof raw?.serverId === "string" ? raw.serverId : "",
    serverSlug: serverSlug && isValidServerSlug(serverSlug) ? serverSlug : "",
    serverTimeZone: typeof raw?.serverTimeZone === "string" ? (canonicalTimeZone(raw.serverTimeZone) ?? "") : "",
    restartUpdatesCheckout: typeof raw?.restartUpdatesCheckout === "boolean" ? raw.restartUpdatesCheckout : true,
    diagnostics: parseDiagnosticsSettings(raw?.diagnostics),
    backupRepoUrl: typeof raw?.backupRepoUrl === "string" ? raw.backupRepoUrl : "",
    backupHost: normalizeBackupHost(raw?.backupHost),
    pushoverUserKey: typeof raw?.pushoverUserKey === "string" ? raw.pushoverUserKey : "",
    pushoverApiToken: typeof raw?.pushoverApiToken === "string" ? raw.pushoverApiToken : "",
    pushoverDelaySeconds:
      typeof raw?.pushoverDelaySeconds === "number" && raw.pushoverDelaySeconds >= 5 ? raw.pushoverDelaySeconds : 30,
    pushoverEnabled: typeof raw?.pushoverEnabled === "boolean" ? raw.pushoverEnabled : true,
    pushoverEventFilters: normalizePushoverEventFilters(raw?.pushoverEventFilters),
    needsInputReminders: normalizeNeedsInputReminderSettings(raw?.needsInputReminders),
    assistantOrderEnabled: raw?.assistantOrderEnabled === true,
    pushoverBaseUrl: typeof raw?.pushoverBaseUrl === "string" ? raw.pushoverBaseUrl : "",
    maxKeepAlive: typeof raw?.maxKeepAlive === "number" && raw.maxKeepAlive >= 0 ? Math.floor(raw.maxKeepAlive) : 0,
    heavyRepoModeEnabled: typeof raw?.heavyRepoModeEnabled === "boolean" ? raw.heavyRepoModeEnabled : false,
    namerConfig: normalizeNamerConfig(raw),
    autoNamerEnabled: typeof raw?.autoNamerEnabled === "boolean" ? raw.autoNamerEnabled : true,
    transcriptionConfig: normalizeTranscriptionConfig(raw),
    editorConfig: normalizeEditorConfig(raw),
    sleepInhibitorDurationMinutes:
      typeof raw?.sleepInhibitorDurationMinutes === "number" && raw.sleepInhibitorDurationMinutes >= 1
        ? Math.floor(raw.sleepInhibitorDurationMinutes)
        : 5,
    sidebarViewMode: normalizeSidebarViewMode(raw?.sidebarViewMode),
    questmasterCompactSort: normalizeQuestmasterCompactSort(raw?.questmasterCompactSort),
    chatMessageLineHeight: normalizeChatMessageLineHeight(raw?.chatMessageLineHeight),
    scenicBackground: normalizeScenicBackground(raw?.scenicBackground),
    typingEffect: normalizeTypingEffect(raw?.typingEffect),
    typingThrows: normalizeTypingThrows(raw?.typingThrows),
    sendKeyScheme: normalizeSendKeyScheme(raw?.sendKeyScheme),
    codexLeaderContextWindowOverrideTokens:
      typeof raw?.codexLeaderContextWindowOverrideTokens === "number" && raw.codexLeaderContextWindowOverrideTokens >= 1
        ? Math.floor(raw.codexLeaderContextWindowOverrideTokens)
        : 1_000_000,
    codexNonLeaderAutoCompactThresholdPercent:
      typeof raw?.codexNonLeaderAutoCompactThresholdPercent === "number" &&
      raw.codexNonLeaderAutoCompactThresholdPercent >= 1 &&
      raw.codexNonLeaderAutoCompactThresholdPercent <= 100
        ? Math.floor(raw.codexNonLeaderAutoCompactThresholdPercent)
        : 90,
    codexLeaderRecycleThresholdTokens:
      typeof raw?.codexLeaderRecycleThresholdTokens === "number" && raw.codexLeaderRecycleThresholdTokens >= 1
        ? Math.floor(raw.codexLeaderRecycleThresholdTokens)
        : CODEX_LEADER_RECYCLE_FALLBACK_THRESHOLD_TOKENS,
    codexLeaderRecycleThresholdTokensByModel: normalizeCodexLeaderRecycleThresholdTokensByModel(
      raw?.codexLeaderRecycleThresholdTokensByModel,
    ),
    codexLeaderCompactionMode: normalizeCodexLeaderCompactionMode(raw?.codexLeaderCompactionMode),
    leaderProfilePools: normalizeLeaderProfilePoolSettings(raw?.leaderProfilePools),
    leaderProfileCollapsedPools: Array.isArray(raw?.leaderProfileCollapsedPools)
      ? normalizeLeaderProfileCollapsedPools(raw.leaderProfileCollapsedPools)
      : undefined,
    leaderProfileAnimalsOfferDone: raw?.leaderProfileAnimalsOfferDone === true ? true : undefined,
    glossaryOpened: raw?.glossaryOpened === true ? true : undefined,
    remindLaterUnit: normalizeRemindLaterUnit(raw?.remindLaterUnit),
    shortcutSettings: parseShortcutSettings(raw?.shortcutSettings),
    sessionDefaults: normalizeSessionDefaults(raw?.sessionDefaults ?? DEFAULT_SESSION_DEFAULTS),
    workerSlotLimits: normalizeWorkerSlotLimits(raw?.workerSlotLimits),
    // Before the list, each provider's council model was saved with the session defaults.
    councilMembers: normalizeCouncilMembers(
      raw?.councilMembers !== undefined
        ? raw.councilMembers
        : (raw?.sessionDefaults as { council?: unknown } | undefined)?.council,
    ),
    // Saved before the assistant replaced the leaders' Scribes: their backend and context limit carry over.
    assistantBackend: normalizeAssistantBackend(raw?.assistantBackend ?? retiredScribeSettings(raw).scribeBackend),
    assistantContextLimitTokens: normalizeAssistantContextLimit(
      raw?.assistantContextLimitTokens ?? retiredScribeSettings(raw).scribeContextLimitTokens,
    ),
    // Retired: `leaderTopics` (topics for leaders, now always on) is dropped from older files.
    updatedAt: typeof raw?.updatedAt === "number" ? raw.updatedAt : 0,
  };
}

function loadSecretsFromDisk(): CompanionSecrets {
  try {
    if (existsSync(secretsPath)) {
      // sync-ok: cold path, cached after first load
      const raw = readFileSync(secretsPath, "utf-8"); // sync-ok: cold path, cached after first load
      return normalizeSecrets(JSON.parse(raw) as Record<string, unknown>);
    }
  } catch {
    return normalizeSecrets(null);
  }
  return normalizeSecrets(null);
}

function ensureLoaded(): void {
  if (loaded) return;
  let normalized = normalize(null);
  legacyMachineSettings = null;
  try {
    if (existsSync(filePath)) {
      // sync-ok: cold path, cached after first load
      const raw = readFileSync(filePath, "utf-8"); // sync-ok: cold path, cached after first load
      const parsed = JSON.parse(raw) as Partial<CompanionSettings>;
      normalized = normalize(parsed);
      legacyMachineSettings = readLegacyMachineSettings(parsed);
    }
  } catch {
    normalized = normalize(null);
  }

  if (!secretsLoaded) {
    const persistedSecrets = loadSecretsFromDisk();
    secrets = {
      namerOpenAIApiKey:
        persistedSecrets.namerOpenAIApiKey ||
        (normalized.namerConfig.backend === "openai" ? normalized.namerConfig.apiKey : ""),
      transcriptionApiKey: persistedSecrets.transcriptionApiKey || normalized.transcriptionConfig.apiKey,
      openAITestApiKey: persistedSecrets.openAITestApiKey || normalized.transcriptionConfig.testApiKey || "",
      geminiApiKey: persistedSecrets.geminiApiKey || normalized.transcriptionConfig.geminiApiKey || "",
      geminiTestApiKey: persistedSecrets.geminiTestApiKey || normalized.transcriptionConfig.geminiTestApiKey || "",
    };
    secretsLoaded = true;
  }

  settings = mergeSecretsIntoSettings(normalized, secrets);

  if (hasInlineSecrets(normalized)) {
    persist();
    persistSecrets();
  }
  loaded = true;
}

function persist(): void {
  const data = JSON.stringify({ ...stripSecretsFromSettings(settings), ...legacyMachineSettings }, null, 2);
  const path = filePath; // capture current path before any async re-assignment
  mkdirSync(dirname(path), { recursive: true });
  // Chain writes so each waits for the previous to finish. This prevents
  // an earlier write from completing after a later one and overwriting it.
  _pendingWrite = _pendingWrite.then(() => writeFile(path, data, "utf-8").catch(() => {}));
}

function persistSecrets(): void {
  const data = JSON.stringify(secrets, null, 2);
  const path = secretsPath; // capture current path before any async re-assignment
  mkdirSync(dirname(path), { recursive: true });
  _pendingSecretsWrite = _pendingSecretsWrite.then(() => writeFile(path, data, "utf-8").catch(() => {}));
}

/** Claude/Codex binaries from the time they were global settings, kept in `CompanionSettings` files of older builds. */
export interface LegacyMachineSettings {
  claudeBinary: string;
  codexBinary: string;
}

/**
 * The Claude/Codex binaries an older build saved as server settings, or null
 * when there are none left to move to the coordinator machine's settings.
 */
export function getLegacyMachineSettings(): LegacyMachineSettings | null {
  ensureLoaded();
  return legacyMachineSettings ? { ...legacyMachineSettings } : null;
}

/** Remove the old global binaries from the settings file once they are stored per machine. */
export function clearLegacyMachineSettings(): void {
  ensureLoaded();
  if (!legacyMachineSettings) return;
  legacyMachineSettings = null;
  persist();
}

function readLegacyMachineSettings(raw: Record<string, unknown>): LegacyMachineSettings | null {
  const claudeBinary = typeof raw.claudeBinary === "string" ? raw.claudeBinary : "";
  const codexBinary = typeof raw.codexBinary === "string" ? raw.codexBinary : "";
  return claudeBinary || codexBinary ? { claudeBinary, codexBinary } : null;
}

/** The settings file this server reads and writes. */
export function getSettingsFilePath(): string {
  return filePath;
}

export function getSettings(): CompanionSettings {
  ensureLoaded();
  return { ...settings, serverSlug: settings.serverSlug || defaultServerSlugForPort(settingsPort) };
}

export function updateSettings(
  patch: Partial<
    Pick<
      CompanionSettings,
      | "pushoverUserKey"
      | "pushoverApiToken"
      | "pushoverDelaySeconds"
      | "pushoverEnabled"
      | "pushoverEventFilters"
      | "needsInputReminders"
      | "assistantOrderEnabled"
      | "pushoverBaseUrl"
      | "maxKeepAlive"
      | "heavyRepoModeEnabled"
      | "namerConfig"
      | "autoNamerEnabled"
      | "transcriptionConfig"
      | "editorConfig"
      | "sleepInhibitorDurationMinutes"
      | "sidebarViewMode"
      | "questmasterCompactSort"
      | "chatMessageLineHeight"
      | "scenicBackground"
      | "typingEffect"
      | "typingThrows"
      | "sendKeyScheme"
      | "codexLeaderContextWindowOverrideTokens"
      | "codexNonLeaderAutoCompactThresholdPercent"
      | "codexLeaderRecycleThresholdTokens"
      | "codexLeaderRecycleThresholdTokensByModel"
      | "codexLeaderCompactionMode"
      | "leaderProfilePools"
      | "leaderProfileCollapsedPools"
      | "remindLaterUnit"
      | "leaderProfileAnimalsOfferDone"
      | "glossaryOpened"
      | "shortcutSettings"
      | "sessionDefaults"
      | "workerSlotLimits"
      | "councilMembers"
      | "assistantBackend"
      | "assistantContextLimitTokens"
      | "serverSlug"
      | "serverTimeZone"
      | "restartUpdatesCheckout"
      | "diagnostics"
      | "backupRepoUrl"
      | "backupHost"
    >
  >,
): CompanionSettings {
  ensureLoaded();
  // Filter out undefined values so they don't overwrite existing settings
  const defined = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
  if (defined.pushoverEventFilters) {
    defined.pushoverEventFilters = normalizePushoverEventFilters(defined.pushoverEventFilters);
  }
  if (defined.needsInputReminders) {
    defined.needsInputReminders = normalizeNeedsInputReminderSettings(defined.needsInputReminders);
  }
  if (defined.leaderProfilePools) {
    defined.leaderProfilePools = normalizeLeaderProfilePoolSettings(defined.leaderProfilePools);
  }
  if (defined.leaderProfileCollapsedPools) {
    defined.leaderProfileCollapsedPools = normalizeLeaderProfileCollapsedPools(defined.leaderProfileCollapsedPools);
  }
  if (defined.sessionDefaults) {
    defined.sessionDefaults = normalizeSessionDefaults(defined.sessionDefaults);
  }
  if (defined.diagnostics) defined.diagnostics = parseDiagnosticsSettings(defined.diagnostics);
  if (defined.scenicBackground !== undefined)
    defined.scenicBackground = normalizeScenicBackground(defined.scenicBackground);
  if (defined.typingEffect !== undefined) defined.typingEffect = normalizeTypingEffect(defined.typingEffect);
  if (defined.typingThrows !== undefined) defined.typingThrows = normalizeTypingThrows(defined.typingThrows);
  if (defined.workerSlotLimits) {
    defined.workerSlotLimits = normalizeWorkerSlotLimits(defined.workerSlotLimits);
  }
  if (defined.councilMembers) defined.councilMembers = normalizeCouncilMembers(defined.councilMembers);
  if (defined.assistantBackend !== undefined)
    defined.assistantBackend = normalizeAssistantBackend(defined.assistantBackend);
  if (defined.assistantContextLimitTokens !== undefined)
    defined.assistantContextLimitTokens = normalizeAssistantContextLimit(defined.assistantContextLimitTokens);
  if (typeof defined.serverSlug === "string") {
    const normalizedSlug = normalizeServerSlug(defined.serverSlug);
    if (!isValidServerSlug(normalizedSlug)) {
      delete defined.serverSlug;
    } else {
      defined.serverSlug = normalizedSlug;
    }
  }
  if (typeof defined.serverTimeZone === "string") {
    const zone = defined.serverTimeZone.trim() ? canonicalTimeZone(defined.serverTimeZone) : "";
    if (zone === null) delete defined.serverTimeZone;
    else defined.serverTimeZone = zone;
  }

  if (defined.namerConfig) {
    const nextNamerConfig = defined.namerConfig as NamerConfig;
    if (nextNamerConfig.backend === "openai") {
      secrets = {
        ...secrets,
        namerOpenAIApiKey: nextNamerConfig.apiKey,
      };
    }
  }

  if (defined.transcriptionConfig) {
    const nextTranscriptionConfig = defined.transcriptionConfig as TranscriptionConfig;
    secrets = {
      ...secrets,
      transcriptionApiKey: nextTranscriptionConfig.apiKey,
      openAITestApiKey: nextTranscriptionConfig.testApiKey ?? "",
      geminiApiKey: nextTranscriptionConfig.geminiApiKey ?? "",
      geminiTestApiKey: nextTranscriptionConfig.geminiTestApiKey ?? "",
    };
  }

  settings = {
    ...settings,
    ...defined,
    updatedAt: Date.now(),
  };
  settings = mergeSecretsIntoSettings(settings, secrets);
  persist();
  if (defined.namerConfig || defined.transcriptionConfig) {
    persistSecrets();
  }
  return getSettings();
}

/** How many workers a leader on `backendType` may keep in its herd; reviewers do not count. */
export function getWorkerSlotLimit(backendType: string | undefined): number {
  ensureLoaded();
  return workerSlotLimitFor(normalizeWorkerSlotLimits(settings.workerSlotLimits), backendType);
}

export function getServerName(): string {
  ensureLoaded();
  return settings.serverName;
}

export function setServerName(name: string): void {
  ensureLoaded();
  settings = { ...settings, serverName: name.trim(), updatedAt: Date.now() };
  persist();
}

export function getServerId(): string {
  ensureLoaded();
  if (!settings.serverId) {
    settings = { ...settings, serverId: randomUUID(), updatedAt: Date.now() };
    persist();
  }
  return settings.serverId;
}

export function getServerSlug(): string {
  ensureLoaded();
  if (!settings.serverSlug) {
    settings = { ...settings, serverSlug: defaultServerSlugForPort(settingsPort), updatedAt: Date.now() };
    persist();
  }
  return settings.serverSlug;
}

/**
 * Scope settings to a port-specific file (`settings-{port}.json`).
 * Must be called once at server startup, before any settings access.
 * On first use, migrates from the legacy shared `settings.json` (if it exists)
 * but clears `serverId` so each instance gets its own unique identity.
 */
export async function initWithPort(port: number): Promise<void> {
  settingsPort = port;
  const portPath = join(homedir(), ".companion", `settings-${port}.json`);
  const portSecretsPath = deriveSecretsPath(portPath);
  if (!existsSync(portPath) && existsSync(LEGACY_PATH)) {
    // sync-ok: cold path, cached after first load
    try {
      const raw = readFileSync(LEGACY_PATH, "utf-8"); // sync-ok: cold path, cached after first load
      const parsedLegacy = JSON.parse(raw) as Partial<CompanionSettings>;
      const legacy = normalize(parsedLegacy);
      const migrated = {
        ...stripSecretsFromSettings(legacy),
        ...readLegacyMachineSettings(parsedLegacy),
        serverId: "",
        serverSlug: "",
        updatedAt: Date.now(),
      };
      const migratedSecrets = normalizeSecrets({
        namerOpenAIApiKey: legacy.namerConfig.backend === "openai" ? legacy.namerConfig.apiKey : "",
        transcriptionApiKey: legacy.transcriptionConfig.apiKey,
      });
      mkdirSync(dirname(portPath), { recursive: true });
      await writeFile(portPath, JSON.stringify(migrated, null, 2), "utf-8");
      if (migratedSecrets.namerOpenAIApiKey || migratedSecrets.transcriptionApiKey) {
        await writeFile(portSecretsPath, JSON.stringify(migratedSecrets, null, 2), "utf-8");
      }
    } catch {
      // Migration failed — start fresh from the new path
    }
  }
  resetPaths(portPath);
  loaded = false;
  secretsLoaded = false;
}

/** Wait for any pending async writes to complete. Test-only. */
export function _flushForTest(): Promise<void> {
  return Promise.all([_pendingWrite, _pendingSecretsWrite]).then(() => undefined);
}

export function _resetForTest(customPath?: string, customPort?: number | null): void {
  loaded = false;
  secretsLoaded = false;
  settingsPort = customPort ?? null;
  resetPaths(customPath || DEFAULT_PATH);
  settings = normalize(null);
  legacyMachineSettings = null;
  secrets = normalizeSecrets(null);
  _pendingWrite = Promise.resolve();
  _pendingSecretsWrite = Promise.resolve();
}

export function _getSecretsPathForTest(customSettingsPath?: string): string {
  return deriveSecretsPath(customSettingsPath || filePath);
}

function parseTopLevelTomlString(raw: string, key: string): string {
  const matcher = new RegExp(`^${key}\\s*=\\s*"((?:[^"\\\\]|\\\\.)*)"\\s*(?:#.*)?$`);
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (/^\[.*\]$/.test(trimmed)) break;
    const match = matcher.exec(trimmed);
    if (match?.[1]) {
      return match[1].replace(/\\"/g, '"');
    }
  }
  return "";
}

/**
 * Read the user's configured default model from ~/.claude/settings.json.
 * Returns empty string if the file doesn't exist, isn't valid JSON, or
 * has no model field. This is the user-level default — project-level
 * settings may override it in the CLI, which is why session creation
 * should pass it explicitly when the user selects "Default".
 */
export async function getClaudeUserDefaultModel(): Promise<string> {
  try {
    const raw = await readFile(join(homedir(), ".claude", "settings.json"), "utf-8");
    const parsed = JSON.parse(raw);
    if (typeof parsed.model === "string") return parsed.model;
  } catch {
    // File doesn't exist or isn't valid JSON
  }
  return "";
}

/**
 * Read the user's configured default model from ~/.codex/config.toml.
 * Returns empty string if the file doesn't exist, has no top-level model
 * entry, or can't be parsed conservatively.
 */
export async function getCodexUserDefaultModel(): Promise<string> {
  try {
    const raw = await readFile(join(homedir(), ".codex", "config.toml"), "utf-8");
    return parseTopLevelTomlString(raw, "model");
  } catch {
    // File doesn't exist or isn't readable
  }
  return "";
}
