import type { VoiceMicrophoneSelection } from "../utils/voice-microphone.js";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { api, type VoiceTranscriptionPhase } from "../api.js";
import { useVoiceInput } from "../hooks/useVoiceInput.js";
import { useSendKey } from "../hooks/useSendKey.js";
import type { VoiceLevelSample } from "./composer-voice-types.js";
import type { SessionNotification } from "../types.js";
import type { NeedsInputQuestionView } from "../utils/notification-questions.js";
import { VoiceRecordingStatus } from "./VoiceRecordingStatus.js";
import { buildNeedsInputVoiceFocusedContext, type TextSelectionRange } from "../utils/needs-input-voice-context.js";
import type { VoiceResultDestination, VoiceResultTarget } from "../../shared/voice-results.js";
import { claimOwnVoiceResult, insertVoiceText, replaceEarlyText, trackOwnVoiceRequest } from "../voice-results.js";
import { showVoiceTextChange } from "./voice-text-swap.js";
import { createVoiceTranscriptionRequestId } from "./composer-voice-transcription-utils.js";
import { ChatTextBox } from "./ChatTextBox.js";

export const NEEDS_INPUT_ANSWER_MAX_HEIGHT_PX = 132;

// Shared needs-input decision styles, so the feed card, both notification panels and their Playground
// mocks keep one look: a neutral card with an amber accent stripe and Takode's filled primary send button.
export const NEEDS_INPUT_CARD_CLASS = "border border-cc-border border-l-[3px] border-l-cc-attention/70 bg-cc-card";
/** A question that is muted or in Later: no amber until it comes back. */
export const NEEDS_INPUT_QUIET_CARD_CLASS = "border border-cc-border bg-cc-card";
export const NEEDS_INPUT_SEND_BUTTON_CLASS =
  "rounded-md bg-cc-primary px-2.5 py-1 text-[11px] font-medium text-white transition-colors hover:bg-cc-primary-hover disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer";
// Send actions sit at the right edge, primary button last, so they stay within right-thumb reach on phones
// like the composer's send button. Callers list secondary actions first.
export const NEEDS_INPUT_ACTION_ROW_CLASS = "flex flex-wrap items-center justify-end gap-1";
export const NEEDS_INPUT_ANSWER_TEXTAREA_CLASS =
  "min-h-[30px] min-w-0 flex-1 resize-none overflow-y-hidden rounded border border-cc-border bg-cc-bg/70 px-2 py-1 text-xs text-cc-fg outline-none transition-colors placeholder:text-cc-muted/50 focus:border-cc-attention";

/**
 * The primary send button of every needs-input surface (Reply, Send Response). While the answer is on its
 * way it shows a waiting state in place of its label, keeping its width so nothing moves under the finger,
 * and the caller ignores further presses.
 */
export function NeedsInputSendButton({
  label,
  pending,
  disabled,
  onClick,
}: {
  label: string;
  pending: boolean;
  disabled: boolean;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  return (
    <button
      data-testid="needs-input-send"
      type="button"
      onClick={onClick}
      disabled={disabled && !pending}
      aria-busy={pending || undefined}
      className={`${NEEDS_INPUT_SEND_BUTTON_CLASS} cc-squish`}
    >
      <span className="cc-send-stack">
        <span className="cc-send-label">{label}</span>
        {pending && (
          <span className="cc-send-pending" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
        )}
      </span>
    </button>
  );
}

/** Suggested answers as full-width option rows, one per line so each stays an easy tap target on phones. */
export function NeedsInputSuggestedAnswers({
  answers,
  onSelect,
}: {
  answers: string[];
  onSelect: (answer: string, event: MouseEvent<HTMLButtonElement>) => void;
}) {
  if (answers.length === 0) return null;
  return (
    <div className="space-y-1">
      {answers.map((answer) => (
        <button
          data-testid="needs-input-suggested-answer"
          key={answer}
          type="button"
          onClick={(event) => onSelect(answer, event)}
          className="w-full min-w-0 whitespace-normal break-words rounded-lg border border-cc-primary/20 bg-cc-primary/5 px-2.5 py-1.5 text-left text-xs leading-snug text-cc-fg transition-colors hover:border-cc-primary/40 hover:bg-cc-primary/10 cursor-pointer"
          title={`Use suggested answer: ${answer}`}
          aria-label={`Use suggested answer: ${answer}`}
        >
          {answer}
        </button>
      ))}
    </div>
  );
}

interface FailedNeedsInputTranscription {
  blob: Blob;
  selection: TextSelectionRange | null;
  focusedContext: string;
  threadKey?: string;
  threadTitle?: string;
}

export function autoResizeNeedsInputAnswerTextarea(
  textarea: HTMLTextAreaElement | null,
  maxHeight = NEEDS_INPUT_ANSWER_MAX_HEIGHT_PX,
) {
  if (!textarea) return;
  textarea.style.height = "auto";
  const nextHeight = Math.min(textarea.scrollHeight, maxHeight);
  textarea.style.height = `${nextHeight}px`;
  textarea.style.overflowY = textarea.scrollHeight > maxHeight ? "auto" : "hidden";
}

export function NeedsInputAnswerField({
  sessionId,
  notification,
  question,
  questionCount,
  value,
  onChange,
  placeholder,
  sourceContext,
  threadKey,
  threadTitle,
  className = "",
  onClickStopsPropagation = true,
  onSubmit,
  ariaLabel = `Answer for ${question.prompt}`,
  autoFocus,
}: {
  sessionId: string;
  notification: SessionNotification;
  question: NeedsInputQuestionView;
  questionCount: number;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  ariaLabel?: string;
  /** Focus the box when it appears, as when the user just asked for it. */
  autoFocus?: boolean;
  sourceContext?: string | null;
  threadKey?: string;
  threadTitle?: string;
  className?: string;
  onClickStopsPropagation?: boolean;
  /** Called when the user presses the send key; the caller decides whether the response is ready to send. */
  onSubmit?: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
}) {
  return (
    <VoiceAnswerField
      sessionId={sessionId}
      value={value}
      onChange={onChange}
      placeholder={placeholder}
      ariaLabel={ariaLabel}
      focusedContext={buildNeedsInputVoiceFocusedContext({ notification, question, questionCount, sourceContext })}
      voiceTarget={{ kind: "needs-input", notificationId: notification.id, questionKey: question.key }}
      resetKey={`${sessionId}:${notification.id}:${question.key}`}
      threadKey={threadKey}
      threadTitle={threadTitle}
      className={className}
      onClickStopsPropagation={onClickStopsPropagation}
      onSubmit={onSubmit}
      autoFocus={autoFocus}
    />
  );
}

/** Where a voice answer's text goes, without the selection the recording replaces. */
export type VoiceAnswerTarget = Exclude<VoiceResultDestination, { kind: "composer" }>;

/**
 * An answer text box with voice input: dictation is transcribed with `focusedContext` (what is
 * being answered) and lands in the box, or in its synced draft if the box is gone by then.
 */
export function VoiceAnswerField({
  sessionId,
  value,
  onChange,
  placeholder,
  ariaLabel,
  focusedContext,
  voiceTarget,
  resetKey,
  threadKey,
  threadTitle,
  className = "",
  textareaClassName = NEEDS_INPUT_ANSWER_TEXTAREA_CLASS,
  onClickStopsPropagation = true,
  onSubmit,
  autoFocus,
}: {
  sessionId: string;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  ariaLabel: string;
  focusedContext: string;
  voiceTarget: VoiceAnswerTarget;
  /** Changes when the box starts answering something else, clearing a failed transcription. */
  resetKey: string;
  threadKey?: string;
  threadTitle?: string;
  className?: string;
  textareaClassName?: string;
  onClickStopsPropagation?: boolean;
  onSubmit?: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  autoFocus?: boolean;
}) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const sendKey = useSendKey();
  const valueRef = useRef(value);
  const selectionRef = useRef<TextSelectionRange | null>(null);
  const [failedTranscription, setFailedTranscription] = useState<FailedNeedsInputTranscription | null>(null);
  /** The raw transcript put into the answer while its cleaned text is on the way (Show raw transcript first). */
  const [rawShown, setRawShown] = useState<string | null>(null);

  valueRef.current = value;

  const {
    isRecording,
    isPreparing,
    isSupported: voiceSupported,
    unsupportedMessage,
    isTranscribing,
    transcriptionPhase,
    error,
    setIsTranscribing,
    setTranscriptionPhase,
    setError,
    toggleRecording,
    volumeLevel,
    volumeHistory,
    inputDeviceLabel,
    microphoneSelection,
  } = useVoiceInput({
    onAudioReady: (blob) => {
      void transcribeAnswer(blob);
    },
    onRecordingStart: () => api.prepareTranscription(sessionId),
  });

  useLayoutEffect(() => {
    autoResizeNeedsInputAnswerTextarea(textareaRef.current);
  }, [value]);

  useEffect(() => {
    if (!error || failedTranscription) return;
    const timer = setTimeout(() => setError(null), 4000);
    return () => clearTimeout(timer);
  }, [error, failedTranscription, setError]);

  useEffect(() => {
    setFailedTranscription(null);
    setError(null);
    selectionRef.current = null;
  }, [resetKey, setError]);

  const captureSelection = useCallback(() => {
    const textarea = textareaRef.current;
    const currentValue = valueRef.current;
    if (!textarea) {
      selectionRef.current = { value: currentValue, start: currentValue.length, end: currentValue.length };
      return;
    }
    selectionRef.current = {
      value: currentValue,
      start: textarea.selectionStart ?? currentValue.length,
      end: textarea.selectionEnd ?? textarea.selectionStart ?? currentValue.length,
    };
  }, []);

  async function transcribeAnswer(blob: Blob, retryState?: FailedNeedsInputTranscription) {
    const transcriptionState: FailedNeedsInputTranscription = retryState ?? {
      blob,
      selection: selectionRef.current,
      focusedContext,
      threadKey,
      threadTitle,
    };
    setIsTranscribing(true);
    setTranscriptionPhase("preparing");
    setError(null);
    setFailedTranscription(null);
    // The server keeps the result for this answer until a browser claims it, so it lands even if
    // this card is gone, the page reloaded or the phone suspended it by the time it is ready.
    const selection = transcriptionState.selection ?? {
      value: valueRef.current,
      start: valueRef.current.length,
      end: valueRef.current.length,
    };
    const target: VoiceResultTarget = {
      ...voiceTarget,
      baseText: selection.value,
      selectionStart: selection.start,
      selectionEnd: selection.end,
    };
    const requestId = createVoiceTranscriptionRequestId();
    const releaseOwnRequest = trackOwnVoiceRequest(requestId);
    // Voice text lands as a change: only what differs from the text already there moves.
    const setVoiceText = (next: string, raw = false) => {
      showVoiceTextChange(textareaRef.current, valueRef.current, next, raw);
      valueRef.current = next;
      onChange(next);
    };
    // With Show raw transcript first, the raw transcript waits in the answer until the result
    // replaces it; when the user has changed it by then, their version stays.
    let earlyText: string | undefined;
    try {
      const result = await api.transcribe(blob, {
        mode: "dictation",
        sessionId,
        requestId,
        target,
        threadKey: transcriptionState.threadKey,
        threadTitle: transcriptionState.threadTitle,
        focusedContext: transcriptionState.focusedContext,
        onPhase: (phase: VoiceTranscriptionPhase) => setTranscriptionPhase(phase),
        onEarlyText: (raw: string) => {
          earlyText = raw;
          setRawShown(raw);
          setVoiceText(insertVoiceText(valueRef.current, { target, text: raw }), true);
        },
      });
      if (await claimOwnVoiceResult(sessionId, requestId, result)) {
        const current = valueRef.current;
        setVoiceText(
          earlyText === undefined
            ? insertVoiceText(current, { target, text: result.text })
            : (replaceEarlyText(current, earlyText, result.text) ?? current),
        );
      }
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "Transcription failed");
      // A retry would insert the speech again next to the raw transcript already in the answer.
      if (earlyText === undefined) setFailedTranscription(transcriptionState);
    } finally {
      releaseOwnRequest();
      setRawShown(null);
      setIsTranscribing(false);
      setTranscriptionPhase(null);
    }
  }

  function retryTranscription() {
    if (!failedTranscription || isTranscribing || isPreparing) return;
    void transcribeAnswer(failedTranscription.blob, failedTranscription);
  }

  function dismissTranscriptionFailure() {
    setFailedTranscription(null);
    setError(null);
  }

  const handleVoiceClick = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      if (onClickStopsPropagation) event.stopPropagation();
      if (isTranscribing || isPreparing) return;
      if (!voiceSupported) {
        setError(unsupportedMessage ?? "Voice input is unavailable.");
        return;
      }
      if (!isRecording) {
        setFailedTranscription(null);
        captureSelection();
      }
      toggleRecording();
    },
    [
      captureSelection,
      isPreparing,
      isRecording,
      isTranscribing,
      onClickStopsPropagation,
      setError,
      toggleRecording,
      unsupportedMessage,
      voiceSupported,
    ],
  );

  const handleTextareaClick = useCallback(
    (event: MouseEvent<HTMLTextAreaElement>) => {
      if (onClickStopsPropagation) event.stopPropagation();
    },
    [onClickStopsPropagation],
  );

  const phaseLabel =
    isPreparing || transcriptionPhase === "preparing"
      ? "Preparing transcript..."
      : transcriptionPhase === "transcribing"
        ? "Transcribing..."
        : transcriptionPhase === "finalizing"
          ? "Finalizing transcript..."
          : transcriptionPhase === "enhancing"
            ? "Enhancing transcript..."
            : isTranscribing
              ? "Transcribing..."
              : null;
  const voiceButtonTitle = isRecording
    ? "Stop voice answer"
    : voiceSupported
      ? "Voice answer"
      : (unsupportedMessage ?? "Voice input unavailable");

  return (
    <div className={`min-w-0 ${className}`}>
      <div className="flex min-w-0 items-end gap-1">
        <ChatTextBox
          data-testid="needs-input-answer-text-box"
          ref={textareaRef}
          value={value}
          rows={1}
          autoFocus={autoFocus}
          spellCheck={false}
          onClick={handleTextareaClick}
          onChange={(event) => {
            onChange(event.currentTarget.value);
            autoResizeNeedsInputAnswerTextarea(event.currentTarget);
          }}
          onKeyDown={(event) => {
            if (!onSubmit || !sendKey.isSendKey(event)) return;
            event.preventDefault();
            onSubmit(event);
          }}
          aria-label={ariaLabel}
          // Dimmed while it is the raw transcript; once the user changes it, the cleanup leaves it alone.
          data-voice-raw={rawShown !== null && value.includes(rawShown) ? "" : undefined}
          className={textareaClassName}
          style={{ maxHeight: NEEDS_INPUT_ANSWER_MAX_HEIGHT_PX }}
          placeholder={placeholder}
        />
        <button
          data-testid="needs-input-voice"
          type="button"
          onClick={handleVoiceClick}
          disabled={isTranscribing || isPreparing}
          data-recording={isRecording ? "true" : undefined}
          aria-label={voiceButtonTitle}
          aria-pressed={isRecording}
          aria-disabled={!voiceSupported || isTranscribing || isPreparing}
          title={voiceButtonTitle}
          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded border transition-colors ${
            isRecording
              ? "border-cc-primary bg-cc-primary text-white ring-2 ring-cc-primary/30"
              : isTranscribing || isPreparing
                ? "cursor-wait border-cc-border/60 text-cc-muted opacity-70"
                : voiceSupported
                  ? "cursor-pointer border-cc-border/60 text-cc-muted hover:border-cc-attention-border hover:bg-cc-attention-bg hover:text-cc-attention"
                  : "cursor-pointer border-cc-border/50 text-cc-muted opacity-55"
          }`}
        >
          <svg viewBox="0 0 16 16" fill="currentColor" className={`h-3.5 w-3.5 ${isRecording ? "cc-voice-blink" : ""}`}>
            <path d="M8 1a2.5 2.5 0 0 0-2.5 2.5v4a2.5 2.5 0 0 0 5 0v-4A2.5 2.5 0 0 0 8 1z" />
            <path d="M3.5 7a.5.5 0 0 1 .5.5V8a4 4 0 0 0 8 0v-.5a.5.5 0 0 1 1 0V8a5 5 0 0 1-4.5 4.975V14.5h2a.5.5 0 0 1 0 1h-5a.5.5 0 0 1 0-1h2v-1.525A5 5 0 0 1 3 8v-.5a.5.5 0 0 1 .5-.5z" />
          </svg>
        </button>
      </div>
      {isRecording && (
        <NeedsInputRecordingStatus
          volumeLevel={volumeLevel}
          volumeHistory={volumeHistory}
          inputDeviceLabel={inputDeviceLabel}
          microphoneSelection={microphoneSelection}
        />
      )}
      {error && failedTranscription && !isRecording && !isTranscribing ? (
        <NeedsInputTranscriptionFailureStatus
          message={error}
          onRetry={retryTranscription}
          onDismiss={dismissTranscriptionFailure}
        />
      ) : phaseLabel || error ? (
        <div className={`mt-1 text-[10px] leading-snug ${error ? "text-cc-attention" : "text-cc-muted"}`}>
          {error ?? phaseLabel}
        </div>
      ) : null}
    </div>
  );
}

export function NeedsInputTranscriptionFailureStatus({
  message,
  onRetry,
  onDismiss,
}: {
  message: string;
  onRetry: () => void;
  onDismiss: () => void;
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="needs-input-transcription-failure"
      className="mt-1.5 flex min-w-0 items-center gap-1.5 rounded-md border border-cc-warning/25 bg-cc-warning/10 px-2 py-1.5 text-[10px] leading-snug text-cc-warning"
    >
      <span className="mt-0.5 h-1.5 w-1.5 shrink-0 rounded-full bg-current opacity-80" />
      <span className="min-w-0 flex-1 truncate" title={message}>
        {message}
      </span>
      <button
        data-testid="needs-input-transcription-retry"
        type="button"
        onClick={onRetry}
        className="shrink-0 rounded-md bg-cc-primary px-2 py-0.5 text-[10px] font-medium text-white transition-colors hover:bg-cc-primary-hover cursor-pointer"
      >
        Try again
      </button>
      <button
        data-testid="needs-input-transcription-dismiss"
        type="button"
        onClick={onDismiss}
        className="shrink-0 text-cc-warning/70 transition-colors hover:text-cc-warning cursor-pointer"
        aria-label="Dismiss transcription error"
        title="Dismiss"
      >
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="h-3 w-3">
          <path d="M4 4l8 8M12 4l-8 8" />
        </svg>
      </button>
    </div>
  );
}

export function NeedsInputRecordingStatus({
  volumeLevel,
  volumeHistory,
  inputDeviceLabel,
  microphoneSelection,
}: {
  volumeLevel: number;
  volumeHistory: VoiceLevelSample[];
  inputDeviceLabel?: string | null;
  microphoneSelection?: VoiceMicrophoneSelection;
}) {
  return (
    <VoiceRecordingStatus
      currentLevel={volumeLevel}
      samples={volumeHistory}
      inputDeviceLabel={inputDeviceLabel}
      microphoneSelection={microphoneSelection}
      testId="needs-input-recording-status"
      className="mt-1.5 flex-wrap rounded-md border border-cc-primary/20 bg-cc-primary/5 px-2 py-1.5"
      waveformClassName="min-w-[64px] max-w-[112px] flex-1"
    />
  );
}
