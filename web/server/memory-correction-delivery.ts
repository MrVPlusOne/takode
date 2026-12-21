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
 * Waiting corrections are saved with the session, so a restart keeps them.
 */

export interface MemoryCorrectionSession {
  id: string;
  isGenerating: boolean;
  /** Corrections waiting for the session's next ordinary input. */
  pendingMemoryCorrections?: MemoryCorrectionNotice[];
}

/**
 * Tell `session` of a correction: `inject` sends it now when the session is running a turn;
 * otherwise it waits for the next input, replacing waiting notices about the same notes.
 */
export function deliverMemoryCorrection(
  session: MemoryCorrectionSession,
  notice: MemoryCorrectionNotice,
  inject: (text: string) => void,
): "now" | "next_input" {
  if (session.isGenerating) {
    inject(notice.text);
    return "now";
  }
  const kept = (session.pendingMemoryCorrections ?? []).filter(
    (waiting) => !waiting.notes.every((path) => notice.notes.includes(path)),
  );
  session.pendingMemoryCorrections = [...kept, notice];
  return "next_input";
}

/**
 * Add the waiting corrections to the session's input. Returns null when none wait, or the input is
 * one of Takode's own system messages or carries images (a delivery text would send those only as
 * file paths); otherwise the input to deliver, and `accept` to call once it was accepted.
 */
export function attachMemoryCorrections(
  session: MemoryCorrectionSession,
  message: BrowserUserMessage,
): { message: BrowserUserMessage; accept: () => void } | null {
  const pending = session.pendingMemoryCorrections;
  const source = message.agentSource?.sessionId;
  if (!pending?.length || isSystemSourceId(source) || source === MEMORY_CORRECTION_MESSAGE_SOURCE.sessionId)
    return null;
  if (message.imageRefs?.length) return null;
  const primary = normalizeAdapterUserMessage(session, message, undefined);
  if (primary?.type !== "user_message") return null;
  return {
    message: {
      ...message,
      deliveryContent: [primary.content, ...pending.map((notice) => notice.text)].join("\n\n"),
      historyFollowUps: [
        ...(message.historyFollowUps ?? []),
        ...pending.map((notice) => ({ content: notice.text, agentSource: MEMORY_CORRECTION_MESSAGE_SOURCE })),
      ],
    },
    accept: () => {
      session.pendingMemoryCorrections = (session.pendingMemoryCorrections ?? []).filter(
        (notice) => !pending.includes(notice),
      );
    },
  };
}
