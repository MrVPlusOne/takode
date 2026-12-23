import type { BrowserIncomingMessage, ReplayableBrowserIncomingMessage } from "../session-types.js";
import { sendObservedBrowserPayload } from "./browser-connection-diagnostics.js";
import {
  shouldDeliverBrowserEventToSocket,
  type BrowserConversationWindowSocketData,
} from "./browser-conversation-window-policy.js";
import { isHistoryBackedEvent } from "./replay-buffer-policy.js";

/**
 * Live events kept back from a browser while its subscribe is being sent in several steps.
 *
 * A subscribe of a big leader lets other work run between its large messages. An event that reached
 * the browser in between would arrive ahead of the events it missed, and browsers skip a replayed
 * event older than one they have seen. So the socket's live events wait until the replay is out.
 */
export interface SubscribeHoldSocketData {
  heldLiveEvents?: HeldEvent[];
}

type SequencedMessage = BrowserIncomingMessage & { seq?: number };

interface HeldEvent {
  message: SequencedMessage;
  json: string;
}

/** Keeps this socket's live events back until `releaseLiveEvents`. */
export function holdLiveEvents(data: SubscribeHoldSocketData): void {
  data.heldLiveEvents ??= [];
}

/** Whether the event was kept back, to be sent when the subscribe is through. */
export function keptBack(data: SubscribeHoldSocketData, message: SequencedMessage, json: string): boolean {
  data.heldLiveEvents?.push({ message, json });
  return data.heldLiveEvents !== undefined;
}

/**
 * Sends the events kept back, except those the browser has by now: up to `throughSeq`, the replay held
 * `replayed` and the conversation it was sent holds what is saved in the history.
 */
export function releaseLiveEvents(
  session: Parameters<typeof shouldDeliverBrowserEventToSocket>[0],
  ws: Parameters<typeof sendObservedBrowserPayload>[0] & { data?: unknown },
  throughSeq: number,
  replayed: ReadonlyArray<{ seq: number }>,
): void {
  const data = (ws.data ??= {}) as SubscribeHoldSocketData & BrowserConversationWindowSocketData;
  const held = data.heldLiveEvents ?? [];
  delete data.heldLiveEvents;
  const replayedSeqs = new Set(replayed.map((event) => event.seq));
  for (const { message, json } of held) {
    const seq = message.seq ?? Number.POSITIVE_INFINITY;
    const covered = seq <= throughSeq;
    if (replayedSeqs.has(seq)) continue;
    // A side view's conversation is sent on its own, perhaps before this event was saved.
    const { conversationView } = data;
    const saved = covered && isHistoryBackedEvent(message as ReplayableBrowserIncomingMessage);
    if (saved && shouldDeliverBrowserEventToSocket(session, message, { conversationView })) continue;
    if (!shouldDeliverBrowserEventToSocket(session, message, data)) continue;
    // Without its number the browser takes an event older than the replay it just got.
    sendObservedBrowserPayload(ws, covered ? JSON.stringify({ ...message, seq: undefined }) : json, message.type);
  }
}
