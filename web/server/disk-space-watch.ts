/**
 * Warns before a machine's disk is full. A full disk stops every write on it,
 * Takode's own included, and once nobody noticed until 95%: finished work had
 * left hundreds of gigabytes in two days.
 *
 * The first warning goes to a leader, which can have the space cleared: the one
 * whose sessions were most active on that machine, so likely the one whose work
 * fills it. When little is left, the user's phone rings too. Takode deletes
 * nothing itself.
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { DISK_SPACE_MESSAGE_SOURCE, DISK_SPACE_MESSAGE_TAG } from "../shared/disk-space.js";
import type { CliLauncher } from "./cli-launcher.js";
import type { PushoverNotifier } from "./pushover.js";
import { maySound } from "./quiet-mode.js";
import { describeMachine } from "./remote-host/machines.js";
import { LOCAL_HOST_ID } from "./remote-host/host-registry.js";
import { machineFor } from "./remote-host/session-machine.js";
import type { SdkSessionInfo } from "./session-info.js";
import type { WsBridge } from "./ws-bridge.js";

const GB = 2 ** 30;
const HOUR_MS = 3_600_000;
const CHECK_INTERVAL_MS = 5 * 60_000;
/** A disk with less than this left is low. The share alone would warn about a huge disk with terabytes left. */
const LOW = { share: 0.2, bytes: 200 * GB };
/** With less than this left, the user's phone rings too. */
const URGENT = { share: 0.1, bytes: 100 * GB };
/** A disk that would be full this soon at its recent pace is low too, however much is left. */
const FULL_WITHIN_HOURS = 24;
const PACE_WINDOW_MS = 6 * HOUR_MS;
/** One large copy must not look like a pace. */
const MIN_PACE_MS = 3 * HOUR_MS;
/** A disk that recovered is warned about again only after this long, so one hovering at a limit does not repeat it. */
const FORGET_AFTER_MS = 12 * HOUR_MS;
const FOLDERS_LISTED = 12;

export interface DiskSpace {
  totalBytes: number;
  freeBytes: number;
}

/** Data written to a folder in the last day that is still there. */
export interface FolderGrowth {
  folder: string;
  bytes: number;
}

/** A leader and how many of its sessions were active on the machine in the last day, most first. */
export interface LeaderActivity {
  sessionId: string;
  sessionNum: number | null;
  sessions: number;
}

export interface DiskSpaceWatchDeps {
  /** Every machine by host ID, `local` for this one. */
  machines: () => Promise<string[]>;
  machineName: (hostId: string) => string;
  /** Rejects for a machine that can't be asked now. */
  readSpace: (hostId: string) => Promise<DiskSpace>;
  readGrowth: (hostId: string) => Promise<FolderGrowth[]>;
  leaders: (hostId: string) => LeaderActivity[];
  tellLeader: (sessionId: string, message: string) => void;
  ringPhone: (alert: { title: string; body: string; path: string }) => void;
  maySound: () => boolean;
  /** Keeps what was already said, so a restart does not repeat it. */
  filePath?: string;
  now?: () => number;
}

type Level = "low" | "urgent";

interface Warned {
  level: Level;
  at: number;
  /** The phone rang for it. */
  rang?: boolean;
}

export class DiskSpaceWatch {
  private timer: ReturnType<typeof setInterval> | null = null;
  private checking = false;
  private readonly samples = new Map<string, Array<{ at: number; usedBytes: number }>>();
  private warned: Record<string, Warned> | null = null;
  private readonly filePath: string;
  private readonly now: () => number;

  constructor(private readonly deps: DiskSpaceWatchDeps) {
    this.filePath = deps.filePath ?? join(homedir(), ".companion", "disk-space-warnings.json");
    this.now = deps.now ?? Date.now;
  }

  start(): void {
    this.timer ??= setInterval(() => void this.check(), CHECK_INTERVAL_MS);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async check(): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    try {
      this.warned ??= await this.load();
      await Promise.all((await this.deps.machines()).map((hostId) => this.checkMachine(hostId, this.warned!)));
    } catch (error) {
      console.error("[disk-space] Check failed:", error);
    } finally {
      this.checking = false;
    }
  }

  private async checkMachine(hostId: string, warned: Record<string, Warned>): Promise<void> {
    // One that is offline is asked again next time.
    const space = await this.deps.readSpace(hostId).catch(() => null);
    if (!space) return;
    const hoursLeft = this.hoursUntilFull(hostId, space);
    const level = levelOf(space, hoursLeft);
    const before = warned[hostId];
    if (!level) {
      if (!before || this.now() - before.at < FORGET_AFTER_MS) return;
      delete warned[hostId];
      await this.save(warned);
      return;
    }

    const leaders = this.deps.leaders(hostId);
    const name = this.deps.machineName(hostId);
    const news = !before || (before.level === "low" && level === "urgent");
    const after: Warned = news ? { level, at: this.now() } : { ...before };
    if (news) {
      console.warn(`[disk-space] ${name}: ${describeSpace(space)}; telling ${leaders[0]?.sessionId ?? "the user"}`);
      if (leaders[0]) {
        const growth = await this.deps.readGrowth(hostId).catch((error) => {
          console.warn(`[disk-space] Could not list what was written on ${name}:`, error);
          return [];
        });
        this.deps.tellLeader(leaders[0].sessionId, leaderMessage(name, space, hoursLeft, growth, leaders));
      }
    }
    // In quiet mode it rings once that ends, if the disk is still that full.
    if ((level === "urgent" || !leaders[0]) && !after.rang && this.deps.maySound()) {
      after.rang = true;
      this.deps.ringPhone({
        title: `Disk nearly full on ${name}`,
        body: `${describeSpace(space)}.${leaders[0] ? " A leader was asked to make room." : ""}`,
        path: leaders[0] ? `/#/session/${leaders[0].sessionId}` : "/#/settings",
      });
    }
    if (!news && after.rang === before.rang) return;
    warned[hostId] = after;
    await this.save(warned);
  }

  /** At the pace of the last hours; null when that is not known or nothing is filling up. */
  private hoursUntilFull(hostId: string, space: DiskSpace): number | null {
    const at = this.now();
    const usedBytes = space.totalBytes - space.freeBytes;
    const samples = (this.samples.get(hostId) ?? []).filter((sample) => at - sample.at <= PACE_WINDOW_MS);
    this.samples.set(hostId, [...samples, { at, usedBytes }]);
    const [oldest] = samples;
    if (!oldest || at - oldest.at < MIN_PACE_MS || usedBytes <= oldest.usedBytes) return null;
    return (space.freeBytes / (usedBytes - oldest.usedBytes)) * ((at - oldest.at) / HOUR_MS);
  }

  private async load(): Promise<Record<string, Warned>> {
    try {
      return JSON.parse(await readFile(this.filePath, "utf-8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        console.warn("[disk-space] Unreadable record of earlier warnings, starting without it:", error);
      }
      return {};
    }
  }

  private async save(warned: Record<string, Warned>): Promise<void> {
    try {
      await mkdir(dirname(this.filePath), { recursive: true });
      await writeFile(`${this.filePath}.tmp`, JSON.stringify(warned));
      await rename(`${this.filePath}.tmp`, this.filePath);
    } catch (error) {
      // Likely on a full disk: a restart then repeats the warning.
      console.warn("[disk-space] Could not record the warning:", error);
    }
  }
}

function levelOf(space: DiskSpace, hoursLeft: number | null): Level | null {
  const under = ({ share, bytes }: typeof LOW) => space.freeBytes < Math.min(space.totalBytes * share, bytes);
  if (under(URGENT)) return "urgent";
  return under(LOW) || (hoursLeft !== null && hoursLeft < FULL_WITHIN_HOURS) ? "low" : null;
}

function describeSpace({ totalBytes, freeBytes }: DiskSpace): string {
  const used = Math.round((1 - freeBytes / totalBytes) * 100);
  return `${Math.round(freeBytes / GB)} of ${Math.round(totalBytes / GB)} GB left (${used}% full)`;
}

function leaderMessage(
  machine: string,
  space: DiskSpace,
  hoursLeft: number | null,
  growth: FolderGrowth[],
  leaders: LeaderActivity[],
): string {
  const pace =
    hoursLeft === null
      ? ""
      : ` At the pace of the last hours it is full in about ${Math.max(1, Math.round(hoursLeft))} h.`;
  const parts = [
    `${DISK_SPACE_MESSAGE_TAG} \`${machine}\`: ${describeSpace(space)}.${pace}`,
    "Once it is full, every write there fails, Takode's own included. Have room made before that: you got this because your sessions were the most active on that machine in the last day. Find out what fills it, have your workers clear what they can make again (old attempts, frames, copies, scratch in /tmp), and ask other leaders about theirs with `takode send`. Anything that can't be made again needs the user's approval before it goes. Then tell the user briefly what happened.",
  ];
  if (growth.length > 0) {
    const lines = growth.map(({ folder, bytes }) => `- ${(bytes / GB).toFixed(1)} GB \`${folder}\``);
    parts.push(["Written in the last 24 hours and still there (files over 1 MB):", ...lines].join("\n"));
    if (growth.some(({ folder }) => folder.endsWith(".companion/uploads")))
      parts.push(
        "`~/.companion/uploads` holds the user's own originals. Never delete anything there: tell the user, who can do so in Settings > Sessions > Uploaded Files.",
      );
  }
  const others = leaders.slice(1, 5).filter((leader) => leader.sessionNum !== null);
  if (others.length > 0) {
    const list = others.map(({ sessionNum, sessions }) => `#${sessionNum} (${sessions})`).join(", ");
    parts.push(`Other leaders whose sessions were active there, with how many: ${list}.`);
  }
  return parts.join("\n\n");
}

/** The leaders behind the sessions active on a machine in the last day; without any, those active anywhere. */
export function leadersActiveOn(
  hostId: string,
  sessions: readonly SdkSessionInfo[],
  now: number,
): Array<{ sessionId: string; sessions: number }> {
  const byId = new Map(sessions.map((session) => [session.sessionId, session]));
  const leaderOf = (session: SdkSessionInfo | undefined): SdkSessionInfo | undefined => {
    // A batch item belongs to the worker that runs the batch, and that one to its leader.
    for (let depth = 0; session && depth < 5; depth++) {
      if (session.isOrchestrator) return session;
      session = byId.get(session.batchItem?.ownerSessionId ?? session.herdedBy ?? "");
    }
    return undefined;
  };
  const count = (counts: (session: SdkSessionInfo) => boolean) => {
    const totals = new Map<string, number>();
    for (const session of sessions) {
      if (now - (session.lastActivityAt ?? session.createdAt) > 24 * HOUR_MS || !counts(session)) continue;
      const leader = leaderOf(session);
      if (leader && !leader.archived) totals.set(leader.sessionId, (totals.get(leader.sessionId) ?? 0) + 1);
    }
    return [...totals]
      .map(([sessionId, active]) => ({ sessionId, sessions: active }))
      .sort((a, b) => b.sessions - a.sessions);
  };
  const there = count((session) => (session.hostId ?? LOCAL_HOST_ID) === hostId);
  return there.length > 0 ? there : count(() => true);
}

/** Room on the disk that holds Takode's folder and its sessions' work. */
async function readSpace(hostId: string): Promise<DiskSpace> {
  const { stdout } = await machineOf(hostId).exec("df -Pk ~/.companion | tail -1", { cwd: "/" });
  const [total, , free] = stdout.trim().split(/\s+/).slice(1).map(Number);
  if (!total || !Number.isFinite(free)) throw new Error(`Unexpected df output: ${stdout}`);
  return { totalBytes: total * 1024, freeBytes: free! * 1024 };
}

/**
 * Sums the home folder's files over 1 MB changed in the last day by folder, two levels down. Walks
 * the whole disk, so it runs at the lowest priority. macOS asks the user before anything reads their
 * documents and media, so those are left out there.
 */
export const GROWTH_COMMAND = [
  "low='nice -n 19'; command -v ionice >/dev/null && low=\"$low ionice -c3\"",
  'skip=; [ "$(uname)" = Darwin ] && skip="Library Desktop Documents Downloads Movies Music Pictures"',
  'set --; for name in $skip; do set -- "$@" -path "$HOME/$name" -prune -o; done',
  '$low find "$HOME" -xdev "$@" -type f -size +2048 -mtime -1 -exec du -k {} + 2>/dev/null',
].join("\n");

async function readGrowth(hostId: string): Promise<FolderGrowth[]> {
  const sum = `awk -F '\\t' -v home="$HOME/" '{ rest = substr($2, length(home) + 1); n = split(rest, part, "/"); folder = part[1]; if (n > 2) folder = folder "/" part[2]; if (n > 1) kb[folder] += $1 } END { for (folder in kb) print kb[folder] "\\t~/" folder }'`;
  const { stdout } = await machineOf(hostId).exec(
    `{ ${GROWTH_COMMAND}\n} | ${sum} | sort -rn | head -${FOLDERS_LISTED}`,
    { cwd: "/", timeout: 20 * 60_000 },
  );
  return stdout
    .split("\n")
    .map((line) => line.split("\t"))
    .filter(([kb, folder]) => folder && Number(kb) * 1024 >= GB)
    .map(([kb, folder]) => ({ folder: folder!, bytes: Number(kb) * 1024 }));
}

function machineOf(hostId: string) {
  return machineFor(hostId === LOCAL_HOST_ID ? null : hostId);
}

export function startDiskSpaceWatch(server: {
  launcher: CliLauncher;
  wsBridge: WsBridge;
  pushoverNotifier: PushoverNotifier;
  hosts: { list: () => Promise<Array<{ id: string }>> };
}): DiskSpaceWatch {
  const { launcher, wsBridge, pushoverNotifier, hosts } = server;
  const watch = new DiskSpaceWatch({
    machines: async () => [LOCAL_HOST_ID, ...(await hosts.list()).map(({ id }) => id)],
    machineName: (hostId) => describeMachine(hostId === LOCAL_HOST_ID ? null : hostId)?.name ?? hostId,
    readSpace,
    readGrowth,
    leaders: (hostId) =>
      leadersActiveOn(hostId, launcher.listSessions(), Date.now()).map((leader) => ({
        ...leader,
        sessionNum: launcher.getSessionNum(leader.sessionId) ?? null,
      })),
    tellLeader: (sessionId, message) => void wsBridge.injectUserMessage(sessionId, message, DISK_SPACE_MESSAGE_SOURCE),
    ringPhone: (alert) => void pushoverNotifier.sendReminder(alert),
    maySound,
  });
  watch.start();
  return watch;
}
