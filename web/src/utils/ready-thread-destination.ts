import { useEffect, useState } from "react";
import { useStore } from "../store.js";
import { sendToSession } from "../ws.js";
import { latestThreadWindowRequest } from "./latest-thread-window-request.js";
import { hydrateQuestDetail } from "./quest-detail-hydration.js";
import { isQuestThreadKey } from "../../shared/thread-routing.js";

/** How long a view waits for a merged conversation's messages before switching anyway. */
const DESTINATION_WAIT_MS = 4_000;

/**
 * The conversation a thread became (`destination`: the quest it was handed off to, or the thread
 * it was joined onto), once the browser holds that conversation's messages, else null. A view
 * showing the thread switches to the destination when this returns it, so the switch shows the
 * merged conversation at once instead of a loading page: the thread's own messages stay on screen
 * meanwhile. A quest's thread opens with the quest's card, so its record is awaited too, or the card
 * would push the messages down a moment later. It asks the server for what is missing, and gives up
 * waiting after a few seconds so a lost answer can't keep the view on the old thread.
 */
export function useReadyThreadDestination(leaderId: string, destination: string | null | undefined): string | null {
  const key = destination?.toLowerCase() ?? "";
  const hasWindow = useStore((state) => !!key && !!state.threadWindows.get(leaderId)?.get(key));
  const hasRecord = useStore(
    (state) => !isQuestThreadKey(key) || state.questDetails.has(key) || state.quests.some((q) => q.questId === key),
  );
  /** The quest whose record was answered for, found or not: without one, its thread only lacks the card. */
  const [recordAnswered, setRecordAnswered] = useState<string | null>(null);
  const [waitedFor, setWaitedFor] = useState<string | null>(null);
  const ready = hasWindow && (hasRecord || recordAnswered === key);
  useEffect(() => {
    if (key && !hasWindow) sendToSession(leaderId, latestThreadWindowRequest(leaderId, key, false));
  }, [key, leaderId, hasWindow]);
  useEffect(() => {
    if (!key || hasRecord) return;
    let current = true;
    hydrateQuestDetail(key)
      .catch((error: unknown) => console.warn(`[threads] Could not load ${key}:`, error))
      .finally(() => current && setRecordAnswered(key));
    return () => {
      current = false;
    };
  }, [key, hasRecord]);
  useEffect(() => {
    if (!key || ready) return;
    const timer = setTimeout(() => setWaitedFor(key), DESTINATION_WAIT_MS);
    return () => clearTimeout(timer);
  }, [key, ready]);
  return key && (ready || waitedFor === key) ? key : null;
}
