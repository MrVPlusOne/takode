/**
 * What is on screen right now, by key: something reports itself here, so another place that says
 * the same can step back while it shows.
 */
import { useEffect, useSyncExternalStore, type RefObject } from "react";

const THRESHOLDS = Array.from({ length: 21 }, (_, step) => step / 20);

/** How many of each show at once: a side view can repeat the conversation's. */
const showing = new Map<string, number>();
const listeners = new Set<() => void>();

function add(key: string, delta: number) {
  showing.set(key, (showing.get(key) ?? 0) + delta);
  for (const listener of listeners) listener();
}

/** Reports whether at least `minPx` of the element's height is on screen; a null `key` reports nothing. */
export function useReportInView(element: RefObject<HTMLElement | null>, key: string | null, minPx: number): void {
  useEffect(() => {
    const node = element.current;
    if (!key || !node || typeof IntersectionObserver === "undefined") return;
    let shown = false;
    const report = (next: boolean) => {
      if (next === shown) return;
      shown = next;
      add(key, next ? 1 : -1);
    };
    const observer = new IntersectionObserver(
      (entries) => report((entries.at(-1)?.intersectionRect.height ?? 0) >= minPx),
      { threshold: THRESHOLDS },
    );
    observer.observe(node);
    return () => {
      observer.disconnect();
      report(false);
    };
  }, [element, key, minPx]);
}

export function isInView(key: string): boolean {
  return (showing.get(key) ?? 0) > 0;
}

export function useInView(key: string): boolean {
  return useSyncExternalStore(subscribeInView, () => isInView(key));
}

export function subscribeInView(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
