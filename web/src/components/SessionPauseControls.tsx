import { useState } from "react";
import { api } from "../api.js";
import { useStore } from "../store.js";
import type { CodexAutoPauseHeldInput, CodexResultErrorFamily, PausedInboundMessage, SessionState } from "../types.js";
import { Spinner } from "./LoadingIndicators.js";

export function PauseIcon({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" className={className} aria-hidden="true">
      <path d="M4.5 3A1.5 1.5 0 003 4.5v7A1.5 1.5 0 004.5 13h1A1.5 1.5 0 007 11.5v-7A1.5 1.5 0 005.5 3h-1zM10.5 3A1.5 1.5 0 009 4.5v7a1.5 1.5 0 001.5 1.5h1a1.5 1.5 0 001.5-1.5v-7A1.5 1.5 0 0011.5 3h-1z" />
    </svg>
  );
}

export function PlayIcon({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" className={className} aria-hidden="true">
      <path d="M5 3.5a.75.75 0 011.2-.6l5 3.75a.75.75 0 010 1.2l-5 3.75A.75.75 0 015 11V3.5z" />
    </svg>
  );
}

type HeldInputListItem = PausedInboundMessage | CodexAutoPauseHeldInput;

function formatHeldSource(item: HeldInputListItem, sanitizeAutomaticRouting: boolean): string {
  if (sanitizeAutomaticRouting) {
    if (item.message.takodeHerdBatch || item.message.agentSource?.sessionId === "herd-events") return "Herd Events";
    if (item.message.agentSource?.sessionId.startsWith("timer:")) return "Timer";
    return item.source === "programmatic" ? "Automatic" : "Browser";
  }
  if (item.message.agentSource?.sessionLabel) return item.message.agentSource.sessionLabel;
  if (item.message.agentSource?.sessionId) return item.message.agentSource.sessionId;
  if (item.message.takodeHerdBatch) return "Herd";
  return item.source === "programmatic" ? "External" : "Browser";
}

function formatHeldPreview(item: HeldInputListItem, sanitizeAutomaticPayload: boolean): string {
  if (sanitizeAutomaticPayload) {
    if (item.message.takodeHerdBatch || item.message.agentSource?.sessionId === "herd-events") return "Held herd event";
    if (item.message.agentSource?.sessionId.startsWith("timer:")) return "Held timer input";
    const imageCount = item.message.imageRefs?.length ?? 0;
    if (imageCount > 0) return `Held input with ${imageCount} image attachment${imageCount === 1 ? "" : "s"}`;
    return item.source === "programmatic" ? "Held automatic input" : "Held browser input";
  }
  const content = item.message.content.trim();
  if (content) return content;
  const imageCount = item.message.imageRefs?.length ?? 0;
  if (imageCount > 0) return `${imageCount} prepared image attachment${imageCount === 1 ? "" : "s"}`;
  return "Held input";
}

function fixedAutoPauseCause(family: CodexResultErrorFamily): string {
  switch (family) {
    case "copilot_auth_refresh_exhausted":
      return "Copilot sign-in failed";
    case "copilot_auth_refresh_invalidated":
      return "Copilot sign-in expired while Takode was reconnecting";
    case "model_not_supported":
      return "The selected model is not available";
    case "model_backend_stream_error":
      return "The model connection dropped repeatedly";
    default:
      return "The model connection failed";
  }
}

function autoPauseGuidance(
  family: CodexResultErrorFamily,
  recoveryProgress: "testing" | "active" | null,
  releaseAccepted: boolean,
): string {
  if (releaseAccepted) {
    return "Takode accepted your request and is releasing the held inputs.";
  }
  if (recoveryProgress === "active") {
    return "Your current message is running. Held automatic inputs will send when it finishes successfully.";
  }
  if (recoveryProgress === "testing") {
    return "Takode is checking this session with your current message. Held inputs will send if it finishes successfully.";
  }

  switch (family) {
    case "copilot_auth_refresh_exhausted":
    case "copilot_auth_refresh_invalidated":
      return "Sign in to Copilot again, then retry this session. Held inputs will stay paused until it succeeds.";
    case "model_not_supported":
      return "Choose a supported model, then try again. Held inputs will stay paused until this session succeeds.";
    case "model_backend_stream_error":
    default:
      return "Takode will keep these inputs paused until this session completes a message successfully. They will then send automatically.";
  }
}

function formatAutoPauseTime(pausedAt: number): string {
  return new Date(pausedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function formatHeldTime(item: HeldInputListItem): string {
  return new Date(item.queuedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function getHeldCount(item: HeldInputListItem): number {
  return "count" in item ? Math.max(1, item.count) : 1;
}

/**
 * Pause other input sources, in Session Info: CLI, timer, herd and programmatic input wait until
 * resumed, while the user's own messages still send and the turn that runs goes on. The composer
 * shows the pause (ComposerPausedLine), and a leader's Pause there also stops its turn.
 */
export function SessionPauseSourcesControl({ sessionId }: { sessionId: string }) {
  const pause = useStore((s) => s.sessions.get(sessionId)?.pause ?? null);
  const { busy, toggle } = useTogglePauseSources(sessionId, !!pause?.pausedAt);
  return (
    <div data-testid="session-info-pause-sources" className="flex items-center justify-between gap-2">
      <span className="min-w-0 text-[11px] leading-snug text-cc-muted">
        {pause?.pausedAt ? "Other input sources are paused" : "Other input sources"}
      </span>
      <PauseOtherSourcesButton
        isPaused={!!pause?.pausedAt}
        heldCount={pause?.queuedMessages.length ?? 0}
        busy={busy}
        onToggle={toggle}
      />
    </div>
  );
}

/** Pause or resume a session's other input sources, one request at a time; `stopTurn` ends its turn with the pause. */
export function useTogglePauseSources(sessionId: string, isPaused: boolean, options?: { stopTurn?: boolean }) {
  const [busy, setBusy] = useState(false);
  const toggle = async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (isPaused) await api.unpauseSession(sessionId);
      else await api.pauseSession(sessionId, options);
    } catch (err) {
      console.error("[session-pause] failed to toggle pause:", err);
    } finally {
      setBusy(false);
    }
  };
  return { busy, toggle };
}

export function PauseOtherSourcesButton({
  isPaused,
  heldCount,
  busy,
  onToggle,
}: {
  isPaused: boolean;
  heldCount: number;
  busy: boolean;
  onToggle: () => void;
}) {
  const title = isPaused
    ? "Resume other input sources. Releases held CLI, timer, herd, and programmatic work."
    : "Pause other input sources. Your own messages still send; CLI, timer, herd, and programmatic work is held.";

  return (
    <button
      type="button"
      onClick={onToggle}
      disabled={busy}
      data-testid="session-pause-sources-button"
      aria-pressed={isPaused}
      aria-label={isPaused ? "Resume other input sources" : "Pause other input sources"}
      title={title}
      className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-[11px] font-medium transition-colors ${
        busy ? "cursor-wait opacity-60" : "cursor-pointer"
      } ${
        isPaused
          ? "border border-cc-attention/75 bg-cc-attention-bg text-cc-attention-strong hover:bg-cc-warning/15"
          : "text-cc-muted hover:bg-cc-hover hover:text-cc-fg"
      }`}
    >
      {isPaused ? <PlayIcon /> : <PauseIcon />}
      <span>{isPaused ? "Resume sources" : "Pause sources"}</span>
      {isPaused && heldCount > 0 && (
        <span className="rounded border border-cc-attention/45 bg-cc-card/70 px-1.5 py-0.5 font-mono-code text-[10px] text-cc-attention-strong">
          {heldCount}
        </span>
      )}
    </button>
  );
}

/** What a pause holds: where each input came from, its text and when it arrived. */
export function HeldInputList({ items, automatic = false }: { items: HeldInputListItem[]; automatic?: boolean }) {
  return (
    <div
      data-testid="composer-held-input-list"
      className={`max-h-40 overflow-y-auto border-cc-attention/45 bg-cc-card/70 text-[11px] ${
        automatic ? "mt-2 rounded-md border" : "border-t"
      }`}
    >
      {items.length === 0 ? (
        <div className="px-4 py-2 text-cc-muted">No held input yet.</div>
      ) : (
        items.map((item) => (
          <div
            key={item.id}
            className={`grid grid-cols-[auto_minmax(0,1fr)_auto] gap-2 border-t border-cc-attention/25 py-2 first:border-t-0 ${
              automatic ? "px-2.5" : "px-4"
            }`}
          >
            <span className="font-medium text-cc-attention-strong">{formatHeldSource(item, automatic)}</span>
            <span className="min-w-0 truncate text-cc-fg">{formatHeldPreview(item, automatic)}</span>
            <span className="flex items-center gap-1 font-mono-code text-[10px] text-cc-muted">
              {getHeldCount(item) > 1 && (
                <span className="rounded bg-cc-warning/15 px-1 text-cc-attention-strong">x{getHeldCount(item)}</span>
              )}
              {formatHeldTime(item)}
            </span>
          </div>
        ))
      )}
    </div>
  );
}

/**
 * Codex's automatic pause after repeated model errors: automatic inputs wait until a message of the
 * user's succeeds. A pause the user made is the box's top line instead (ComposerPausedLine).
 */
export function AutoPausedInputBanner({
  autoPause,
  autoPauseRecoveryProgress,
  heldCount,
  onReleaseAutoPausedInputs,
}: {
  autoPause: SessionState["codex_result_error_auto_pause"];
  autoPauseRecoveryProgress?: "testing" | "active" | null;
  heldCount: number;
  onReleaseAutoPausedInputs?: (pausedAt: number) => void;
}) {
  const [open, setOpen] = useState(false);
  if (!autoPause?.pausedAt) return null;
  const queued = autoPause.heldInputs ?? [];
  const visibleCount = Math.max(
    heldCount,
    queued.reduce((total, item) => total + getHeldCount(item), 0),
  );
  const label = visibleCount === 1 ? "1 held input" : `${visibleCount} held inputs`;
  const cause = `Cause: ${fixedAutoPauseCause(autoPause.family)} at ${formatAutoPauseTime(autoPause.pausedAt)}.`;
  const releaseAccepted = autoPause.releaseProgress?.status === "releasing";
  const guidance = autoPauseGuidance(autoPause.family, autoPauseRecoveryProgress ?? null, releaseAccepted);

  return (
    <div className="px-4 pt-2">
      <div
        data-testid="composer-paused-banner"
        className="rounded-lg border border-cc-attention/75 bg-cc-attention-bg px-2.5 py-2 text-[11px] text-cc-fg"
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="composer-paused-chip"
            onClick={() => setOpen((value) => !value)}
            aria-expanded={open}
            title={`Automatic inputs paused, ${label}. ${cause} ${guidance}`}
            className="inline-flex min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1 py-0.5 text-left font-medium text-cc-attention-strong transition-colors hover:bg-cc-warning/10"
          >
            <PauseIcon className="h-3.5 w-3.5 shrink-0" />
            <span className="shrink-0">Automatic inputs paused</span>
            <span
              data-testid="composer-held-count-chip"
              className="rounded border border-cc-attention/45 bg-cc-card/70 px-1.5 py-0.5 font-mono-code text-[10px] text-cc-attention-strong"
            >
              {`· ${visibleCount} held`}
            </span>
          </button>
          {onReleaseAutoPausedInputs && (
            <button
              type="button"
              data-testid="composer-auto-pause-release"
              disabled={releaseAccepted}
              onClick={() => onReleaseAutoPausedInputs(autoPause.pausedAt!)}
              title={
                releaseAccepted
                  ? "Takode accepted your request and is releasing the held inputs."
                  : "Release the automatic inputs held by this pause."
              }
              className={`ml-auto inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-cc-attention/70 ${
                releaseAccepted
                  ? "cursor-wait border-cc-attention/25 bg-cc-card/40 text-cc-muted"
                  : "cursor-pointer border-cc-attention/55 bg-cc-card/65 text-cc-attention-strong hover:bg-cc-warning/10"
              }`}
            >
              {releaseAccepted && <Spinner className="h-2.5 w-2.5" />}
              {releaseAccepted ? "Releasing…" : "Release now"}
            </button>
          )}
          <div
            data-testid="composer-auto-pause-guidance"
            role="status"
            aria-live="polite"
            aria-atomic="true"
            className="min-w-0 basis-full space-y-0.5 break-words text-cc-fg sm:pl-1"
          >
            <p>{cause}</p>
            <p>{guidance}</p>
          </div>
        </div>
        {open && <HeldInputList items={queued} automatic />}
      </div>
    </div>
  );
}
