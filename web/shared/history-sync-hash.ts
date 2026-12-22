import { compactionMarkerLabel } from "./compaction-marker.js";
import type { BrowserIncomingMessage, ContentBlock } from "../server/session-types.js";

type ComparableHistoryEntry = {
  id?: string;
  role: "user" | "assistant" | "system";
  content: string;
  contentBlocks?: unknown;
  images?: unknown;
  metadata?: unknown;
  agentSource?: unknown;
  parentToolUseId?: string | null;
  model?: string;
  stopReason?: string | null;
  turnDurationMs?: number;
  variant?: string;
  cliUuid?: string;
  timestamp?: number | null;
  mutable?: boolean;
};

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, nested]) => nested !== undefined)
    .sort(([left], [right]) => left.localeCompare(right));
  return `{${entries.map(([key, nested]) => `${JSON.stringify(key)}:${stableStringify(nested)}`).join(",")}}`;
}

function hashString(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function mixHash(state: number, token: string): number {
  let next = state;
  next ^= 0x1f;
  next = Math.imul(next, 0x01000193);
  for (let i = 0; i < token.length; i++) {
    next ^= token.charCodeAt(i);
    next = Math.imul(next, 0x01000193);
  }
  return next >>> 0;
}

function finalizeMixedHash(state: number): string {
  return state.toString(16).padStart(8, "0");
}

function extractTextFromBlocks(blocks: ContentBlock[] | undefined): string {
  if (!blocks?.length) return "";
  return blocks
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("");
}

function normalizeErrorText(msg: Extract<BrowserIncomingMessage, { type: "result" }>["data"]): string | null {
  if (!msg.is_error) return null;
  if (msg.errors?.length) return msg.errors.join(", ");
  if (typeof msg.result === "string" && msg.result.trim().length > 0) return msg.result;
  return "An error occurred";
}

export function isRootThinkingOnlyAssistantHistoryEntry(message: BrowserIncomingMessage): boolean {
  if (message.type !== "assistant" || message.parent_tool_use_id !== null) return false;
  const content = Array.isArray(message.message?.content) ? message.message.content : [];
  return content.length > 0 && content.every((block) => block.type === "thinking");
}

function fingerprintComparableEntry(entry: ComparableHistoryEntry): string {
  if (entry.id && !entry.mutable) {
    return `id:${entry.id}`;
  }
  return hashString(stableStringify(entry));
}

function foldFingerprints(fingerprints: Iterable<string>): string {
  let state = 0x811c9dc5;
  for (const fingerprint of fingerprints) {
    state = mixHash(state, fingerprint);
  }
  return finalizeMixedHash(state);
}

export interface HistorySyncHashOptions {
  suppressRootThinkingOnlyAssistant?: boolean;
  includeMessage?: (message: BrowserIncomingMessage, historyIndex: number) => boolean;
}

function forEachComparableHistoryEntry(
  historyMessages: readonly BrowserIncomingMessage[],
  startIndex: number,
  visitor: (entry: ComparableHistoryEntry, renderedIndex: number, sourceIndex: number) => void,
  options: HistorySyncHashOptions = {},
): number {
  let renderedIndex = 0;
  for (let i = 0; i < historyMessages.length; i++) {
    const historyIndex = startIndex + i;
    const message = historyMessages[i];
    if (!message || (options.includeMessage && !options.includeMessage(message, historyIndex))) continue;
    if (message.type === "user_message") {
      visitor(
        {
          id: message.id || `hist-user-${historyIndex}`,
          role: "user",
          content: message.content,
          images: message.images,
          metadata: message.vscodeSelection ? { vscodeSelection: message.vscodeSelection } : undefined,
          agentSource: message.agentSource,
          timestamp: message.timestamp,
        },
        renderedIndex++,
        i,
      );
      continue;
    }
    if (message.type === "codex_reasoning_detail") {
      visitor(
        {
          id: message.id,
          role: "assistant",
          content: message.text,
          metadata: {
            codexReasoningDetail: {
              status: message.status,
              reasoningTurnId: message.reasoning_turn_id,
              reasoningItemOrdinal: message.reasoning_item_ordinal,
              providerItemId: message.provider_item_id,
              summaryIndex: message.summary_index,
              thinkingTimeMs: message.thinking_time_ms,
            },
            threadKey: message.threadKey,
            questId: message.questId,
          },
          parentToolUseId: message.parent_tool_use_id,
          timestamp: message.timestamp,
          mutable: true,
        },
        renderedIndex++,
        i,
      );
      continue;
    }
    if (message.type === "markdown_report") {
      visitor(
        { id: message.id, role: "assistant", content: message.content, timestamp: message.timestamp },
        renderedIndex++,
        i,
      );
      continue;
    }
    if (message.type === "assistant") {
      if (options.suppressRootThinkingOnlyAssistant && isRootThinkingOnlyAssistantHistoryEntry(message)) continue;
      visitor(
        {
          id: message.message.id,
          role: "assistant",
          content: extractTextFromBlocks(message.message.content),
          contentBlocks: message.message.content,
          parentToolUseId: message.parent_tool_use_id,
          model: message.message.model,
          stopReason: message.message.stop_reason ?? null,
          turnDurationMs: typeof message.turn_duration_ms === "number" ? message.turn_duration_ms : undefined,
          cliUuid: message.uuid,
          timestamp: message.timestamp ?? null,
        },
        renderedIndex++,
        i,
      );
      continue;
    }
    if (message.type === "compact_marker") {
      visitor(
        {
          id: message.id || `compact-${historyIndex}`,
          role: "system",
          content: message.summary || compactionMarkerLabel(message.compactionStatus),
          variant: "info",
          timestamp: null,
        },
        renderedIndex++,
        i,
      );
      continue;
    }
    if (message.type === "codex_auto_pause_recovery_summary") {
      visitor(
        {
          id: message.id,
          role: "system",
          content: message.content,
          metadata: message.recovery,
          variant: "info",
          timestamp: message.timestamp,
          mutable: true,
        },
        renderedIndex++,
        i,
      );
      continue;
    }
    if (message.type === "council_card") {
      visitor(
        {
          id: message.id,
          role: "system",
          content: message.title,
          metadata: {
            threadKey: message.threadKey,
            questId: message.questId,
            council: { councilId: message.councilId, members: message.members },
          },
          variant: "info",
          timestamp: message.timestamp,
        },
        renderedIndex++,
        i,
      );
      continue;
    }
    if (message.type === "quest_lifecycle_event") {
      const label = message.kind === "submitted" ? "Quest submitted" : "Quest claimed";
      visitor(
        {
          id: message.id,
          role: "system",
          content: `${label}: ${message.quest.title}`,
          metadata: {
            threadRefs: message.threadRefs,
            threadKey: message.threadKey,
            questId: message.questId,
            quest: message.quest,
          },
          variant: message.kind === "submitted" ? "quest_submitted" : "quest_claimed",
          timestamp: message.timestamp,
          mutable: true,
        },
        renderedIndex++,
        i,
      );
      continue;
    }
    if (message.type === "permission_denied") {
      visitor(
        {
          id: message.id,
          role: "system",
          content: message.summary,
          variant: "denied",
          timestamp: null,
        },
        renderedIndex++,
        i,
      );
      continue;
    }
    if (message.type === "permission_approved") {
      visitor(
        {
          id: message.id,
          role: "system",
          content: message.summary,
          variant: "approved",
          metadata: message.answers?.length ? { answers: message.answers } : undefined,
          timestamp: null,
        },
        renderedIndex++,
        i,
      );
      continue;
    }
    if (message.type === "task_notification") {
      // Match normalizeHistoryMessages: only produce a ChatMessage when summary exists
      const taskMsg = message as { task_id?: string; summary?: string };
      if (taskMsg.summary) {
        visitor(
          {
            id: `task-notif-${taskMsg.task_id || historyIndex}`,
            role: "system",
            content: taskMsg.summary,
            variant: "task_completed",
            timestamp: null,
          },
          renderedIndex++,
          i,
        );
      }
      continue;
    }
    if (message.type === "result") {
      const errorText = normalizeErrorText(message.data);
      if (errorText) {
        visitor(
          {
            id: `hist-error-${historyIndex}`,
            role: "system",
            content: `Error: ${errorText}`,
            variant: "error",
            timestamp: null,
          },
          renderedIndex++,
          i,
        );
      }
    }
  }
  return renderedIndex;
}

export function computeHistoryMessagesSyncHash(
  historyMessages: readonly BrowserIncomingMessage[],
  startIndex = 0,
  options: HistorySyncHashOptions = {},
): { hash: string; renderedCount: number } {
  const fingerprints: string[] = [];
  const renderedCount = forEachComparableHistoryEntry(
    historyMessages,
    startIndex,
    (entry) => {
      fingerprints.push(fingerprintComparableEntry(entry));
    },
    options,
  );
  return {
    hash: foldFingerprints(fingerprints),
    renderedCount,
  };
}

export function computeHistoryPayloadSyncHash(value: unknown): string {
  return hashString(stableStringify(value));
}

export function computeHistoryPrefixSyncHash(
  historyMessages: readonly BrowserIncomingMessage[],
  renderedCount: number,
  startIndex = 0,
  options: HistorySyncHashOptions = {},
): { hash: string; renderedCount: number; totalRenderedCount: number; sourceCount: number } {
  const normalizedRenderedCount = Math.max(0, Math.floor(renderedCount));
  const fingerprints: string[] = [];
  let sourceCount = 0;
  const totalRenderedCount = forEachComparableHistoryEntry(
    historyMessages,
    startIndex,
    (entry, renderedIndex, sourceIndex) => {
      if (renderedIndex < normalizedRenderedCount) {
        fingerprints.push(fingerprintComparableEntry(entry));
        sourceCount = sourceIndex + 1;
      }
    },
    options,
  );
  return {
    hash: foldFingerprints(fingerprints),
    renderedCount: Math.min(normalizedRenderedCount, totalRenderedCount),
    totalRenderedCount,
    sourceCount,
  };
}
