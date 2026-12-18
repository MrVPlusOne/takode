/** What an upload carries: numbered events, so a retried or overlapping upload is harmless. */
interface NumberedBatch {
  events: Array<{ seq: number }>;
}

/**
 * Uploads numbered batches, retrying unacknowledged events while this recording stays open. Used by
 * the input trace and the UI log, each with its own endpoint.
 */
export class NumberedUpload<Batch extends NumberedBatch = import("../../shared/input-trace.js").InputTraceBatch> {
  private savedThrough = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inFlight = 0;
  private stopped = false;

  constructor(
    private readonly batch: (after: number) => Batch,
    private readonly status: (result: { at: number; error?: string }) => void,
    private readonly options: { url: string; label: string; delayMs: number; onSent?: (bytes: number) => void } = {
      url: "/api/diagnostics/input-trace/batches",
      label: "input trace",
      delayMs: 1000,
    },
  ) {}

  schedule(): void {
    if (!this.stopped && !this.timer) this.timer = setTimeout(() => this.flush(), this.options.delayMs);
  }

  /** pagehide may overlap a normal request; sequence numbers make duplicate delivery harmless. */
  flush(keepalive = false): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.stopped || (this.inFlight && !keepalive)) return;
    const batch = this.batch(this.savedThrough);
    if (!batch.events.length) return;
    this.inFlight += 1;
    const body = JSON.stringify(batch);
    void fetch(this.options.url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      keepalive,
    })
      .then((response) => {
        if (!response.ok) throw new Error(`Could not save ${this.options.label} (${response.status})`);
        this.savedThrough = Math.max(this.savedThrough, batch.events[batch.events.length - 1].seq);
        this.options.onSent?.(body.length);
        if (!this.stopped) this.status({ at: Date.now() });
      })
      .catch((error: unknown) => {
        if (!this.stopped) {
          console.warn(`[${this.options.label}] Automatic save failed; retrying:`, error);
          this.status({ at: Date.now(), error: error instanceof Error ? error.message : String(error) });
        }
      })
      .finally(() => {
        this.inFlight -= 1;
        if (this.batch(this.savedThrough).events.length) this.schedule();
      });
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
