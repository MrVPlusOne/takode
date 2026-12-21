/**
 * Events held in a leader's herd inbox instead of waking it. They ride along when a
 * real event for the same thread is delivered, because each thread's batch is its
 * own leader turn.
 *
 * - A worker turn that ended with an accepted quiet marker is held until such an
 *   event, merged into one entry per worker. So is a `host_online` with nothing to
 *   resume (not merged). These carry nothing to act on, so a restart may drop them.
 * - A worker's question is held while the turn that asked it is still running, for at
 *   most `QUESTION_FOLD_MS`, so the question and that turn's end reach the leader
 *   together instead of as two wakes.
 */
import type { BoardRow, TakodeEvent } from "./session-types.js";
import type { ThreadRouteMetadata } from "./thread-routing-metadata.js";
import { routeKey } from "./thread-routing-metadata.js";

type TurnEndEvent = Extract<TakodeEvent, { event: "turn_end" }>;

/**
 * The longest a worker's question waits for the end of the turn that asked it. In replayed leader
 * histories most turns ended within 20 seconds of their question; waiting longer folded few more.
 */
export const QUESTION_FOLD_MS = 30_000;

export function isHeldQuietTurn(event: TakodeEvent): boolean {
  return event.event === "turn_end" && !!event.data.quiet;
}

/** Any event held instead of waking the leader: a quiet turn, or a host back with nothing to resume. */
export function isHeldQuietEvent(event: TakodeEvent): boolean {
  return isHeldQuietTurn(event) || (event.event === "host_online" && !!event.data.quiet);
}

/** An inbox entry that does not wake the leader now: held quiet, or held until a time. */
export function isHeldEntry(entry: { event: TakodeEvent; holdUntil?: number }): boolean {
  return entry.holdUntil !== undefined || isHeldQuietEvent(entry.event);
}

/**
 * Until when a new event waits before it may wake the leader by itself, or undefined
 * when it wakes it now: a worker's question asked while `askerIsGenerating`, that is,
 * while the worker is still in the turn that asked it.
 */
export function initialHoldUntil(event: TakodeEvent, askerIsGenerating: boolean): number | undefined {
  if (event.event === "notification_needs_input" && askerIsGenerating) return event.ts + QUESTION_FOLD_MS;
  return undefined;
}

/**
 * A quiet turn may not hide a Journey change: the leader must see a worker's
 * phase transition. Any update to the worker's board row during the turn counts.
 */
export function overrideQuietForBoardChange(event: TakodeEvent, board: Map<string, BoardRow> | undefined): TakodeEvent {
  if (event.event !== "turn_end" || !event.data.quiet || !board) return event;
  const turnStartedAt = event.ts - event.data.duration_ms;
  for (const row of board.values()) {
    if (row.worker !== event.sessionId || row.updatedAt < turnStartedAt) continue;
    const { quiet: _quiet, ...data } = event.data;
    return { ...event, data: { ...data, quiet_ignored: "the quest's board row changed" } };
  }
  return event;
}

/** Fold an earlier held quiet turn from the same worker into the new one. */
export function mergeHeldQuietTurn(previous: TakodeEvent, next: TakodeEvent): TakodeEvent {
  if (previous.event !== "turn_end" || next.event !== "turn_end" || !previous.data.quiet || !next.data.quiet)
    return next;
  const count = (previous.data.quiet.count ?? 1) + (next.data.quiet.count ?? 1);
  return { ...next, data: { ...next.data, quiet: { summary: next.data.quiet.summary, count } } };
}

/**
 * Keep held entries only where a waking entry shares their thread, so they
 * never start a delivery (and a leader turn) of their own.
 */
export function withRideAlongQuietEntries<
  T extends { event: TakodeEvent; threadRoute: ThreadRouteMetadata; holdUntil?: number },
>(entries: T[]): T[] {
  const wakingRoutes = new Set(
    entries.filter((entry) => !isHeldEntry(entry)).map((entry) => routeKey(entry.threadRoute)),
  );
  return entries.filter((entry) => !isHeldEntry(entry) || wakingRoutes.has(routeKey(entry.threadRoute)));
}

/** One line per worker; the turn's activity is left out because the worker said it holds nothing for the leader. */
export function formatHeldQuietTurn(event: TurnEndEvent, label: string, ageSuffix: string): string {
  const count = event.data.quiet?.count ?? 1;
  const countText = count > 1 ? `${count} quiet turns, latest: ` : "";
  return `${label} | turn_end | quiet | ${countText}${event.data.quiet?.summary ?? ""}${ageSuffix}`;
}
