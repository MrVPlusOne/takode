/** Longer than any list takes on a slow phone connection; without a limit a dead one can hold a request for minutes. */
const REQUEST_TIMEOUT_MS = 20_000;

const waiting = new Set<AbortController>();

/**
 * Runs a repeated read of the server's state that must never hang. It fails when it takes too long, and
 * at once when the page comes back from the background or its connection turned out dead: a phone drops
 * what a request was sent over while the page is away, and does not always say so. The caller reads again.
 */
export function liveRequest<T>(read: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const { signal } = controller;
  waiting.add(controller);
  const timer = setTimeout(() => controller.abort(new Error("The server did not answer in time")), REQUEST_TIMEOUT_MS);
  const aborted = new Promise<never>((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
  return Promise.race([read(signal), aborted]).finally(() => {
    clearTimeout(timer);
    waiting.delete(controller);
  });
}

/** Fails every live request still waiting, for its caller to send again. */
export function dropLiveRequests(): void {
  for (const controller of waiting) controller.abort(new Error("Its connection is gone"));
}

if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "hidden") dropLiveRequests();
  });
}
