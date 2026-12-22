/**
 * Which open questions have their card on screen. A question's card reports itself here, so another
 * place that stands in for the question (the message box's top line) steps back while it can be read.
 */
import { useEffect, useMemo, useState, useSyncExternalStore, type RefObject } from "react";

/** Less of a card than this on screen shows an edge, not the question. */
const SHOWING_PX = 40;
const CARD_GONE_MS = 300;
const THRESHOLDS = Array.from({ length: 21 }, (_, step) => step / 20);

/** How many cards of each question show at once: a side view can repeat the conversation's. */
const showing = new Map<string, number>();
const listeners = new Set<() => void>();

function add(key: string, delta: number) {
  showing.set(key, (showing.get(key) ?? 0) + delta);
  for (const listener of listeners) listener();
}

/** Reports whether `card`, the card of an open question, is on screen; a null `key` reports nothing. */
export function useReportQuestionInView(card: RefObject<HTMLElement | null>, key: string | null): void {
  useEffect(() => {
    const node = card.current;
    if (!key || !node || typeof IntersectionObserver === "undefined") return;
    let shown = false;
    const report = (next: boolean) => {
      if (next === shown) return;
      shown = next;
      add(key, next ? 1 : -1);
    };
    const observer = new IntersectionObserver(
      (entries) => report((entries.at(-1)?.intersectionRect.height ?? 0) >= SHOWING_PX),
      { threshold: THRESHOLDS },
    );
    observer.observe(node);
    return () => {
      observer.disconnect();
      report(false);
    };
  }, [card, key]);
}

/**
 * The questions whose card is off screen, by ID. A card has to be gone for CARD_GONE_MS first, so
 * scrolling past one shows nothing; one that comes back counts at once.
 */
export function useQuestionsOffScreen(sessionId: string, questions: readonly { id: string }[]): ReadonlySet<string> {
  const ids = questions.map((question) => question.id);
  // Joined, so the same questions in view stay the same snapshot.
  const goneNow = useSyncExternalStore(subscribe, () =>
    ids.filter((id) => (showing.get(questionInViewKey(sessionId, id)) ?? 0) === 0).join(" "),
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

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
