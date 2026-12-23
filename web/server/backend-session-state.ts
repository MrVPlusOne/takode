import type { MessageProgress } from "../shared/message-progress.js";
import type { BackendReconnectProgress, CodexProviderRetryState } from "./codex-outbound-turn-types.js";

/** Server-owned backend lifecycle and transient recovery presentation. */
export interface BackendSessionState {
  /** Server-authored backend lifecycle state. */
  backend_state?:
    | "initializing"
    | "resuming"
    | "recovering"
    | "connected"
    | "disconnected"
    | "recovery_suppressed"
    | "broken";
  /** Server-authored backend failure detail for disconnected/broken states. */
  backend_error?: string | null;
  /** Server-authored Codex process reconnect progress. */
  backend_reconnect?: BackendReconnectProgress | null;
  /** Server-authored same-turn provider retry progress, separate from process reconnects. */
  codex_provider_retry?: CodexProviderRetryState | null;
  /** Codex-reported internal retry for the current root turn; never restored from disk. */
  codex_stream_retry?: { turnId: string } | null;
  /**
   * A Claude turn is paused because the model API was unreachable; Takode
   * resumes it once the connection is back. `autoResumePaused` means Takode
   * used up its automatic continues for this outage and now waits for new
   * input or a network change. Never restored from disk.
   */
  claude_network_wait?: { since: number; autoResumePaused?: boolean } | null;
  /**
   * Claude Code is retrying a failed model request within the current turn
   * (`api_retry`): `status` is the HTTP status, or null when no response came.
   * Antigravity's retries, which Takode's gateway recognizes, use it too, with no
   * known `maxRetries`. Cleared when the model answers or the turn ends. Never
   * restored from disk.
   */
  claude_api_retry?: { attempt: number; maxRetries: number | null; status: number | null } | null;
  /** What a leader is doing about the user's messages it hasn't answered yet; never restored from disk. */
  leader_message_progress?: MessageProgress[] | null;
  /**
   * Base64 image data in the Claude session's own context since its last
   * compaction; Takode compacts before a turn once it passes a budget
   * (`bridge/claude-image-compaction.ts`).
   */
  claude_context_image_chars?: number;
  /**
   * The session runs, or just ran, on another model because its own model's safeguards refused a
   * request (`bridge/claude-safeguard-fallback.ts`). `chosenModel` is its own; `turnsLeft` counts down
   * to the return to it and, once `returned`, to forgetting this; `wait` is how many turns either
   * takes, doubled each time the returned model refuses again. Choosing a model by hand clears it.
   */
  claude_safeguard_fallback?: { chosenModel: string; wait: number; turnsLeft: number; returned?: true } | null;
}
