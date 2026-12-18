import { useComposerTextareaSize } from "../use-composer-textarea-size.js";
import { ComposerMinimizer, ComposerVisibilityContext } from "../ComposerMinimizer.js";
import { useContext, useEffect, useId, useRef, useState, type RefObject, type TextareaHTMLAttributes } from "react";
import { ComposerCompactPreview } from "../ComposerCompactPreview.js";
import { useStore } from "../../store.js";
import { useTextSelection } from "../../hooks/useTextSelection.js";
import { SelectionContextMenu } from "../SelectionContextMenu.js";
import { ComposerAnnotations } from "../ComposerAnnotations.js";
import { AnnotationSourceMarkers } from "../AnnotationAttachments.js";
import { MessageBubble } from "../MessageBubble.js";
import type { ChatMessage } from "../../types.js";
import { formatAnnotatedMessage } from "../../../shared/conversation-annotations.js";
import { normalizeHistoryMessageToChatMessages } from "../../utils/history-message-normalization.js";

// A few minutes ago, so message times in these demos read like real ones.
const PLAYGROUND_TIME = Date.now() - 5 * 60_000;

const SESSION = "playground-conversation-annotations";

export function PlaygroundAnnotationsSection() {
  const root = useRef<HTMLDivElement>(null);
  const selection = useTextSelection(root);
  const draft = useStore((state) => state.composerDrafts.get(SESSION));
  const [sent, setSent] = useState<ChatMessage | null>(null);
  const [expanded, setExpanded] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const editing = useStore((state) => state.annotationEditor?.sessionId === SESSION);
  const visible = expanded || editing;
  useEffect(() => {
    useStore.getState().setComposerDraft(SESSION, {
      text: "Please explain both points before changing anything.\nKeep this second line and the attachments when minimized.",
      images: [],
      annotations: [
        {
          id: "cache-comment",
          selectedText: "The cache expires after one hour.",
          comment: "Could this be configurable?",
          sourceMessageId: "annotation-example",
        },
        {
          id: "refresh-comment",
          selectedText: "A background refresh keeps the result current.",
          // Dictated comment: the sent message shows its trailing tag as the transcription marker.
          comment: "What happens when the refresh fails?\n[transcribed]",
          sourceMessageId: "annotation-example",
        },
        {
          // A marked UI moment rides along like a comment; its chip opens its note.
          id: "ui-moment-comment",
          selectedText: "UI moment 13:24, 2 pointed",
          comment: "This row jumped while I was tapping it",
          uiMoment: { id: "um-0a1b2c3d", pointed: 2 },
        },
      ],
    });
    return () => {
      useStore.getState().clearComposerDraft(SESSION);
    };
  }, []);
  return (
    <section
      id="interactive-conversation-annotations"
      className="space-y-4 scroll-mt-24"
      data-testid="playground-annotations"
    >
      <h2 className="text-lg font-semibold">Conversation annotations</h2>
      <p className="text-sm text-cc-muted">
        Attached passages stay dimly highlighted, including across bold and italic text. Click a chip to open its editor
        at the passage, or hover to strengthen its highlight and preview the comment. Clicking outside an open comment
        editor saves a non-empty comment; Cancel or Escape discards it. Click outside the composer to minimize the draft
        and read more of the feed: an ellipsis indicates more text, a small image count keeps images discoverable, and
        comment chips float above the box in both states. Clear the text to try an attachment-only draft. Click the
        compact draft to expand and focus it. Moving the pointer over or away from the composer leaves it unchanged.
        Simulate voice completion to insert text and release focus without leaving the composer. This preview changes
        only local fixture state and records no audio.
      </p>
      <div
        ref={root}
        data-annotation-preview-session={SESSION}
        className="rounded-2xl border border-cc-border bg-cc-card p-4 space-y-4"
      >
        <div className="relative" data-message-id="annotation-example" data-message-role="assistant">
          <div data-chat-selection-scope="true" className="whitespace-pre-wrap text-sm">
            The cache expires after <strong>one hour.</strong>
            {"\n"}A <em>background refresh</em> keeps the result current.
          </div>
          <AnnotationSourceMarkers sessionId={SESSION} messageId="annotation-example" />
        </div>
        <SelectionContextMenu selection={selection} sessionId={SESSION} onClose={selection.dismiss} />
        {/* Room above the box for the comment chips floating over the content above it. */}
        <div className="h-9" aria-hidden="true" />
        <ComposerMinimizer
          destination={SESSION}
          expanded={visible}
          onExpandedChange={setExpanded}
          floating={<ComposerAnnotations sessionId={SESSION} threadKey="main" />}
        >
          <div className="rounded-2xl border border-cc-border bg-cc-input-bg">
            <div hidden={!visible}>
              <img
                alt="Example attached image"
                src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='120' height='90'%3E%3Crect width='120' height='90' rx='8' fill='%233b4252'/%3E%3Cpath d='M12 72l30-28 22 18 24-36 20 46z' fill='%2388a6ac'/%3E%3C/svg%3E"
                className="mb-2 h-24 rounded-lg border border-cc-border"
              />
            </div>
            <DraftTextarea
              textareaRef={textareaRef}
              aria-label="Annotation main message"
              value={draft?.text ?? ""}
              onChange={(event) =>
                useStore.getState().setComposerDraft(SESSION, { ...draft, text: event.target.value, images: [] })
              }
            />
            <div hidden={!visible}>
              <div className="flex items-center gap-2 p-2">
                <button
                  type="button"
                  className="rounded-lg border border-cc-border px-3 py-2 text-sm text-cc-fg"
                  onClick={(event) => {
                    event.currentTarget.blur();
                    useStore.getState().setComposerDraft(SESSION, {
                      ...draft,
                      text: `${draft?.text ?? ""}\nSimulated voice text.`,
                      images: [],
                    });
                  }}
                >
                  Simulate voice completion
                </button>
                <button
                  type="button"
                  className="rounded-lg bg-cc-primary px-3 py-2 text-sm text-white"
                  onClick={() =>
                    setSent({
                      id: "stored-annotation-example",
                      role: "user",
                      content: draft?.text ?? "",
                      timestamp: PLAYGROUND_TIME,
                      metadata: { annotations: draft?.annotations },
                    })
                  }
                >
                  Preview sent attachments
                </button>
              </div>
            </div>
          </div>
        </ComposerMinimizer>
        {sent && <MessageBubble message={sent} interactionMode="read-only" />}
        <details className="text-xs text-cc-muted">
          <summary className="cursor-pointer">Agent message preview</summary>
          <pre className="mt-2 whitespace-pre-wrap break-words">
            {formatAnnotatedMessage(draft?.text ?? "", draft?.annotations)}
          </pre>
        </details>
      </div>
      <SentCommentExamples />
    </section>
  );
}

function SentCommentExamples() {
  const [example, setExample] = useState("short");
  const selectedText = "The cache expires after one hour.";
  const longQuotation = Array.from(
    { length: 12 },
    (_, index) =>
      `Paragraph ${index + 1}: A background refresh keeps the cached result current while requests continue.`,
  ).join("\n\n");
  const [message] = normalizeHistoryMessageToChatMessages(
    {
      type: "user_message",
      id: `sent-comments-${example}`,
      timestamp: PLAYGROUND_TIME,
      content: example === "multiple" ? "Please address each comment before changing the refresh behavior." : "",
      annotations: Array.from({ length: example === "multiple" ? 3 : 1 }, (_, index) => ({
        id: `sent-comment-${index}`,
        selectedText: example === "long" ? longQuotation : selectedText,
        comment:
          example === "short" || example === "report"
            ? "Could this be configurable?"
            : `Comment ${index + 1}: Explain the expiry policy and how retries affect requests already in progress.\nKeep the existing cache available until the replacement is ready.`,
        sourceMessageId: "annotation-example",
        // A comment made on a published report names the report it is about.
        ...(example === "report"
          ? {
              reportSource: {
                sessionId: SESSION,
                reportId: "annotation-example",
                sourcePath: "/home/me/reports/daily-briefing.md",
                sha256: "a".repeat(64),
              },
            }
          : {}),
      })),
    },
    0,
  );
  return (
    <div id="sent-comment-examples" data-testid="playground-sent-comments" className="space-y-3 scroll-mt-24">
      <h3 className="font-semibold">Sent comments</h3>
      <p className="text-sm text-cc-muted">
        Quotations and comments open by default. Long messages share one Show more control; each comment can still be
        closed independently.
      </p>
      <label className="flex items-center gap-2 text-sm">
        Example
        <select
          aria-label="Sent comment example"
          value={example}
          onChange={(event) => setExample(event.target.value)}
          className="rounded-lg border border-cc-border bg-cc-input-bg px-2 py-1"
        >
          <option value="short">Short comment only</option>
          <option value="long">Long quotation only</option>
          <option value="multiple">Several comments and text</option>
          <option value="report">Comment on a report</option>
        </select>
      </label>
      <MessageBubble key={message.id} message={message} interactionMode="read-only" />
    </div>
  );
}

function DraftTextarea({
  textareaRef: ref,
  ...props
}: TextareaHTMLAttributes<HTMLTextAreaElement> & {
  textareaRef: RefObject<HTMLTextAreaElement | null>;
}) {
  const previewDescriptionId = useId();
  const expanded = useContext(ComposerVisibilityContext);
  useComposerTextareaSize(ref, String(props.value ?? ""));
  return (
    <div
      className={`relative ${expanded ? "" : "px-4 py-2.5"}`}
      onClick={() => {
        if (!expanded) ref.current?.focus();
      }}
    >
      <textarea
        {...props}
        ref={ref}
        rows={1}
        wrap={expanded ? "soft" : "off"}
        aria-expanded={expanded}
        aria-describedby={!expanded ? previewDescriptionId : undefined}
        className={`block w-full bg-transparent text-sm outline-none resize-none ${expanded ? "px-4 py-2" : "p-0 leading-6 overflow-hidden opacity-0"}`}
      />
      {!expanded && (
        <ComposerCompactPreview
          text={String(props.value ?? "")}
          placeholder="Add a message..."
          imageCount={1}
          descriptionId={previewDescriptionId}
        />
      )}
    </div>
  );
}
