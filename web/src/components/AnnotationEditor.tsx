import { VoiceInputIcon } from "./VoiceInputIcon.js";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "./conversation-portal.js";
import type { ConversationAnnotation } from "../../shared/conversation-annotations.js";
import { addTranscriptionTag } from "../../shared/transcription-tag.js";
import { buildAnnotationVoiceReference, type AnnotationVoiceContext } from "../../shared/annotation-voice-context.js";
import { api } from "../api.js";
import { useStore } from "../store.js";
import { useVoiceInput } from "../hooks/useVoiceInput.js";
import { useSendKey } from "../hooks/useSendKey.js";
import { createVoiceTranscriptionRequestId } from "./composer-voice-transcription-utils.js";
import { VoiceRecordingStatus } from "./VoiceRecordingStatus.js";
import { ReportCommentTarget } from "./ReportCommentTarget.js";
import { getVisualViewportRect } from "./quest-feed-preview-geometry.js";
import { backdropClickProps } from "../utils/backdrop-click.js";
import { uploadedImageIds } from "../utils/synced-composer-draft.js";
import { VoiceEditPreview } from "./VoiceEditPreview.js";
import { ChatTextBox } from "./ChatTextBox.js";
import { showVoiceTextChange } from "./voice-text-swap.js";

type VoiceMode = "dictation" | "append" | "edit";
interface Capture {
  mode: VoiceMode;
  base: string;
  start: number;
  end: number;
  context: AnnotationVoiceContext;
  blob?: Blob;
}

/** Edit one attachment. A recording owns an immutable target and reference snapshot. */
export function AnnotationEditor({
  annotation,
  context,
  sessionId,
  threadKey,
  threadTitle,
  position,
  sourceUnavailable,
  target,
  quotesCode = false,
  focusComposerOnKeySave = true,
  composerDraftKey,
  onSave,
  onCancel,
  onRemove,
}: {
  annotation: ConversationAnnotation;
  context: AnnotationVoiceContext;
  sessionId: string;
  threadKey: string;
  threadTitle?: string;
  position?: { x: number; y: number };
  sourceUnavailable?: boolean;
  /** What the comment is on, shown above the quote; a report comment names its report by default. */
  target?: ReactNode;
  /** The selected text is code: quoted in a monospace font with its lines and indentation kept. */
  quotesCode?: boolean;
  /**
   * Whether a save with the send key focuses the message box, so a second send key sends the
   * message. Off where the comments are sent some other way.
   */
  focusComposerOnKeySave?: boolean;
  /** The message box the comment goes to, which a keyboard save focuses (a side chat's, or the main one). */
  composerDraftKey?: string;
  onSave: (comment: string) => void;
  onCancel: () => void;
  onRemove?: () => void;
}) {
  const [text, setText] = useState(annotation.comment);
  const [mode, setMode] = useState<"append" | "edit">("append");
  const [proposal, setProposal] = useState<{ before: string; after: string; instruction: string } | null>(null);
  const [failed, setFailed] = useState<Capture | null>(null);
  const [alternate, setAlternate] = useState<Capture | null>(null);
  const [hideAlternate, setHideAlternate] = useState(false);
  /** The raw transcript is in the box while its cleaned text is on the way (Show raw transcript first). */
  const [cleaning, setCleaning] = useState(false);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const dialog = useRef<HTMLElement>(null);
  const viewport = useVisibleViewport();
  const [height, setHeight] = useState(0);
  const focusComposerOnClose = useRef(false);
  const capture = useRef<Capture | null>(null);
  const generation = useRef(0);
  const currentText = useRef(text);
  currentText.current = text;
  const voice = useVoiceInput({
    onAudioReady: (blob) => {
      if (capture.current) void transcribe({ ...capture.current, blob });
    },
    onRecordingStart: () => api.prepareTranscription(sessionId),
  });
  const busy = voice.isRecording || voice.isPreparing || voice.isTranscribing;
  const canSave = !!text.trim() && !busy && !proposal;
  const saveKey = useSendKey("Save");
  const hint = buildAnnotationVoiceReference(context);

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    textarea.current?.focus({ preventScroll: true });
    return () => {
      generation.current++;
      capture.current = null;
      // A keyboard save hands focus to the composer so the next send key sends the message. Tap and click saves
      // keep the earlier focus, so a phone keyboard does not pop up unasked.
      if (focusComposerOnClose.current) useStore.getState().focusComposer(composerDraftKey);
      else previous?.focus({ preventScroll: true });
    };
  }, []);

  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const measure = () => setHeight(element.offsetHeight);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  function changeText(value: string) {
    generation.current++;
    setText(value);
    setFailed(null);
    setAlternate(null);
    setProposal(null);
    voice.setError(null);
  }

  async function transcribe(snapshot: Capture) {
    if (!snapshot.blob) return;
    const requestGeneration = ++generation.current;
    voice.setIsTranscribing(true);
    voice.setTranscriptionPhase("preparing");
    voice.setError(null);
    setFailed(null);
    // Dictated or appended speech goes where the recording started; only what changes moves.
    const place = (spoken: string, raw = false) => {
      const before = snapshot.base.slice(0, snapshot.start);
      const after = snapshot.base.slice(snapshot.end);
      const separator = before && !/\s$/.test(before) && spoken ? " " : "";
      const dictated = snapshot.mode === "dictation" ? spoken : before + separator + spoken + after;
      const next = spoken.trim() ? addTranscriptionTag(dictated) : dictated;
      showVoiceTextChange(textarea.current, currentText.current, next, raw);
      setText(next);
      currentText.current = next;
    };
    try {
      const result = await api.transcribe(snapshot.blob, {
        sessionId,
        threadKey,
        threadTitle,
        requestId: createVoiceTranscriptionRequestId(),
        mode: snapshot.mode,
        composerText: snapshot.base,
        annotationContext: snapshot.context,
        imageIds: composerDraftKey ? uploadedImageIds(useStore.getState().composerDrafts.get(composerDraftKey)) : [],
        onPhase: voice.setTranscriptionPhase,
        // The box is disabled until the result arrives, so the cleaned text always replaces the raw one.
        ...(snapshot.mode === "edit"
          ? {}
          : {
              onEarlyText: (raw: string) => {
                if (requestGeneration !== generation.current) return;
                setCleaning(true);
                place(raw, true);
              },
            }),
      });
      if (requestGeneration !== generation.current) return;
      if (snapshot.mode === "edit") {
        setText(snapshot.base);
        setProposal({
          before: snapshot.base,
          after: result.text,
          instruction: result.instructionText || result.rawText || "",
        });
      } else {
        // Edit mode shows a proposal the user reviews, so only dictated or appended text is tagged.
        place(result.text);
        setProposal(null);
      }
      setAlternate(snapshot.mode === "dictation" ? null : snapshot);
      setHideAlternate(false);
    } catch (error) {
      if (requestGeneration !== generation.current) return;
      voice.setError(error instanceof Error ? error.message : "Transcription failed.");
      setFailed(snapshot);
    } finally {
      if (requestGeneration === generation.current) {
        voice.setIsTranscribing(false);
        voice.setTranscriptionPhase(null);
        setCleaning(false);
      }
    }
  }

  function toggleVoice() {
    if (voice.isRecording) {
      voice.toggleRecording();
      return;
    }
    if (!voice.isSupported) {
      voice.setError(voice.unsupportedMessage ?? "Voice input is unavailable.");
      return;
    }
    const base = currentText.current;
    capture.current = {
      mode: base.trim() ? mode : "dictation",
      base,
      start: textarea.current?.selectionStart ?? base.length,
      end: textarea.current?.selectionEnd ?? base.length,
      context: structuredClone(context),
    };
    setAlternate(null);
    setFailed(null);
    voice.toggleRecording();
  }

  const alternateOffer = alternate && !hideAlternate && (
    <div className={`${proposal ? "mt-3" : "my-2"} flex items-center gap-2 text-xs text-cc-muted`}>
      <button
        className="underline"
        disabled={busy}
        onClick={() => void transcribe({ ...alternate, mode: alternate.mode === "edit" ? "append" : "edit" })}
      >
        Try as {alternate.mode === "edit" ? "append" : "voice edit"}
      </button>
      <button aria-label="Dismiss alternate voice mode" onClick={() => setHideAlternate(true)}>
        ×
      </button>
    </div>
  );

  // Place the editor inside the visible part of the page. On iPhone the keyboard shrinks only the visual viewport,
  // which the user or Safari can then pan, so the window size alone puts the editor behind the keyboard or, once
  // panned, above the screen. Staying at the passage while it fits keeps the editor still as the view moves.
  const width = Math.min(420, viewport.width - 24);
  const maxHeight = viewport.height - 24;
  const left = clamp(
    position?.x ?? viewport.left + (viewport.width - width) / 2,
    viewport.left + 12,
    viewport.right - width - 12,
  );
  const top = clamp(
    position?.y ?? viewport.top + viewport.height / 3,
    viewport.top + 12,
    viewport.bottom - Math.min(height, maxHeight) - 12,
  );
  return createPortal(
    <div
      className="fixed inset-0 z-[1200] bg-black/15"
      // An outside click keeps the comment instead of discarding it; only Cancel and Escape discard.
      {...backdropClickProps((event) => {
        if (event.target !== event.currentTarget) return;
        // Recording, transcription or an undecided voice edit keep the editor open.
        if (canSave) onSave(text);
        else if (!busy && !proposal) onCancel();
      })}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label="Edit annotation"
        ref={dialog}
        style={{ width, left, top, maxHeight }}
        className="fixed overflow-auto rounded-2xl border border-cc-border bg-cc-card p-4 text-cc-fg shadow-2xl"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            voice.cancelRecording();
            onCancel();
          }
          if (event.key === "Tab") {
            const controls = Array.from(
              event.currentTarget.querySelectorAll<HTMLElement>(
                "button:not(:disabled), textarea:not(:disabled), select:not(:disabled), summary",
              ),
            );
            const first = controls[0];
            const last = controls[controls.length - 1];
            if (event.shiftKey && document.activeElement === first) {
              event.preventDefault();
              last?.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
              event.preventDefault();
              first?.focus();
            }
          }
        }}
      >
        {(target ?? annotation.reportSource) && (
          <div className="mb-2 flex">
            {target ?? <ReportCommentTarget source={annotation.reportSource!} slide={annotation.slide} />}
          </div>
        )}
        <blockquote
          className={`mb-3 max-h-24 overflow-auto border-l-2 border-cc-primary/60 pl-3 text-xs text-cc-muted ${
            quotesCode ? "whitespace-pre font-mono-code" : "whitespace-pre-wrap break-words"
          }`}
        >
          {annotation.selectedText}
        </blockquote>
        {sourceUnavailable && (
          <p role="status" className="mb-2 text-xs text-cc-muted">
            The quoted passage is unavailable in this view. You can still edit this comment.
          </p>
        )}
        <ChatTextBox
          data-testid="annotation-editor-text-box"
          ref={textarea}
          aria-label="Comment"
          data-voice-raw={cleaning ? "" : undefined}
          value={text}
          disabled={busy || !!proposal}
          onChange={(event) => changeText(event.target.value)}
          onKeyDown={(event) => {
            if (!saveKey.isSendKey(event)) return;
            event.preventDefault();
            if (!canSave) return;
            focusComposerOnClose.current = focusComposerOnKeySave;
            onSave(text);
          }}
          placeholder="Add your comment…"
          rows={4}
          className="w-full resize-y rounded-xl border border-cc-border bg-cc-input-bg p-3 text-sm outline-none focus:border-cc-primary"
        />
        {hint.shortened && (
          <details className="my-2 text-xs text-cc-muted">
            <summary className="cursor-pointer">Voice context shortened</summary>
            <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words">{hint.text}</pre>
          </details>
        )}
        {voice.isRecording && (
          <VoiceRecordingStatus
            currentLevel={voice.volumeLevel}
            samples={voice.volumeHistory}
            inputDeviceLabel={voice.inputDeviceLabel}
            microphoneSelection={voice.microphoneSelection}
          />
        )}
        {voice.isTranscribing && (
          <p role="status" className="py-2 text-xs text-cc-muted">
            {voice.transcriptionPhase === "editing"
              ? "Editing comment…"
              : cleaning
                ? "Cleaning up comment…"
                : "Transcribing comment…"}
          </p>
        )}
        {voice.error && (
          <div role="alert" className="py-2 text-xs text-red-400">
            {voice.error}
            {failed && (
              <button className="ml-2 underline" disabled={busy} onClick={() => void transcribe(failed)}>
                Retry
              </button>
            )}
            <button
              className="ml-2 underline"
              onClick={() => {
                setFailed(null);
                voice.setError(null);
              }}
            >
              Dismiss
            </button>
          </div>
        )}
        {proposal ? (
          <div className="my-2">
            <VoiceEditPreview
              instructionText={proposal.instruction}
              originalText={proposal.before}
              editedText={proposal.after}
              onUndo={() => changeText(proposal.before)}
              onAccept={() => changeText(proposal.after)}
              disabled={busy}
              expandable={false}
            >
              {alternateOffer}
            </VoiceEditPreview>
          </div>
        ) : (
          alternateOffer
        )}
        <div className="mt-3 flex items-center gap-2 text-sm">
          <button
            type="button"
            disabled={voice.isTranscribing || voice.isPreparing || !!proposal}
            onClick={toggleVoice}
            title={voice.isRecording ? "Stop recording" : "Voice input"}
            className={`flex h-11 w-11 sm:h-8 sm:w-8 items-center justify-center rounded-lg text-cc-muted hover:text-cc-fg hover:bg-cc-hover disabled:opacity-40 ${voice.isRecording ? "text-cc-primary bg-cc-primary/10" : ""}`}
            aria-label={voice.isRecording ? "Stop voice comment" : "Voice comment"}
          >
            <VoiceInputIcon active={voice.isRecording || voice.isPreparing} />
          </button>
          {text.trim() && (
            <select
              aria-label="Comment voice mode"
              value={mode}
              disabled={busy || !!proposal}
              onChange={(event) => setMode(event.target.value as "append" | "edit")}
              className="min-w-0 rounded-lg bg-cc-input-bg p-1.5 text-xs"
            >
              <option value="append">Append</option>
              <option value="edit">Edit</option>
            </select>
          )}
          <div className="flex-1" />
          {onRemove && (
            <button aria-label="Delete comment" disabled={busy} className="text-cc-muted" onClick={onRemove}>
              Delete
            </button>
          )}
          <button
            onClick={() => {
              voice.cancelRecording();
              onCancel();
            }}
            className="rounded-lg border border-cc-border px-2 py-1.5"
          >
            Cancel
          </button>
          <button
            disabled={!canSave}
            onClick={() => onSave(text)}
            title={saveKey.hint}
            className="rounded-lg bg-cc-primary px-3 py-1.5 text-white disabled:opacity-40"
          >
            Save
          </button>
        </div>
      </section>
    </div>,
    document.body,
  );
}

/** The visible part of the page in layout coordinates, kept current as the keyboard opens or the view pans. */
function useVisibleViewport() {
  const [viewport, setViewport] = useState(() => getVisualViewportRect());
  useEffect(() => {
    const update = () => setViewport(getVisualViewportRect());
    window.visualViewport?.addEventListener("resize", update);
    window.visualViewport?.addEventListener("scroll", update);
    window.addEventListener("resize", update);
    return () => {
      window.visualViewport?.removeEventListener("resize", update);
      window.visualViewport?.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, []);
  return viewport;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max));
}
