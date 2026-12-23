/**
 * Rings the user's phone for new questions, by the rule in `phone-ring-rule.ts`.
 *
 * A question asked of the user starts out `ringDue`. It rings once, when the rule allows it and it is
 * still open and unseen; everything due then rings together ("3 questions waiting for you"), so
 * leaving Takode with several unseen ones is one ring. Seeing it, answering, muting or snoozing it, or
 * putting it in Later ends `ringDue` without a ring. The flag is saved with the question, so a restart
 * neither repeats a ring nor loses one held for hours. What the user leaves unanswered after that is
 * for the follow-up reminders (`needs-input-reminders.ts`). In quiet mode (`quiet-mode.ts`) nothing
 * rings; what is still due rings together once it ends. Other phone alerts that waited ring with them
 * as one: whichever of the two rings first takes the other's along (`PushoverNotifier.ringTogether`).
 */

import { phoneMayRingAt, type RingFacts } from "./phone-ring-rule.js";
import type { QuestionAlert } from "./pushover.js";
import { maySound } from "./quiet-mode.js";

export interface RingingQuestion extends QuestionAlert {
  askedAt: number;
}

export interface QuestionRingsDeps {
  /** Open questions waiting for the user that have neither rung nor been seen. */
  dueQuestions: () => RingingQuestion[];
  facts: () => RingFacts;
  /** How long a question waits before it may ring, so a quick answer never rings (Phone Alert Rules > Delay). */
  delayMs: () => number;
  /** Whether questions ring the phone at all (Phone Alert Rules > Needs user input). */
  isEnabled: () => boolean;
  send: (questions: RingingQuestion[]) => void;
  /** Records that these rang. */
  markRung: (questions: RingingQuestion[]) => void;
  now?: () => number;
}

const CHECK_INTERVAL_MS = 15_000;
/** Questions coming one after another while the user is away ring at most this often. */
const RING_GAP_MS = 2 * 60_000;

export class QuestionRings {
  private readonly now: () => number;
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastRingAt = -Infinity;

  constructor(private readonly deps: QuestionRingsDeps) {
    this.now = deps.now ?? Date.now;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      try {
        this.check();
      } catch (error) {
        console.error("[question-rings] Check failed:", error);
      }
    }, CHECK_INTERVAL_MS);
    this.timer.unref?.();
  }

  destroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Rings for everything due, if the phone may ring now. Returns how many questions rang. */
  check(): number {
    const due = this.takeDue();
    if (due.length > 0) this.deps.send(due);
    return due.length;
  }

  /** The questions that may ring now, oldest first, recorded as rung: the caller rings for them. */
  takeDue(): RingingQuestion[] {
    if (!this.deps.isEnabled() || !maySound()) return [];
    const now = this.now();
    if (now - this.lastRingAt < RING_GAP_MS) return [];
    const due = this.deps.dueQuestions().filter((question) => now - question.askedAt >= this.deps.delayMs());
    if (due.length === 0 || phoneMayRingAt(this.deps.facts(), now) > now) return [];
    this.lastRingAt = now;
    this.deps.markRung(due);
    return due.sort((a, b) => a.askedAt - b.askedAt);
  }
}
