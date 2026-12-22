import { serverWorkAdmission } from "./server-work-admission.js";
import type { WsBridge } from "./ws-bridge.js";
import type {
  SessionTimer,
  SessionTimerFile,
  TimerCheckResult,
  TimerCreateInput,
  TimerReminder,
} from "./timer-types.js";
import type { TimerEventReader } from "./timer-event-reader.js";
import type { BrowserIncomingMessage } from "./session-types.js";
import { parseDuration, resolveTimerSchedule } from "./timer-parse.js";
import * as timerStore from "./timer-store.js";
import { normalizeThreadTarget } from "../shared/thread-routing.js";
import { normalizeThreadRoute } from "./thread-routing-metadata.js";
import { middleTruncate } from "../shared/host-exec.js";
import {
  describeDoneSteps,
  describeMissingSteps,
  formatTimerSpan,
  type TimerCondition,
  type TimerConditionState,
} from "../shared/timer-events.js";

const SWEEP_INTERVAL_MS = 5_000;
const MAX_TIMERS_PER_SESSION = 50;
const LATE_TIMER_THRESHOLD_MS = 5 * 60_000;
const LOG_TAG = "[timer-manager]";
/** A check's first "not yet" reminder comes after this many checks unless the session sets a time. */
const DEFAULT_CHECKS_BEFORE_REMINDER = 10;
const MIN_REMINDER_MS = 60_000;
const MIN_CHECK_INTERVAL_MS = 60_000;
/** A check running longer is stopped and counts as not passed. */
const CHECK_TIMEOUT_MS = 2 * 60_000;
/** Output shown in a wake message: this many characters, half from each end. */
const CHECK_MESSAGE_OUTPUT_CHARS = 2_000;

/** Runs timer checks on machines (in production `HostExec.check` through each machine's node). */
export interface TimerCheckRunner {
  /** Where a session's check runs: the named machine, or the session's own machine and folder. */
  target(sessionId: string, host: string | undefined): Promise<{ host: string; cwd?: string }>;
  /** Runs as the session's own command, with its Takode identity, so a check may call `takode` or `quest`. */
  run(input: {
    sessionId: string;
    host: string;
    command: string;
    cwd?: string;
    timeoutMs: number;
  }): Promise<Omit<TimerCheckResult, "at">>;
}

interface TimerFireContext {
  scheduledFireAt: number;
  skippedCount?: number;
}

export interface TimerSweepResult {
  fired: Array<{
    sessionId: string;
    timerId: string;
    delivery: "sent" | "queued" | "paused_queued" | "dropped" | "no_session";
  }>;
  skipped: Array<{
    sessionId: string;
    timerId: string;
    reason: "session_paused";
  }>;
}

export class TimerManager {
  /** In-memory cache: sessionId -> SessionTimerFile */
  private sessions = new Map<string, SessionTimerFile>();
  private pendingWrites = new Set<Promise<void>>();
  private writeFailures = new Map<string, unknown>();
  private writeChains = new Map<string, Promise<void>>();
  private sweepTimer: ReturnType<typeof setInterval> | null = null;
  /** `sessionId:timerId` of checks running now, so a slow check is never started twice. */
  private runningChecks = new Set<string>();
  /** Whether event waits are being read now; a slow read is not started again by the next sweep. */
  private readingEvents = false;

  constructor(
    private wsBridge: WsBridge,
    private checks: TimerCheckRunner | null = null,
    private events: Pick<TimerEventReader, "read"> | null = null,
  ) {}

  // ── Lifecycle ──────────────────────────────────────────────────────────────

  /** Load all timer files from disk and start the sweep loop. Called at server startup. */
  async startAll(): Promise<void> {
    const sessionIds = await timerStore.listTimerSessions();
    let loaded = 0;
    for (const sid of sessionIds) {
      const data = await timerStore.loadTimers(sid);
      if (data.timers.length > 0) {
        this.sessions.set(sid, data);
        loaded++;
      }
    }
    if (loaded > 0) {
      console.log(`${LOG_TAG} Loaded timers for ${loaded} session(s)`);
    }

    this.startSweep();
  }

  /** Stop the sweep loop and clear in-memory state. Called on shutdown. */
  destroy(): void {
    this.stopDispatch();
    this.sessions.clear();
  }

  /** Stop firing while retaining timers and accepted writes for the persistence barrier. */
  stopDispatch(): void {
    this.stopSweep();
  }

  /** Wait for accepted timer changes and retain failures instead of exiting with lost firings. */
  async flush(): Promise<void> {
    while (this.pendingWrites.size) await Promise.allSettled([...this.pendingWrites]);
    if (this.writeFailures.size) throw new AggregateError([...this.writeFailures.values()], "Unsaved timer state");
  }

  // ── CRUD ───────────────────────────────────────────────────────────────────

  /**
   * Create a new timer for a session. Returns the created timer.
   *
   * A timer with a check runs it once right away: a check that cannot run, or
   * whose command is missing (exit 126/127), is refused with its output, and
   * one that already passes is returned with that result but not kept, since
   * there is nothing to wait for. The same goes for events (`when`) that
   * already hold; an event that can never happen is refused.
   */
  async createTimer(sessionId: string, input: TimerCreateInput): Promise<SessionTimer> {
    const title = input.title?.trim();
    if (!title) throw new Error("Timer title is required");
    const threadTarget = typeof input.threadKey === "string" ? normalizeThreadTarget(input.threadKey) : null;
    if (input.threadKey !== undefined && !threadTarget) {
      throw new Error("Timer thread must be main, q-N or t-N");
    }

    const schedule = resolveTimerSchedule(input);
    if (schedule.nextFireAt !== null && !Number.isFinite(schedule.nextFireAt)) {
      throw new Error("Invalid timer schedule: non-finite fire time");
    }
    if (schedule.conditions && (input.check !== undefined || input.host !== undefined)) {
      throw new Error("--when waits for events by itself; --check and --host go with --every");
    }
    const reminder = resolveReminder(input, schedule);

    const check = input.check !== undefined ? await this.firstCheck(sessionId, input, schedule) : undefined;
    const createdAt = Date.now();
    const waitsFor = schedule.conditions && (await this.firstReading(sessionId, schedule.conditions, createdAt));

    // Read after the waits above: another timer ending meanwhile may have replaced the session's file.
    const file = await this.getOrCreateFile(sessionId);
    if (file.timers.length >= MAX_TIMERS_PER_SESSION) {
      throw new Error(`Timer limit reached (max ${MAX_TIMERS_PER_SESSION} per session)`);
    }
    // A check that already passes, or events that already hold, leave nothing to wait for: report it without a timer.
    const kept = check ? check.lastResult?.exitCode !== 0 : !waitsFor || !allHold(waitsFor);
    const id = `t${kept ? file.nextId++ : file.nextId}`;

    const timer: SessionTimer = {
      id,
      sessionId,
      ...(threadTarget ? { threadKey: threadTarget.threadKey } : {}),
      title,
      description: input.description?.trim() ?? "",
      type: schedule.type,
      originalSpec: schedule.originalSpec,
      nextFireAt: schedule.nextFireAt,
      intervalMs: schedule.intervalMs,
      createdAt,
      fireCount: 0,
      ...(check ? { check } : {}),
      ...(waitsFor ? { waitsFor } : {}),
      ...(reminder ? { reminder } : {}),
    };
    if (!kept) return timer;

    file.timers.push(timer);
    await this.persistSessionNow(sessionId);
    this.broadcastTimers(sessionId);

    console.log(
      `${LOG_TAG} Created timer ${id} for session ${sessionId.slice(0, 8)} ` +
        `(${timer.type}, ${timer.nextFireAt === null ? timer.originalSpec : `fires ${new Date(timer.nextFireAt).toISOString()}`})`,
    );

    return timer;
  }

  /** Cancel (delete) a timer. Returns true if found and removed.
   *  Injects a message into the session so the agent knows the user cancelled it,
   *  unless `notify` is false because the caller tells the session itself. */
  async cancelTimer(sessionId: string, timerId: string, options: { notify?: boolean } = {}): Promise<boolean> {
    const file = this.sessions.get(sessionId);
    if (!file) return false;

    const idx = file.timers.findIndex((t) => t.id === timerId);
    if (idx === -1) return false;

    const timer = file.timers[idx];
    file.timers.splice(idx, 1);
    await this.persistAndEvictIfEmptyNow(sessionId);
    this.broadcastTimers(sessionId);

    console.log(`${LOG_TAG} Cancelled timer ${timerId} for session ${sessionId.slice(0, 8)}`);
    if (options.notify === false) return true;
    // Notify the agent that the user manually cancelled this timer
    const content = `[⏰ Timer ${timerId} cancelled] ${timer.title}`;
    this.wsBridge.injectUserMessage(
      sessionId,
      content,
      { sessionId: `timer:${timerId}`, sessionLabel: `Timer ${timerId}` },
      undefined,
      normalizeThreadRoute(timer.threadKey) ?? undefined,
    );
    return true;
  }

  /** List all active timers for a session. */
  listTimers(sessionId: string): SessionTimer[] {
    return this.sessions.get(sessionId)?.timers ?? [];
  }

  /** Return sessions with at least one due timer. Future timers and event waits remain scheduled. */
  getDueTimerSessionIds(now = Date.now()): string[] {
    const sessionIds: string[] = [];
    for (const [sessionId, file] of this.sessions) {
      if (file.timers.some((timer) => timer.nextFireAt !== null && timer.nextFireAt <= now)) {
        sessionIds.push(sessionId);
      }
    }
    return sessionIds;
  }

  /** Run one immediate due-timer sweep. Used at startup so due timers do not wait for browser navigation. */
  async sweepDueTimersNow(now = Date.now()): Promise<TimerSweepResult> {
    return serverWorkAdmission.track(this.sweep(now), "timer sweep");
  }

  /** Cancel all timers for a session (on archive). Deletes persistence file. */
  async cancelAllTimers(sessionId: string): Promise<void> {
    const had = this.sessions.has(sessionId);
    this.sessions.delete(sessionId);

    await timerStore.deleteTimers(sessionId);

    if (had) {
      this.broadcastTimers(sessionId);
      console.log(`${LOG_TAG} Cancelled all timers for session ${sessionId.slice(0, 8)}`);
    }
  }

  /** Validate a new timer's check and run it once (see {@link createTimer}). */
  private async firstCheck(
    sessionId: string,
    input: TimerCreateInput,
    schedule: { type: SessionTimer["type"]; intervalMs?: number },
  ): Promise<NonNullable<SessionTimer["check"]>> {
    const command = input.check?.trim();
    if (!command) throw new Error("The check command is empty");
    if (schedule.type !== "recurring" || !schedule.intervalMs) throw new Error("A timer with a check needs --every");
    if (schedule.intervalMs < MIN_CHECK_INTERVAL_MS) throw new Error("A timer with a check runs at most every minute");
    if (!this.checks) throw new Error("Timer checks are not available on this server");
    const target = await this.checks.target(sessionId, input.host?.trim() || undefined);
    const result = await this.runCheck({ sessionId, ...target, command });
    if (result.error || result.exitCode === 126 || result.exitCode === 127) {
      const why = result.error ?? `exit ${result.exitCode}`;
      throw new Error(
        `The check could not run on ${target.host} (${why})${result.output ? `:\n${result.output}` : ""}`,
      );
    }
    return { command, ...target, checksSinceWake: 0, lastResult: result };
  }

  private async runCheck(input: {
    sessionId: string;
    host: string;
    command: string;
    cwd?: string;
  }): Promise<TimerCheckResult> {
    const result = await this.checks!.run({ ...input, timeoutMs: CHECK_TIMEOUT_MS });
    return { at: Date.now(), ...result };
  }

  /** Run a due timer's check, then wake the session if it passed or a reminder is due. */
  private async runDueCheck(sessionId: string, timerId: string): Promise<void> {
    const key = `${sessionId}:${timerId}`;
    const before = this.sessions.get(sessionId)?.timers.find((t) => t.id === timerId);
    if (!before?.check || this.runningChecks.has(key)) return;
    this.runningChecks.add(key);
    let result: TimerCheckResult;
    try {
      const { host, command, cwd } = before.check;
      result = await this.runCheck({ sessionId, host, command, cwd });
    } finally {
      this.runningChecks.delete(key);
    }
    // The timer may have been cancelled, or the server stopped, while it ran.
    const file = this.sessions.get(sessionId);
    const timer = file?.timers.find((t) => t.id === timerId);
    const check = timer?.check;
    if (!file || !timer || !check || serverWorkAdmission.isStopping()) return;
    check.lastResult = result;
    check.checksSinceWake++;
    const passed = result.exitCode === 0;
    const remind = !passed && takeReminder(timer, result.at);
    if (passed || remind) {
      this.injectTimerMessage(sessionId, timer, this.checkWakeContent(timer, passed), {
        scheduledFireAt: result.at,
      });
      timer.lastFiredAt = result.at;
      timer.fireCount++;
      if (passed) file.timers = file.timers.filter((t) => t.id !== timerId);
      else check.checksSinceWake = 0;
    }
    try {
      await this.persistAndEvictIfEmptyNow(sessionId);
    } catch (err) {
      console.error(`${LOG_TAG} Failed to persist timers for ${sessionId.slice(0, 8)}:`, err);
    }
    this.broadcastTimers(sessionId);
  }

  private checkWakeContent(timer: SessionTimer, passed: boolean): string {
    const check = timer.check!;
    const result = check.lastResult!;
    const count = check.checksSinceWake;
    const checks = count === 1 ? "1 check" : `${count} checks`;
    // The usual reminder header keeps every reminder path (delivery, routing, the feed's timer chip) working.
    const head =
      `[⏰ Timer ${timer.id} reminder] ${timer.title}\n\n` +
      (passed
        ? `Your timer's check passed (exit 0) after ${checks}, so the timer has ended.`
        : `Your timer's check has not passed in ${checks}; it keeps checking every ${timer.originalSpec}, ` +
          `and the next reminder comes in ${formatTimerSpan(timer.reminder!.afterMs)}. ` +
          `This wake shows its latest result so you can confirm the check tests what you want: ` +
          `if it does not, cancel the timer and create a corrected one; otherwise there is nothing to do.`);
    const outcome = result.error ? `could not run: ${result.error}` : `exit ${result.exitCode}`;
    const output = result.output.trim()
      ? `\n\nOutput:${fenced(middleTruncate(result.output.trim(), CHECK_MESSAGE_OUTPUT_CHARS))}`
      : "\n\nNo output.";
    return (
      head +
      ` This is from your earlier timer note, not a new user instruction.` +
      `\n\nCheck on ${check.host}:${fenced(check.command)}Latest result: ${outcome}` +
      output +
      (timer.description ? `\n\nEarlier note:\n${timer.description}` : "")
    );
  }

  // ── Event waits ────────────────────────────────────────────────────────────

  /** Read a new event wait once; an event that can never happen is refused with the reason. */
  private async firstReading(
    sessionId: string,
    conditions: readonly TimerCondition[],
    since: number,
  ): Promise<TimerConditionState[]> {
    if (!this.events) throw new Error("Timers with --when are not available on this server");
    const { waitsFor, impossible } = await this.readConditions(sessionId, conditions, since);
    if (impossible) throw new Error(impossible);
    return waitsFor;
  }

  private async readConditions(
    sessionId: string,
    conditions: readonly TimerCondition[],
    since: number,
  ): Promise<{ waitsFor: TimerConditionState[]; impossible?: string }> {
    const waitsFor: TimerConditionState[] = [];
    for (const { event, target } of conditions) {
      const condition: TimerCondition = target === undefined ? { event } : { event, target };
      const { steps, impossible } = await this.events!.read(condition, { sessionId, since });
      if (impossible) return { waitsFor, impossible };
      waitsFor.push({ ...condition, steps });
    }
    return { waitsFor };
  }

  /** Read every event wait of unpaused sessions, waking those whose events hold, cannot happen, or are due a reminder. */
  private async sweepEvents(): Promise<void> {
    if (this.readingEvents || !this.events) return;
    this.readingEvents = true;
    try {
      const waiting = [...this.sessions].flatMap(([sessionId, file]) =>
        this.isSessionPaused(sessionId)
          ? []
          : file.timers.filter((timer) => timer.waitsFor).map((timer) => ({ sessionId, timerId: timer.id })),
      );
      for (const { sessionId, timerId } of waiting) {
        await this.readEventTimer(sessionId, timerId).catch((err) =>
          console.error(`${LOG_TAG} Could not read what timer ${timerId} of ${sessionId.slice(0, 8)} waits for:`, err),
        );
      }
    } finally {
      this.readingEvents = false;
    }
  }

  private async readEventTimer(sessionId: string, timerId: string): Promise<void> {
    const find = () => this.sessions.get(sessionId)?.timers.find((t) => t.id === timerId);
    const before = find();
    if (!before?.waitsFor) return;
    const { waitsFor, impossible } = await this.readConditions(sessionId, before.waitsFor, before.createdAt);
    // The timer may have been cancelled, or the server stopped, meanwhile.
    const timer = find();
    if (!timer || serverWorkAdmission.isStopping()) return;

    const now = Date.now();
    const ended = impossible !== undefined || allHold(waitsFor);
    const changed = !impossible && JSON.stringify(timer.waitsFor) !== JSON.stringify(waitsFor);
    if (changed) timer.waitsFor = waitsFor;
    const remind = !ended && takeReminder(timer, now);
    if (!ended && !remind && !changed) return;

    if (ended || remind) {
      this.injectTimerMessage(sessionId, timer, eventWakeContent(timer, ended, impossible), { scheduledFireAt: now });
      timer.lastFiredAt = now;
      timer.fireCount++;
    }
    if (ended) {
      const file = this.sessions.get(sessionId)!;
      file.timers = file.timers.filter((t) => t.id !== timerId);
    }
    this.broadcastTimers(sessionId);
    await this.persistAndEvictIfEmptyNow(sessionId);
  }

  // ── Sweep ──────────────────────────────────────────────────────────────────

  private startSweep(): void {
    this.stopSweep();
    this.sweepTimer = setInterval(() => {
      void this.sweepDueTimersNow();
    }, SWEEP_INTERVAL_MS);
  }

  private stopSweep(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
  }

  /** Check all timers, fire any that are due. */
  private async sweep(now = Date.now()): Promise<TimerSweepResult> {
    const result: TimerSweepResult = { fired: [], skipped: [] };
    if (serverWorkAdmission.isStopping()) return result;
    // Reading events can take a Git fetch, which must not hold up timers due by the clock.
    void this.sweepEvents();

    for (const [sessionId, file] of this.sessions) {
      if (serverWorkAdmission.isStopping()) break;
      const toRemove = new Set<string>();
      let changed = false;

      for (const timer of file.timers) {
        const dueAt = timer.nextFireAt;
        if (dueAt === null || dueAt > now) continue;

        if (this.isSessionPaused(sessionId)) {
          result.skipped.push({ sessionId, timerId: timer.id, reason: "session_paused" });
          continue;
        }

        const fireContext =
          timer.type === "recurring" && timer.intervalMs && timer.intervalMs > 0
            ? this.resolveRecurringFireContext(dueAt, timer.intervalMs, now)
            : { scheduledFireAt: dueAt };
        if (timer.check && timer.intervalMs) {
          // The check, not the session, runs at each tick; it decides whether to wake the session.
          void this.runDueCheck(sessionId, timer.id);
          timer.nextFireAt = fireContext.scheduledFireAt + timer.intervalMs;
          changed = true;
          continue;
        }
        // Timer is due -- fire it.
        const delivery = this.fireTimer(sessionId, timer, fireContext);
        result.fired.push({ sessionId, timerId: timer.id, delivery });
        timer.lastFiredAt = now;
        timer.fireCount++;
        changed = true;

        if (timer.type === "recurring" && timer.intervalMs && timer.intervalMs > 0) {
          timer.nextFireAt = fireContext.scheduledFireAt + timer.intervalMs;
        } else {
          // One-shot (delay or at), or recurring with corrupt intervalMs: remove after firing
          toRemove.add(timer.id);
        }
      }

      if (toRemove.size > 0) {
        file.timers = file.timers.filter((t) => !toRemove.has(t.id));
      }

      if (changed) {
        try {
          await this.persistAndEvictIfEmptyNow(sessionId);
        } catch (err) {
          console.error(`${LOG_TAG} Failed to persist timers for ${sessionId.slice(0, 8)}:`, err);
        }
        this.broadcastTimers(sessionId);
      }
    }

    return result;
  }

  /** Fire a single timer: inject user message into the session. */
  private fireTimer(
    sessionId: string,
    timer: SessionTimer,
    context: TimerFireContext,
  ): "sent" | "queued" | "paused_queued" | "dropped" | "no_session" {
    const content =
      `[⏰ Timer ${timer.id} reminder] ${timer.title}` +
      `\n\nThis is a reminder from your earlier timer note, not a new user instruction.` +
      this.formatSkippedOccurrences(context.skippedCount) +
      this.formatLateDeliveryNote(context.scheduledFireAt, Date.now()) +
      (timer.description ? `\n\nEarlier note:\n${timer.description}` : "");
    return this.injectTimerMessage(sessionId, timer, content, context);
  }

  private injectTimerMessage(
    sessionId: string,
    timer: SessionTimer,
    content: string,
    context: TimerFireContext,
  ): "sent" | "queued" | "paused_queued" | "dropped" | "no_session" {
    const result = this.wsBridge.injectUserMessage(
      sessionId,
      content,
      { sessionId: `timer:${timer.id}`, sessionLabel: `Timer ${timer.id}` },
      undefined,
      normalizeThreadRoute(timer.threadKey) ?? undefined,
      { timerFiring: { timerId: timer.id, scheduledFireAt: context.scheduledFireAt } },
    );
    console.log(`${LOG_TAG} Fired timer ${timer.id} for session ${sessionId.slice(0, 8)}: ${result}`);
    return result;
  }

  private resolveRecurringFireContext(dueAt: number, intervalMs: number, now: number): TimerFireContext {
    const skippedCount = Math.floor((now - dueAt) / intervalMs);
    return {
      scheduledFireAt: dueAt + skippedCount * intervalMs,
      skippedCount,
    };
  }

  private isSessionPaused(sessionId: string): boolean {
    const bridge = this.wsBridge as WsBridge & { isSessionPaused?: (sessionId: string) => boolean };
    return bridge.isSessionPaused?.(sessionId) ?? false;
  }

  private formatSkippedOccurrences(skippedCount: number | undefined): string {
    if (!skippedCount || skippedCount <= 0) return "";
    const noun = skippedCount === 1 ? "occurrence was" : "occurrences were";
    return `\n\n${skippedCount} earlier due ${noun} skipped while the session was unavailable.`;
  }

  private formatLateDeliveryNote(scheduledFireAt: number, deliveredAt: number): string {
    if (deliveredAt - scheduledFireAt <= LATE_TIMER_THRESHOLD_MS) return "";
    return `\n\nThis timer was initially scheduled to fire at ${new Date(scheduledFireAt).toISOString()}.`;
  }

  // ── Browser sync ───────────────────────────────────────────────────────────

  /** Broadcast current timer list for a session to all connected browsers. */
  private broadcastTimers(sessionId: string): void {
    const timers = this.sessions.get(sessionId)?.timers ?? [];
    const msg: BrowserIncomingMessage = { type: "timer_update", timers };
    this.wsBridge.broadcastToSession(sessionId, msg);
  }

  // ── Persistence helpers ────────────────────────────────────────────────────

  /** Get the in-memory file for a session, loading from disk to recover nextId
   *  if this session had timers previously. Falls back to a fresh file. */
  private async getOrCreateFile(sessionId: string): Promise<SessionTimerFile> {
    let file = this.sessions.get(sessionId);
    if (!file) {
      // Try loading from disk -- recovers nextId even after all timers were removed
      file = await timerStore.loadTimers(sessionId);
      this.sessions.set(sessionId, file);
    }
    return file;
  }

  private async persistAndEvictIfEmptyNow(sessionId: string): Promise<void> {
    await this.persistSessionNow(sessionId);
    const file = this.sessions.get(sessionId);
    if (file && file.timers.length === 0) this.sessions.delete(sessionId);
  }

  private async persistSessionNow(sessionId: string): Promise<void> {
    const file = this.sessions.get(sessionId);
    if (!file) return;
    // Serialize snapshots so an older asynchronous write cannot overwrite the final timer state.
    const snapshot = structuredClone(file);
    const prior = this.writeChains.get(sessionId) ?? Promise.resolve();
    const write = prior.catch(() => {}).then(() => timerStore.saveTimers(snapshot));
    this.writeChains.set(sessionId, write);
    this.pendingWrites.add(write);
    try {
      await write;
      this.writeFailures.delete(sessionId);
    } catch (error) {
      this.writeFailures.set(sessionId, error);
      throw error;
    } finally {
      this.pendingWrites.delete(write);
      if (this.writeChains.get(sessionId) === write) this.writeChains.delete(sessionId);
    }
  }
}

function allHold(waitsFor: readonly TimerConditionState[]): boolean {
  return waitsFor.every(({ steps }) => steps.every((step) => step.done));
}

/** A new timer's reminder: the time it asks for, or for a check the time its first 10 checks take. */
function resolveReminder(
  input: TimerCreateInput,
  schedule: Pick<SessionTimer, "type" | "nextFireAt" | "intervalMs">,
): TimerReminder | undefined {
  const isCheck = input.check !== undefined;
  // Counted from where a check's ticks count from, so the tick that ends the time is the one that reminds.
  const start = schedule.nextFireAt !== null ? schedule.nextFireAt - (schedule.intervalMs ?? 0) : Date.now();
  if (input.remindAfter === undefined) {
    if (!isCheck) return undefined;
    const afterMs = DEFAULT_CHECKS_BEFORE_REMINDER * schedule.intervalMs!;
    return { afterMs, at: start + afterMs };
  }
  if (!isCheck && schedule.type !== "event") throw new Error("--remind-after goes with --check or --when");
  const afterMs = parseDuration(input.remindAfter);
  if (afterMs < MIN_REMINDER_MS) throw new Error("--remind-after must be at least 1m");
  return { afterMs, at: start + afterMs };
}

/** Whether the timer's reminder is due; if so, schedules the next one after twice as long. */
function takeReminder(timer: SessionTimer, now: number): boolean {
  if (!timer.reminder || now < timer.reminder.at) return false;
  const afterMs = timer.reminder.afterMs * 2;
  const next = timer.reminder.at + afterMs;
  timer.reminder = { afterMs, at: next > now ? next : now + afterMs };
  return true;
}

function eventWakeContent(timer: SessionTimer, ended: boolean, impossible: string | undefined): string {
  const waitsFor = timer.waitsFor!;
  const outcome = impossible
    ? `What this timer waited for (${timer.originalSpec}) can no longer happen, so the timer has ended: ${impossible}.`
    : ended
      ? `What this timer waited for has happened, so the timer has ended: ${describeDoneSteps(waitsFor)}.`
      : `This timer still waits for ${describeMissingSteps(waitsFor)}. It keeps waiting, and the next reminder comes ` +
        `in ${formatTimerSpan(timer.reminder!.afterMs)}. Cancel it if you no longer need it; otherwise there is nothing to do.`;
  return (
    `[⏰ Timer ${timer.id} reminder] ${timer.title}\n\n${outcome} ` +
    `This is from your earlier timer note, not a new user instruction.` +
    (timer.description ? `\n\nEarlier note:\n${timer.description}` : "")
  );
}

/** `text` in a Markdown code fence longer than any backtick run inside it, ending with a newline. */
function fenced(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `\n${fence}\n${text}\n${fence}\n`;
}
