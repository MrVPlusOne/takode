import { useEffect, type RefObject } from "react";
import { api } from "../api.js";
import { THREAD_READ_DWELL_MS } from "./use-thread-read-on-screen.js";
import { conversationReadable, onConversationReadableChange } from "../scenic/scene-look.js";

/** Input that shows someone is at the screen. */
const PRESENT_EVENTS = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"] as const;

/** Questions already reported from this page, so a card that remounts reports once. */
const reported = new Set<string>();

/**
 * Tells the server the user has seen a question, so their phone doesn't ring for it once they leave
 * Takode (`server/phone-ring-rule.ts`): its card, or its line at the message box (`element`), was on screen for `THREAD_READ_DWELL_MS`
 * with the page visible and someone there. On a phone a visible page is enough, since it locks when
 * left alone; a computer's screen stays on without anyone, so it takes a move, key or scroll while the
 * card shows. `due` is whether the ring is still to come.
 */
export function useQuestionSeen(
  element: RefObject<HTMLElement | null>,
  { sessionId, notificationId, due }: { sessionId?: string; notificationId?: string; due: boolean },
): void {
  useEffect(() => {
    const node = element.current;
    if (!due || !sessionId || !notificationId || !node || typeof IntersectionObserver === "undefined") return;
    const key = `${sessionId}:${notificationId}`;
    if (reported.has(key)) return;
    const handheld = window.matchMedia?.("(pointer: coarse)").matches === true;
    let onScreen = false;
    let shownSince: number | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const report = () => {
      if (reported.has(key)) return;
      reported.add(key);
      stop();
      api.markQuestionSeen(sessionId, notificationId).catch((error: unknown) => {
        reported.delete(key);
        console.warn("[question-seen] Could not record that a question was seen:", error);
      });
    };
    const update = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      const showing = onScreen && conversationReadable();
      if (!showing) shownSince = null;
      else {
        shownSince ??= Date.now();
        if (handheld) timer = setTimeout(report, THREAD_READ_DWELL_MS);
      }
    };
    const onPresent = () => {
      if (shownSince !== null && Date.now() - shownSince >= THREAD_READ_DWELL_MS) report();
    };
    const observer = new IntersectionObserver(([entry]) => {
      onScreen = !!entry?.isIntersecting;
      update();
    });
    const unsubscribe = onConversationReadableChange(update);
    const stop = () => {
      observer.disconnect();
      unsubscribe();
      for (const name of PRESENT_EVENTS) document.removeEventListener(name, onPresent, true);
      if (timer) clearTimeout(timer);
    };
    observer.observe(node);
    for (const name of PRESENT_EVENTS) document.addEventListener(name, onPresent, { capture: true, passive: true });
    return stop;
  }, [due, element, notificationId, sessionId]);
}
