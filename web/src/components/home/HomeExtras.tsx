/**
 * What a leader's Home and the Threads list add to their rows: a line of news under each row (the
 * assistant's, or a stand-in from what agents wrote).
 */
import { useEffect } from "react";
import { create } from "zustand";
import type { LeaderThreadStatus } from "../../../shared/thread-status-marker.js";
import { threadApi } from "../../api/threads.js";
import { useStore } from "../../store.js";
import { normalizeThreadKey } from "../../utils/thread-projection.js";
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
        threadApi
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
