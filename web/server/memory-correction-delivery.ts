import { isSystemSourceId } from "../shared/injected-event-message.js";
import { MEMORY_CORRECTION_MESSAGE_SOURCE } from "../shared/memory-correction.js";
import type { BrowserUserMessage } from "./bridge/adapter-browser-routing-message-types.js";
import { normalizeAdapterUserMessage } from "./bridge/user-message-delivery.js";
import type { MemoryCorrectionNotice } from "./memory-correction-notices.js";

/**
 * When a memory note is corrected, the sessions that read the old version are told. A session
 * running a turn may be acting on the note right now, so it hears at once. An idle one hears with
 * its next ordinary input instead: waking it cost a turn in every reader (and a herd event for
 * each worker's leader) only to have it reread the note and reply that nothing changed.
 * A session that starts a turn without one (Claude after a background command, a Takode system
 * message) gets the waiting ones at that turn's start. Waiting corrections are saved with the
 * session, so a restart keeps them.
 */

export interface MemoryCorrectionSession {
  id: string;
  backendType?: string;
  isGenerating: boolean;
  /** Corrections waiting for the session's next ordinary input. */
  pendingMemoryCorrections?: MemoryCorrectionNotice[];
}

/**
 * Tell `session` of a correction: `inject` sends it now when the session is running a turn;
 * otherwise it waits for the next input. Either way it replaces waiting notices about the same notes.
 */
export function deliverMemoryCorrection(
  session: MemoryCorrectionSession,
  notice: MemoryCorrectionNotice,
  inject: (text: string) => void,
): "now" | "next_input" {
  const kept = withoutCovered(session.pendingMemoryCorrections ?? [], notice.notes);
  if (session.isGenerating) {
    session.pendingMemoryCorrections = kept;
    inject(notice.text);
    return "now";
  }
  session.pendingMemoryCorrections = [...kept, notice];
  return "next_input";
}

/**
 * A turn started while corrections wait (Claude resuming itself after a background command, or a
 * Takode system message, which carries none): send them into that turn, since the session is acting
 * again. Runs after the routing that started the turn, which may have carried them already.
 */
export function deliverWaitingCorrectionsAtTurnStart(
  session: MemoryCorrectionSession,
  injectUserMessage: (sessionId: string, text: string, source: typeof MEMORY_CORRECTION_MESSAGE_SOURCE) => unknown,
): void {
  if (!session.pendingMemoryCorrections?.length) return;
  queueMicrotask(() => {
    const waiting = session.pendingMemoryCorrections ?? [];
    if (!waiting.length || !session.isGenerating) return;
    session.pendingMemoryCorrections = [];
    injectUserMessage(session.id, waiting.map((notice) => notice.text).join("\n\n"), MEMORY_CORRECTION_MESSAGE_SOURCE);
  });
}

/**
 * Add the waiting corrections to the session's input and take them, so a turn this input starts
 * does not send them again. Returns null when none wait, or the input is one of Takode's own system
 * messages, carries images (a delivery text would send those only as file paths) or is a Codex herd
 * batch (pruning a stale batch rewrites its text); otherwise the input to deliver, and `restore` to
 * call when it was not accepted.
 */
export function attachMemoryCorrections(
  session: MemoryCorrectionSession,
  message: BrowserUserMessage,
): { message: BrowserUserMessage; restore: () => void } | null {
  const pending = session.pendingMemoryCorrections;
  const source = message.agentSource?.sessionId;
  if (!pending?.length || isSystemSourceId(source) || source === MEMORY_CORRECTION_MESSAGE_SOURCE.sessionId)
    return null;
  if (message.imageRefs?.length || (session.backendType === "codex" && source === "herd-events")) return null;
  const primary = normalizeAdapterUserMessage(session, message, undefined);
  if (primary?.type !== "user_message") return null;
  session.pendingMemoryCorrections = [];
  return {
    message: {
      ...message,
      deliveryContent: [primary.content, ...pending.map((notice) => notice.text)].join("\n\n"),
      historyFollowUps: [
        ...(message.historyFollowUps ?? []),
        ...pending.map((notice) => ({ content: notice.text, agentSource: MEMORY_CORRECTION_MESSAGE_SOURCE })),
      ],
    },
    restore: () => {
      const newer = session.pendingMemoryCorrections ?? [];
      const older = pending.filter(
        (notice) => !newer.some((later) => notice.notes.every((path) => later.notes.includes(path))),
      );
      session.pendingMemoryCorrections = [...older, ...newer];
    },
  };
}

/** Waiting notices that a correction of `notes` does not cover. */
function withoutCovered(waiting: MemoryCorrectionNotice[], notes: string[]): MemoryCorrectionNotice[] {
  return waiting.filter((notice) => !notice.notes.every((path) => notes.includes(path)));
}
