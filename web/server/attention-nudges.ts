/**
 * Nudges for things stalled on the user: a question or a result the user must act on that sat through
 * hours of the user's online time, or that they put off with Not now twice, is probably hard to pick
 * up rather than unseen. Takode then asks the session it waits in (a leader, or a session asking
 * on its own) to make it easier to move on, with safe steps only (`stalledAttentionMessage`).
 *
 * Checked every five minutes, and only while the user is not active, so what the leader prepares is
 * ready when they come back. Nudges are counted per thread, so a leader replacing the question does not
 * start the count again: at most one a day and two in all while the thread stays stalled; the count
 * starts over once nothing in the thread waits on the user. Items the user put in Later, or held with
 * Wait for me, are left alone. The record is kept in `~/.companion/attention-nudges.json` so restarts do
 * not repeat nudges.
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
/** Nudges per thread while it stays stalled. */
const MAX_NUDGES_PER_THREAD = 2;
const CHECK_INTERVAL_MS = 5 * 60_000;
const DEFAULT_FILE = join(homedir(), ".companion", "attention-nudges.json");

export interface StalledEntry {
  entry: AttentionListEntry;
  /** The user's online time since it began waiting. */
  onlineMs: number;
}

interface NudgeRecord {
  /** When the thread was last nudged. */
  at: number;
  /** Nudges since it last stopped being stalled. */
  count: number;
}

export interface AttentionNudgesDeps {
  /** The Needs attention list (`buildAttentionList`). */
  listEntries: () => AttentionListEntry[];
  /** Items the user asked to wait for (Wait for me on a question): never nudged. */
  isHeld?: (entry: AttentionListEntry) => boolean;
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
  /** Nudges by thread (`nudgeKey`); `null` until first read. */
  private nudged: Promise<Map<string, NudgeRecord>> | null = null;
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
    return this.waitingEntries(now)
      .map((entry) => ({ entry, onlineMs: this.deps.presence.onlineMsBetween(entry.since, now) }))
      .filter(
        ({ entry, onlineMs }) => onlineMs >= STALLED_ONLINE_MS || (entry.notNowCount ?? 0) >= STALLED_NOT_NOW_COUNT,
      )
      .sort((a, b) => a.entry.since - b.entry.since);
  }

  /** Nudges stalled threads that are due, one message per session. Returns how many threads. */
  async check(): Promise<number> {
    if (this.checking || this.deps.presence.status().active) return 0;
    this.checking = true;
    try {
      const now = this.now();
      const nudged = await this.loadNudged();
      // A thread with nothing waiting on the user any more starts its count over.
      const waiting = new Set(this.waitingEntries(now).map(nudgeKey));
      let changed = false;
      for (const key of nudged.keys()) {
        if (waiting.has(key)) continue;
        nudged.delete(key);
        changed = true;
      }
      const due = new Map<string, StalledEntry>();
      for (const item of this.stalledEntries(now)) {
        const key = nudgeKey(item.entry);
        const record = nudged.get(key);
        if (due.has(key) || (record && (record.count >= MAX_NUDGES_PER_THREAD || now - record.at < RENUDGE_MS)))
          continue;
        due.set(key, item);
      }
      if (due.size === 0) {
        if (changed) this.save(nudged);
        return 0;
      }
      for (const key of due.keys()) nudged.set(key, { at: now, count: (nudged.get(key)?.count ?? 0) + 1 });
      this.save(nudged);
      const bySession = new Map<string, StalledEntry[]>();
      for (const item of due.values()) {
        bySession.set(item.entry.sessionId, [...(bySession.get(item.entry.sessionId) ?? []), item]);
      }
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
      return due.size;
    } finally {
      this.checking = false;
    }
  }

  /** Waits for pending saves (tests). */
  async flush(): Promise<void> {
    await this.pendingWrite;
  }

  /** Questions and Your move results waiting on the user, not put in Later or held. */
  private waitingEntries(now: number): AttentionListEntry[] {
    return this.deps.listEntries().filter((entry) => isUsersMove(entry, now) && !this.deps.isHeld?.(entry));
  }

  private loadNudged(): Promise<Map<string, NudgeRecord>> {
    this.nudged ??= readFile(this.filePath, "utf-8")
      .then((text) => {
        const parsed = JSON.parse(text) as Record<string, Partial<NudgeRecord>>;
        return new Map(
          Object.entries(parsed).flatMap(([key, record]) =>
            Number.isFinite(record?.at) && Number.isFinite(record?.count)
              ? [[key, { at: record.at!, count: record.count! }] as const]
              : [],
          ),
        );
      })
      .catch((error) => {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT")
          console.warn("[attention-nudges] Unreadable record:", error);
        return new Map<string, NudgeRecord>();
      });
    return this.nudged;
  }

  private save(nudged: Map<string, NudgeRecord>): void {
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

/**
 * A question for the user, or a result whose next step is theirs, that does not wait on agents, is not
 * for information only, and was not put in Later (by Not now, or by a Later time still to come).
 */
function isUsersMove(entry: AttentionListEntry, now: number): boolean {
  if (entry.kind !== "question" && entry.kind !== "your-move") return false;
  if (entry.lane === "fyi" || entry.lane === "waiting" || entry.lane === "later") return false;
  const laterUntil = (entry as { laterUntil?: number }).laterUntil;
  if (typeof laterUntil === "number" && laterUntil > now) return false;
  return entry.label?.waits !== "not-yet";
}

/** Nudges count per thread, so a replaced question keeps its thread's count. */
function nudgeKey(entry: AttentionListEntry): string {
  return `${entry.sessionId}:${entry.thread ?? entry.ref ?? entry.title}`;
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
