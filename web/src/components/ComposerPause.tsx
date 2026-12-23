import { useRef, useState } from "react";
import type { SessionPauseState } from "../types.js";
import { LINE_CLASS, useDockHeight } from "./ComposerYourTurn.js";
import { HeldInputList, PauseIcon, PlayIcon } from "./SessionPauseControls.js";

const SPOT_CLASS = "flex h-11 w-11 items-center justify-center rounded-full transition-colors sm:h-8 sm:w-8";

/**
 * The message box's one control over a session's work, left of the image button. A leader pauses
 * instead of stopping: a stopped leader starts again with the next worker event, so its press stops the
 * turn and holds everything but the user's own messages until Resume, in the same spot. Other sessions
 * have a plain Stop. The composer leaves it out during voice input, where it was pressed in place of the
 * mic (Jiayi, Dec 22).
 */
export function ComposerWorkControl({
  leader,
  running,
  paused,
  busy,
  onStop,
  onTogglePause,
}: {
  leader: boolean;
  running: boolean;
  paused: boolean;
  /** A pause or resume is on its way. */
  busy: boolean;
  onStop: () => void;
  onTogglePause: () => void;
}) {
  if (leader && (running || paused)) {
    return (
      <button
        type="button"
        data-testid={paused ? "composer-resume-button" : "composer-pause-button"}
        onClick={onTogglePause}
        aria-label={paused ? "Resume" : "Pause"}
        aria-busy={busy || undefined}
        title={
          paused
            ? "Resume: worker events and timers held meanwhile go in"
            : "Pause: stop now, and hold worker events and timers until you resume"
        }
        className={`${SPOT_CLASS} cursor-pointer ${
          paused
            ? "bg-cc-attention/15 text-cc-attention-strong hover:bg-cc-attention/25"
            : "bg-cc-hover text-cc-muted hover:text-cc-fg"
        }`}
      >
        {paused ? <PlayIcon className="h-5 w-5 sm:h-4 sm:w-4" /> : <PauseIcon className="h-5 w-5 sm:h-4 sm:w-4" />}
      </button>
    );
  }
  if (!running) return null;
  return (
    <button
      type="button"
      data-testid="composer-stop-button"
      onClick={onStop}
      aria-label="Stop generation"
      title="Stop generation"
      className={`${SPOT_CLASS} cursor-pointer bg-cc-error/10 text-cc-error hover:bg-cc-error/20`}
    >
      <svg viewBox="0 0 16 16" fill="currentColor" className="h-4 w-4 sm:h-3.5 sm:w-3.5">
        <rect x="3" y="3" width="10" height="10" rx="1" />
      </svg>
    </button>
  );
}

/**
 * The box's top line while the session is paused, collapsed or expanded, so a pause is never forgotten.
 * It takes the place of the thread's question or next step: nothing moves here until Resume. A press on
 * it lists what is held.
 */
export function ComposerPausedLine({
  pause,
  heldCount,
  resuming,
  onResume,
}: {
  pause: SessionPauseState;
  heldCount: number;
  resuming: boolean;
  onResume: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  useDockHeight(root);
  const held = pause.queuedMessages;
  const count = Math.max(heldCount, held.length);
  return (
    <div
      ref={root}
      className={`${LINE_CLASS} bg-cc-attention-bg`}
      data-testid="composer-paused-line"
      data-composer-top-line
      // A press here acts on the pause; it does not also expand the message box.
      onMouseDown={(event) => event.preventDefault()}
    >
      <div className="flex items-stretch">
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          data-testid="composer-paused-open"
          title="Show what is held"
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 py-1.5 pl-4 pr-2 text-left hover:bg-cc-attention/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cc-attention/60 max-sm:min-h-9"
        >
          <PauseIcon className="h-3.5 w-3.5 shrink-0 text-cc-attention-strong" />
          <span className="min-w-0 truncate text-cc-fg">
            <span className="font-medium text-cc-attention-strong">Paused</span>
            <span className="text-cc-muted"> · </span>
            <span data-testid="composer-paused-held">
              {count > 0 ? `${count} held until you resume` : "nothing held yet"}
            </span>
            <span className="text-cc-muted max-sm:hidden"> · your messages still go through</span>
          </span>
        </button>
        <button
          type="button"
          onClick={onResume}
          aria-busy={resuming || undefined}
          data-testid="composer-pause-resume"
          className="flex shrink-0 cursor-pointer items-center px-3.5 text-[11px] font-medium text-cc-attention-strong hover:bg-cc-attention/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cc-attention/60 max-sm:min-w-11"
        >
          Resume
        </button>
      </div>
      {open && <HeldInputList items={held} />}
    </div>
  );
}
