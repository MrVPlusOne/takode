import type { BackgroundTaskInfo } from "./bridge/adapter-interface.js";
import type { BatchManager } from "./batch-manager.js";
import type { TurnEndOutcome } from "./assistant-registry.js";

/**
 * Where bridge, route and launcher code asks about batches without holding the
 * batch manager: whether a session is a batch item, who may direct it, an
 * owner's batches as background work, and item turn ends. The server sets the
 * manager at startup; until then (and in tests) no session is a batch item.
 */
let manager: BatchManager | null = null;

export function configureBatches(next: BatchManager | null): void {
  manager = next;
}

/** The server's batch manager, once started. */
export function getBatchManager(): BatchManager | null {
  return manager;
}

/** The owner of the batch a session runs an item of, if it is a batch item. */
export function batchItemOwner(sessionId: string): string | undefined {
  return manager?.itemOf(sessionId)?.batch.ownerSessionId;
}

/** Whether a session is a batch item waiting in line for a lease or for its command's pool slot. */
export function batchItemQueuedForSlot(sessionId: string): boolean {
  return manager?.queuedForSlot(sessionId) ?? false;
}

/** Whether `callerId` may send to or answer an item's session: its owner or the owner's leader. */
export function mayDirectBatchItem(callerId: string, itemSessionId: string): boolean {
  return manager?.mayDirect(callerId, itemSessionId) ?? false;
}

/** An owner's unfinished batches, as background jobs it waits on. */
export function batchBackgroundTasks(ownerSessionId: string): BackgroundTaskInfo[] {
  return manager?.backgroundTasks(ownerSessionId) ?? [];
}

/** Every session's turn end: batch items may have finished, owners may take waiting reports. */
export function noteBatchTurnEnded(sessionId: string, data: TurnEndOutcome = {}): void {
  if (!manager) return;
  // The backend has not taken the message yet (a Codex process still starting, say): it stays queued
  // and is delivered when the backend is ready, so nothing has finished. A start that never answers
  // fails on the batch's own "never answered" limit.
  if (data.reason === "user_message_timeout") return;
  const restart = data.interrupt_origin === "restart_prep";
  const unfinished =
    !!data.interrupted || !!data.is_error || /disconnect|stuck|timeout|failure|error|interrupt/.test(data.reason ?? "");
  manager.onTurnEnded(sessionId, {
    unfinished,
    restart,
    durationMs: data.duration_ms ?? 0,
    interrupted: !!data.interrupted,
    byHand: !!data.interrupted && !restart && (data.interrupt_source === "user" || data.interrupt_source === "leader"),
  });
}

/** A batch item's running turn made no progress for a while (see turn-stall-alerts). */
export function noteBatchItemStalled(sessionId: string, detail: string): void {
  void manager?.onItemStalled(sessionId, detail);
}
