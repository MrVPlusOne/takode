/**
 * Whether the user is around, for agents deciding whether to wait for an answer.
 *
 * What counts is something the user did: a tap, click or key press in a Takode window (the browser
 * reports one at most once a minute, naming its kind of device) or a message in any session. A screen
 * left open is not presence. Each activity counts the following ten minutes as online time, so the
 * record is a list of online stretches over the last 30 days. From it come how long ago the user was
 * last active and on which device, how much online time passed since a given moment (an attention item
 * that sat through hours of the user's online time is stuck, not unseen), and the hours the user is
 * usually away. The user can also say they are away until a time (`takode user away`), which every
 * session sees in the same status line.
 *
 * Kept in `~/.companion/user-presence.json`, written a few seconds after changes.
 */

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export type DeviceKind = "phone" | "tablet" | "desktop";

export const DEVICE_KINDS: readonly DeviceKind[] = ["phone", "tablet", "desktop"];

/** An activity counts the user as online for this long after it. */
export const ONLINE_TAIL_MS = 10 * 60_000;
/** How much history the online record keeps. */
export const PRESENCE_HISTORY_MS = 30 * 24 * 3_600_000;
/** A declared away time that passed without the user coming back is dropped this long after it. */
const AWAY_STALE_MS = 12 * 3_600_000;
/** Fewer days with activity than this cannot show the usual away hours. */
const MIN_DAYS_FOR_HABITS = 5;
/** An hour of the day counts as usually away when the user was online in it on fewer than this share of days. */
const AWAY_HOUR_SHARE = 0.2;
const SAVE_DELAY_MS = 5_000;
const DEFAULT_FILE = join(homedir(), ".companion", "user-presence.json");

export interface AwayState {
  /** When the user said they were leaving. */
  since: number;
  /** When they expect to be back. */
  until: number;
  /** What they said, such as what they want to decide on return. */
  note?: string;
}

export interface UserStatus {
  /** The user's latest activity (tap, key press or message), or null when none is known. */
  lastActiveAt: number | null;
  /** The kind of device of the latest browser activity. */
  lastDevice: DeviceKind | null;
  /** Active within the last ten minutes. */
  active: boolean;
  /** A declared absence that still applies. */
  away: AwayState | null;
  /** The hours of the day the user is usually away, local server time, `toHour` exclusive. */
  usualAway: { fromHour: number; toHour: number } | null;
}

interface PresenceRecord {
  version: 1;
  /** Online stretches, oldest first, not overlapping. */
  intervals: Array<[number, number]>;
  lastByDevice: Partial<Record<DeviceKind, number>>;
  away?: AwayState;
  /** Set once past messages have been read into the record (`backfill`). */
  backfilled?: boolean;
}

export interface UserPresenceDeps {
  /** The user's latest message in any session; messages count as activity too. */
  getLastUserMessageAt?: () => number;
  filePath?: string;
  now?: () => number;
}

export class UserPresence {
  private record: PresenceRecord = { version: 1, intervals: [], lastByDevice: {} };
  private readonly filePath: string;
  private readonly now: () => number;
  private pendingWrite: Promise<void> = Promise.resolve();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly deps: UserPresenceDeps = {}) {
    this.filePath = deps.filePath ?? DEFAULT_FILE;
    this.now = deps.now ?? Date.now;
  }

  /** Reads the saved record; an unreadable one starts over, losing only history. */
  async load(): Promise<void> {
    try {
      const parsed = JSON.parse(await readFile(this.filePath, "utf-8")) as Partial<PresenceRecord>;
      this.record = {
        version: 1,
        intervals: Array.isArray(parsed.intervals) ? parsed.intervals.filter(isInterval) : [],
        lastByDevice: parsed.lastByDevice && typeof parsed.lastByDevice === "object" ? parsed.lastByDevice : {},
        ...(isAway(parsed.away) ? { away: parsed.away } : {}),
        ...(parsed.backfilled === true ? { backfilled: true } : {}),
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        console.warn("[user-presence] Unreadable record, starting over:", error);
      }
    }
  }

  /** A tap, click or key press in a Takode window, or a message. */
  recordActivity(at = this.now(), device?: DeviceKind): void {
    addOnlineStretch(this.record.intervals, at);
    if (device) this.record.lastByDevice[device] = Math.max(this.record.lastByDevice[device] ?? 0, at);
    this.scheduleSave();
  }

  /** Whether past messages still need to be read in (see `backfill`). */
  needsBackfill(): boolean {
    return this.record.backfilled !== true;
  }

  /** Adds the times of the user's past messages, once, so habits and online time start with history. */
  backfill(messageTimes: readonly number[]): void {
    const since = this.now() - PRESENCE_HISTORY_MS;
    for (const at of [...messageTimes].sort((a, b) => a - b)) {
      if (at >= since) addOnlineStretch(this.record.intervals, at);
    }
    this.record.backfilled = true;
    this.scheduleSave();
  }

  /** The user's online time between `from` and `to`. */
  onlineMsBetween(from: number, to = this.now()): number {
    let total = 0;
    for (const [start, end] of this.record.intervals) {
      const overlap = Math.min(end, to) - Math.max(start, from);
      if (overlap > 0) total += overlap;
    }
    return total;
  }

  setAway(until: number, note?: string): AwayState {
    const away: AwayState = { since: this.now(), until, ...(note?.trim() ? { note: note.trim() } : {}) };
    this.record.away = away;
    this.scheduleSave();
    return away;
  }

  /** Ends a declared absence. Returns whether there was one. */
  clearAway(): boolean {
    if (!this.record.away) return false;
    delete this.record.away;
    this.scheduleSave();
    return true;
  }

  status(): UserStatus {
    const now = this.now();
    const devices = DEVICE_KINDS.filter((device) => this.record.lastByDevice[device] !== undefined);
    const lastDevice = devices.reduce<DeviceKind | null>(
      (latest, device) =>
        latest === null || this.record.lastByDevice[device]! > this.record.lastByDevice[latest]! ? device : latest,
      null,
    );
    const lastBrowser = lastDevice ? this.record.lastByDevice[lastDevice]! : 0;
    const lastActiveAt = Math.max(lastBrowser, this.deps.getLastUserMessageAt?.() ?? 0) || null;
    return {
      lastActiveAt,
      lastDevice,
      active: lastActiveAt !== null && now - lastActiveAt < ONLINE_TAIL_MS,
      away: this.currentAway(lastActiveAt, now),
      usualAway: usualAwayHours(this.record.intervals, now),
    };
  }

  /** Waits for pending saves (tests and shutdown). */
  async flush(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
      this.save();
    }
    await this.pendingWrite;
  }

  /**
   * A declared absence applies until its time; after that only while the user has not come back,
   * and at most twelve hours. Activity during it (a glance at the phone at night) does not end it.
   */
  private currentAway(lastActiveAt: number | null, now: number): AwayState | null {
    const away = this.record.away;
    if (!away) return null;
    if (now < away.until) return away;
    const cameBack = lastActiveAt !== null && lastActiveAt >= away.until;
    if (cameBack || now >= away.until + AWAY_STALE_MS) {
      this.clearAway();
      return null;
    }
    return away;
  }

  private scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.save();
    }, SAVE_DELAY_MS);
    this.saveTimer.unref?.();
  }

  private save(): void {
    const cutoff = this.now() - PRESENCE_HISTORY_MS;
    this.record.intervals = this.record.intervals.filter(([, end]) => end >= cutoff);
    const text = `${JSON.stringify(this.record)}\n`;
    this.pendingWrite = this.pendingWrite
      .then(async () => {
        await mkdir(dirname(this.filePath), { recursive: true });
        const temp = `${this.filePath}.tmp`;
        await writeFile(temp, text, "utf-8");
        await rename(temp, this.filePath);
      })
      .catch((error) => console.error("[user-presence] Save failed:", error));
  }
}

/** Marks `[at, at + ONLINE_TAIL_MS)` online, merging with the stretch it touches. */
function addOnlineStretch(intervals: Array<[number, number]>, at: number): void {
  const end = at + ONLINE_TAIL_MS;
  const last = intervals[intervals.length - 1];
  if (!last || at > last[1]) {
    intervals.push([at, end]);
    return;
  }
  if (at >= last[0]) {
    last[1] = Math.max(last[1], end);
    return;
  }
  // Out of order (a late report or a backfill after live activity): insert and merge.
  intervals.push([at, end]);
  intervals.sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [];
  for (const interval of intervals) {
    const previous = merged[merged.length - 1];
    if (previous && interval[0] <= previous[1]) previous[1] = Math.max(previous[1], interval[1]);
    else merged.push([interval[0], interval[1]]);
  }
  intervals.splice(0, intervals.length, ...merged);
}

/**
 * The longest run of hours (wrapping past midnight) in which the user was online on fewer than a fifth
 * of the days with any activity, when at least three hours long; null with under five days of history.
 */
export function usualAwayHours(
  intervals: ReadonlyArray<[number, number]>,
  now: number,
): { fromHour: number; toHour: number } | null {
  const daysByHour = Array.from({ length: 24 }, () => new Set<string>());
  const activeDays = new Set<string>();
  for (const [start, end] of intervals) {
    if (end < now - PRESENCE_HISTORY_MS) continue;
    for (let at = start; at < end; at = nextHourStart(at)) {
      const date = new Date(at);
      const day = date.toDateString();
      activeDays.add(day);
      daysByHour[date.getHours()]!.add(day);
    }
  }
  if (activeDays.size < MIN_DAYS_FOR_HABITS) return null;
  const away = daysByHour.map((days) => days.size / activeDays.size < AWAY_HOUR_SHARE);
  if (away.every(Boolean)) return null;
  let best: { fromHour: number; length: number } | null = null;
  // Start only where a run begins, then walk it around the clock.
  for (let hour = 0; hour < 24; hour++) {
    if (!away[hour] || away[(hour + 23) % 24]) continue;
    let length = 0;
    while (length < 24 && away[(hour + length) % 24]) length++;
    if (!best || length > best.length) best = { fromHour: hour, length };
  }
  if (!best || best.length < 3) return null;
  return { fromHour: best.fromHour, toHour: (best.fromHour + best.length) % 24 };
}

function nextHourStart(at: number): number {
  const date = new Date(at);
  date.setMinutes(60, 0, 0);
  return date.getTime();
}

/**
 * One line for agents: whether the user is active, how long since they were and on which device, a
 * declared absence and the usual away hours. Example: "The user has been inactive for 48m (last on
 * desktop); usually away 3 AM-10 AM."
 */
export function describeUserStatus(status: UserStatus, now: number): string {
  const device = status.lastDevice ? ` on ${status.lastDevice}` : "";
  const habits = status.usualAway
    ? `; usually away ${formatHour(status.usualAway.fromHour)}-${formatHour(status.usualAway.toHour)}`
    : "";
  if (status.away) {
    const { since, until, note } = status.away;
    const back =
      until > now ? `until about ${formatTime(until, now)}` : `and expected back at ${formatTime(until, now)}`;
    const glance =
      status.lastActiveAt !== null && status.lastActiveAt > since
        ? `, though they were active ${formatAgo(now - status.lastActiveAt)} ago${device}`
        : "";
    const said = note ? ` They said: "${note}"` : "";
    return `The user said at ${formatTime(since, now)} they are away ${back}${glance}${habits}.${said}`;
  }
  if (status.lastActiveAt === null) return `No activity from the user is known yet${habits}.`;
  const ago = formatAgo(now - status.lastActiveAt);
  if (status.active) return `The user is active now (${ago} ago${device})${habits}.`;
  return `The user has been inactive for ${ago} (last${device ? device : " seen"})${habits}.`;
}

function formatAgo(ms: number): string {
  const minutes = Math.max(1, Math.floor(ms / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return minutes % 60 && hours < 10 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

function formatHour(hour: number): string {
  if (hour === 0) return "midnight";
  if (hour === 12) return "noon";
  return hour < 12 ? `${hour} AM` : `${hour - 12} PM`;
}

/** "10:00 AM" today, "Tue 10:00 AM" on another day within a week, else "Dec 21 10:00 AM". */
export function formatTime(at: number, now: number): string {
  const date = new Date(at);
  const time = date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  if (date.toDateString() === new Date(now).toDateString()) return time;
  const days = Math.abs(at - now) / (24 * 3_600_000);
  const day =
    days < 6
      ? date.toLocaleDateString("en-US", { weekday: "short" })
      : date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return `${day} ${time}`;
}

function isInterval(value: unknown): value is [number, number] {
  return Array.isArray(value) && value.length === 2 && value.every(Number.isFinite) && value[0] <= value[1];
}

function isAway(value: unknown): value is AwayState {
  const away = value as AwayState | undefined;
  return !!away && Number.isFinite(away.since) && Number.isFinite(away.until);
}
