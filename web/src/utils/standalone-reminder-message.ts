import type { ChatMessage } from "../types.js";
import { NEEDS_INPUT_RESOLUTION_NOTICE_SOURCE_ID } from "./needs-input-resolution-notice.js";
import { NEEDS_INPUT_REMINDER_SOURCE_ID } from "./needs-input-reminder.js";
import { QUEST_THREAD_REMINDER_SOURCE_ID } from "../../shared/quest-thread-reminder.js";
import { THREAD_ROUTING_REMINDER_SOURCE_ID } from "../../shared/thread-routing-reminder.js";
import {
  parseResourceLeaseMessageFields,
  stripResourceLeaseMessageFields,
} from "../../shared/resource-lease-message.js";
import { LANDING_QUEUE_MESSAGE_SOURCE, LANDING_QUEUE_MESSAGE_TAG } from "../../shared/landing-queue.js";
import {
  INSTRUCTION_CHANGE_NOTICE_SOURCE_ID,
  SESSION_RECOVERY_SOURCE_ID,
  SKILL_CHANGE_NOTICE_SOURCE_ID,
  STOPPED_BACKGROUND_TASKS_SOURCE,
} from "../../shared/injected-event-message.js";
import { HOST_EXEC_MESSAGE_SOURCE, HOST_EXEC_MESSAGE_TAG } from "../../shared/host-exec.js";
import { COMMAND_OVERRUN_MESSAGE_SOURCE, COMMAND_OVERRUN_MESSAGE_TAG } from "../../shared/command-overrun.js";
import { COMMAND_STOPPED_MESSAGE_SOURCE, COMMAND_STOPPED_MESSAGE_TAG } from "../../shared/command-stopped.js";
import { COUNCIL_MESSAGE_SOURCE, COUNCIL_MESSAGE_TAG } from "../../shared/council.js";
import { BATCH_MESSAGE_SOURCE, BATCH_MESSAGE_TAG } from "../../shared/batches.js";
import { DISK_SPACE_MESSAGE_SOURCE, DISK_SPACE_MESSAGE_TAG } from "../../shared/disk-space.js";
import { MEMORY_GUARD_MESSAGE_SOURCE, MEMORY_GUARD_MESSAGE_TAG } from "../../shared/memory-guard.js";
import {
  MEMORY_CORRECTION_MESSAGE_SOURCE,
  MEMORY_CORRECTION_MESSAGE_TAG,
  MEMORY_LOCK_MESSAGE_SOURCE,
  MEMORY_LOCK_MESSAGE_TAG,
} from "../../shared/memory-correction.js";
import { stripInlineMarkdown } from "../../shared/markdown-plain-text.js";
import {
  ANSWER_AFTER_AHEAD_TAG,
  NO_ANSWER_TAG,
  STALLED_ATTENTION_SOURCE,
  STALLED_ATTENTION_TAG,
  WAIT_FOR_USER_TAG,
  WORKING_AHEAD_SOURCE,
} from "../../shared/working-ahead.js";
import { SLACK_UPDATES_SOURCE, SLACK_UPDATES_TAG } from "../../shared/slack-updates.js";
import { CLAUDE_SAFEGUARD_SOURCE, parseClaudeSafeguardNotice } from "../../shared/claude-safeguard-fallback.js";
import { CLAUDE_SLOW_UPLOAD_SOURCE } from "../../shared/claude-slow-upload.js";
import { FINISHED_TASKS_HEADING } from "../../shared/stopped-background-tasks.js";
import { CLAUDE_REQUEST_CUT_SOURCE, parseClaudeRequestCutNotice } from "../../shared/claude-request-cut.js";
import { THREAD_WAIT_CHECK_SOURCE, THREAD_WAIT_CHECK_TAG } from "../../shared/thread-wait-check.js";
import {
  parseReplyLanguageReminder,
  REPLY_LANGUAGE_REMINDER_SOURCE,
  REPLY_LANGUAGE_REMINDER_TAG,
} from "../../shared/reply-language-reminder.js";

export type SystemReminderKind =
  | "resource-lease"
  | "long-sleep-guard"
  | "restart-continuation"
  | "landing-queue"
  | "session-recovery"
  | "skills-changed"
  | "instructions-changed"
  | "command-finished"
  | "command-overrun"
  | "command-stopped"
  | "memory-guard"
  | "disk-space"
  | "memory-correction"
  | "memory-lock"
  | "stopped-background-tasks"
  | "request-cut"
  | "slow-upload"
  | "model-switched"
  | "slack-updates"
  | "waiting-check"
  | "reply-language"
  | "batch"
  | "working-ahead"
  | "stalled-attention"
  | "council";

/** Color of a chip: good news, something that needs a look, or neutral system info. */
export type SystemReminderTone = "success" | "attention" | "info";

export interface SystemReminderDetailFact {
  label: string;
  value: string;
}

export interface SystemReminderViewModel {
  kind: SystemReminderKind;
  title: string;
  summary: string;
  /** Short text kept visible beside the badge while the summary truncates. */
  meta?: string;
  badge: string;
  tone: SystemReminderTone;
  /** Labeled facts shown above the detail text when the chip is expanded. */
  detailFacts: SystemReminderDetailFact[];
  /** Markdown shown when the chip is expanded. */
  detailContent: string;
}

type ReminderCandidate = Pick<ChatMessage, "agentSource" | "content"> & Partial<Pick<ChatMessage, "timestamp">>;

export function isStandaloneReminderMessage(message: ReminderCandidate): boolean {
  const sourceId = message.agentSource?.sessionId;
  return (
    sourceId === QUEST_THREAD_REMINDER_SOURCE_ID ||
    sourceId === THREAD_ROUTING_REMINDER_SOURCE_ID ||
    sourceId === NEEDS_INPUT_REMINDER_SOURCE_ID ||
    sourceId === NEEDS_INPUT_RESOLUTION_NOTICE_SOURCE_ID ||
    sourceId?.startsWith("resource-lease:") === true ||
    sourceId === "system:long-sleep-guard" ||
    sourceId?.startsWith("system:restart-continuation:") === true ||
    sourceId === LANDING_QUEUE_MESSAGE_SOURCE.sessionId ||
    sourceId === SESSION_RECOVERY_SOURCE_ID ||
    sourceId === SKILL_CHANGE_NOTICE_SOURCE_ID ||
    sourceId === INSTRUCTION_CHANGE_NOTICE_SOURCE_ID ||
    sourceId === HOST_EXEC_MESSAGE_SOURCE.sessionId ||
    sourceId === COMMAND_OVERRUN_MESSAGE_SOURCE.sessionId ||
    sourceId === COMMAND_STOPPED_MESSAGE_SOURCE.sessionId ||
    sourceId === MEMORY_GUARD_MESSAGE_SOURCE.sessionId ||
    sourceId === DISK_SPACE_MESSAGE_SOURCE.sessionId ||
    sourceId === MEMORY_CORRECTION_MESSAGE_SOURCE.sessionId ||
    sourceId === MEMORY_LOCK_MESSAGE_SOURCE.sessionId ||
    sourceId === STOPPED_BACKGROUND_TASKS_SOURCE.sessionId ||
    sourceId === CLAUDE_REQUEST_CUT_SOURCE.sessionId ||
    sourceId === CLAUDE_SLOW_UPLOAD_SOURCE.sessionId ||
    sourceId === CLAUDE_SAFEGUARD_SOURCE.sessionId ||
    sourceId === SLACK_UPDATES_SOURCE.sessionId ||
    sourceId === THREAD_WAIT_CHECK_SOURCE.sessionId ||
    sourceId === REPLY_LANGUAGE_REMINDER_SOURCE.sessionId ||
    sourceId === BATCH_MESSAGE_SOURCE.sessionId ||
    sourceId === WORKING_AHEAD_SOURCE.sessionId ||
    sourceId === STALLED_ATTENTION_SOURCE.sessionId ||
    sourceId === COUNCIL_MESSAGE_SOURCE.sessionId
  );
}

export function buildSystemReminderViewModel(message: ReminderCandidate): SystemReminderViewModel | null {
  const sourceId = message.agentSource?.sessionId;
  if (sourceId?.startsWith("resource-lease:")) {
    return buildResourceLeaseReminder(message, sourceId);
  }
  if (sourceId === "system:long-sleep-guard") {
    return {
      kind: "long-sleep-guard",
      title: "Long sleep guard",
      summary: "Use takode timer instead of sleeps longer than 1 minute.",
      badge: "guard",
      tone: "attention",
      detailFacts: [],
      detailContent: message.content,
    };
  }
  if (sourceId?.startsWith("system:restart-continuation:")) {
    return {
      kind: "restart-continuation",
      title: "Restart continuation",
      summary: "Server restart resumed this session.",
      badge: "system",
      tone: "info",
      detailFacts: [],
      detailContent: message.content,
    };
  }
  if (sourceId === LANDING_QUEUE_MESSAGE_SOURCE.sessionId) return buildLandingQueueReminder(message.content);
  if (sourceId === SESSION_RECOVERY_SOURCE_ID) return buildSessionRecoveryReminder(message.content);
  if (sourceId === SKILL_CHANGE_NOTICE_SOURCE_ID) return buildSkillChangeReminder(message.content);
  if (sourceId === INSTRUCTION_CHANGE_NOTICE_SOURCE_ID) return buildInstructionChangeReminder(message.content);
  if (sourceId === HOST_EXEC_MESSAGE_SOURCE.sessionId) return buildCommandFinishedReminder(message.content);
  if (sourceId === COMMAND_OVERRUN_MESSAGE_SOURCE.sessionId) return buildCommandOverrunReminder(message.content);
  if (sourceId === COMMAND_STOPPED_MESSAGE_SOURCE.sessionId) return buildCommandStoppedReminder(message.content);
  if (sourceId === DISK_SPACE_MESSAGE_SOURCE.sessionId) return buildDiskSpaceReminder(message.content);
  if (sourceId === MEMORY_GUARD_MESSAGE_SOURCE.sessionId) return buildMemoryGuardReminder(message.content);
  if (sourceId === MEMORY_CORRECTION_MESSAGE_SOURCE.sessionId) return buildMemoryCorrectionReminder(message.content);
  if (sourceId === MEMORY_LOCK_MESSAGE_SOURCE.sessionId) return buildMemoryLockReminder(message.content);
  if (sourceId === STOPPED_BACKGROUND_TASKS_SOURCE.sessionId)
    return buildStoppedBackgroundTasksReminder(message.content);
  if (sourceId === SLACK_UPDATES_SOURCE.sessionId) return buildSlackUpdatesReminder(message.content);
  if (sourceId === CLAUDE_REQUEST_CUT_SOURCE.sessionId) return buildRequestCutReminder(message.content);
  if (sourceId === CLAUDE_SLOW_UPLOAD_SOURCE.sessionId) {
    return {
      kind: "slow-upload",
      title: "Compacted mid-turn",
      summary: "its images made requests too slow to upload",
      badge: "images",
      tone: "info",
      detailFacts: [],
      detailContent: message.content,
    };
  }
  if (sourceId === CLAUDE_SAFEGUARD_SOURCE.sessionId) return buildModelSwitchedReminder(message.content);
  if (sourceId === THREAD_WAIT_CHECK_SOURCE.sessionId) return buildWaitingCheckReminder(message.content);
  if (sourceId === REPLY_LANGUAGE_REMINDER_SOURCE.sessionId) return buildReplyLanguageReminder(message.content);
  if (sourceId === BATCH_MESSAGE_SOURCE.sessionId) return buildBatchReminder(message.content);
  if (sourceId === WORKING_AHEAD_SOURCE.sessionId) return buildWorkingAheadReminder(message.content);
  if (sourceId === STALLED_ATTENTION_SOURCE.sessionId) return buildStalledAttentionReminder(message.content);
  if (sourceId === COUNCIL_MESSAGE_SOURCE.sessionId) return buildCouncilReminder(message.content);
  return null;
}

function buildResourceLeaseReminder(message: ReminderCandidate, sourceId: string): SystemReminderViewModel {
  const { content } = message;
  const resourceKey = sourceId.slice("resource-lease:".length) || parseBacktickValue(content) || "resource";
  const fields = parseResourceLeaseMessageFields(content);
  // Messages from older servers lack the Acquired line; the injected message's
  // own timestamp is when the lease was granted.
  const acquired = formatExactTime(fields.acquired) ?? formatExactTime(message.timestamp);
  const detailFacts = [
    acquired ? { label: "Acquired", value: acquired } : null,
    fields.waited ? { label: "Waited", value: fields.waited } : null,
    fields.slot ? { label: "Slot", value: fields.slot } : null,
    fields.purpose ? { label: "Purpose", value: fields.purpose } : null,
    fields.expires ? { label: "Expires", value: formatExactTime(fields.expires) ?? fields.expires } : null,
  ].filter((fact): fact is SystemReminderDetailFact => fact !== null);
  return {
    kind: "resource-lease",
    title: "Resource lease acquired",
    summary: resourceKey,
    ...(fields.waited ? { meta: `waited ${fields.waited}` } : {}),
    badge: "lease",
    tone: "success",
    detailFacts,
    detailContent: stripResourceLeaseMessageFields(content),
  };
}

/**
 * Landing-queue messages tell a worker or leader that a change landed, bounced
 * or could not be recorded. The chip keeps the first sentence ("q-12 landed on
 * main") and an outcome badge; SHAs, commands and bounce logs stay in the detail.
 */
function buildLandingQueueReminder(content: string): SystemReminderViewModel {
  const body = content.startsWith(LANDING_QUEUE_MESSAGE_TAG)
    ? content.slice(LANDING_QUEUE_MESSAGE_TAG.length).trimStart()
    : content;
  const firstLine = body.split(/\r?\n/, 1)[0] ?? "";
  // A first sentence ends at ". " so dotted branch names and paths stay whole.
  // Parenthetical run, log and SHA details would push the outcome off a phone screen.
  const sentenceEnd = firstLine.indexOf(". ");
  const summary = (sentenceEnd >= 0 ? firstLine.slice(0, sentenceEnd) : firstLine)
    .replace(/\s*\([^)]*\)/g, "")
    .replace(/\.$/, "");
  const outcome = landingOutcome(firstLine);
  return {
    kind: "landing-queue",
    title: "Landing queue",
    summary,
    badge: outcome,
    tone: outcome === "landed" ? "success" : outcome === "notice" ? "info" : "attention",
    detailFacts: [],
    detailContent: body,
  };
}

function landingOutcome(firstLine: string): "landed" | "bounced" | "withdrawn" | "problem" | "notice" {
  if (/\bcould not\b/.test(firstLine)) return "problem";
  if (/\bbounced\b/.test(firstLine)) return "bounced";
  if (/\bwas withdrawn\b/.test(firstLine)) return "withdrawn";
  if (/\blanded on\b/.test(firstLine)) return "landed";
  return "notice";
}

/** The notice lists what Takode rebuilt as "- Worktree:" and "- Conversation:" lines. */
function buildSessionRecoveryReminder(content: string): SystemReminderViewModel {
  const rebuilt = [
    /^- Worktree:/m.test(content) ? "new worktree" : null,
    /^- Conversation:/m.test(content) ? "conversation lost" : null,
  ].filter((part): part is string => part !== null);
  return {
    kind: "session-recovery",
    title: "Session rebuilt",
    summary: rebuilt.length > 0 ? rebuilt.join(", ") : "Takode rebuilt part of this session",
    badge: "system",
    tone: "attention",
    detailFacts: [],
    detailContent: content,
  };
}

/**
 * A background `takode exec` command ended. The first line reads
 * "x-12 on cobalt: exit 0 after 3m 5s."; the chip keeps the command and machine
 * with the outcome as its badge, short enough for a phone. The run time and
 * last output lines stay in the detail.
 */
function buildCommandFinishedReminder(content: string): SystemReminderViewModel {
  const body = content.startsWith(HOST_EXEC_MESSAGE_TAG)
    ? content.slice(HOST_EXEC_MESSAGE_TAG.length).trimStart()
    : content;
  const firstLine = body.split(/\r?\n/, 1)[0] ?? "";
  const parsed = firstLine.match(/^(.+?): (.+?) after .+\.$/);
  const outcome = parsed?.[2] ?? "";
  const badge = outcome.startsWith("exit ") ? outcome : outcome.startsWith("killed") ? "killed" : "failed";
  return {
    kind: "command-finished",
    title: "Command",
    summary: parsed?.[1] ?? firstLine,
    badge: parsed ? badge : "ended",
    tone: outcome === "exit 0" ? "success" : "attention",
    detailFacts: [],
    detailContent: body,
  };
}

/**
 * A command is still going past the soft limit its agent set. The first line
 * reads "x-12 on laptop has taken 10m, past its 10m notify-after limit." (or
 * "Your command has taken ..." for one run here) and the second "$ <command>";
 * the chip names the `takode exec` command, or else the command line, with how
 * long it has taken.
 */
function buildCommandOverrunReminder(content: string): SystemReminderViewModel {
  const body = content.startsWith(COMMAND_OVERRUN_MESSAGE_TAG)
    ? content.slice(COMMAND_OVERRUN_MESSAGE_TAG.length).trimStart()
    : content;
  const [firstLine = "", secondLine = ""] = body.split(/\r?\n/, 2);
  const parsed = firstLine.match(/^(.+?) has taken (.+?), past its /);
  const commandLine = secondLine.startsWith("$ ") ? secondLine.slice(2) : "";
  const subject = parsed && parsed[1] !== "Your command" ? parsed[1]! : commandLine || firstLine;
  return {
    kind: "command-overrun",
    title: "Command running long",
    summary: subject,
    ...(parsed ? { meta: parsed[2] } : {}),
    badge: "running",
    tone: "attention",
    detailFacts: [],
    detailContent: body,
  };
}

/**
 * Takode stopped commands nobody waited for any more. The first line reads
 * "x-12 on laptop was stopped: nothing was waiting for it any more." or
 * "2 of your commands were stopped: ..."; the chip names the command and
 * machine, or the count, and the explanation and cancelled timers stay in the detail.
 */
/**
 * A batch's message to its owner (items finished, one waits or stalled, the deadline passed) or
 * the note an archived item keeps. The chip keeps the first sentence ("figures: 2 items finished");
 * the progress, reports and commands stay in the detail.
 */
function buildBatchReminder(content: string): SystemReminderViewModel {
  const body = content.startsWith(BATCH_MESSAGE_TAG) ? content.slice(BATCH_MESSAGE_TAG.length).trimStart() : content;
  const firstLine = stripInlineMarkdown(body.split(/\r?\n/, 1)[0] ?? "");
  const sentenceEnd = firstLine.indexOf(". ");
  const summary = (sentenceEnd >= 0 ? firstLine.slice(0, sentenceEnd) : firstLine).replace(/\.$/, "");
  // An item that waits, stalled or did not finish well needs the owner's look; finished reports do not.
  const needsLook =
    /waits for|made no progress|deadline passed/.test(firstLine) || /^## .+: (blocked|failed)/m.test(body);
  return {
    kind: "batch",
    title: "Batch",
    summary,
    badge: needsLook ? "look" : /all items have finished/.test(firstLine) ? "all done" : "update",
    tone: needsLook ? "attention" : "info",
    detailFacts: [],
    detailContent: body,
  };
}

/**
 * An AI council's message: the merged answer (or why there is none) and members' later replies to
 * the session that asked, or a round's message to a member. The chip keeps the first sentence.
 */
function buildCouncilReminder(content: string): SystemReminderViewModel {
  const body = content.startsWith(COUNCIL_MESSAGE_TAG)
    ? content.slice(COUNCIL_MESSAGE_TAG.length).trimStart()
    : content;
  const firstLine = stripInlineMarkdown(body.split(/\r?\n/, 1)[0] ?? "");
  const sentenceEnd = firstLine.indexOf(". ");
  const needsLook = /: no merged answer|waits for an answer/.test(firstLine);
  return {
    kind: "council",
    title: "AI council",
    summary: (sentenceEnd >= 0 ? firstLine.slice(0, sentenceEnd) : firstLine).replace(/\.$/, ""),
    badge: needsLook ? "look" : /the merged answer is ready/.test(firstLine) ? "merged" : "update",
    tone: needsLook ? "attention" : "info",
    detailFacts: [],
    detailContent: body,
  };
}

function buildCommandStoppedReminder(content: string): SystemReminderViewModel {
  const body = content.startsWith(COMMAND_STOPPED_MESSAGE_TAG)
    ? content.slice(COMMAND_STOPPED_MESSAGE_TAG.length).trimStart()
    : content;
  const firstLine = body.split(/\r?\n/, 1)[0] ?? "";
  const parsed = firstLine.match(/^(.+?) (?:was|were) stopped: /);
  return {
    kind: "command-stopped",
    title: "Command stopped",
    summary: parsed?.[1] ?? firstLine,
    badge: "stopped",
    tone: "attention",
    detailFacts: [],
    detailContent: body,
  };
}

/**
 * The memory guard killed this session's processes. The first line reads
 * "Killed 94 processes of this session on `devbox`, holding 47.3 GB: `lean ×93`, `lake`.";
 * the chip keeps what was killed and how much memory it held, which fit on a
 * phone, and the explanation stays in the detail.
 */
/** The first line reads "[Disk space] `devbox`: 190 of 984 GB left (81% full). ..."; the chip shows it without the pace. */
function buildDiskSpaceReminder(content: string): SystemReminderViewModel {
  const body = content.startsWith(DISK_SPACE_MESSAGE_TAG)
    ? content.slice(DISK_SPACE_MESSAGE_TAG.length).trimStart()
    : content;
  const firstLine = stripInlineMarkdown(body.split(/\r?\n/, 1)[0] ?? "");
  const parsed = firstLine.match(/^(.+? left) \((\d+% full)\)/);
  return {
    kind: "disk-space",
    title: "Disk space",
    summary: parsed ? parsed[1]! : firstLine,
    badge: parsed ? parsed[2]! : "low",
    tone: "attention",
    detailFacts: [],
    detailContent: body,
  };
}

function buildMemoryGuardReminder(content: string): SystemReminderViewModel {
  const body = content.startsWith(MEMORY_GUARD_MESSAGE_TAG)
    ? content.slice(MEMORY_GUARD_MESSAGE_TAG.length).trimStart()
    : content;
  const firstLine = stripInlineMarkdown(body.split(/\r?\n/, 1)[0] ?? "");
  const parsed = firstLine.match(/, holding (.+?): (.+?)\.?$/);
  return {
    kind: "memory-guard",
    title: "Memory guard",
    summary: parsed ? parsed[2]! : firstLine,
    ...(parsed ? { meta: parsed[1] } : {}),
    badge: "killed",
    tone: "attention",
    detailFacts: [],
    detailContent: body,
  };
}

/**
 * A memory note this session read was corrected. The first line reads
 * "[Memory correction] `a/b.md`, `c/d.md` were corrected after you read them: "<what>" (#12, q-3).";
 * the chip names the notes, and what changed stays in the detail.
 */
function buildMemoryCorrectionReminder(content: string): SystemReminderViewModel {
  const body = content.startsWith(MEMORY_CORRECTION_MESSAGE_TAG)
    ? content.slice(MEMORY_CORRECTION_MESSAGE_TAG.length).trimStart()
    : content;
  const firstLine = body.split(/\r?\n/, 1)[0] ?? "";
  const notes = [...firstLine.split(" corrected after", 1)[0]!.matchAll(/`([^`]+)`/g)].map((match) => match[1]!);
  return {
    kind: "memory-correction",
    title: "Memory corrected",
    summary: notes.length > 0 ? notes.map((path) => path.slice(path.lastIndexOf("/") + 1)).join(", ") : firstLine,
    badge: "re-read",
    tone: "attention",
    detailFacts: [],
    detailContent: body,
  };
}

/** Another session broke this one's memory repo lock: it must acquire the lock again before writing. */
function buildMemoryLockReminder(content: string): SystemReminderViewModel {
  const body = content.startsWith(MEMORY_LOCK_MESSAGE_TAG)
    ? content.slice(MEMORY_LOCK_MESSAGE_TAG.length).trimStart()
    : content;
  const by = body.split(" broke your memory repo lock", 1)[0] ?? "";
  return {
    kind: "memory-lock",
    title: "Memory lock broken",
    summary: by && by !== body ? `by ${by}` : (body.split(/\r?\n/, 1)[0] ?? ""),
    badge: "re-acquire",
    tone: "attention",
    detailFacts: [],
    detailContent: body,
  };
}

/**
 * The notice lists each sub-agent to resume as "- `<id>`: <description>" and
 * each stopped command as "- <description>"; the chip counts them.
 */
/** The provider cut a request (10 minutes long, or silent for 5); the chip names the effort change the turn continues with. */
function buildRequestCutReminder(content: string): SystemReminderViewModel {
  const effort = parseClaudeRequestCutNotice(content);
  return {
    kind: "request-cut",
    title: "Request cut off",
    summary: effort ? `effort ${effort.from} → ${effort.to} for this turn` : "continuing the turn",
    badge: "effort",
    tone: "attention",
    detailFacts: [],
    detailContent: content,
  };
}

function buildModelSwitchedReminder(content: string): SystemReminderViewModel {
  const change = parseClaudeSafeguardNotice(content);
  return {
    kind: "model-switched",
    title: change ? `Continuing on ${change.to}` : "Model switched",
    summary: change
      ? `${change.from}'s safeguards stopped it, back to ${change.chosen} in ${change.turns} turns`
      : "the model's safeguards stopped this turn",
    badge: "safeguard",
    tone: "info",
    detailFacts: [],
    detailContent: content,
  };
}

function buildStoppedBackgroundTasksReminder(content: string): SystemReminderViewModel {
  const paragraphs = content.split(/\n\s*\n/);
  const listed = (paragraph: string) => paragraph.split(/\r?\n/).filter((line) => line.startsWith("- "));
  const results = paragraphs.filter((paragraph) => paragraph.startsWith(FINISHED_TASKS_HEADING)).flatMap(listed).length;
  const lines = paragraphs.flatMap(listed);
  const agents = lines.filter((line) => line.startsWith("- `")).length;
  const commands = lines.length - agents - results;
  const counted = [
    results > 0 ? `${results} result${results === 1 ? "" : "s"} to read` : null,
    agents > 0 ? `${agents} sub-agent${agents === 1 ? "" : "s"}` : null,
    commands > 0 ? `${commands} command${commands === 1 ? "" : "s"}` : null,
  ].filter(Boolean);
  return {
    kind: "stopped-background-tasks",
    title: "Stopped",
    summary: counted.length > 0 ? counted.join(", ") : "process ended",
    badge: "resume",
    tone: "attention",
    detailFacts: [],
    detailContent: content,
  };
}

/**
 * The notice starts "[Slack updates] 3 new messages ..." and lists each new
 * message under a "**<author>** <time>" line ("↳ **<author>** <time>" for a
 * thread reply; notices before Nov 22, 2026 put the time in parentheses); the
 * chip names who wrote with the message count beside them. Conversation IDs
 * stay in the detail.
 */
function buildSlackUpdatesReminder(content: string): SystemReminderViewModel {
  const body = content.startsWith(SLACK_UPDATES_TAG) ? content.slice(SLACK_UPDATES_TAG.length).trimStart() : content;
  const count = body.match(/^(\d+) new messages?\b/)?.[1];
  const authors = [...new Set([...body.matchAll(/^(?:↳ )?\*\*(.+?)\*\* /gm)].map((match) => match[1]))];
  return {
    kind: "slack-updates",
    title: "Slack updates",
    summary: authors.length > 0 ? authors.join(", ") : (body.split(/\r?\n/, 1)[0] ?? ""),
    ...(count ? { meta: `${count} new` } : {}),
    badge: "slack",
    tone: "info",
    detailFacts: [],
    detailContent: body,
  };
}

/**
 * Takode asks a leader to settle threads it still marks Waiting. Each thread is a "- <thread>,
 * Waiting since ..." line; the chip names the threads.
 */
function buildWaitingCheckReminder(content: string): SystemReminderViewModel {
  const body = content.startsWith(THREAD_WAIT_CHECK_TAG)
    ? content.slice(THREAD_WAIT_CHECK_TAG.length).trimStart()
    : content;
  const threads = [...body.matchAll(/^- (\S+), Waiting since /gm)].map((match) => match[1]);
  return {
    kind: "waiting-check",
    title: "Waiting check",
    summary: threads.length > 0 ? threads.join(", ") : (body.split(/\r?\n/, 1)[0] ?? ""),
    badge: "settle",
    tone: "attention",
    detailFacts: [],
    detailContent: body,
  };
}

/**
 * Working ahead: nobody answered a question with a default (the agent goes ahead), the user answered it
 * after work went ahead, or asked to wait. The chip names the question.
 */
function buildWorkingAheadReminder(content: string): SystemReminderViewModel {
  const kinds = [
    { tag: NO_ANSWER_TAG, title: "No answer yet", badge: "go ahead" },
    { tag: ANSWER_AFTER_AHEAD_TAG, title: "Answer after working ahead", badge: "follow it" },
    { tag: WAIT_FOR_USER_TAG, title: "Wait for the user", badge: "stop" },
  ];
  const kind = kinds.find((candidate) => content.startsWith(candidate.tag)) ?? kinds[0]!;
  const body = content.startsWith(kind.tag) ? content.slice(kind.tag.length).trimStart() : content;
  const question = /\[([^\]]+)\]\(session:/.exec(body) ?? /answered "([^"]+)"|on "([^"]+)"/.exec(body);
  return {
    kind: "working-ahead",
    title: kind.title,
    summary: question?.[1] ?? question?.[2] ?? body.split(/\r?\n/, 1)[0] ?? "",
    badge: kind.badge,
    tone: "attention",
    detailFacts: [],
    detailContent: body,
  };
}

/** Things stalled on the user: the chip names the first, and how many more. */
function buildStalledAttentionReminder(content: string): SystemReminderViewModel {
  const body = content.startsWith(STALLED_ATTENTION_TAG)
    ? content.slice(STALLED_ATTENTION_TAG.length).trimStart()
    : content;
  const titles = [...body.matchAll(/^- (?:\S+ )?"(.+?)" \((?:question|result for the user to act on)\)/gm)].map(
    (match) => match[1]!,
  );
  const more = titles.length > 1 ? ` and ${titles.length - 1} more` : "";
  return {
    kind: "stalled-attention",
    title: "Stalled for the user",
    summary: titles.length > 0 ? `${titles[0]}${more}` : (body.split(/\r?\n/, 1)[0] ?? ""),
    badge: "make it easier",
    tone: "attention",
    detailFacts: [],
    detailContent: body,
  };
}

/** The session wrote to the user in another language than theirs; the chip names both, short enough for a phone. */
function buildReplyLanguageReminder(content: string): SystemReminderViewModel {
  const body = content.startsWith(REPLY_LANGUAGE_REMINDER_TAG)
    ? content.slice(REPLY_LANGUAGE_REMINDER_TAG.length).trimStart()
    : content;
  const languages = parseReplyLanguageReminder(body);
  return {
    kind: "reply-language",
    title: "Language",
    summary: languages ? `${languages.replyLanguage} → ${languages.userLanguage}` : (body.split(/\r?\n/, 1)[0] ?? ""),
    badge: "remind",
    tone: "attention",
    detailFacts: [],
    detailContent: body,
  };
}

/** The notice's first line names the changed skills in backticks. */
function buildSkillChangeReminder(content: string): SystemReminderViewModel {
  const firstLine = content.split(/\r?\n/, 1)[0] ?? "";
  const names = [...firstLine.matchAll(/`([^`]+)`/g)].map((match) => match[1]);
  return {
    kind: "skills-changed",
    title: "Skills changed",
    summary: names.length > 0 ? names.join(", ") : firstLine,
    badge: "skills",
    tone: "info",
    detailFacts: [],
    detailContent: content,
  };
}

/** A note telling a resumed Antigravity conversation how Takode's instructions changed. */
function buildInstructionChangeReminder(content: string): SystemReminderViewModel {
  const lines = content.split(/\r?\n/);
  const added = lines.filter((line) => line.startsWith("+")).length;
  const removed = lines.filter((line) => line.startsWith("-")).length;
  const asDiff = lines.some((line) => line.startsWith("@@"));
  return {
    kind: "instructions-changed",
    title: "Instructions changed",
    summary: asDiff
      ? `${added} ${added === 1 ? "line" : "lines"} added, ${removed} removed`
      : "New instructions sent whole",
    badge: "instructions",
    tone: "info",
    detailFacts: [],
    detailContent: content,
  };
}

function formatExactTime(value: string | number | undefined): string | null {
  if (value === undefined) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString([], {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  });
}

function parseBacktickValue(content: string): string | null {
  return content.match(/`([^`]+)`/)?.[1]?.trim() || null;
}
