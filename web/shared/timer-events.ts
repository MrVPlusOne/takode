/**
 * Events a timer can wait for (`takode timer create --when`): things Takode
 * itself knows, so no check command has to be written for them. Shared by the
 * CLI, the server and the browser, so a wait reads the same everywhere.
 */

/** Each event, with what follows its colon in `--when`; null when it takes nothing. */
const EVENT_TARGETS = {
  /** What a quest landed is part of the running Takode server, whether or not the quest is finished. */
  live: "q-N",
  /** The next start of the Takode server, whatever it brings. */
  restart: null,
  /** A quest is done or cancelled. */
  done: "q-N",
  /** A session ended its turn and nothing will start its next one. */
  idle: "#N",
  /** A registered machine is connected. */
  online: "<machine>",
} as const;

export type TimerEventKind = keyof typeof EVENT_TARGETS;

/** The forms `--when` takes, for help and error messages. */
export const TIMER_EVENT_FORMS = Object.entries(EVENT_TARGETS)
  .map(([event, target]) => (target ? `${event}:${target}` : event))
  .join(", ");

/** One event a timer waits for. */
export interface TimerCondition {
  event: TimerEventKind;
  /** `q-12`, `#34` or a machine name; absent for `restart`. */
  target?: string;
}

/** One step of an awaited event: what happened (`done`), or what is still missing, worded to follow "Waiting for". */
export interface TimerWaitStep {
  text: string;
  done: boolean;
}

/** An awaited event and where it stands. It holds when all its steps are done. */
export interface TimerConditionState extends TimerCondition {
  steps: TimerWaitStep[];
}

/**
 * Parse `--when` values: events separated by commas, where a bare target
 * repeats the event before it (`live:q-1,q-2`). Throws with the accepted forms.
 */
export function parseTimerConditions(specs: readonly string[]): TimerCondition[] {
  const conditions = new Map<string, TimerCondition>();
  for (const spec of specs) {
    let previous: string | undefined;
    for (const part of spec.split(",").map((text) => text.trim())) {
      const colon = part.indexOf(":");
      const event: string = colon >= 0 ? part.slice(0, colon) : previous && !(part in EVENT_TARGETS) ? previous : part;
      const target = colon >= 0 ? part.slice(colon + 1) : event === part ? "" : part;
      const condition = toCondition(event, target.trim());
      if (!condition) throw new Error(`Unknown event "${part}". --when takes ${TIMER_EVENT_FORMS}`);
      conditions.set(timerConditionSpec(condition), condition);
      previous = event;
    }
  }
  if (conditions.size === 0) throw new Error(`--when takes ${TIMER_EVENT_FORMS}`);
  return [...conditions.values()];
}

function toCondition(event: string, target: string): TimerCondition | null {
  if (!Object.hasOwn(EVENT_TARGETS, event)) return null;
  const kind = event as TimerEventKind;
  switch (kind) {
    case "restart":
      return target ? null : { event: kind };
    case "live":
    case "done":
      return /^q-\d+$/i.test(target) ? { event: kind, target: target.toLowerCase() } : null;
    case "idle":
      return /^#?\d+$/.test(target) ? { event: kind, target: `#${target.replace("#", "")}` } : null;
    case "online":
      return target ? { event: kind, target } : null;
  }
}

/** The condition as `--when` takes it, e.g. `live:q-12`. */
export function timerConditionSpec({ event, target }: TimerCondition): string {
  return target ? `${event}:${target}` : event;
}

/** A few words for a small chip, e.g. "q-12 live". */
export function timerConditionLabel({ event, target }: TimerCondition): string {
  return target ? `${target} ${event}` : "next restart";
}

/** The steps still missing, worded to follow "Waiting for", e.g. "q-12 to land, then your next Restart Server". */
export function describeMissingSteps(conditions: readonly TimerConditionState[]): string {
  return conditions
    .map(({ steps }) =>
      steps
        .filter((step) => !step.done)
        .map((step) => step.text)
        .join(", then "),
    )
    .filter(Boolean)
    .join("; ");
}

/** What has happened so far, e.g. "q-12 landed; Takode restarted". */
export function describeDoneSteps(conditions: readonly TimerConditionState[]): string {
  return conditions.flatMap(({ steps }) => steps.filter((step) => step.done).map((step) => step.text)).join("; ");
}

/** A length of time as people write it, e.g. "45s", "6h", "1h 40m", "2d". */
export function formatTimerSpan(ms: number): string {
  const units = [
    ["d", 86_400_000],
    ["h", 3_600_000],
    ["m", 60_000],
    ["s", 1_000],
  ] as const;
  const first = units.findIndex(([, size]) => ms >= size);
  if (first < 0) return "0s";
  const [unit, size] = units[first]!;
  const next = units[first + 1];
  const rest = next ? Math.floor((ms % size) / next[1]) : 0;
  return `${Math.floor(ms / size)}${unit}${rest > 0 ? ` ${rest}${next![0]}` : ""}`;
}

/** For listing timers: waits on events first, then by the time each acts next. */
export function compareTimersForDisplay(
  a: { nextFireAt: number | null; createdAt?: number },
  b: { nextFireAt: number | null; createdAt?: number },
): number {
  if (a.nextFireAt === null && b.nextFireAt === null) return (a.createdAt ?? 0) - (b.createdAt ?? 0);
  if (a.nextFireAt === null) return -1;
  if (b.nextFireAt === null) return 1;
  return a.nextFireAt - b.nextFireAt;
}
