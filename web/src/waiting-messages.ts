import { create } from "zustand";
import type { WaitingMessage } from "../shared/session-drafts.js";
import { formatFileSize } from "../shared/uploads.js";
import { takeBackWaitingMessage } from "./api/uploads.js";
import { withWaitingComments } from "./components/composer-message-send.js";
import { uploadFile } from "./file-uploads.js";
import { useStore } from "./store.js";
import type { PendingUserUpload } from "./types.js";
import { mergeSyncedComposerDraft } from "./utils/synced-composer-draft.js";

/** Messages sent before their files were uploaded, by session, as the server last told. */
export const useWaitingMessages = create<{ bySession: Record<string, WaitingMessage[]> }>(() => ({ bySession: {} }));

export function setWaitingMessages(sessionId: string, messages: WaitingMessage[] | undefined): void {
  const { bySession } = useWaitingMessages.getState();
  if (!messages?.length && !bySession[sessionId]) return;
  const { [sessionId]: _before, ...others } = bySession;
  useWaitingMessages.setState({ bySession: messages?.length ? { ...others, [sessionId]: messages } : others });
}

/** The message as the feed shows it at its end, with the messages this browser is still sending. */
export function waitingMessageAsPending(message: WaitingMessage): PendingUserUpload {
  const files = message.draft.files.map(({ name, size }) => `📎 ${name} (${formatFileSize(size)})`);
  const images = mergeSyncedComposerDraft(undefined, message.draft)?.images ?? [];
  return {
    id: message.id,
    content: [message.draft.text.trim(), files.join("\n\n")].filter(Boolean).join("\n\n"),
    images,
    timestamp: message.createdAt,
    stage: "delivering",
    waiting: message,
    prepared: { deliveryContent: "", imageRefs: images.map((image) => image.prepared!.imageRef) },
    ...(message.draft.annotations ? { annotations: message.draft.annotations } : {}),
    ...(message.replyContext ? { replyContext: message.replyContext } : {}),
    ...(message.threadKey ? { threadKey: message.threadKey } : {}),
    ...(message.questId ? { questId: message.questId } : {}),
  };
}

/** Puts a waiting message back into the composer it was sent from, before what is written there now. */
export async function takeBackMessage(sessionId: string, messageId: string): Promise<void> {
  const message = await takeBackWaitingMessage(sessionId, messageId);
  if (!message) return;
  const store = useStore.getState();
  const draftKey = message.draftKey ?? sessionId;
  const current = store.composerDrafts.get(draftKey);
  store.setComposerDraft(draftKey, {
    text: [message.draft.text, current?.text].filter(Boolean).join("\n\n"),
    images: [...(mergeSyncedComposerDraft(undefined, message.draft)?.images ?? []), ...(current?.images ?? [])],
    annotations: withWaitingComments(draftKey, message.draft.annotations),
    files: [...message.draft.files, ...(current?.files ?? [])],
  });
  if (message.replyContext) store.setReplyContext(draftKey, message.replyContext);
  store.focusComposer(draftKey);
}

/** Lets the user pick a waiting message's missing files again, and goes on uploading them. */
export function pickMissingFiles(message: WaitingMessage): void {
  const missing = message.draft.files.filter((file) => !file.uploaded);
  const input = document.createElement("input");
  input.type = "file";
  input.multiple = missing.length > 1;
  input.onchange = () => {
    for (const picked of Array.from(input.files ?? [])) {
      const named = missing.findIndex(({ name }) => name === picked.name);
      const [file] = missing.splice(Math.max(0, named), 1);
      if (file) uploadFile(file.id, picked);
    }
  };
  input.click();
}
