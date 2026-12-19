import { useCallback, useState } from "react";
import type { ConversationAnnotation } from "../../shared/conversation-annotations.js";
import { useStore } from "../store.js";
import { useComposerComments, useComposerTarget } from "./composer-target.js";

/**
 * The user's pending conversation comments (the composer draft's unsent comments) that a needs-input reply
 * can carry, as the composer's send does. The card's box starts checked, because the user almost always wants
 * their comments sent with the reply; unchecking it sends the answer alone. The comments are read at send
 * time, and only the ones actually sent leave the draft, so comments added while the reply is on its way
 * stay pending.
 */
export function usePendingReplyComments(sessionId: string | undefined) {
  // The comments the composer of the conversation the card is in shows (a side chat's, or the main one's
  // in the thread it is on).
  const draftKey = useComposerTarget(sessionId ?? "");
  const comments = useComposerComments(sessionId);
  const [checked, setChecked] = useState(true);
  const include = checked && comments.length > 0;

  /** After the reply arrived: drop the comments it carried from the draft and check the box again. */
  const retire = useCallback(
    (sent: readonly ConversationAnnotation[] | undefined) => {
      setChecked(true);
      if (!sessionId || !sent?.length) return;
      const ids = new Set(sent.map((comment) => comment.id));
      const state = useStore.getState();
      const current = state.composerDrafts.get(draftKey);
      if (current?.annotations?.some((comment) => ids.has(comment.id)))
        state.setComposerDraft(draftKey, {
          ...current,
          annotations: current.annotations.filter((comment) => !ids.has(comment.id)),
        });
      const editor = state.annotationEditor;
      if (editor?.sessionId === sessionId && ids.has(editor.annotation.id)) state.setAnnotationEditor(null);
    },
    [sessionId, draftKey],
  );

  return {
    count: comments.length,
    checked: include,
    setChecked,
    /** The comments to send with the reply now, or undefined when the box is clear. */
    toSend: include ? comments : undefined,
    retire,
  };
}

export type PendingReplyComments = ReturnType<typeof usePendingReplyComments>;

/** "Include my N comments": shown on a needs-input card only while the user has pending comments. */
export function IncludeCommentsCheckbox({
  count,
  checked,
  onChange,
}: {
  count: number;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  if (count === 0) return null;
  return (
    <label
      className="inline-flex cursor-pointer items-center gap-1.5 px-1 py-1 text-[11px] font-normal cc-muted-readable hover:text-cc-fg"
      onClick={(event) => event.stopPropagation()}
    >
      <input
        data-testid="needs-input-include-comments"
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="accent-cc-primary cursor-pointer"
      />
      {count === 1 ? "Include my 1 comment" : `Include my ${count} comments`}
    </label>
  );
}
