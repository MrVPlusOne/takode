import type {
  BrowserIncomingMessage,
  BufferedBrowserEvent,
  ReplayableBrowserIncomingMessage,
} from "../session-types.js";

const NON_REPLAYABLE_BROWSER_EVENT_TYPES = new Set<string>([
  "session_init",
  "browser_connection_probe",
  "event_replay",
  "leader_group_idle",
  "attention_alert",
  "quest_list_updated",
  "session_quest_claimed",
  "quest_lifecycle_event",
  "session_name_update", // Legacy persisted-event-buffer tombstone; no current-build producer.
  "tree_groups_update",
  "leader_projection_snapshot",
  "synced_projection_snapshot",
  "synced_projection_update",
  "synced_projection_subscriptions_ack",
  "codex_pending_inputs",
  // Drafts: every state_snapshot carries the current drafts, so replaying old keystrokes adds nothing.
  "session_draft_update",
  "waiting_messages_update",
  // Kept voice results also travel in every state_snapshot's drafts.
  "voice_result_pending",
  // Every state_snapshot carries the current board, completed board and row statuses. Each update is a
  // full copy (hundreds of KB on a busy leader), so buffering them bloated leader saves to megabytes.
  "board_updated",
  // Same for the notification list and attention records: each update is a full copy, and every bounded
  // subscribe sends the current ones in feed_attention_snapshot before any replay (replay needs a bounded view).
  "notification_update",
  "attention_records_update",
]);

export function shouldBufferForReplay(msg: BrowserIncomingMessage): msg is ReplayableBrowserIncomingMessage {
  return shouldBufferForReplayWithContext(msg);
}

export function isHistoryBackedEvent(msg: ReplayableBrowserIncomingMessage): boolean {
  return (
    msg.type === "assistant" ||
    msg.type === "markdown_report" ||
    msg.type === "council_card" ||
    msg.type === "codex_reasoning_detail" ||
    msg.type === "result" ||
    msg.type === "user_message" ||
    msg.type === "leader_user_message" ||
    msg.type === "codex_auto_pause_recovery_summary" ||
    msg.type === "error" ||
    msg.type === "tool_result_preview" ||
    msg.type === "permission_request" ||
    msg.type === "permission_denied" ||
    msg.type === "permission_approved" ||
    msg.type === "compact_boundary" ||
    msg.type === "compact_summary" ||
    msg.type === "compact_marker" ||
    msg.type === "quest_lifecycle_event"
  );
}

/** Transient presentation of a running turn; reconnecting browsers get the current value from the session snapshot. */
const TRANSIENT_SESSION_KEYS = new Set([
  "codex_stream_retry",
  "claude_network_wait",
  "claude_api_retry",
  "turn_progress",
]);

function isTransientUpdate(update: object): boolean {
  const keys = Object.keys(update);
  return keys.length === 1 && TRANSIENT_SESSION_KEYS.has(keys[0]!);
}

export function shouldBufferForReplayWithContext(
  msg: BrowserIncomingMessage,
  context?: { isLeaderSession?: boolean },
): msg is ReplayableBrowserIncomingMessage {
  if (NON_REPLAYABLE_BROWSER_EVENT_TYPES.has(msg.type)) return false;
  if (msg.type === "session_update" && isTransientUpdate(msg.session)) return false;
  if (context?.isLeaderSession === true && isTopLevelTextStreamDelta(msg)) return false;
  return true;
}

export function isReplayableBufferedEvent(
  event: unknown,
  context?: { isLeaderSession?: boolean },
): event is BufferedBrowserEvent {
  if (!event || typeof event !== "object") return false;
  const maybeEvent = event as { seq?: unknown; message?: unknown };
  if (typeof maybeEvent.seq !== "number") return false;
  if (!maybeEvent.message || typeof maybeEvent.message !== "object") return false;
  const maybeMessage = maybeEvent.message as { type?: unknown };
  return (
    typeof maybeMessage.type === "string" &&
    shouldBufferForReplayWithContext(maybeMessage as BrowserIncomingMessage, context)
  );
}

function isTopLevelTextStreamDelta(msg: BrowserIncomingMessage): boolean {
  if (msg.type !== "stream_event") return false;
  if (msg.parent_tool_use_id !== null) return false;
  const event = msg.event;
  if (!event || typeof event !== "object") return false;
  const maybeEvent = event as { type?: unknown; delta?: unknown };
  if (maybeEvent.type !== "content_block_delta") return false;
  const delta = maybeEvent.delta;
  if (!delta || typeof delta !== "object") return false;
  const maybeDelta = delta as { type?: unknown; text?: unknown };
  return maybeDelta.type === "text_delta" && typeof maybeDelta.text === "string";
}
