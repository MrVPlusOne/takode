import { flushPendingDrafts } from "./draft-sync.js";
import {
  formatGuidedReviewAnswers,
  getGuidedReviewDraft,
  markGuidedReviewSent,
  type GuidedReviewTarget,
} from "./guided-review-state.js";
import { nextPendingUploadId } from "./components/composer-image-utils.js";
import { sendPendingUserMessage } from "./components/composer-message-send.js";
import { useStore } from "./store.js";

/**
 * Send the answers to the session that published the review, in the review's thread, and record
 * at once that they were sent. Returns false when they were already sent or that session's
 * connection is down. Like a composer message, they keep a pending copy until the server has them,
 * so answers sent into a connection that just died go out again when it is back.
 */
export function sendGuidedReviewAnswers(target: GuidedReviewTarget): boolean {
  const { reviewId } = target.meta;
  const draft = getGuidedReviewDraft(reviewId);
  if (draft?.sentAt !== undefined) return false;
  const content = formatGuidedReviewAnswers(target.meta, draft);
  const id = nextPendingUploadId();
  const sent = sendPendingUserMessage(target.sessionId, {
    id,
    content,
    images: [],
    timestamp: Date.now(),
    stage: "delivering",
    threadKey: target.threadKey,
    ...(target.threadKey !== "main" ? { questId: target.questId ?? target.threadKey } : {}),
    prepared: { deliveryContent: content, imageRefs: [] },
  });
  if (!sent) {
    // The review's session may have no connection at all while it isn't open: say so now instead.
    useStore.getState().removePendingUserUpload(target.sessionId, id);
    return false;
  }
  markGuidedReviewSent(target.sessionId, reviewId);
  flushPendingDrafts();
  return true;
}
