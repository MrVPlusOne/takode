import { captureAnnotationSource } from "./annotation-passages.js";
import { useMemo, useCallback } from "react";
import { ContextMenu, type ContextMenuItem } from "./ContextMenu.js";
import { useStore } from "../store.js";
import { copyRichText, writeClipboardText } from "../utils/copy-utils.js";
import { htmlFragmentToMarkdown, htmlFragmentToRichText } from "../utils/html-to-markdown.js";
import { selectionCopyForSlack } from "../utils/slack-copy.js";
import type { TextSelectionState } from "../hooks/useTextSelection.js";
import { useLeaderNavigation } from "../utils/top-bar-slots.js";
import { startNewSideChat } from "../utils/side-column.js";
import { useComposerTarget } from "./composer-target.js";
import type { AnnotationEditorState } from "../types.js";
import { READ_ALOUD_PASSAGE, startReadAloud } from "../read-aloud-player.js";
import { readAloudPassageText } from "../read-aloud-text.js";

interface SelectionContextMenuProps {
  selection: TextSelectionState;
  sessionId: string;
  onClose: () => void;
  /** Offer "Ask in new thread" (a leader's passage); off where the passage already has its own thread. */
  allowNewThread?: boolean;
  /**
   * Opens the comment editor, where the default (opening it at once) won't do: a view whose message
   * box isn't on screen yet shows it first.
   */
  onComment?: (editor: AnnotationEditorState) => void;
}

export function formatSelectedTextAsBlockquote(text: string): string | null {
  const selectedText = text.replace(/^[\r\n]+|[\r\n]+$/g, "");
  if (!selectedText.trim()) return null;

  return selectedText
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
}

/**
 * Floating context menu shown when the user selects text in an assistant message.
 * Offers a comment attachment editor, reading the selected text aloud, and a "Copy" submenu
 * with four formats: rich text, for Slack, Markdown and plain text.
 */
export function SelectionContextMenu({
  selection,
  sessionId,
  onClose,
  allowNewThread = true,
  onComment,
}: SelectionContextMenuProps) {
  // The comment goes to the composer of the conversation the passage is in (main or side).
  const draftKey = useComposerTarget(sessionId);
  const handleComment = useCallback(() => {
    if (!selection.plainText.trim()) return;
    const editor: AnnotationEditorState = {
      sessionId,
      draftKey,
      annotation: {
        id: crypto.randomUUID(),
        selectedText: selection.plainText,
        comment: "",
        ...captureAnnotationSource(selection.range),
      },
      ...(selection.position ? { position: selection.position } : {}),
    };
    if (onComment) onComment(editor);
    else useStore.getState().setAnnotationEditor(editor);
    selection.clear();
    onClose();
  }, [selection, sessionId, draftKey, onClose, onComment]);

  const handleCopyRichText = useCallback(() => {
    if (!selection.range) return;
    try {
      const { html, plainText } = htmlFragmentToRichText(selection.range);
      copyRichText(html, plainText).catch((e) => console.error("Failed to copy rich text:", e));
    } catch (e) {
      // Range may have become stale if the DOM re-rendered since selection
      console.error("Selection range became invalid:", e);
    }
    onClose();
  }, [selection, onClose]);

  const handleCopyForSlack = useCallback(() => {
    if (!selection.range) return;
    try {
      selectionCopyForSlack(selection.range)
        .write()
        .catch((e) => console.error("Failed to copy for Slack:", e));
    } catch (e) {
      console.error("Selection range became invalid:", e);
    }
    onClose();
  }, [selection, onClose]);

  const handleCopyMarkdown = useCallback(() => {
    if (!selection.range) return;
    try {
      const markdown = htmlFragmentToMarkdown(selection.range);
      writeClipboardText(markdown).catch((e) => console.error("Failed to copy markdown:", e));
    } catch (e) {
      console.error("Selection range became invalid:", e);
    }
    onClose();
  }, [selection, onClose]);

  const handleCopyPlainText = useCallback(() => {
    writeClipboardText(selection.plainText).catch((e) => console.error("Failed to copy plain text:", e));
    onClose();
  }, [selection, onClose]);

  // A leader can take the passage to a new thread about it instead of this thread.
  const canStartThread = useLeaderNavigation(sessionId) && allowNewThread;
  const handleAskInSideChat = useCallback(() => {
    if (!selection.plainText.trim()) return;
    // The new thread is with this passage's leader, whichever view or pane the passage is in.
    startNewSideChat(sessionId, {
      id: crypto.randomUUID(),
      selectedText: selection.plainText,
      comment: "",
      ...captureAnnotationSource(selection.range),
    });
    selection.clear();
    onClose();
  }, [selection, sessionId, onClose]);

  const source = useMemo(() => captureAnnotationSource(selection.range), [selection.range]);
  // The message, or the Library artifact, whose player shows the read.
  const readAloudId = source.sourceMessageId ?? source.artifact?.id;
  const handleReadAloud = useCallback(() => {
    if (!selection.range || !readAloudId) return;
    startReadAloud({
      sessionId,
      messageId: readAloudId,
      text: readAloudPassageText(selection.range) || selection.plainText,
      part: READ_ALOUD_PASSAGE,
    });
    onClose();
  }, [selection, sessionId, readAloudId, onClose]);

  const items = useMemo<ContextMenuItem[]>(
    () => [
      { label: "Comment", onClick: handleComment },
      ...(canStartThread ? [{ label: "Ask in new thread", onClick: handleAskInSideChat }] : []),
      ...(readAloudId ? [{ label: "Read aloud", onClick: handleReadAloud, testId: "selection-read-aloud" }] : []),
      {
        label: "Copy",
        onClick: () => {},
        children: [
          { label: "Rich text", onClick: handleCopyRichText },
          { label: "For Slack", onClick: handleCopyForSlack },
          { label: "Markdown", onClick: handleCopyMarkdown },
          { label: "Plain text", onClick: handleCopyPlainText },
        ],
      },
    ],
    [
      canStartThread,
      readAloudId,
      handleAskInSideChat,
      handleComment,
      handleReadAloud,
      handleCopyRichText,
      handleCopyForSlack,
      handleCopyMarkdown,
      handleCopyPlainText,
    ],
  );

  if (!selection.isActive || !selection.position) return null;

  return <ContextMenu x={selection.position.x} y={selection.position.y} items={items} onClose={onClose} />;
}
