/**
 * How herd events read when they reach a leader: one compact line per event, plus a short
 * excerpt of what the worker's turn did for turn ends and checkpoints.
 */
import { formatWorkerReport } from "../shared/worker-report.js";
import { formatLeaseWaitDuration } from "../shared/resource-lease-message.js";
import { HERD_EVENT_LIFECYCLE_LABELS } from "../shared/herd-event-lifecycle.js";
import { formatCompactAgentLabel } from "../shared/takode-constants.js";
import { formatActivitySummaryDetailed } from "./herd-activity-formatter.js";
import { formatHeldQuietTurn } from "./herd-quiet-turns.js";
import type { BrowserIncomingMessage, TakodeEvent } from "./session-types.js";

export interface FormatBatchOptions {
  nowTs?: number;
  /** Callback to fetch a slice of a worker's messageHistory for activity summaries.
   *  When provided, turn_end events include peek-style activity showing what happened. */
  getMessages?: (sessionId: string, from: number, to: number) => BrowserIncomingMessage[] | null;
  /** Per-worker deduplication watermark: highest msgRange.to already delivered.
   *  Prevents re-injecting overlapping activity across consecutive batches. */
  lastEmittedMsgTo?: Map<string, number>;
  /** Current leader session id, used to compact echoed leader instructions in activity. */
  leaderSessionId?: string;
}

export interface RenderedHerdEventBatch {
  content: string;
  renderedLines: string[];
}

/** Format a batch of events into a compact, scannable summary. */
export function formatHerdEventBatch(events: TakodeEvent[], options?: FormatBatchOptions): string {
  return renderHerdEventBatch(events, options).content;
}

export function renderHerdEventBatch(events: TakodeEvent[], options?: FormatBatchOptions): RenderedHerdEventBatch {
  const nowTs = options?.nowTs ?? Date.now();
  const renderWatermarks = options?.lastEmittedMsgTo ? new Map(options.lastEmittedMsgTo) : undefined;
  const renderedLines = events.map((event) => {
    const renderOptions = renderWatermarks ? { ...options, lastEmittedMsgTo: renderWatermarks } : options;
    const rendered = formatSingleEvent(event, nowTs, renderOptions);
    if (renderWatermarks) updateLastEmittedMsgTo(renderWatermarks, [event]);
    return rendered;
  });
  return {
    content: formatRenderedHerdEventBatch(events, renderedLines),
    renderedLines,
  };
}

export function formatRenderedHerdEventBatch(events: TakodeEvent[], renderedLines: string[]): string {
  const sessionIds = new Set(events.map((e) => e.sessionId));
  const header = `${events.length} event${events.length === 1 ? "" : "s"} from ${sessionIds.size} session${sessionIds.size === 1 ? "" : "s"}`;
  return `${header}\n\n${renderedLines.join("\n")}`;
}

function formatSingleEvent(evt: TakodeEvent, nowTs: number, options?: FormatBatchOptions): string {
  const label = `#${evt.sessionNum}`;
  const age = formatRelativeAge(evt.ts, nowTs);
  const ageSuffix = age ? ` | ${age}` : "";
  switch (evt.event) {
    case "turn_end": {
      if (evt.data.quiet) return formatHeldQuietTurn(evt, label, ageSuffix);
      const duration = formatDuration(evt.data.duration_ms);
      const tools = formatToolCounts(evt.data.tools);
      const resultPreview =
        typeof evt.data.resultPreview === "string" ? ` | "${truncate(evt.data.resultPreview, 60)}"` : "";
      const lifecycleLabels = [
        ...(evt.data.awaiting_decision ? [HERD_EVENT_LIFECYCLE_LABELS.waiting_for_decision] : []),
        ...(evt.data.resumed_after_decision ? [HERD_EVENT_LIFECYCLE_LABELS.resumed_after_decision] : []),
        ...(evt.data.compacted && !evt.data.interrupted && !evt.data.is_error
          ? [HERD_EVENT_LIFECYCLE_LABELS.context_continued]
          : []),
      ];
      const lifecycle = lifecycleLabels.map((lifecycleLabel) => ` | ${lifecycleLabel}`).join("");
      // Annotate user-initiated turns so the leader knows this wasn't its work
      const userInitiated = evt.data.turn_source === "user" ? " (user-initiated)" : "";
      const interruptSource = evt.data.interrupt_source ?? null;
      const success = evt.data.interrupted
        ? `${HERD_EVENT_LIFECYCLE_LABELS.interrupted}${interruptSource ? ` (by ${interruptSource})` : ""}`
        : evt.data.is_error
          ? `✗ ${HERD_EVENT_LIFECYCLE_LABELS.failed}`
          : "✓ turn complete";
      // Message ID range for quick peek navigation
      const range = evt.data.msgRange;
      const rangeStr = range ? ` | [${range.from}]-[${range.to}]` : "";
      // User messages received during this turn (deferred from individual delivery)
      const um = evt.data.userMsgs;
      const userMsgStr = um ? ` | ${um.count} user msg${um.count === 1 ? "" : "s"} [${um.ids.join(", ")}]` : "";
      // Quest status change during this turn
      const qc = evt.data.questChange;
      const questStr = qc ? ` | ${qc.questId}: ${qc.from} → ${qc.to}` : "";
      const questIdStr = !qc && evt.data.questId ? ` | ${evt.data.questId}` : "";
      const phaseNoteStr = formatPhaseNoteSummary(evt.data.phaseNote, qc?.questId ?? evt.data.questId);
      const quietIgnored = evt.data.quiet_ignored ? ` | quiet marker ignored: ${evt.data.quiet_ignored}` : "";

      const statusLine = `${label} | turn_end | ${success} ${duration}${lifecycle}${userInitiated}${tools}${rangeStr}${userMsgStr}${questStr}${questIdStr}${phaseNoteStr}${quietIgnored}${resultPreview}${ageSuffix}`;

      // Auto-inject peek-style activity summary between events
      const activity = buildActivityForEvent(evt, options);
      if (activity) {
        return `${statusLine}\n${activity}`;
      }
      return statusLine;
    }
    case "worker_stream": {
      if (evt.data.report) return formatWorkerReport(evt.data.questId!, evt.data.report, label);
      const duration = formatDuration(evt.data.duration_ms);
      const tools = formatToolCounts(evt.data.tools);
      const resultPreview =
        typeof evt.data.resultPreview === "string" ? ` | "${truncate(evt.data.resultPreview, 60)}"` : "";
      const userInitiated = evt.data.turn_source === "user" ? " (user-initiated)" : "";
      const range = evt.data.msgRange;
      const rangeStr = range ? ` | [${range.from}]-[${range.to}]` : "";
      const um = evt.data.userMsgs;
      const userMsgStr = um ? ` | ${um.count} user msg${um.count === 1 ? "" : "s"} [${um.ids.join(", ")}]` : "";
      const qc = evt.data.questChange;
      const questStr = qc ? ` | ${qc.questId}: ${qc.from} → ${qc.to}` : "";
      const questIdStr = !qc && evt.data.questId ? ` | ${evt.data.questId}` : "";
      const phaseNoteStr = formatPhaseNoteSummary(evt.data.phaseNote, qc?.questId ?? evt.data.questId);
      const statusLine = `${label} | worker_stream | checkpoint ${duration}${userInitiated}${tools}${rangeStr}${userMsgStr}${questStr}${questIdStr}${phaseNoteStr}${resultPreview}${ageSuffix}`;
      const activity = buildActivityForEvent(evt, options);
      if (activity) {
        return `${statusLine}\n${activity}`;
      }
      return statusLine;
    }
    case "compaction_started": {
      const pct =
        typeof evt.data.context_used_percent === "number"
          ? ` | context ${Math.round(evt.data.context_used_percent)}% full`
          : "";
      return `${label} | compaction_started${pct}${ageSuffix}`;
    }
    case "permission_request": {
      const tool = evt.data.tool_name || "unknown";
      const summary = typeof evt.data.summary === "string" ? `: ${truncate(evt.data.summary, 60)}` : "";
      // Annotate user-initiated permission requests so the leader knows to leave them for the user
      const userInitiated = evt.data.turn_source === "user" ? " (user-initiated)" : "";
      // Include message index so the leader can run `takode read <session> <msg_index>`
      const msgRef = typeof evt.data.msg_index === "number" ? ` | msg [${evt.data.msg_index}]` : "";
      const header = `${label} | permission_request${userInitiated} | ${HERD_EVENT_LIFECYCLE_LABELS.waiting_for_decision} | ${tool}${summary}${msgRef}${ageSuffix}`;
      const answerTarget =
        typeof evt.data.msg_index === "number"
          ? ` --message ${evt.data.msg_index}`
          : typeof evt.data.request_id === "string" && evt.data.request_id
            ? ` --target ${evt.data.request_id}`
            : "";
      if (tool === "AskUserQuestion") {
        const details: string[] = [];
        if (typeof evt.data.question === "string" && evt.data.question.trim()) {
          details.push(`Question: ${evt.data.question}`);
        }
        if (Array.isArray(evt.data.options)) {
          for (let i = 0; i < evt.data.options.length; i++) {
            details.push(`${i + 1}. ${evt.data.options[i]}`);
          }
        }
        if (typeof evt.sessionNum === "number") {
          details.push(`Answer: takode answer ${evt.sessionNum}${answerTarget} <option-number-or-text>`);
          if (typeof evt.data.msg_index === "number") {
            details.push(`Read: takode read ${evt.sessionNum} ${evt.data.msg_index}`);
          }
        }
        if (details.length > 0) {
          return `${header}\n${details.map((line) => `  ${line}`).join("\n")}`;
        }
      }
      // Include full plan content so leaders can review inline without extra tool calls
      if (typeof evt.data.planContent === "string" && evt.data.planContent.length > 0) {
        const actions =
          typeof evt.sessionNum === "number"
            ? [
                `Approve: takode answer ${evt.sessionNum}${answerTarget} approve`,
                `Reject: takode answer ${evt.sessionNum}${answerTarget} reject "feedback here"`,
              ]
            : [];
        return `${header}\n\n<plan>\n${evt.data.planContent}\n</plan>${actions.length > 0 ? `\n${actions.map((line) => `  ${line}`).join("\n")}` : ""}`;
      }
      return header;
    }
    case "herd_reassigned": {
      const reviewerSuffix =
        typeof evt.data.reviewerCount === "number" && evt.data.reviewerCount > 0
          ? ` | +${evt.data.reviewerCount} reviewer${evt.data.reviewerCount === 1 ? "" : "s"}`
          : "";
      return `${label} | herd_reassigned | ${evt.data.fromLeaderLabel} -> ${evt.data.toLeaderLabel}${reviewerSuffix}${ageSuffix}`;
    }
    case "permission_resolved": {
      return `${label} | permission_resolved | ${HERD_EVENT_LIFECYCLE_LABELS.decision_resolved} | ${evt.data.outcome} ${evt.data.tool_name}${ageSuffix}`;
    }
    case "session_error": {
      const error = typeof evt.data.error === "string" ? truncate(evt.data.error, 80) : "unknown error";
      return `${label} | session_error | ${HERD_EVENT_LIFECYCLE_LABELS.failed} | ${error}${ageSuffix}`;
    }
    case "session_disconnected": {
      const reason = evt.data.reason;
      const lifecycle = evt.data.wasGenerating
        ? HERD_EVENT_LIFECYCLE_LABELS.interrupted
        : HERD_EVENT_LIFECYCLE_LABELS.idle_disconnected;
      return `${label} | session_disconnected | ${lifecycle} | ${reason}${ageSuffix}`;
    }
    case "session_archived": {
      const userInitiated = evt.data.archive_source === "user" ? " (user-initiated)" : "";
      return `${label} | session_archived${userInitiated}${ageSuffix}`;
    }
    case "user_message": {
      const content = truncate(evt.data.content, 5000);
      // Show who sent the message: [User], [Agent #N], or [Herd]
      const agentSource = evt.data.agentSource;
      let sender = "User";
      if (agentSource?.sessionId === "herd-events") {
        sender = "Herd";
      } else if (agentSource?.sessionId) {
        const label = formatCompactAgentLabel(agentSource.sessionLabel);
        sender = label ? `Agent ${label}` : "Agent";
      }
      const msgRef = typeof evt.data.msg_index === "number" ? ` | msg [${evt.data.msg_index}]` : "";
      const messageId = typeof evt.data.message_id === "string" ? ` | id ${evt.data.message_id}` : "";
      const turnTarget =
        evt.data.turn_target === "current" || evt.data.turn_target === "queued"
          ? ` | turn ${evt.data.turn_target}`
          : "";
      const turnId = typeof evt.data.turn_id === "string" && evt.data.turn_id ? ` ${evt.data.turn_id}` : "";
      if (!agentSource?.sessionId) {
        return `${label} | user_message | user sent to ${formatSessionLink(evt)}${msgRef}${messageId}${turnTarget}${turnId}: "${content}"${ageSuffix}\n---\nThe worker should be reacting to this user message now.`;
      }
      return `${label} | user_message [${sender}]${msgRef}${messageId}${turnTarget}${turnId} | "${content}"${ageSuffix}`;
    }
    case "notification_needs_input": {
      const summary = typeof evt.data.summary === "string" ? ` | "${truncate(evt.data.summary, 80)}"` : "";
      const msgRef = typeof evt.data.msg_index === "number" ? ` | msg [${evt.data.msg_index}]` : "";
      const header = `${label} | notification_needs_input | ${HERD_EVENT_LIFECYCLE_LABELS.waiting_for_decision}${summary}${msgRef}${ageSuffix}`;
      if (typeof evt.sessionNum !== "number") return header;
      const answerTarget =
        typeof evt.data.msg_index === "number"
          ? ` --message ${evt.data.msg_index}`
          : typeof evt.data.notificationId === "string" && evt.data.notificationId
            ? ` --target ${evt.data.notificationId}`
            : "";
      const actions: string[] = [];
      if (typeof evt.data.context === "string" && evt.data.context.trim()) {
        const context = evt.data.context.trim();
        const shown =
          context.length > 2000
            ? `${context.slice(0, 2000)}\n...(full context: takode pending ${evt.sessionNum})`
            : context;
        actions.push(`Context:\n${shown.replace(/^/gm, "    ")}`);
      }
      if (Array.isArray(evt.data.questions) && evt.data.questions.length > 0) {
        evt.data.questions.forEach((question, index) => {
          const prompt =
            question && typeof question === "object" && typeof question.prompt === "string"
              ? truncate(question.prompt, 80)
              : "(invalid question)";
          actions.push(`Question ${index + 1}: ${prompt}`);
          if (Array.isArray(question?.suggestedAnswers) && question.suggestedAnswers.length > 0) {
            const fallback = question.defaultAnswer ? ` (default: ${truncate(question.defaultAnswer, 32)})` : "";
            actions.push(
              `  Suggestions: ${question.suggestedAnswers.map((answer) => truncate(answer, 32)).join(", ")}${fallback}`,
            );
          }
        });
      } else if (Array.isArray(evt.data.suggestedAnswers) && evt.data.suggestedAnswers.length > 0) {
        const fallback = evt.data.defaultAnswer ? ` (default: ${truncate(evt.data.defaultAnswer, 32)})` : "";
        actions.push(
          `Suggestions: ${evt.data.suggestedAnswers.map((answer) => truncate(answer, 32)).join(", ")}${fallback}`,
        );
      }
      if (typeof evt.data.proceedAt === "number") {
        const at = new Date(evt.data.proceedAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
        actions.push(
          `Unanswered by ${at}, the worker goes ahead with the default. If you pass this question on to the user, first answer the worker "wait for the user's answer".`,
        );
      }
      actions.push(`Answer: takode answer ${evt.sessionNum}${answerTarget} <response>`);
      if (typeof evt.data.msg_index === "number") {
        actions.push(`Read: takode read ${evt.sessionNum} ${evt.data.msg_index}`);
      }
      return `${header}\n${actions.map((line) => `  ${line}`).join("\n")}`;
    }
    case "notification_dismissed": {
      const asker = evt.data.askedBy === "leader" ? "your question" : "this worker's question";
      const quest = evt.data.questId ? ` | ${evt.data.questId}` : "";
      const summary = evt.data.summary ? ` "${truncate(evt.data.summary, 80)}"` : "";
      const outcome = evt.data.checkpointEnded ? "; its User Checkpoint ended and the quest is back in Work" : "";
      return `${label} | notification_dismissed${quest} | the user dismissed ${asker}${summary} (${evt.data.notificationId}) without answering${outcome}${ageSuffix}`;
    }
    case "board_stalled": {
      const quest = evt.data.title ? `${evt.data.questId} ${truncate(evt.data.title, 40)}` : evt.data.questId;
      const stage = evt.data.stage ? ` | ${evt.data.stage}` : "";
      const stalledForMins = Math.max(1, Math.round(evt.data.stalledForMs / 60_000));
      const action = typeof evt.data.action === "string" ? ` | next: ${truncate(evt.data.action, 80)}` : "";
      return `${label} | board_stalled | ${quest}${stage} | ${evt.data.reason} | stalled ${stalledForMins}m${action}${ageSuffix}`;
    }
    case "board_dispatchable": {
      const quest = evt.data.title ? `${evt.data.questId} ${truncate(evt.data.title, 40)}` : evt.data.questId;
      const action = typeof evt.data.action === "string" ? ` | next: ${truncate(evt.data.action, 80)}` : "";
      return `${label} | board_dispatchable | ${quest} | ${truncate(evt.data.summary, 120)}${action}${ageSuffix}`;
    }
    case "message_delivery": {
      const outcome =
        evt.data.status === "delivered"
          ? "your queued message was delivered"
          : `your message was not delivered: ${evt.data.reason ?? "unknown reason"} (it stays queued there)`;
      return `${label} | message_delivery | ${outcome} | ${evt.data.messageId} "${truncate(evt.data.preview, 80)}"${ageSuffix}`;
    }
    case "host_offline": {
      const silentFor = formatLeaseWaitDuration(evt.ts - evt.data.offlineSince);
      const sessions = evt.data.sessions
        .map((session) => `${formatSessionNumLink(session)} (${session.reasons.join(", ")})`)
        .join("; ");
      return `${label} | host_offline | host ${evt.data.hostName} has not answered for ${silentFor}; these sessions there are stalled and messages to them wait until it is back: ${sessions}${ageSuffix}`;
    }
    case "host_online": {
      const sessions = evt.data.sessions.map(formatSessionNumLink).join(", ");
      const back = `${label} | host_online | host ${evt.data.hostName} is back after ${formatLeaseWaitDuration(evt.data.offlineForMs)}`;
      if (evt.data.quiet) return `${back}; quiet: nothing was left to resume for ${sessions}${ageSuffix}`;
      return `${back}; ${sessions} can continue${ageSuffix}`;
    }
    case "turn_stalled": {
      const quiet = formatLeaseWaitDuration(evt.ts - evt.data.lastProgressAt);
      const running = formatLeaseWaitDuration(evt.ts - evt.data.turnStartedAt);
      const tools = evt.data.runningTools?.length ? `; still running: ${evt.data.runningTools.join(", ")}` : "";
      const output = evt.data.lastModelOutputAt
        ? `; the model last streamed output ${formatLeaseWaitDuration(evt.ts - evt.data.lastModelOutputAt)} ago`
        : "; no streamed model output either";
      const quest = evt.data.questId ? ` | ${evt.data.questId}` : "";
      return `${label} | turn_stalled${quest} | no progress for ${quiet} in a turn running ${running} (no model message, finished tool call or command output${output})${tools} | next: takode peek ${evt.sessionNum}; interrupt and resend, or replace it, if it is stuck${ageSuffix}`;
    }
    default:
      return `${label} | ${evt.event}${ageSuffix}`;
  }
}

// ─── Activity Injection ──────────────────────────────────────────────────────────

/** Build a peek-style activity summary for a turn_end event.
 *  Uses the event's msgRange to fetch the relevant message history slice,
 *  with deduplication to avoid re-injecting overlapping content. */
function buildActivityForEvent(evt: TakodeEvent, options?: FormatBatchOptions): string | null {
  const range = getActivityEventRange(evt);
  if (!range) return null;
  if (!options?.getMessages) return null;

  // Deduplication: start after the last-emitted message for this worker
  const lastEmitted = options.lastEmittedMsgTo?.get(evt.sessionId) ?? -1;
  const deduplicatedFrom = Math.max(range.from, lastEmitted + 1);
  const messages = options.getMessages(evt.sessionId, range.from, range.to);
  if (!messages || messages.length === 0) return null;

  const activity = formatActivitySummaryDetailed(messages, {
    startIdx: range.from,
    deduplicatedFrom,
    leaderSessionId: options.leaderSessionId,
    maxLines: evt.event === "turn_end" ? 4 : 6,
    includeHiddenToolSummary: false,
  });
  return activity.text || null;
}

/** Update per-worker deduplication watermarks after delivering a batch. */
export function updateLastEmittedMsgTo(watermarks: Map<string, number>, events: TakodeEvent[]): void {
  for (const evt of events) {
    const range = getActivityEventRange(evt);
    if (!range) continue;
    const current = watermarks.get(evt.sessionId) ?? -1;
    if (range.to > current) {
      watermarks.set(evt.sessionId, range.to);
    }
  }
}

function getActivityEventRange(evt: TakodeEvent): { from: number; to: number } | undefined {
  if (evt.event === "turn_end" || evt.event === "worker_stream") return evt.data.msgRange;
  return undefined;
}

// ─── Helpers ────────────────────────────────────────────────────────────────────

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const s = ms / 1000;
  return s < 60 ? `${s.toFixed(1)}s` : `${Math.floor(s / 60)}m ${Math.round(s % 60)}s`;
}

function formatSessionLink(evt: TakodeEvent): string {
  return typeof evt.sessionNum === "number" && evt.sessionNum >= 0
    ? `[#${evt.sessionNum}](session:${evt.sessionNum})`
    : evt.sessionName;
}

function formatSessionNumLink(session: { sessionId: string; sessionNum?: number }): string {
  return typeof session.sessionNum === "number" && session.sessionNum >= 0
    ? `[#${session.sessionNum}](session:${session.sessionNum})`
    : session.sessionId.slice(0, 8);
}

function formatToolCounts(tools: Record<string, number> | undefined): string {
  if (!tools || Object.keys(tools).length === 0) return "";
  const total = Object.values(tools).reduce((sum, count) => sum + count, 0);
  return ` | tools: ${total}`;
}

function formatPhaseNoteSummary(
  note: { phaseId?: string; index?: number; tldr?: string } | undefined,
  questId?: string,
): string {
  if (!note) return "";
  const phase = note.phaseId ? `${note.phaseId} ` : "";
  const hasIndex = typeof note.index === "number" && Number.isInteger(note.index) && note.index >= 0;
  const index =
    hasIndex && questId?.match(/^q-\d+$/i)
      ? `[feedback #${note.index}](quest:${questId.toLowerCase()}:feedback:${note.index})`
      : hasIndex
        ? `feedback index ${note.index}`
        : "note";
  const tldr = note.tldr?.trim() ? ` ${truncate(note.tldr.trim(), 160)}` : "";
  return ` | phase-note: ${phase}${index}${tldr}`;
}

function truncate(s: string, max: number): string {
  if (s.length <= max) return s;
  return s.slice(0, max - 1) + "…";
}

function formatRelativeAge(ts: number, nowTs: number): string {
  const deltaMs = Math.max(0, nowTs - ts);
  const deltaSec = Math.floor(deltaMs / 1000);
  // Skip "0s ago" — it provides no useful information and clutters the output.
  // Events delivered within 1 second of emission are effectively "just now".
  if (deltaSec < 1) return "";
  if (deltaSec < 60) return `${deltaSec}s ago`;
  const deltaMin = Math.floor(deltaSec / 60);
  if (deltaMin < 60) return `${deltaMin}m ago`;
  const deltaHour = Math.floor(deltaMin / 60);
  if (deltaHour < 24) return `${deltaHour}h ago`;
  const deltaDay = Math.floor(deltaHour / 24);
  return `${deltaDay}d ago`;
}
