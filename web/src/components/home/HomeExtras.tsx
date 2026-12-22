/**
 * What a leader's Home and the Threads list add to their rows: a line of news under each row (the
 * assistant's, or a stand-in from what agents wrote), and Home's list by topic (with each topic's "where
 * it stands") as an alternative to its plain order.
 */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { create } from "zustand";
import type { TopicBrief } from "../../../shared/library-topics.js";
import { topicHandle } from "../../../shared/topic-thread-key.js";
import type { LeaderThreadStatus } from "../../../shared/thread-status-marker.js";
import { topicApi } from "../../api/topics.js";
import { useStore } from "../../store.js";
import { useLeaderTopicBriefs, loadLeaderNamesOnce } from "../../utils/leader-topics.js";
import { normalizeThreadKey } from "../../utils/thread-projection.js";
import { TopicIcon } from "../library/library-icons.js";
import type { ThreadNews } from "../ThreadUpdate.js";

/**
 * The lines last loaded, by leader and thread key. Kept outside any view, so Home shows its lines at
 * once when the user comes back to it, and the Threads view and Home share them (Jiayi, Nov 2: on
 * her phone every visit to Home took a moment before its rows' news showed).
 */
export const useHomeLinesCache = create<{ byLeader: Record<string, Record<string, ThreadNews>> }>(() => ({
  byLeader: {},
}));

/**
 * A line of news per thread of several leaders at once (Home's lines, for the sessions panel's
 * Threads view): the assistant's line when written, else a stand-in from what agents wrote, or the
 * leader's newer Waiting words for the thread. The lines last loaded show at once; each leader's load
 * again on mount, every minute after and when this browser hears the leader's thread statuses
 * change; nothing loads while `active` is false.
 */
export function useLeadersHomeLines(
  leaders: readonly { leaderId: string; questIds: readonly string[] }[],
  active = true,
): (leaderId: string, threadKey: string) => ThreadNews | undefined {
  const lines = useHomeLinesCache((state) => state.byLeader);
  const key = leaders
    .map(({ leaderId, questIds }) => `${leaderId}:${[...questIds].sort().join(",")}`)
    .sort()
    .join(";");
  // A new Waiting status changes a line at once, not up to a minute later.
  const statusesHeard = useStore((state) =>
    leaders.map(({ leaderId }) => statusesVersion(state.threadStatuses?.get(leaderId))).join(";"),
  );
  useEffect(() => {
    if (!active || !key) return;
    let cancelled = false;
    const requests = key.split(";").map((entry) => {
      const [leaderId, quests] = entry.split(":") as [string, string];
      return { leaderId, questIds: quests ? quests.split(",") : [] };
    });
    const load = () => {
      for (const { leaderId, questIds } of requests) {
        topicApi
          .homeLines(leaderId, questIds)
          // Kept even when the view has gone meanwhile: the next visit shows it.
          .then((response) => {
            useHomeLinesCache.setState((state) => ({
              byLeader: {
                ...state.byLeader,
                [leaderId]: mergedLines(state.byLeader[leaderId], questIds, response.lines),
              },
            }));
          })
          .catch((error: Error) => console.warn("[home] Could not load the threads' news:", error.message));
      }
    };
    load();
    const timer = setInterval(load, 60_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [key, active, statusesHeard]);
  return (leaderId, threadKey) => lines[leaderId]?.[normalizeThreadKey(threadKey)];
}

/**
 * A leader's lines after a load: the loaded ones, kept with the earlier lines of quests this load
 * did not ask about (a place that asks for one thread's line must not drop the others Home loaded).
 * A line the load covers but no longer has is gone: a status that stood in for a missing line.
 */
function mergedLines(
  earlier: Readonly<Record<string, ThreadNews>> | undefined,
  questIds: readonly string[],
  loaded: Readonly<Record<string, { text: string; source: string }>>,
): Record<string, ThreadNews> {
  const asked = new Set(questIds);
  const lines: Record<string, ThreadNews> = {};
  for (const [key, line] of Object.entries(earlier ?? {})) {
    if (/^q-\d+$/.test(key) && !asked.has(key)) lines[key] = line;
  }
  for (const [key, line] of Object.entries(loaded)) {
    lines[key] = line.source === "waiting" ? { text: line.text, waiting: true } : { text: line.text };
  }
  return lines;
}

/** Changes whenever the leader's thread statuses this browser heard change. */
function statusesVersion(statuses: ReadonlyMap<string, LeaderThreadStatus | null> | undefined): string {
  if (!statuses) return "";
  return [...statuses].map(([key, status]) => `${key}@${status?.updatedAt ?? 0}`).join(",");
}

/**
 * One thread's news line (a quest's or a plain thread's), for a strip or title bar showing that
 * thread's update; nothing loads without a leader.
 */
export function useThreadNews(leaderId: string | undefined, threadKey: string): ThreadNews | undefined {
  const key = normalizeThreadKey(threadKey);
  const quests = /^q-\d+$/.test(key) ? [key] : [];
  const lineOf = useLeadersHomeLines(leaderId ? [{ leaderId, questIds: quests }] : [], !!leaderId);
  return leaderId ? lineOf(leaderId, key) : undefined;
}

export type HomeView = "recent" | "topic";

/** Recent | By topic, for Home's list. */
export function HomeViewSwitch({ value, onChange }: { value: HomeView; onChange: (view: HomeView) => void }) {
  return (
    <span
      className="inline-flex overflow-hidden rounded-md border border-cc-border/70 text-[11px] normal-case tracking-normal"
      role="group"
      aria-label="List threads"
    >
      {(["recent", "topic"] as const).map((view) => (
        <button
          key={view}
          type="button"
          onClick={() => onChange(view)}
          className={`px-2 py-0.5 @xl:w-[4.75rem] @xl:px-0 ${value === view ? "bg-cc-hover text-cc-fg" : "text-cc-muted hover:bg-cc-hover/50"}`}
          aria-pressed={value === view}
          data-testid={`home-view-${view}`}
        >
          {view === "recent" ? "Recent" : "By topic"}
        </button>
      ))}
    </span>
  );
}

interface TopicGroup<Item> {
  id: string | null;
  name: string;
  summary?: string;
  items: Item[];
}

/** The topic a thread is filed under, from the leader's topic list. */
function topicOfKey(
  briefs: Readonly<Record<string, TopicBrief>>,
  threadKey: string,
): (TopicBrief & { id: string }) | null {
  const key = normalizeThreadKey(threadKey);
  for (const [id, brief] of Object.entries(briefs)) {
    if (brief.questIds.includes(key)) return { id, ...brief };
    if (key.startsWith("topic:") && brief.threads?.some((thread) => `topic:${topicHandle(thread.handle)}` === key))
      return { id, ...brief };
  }
  return null;
}

/**
 * Home's list by topic: each topic with where it stands and its threads in the list's order;
 * topics in the order of their first thread, threads under no topic last. A topic shows every
 * thread with something going on (`isActive`: something waits on the user, or work runs) and quiet
 * ones up to `perTopic`, the rest behind "N more" (Jiayi, Nov 2: a topic showed its first three
 * threads only, so running quests hid behind a finished one).
 */
export function ThreadsByTopic<Item>({
  leaderId,
  items,
  threadKeyOf,
  isActive,
  renderRow,
  perTopic = 3,
}: {
  leaderId: string;
  /** In the list's order. */
  items: readonly Item[];
  threadKeyOf: (item: Item) => string;
  isActive: (item: Item) => boolean;
  renderRow: (item: Item) => ReactNode;
  perTopic?: number;
}) {
  useEffect(() => loadLeaderNamesOnce(leaderId), [leaderId]);
  const briefs = useLeaderTopicBriefs(leaderId);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const groups = useMemo(() => {
    const byTopic = new Map<string | null, TopicGroup<Item>>();
    for (const item of items) {
      const topic = topicOfKey(briefs, threadKeyOf(item));
      const id = topic?.id ?? null;
      const group = byTopic.get(id) ?? {
        id,
        name: topic?.name ?? "No topic",
        ...(topic?.summary ? { summary: topic.summary } : {}),
        items: [],
      };
      group.items.push(item);
      byTopic.set(id, group);
    }
    // Map order is first-seen order, which is the list's order.
    return [...byTopic.values()].sort((a, b) => (a.id === null ? 1 : b.id === null ? -1 : 0));
  }, [items, briefs, threadKeyOf]);
  return (
    <div className="pb-1" data-testid="idle-by-topic">
      {groups.map((group) => {
        const key = group.id ?? "none";
        const shown = open[key] ? group.items : shownBeforeMore(group.items, perTopic, isActive);
        return (
          <div key={key} className="mt-1 first:mt-0" data-testid="idle-topic">
            <div className="flex min-w-0 items-baseline gap-2 px-2 pt-2">
              {group.id && <TopicIcon className="h-3.5 w-3.5 shrink-0 self-center text-cc-primary" />}
              <span className="shrink-0 text-[13px] font-medium text-cc-fg">{group.name}</span>
              <span className="text-[11px] tabular-nums text-cc-muted">{group.items.length}</span>
            </div>
            {group.summary && (
              <p className="truncate px-2 pl-[1.875rem] text-[12px] text-cc-muted" data-testid="idle-topic-summary">
                {group.summary}
              </p>
            )}
            {shown.map((item) => renderRow(item))}
            {shown.length < group.items.length && (
              <button
                type="button"
                onClick={() => setOpen((previous) => ({ ...previous, [key]: true }))}
                className="w-full rounded-lg px-2 py-1 text-left text-[12px] text-cc-muted hover:bg-cc-hover"
              >
                {group.items.length - shown.length} more
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

/**
 * Items shown before "N more" (a topic of By topic): every one with something going on
 * (`isActive`), quiet ones up to `quiet`.
 */
export function shownBeforeMore<Item>(
  items: readonly Item[],
  quiet: number,
  isActive: (item: Item) => boolean,
): Item[] {
  let quietLeft = quiet;
  return items.filter((item) => isActive(item) || quietLeft-- > 0);
}
