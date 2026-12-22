/** Quiet mode: while on, Takode makes no notification sound on any device (`server/quiet-mode.ts`). */
export interface QuietModeState {
  since: number;
  /** When it ends by itself; absent: until someone turns it off. */
  until?: number;
  /** Who turned it on: the user in the UI, an agent they asked, or an absence they announced. */
  by: QuietModeSource;
}

export type QuietModeSource = "user" | "agent" | "away";

/** What browsers and agents read (`GET /api/quiet`). */
export interface QuietModeView {
  quiet: QuietModeState | null;
  /** The next time the user is usually back, from their habits; null when unknown. */
  usualReturnAt: number | null;
}

/** The longest quiet mode with an end time: two weeks, like an announced absence. */
export const MAX_QUIET_MS = 14 * 24 * 3_600_000;

/** Whether quiet mode is on at `now`: a state past its end no longer counts, whoever still holds it. */
export function isQuietAt(state: QuietModeState | null | undefined, now: number): state is QuietModeState {
  return !!state && (state.until === undefined || now < state.until);
}
