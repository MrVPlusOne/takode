import type { SessionTimer } from "../types.js";
import { formatTimerSpan, timerConditionLabel } from "../../shared/timer-events.js";
import { timeAgo } from "../utils/quest-helpers.js";
import { useRememberedFold } from "../utils/remembered-folds.js";

/** Lines of a check's output shown under it; the full output stays in the wake message. */
const SHOWN_OUTPUT_LINES = 6;

/**
 * What a timer waits for besides a time, in plain words: the steps of its
 * events, done and missing, or its check and how that last went. Shows nothing
 * for a plain timer.
 */
export function TimerWaitDetails({ timer }: { timer: SessionTimer }) {
  if (!timer.waitsFor && !timer.check) return null;
  return (
    <div className="space-y-1 pt-0.5" data-testid="timer-wait">
      {timer.waitsFor?.flatMap((condition, index) =>
        condition.steps.map((step) => (
          <p key={`${index}-${step.text}`} className="flex items-baseline gap-2 text-[12px] text-cc-fg/85">
            <span
              aria-hidden="true"
              className={`h-2 w-2 shrink-0 rounded-full ${step.done ? "bg-emerald-500" : "border border-cc-muted"}`}
            />
            <span className="min-w-0 break-words">{step.done ? step.text : `Waiting for ${step.text}`}</span>
          </p>
        )),
      )}
      {timer.check && <CheckDetails timer={timer} check={timer.check} />}
      {timer.reminder && (
        <p className="text-[11px] text-cc-muted">
          Reminds the session in {formatMinutesLeft(timer.reminder.at)} if nothing has happened
        </p>
      )}
    </div>
  );
}

/** Time left in whole minutes, so the line does not tick every second. */
function formatMinutesLeft(at: number): string {
  return formatTimerSpan(Math.max(1, Math.ceil((at - Date.now()) / 60_000)) * 60_000);
}

/** How a check last went; its command and output, which only matter when it looks wrong, open on request. */
function CheckDetails({ timer, check }: { timer: SessionTimer; check: NonNullable<SessionTimer["check"]> }) {
  const [folded, toggle] = useRememberedFold("timers:check", true);
  const last = check.lastResult;
  const outcome = !last
    ? "Not checked yet."
    : last.error
      ? `Could not check ${timeAgo(last.at)} (${last.error}).`
      : last.exitCode === 0
        ? `Passed ${timeAgo(last.at)}.`
        : `Not yet, checked ${timeAgo(last.at)}.`;
  const output = last?.output.trim().split(/\r?\n/).slice(-SHOWN_OUTPUT_LINES).join("\n");
  return (
    <div className="space-y-1 text-[11px] text-cc-muted">
      <p className="break-words">
        Takode checks this on {check.host} every {timer.originalSpec} without waking the session. {outcome}{" "}
        <button
          type="button"
          onClick={toggle}
          data-testid="timer-check-toggle"
          aria-expanded={!folded}
          title={folded ? "Show the command it runs and its latest output" : "Hide the command and its output"}
          className="underline underline-offset-2 hover:text-cc-fg transition-colors cursor-pointer"
        >
          {folded ? "Show check" : "Hide check"}
        </button>
      </p>
      {!folded && (
        <>
          <code className="block break-words font-mono-code text-cc-fg/80">{check.command}</code>
          <pre className="max-h-24 overflow-auto whitespace-pre-wrap break-words rounded-md bg-cc-bg/60 px-2 py-1 font-mono-code text-cc-fg/70">
            {output || "No output"}
          </pre>
        </>
      )}
    </div>
  );
}

/** The countdown of a timer with a check. It names the check, since a bare countdown reads as the session's next wake. */
export function nextCheckLabel(nextFireAt: number, timeLeft: string): string {
  return nextFireAt <= Date.now() ? "checking now" : `next check in ${timeLeft}`;
}

/** What a waiting timer waits for in a few words, for a small chip; null for a plain timer. */
export function timerWaitLabel(timer: SessionTimer): string | null {
  if (timer.check) return timer.title;
  if (!timer.waitsFor) return null;
  const missing = timer.waitsFor.filter(({ steps }) => steps.some((step) => !step.done));
  return missing.map(timerConditionLabel).join(", ");
}

/** When an event wait began, e.g. "since 7:05 PM", with the date once that is not today. */
export function formatWaitingSince(createdAt: number): string {
  const date = new Date(createdAt);
  const time = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const today = date.toDateString() === new Date(Date.now()).toDateString();
  return `since ${today ? "" : `${date.toLocaleDateString([], { month: "short", day: "numeric" })}, `}${time}`;
}
