import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { api } from "../api.js";
import { useStore } from "../store.js";
import type { QuestmasterTask } from "../types.js";
import { buildQuestRounds } from "../../shared/quest-rounds.js";
import {
  projectQuestDelivery,
  type CommitFileStats,
  type DeliveryCommitFiles,
  type QuestCodeDelivery,
} from "../../shared/quest-delivery.js";
import { hydrateQuestDetail } from "../utils/quest-detail-hydration.js";
import { formatDiffLineCount } from "../utils/session-diff-summary.js";
import { DiffChipIcon } from "./DiffChip.js";
import { deliveryClient, QuestDeliveryModal, type QuestDeliveryClient } from "./QuestCommitChip.js";
import { QuestRecordFetchContext } from "./QuestSummaryCard.js";

/** Where the changes list reads per-file counts and opens diffs; the Playground supplies fixtures. */
export interface QuestChangesClient {
  files: (questId: string, deliveryId: string) => Promise<{ commits: DeliveryCommitFiles[] }>;
  delivery: QuestDeliveryClient;
}

const defaultClient: QuestChangesClient = {
  files: (...args) => api.getQuestDeliveryFiles(...args),
  delivery: deliveryClient,
};

export const QuestChangesClientContext = createContext<QuestChangesClient>(defaultClient);

/** One delivered commit as the changes list shows it. */
interface ChangedCommit {
  delivery: QuestCodeDelivery;
  sha: string;
  message: string;
  additions: number;
  deletions: number;
  /** Undefined while loading; null when the counts could not be read. */
  files: CommitFileStats[] | null | undefined;
}

const loadedFiles = new Map<string, Promise<DeliveryCommitFiles[]>>();

/** A finished round of the quest, whose changes card sits in the feed where the round finished. */
export interface QuestRoundChangesSlot {
  round: number;
  at: number;
}

/**
 * The quest's finished rounds that get a changes card, each at the time it finished. Every round
 * keeps its own card, unlike the Quest complete card, which a reopened quest replaces. A
 * cancelled quest's last round delivered nothing and gets none. Empty until the quest's full
 * record (with its deliveries) is loaded; this asks for it.
 */
export function useQuestRoundChangesSlots(questId: string | null): QuestRoundChangesSlot[] {
  const quest = useQuestDetail(questId);
  return useMemo(() => {
    if (!quest) return [];
    const rounds = buildQuestRounds(quest).rounds;
    const cancelled = quest.status === "done" && quest.cancelled;
    return rounds.flatMap((round, index) =>
      round.closedAt === undefined || (cancelled && index === rounds.length - 1)
        ? []
        : [{ round: round.number, at: round.closedAt }],
    );
  }, [quest]);
}

/**
 * What one finished round of a quest changed in code, from its recorded deliveries: a card with
 * one summary row (files, commits, lines) that expands to each changed file with its line counts;
 * tapping a file opens the diff view at that file. A round that delivered nothing says so, so a
 * finished investigation reads differently from code work. A round of a quest with commits
 * recorded before deliveries existed shows nothing, since what it changed is unknown.
 */
export function QuestRoundChangesCard({ questId, round }: { questId: string; round: number }) {
  const quest = useQuestDetail(questId);
  const view = useMemo(() => (quest ? roundChanges(quest, round) : null), [quest, round]);
  const commits = useCommitFiles(questId, view?.deliveries ?? null);
  const [open, setOpen] = useState<{ commit: ChangedCommit; path?: string } | null>(null);
  const client = useContext(QuestChangesClientContext);
  if (!view || !commits) return null;
  if (commits.length === 0 && view.unknown) return null;
  return (
    <section
      className="min-w-0 max-w-3xl rounded-lg border border-cc-border bg-cc-card px-3 py-1.5"
      aria-label={view.title ? `Changes in round ${round}` : "Changes"}
      data-testid="quest-round-changes"
    >
      {view.title && (
        <div className="truncate pt-0.5 text-[11px] text-cc-muted" data-testid="quest-round-changes-round">
          Round {round} · {view.title}
        </div>
      )}
      {commits.length === 0 ? (
        <NoChanges />
      ) : (
        <ChangesSummary commits={commits} onOpenFile={(commit, path) => setOpen({ commit, path })} />
      )}
      {open && (
        <QuestDeliveryModal
          questId={questId}
          delivery={projectQuestDelivery(questId, open.commit.delivery)}
          initialSha={open.commit.sha}
          initialFile={open.path}
          client={client.delivery}
          onClose={() => setOpen(null)}
        />
      )}
    </section>
  );
}

function ChangesSummary({
  commits,
  onOpenFile,
}: {
  commits: ChangedCommit[];
  onOpenFile: (commit: ChangedCommit, path?: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const additions = commits.reduce((sum, commit) => sum + commit.additions, 0);
  const deletions = commits.reduce((sum, commit) => sum + commit.deletions, 0);
  const fileCount = countFiles(commits);
  const grouped = commits.length > 1;
  return (
    <div className="min-w-0" data-testid="quest-changes">
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        aria-expanded={expanded}
        className="-mx-1.5 flex w-[calc(100%+0.75rem)] min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-xs text-cc-fg hover:bg-cc-hover/70 focus-visible:outline-2 focus-visible:outline-cc-primary"
        data-testid="quest-changes-toggle"
      >
        <DiffChipIcon className="h-3.5 w-3.5 text-cc-muted" />
        <span className="min-w-0 truncate">
          {fileCount === null ? "Changes" : `${fileCount} ${fileCount === 1 ? "file" : "files"} changed`}
          <span className="text-cc-muted">
            {" · "}
            {commits.length} {commits.length === 1 ? "commit" : "commits"}
          </span>
        </span>
        <LineCounts additions={additions} deletions={deletions} columns className="ml-auto" />
        <Chevron expanded={expanded} />
      </button>
      {expanded && (
        <ul className="min-w-0 pb-0.5" data-testid="quest-changes-files">
          {commits.map((commit) => (
            <li key={commit.sha} className="min-w-0">
              {grouped && (
                <button
                  type="button"
                  onClick={() => onOpenFile(commit)}
                  className="mt-1 block w-full min-w-0 truncate rounded py-0.5 text-left text-[11px] text-cc-muted hover:text-cc-fg"
                  title={commit.message}
                  data-testid="quest-changes-commit"
                >
                  {commit.message}
                </button>
              )}
              <CommitFiles commit={commit} onOpenFile={onOpenFile} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function NoChanges() {
  return (
    <div className="flex items-center gap-1.5 py-1 text-xs text-cc-muted" data-testid="quest-changes-none">
      <DiffChipIcon className="h-3.5 w-3.5" />
      No code changes
    </div>
  );
}

function CommitFiles({
  commit,
  onOpenFile,
}: {
  commit: ChangedCommit;
  onOpenFile: (commit: ChangedCommit, path?: string) => void;
}) {
  if (commit.files === undefined) return <div className="px-0.5 py-1 text-[11px] text-cc-muted">Loading files…</div>;
  if (commit.files === null) {
    return (
      <button
        type="button"
        onClick={() => onOpenFile(commit)}
        className="px-0.5 py-1 text-left text-[11px] text-cc-muted hover:text-cc-fg"
      >
        File list unavailable. Open the commit
      </button>
    );
  }
  return (
    <ul className="min-w-0">
      {commit.files.map((file) => {
        const slash = file.path.lastIndexOf("/");
        const name = file.path.slice(slash + 1);
        const folder = slash > 0 ? file.path.slice(0, slash) : "";
        return (
          <li key={file.path}>
            <button
              type="button"
              onClick={() => onOpenFile(commit, file.path)}
              className="-mx-1.5 flex w-[calc(100%+0.75rem)] min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-left text-xs hover:bg-cc-hover/70 focus-visible:outline-2 focus-visible:outline-cc-primary"
              title={file.path}
              data-testid="quest-changes-file"
            >
              <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
                <span className="min-w-0 shrink truncate text-cc-fg">{name}</span>
                {folder && (
                  // Long folders lose their start, keeping the part nearest the file.
                  <span className="min-w-0 flex-1 truncate text-[11px] text-cc-muted" dir="rtl">
                    <bdi dir="ltr">{folder}</bdi>
                  </span>
                )}
              </span>
              {file.binary ? (
                <span className="shrink-0 text-[11px] text-cc-muted">binary</span>
              ) : (
                <LineCounts additions={file.additions} deletions={file.deletions} columns />
              )}
              {/* Room of the summary's chevron, so the counts line up with its totals. */}
              <span className="w-3 shrink-0" aria-hidden="true" />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function LineCounts({
  additions,
  deletions,
  columns = false,
  className = "",
}: {
  additions: number;
  deletions: number;
  /** Fixed widths, so the counts of stacked rows line up in columns. */
  columns?: boolean;
  className?: string;
}) {
  const width = columns ? "min-w-[4.5ch] text-right" : "";
  return (
    <span className={`flex shrink-0 gap-1.5 font-mono-code text-[11px] tabular-nums ${className}`}>
      <span className={`${width} text-green-500`}>+{formatDiffLineCount(additions)}</span>
      <span className={`${width} text-red-400`}>−{formatDiffLineCount(deletions)}</span>
    </span>
  );
}

function Chevron({ expanded }: { expanded: boolean }) {
  return (
    <svg
      viewBox="0 0 16 16"
      className={`h-3 w-3 shrink-0 text-cc-muted transition-transform ${expanded ? "rotate-90" : ""}`}
      aria-hidden="true"
    >
      <path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

/** Distinct files across the commits, or null while any commit's files are unknown. */
function countFiles(commits: ChangedCommit[]): number | null {
  const paths = new Set<string>();
  for (const commit of commits) {
    if (!commit.files) return null;
    for (const file of commit.files) paths.add(file.path);
  }
  return paths.size;
}

/** The quest's full record (with its deliveries), loading it when the browser has only a preview. */
function useQuestDetail(questId: string | null): QuestmasterTask | null {
  const key = questId?.toLowerCase() ?? null;
  const detail = useStore((s) => (key === null ? null : (s.questDetails?.get(key) ?? null)));
  const fetchEnabled = useContext(QuestRecordFetchContext);
  useEffect(() => {
    if (key === null || detail || !fetchEnabled) return;
    hydrateQuestDetail(key).catch((error: unknown) => console.warn(`[quest-changes] ${key} failed to load`, error));
  }, [key, detail, fetchEnabled]);
  return detail;
}

/**
 * One round's deliveries, its title when the quest has several rounds, and whether a round
 * without deliveries is unknown rather than code-free: commits recorded before deliveries
 * existed belong to no delivery, so which round made them is unknown.
 */
function roundChanges(
  quest: QuestmasterTask,
  number: number,
): { deliveries: QuestCodeDelivery[]; title?: string; unknown: boolean } | null {
  const rounds = buildQuestRounds(quest).rounds;
  const round = rounds.find((candidate) => candidate.number === number);
  if (!round) return null;
  const ids = new Set(round.deliveryIds);
  const deliveries = (quest.codeDeliveries ?? []).filter((delivery) => ids.has(delivery.id));
  const delivered = new Set(quest.codeDeliveries?.flatMap((delivery) => delivery.commits.map((commit) => commit.sha)));
  return {
    deliveries,
    ...(rounds.length > 1 ? { title: round.title } : {}),
    unknown: (quest.commitShas ?? []).some((sha) => !delivered.has(sha)),
  };
}

/** The deliveries' commits with per-file counts: saved ones at once, older deliveries' read once from Git. */
function useCommitFiles(questId: string, deliveries: QuestCodeDelivery[] | null): ChangedCommit[] | null {
  const client = useContext(QuestChangesClientContext);
  const [fetched, setFetched] = useState<ReadonlyMap<string, CommitFileStats[] | null>>(new Map());
  useEffect(() => {
    if (!deliveries) return;
    let cancelled = false;
    for (const delivery of deliveries) {
      if (delivery.commits.every((commit) => commit.files)) continue;
      const cacheKey = `${questId}:${delivery.id}`;
      // Only real reads are shared across mounts; a supplied client (the Playground's) is asked each time.
      let request = client === defaultClient ? loadedFiles.get(cacheKey) : undefined;
      if (!request) {
        request = client.files(questId, delivery.id).then((result) => result.commits);
        if (client === defaultClient) {
          loadedFiles.set(cacheKey, request);
          request.catch(() => loadedFiles.delete(cacheKey));
        }
      }
      request
        .then((commits) => {
          if (cancelled) return;
          setFetched((previous) => {
            const next = new Map(previous);
            for (const commit of commits) next.set(commit.sha, commit.files);
            return next;
          });
        })
        .catch((error: unknown) => {
          if (cancelled) return;
          console.warn(`[quest-changes] ${questId} files of delivery ${delivery.id} failed to load`, error);
          setFetched((previous) => {
            const next = new Map(previous);
            for (const commit of delivery.commits) if (!next.has(commit.sha)) next.set(commit.sha, null);
            return next;
          });
        });
    }
    return () => {
      cancelled = true;
    };
  }, [deliveries, questId, client]);

  if (!deliveries) return null;
  return deliveries.flatMap((delivery) =>
    delivery.commits.map((commit) => ({
      delivery,
      sha: commit.sha,
      message: commit.message,
      additions: commit.additions,
      deletions: commit.deletions,
      files: commit.files ?? (fetched.has(commit.sha) ? fetched.get(commit.sha) : undefined),
    })),
  );
}
