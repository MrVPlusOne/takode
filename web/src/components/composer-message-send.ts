import { sendMessageWithFiles } from "../api/uploads.js";
import { useStore } from "../store.js";
import { sendToSession } from "../ws.js";
import type { ComposerDraft, PendingUserUpload } from "../types.js";
import { toSyncedComposerDraft } from "../utils/synced-composer-draft.js";
import { pendingUserUploadMessage } from "../utils/pending-user-upload-message.js";
import type { VsCodeSelectionContextPayload } from "../utils/vscode-context.js";
import { formatReplyContentForAssistant } from "../utils/reply-context.js";
import { nextPendingUploadId } from "./composer-image-utils.js";
import { isQuestThreadKey } from "../../shared/thread-routing.js";
import type { ConversationAnnotation } from "../../shared/conversation-annotations.js";

interface DraftRoute {
  threadKey: string;
  questId?: string;
  vscodeSelection?: VsCodeSelectionContextPayload;
  /** Where the draft is kept, when not the session's main draft (a side chat's composer). */
  draftKey?: string;
}

/**
 * Send a draft with files. The server takes the message at once and passes it on when it has every
 * file, so the composer is free meanwhile. Resolves to whether the server has it; the draft stays if not.
 */
export async function sendDraftWithFiles(
  sessionId: string,
  draft: ComposerDraft & { files: NonNullable<ComposerDraft["files"]> },
  route: DraftRoute,
): Promise<boolean> {
  const store = useStore.getState();
  const draftKey = route.draftKey ?? sessionId;
  const replyContext = store.replyContexts.get(draftKey);
  try {
    await sendMessageWithFiles(sessionId, {
      id: nextPendingUploadId(),
      draft: { ...toSyncedComposerDraft(draft)!, files: draft.files },
      threadKey: route.threadKey,
      ...(isQuestThreadKey(route.threadKey) ? { questId: route.questId ?? route.threadKey } : {}),
      ...(route.vscodeSelection ? { vscodeSelection: route.vscodeSelection } : {}),
      ...(replyContext ? { replyContext } : {}),
      ...(draftKey !== sessionId ? { draftKey } : {}),
    });
  } catch (error) {
    console.warn("[composer] Could not send a message with files:", error);
    return false;
  }
  clearSentComposerDraft(draftKey, draft.annotations);
  store.setReplyContext(draftKey, null);
  store.requestBottomAlignOnNextUserMessage(sessionId);
  return true;
}

/**
 * Send a draft. Its pending copy shows until the server has it; sent while disconnected ("retained"),
 * it goes out when the connection is back.
 */
export function sendComposerDraft(sessionId: string, draft: ComposerDraft, route: DraftRoute): "sent" | "retained" {
  const store = useStore.getState();
  const content = draft.text.trim();
  const draftKey = route.draftKey ?? sessionId;
  const replyContext = store.replyContexts.get(draftKey);
  const paths = draft.images.flatMap((image) => (image.prepared ? [image.prepared.path] : []));
  const imageRefs = draft.images.flatMap((image) => (image.prepared ? [image.prepared.imageRef] : []));
  const deliveryContent =
    formatReplyContentForAssistant(content, replyContext ?? undefined) +
    (paths.length
      ? `\n[📎 Image attachments -- read these files with the Read tool before responding:\n${paths.map((path, index) => `Attachment ${index + 1}: ${path}`).join("\n")}]`
      : "");
  const sent = sendPendingUserMessage(sessionId, {
    id: nextPendingUploadId(),
    content,
    images: draft.images,
    timestamp: Date.now(),
    stage: "delivering",
    ...(draft.annotations?.length ? { annotations: draft.annotations } : {}),
    ...(replyContext ? { replyContext } : {}),
    ...(route.vscodeSelection ? { vscodeSelection: route.vscodeSelection } : {}),
    threadKey: route.threadKey,
    ...(isQuestThreadKey(route.threadKey) ? { questId: route.questId ?? route.threadKey } : {}),
    ...(draftKey !== sessionId ? { draftKey } : {}),
    prepared: { deliveryContent, imageRefs },
  });
  clearSentComposerDraft(draftKey, draft.annotations);
  store.setReplyContext(draftKey, null);
  if (sent) store.requestBottomAlignOnNextUserMessage(sessionId);
  return sent ? "sent" : "retained";
}

/**
 * Send a message from this browser, keeping a pending copy until the server has it, so a message is
 * never lost unseen. Returns whether it went out now; one not sent (disconnected) goes out when the
 * connection is back (`onSubscribed` in ws.ts).
 */
export function sendPendingUserMessage(sessionId: string, upload: PendingUserUpload): boolean {
  useStore.getState().addPendingUserUpload(sessionId, upload);
  const message = pendingUserUploadMessage(sessionId, upload);
  return message !== null && sendToSession(sessionId, message);
}

/**
 * Empty a draft whose message went out, keeping the comments it did not carry: those a leader made in
 * its other threads, which wait in the same main draft (see `commentsShownIn`).
 */
export function clearSentComposerDraft(draftKey: string, sent: readonly ConversationAnnotation[] | undefined): void {
  const store = useStore.getState();
  const sentIds = new Set(sent?.map((annotation) => annotation.id));
  const kept = store.composerDrafts.get(draftKey)?.annotations?.filter((annotation) => !sentIds.has(annotation.id));
  if (kept?.length) store.setComposerDraft(draftKey, { text: "", images: [], annotations: kept });
  else store.clearComposerDraft(draftKey);
}

/**
 * The comments of a draft that a message's comments are put back into (a failed delivery's Edit, a
 * revert): those, then the ones already waiting there, such as a leader's comments in other threads.
 */
export function withWaitingComments(
  draftKey: string,
  restored: readonly ConversationAnnotation[] | undefined,
): ConversationAnnotation[] | undefined {
  const restoredIds = new Set(restored?.map((annotation) => annotation.id));
  const waiting = useStore
    .getState()
    .composerDrafts.get(draftKey)
    ?.annotations?.filter((annotation) => !restoredIds.has(annotation.id));
  const merged = [...(restored ?? []), ...(waiting ?? [])];
  return merged.length ? merged : undefined;
}
