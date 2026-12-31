import { VoiceInputIcon } from "./VoiceInputIcon.js";
import { Spinner } from "./LoadingIndicators.js";
import type { ReactNode } from "react";

/** A paperclip in a 16 by 16 box. */
export const PAPERCLIP_PATH =
  "M13.2 7.4l-5.5 5.5a3.4 3.4 0 0 1-4.8-4.8l5.8-5.8a2.3 2.3 0 0 1 3.2 3.2l-5.7 5.7a1.1 1.1 0 0 1-1.6-1.6l5-5";

function PaperPlaneIcon({ className = "w-4 h-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" className={className}>
      <path d="M2 2.5L14 8 2 13.5 2 9.5 9 8 2 6.5Z" />
    </svg>
  );
}

export function ComposerMetaToolbar({
  imageUploadDisabled,
  imageUploadTitle,
  voicebackControl,
  editControls,
  recordingBar,
  onOpenFilePicker,
  warmMicrophone,
  voiceSupported,
  toggleVoiceUnsupportedInfo,
  handleMicClick,
  voiceButtonDisabled,
  isPreparing,
  isRecording,
  voiceButtonTitle,
  canSend,
  sendBlocked,
  sendNotice,
  sendQueued = false,
  workControl,
  handleSend,
  sendButtonTitle,
  sendPressing,
}: {
  imageUploadDisabled: boolean;
  imageUploadTitle: string;
  /** The voiceback toggle, first on the left. */
  voicebackControl: ReactNode;
  /** Undo and redo, after voiceback. */
  editControls?: ReactNode;
  /** While recording, replaces the left side of the row. */
  recordingBar?: ReactNode;
  onOpenFilePicker: () => void;
  warmMicrophone: () => void;
  voiceSupported: boolean;
  toggleVoiceUnsupportedInfo: (expandComposerOnReveal?: boolean) => void;
  handleMicClick: () => void;
  voiceButtonDisabled: boolean;
  isPreparing: boolean;
  isRecording: boolean;
  voiceButtonTitle: string;
  canSend: boolean;
  /** There is something to send, but sending is blocked; a press shows why instead of doing nothing. */
  sendBlocked: boolean;
  /** Why the last press did not send, shown until the draft or its blocker changes. */
  sendNotice: string | null;
  /**
   * Send was pressed and waits (for uploads, or for a new thread to start): a ring circles the button
   * until the message goes out.
   */
  sendQueued?: boolean;
  /** Pause, Resume or Stop (ComposerWorkControl), first in the group; none during voice input. */
  workControl?: ReactNode;
  handleSend: () => void;
  sendButtonTitle: string;
  sendPressing: boolean;
}) {
  return (
    <div data-testid="composer-footer-toolbar" className="flex items-center gap-x-2 px-2.5 pb-2.5 pt-1">
      {/* Model, effort and access live in the session title (SessionSettingsMenu), and pausing input
          sources in Session Info. */}
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        {recordingBar ?? (
          <>
            <div className="shrink-0">{voicebackControl}</div>
            {editControls}
          </>
        )}
      </div>

      {/* Mic and send keep fixed positions in every state: users re-click the mic's usual spot to stop
          recording, so a control appearing to their right could turn that click into an interrupt.
          The work control therefore only ever appears at the far left of the group. */}
      <div className="ml-auto flex shrink-0 items-center gap-1.5 sm:gap-1">
        {workControl}

        <button
          data-testid="composer-attach-image"
          onClick={onOpenFilePicker}
          disabled={imageUploadDisabled}
          className={`flex items-center justify-center w-11 h-11 sm:w-8 sm:h-8 rounded-lg transition-colors ${
            !imageUploadDisabled
              ? "text-cc-muted hover:text-cc-fg hover:bg-cc-hover cursor-pointer"
              : "text-cc-muted/30 cursor-not-allowed"
          }`}
          title={imageUploadTitle}
        >
          <svg
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            className="w-5 h-5 sm:w-4 sm:h-4"
          >
            <path d={PAPERCLIP_PATH} strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>

        <button
          data-testid="composer-mic-button"
          // Warm up only on mouse hover. A touch's pointerenter is not a user gesture, and on
          // iPhone a microphone request without one can bring the permission prompt back.
          onPointerEnter={(e) => {
            if (e.pointerType === "mouse") warmMicrophone();
          }}
          // Hovering opens no preview here, so its tooltip stays.
          data-tooltip="on"
          onClick={!voiceSupported ? () => toggleVoiceUnsupportedInfo(false) : handleMicClick}
          disabled={voiceButtonDisabled}
          aria-label="Voice input"
          aria-disabled={!voiceSupported || voiceButtonDisabled}
          className={`flex items-center justify-center w-11 h-11 sm:w-8 sm:h-8 rounded-lg transition-colors ${
            !voiceSupported || voiceButtonDisabled
              ? "text-cc-muted/30 cursor-not-allowed"
              : isPreparing
                ? "text-cc-warning bg-cc-warning/10 cursor-wait"
                : isRecording
                  ? "text-cc-primary bg-cc-primary/10 hover:bg-cc-primary/20 cursor-pointer"
                  : "text-cc-muted hover:text-cc-fg hover:bg-cc-hover cursor-pointer"
          }`}
          title={voiceButtonTitle}
        >
          <VoiceInputIcon active={isRecording || isPreparing} />
        </button>

        <div className="relative group">
          <button
            data-testid="composer-send-button"
            onClick={handleSend}
            disabled={!canSend && !sendBlocked}
            aria-disabled={!canSend || undefined}
            aria-label="Send message"
            data-sent={sendPressing || undefined}
            className={`flex items-center justify-center w-11 h-11 sm:w-8 sm:h-8 rounded-full transition-colors ${
              canSend || sendPressing
                ? "bg-cc-primary hover:bg-cc-primary-hover text-white cursor-pointer"
                : "bg-cc-hover text-cc-muted cursor-not-allowed"
            } cc-squish`}
            title={sendButtonTitle}
          >
            <span className="cc-send-icon">
              <PaperPlaneIcon className="w-5 h-5 sm:w-4 sm:h-4" />
            </span>
          </button>
          {sendQueued && (
            // The arc's circle sits just outside the button (radius 9 of the 24-unit box, 3 px off its
            // edge); it turns only while the send waits and holds still under reduced motion.
            <Spinner
              slow
              strokeWidth={1}
              className="pointer-events-none absolute -left-[11.5px] -top-[11.5px] h-[67px] w-[67px] text-cc-primary motion-reduce:animate-none sm:-left-[9.5px] sm:-top-[9.5px] sm:h-[51px] sm:w-[51px]"
            />
          )}
          {sendNotice && (
            // Raised above the message box's text, which otherwise showed through it where it overlaps
            // the draft (a phone's narrow composer).
            <div role="alert" className="pointer-events-none absolute bottom-full right-0 z-20 mb-2">
              <div className="w-max max-w-[16rem] rounded-lg border border-cc-border bg-cc-card px-3 py-1.5 text-[11px] text-cc-fg shadow-lg">
                {sendNotice}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
