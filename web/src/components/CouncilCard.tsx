import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { api } from "../api.js";
import { useStore } from "../store.js";
import {
  COUNCIL_BACKEND_LABELS,
  type CouncilCardMessage,
  type CouncilMemberView,
  type CouncilRound,
  type CouncilView,
  councilProgressText,
  isCouncilRunning,
} from "../../shared/council.js";
import { councilModelBeside } from "../../shared/council-members.js";
import { threadViewShows } from "../utils/thread-projection.js";
import { formatQuestJourneyDuration } from "../../shared/quest-journey.js";
import { CouncilIcon } from "./InjectedMessageIcons.js";
import { SessionInlineLink } from "./SessionInlineLink.js";

/** Rounds take minutes; a few seconds' delay is fine for a glance. */
const COUNCIL_POLL_MS = 10_000;

/** Councils by ID to show instead of asking the server, for the Playground; null (the default) asks it. */
export const CouncilFixtureContext = createContext<Readonly<Record<string, CouncilView>> | null>(null);

/** The councils whose card shows at the end of this feed; their place in the history says so instead. */
export const CouncilsBelowContext = createContext<readonly string[]>([]);

const NO_COUNCILS: readonly string[] = [];

/** The AI councils running for a thread of the session, whose cards show where the thread waits. */
export function useRunningCouncils(sessionId: string, threadKey: string): readonly string[] {
  const waits = useStore((state) => state.sdkSessions.find((session) => session.sessionId === sessionId)?.waits);
  // The waits are rebuilt whenever a council moves on; the feed's end changes only with its councils.
  const ids = (waits ?? [])
    .flatMap((wait) =>
      wait.kind === "job" && wait.councilId && threadViewShows(threadKey, wait.threadKey ?? "main")
        ? [wait.councilId]
        : [],
    )
    .join(" ");
  return useMemo(() => (ids ? ids.split(" ") : NO_COUNCILS), [ids]);
}

/**
 * A council's place in its thread's history: its card, or a line while it runs and the card shows at
 * the end of the thread, so a council never shows twice.
 */
export function CouncilInHistory(props: Pick<CouncilCardMessage, "councilId" | "members" | "title">) {
  if (!useContext(CouncilsBelowContext).includes(props.councilId)) return <CouncilCard {...props} />;
  return (
    <div className="flex min-w-0 max-w-xl items-center gap-2 text-xs text-cc-muted" data-testid="council-below">
      <span className="h-3.5 w-3.5 shrink-0 text-cc-primary [&>svg]:h-full [&>svg]:w-full">
        <CouncilIcon />
      </span>
      <span className="min-w-0 truncate" title={props.title}>
        AI council started: {props.title}
      </span>
      <span className="shrink-0">· running, shown below</span>
    </div>
  );
}

/**
 * An AI council in the thread it was asked in: the round it is in, and per member how long each
 * round took, whether it dropped out, and its conversation behind its name. At the end of the
 * thread (`atEnd`) it lines up with the waiting worker's card and knows the council only by its ID.
 */
export function CouncilCard({
  councilId,
  members: named,
  title: givenTitle,
  atEnd = false,
}: Pick<CouncilCardMessage, "councilId"> &
  Partial<Pick<CouncilCardMessage, "members" | "title">> & { atEnd?: boolean }) {
  const { council, gone, now } = useCouncil(councilId);
  const members = named ?? council?.members ?? [];
  const title = givenTitle ?? council?.title ?? "AI council";
  const running = !!council && isCouncilRunning(council.phase);
  return (
    <section
      className={`border border-cc-border bg-cc-card px-3 py-2.5 ${
        atEnd ? "w-full max-w-2xl rounded-lg border-l-2 border-l-cc-success/60 font-sans-ui" : "max-w-xl rounded-xl"
      }`}
      aria-label={`AI council: ${title}`}
      data-thread-status-card={atEnd || undefined}
      data-testid="council-card"
    >
      <div className="flex min-w-0 items-center gap-2">
        <span className="h-4 w-4 shrink-0 text-cc-primary [&>svg]:h-full [&>svg]:w-full">
          <CouncilIcon />
        </span>
        <h3 className="min-w-0 flex-1 truncate text-sm font-medium text-cc-fg" title={title}>
          {title}
        </h3>
        <span className="shrink-0 text-xs text-cc-muted">AI council</span>
      </div>
      <p className="mt-0.5 text-xs text-cc-muted" data-testid="council-progress">
        {council ? headline(council, now) : gone ? "Its record is no longer kept" : "Loading"}
      </p>
      <ul className="mt-2 space-y-0.5">
        {members.map(({ backend, model, key = backend, name = COUNCIL_BACKEND_LABELS[backend] }) => {
          const member = council?.members.find((candidate) => candidate.key === key);
          return (
            <li key={key} data-testid="council-member">
              <MemberRow
                name={name}
                model={councilModelBeside(name, member?.model ?? model)}
                member={member}
                round={running ? (council.phase as CouncilRound) : null}
                now={now}
              />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function MemberRow({
  name,
  model,
  member,
  round,
  now,
}: {
  name: string;
  model?: string;
  member?: CouncilMemberView;
  /** The round the council is in; null once it is over. */
  round: CouncilRound | null;
  now: number;
}) {
  const row = (
    <span className="flex min-w-0 items-baseline gap-2 rounded-md px-1 py-1 text-xs leading-5">
      <span
        className={`mt-[7px] h-1.5 w-1.5 shrink-0 self-start rounded-full ${
          member?.missing ? "bg-cc-warning" : member?.working ? "animate-pulse bg-cc-success" : "bg-cc-muted/50"
        }`}
        aria-hidden="true"
      />
      <span className="shrink-0 font-medium text-cc-fg">{name}</span>
      {model && <span className="min-w-0 max-w-[40%] truncate text-cc-muted">{model}</span>}
      <span
        className={`min-w-0 flex-1 text-right tabular-nums ${member?.missing ? "text-cc-warning" : "text-cc-muted"}`}
        title={member ? memberStatus(member, round, now) : undefined}
      >
        {member ? memberStatus(member, round, now) : ""}
      </span>
    </span>
  );
  if (!member?.sessionId) return row;
  return (
    <SessionInlineLink
      sessionId={member.sessionId}
      sessionNum={member.sessionNum}
      className="block rounded-md hover:bg-cc-hover/60"
      ariaLabel={`Open ${name}'s conversation`}
    >
      {row}
    </SessionInlineLink>
  );
}

/** What a member does now ("merging 3m"), else what its rounds took ("answered 12m · final 4m") or why it dropped out. */
function memberStatus(member: CouncilMemberView, round: CouncilRound | null, now: number): string {
  if (member.missing) return `dropped out: ${member.missing.reason}`;
  if (member.working && round) {
    if (member.waiting) return member.waiting;
    const doing = { answer: "answering", critique: "reading the others", merge: "merging" }[round];
    const waited = member.since ? ` ${formatQuestJourneyDuration(Math.max(0, now - member.since))}` : "";
    return `${member.replaced ? "restarted, " : ""}${doing}${waited}`;
  }
  const { answer, critique, merge } = member.answers;
  return [
    answer && `answered ${formatQuestJourneyDuration(answer.ms)}`,
    critique && `final ${formatQuestJourneyDuration(critique.ms)}`,
    merge && `merged ${formatQuestJourneyDuration(merge.ms)}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

function headline(council: CouncilView, now: number): string {
  const took = formatQuestJourneyDuration((council.endedAt ?? now) - council.createdAt);
  const text = councilProgressText(council);
  if (isCouncilRunning(council.phase)) return `${text} · ${took}`;
  return `${council.failure ? `${text}: ${council.failure}` : text} after ${took}`;
}

/** Councils as last read, so a card that opens in another place or thread starts with what is known. */
const lastRead = new Map<string, CouncilView>();

/** The council, asked for while its card shows and until it is over. */
function useCouncil(councilId: string): { council: CouncilView | null; gone: boolean; now: number } {
  const fixture = useContext(CouncilFixtureContext);
  const [loaded, setLoaded] = useState<CouncilView | null>(() => lastRead.get(councilId) ?? null);
  const [gone, setGone] = useState(false);
  const [now, setNow] = useState(Date.now);
  const over = !!loaded && !isCouncilRunning(loaded.phase);
  useEffect(() => {
    if (fixture || over || gone) return;
    let cancelled = false;
    const load = () => {
      setNow(Date.now());
      void api.getCouncil(councilId).then(
        ({ council }) => {
          lastRead.set(councilId, council);
          if (!cancelled) setLoaded(council);
        },
        (error: Error) => {
          // Dropped a month after it ended; any other failure is retried.
          if (!cancelled && /on record/.test(error.message)) setGone(true);
        },
      );
    };
    load();
    const timer = setInterval(() => {
      if (document.visibilityState !== "hidden") load();
    }, COUNCIL_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [councilId, fixture, over, gone]);
  if (fixture) return { council: fixture[councilId] ?? null, gone: false, now };
  return { council: loaded, gone, now };
}
