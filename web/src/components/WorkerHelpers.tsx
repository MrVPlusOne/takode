import { createContext, useContext, useEffect, useRef, useState } from "react";
import { useNow } from "../hooks/useNow.js";
import { api } from "../api.js";
import { formatQuestJourneyDuration } from "../../shared/quest-journey.js";
import type { SessionHelper } from "../../shared/session-helpers.js";

/** Helpers change as agents work; a few seconds' delay is fine for a glance. */
const HELPERS_POLL_MS = 5_000;
/** A shared start shorter than this says too little to drop (a common verb, say). */
const MIN_SHARED_PREFIX = 16;

export interface HelperSession {
  sessionId: string;
  sessionNum: number | null;
}

/** One session's running helpers. */
export interface HelperGroup extends HelperSession {
  helpers: SessionHelper[];
}

/**
 * Helpers by session id to show instead of asking the server, for the Playground's made-up
 * sessions; null (the default) asks the server.
 */
export const WorkerHelpersFixtureContext = createContext<Readonly<Record<string, SessionHelper[]>> | null>(null);

interface LoadedHelpers {
  key: string;
  groups: HelperGroup[];
  json: string;
}

/** The last answer for each set of sessions, so a view that is mounted anew does not start without its helpers. */
const lastLoaded = new Map<string, { loaded: LoadedHelpers; at: number }>();

/** The last answer for these sessions while it is about as fresh as one on screen. */
function recentlyLoaded(key: string): LoadedHelpers | null {
  const last = lastLoaded.get(key);
  return last && Date.now() - last.at < 2 * HELPERS_POLL_MS ? last.loaded : null;
}

/**
 * The helpers running inside each of the given sessions (sub-agents, background commands,
 * agent CLIs its commands started), polled while the caller is mounted and the page shows.
 * Null until the first answer arrives, unless these sessions' last answer is still recent.
 */
export function useWorkerHelpers(sessions: readonly HelperSession[]): HelperGroup[] | null {
  const fixture = useContext(WorkerHelpersFixtureContext);
  const key = sessions.map((session) => `${session.sessionId}:${session.sessionNum ?? ""}`).join(",");
  // Polling restarts only when the sessions themselves change, not when the caller rebuilds the list.
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const [answered, setAnswered] = useState<LoadedHelpers | null>(null);
  useEffect(() => {
    if (fixture) return;
    let cancelled = false;
    const load = () => {
      const asked = sessionsRef.current;
      void Promise.all(
        // A session the server cannot answer for shows no helpers; the others still show.
        asked.map((session) =>
          Promise.resolve()
            .then(() => api.getSessionHelpers(session.sessionId))
            .then((answer) => answer.helpers)
            .catch(() => [] as SessionHelper[]),
        ),
      ).then((lists) => {
        if (cancelled) return;
        const groups = asked.map((session, index) => ({ ...session, helpers: lists[index] ?? [] }));
        const json = JSON.stringify(groups);
        const previous = lastLoaded.get(key)?.loaded;
        const loaded = previous?.json === json ? previous : { key, groups, json };
        lastLoaded.set(key, { loaded, at: Date.now() });
        setAnswered(loaded);
      });
    };
    load();
    const timer = setInterval(() => {
      if (document.visibilityState !== "hidden") load();
    }, HELPERS_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [key, fixture]);
  if (fixture) return sessions.map((session) => ({ ...session, helpers: fixture[session.sessionId] ?? [] }));
  return (answered?.key === key ? answered : recentlyLoaded(key))?.groups ?? null;
}

/**
 * What each helper is shown doing, by id. Helpers started from one template (14 reviewers,
 * one per episode) share a long opening that truncation would leave as the only thing
 * shown, so that shared opening is dropped and each shows what sets it apart.
 */
export function helperTaskLabels(helpers: readonly SessionHelper[]): Map<string, string> {
  const labels = new Map<string, string>();
  const byProgram = new Map<string, SessionHelper[]>();
  for (const helper of helpers) {
    const group = byProgram.get(helper.program);
    if (group) group.push(helper);
    else byProgram.set(helper.program, [helper]);
  }
  for (const group of byProgram.values()) {
    const cut = group.length > 1 ? sharedOpening(group.map((helper) => helper.task)) : 0;
    for (const helper of group) labels.set(helper.id, cut > 0 ? `…${helper.task.slice(cut)}` : helper.task);
  }
  return labels;
}

/**
 * Length of the opening all tasks share, cut so the last shared word stays (`…episode 1`, not
 * `…1`); 0 when too short to be worth dropping.
 */
function sharedOpening(tasks: readonly string[]): number {
  const first = tasks[0] ?? "";
  let length = first.length;
  for (const task of tasks.slice(1)) {
    let index = 0;
    while (index < length && index < task.length && task[index] === first[index]) index += 1;
    length = index;
  }
  // Every task the same, or one that is all opening: nothing would be left to show.
  if (tasks.some((task) => task.length <= length)) return 0;
  const beforeDifferingWord = first.lastIndexOf(" ", length - 1);
  const cut = beforeDifferingWord > 0 ? first.lastIndexOf(" ", beforeDifferingWord - 1) + 1 : 0;
  return cut >= MIN_SHARED_PREFIX ? cut : 0;
}

/** The short kind name a row starts with; agent CLIs keep their own name (`codex exec`). */
function programLabel(helper: SessionHelper): string {
  if (helper.kind === "subagent") return "sub-agent";
  if (helper.kind === "command") return "command";
  return helper.program;
}

/**
 * The running helpers of a quest's sessions, as the quest's Work card lists them under its
 * worker chips: who each is (its kind and task), how long it has run, and its latest action.
 * Renders nothing while no session has one.
 */
export function WorkerHelperList({ groups }: { groups: readonly HelperGroup[] }) {
  const now = useNow(HELPERS_POLL_MS);
  const shown = groups.filter((group) => group.helpers.length > 0);
  const total = shown.reduce((sum, group) => sum + group.helpers.length, 0);
  if (total === 0) return null;
  const named = shown.length > 1 || groups.length > 1;
  return (
    <section className="basis-full min-w-0" aria-label="Helpers" data-testid="worker-helper-list">
      <div className="mb-1 text-[10px] font-medium uppercase tracking-wide text-cc-muted">
        Helpers · {total} running
      </div>
      <div className="max-h-64 space-y-1.5 overflow-y-auto overscroll-contain pr-1">
        {shown.map((group) => (
          <div key={group.sessionId} className="min-w-0">
            {named && (
              <div className="font-mono-code text-[10px] text-cc-muted">
                {group.sessionNum === null ? "Session" : `#${group.sessionNum}`}
              </div>
            )}
            <HelperRows helpers={group.helpers} now={now} />
          </div>
        ))}
      </div>
    </section>
  );
}

function HelperRows({ helpers, now }: { helpers: readonly SessionHelper[]; now: number }) {
  const labels = helperTaskLabels(helpers);
  return (
    <ul className="space-y-1">
      {helpers.map((helper) => (
        <li key={helper.id} className="min-w-0 text-[11px] leading-4" data-testid="worker-helper-row">
          <div className="flex min-w-0 items-baseline gap-1.5">
            <span
              className="h-1.5 w-1.5 shrink-0 self-center rounded-full bg-cc-success"
              role="img"
              aria-label="running"
            />
            <span className="shrink-0 font-mono-code text-cc-primary/80" title={helper.program}>
              {programLabel(helper)}
            </span>
            <span className="min-w-0 flex-1 truncate text-cc-fg/85" title={helper.task || undefined}>
              {labels.get(helper.id) || helper.program}
            </span>
            {helper.startedAt !== null && (
              <span className="shrink-0 tabular-nums text-cc-muted" title="Running for">
                {formatQuestJourneyDuration(now - helper.startedAt)}
              </span>
            )}
          </div>
          {helper.doing && (
            <div className="truncate pl-3 text-cc-muted" title={helper.doing}>
              {helper.doing}
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * The same helpers in the waiting preview's fixed four-line body: one line each, scrolling
 * when there are more, so the feed below never moves.
 */
export function WorkerHelperLines({ groups, now }: { groups: readonly HelperGroup[]; now: number }) {
  const named = groups.filter((group) => group.helpers.length > 0).length > 1;
  return (
    <ol
      className="mt-1 h-20 overflow-y-auto overscroll-contain"
      aria-label="Helpers"
      data-testid="waiting-worker-preview-helpers"
    >
      {groups.flatMap((group) => {
        const labels = helperTaskLabels(group.helpers);
        return group.helpers.map((helper) => (
          <li
            key={`${group.sessionId}:${helper.id}`}
            className="flex h-5 min-w-0 items-center gap-1.5 px-1 text-[11px] leading-5 text-cc-muted"
            title={[helper.task, helper.doing].filter(Boolean).join("\n") || helper.program}
          >
            {named && <span className="shrink-0 font-mono-code">#{group.sessionNum}</span>}
            <span className="shrink-0 font-mono-code text-cc-primary/80">{programLabel(helper)}</span>
            {/* Phones keep the task, which tells the helpers apart; the card has the rest. */}
            <span className="min-w-0 flex-1 truncate text-cc-fg/80 sm:max-w-[45%] sm:flex-none">
              {labels.get(helper.id) || helper.program}
            </span>
            <span className="hidden min-w-0 flex-1 truncate sm:block">{helper.doing}</span>
            {helper.startedAt !== null && (
              <span className="shrink-0 tabular-nums">{formatQuestJourneyDuration(now - helper.startedAt)}</span>
            )}
          </li>
        ));
      })}
    </ol>
  );
}
