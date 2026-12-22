/**
 * Which open questions have their card on screen. A question's card reports itself here, so another
 * place that stands in for the question (the message box's top line) steps back while it can be read.
 */
import { useEffect, useMemo, useState, useSyncExternalStore, type RefObject } from "react";
import { isInView, subscribeInView, useReportInView } from "./in-view.js";

/** Less of a card than this on screen shows an edge, not the question. */
const SHOWING_PX = 40;
const CARD_GONE_MS = 300;

/** Reports whether `card`, the card of an open question, is on screen; a null `key` reports nothing. */
export function useReportQuestionInView(card: RefObject<HTMLElement | null>, key: string | null): void {
  useReportInView(card, key, SHOWING_PX);
}

/**
 * The questions whose card is off screen, by ID. A card has to be gone for CARD_GONE_MS first, so
 * scrolling past one shows nothing; one that comes back counts at once.
 */
export function useQuestionsOffScreen(sessionId: string, questions: readonly { id: string }[]): ReadonlySet<string> {
  const ids = questions.map((question) => question.id);
  // Joined, so the same questions in view stay the same snapshot.
  const goneNow = useSyncExternalStore(subscribeInView, () =>
    ids.filter((id) => !isInView(questionInViewKey(sessionId, id))).join(" "),
  );
  const [settled, setSettled] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setSettled(goneNow), CARD_GONE_MS);
    return () => clearTimeout(timer);
  }, [goneNow]);
  return useMemo(() => {
    const before = new Set(settled.split(" "));
    return new Set(goneNow.split(" ").filter((id) => id && before.has(id)));
  }, [goneNow, settled]);
}

export function questionInViewKey(sessionId: string, notificationId: string): string {
  return `${sessionId}:${notificationId}`;
}
