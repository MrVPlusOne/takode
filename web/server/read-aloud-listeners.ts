/**
 * How long a read goes on without hearing from its browser, which says every
 * READ_ALOUD_LISTENING_INTERVAL_MS that it still wants it. Background tabs run timers once a minute,
 * so a missed one or two must not end a read the listener only paused.
 */
export const LISTENER_GONE_MS = 150_000;
/** A stop can overtake the request it is about: it is remembered this long. */
const EARLY_STOP_KEPT_MS = 60_000;

/**
 * The reads being made for a listener, by the id their browser gave them. A closed connection alone
 * doesn't tell that the listener left: through a port forward the server noticed a closed player nine
 * minutes later (December 22, 2026), making paid audio all along. So the browser says when it stops a
 * read, and a read whose browser goes silent (a crashed tab, a lost connection) ends by itself.
 */
export class ReadAloudListeners {
  private readonly reads = new Map<string, { stop: (reason: string) => void; heard: () => void }>();
  private readonly earlyStops = new Set<string>();

  /** Starts watching a read; `signal` aborts when its listener stops it or is gone. Call `end` when it is made. */
  begin(readId: string): { signal: AbortSignal; end: () => void } {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const end = () => {
      clearTimeout(timer);
      this.reads.delete(readId);
    };
    const stop = (reason: string) => {
      end();
      controller.abort(new Error(reason));
    };
    const heard = () => {
      clearTimeout(timer);
      timer = setTimeout(() => stop("The browser listening is gone"), LISTENER_GONE_MS);
      timer.unref?.();
    };
    if (this.earlyStops.delete(readId)) {
      stop("Stopped by the listener");
    } else {
      this.reads.set(readId, { stop, heard });
      heard();
    }
    return { signal: controller.signal, end };
  }

  /** The browser still wants this read. */
  heard(readId: string): void {
    this.reads.get(readId)?.heard();
  }

  /** The listener stopped this read, or its page closed. */
  stop(readId: string): void {
    const read = this.reads.get(readId);
    if (read) return read.stop("Stopped by the listener");
    this.earlyStops.add(readId);
    setTimeout(() => this.earlyStops.delete(readId), EARLY_STOP_KEPT_MS).unref?.();
  }
}
