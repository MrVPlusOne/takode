/**
 * Nudges for things stalled on the user: a question or a result the user must act on that sat through
 * hours of the user's online time, or that they put off with Not now twice, is probably hard to pick
 * up rather than unseen. Takode then asks the session it waits in (a leader, or a session asking
 * on its own) to make it easier to move on, with safe steps only (`stalledAttentionMessage`).
 *
 * Checked every five minutes, and only while the user is not active, so what the leader prepares is
 * ready when they come back. Each item is nudged at most once a day; the times are kept in
 * `~/.companion/attention-nudges.json` so restarts do not repeat them.
 *
 * Who acts on a nudge is the `deliver` dependency: the owning session today. A global assistant can
 * take the job over by delivering to itself, and `stalledEntries` lists what is stalled without
 * nudging (`takode attention list --stalled`).
 */

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { AttentionListEntry } from "../shared/attention-order.js";
import { formatQuestJourneyDuration as formatDuration } from "../shared/quest-journey.js";
import { stalledAttentionMessage, type StalledAttentionItem } from "../shared/working-ahead.js";
import type { UserPresence } from "./user-presence.js";

/** An item counts as stalled after this much of the user's online time. */
export const STALLED_ONLINE_MS = 2 * 3_600_000;
/** ...or after the user put it off with Not now this many times. */
const STALLED_NOT_NOW_COUNT = 2;
const RENUDGE_MS = 24 * 3_600_000;
const CHECK_INTERVAL_MS = 5 * 60_000;
const DEFAULT_FILE = join(homedir(), ".companion", "attention-nudges.json");

export interface StalledEntry {
  entry: AttentionListEntry;
  /** The user's online time since it began waiting. */
  onlineMs: number;
}

export interface AttentionNudgesDeps {
  /** The Needs attention list (`buildAttentionList`). */
  listEntries: () => AttentionListEntry[];
  presence: Pick<UserPresence, "onlineMsBetween" | "status">;
  userStatusLine: () => string;
  /** Hands the nudge to whoever acts on it, by default the session the items wait in. */
  deliver: (sessionId: string, text: string) => void;
  filePath?: string;
  now?: () => number;
}

export class AttentionNudges {
  private readonly filePath: string;
  private readonly now: () => number;
  /** When each item was last nudged, by `nudgeKey`; `null` until first read. */
  private nudged: Promise<Map<string, number>> | null = null;
  private pendingWrite: Promise<void> = Promise.resolve();
  private checking = false;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly deps: AttentionNudgesDeps) {
    this.filePath = deps.filePath ?? DEFAULT_FILE;
    this.now = deps.now ?? Date.now;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.check().catch((error) => console.error("[attention-nudges] Check failed:", error));
    }, CHECK_INTERVAL_MS);
    this.timer.unref?.();
  }

  destroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** What waits on the user and is stalled now, oldest first. */
  stalledEntries(now = this.now()): StalledEntry[] {
    return this.deps
      .listEntries()
      .filter(isUsersMove)
      .map((entry) => ({ entry, onlineMs: this.deps.presence.onlineMsBetween(entry.since, now) }))
      .filter(
        ({ entry, onlineMs }) => onlineMs >= STALLED_ONLINE_MS || (entry.notNowCount ?? 0) >= STALLED_NOT_NOW_COUNT,
      )
      .sort((a, b) => a.entry.since - b.entry.since);
  }

  /** Nudges stalled items not nudged in the last day, one message per session. Returns how many items. */
  async check(): Promise<number> {
    if (this.checking || this.deps.presence.status().active) return 0;
    this.checking = true;
    try {
      const now = this.now();
      const nudged = await this.loadNudged();
      const due = this.stalledEntries(now).filter(
        ({ entry }) => now - (nudged.get(nudgeKey(entry)) ?? 0) >= RENUDGE_MS,
      );
      if (due.length === 0) return 0;
      const bySession = new Map<string, StalledEntry[]>();
      for (const item of due)
        bySession.set(item.entry.sessionId, [...(bySession.get(item.entry.sessionId) ?? []), item]);
      for (const item of due) nudged.set(nudgeKey(item.entry), now);
      for (const [key, at] of nudged) if (now - at > 7 * RENUDGE_MS) nudged.delete(key);
      this.save(nudged);
      const status = this.deps.userStatusLine();
      for (const [sessionId, items] of bySession) {
        this.deps.deliver(
          sessionId,
          stalledAttentionMessage(
            items.map((item) => describeItem(item, now)),
            status,
          ),
        );
      }
      return due.length;
    } finally {
      this.checking = false;
    }
  }

  /** Waits for pending saves (tests). */
  async flush(): Promise<void> {
    await this.pendingWrite;
  }

  private loadNudged(): Promise<Map<string, number>> {
    this.nudged ??= readFile(this.filePath, "utf-8")
      .then((text) => {
        const parsed = JSON.parse(text) as Record<string, unknown>;
        return new Map(Object.entries(parsed).filter((pair): pair is [string, number] => Number.isFinite(pair[1])));
      })
      .catch((error) => {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT")
          console.warn("[attention-nudges] Unreadable record:", error);
        return new Map<string, number>();
      });
    return this.nudged;
  }

  private save(nudged: Map<string, number>): void {
    const text = `${JSON.stringify(Object.fromEntries(nudged))}\n`;
    this.pendingWrite = this.pendingWrite
      .then(async () => {
        await mkdir(dirname(this.filePath), { recursive: true });
        await writeFile(`${this.filePath}.tmp`, text, "utf-8");
        await rename(`${this.filePath}.tmp`, this.filePath);
      })
      .catch((error) => console.error("[attention-nudges] Save failed:", error));
  }
}

/** A question for the user, or a result whose next step is theirs, that does not wait on agents or for later. */
function isUsersMove(entry: AttentionListEntry): boolean {
  if (entry.kind !== "question" && entry.kind !== "your-move") return false;
  if (entry.lane === "fyi" || entry.lane === "waiting") return false;
  return entry.label?.waits !== "not-yet";
}

function nudgeKey(entry: AttentionListEntry): string {
  return `${entry.sessionId}:${entry.kind}:${entry.ref ?? entry.thread ?? entry.title}`;
}

function describeItem({ entry, onlineMs }: StalledEntry, now: number): StalledAttentionItem {
  return {
    thread: entry.thread,
    title: entry.title,
    kind: entry.kind === "question" ? "question" : "your-move",
    waited: formatDuration(now - entry.since),
    onlineWaited: formatDuration(onlineMs),
    notNowCount: entry.notNowCount ?? 0,
    ...(entry.label?.step ? { step: entry.label.step } : entry.yourMove ? { step: entry.yourMove } : {}),
  };
}
