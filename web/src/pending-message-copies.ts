import { useStore } from "./store.js";
import type { BrowserIncomingMessage, PendingCodexInput, PendingUserUpload } from "./types.js";
import { isAllThreadsKey, normalizeThreadKey, pendingThreadKey } from "./utils/thread-projection.js";

/**
 * When the copy this browser keeps of a message it sent ends: once the message itself can be shown.
 *
 * A leader's thread shows only messages of the window it loaded, and the server sends live messages
 * only to views it knows are on screen. The first message of a new thread goes out before its feed
 * asks for a window, so the server has it well before the browser can draw it. Such a copy stays on
 * screen as `delivered` until the window arrives; ending it at the server's answer blanked the
 * thread for up to a second.
 */

/** The server has this message (its echo, its acknowledgement, or Codex took it from the queue). */
export function settlePendingCopy(sessionId: string, clientMsgId: string): void {
  const store = useStore.getState();
  // A message queued for Codex shows as that queued input until Codex takes it.
  if (store.pendingCodexInputs.get(sessionId)?.some((input) => input.clientMsgId === clientMsgId)) {
    store.consumePendingUserUpload(sessionId, clientMsgId);
    return;
  }
  const copy =
    store.pendingUserUploads.get(sessionId)?.find((upload) => upload.id === clientMsgId) ??
    store.pendingUserUploadRestorations.get(sessionId)?.get(clientMsgId);
  if (!copy || !waitsForThreadWindow(sessionId, copy)) {
    store.consumePendingUserUpload(sessionId, clientMsgId);
    return;
  }
  store.takePendingUserUploadRestoration(sessionId, clientMsgId);
  store.removePendingUserUpload(sessionId, clientMsgId);
  store.addPendingUserUpload(sessionId, { ...copy, stage: "delivered", error: undefined });
}

/** The inputs now queued for Codex: each replaces its copy, and the ones that left the queue were taken. */
export function replacePendingCodexInputs(sessionId: string, inputs: PendingCodexInput[]): void {
  const store = useStore.getState();
  const queued = new Set(inputs.map((input) => input.id));
  const left = (store.pendingCodexInputs.get(sessionId) ?? []).filter((input) => !queued.has(input.id));
  store.setPendingCodexInputs(sessionId, inputs);
  for (const input of [...left, ...inputs]) {
    if (input.clientMsgId) settlePendingCopy(sessionId, input.clientMsgId);
  }
}

/** Ends the copies of messages the feed now has, and the queued Codex inputs they were. */
export function clearPendingCopiesCoveredBy(sessionId: string, historyMessages: BrowserIncomingMessage[]): void {
  for (const clientMsgId of dropCodexInputsCoveredBy(sessionId, historyMessages)) {
    const store = useStore.getState();
    store.consumePendingUserUpload(sessionId, clientMsgId);
    store.takePendingUserUploadRestoration(sessionId, clientMsgId);
  }
}

/** A user message arrived live: its copy ends if the thread it is in can show it. */
export function settlePendingCopyOfLiveMessage(
  sessionId: string,
  message: Extract<BrowserIncomingMessage, { type: "user_message" }>,
): void {
  for (const clientMsgId of dropCodexInputsCoveredBy(sessionId, [message])) {
    settlePendingCopy(sessionId, clientMsgId);
    useStore.getState().takePendingUserUploadRestoration(sessionId, clientMsgId);
  }
}

/** A thread's window arrived after the server's answer for these copies, so it holds what they became. */
export function clearDeliveredCopiesInThread(sessionId: string, threadKey: string): void {
  const store = useStore.getState();
  const shown = normalizeThreadKey(threadKey);
  for (const upload of store.pendingUserUploads.get(sessionId) ?? []) {
    if (upload.stage !== "delivered" || copyThreadKey(upload) !== shown) continue;
    store.removePendingUserUpload(sessionId, upload.id);
  }
}

/** The server or Codex refused a message: its copy says so, with a way to edit it. */
export function markPendingCopyFailed(sessionId: string, clientMsgId: string, message: string): void {
  const store = useStore.getState();
  const active = store.pendingUserUploads.get(sessionId)?.find((upload) => upload.id === clientMsgId) ?? null;
  const restored = store.takePendingUserUploadRestoration(sessionId, clientMsgId);
  if (active) {
    store.updatePendingUserUpload(sessionId, clientMsgId, (upload) => ({
      ...upload,
      stage: "failed",
      error: message,
      prepared: undefined,
    }));
  } else if (restored) {
    store.addPendingUserUpload(sessionId, { ...restored, stage: "failed", error: message, prepared: undefined });
  }
}

/** Removes the queued Codex inputs these messages were, and returns the messages' client IDs. */
function dropCodexInputsCoveredBy(sessionId: string, historyMessages: BrowserIncomingMessage[]): Set<string> {
  const inputIds = new Set<string>();
  const clientMsgIds = new Set<string>();
  for (const message of historyMessages) {
    if (message.type !== "user_message" || message.codexSubagent) continue;
    if (typeof message.id === "string") inputIds.add(message.id);
    if (typeof message.client_msg_id === "string") clientMsgIds.add(message.client_msg_id);
  }
  const store = useStore.getState();
  const inputs = store.pendingCodexInputs.get(sessionId) ?? [];
  const remaining = inputs.filter((input) => !inputIds.has(input.id) && !clientMsgIds.has(input.clientMsgId ?? ""));
  if (remaining.length !== inputs.length) store.setPendingCodexInputs(sessionId, remaining);
  return clientMsgIds;
}

function copyThreadKey(upload: PendingUserUpload): string {
  return pendingThreadKey(upload.threadKey, upload.questId) ?? normalizeThreadKey("main");
}

/** Whether the thread a copy was sent in shows windows (a leader's) and has not loaded its own yet. */
function waitsForThreadWindow(sessionId: string, upload: PendingUserUpload): boolean {
  const state = useStore.getState();
  const leader =
    state.sessions.get(sessionId)?.isOrchestrator === true ||
    state.sdkSessions.some((sdk) => sdk.sessionId === sessionId && sdk.isOrchestrator === true);
  const threadKey = copyThreadKey(upload);
  if (!leader || isAllThreadsKey(threadKey)) return false;
  const window = state.threadWindows.get(sessionId)?.get(threadKey);
  // A partial window holds only what surrounds a jump's target.
  return !window || window.partial === true;
}
