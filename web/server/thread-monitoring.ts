import {
  isReminderOnlyThreadKey,
  type MonitoredThreadResult,
  type ThreadMonitoringState,
} from "../shared/thread-monitoring.js";
import { leaderMessageThreadKey } from "../shared/leader-thread-response-routing.js";
import { isResultAnswer } from "./leader-history-messages.js";
import type { LeaderThreadStatus } from "../shared/thread-status-marker.js";
import type { BrowserIncomingMessage, SessionNotification } from "./session-types.js";

export interface ThreadMonitoringSession {
  state: {
    threadMonitoring?: ThreadMonitoringState;
    leaderThreadStatuses?: Record<string, LeaderThreadStatus>;
  };
  messageHistory: readonly BrowserIncomingMessage[];
  /** The leader's notifications: a result whose answer the user already read is not pending. */
  notifications?: readonly SessionNotification[];
}

/**
 * Enable or stop a named-thread watch without changing notifications, read state, or tab order.
 * Enabling shows the thread's current Ready result at once unless `captureCurrentResult` is
 * false: a side quest's Ready is not a result for the user, whose answer comes where they asked.
 */
export function setThreadMonitoring(
  session: ThreadMonitoringSession,
  threadKey: string,
  enabled: boolean,
  { now = Date.now(), captureCurrentResult = true }: { now?: number; captureCurrentResult?: boolean } = {},
): boolean {
  if (!/^q-\d+$/.test(threadKey)) return false;
  const current = session.state.threadMonitoring ?? { revision: 0, alertVersion: 0, threads: {} };
  if (Boolean(current.threads[threadKey]) === enabled) return false;
  const threads = { ...current.threads };
  if (enabled) {
    const ready = session.state.leaderThreadStatuses?.[threadKey];
    threads[threadKey] = {
      trackedAt: now,
      afterHistoryIndex: latestAcceptedReadyIndex(session, threadKey),
      pending: captureCurrentResult && ready?.kind === "ready" ? pendingResult(ready, current.revision + 1) : null,
    };
  } else {
    delete threads[threadKey];
  }
  session.state.threadMonitoring = { ...current, revision: current.revision + 1, threads };
  return true;
}

/** Capture one accepted result; persisted source position fences replay after acknowledgement or restart. */
export function recordMonitoredThreadResult(session: ThreadMonitoringSession, record: LeaderThreadStatus): boolean {
  const current = session.state.threadMonitoring;
  const monitor = current?.threads[record.threadKey];
  if (!current || !monitor || record.kind !== "ready") return false;
  const sourceIndex = session.messageHistory.findIndex(
    (entry) => entry.type === "assistant" && entry.message.id === record.messageId,
  );
  if (sourceIndex <= monitor.afterHistoryIndex) return false;
  const revision = current.revision + 1;
  if (onlyQuietAnswersSinceReady(session, record.threadKey, sourceIndex)) {
    // The user was told nothing new: a result already waiting stays, and nothing new waits.
    const threads = { ...current.threads, [record.threadKey]: { ...monitor, afterHistoryIndex: sourceIndex } };
    session.state.threadMonitoring = { ...current, revision, threads };
    return false;
  }
  // The Ready often comes in a closing line after the answer: one the user already read on screen
  // as it arrived is not a result to come back to, so it waits for the next one with no alert.
  const read = readByUser(session, monitoredResultMessageId(session, record.threadKey, record));
  session.state.threadMonitoring = {
    revision,
    alertVersion: current.alertVersion + (read ? 0 : 1),
    threads: {
      ...current.threads,
      [record.threadKey]: {
        ...monitor,
        afterHistoryIndex: sourceIndex,
        pending: read ? null : pendingResult(record, revision),
      },
    },
  };
  return !read;
}

/**
 * The user read a message (on screen, or with Mark as read): a pending result that opens at it has
 * been read, so it is acknowledged, as Acknowledge does. Before, only Acknowledge or a reply cleared
 * it, and Next later took the user back to an answer they had read as if it were new (Jiayi,
 * Nov 4). A due reminder still waits for Acknowledge: it brings back a thread on purpose.
 */
export function acknowledgeMonitoredResultsRead(
  session: Pick<ThreadMonitoringSession, "state" | "messageHistory">,
  messageId: string,
): boolean {
  let changed = false;
  for (const [threadKey, monitor] of Object.entries(session.state.threadMonitoring?.threads ?? {})) {
    const pending = monitor.pending;
    if (!pending || pending.reminder || monitoredResultMessageId(session, threadKey, pending) !== messageId) continue;
    changed = acknowledgeMonitoredThreadResult(session, threadKey, pending.id) || changed;
  }
  return changed;
}

/** A stale acknowledgement is a no-op and can never consume a newer result. */
export function acknowledgeMonitoredThreadResult(
  session: Pick<ThreadMonitoringSession, "state">,
  threadKey: string,
  observedResultId: unknown,
): boolean {
  const current = session.state.threadMonitoring;
  const monitor = current?.threads[threadKey];
  if (!current || !monitor?.pending || monitor.pending.id !== observedResultId) return false;
  const threads = { ...current.threads, [threadKey]: { ...monitor, pending: null } };
  // Notify Me tracks only quests: Main's and a plain thread's monitor exists only while a reminder
  // waits to be acknowledged.
  if (isReminderOnlyThreadKey(threadKey)) delete threads[threadKey];
  session.state.threadMonitoring = { ...current, revision: current.revision + 1, threads };
  return true;
}

/**
 * A "Remind me later" came due: the thread enters Notify Me with a result to acknowledge,
 * pointing at its latest Ready result when it has one. A quest thread stays tracked after
 * that; Main stops once acknowledged. Returns false when a result already waits there.
 */
export function recordReminderResult(
  session: Pick<ThreadMonitoringSession, "state" | "messageHistory">,
  threadKey: string,
  summary: string,
  now = Date.now(),
  messageId?: string,
): boolean {
  const current = session.state.threadMonitoring ?? { revision: 0, alertVersion: 0, threads: {} };
  const monitor = current.threads[threadKey];
  if (monitor?.pending) return false;
  const revision = current.revision + 1;
  const ready = session.state.leaderThreadStatuses?.[threadKey];
  session.state.threadMonitoring = {
    revision,
    alertVersion: current.alertVersion + 1,
    threads: {
      ...current.threads,
      [threadKey]: {
        trackedAt: monitor?.trackedAt ?? now,
        afterHistoryIndex: monitor?.afterHistoryIndex ?? latestAcceptedReadyIndex(session, threadKey),
        pending: {
          id: String(revision),
          // The message the reminder was set from, else the thread's latest Ready result.
          messageId: messageId ?? (ready?.kind === "ready" ? ready.messageId : ""),
          timestamp: now,
          summary: summary.slice(0, 200),
          reminder: true,
        },
      },
    },
  };
  return true;
}

/**
 * Where a pending result opens: the thread's latest answer or report at or before its message,
 * back to the thread's previous Ready result. A Ready result's message is the one holding the
 * marker, and leaders often put that in a closing commentary line ("The result is reported
 * above...") after the answer the user waits for. When nothing was answered since the previous
 * result, or the message is gone from history, the result opens at its own message. A reminder
 * set from an answer opens at that answer.
 */
export function monitoredResultMessageId(
  session: Pick<ThreadMonitoringSession, "messageHistory">,
  threadKey: string,
  result: Pick<MonitoredThreadResult, "messageId">,
): string {
  const history = session.messageHistory;
  // Results are recent, so search from the end.
  const start = history.findLastIndex((entry) => historyMessageId(entry) === result.messageId);
  for (let index = start; index >= 0; index--) {
    const entry = history[index]!;
    if (index < start && isReadyFor(entry, threadKey)) break;
    if (isResult(entry) && leaderMessageThreadKey(entry) === threadKey) return historyMessageId(entry)!;
  }
  return result.messageId;
}

function isResult(
  entry: BrowserIncomingMessage,
): entry is Extract<BrowserIncomingMessage, { type: "assistant" | "markdown_report" }> {
  if (entry.type !== "assistant") return entry.type === "markdown_report";
  return entry.threadAnswer ? isResultAnswer(entry) : entry.leaderThreadRole === "answer";
}

/** Whether all the leader answered in the thread since its previous Ready was quiet (`A-`), up to the Ready at `readyIndex`. */
function onlyQuietAnswersSinceReady(
  session: Pick<ThreadMonitoringSession, "messageHistory">,
  threadKey: string,
  readyIndex: number,
): boolean {
  let quiet = false;
  for (let index = readyIndex; index >= 0; index--) {
    const entry = session.messageHistory[index]!;
    if (index < readyIndex && isReadyFor(entry, threadKey)) break;
    if (isResult(entry) && leaderMessageThreadKey(entry) === threadKey) return false;
    quiet ||= entry.type === "assistant" && !!entry.threadAnswer?.quiet && leaderMessageThreadKey(entry) === threadKey;
  }
  return quiet;
}

function readByUser(session: Pick<ThreadMonitoringSession, "notifications">, messageId: string): boolean {
  return !!session.notifications?.some(
    (notification) =>
      notification.category === "review" && notification.messageId === messageId && !!notification.userDoneAt,
  );
}

function historyMessageId(entry: BrowserIncomingMessage): string | undefined {
  if (entry.type === "assistant") return entry.message.id;
  if (entry.type === "markdown_report") return entry.id;
  return undefined;
}

function isReadyFor(entry: BrowserIncomingMessage, threadKey: string): boolean {
  return (
    entry.type === "assistant" &&
    !!entry.threadStatusMarkers?.some((marker) => marker.kind === "ready" && marker.threadKey === threadKey)
  );
}

function pendingResult(record: LeaderThreadStatus, revision: number): MonitoredThreadResult {
  return {
    id: String(revision),
    messageId: record.messageId,
    timestamp: record.timestamp,
    summary: record.summary.slice(0, 200),
  };
}

function latestAcceptedReadyIndex(session: ThreadMonitoringSession, threadKey: string): number {
  return session.messageHistory.findLastIndex((entry) => isReadyFor(entry, threadKey));
}
