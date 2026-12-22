/**
 * How long the assistant order's labels take: one line per label the assistant saves, with when its item
 * arrived (a question asked, the result a thread's label covers), when the message asking for it
 * went to the assistant, and when the label was saved. Kept beside the other latency logs
 * (`~/.companion/perf/`) so label delays can be measured after real use; refs and times only.
 */

import { appendFile, mkdir, rename, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { LATENCY_LOG_DIR, LATENCY_LOG_MAX_BYTES } from "./latency-log.js";

export const ASSISTANT_LABEL_LOG_PATH = join(LATENCY_LOG_DIR, "assistant-labels.jsonl");

export interface LabelLatencyRecord {
  leaderId: string;
  /** The item: a question's `n-N` or a thread's ref. */
  ref: string;
  /** When the item arrived; null when unknown (a mark whose result is gone). */
  arrivedAt: number | null;
  /** When the assistant's message asking for it went; null when the item arrived after it. */
  sentAt: number | null;
  savedAt: number;
}

let pendingWrite: Promise<void> = Promise.resolve();

/** Appends the records; failures are logged, never thrown. */
export function recordLabelLatency(
  records: readonly LabelLatencyRecord[],
  path = ASSISTANT_LABEL_LOG_PATH,
): Promise<void> {
  if (!records.length) return pendingWrite;
  const text = records.map((record) => JSON.stringify(record)).join("\n") + "\n";
  pendingWrite = pendingWrite
    .then(async () => {
      await mkdir(dirname(path), { recursive: true });
      await appendFile(path, text);
      if ((await stat(path)).size > LATENCY_LOG_MAX_BYTES) await rename(path, `${path}.1`);
    })
    .catch((error) => console.error(`[assistant-label-latency] could not write ${path}:`, error));
  return pendingWrite;
}
