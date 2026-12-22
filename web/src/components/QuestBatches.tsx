import { createContext, useContext, useEffect, useRef, useState } from "react";
import { api } from "../api.js";
import { type BatchItemView, type BatchView, itemWaitLabel } from "../../shared/batches.js";
import { formatQuestJourneyDuration } from "../../shared/quest-journey.js";
import { useRememberedFolds } from "../utils/remembered-folds.js";
import { SessionInlineLink } from "./SessionInlineLink.js";

/** Batches change as items finish; a few seconds' delay is fine for a glance. */
const BATCHES_POLL_MS = 10_000;

/**
 * Batches by quest to show instead of asking the server, for the Playground's made-up quests;
 * null (the default) asks the server.
 */
export const QuestBatchesFixtureContext = createContext<Readonly<Record<string, BatchView[]>> | null>(null);

/**
 * A quest's open batches (many similar pieces run under its owner), polled while the caller is
 * mounted and the page shows. Null until the first answer arrives; empty when it has none.
 */
export function useQuestBatches(questId: string | undefined): BatchView[] | null {
  const fixture = useContext(QuestBatchesFixtureContext);
  const [loaded, setLoaded] = useState<{ questId: string; batches: BatchView[]; json: string } | null>(null);
  useEffect(() => {
    if (fixture || !questId) return;
    let cancelled = false;
    const load = () =>
      void Promise.resolve()
        .then(() => api.getQuestBatches(questId))
        .then(({ batches }) => {
          if (cancelled) return;
          const json = JSON.stringify(batches);
          setLoaded((previous) =>
            previous?.questId === questId && previous.json === json ? previous : { questId, batches, json },
          );
        })
        // A server without batches, or one that cannot answer, shows none.
        .catch(() => undefined);
    load();
    const timer = setInterval(() => {
      if (document.visibilityState !== "hidden") load();
    }, BATCHES_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [questId, fixture]);
  if (!questId) return null;
  if (fixture) return fixture[questId] ?? [];
  return loaded?.questId === questId ? loaded.batches : null;
}

/**
 * The quest's batches in one short chip beside its phase: how many items have finished of all
 * of them. Its card lists the items. Renders nothing while the quest has no open batch.
 */
export function QuestBatchProgressChip({ batches }: { batches: readonly BatchView[] | null }) {
  if (!batches || batches.length === 0) return null;
  const total = batches.reduce((sum, batch) => sum + batch.progress.total, 0);
  const finished = batches.reduce((sum, batch) => sum + batch.progress.finished, 0);
  const failed = batches.reduce((sum, batch) => sum + batch.progress.failed + batch.progress.blocked, 0);
  return (
    <span
      className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-cc-border/55 bg-cc-hover/20 px-1.5 py-0.5 text-[10px] text-cc-fg"
      title={batches.map((batch) => `Batch ${batch.name}: ${batch.progressText}`).join("\n")}
      data-testid="quest-batch-progress-chip"
    >
      <BatchIcon />
      <span className="tabular-nums">
        {finished}/{total}
      </span>
      {failed > 0 && (
        <span className="tabular-nums text-cc-warning" aria-label={`${failed} failed or blocked`}>
          !{failed}
        </span>
      )}
    </span>
  );
}

/**
 * The quest's batches as its Work card lists them: one progress line per batch, which folds open
 * to its items with their state, session, running time and the start of their reports.
 */
export function QuestBatchList({ batches }: { batches: readonly BatchView[] | null }) {
  const { isFolded, toggle } = useRememberedFolds();
  const now = useNow(BATCHES_POLL_MS);
  if (!batches || batches.length === 0) return null;
  return (
    <section className="basis-full min-w-0" aria-label="Batches" data-testid="quest-batch-list">
      <div className="mb-1 text-[10px] font-medium uppercase tracking-wide text-cc-muted">
        {batches.length === 1 ? "Batch" : `Batches · ${batches.length}`}
      </div>
      <div className="max-h-72 space-y-1.5 overflow-y-auto overscroll-contain pr-1">
        {batches.map((batch) => {
          const foldId = `quest-batch:${batch.id}`;
          const folded = isFolded(foldId, true);
          return (
            <div key={batch.id} className="min-w-0" data-testid="quest-batch">
              <button
                type="button"
                data-testid="quest-batch-fold"
                className="flex w-full min-w-0 items-baseline gap-1.5 rounded px-0.5 text-left text-[11px] leading-4 hover:bg-cc-hover/40"
                onClick={() => toggle(foldId, true)}
                aria-expanded={!folded}
                title={folded ? "Show its items" : "Hide its items"}
              >
                <span className="shrink-0 text-cc-muted">{folded ? "▸" : "▾"}</span>
                <span className="shrink-0 font-mono-code text-cc-primary/80">{batch.name}</span>
                <span className="min-w-0 flex-1 truncate text-cc-fg/85">
                  {batch.progressText}
                  {batch.orphanedAt ? " · owner archived, nothing new starts" : ""}
                  {batch.kept ? ` · closed, ${batch.kept} kept with uncommitted work` : ""}
                  {batch.pilotKeys && !batch.pilotReleased && !batch.closedAt
                    ? " · pilot, the rest wait for release"
                    : ""}
                </span>
                {batch.ownerNum !== null && (
                  <span className="shrink-0 font-mono-code text-cc-muted">#{batch.ownerNum}</span>
                )}
              </button>
              {!folded && <BatchItemRows batch={batch} now={now} />}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function BatchItemRows({ batch, now }: { batch: BatchView; now: number }) {
  return (
    <ul className="mt-0.5 space-y-1 pl-3">
      {batch.items.map((item) => (
        <li key={item.key} className="min-w-0 text-[11px] leading-4" data-testid="quest-batch-item">
          <div className="flex min-w-0 items-baseline gap-1.5">
            <span
              className={`h-1.5 w-1.5 shrink-0 self-center rounded-full ${ITEM_DOT[item.decision ?? item.state]}`}
              role="img"
              aria-label={item.decision ?? item.state}
            />
            <span className="shrink-0 font-mono-code text-cc-fg/90">{item.key}</span>
            <span
              className={`shrink-0 ${item.state === "failed" || item.state === "blocked" ? "text-cc-warning" : "text-cc-muted"}`}
            >
              {item.decision ?? item.state}
            </span>
            <span
              className="min-w-0 flex-1 truncate text-cc-fg/75"
              title={itemWaitLabel(item, batch) ?? item.note ?? item.reportHead}
            >
              {itemWaitLabel(item, batch) ?? item.note ?? firstLine(item.reportHead)}
            </span>
            {item.startedAt !== undefined && (
              <span className="shrink-0 tabular-nums text-cc-muted" title={item.endedAt ? "Ran for" : "Running for"}>
                {formatQuestJourneyDuration((item.endedAt ?? now) - item.startedAt)}
              </span>
            )}
            {item.sessionId && (
              <SessionInlineLink
                sessionId={item.sessionId}
                sessionNum={item.sessionNum ?? null}
                className="shrink-0 font-mono-code text-cc-primary hover:underline"
              >
                #{item.sessionNum ?? "?"}
              </SessionInlineLink>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Dot colours by state, or by the owner's decision once it made one. */
const ITEM_DOT: Record<string, string> = {
  queued: "border border-cc-muted/70",
  starting: "bg-cc-success/60 animate-pulse",
  running: "bg-cc-success",
  done: "bg-cc-primary",
  blocked: "bg-cc-warning",
  failed: "bg-cc-error",
  cancelled: "bg-cc-muted/50",
  merged: "bg-cc-success/70",
  rejected: "bg-cc-muted",
};

function firstLine(text: string | undefined): string {
  return (text ?? "").split("\n").find((line) => line.trim()) ?? "";
}

function BatchIcon() {
  return (
    <svg viewBox="0 0 12 12" className="h-2.5 w-2.5 text-cc-muted" fill="currentColor" aria-hidden="true">
      <rect x="0.5" y="0.5" width="4.5" height="4.5" rx="1" />
      <rect x="7" y="0.5" width="4.5" height="4.5" rx="1" />
      <rect x="0.5" y="7" width="4.5" height="4.5" rx="1" />
      <rect x="7" y="7" width="4.5" height="4.5" rx="1" opacity="0.45" />
    </svg>
  );
}

function useNow(intervalMs: number): number {
  const [now, setNow] = useState(Date.now);
  const interval = useRef(intervalMs);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), interval.current);
    return () => clearInterval(timer);
  }, []);
  return now;
}
