import type { BrowserOutgoingMessage, PendingUserUpload } from "../types.js";

/**
 * The message that delivers a pending send from this browser, under the send's own client id so
 * the server drops a copy it already has. Null when the send was never prepared for delivery.
 */
export function pendingUserUploadMessage(sessionId: string, upload: PendingUserUpload): BrowserOutgoingMessage | null {
  if (!upload.prepared) return null;
  return {
    type: "user_message",
    content: upload.content,
    ...(upload.prepared.deliveryContent !== upload.content ? { deliveryContent: upload.prepared.deliveryContent } : {}),
    ...(upload.prepared.imageRefs.length ? { imageRefs: upload.prepared.imageRefs } : {}),
    ...(upload.annotations?.length ? { annotations: upload.annotations } : {}),
    ...(upload.replyContext ? { replyContext: upload.replyContext } : {}),
    ...(upload.vscodeSelection ? { vscodeSelection: upload.vscodeSelection } : {}),
    ...(upload.threadKey ? { threadKey: upload.threadKey } : {}),
    ...(upload.questId ? { questId: upload.questId } : {}),
    session_id: sessionId,
    client_msg_id: upload.id,
    inputSource: "composer",
  };
}
