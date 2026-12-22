import {
  LEADER_THREAD_TABS_PROJECTION_MAX_VALUE_BYTES,
  type LeaderThreadTabsProjectionValue,
} from "../shared/leader-thread-tabs-projection.js";
import { jsonUtf8ByteLength } from "../shared/synced-projection-codec.js";

/**
 * What the user would miss of a leader's thread list because it was too big to send whole. Every row
 * of a busy leader once lost its second line this way, and only the user noticed (Dec 22).
 */
export interface LeaderThreadListLoss {
  /** The whole value's size, before anything was left out. */
  bytes: number;
  /** Per kind of thing lost, the threads (or question IDs) it was lost for; empty kinds are left out. */
  lost: Partial<Record<LossKind, string[]>>;
}

type LossKind = "next step" | "thread" | "title" | "status line";

/** What `sent` lacks of `whole`. Text that was only shortened doesn't count: rows cut it anyway. */
export function leaderThreadListLoss(
  whole: LeaderThreadTabsProjectionValue,
  sent: LeaderThreadTabsProjectionValue,
  waitingSteps: readonly string[],
): LeaderThreadListLoss | null {
  const sentTabs = new Map(sent.tabs.map((tab) => [tab.threadKey, tab]));
  const all: Record<LossKind, string[]> = {
    "next step": waitingSteps.filter((ref) => !sent.triage?.[ref]?.label?.step),
    thread: whole.tabs.filter((tab) => !sentTabs.has(tab.threadKey)).map((tab) => tab.threadKey),
    title: whole.tabs
      .filter((tab) => tab.title && sentTabs.get(tab.threadKey)?.title === null)
      .map((tab) => tab.threadKey),
    "status line": Object.keys(whole.threadStatuses).filter(
      (key) => whole.threadStatuses[key]!.summary && !sent.threadStatuses[key]?.summary,
    ),
  };
  const lost = Object.fromEntries(Object.entries(all).filter(([, refs]) => refs.length > 0));
  return Object.keys(lost).length > 0 ? { bytes: jsonUtf8ByteLength(whole) ?? 0, lost } : null;
}

/** A list that fits again this long has ended its episode; around the limit it goes back and forth. */
const EPISODE_ENDS_AFTER_MS = 10 * 60_000;
const MAX_NAMED = 10;

/** The leaders losing something now, with what was already logged and since when their list fits again. */
const episodes = new Map<string, { logged: Set<string>; fitsSince: number | null }>();

/**
 * Logs a warning when a leader's list starts losing something the user would see: once per episode,
 * and again only when another kind of thing goes too. The list is rebuilt on every save.
 */
export function noteLeaderThreadListLoss(leaderId: string, loss: LeaderThreadListLoss | null, now = Date.now()): void {
  let episode = episodes.get(leaderId);
  if (episode && episode.fitsSince !== null && now - episode.fitsSince >= EPISODE_ENDS_AFTER_MS) {
    episodes.delete(leaderId);
    episode = undefined;
  }
  if (!loss) {
    if (episode) episode.fitsSince ??= now;
    return;
  }
  episode ??= { logged: new Set(), fitsSince: null };
  episode.fitsSince = null;
  episodes.set(leaderId, episode);
  const kinds = Object.keys(loss.lost) as LossKind[];
  if (kinds.every((kind) => episode.logged.has(kind))) return;
  for (const kind of kinds) episode.logged.add(kind);
  const what = kinds.map((kind) => {
    const refs = loss.lost[kind]!;
    const named = refs.slice(0, MAX_NAMED).join(", ");
    return `${refs.length} ${kind}${refs.length === 1 ? "" : "s"} (${named}${refs.length > MAX_NAMED ? ", ..." : ""})`;
  });
  const kb = (bytes: number) => Math.round(bytes / 1024);
  console.warn(
    `[leader-thread-tabs] The thread list of leader ${leaderId} is too big to send whole ` +
      `(${kb(loss.bytes)} KB, limit ${kb(LEADER_THREAD_TABS_PROJECTION_MAX_VALUE_BYTES)} KB), ` +
      `so the user doesn't see: ${what.join("; ")}`,
  );
}

export function resetLeaderThreadListLossForTest(): void {
  episodes.clear();
}
