/**
 * When Takode may ring the user's phone: the one place that decides it.
 *
 * The rule, as the user would say it: **my phone rings for a question I haven't seen, when I'm not in
 * Takode.** It asks nothing about whether work is stopped: neither agents nor the user can tell that
 * reliably, and a wrong guess would leave stopped work waiting without a sound.
 *
 * - **In Takode** is something the user did: a tap, key press, scroll or message on any device in the
 *   last `AWAY_AFTER_MS`, or Takode on a phone's screen now. While they are, nothing rings: the app
 *   itself shows and sounds it. What is still open and unseen when they leave rings then.
 * - Reminders at a time they chose never come here: they ring at that time.
 * - Nights are quiet mode's job (`quiet-mode.ts`), not a second setting here: while it is on, nothing
 *   sounds anywhere, whatever this says.
 *
 * Questions ring through `question-rings.ts`, every other alert through `pushover.ts`.
 */

/** This long after the user's last tap, key press or message, they are no longer in Takode. */
export const AWAY_AFTER_MS = 5 * 60_000;
/** How soon to look again while a phone shows Takode: nothing says when it stops. */
const VIEWING_RECHECK_MS = 60_000;

export interface RingFacts {
  /** The user's latest tap, key press or message on any device; null when none is known. */
  lastActiveAt: number | null;
  /** A phone or tablet shows Takode right now. */
  viewing: boolean;
}

/**
 * The earliest moment the phone may ring, `now` when it may ring now. Ask again then: the user may be
 * back in Takode.
 */
export function phoneMayRingAt(facts: RingFacts, now: number): number {
  if (facts.viewing) return now + VIEWING_RECHECK_MS;
  const leftAt = facts.lastActiveAt === null ? now : facts.lastActiveAt + AWAY_AFTER_MS;
  return Math.max(now, leftAt);
}
