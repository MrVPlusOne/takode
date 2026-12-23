import type { BrowserIncomingMessage } from "../session-types.js";
import { readMessageForProjections } from "../../shared/leader-projection.js";
import { extendThreadHistoryIndex } from "../../shared/thread-history-index.js";
import { readMainAhead } from "../../shared/thread-window.js";
import { isRootAgentHistoryMessage } from "../root-agent-feed-message.js";
import { measureHistoryEntries } from "../session-payload-metrics.js";

/** A history of more messages than this is read in steps the first time; a shorter one takes no time. */
export const LONG_HISTORY = 2_000;

/** How long one step may hold the server before other work gets its turn. */
const STEP_MS = 15;
const ROWS_PER_CHECK = 100;

/** Splits work that would hold the server for long: `if (steps.due) await steps.pause()` between its parts. */
export class WorkSteps {
  private startedAt = performance.now();

  /** Whether the work has gone on long enough to let other work run. Short work never waits. */
  get due(): boolean {
    return performance.now() - this.startedAt >= STEP_MS;
  }

  async pause(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 0));
    this.startedAt = performance.now();
  }
}

const reads = new WeakMap<object, Promise<void>>();

/**
 * Reads a history for the first time since the server started, in short steps.
 *
 * Opening a leader works out facts about every message (its threads, its size) and keeps them, so
 * later openings read only what is new. The first one read all of a 58,000-message leader in one go,
 * which held the server for well over a second right after each restart, when everyone reconnects.
 */
export function readHistoryInSteps(history: readonly BrowserIncomingMessage[], steps: WorkSteps): Promise<void> {
  let read = reads.get(history);
  if (!read) reads.set(history, (read = readInSteps(history, steps)));
  return read;
}

async function readInSteps(history: readonly BrowserIncomingMessage[], steps: WorkSteps): Promise<void> {
  const passes: Array<(from: number, to: number) => void> = [
    (from, to) => {
      for (let index = from; index < to; index++) readMessageForProjections(history[index]!);
    },
    (from, to) => measureHistoryEntries(history, from, to),
    (_from, to) => void extendThreadHistoryIndex(history, isRootAgentHistoryMessage, to),
    (_from, to) => readMainAhead(history, isRootAgentHistoryMessage, to),
  ];
  for (const pass of passes) {
    for (let from = 0; from < history.length; from += ROWS_PER_CHECK) {
      pass(from, Math.min(history.length, from + ROWS_PER_CHECK));
      if (steps.due) await steps.pause();
    }
  }
}
