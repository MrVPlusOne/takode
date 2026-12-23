/** Why an image cannot be shown. `missing` only when the server says its file isn't there. */
export interface ImageProblem {
  missing: boolean;
  /** What went wrong, for the reader. */
  reason: string;
}

export interface ImageRecovery {
  /**
   * Call after the image failed to load: resolves to null once it is worth loading again, or to the
   * problem when it is not. Rejects when `signal` aborts.
   */
  untilLoadable(signal: AbortSignal): Promise<ImageProblem | null>;
}

/** The reason given when nothing more is known: the server serves it, or can't be asked. */
export const CANNOT_DISPLAY = "the browser cannot display it";

/** Waits between tries; the last one repeats while the server cannot be reached. */
const RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 15_000];
/** An image the server serves but the browser cannot show, or one the server fails on, is given up after this many. */
const MAX_BROKEN_LOADS = 2;
const MAX_SERVER_FAILURES = RETRY_DELAYS_MS.length;
const ASK_TIMEOUT_MS = 15_000;

/**
 * Decides what to do about one image that failed to load. An image element reports only that it
 * failed, so this asks the server for the same URL: a moment without connection, a busy server or an
 * offline machine passes, and the image is worth loading again after it, while a file that isn't
 * there stays missing. Only this server's images can be asked about; any other failure is final.
 */
export function createImageRecovery(src: string): ImageRecovery {
  let tries = 0;
  let serverFailures = 0;
  let brokenLoads = 0;
  return {
    async untilLoadable(signal) {
      if (!isSameOriginHttp(src)) return { missing: false, reason: CANNOT_DISPLAY };
      for (;;) {
        const answer = await askServer(src, signal);
        if (answer.kind === "served") {
          brokenLoads += 1;
          return brokenLoads > MAX_BROKEN_LOADS ? { missing: false, reason: CANNOT_DISPLAY } : null;
        }
        if (answer.kind === "refused") return answer.problem;
        if (answer.kind === "failing") {
          serverFailures += 1;
          if (serverFailures > MAX_SERVER_FAILURES) return { missing: false, reason: answer.reason };
        }
        await wait(RETRY_DELAYS_MS[Math.min(tries, RETRY_DELAYS_MS.length - 1)]!, signal);
        tries += 1;
      }
    },
  };
}

export function isSameOriginHttp(src: string): boolean {
  if (!src) return false;
  try {
    const url = new URL(src, window.location.href);
    return (url.protocol === "http:" || url.protocol === "https:") && url.origin === window.location.origin;
  } catch {
    return false;
  }
}

type ServerAnswer =
  | { kind: "served" }
  | { kind: "unreachable" }
  | { kind: "failing"; reason: string }
  | { kind: "refused"; problem: ImageProblem };

async function askServer(src: string, signal: AbortSignal): Promise<ServerAnswer> {
  const orTimeout = AbortSignal.any([signal, AbortSignal.timeout(ASK_TIMEOUT_MS)]);
  let response: Response;
  try {
    response = await fetch(src, { signal: orTimeout });
  } catch {
    signal.throwIfAborted();
    return { kind: "unreachable" };
  }
  // 202: the server is still making the picture.
  if (response.ok && response.status !== 202) {
    void response.body?.cancel().catch(() => {});
    return { kind: "served" };
  }
  const error = await errorText(response);
  signal.throwIfAborted();
  // Takode says what went wrong; a gateway error without that comes from a proxy that can't reach it.
  if (!error && response.status >= 502 && response.status <= 504) return { kind: "unreachable" };
  const reason = error ?? `the server answered ${response.status}`;
  const passing =
    response.status === 202 || response.status === 408 || response.status === 429 || response.status >= 500;
  return passing
    ? { kind: "failing", reason }
    : { kind: "refused", problem: { missing: response.status === 404, reason } };
}

async function errorText(response: Response): Promise<string | null> {
  const body: unknown = await response.json().catch(() => null);
  const error = body && typeof body === "object" ? (body as { error?: unknown }).error : undefined;
  return typeof error === "string" && error ? error : null;
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal.addEventListener("abort", abort, { once: true });
  });
}
