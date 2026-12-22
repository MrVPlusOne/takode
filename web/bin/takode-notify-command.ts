/**
 * `takode notify`: alert the user, ask them questions (with suggested replies, optional default
 * answers to go ahead with when nobody answers), and list, mute or resolve the session's own questions.
 */
import { parseDuration } from "../server/timer-parse.js";
import { formatNotificationMarkdownLink } from "../shared/notification-link.ts";
import { WORK_PREFERENCES_NOTE } from "../shared/working-ahead.ts";
import {
  apiGet,
  apiPost,
  err,
  formatInlineText,
  getCallerSessionId,
  parseFlags,
  readOptionTextFile,
} from "./takode-core.js";

export const NOTIFY_HELP = `Usage: takode notify <category> <summary> [--thread <q-N|t-N> | --quest <q-N>] [--suggest <answer>]... [--json]
       takode notify needs-input <summary> [--context <markdown> | --context-file <path|->] [--answers <u1,u2>] [--no-checkpoint] [--thread <q-N|t-N> | --quest <q-N>] --question <prompt> [--suggest <answer>]... [--default <answer>] [--question <prompt> ...] [--proceed-after <duration>] [--replaces <id>] [--json]
       takode notify list [--muted] [--json]
       takode notify mute <notification-id> [--json]
       takode notify unmute <notification-id> [--json]
       takode notify resolve <notification-id> [--json]

Categories:
  needs-input  User decision or information required
  review       Ready for user review
  waiting      Transient non-user wait marker; not listed or resolved

Options:
  --context <markdown> Decision context, shown in the chat as a normal message before the question card
  --context-file <path|-> Read the decision context from a file, or '-' for stdin
  --answers <u1,u2>   Leaders only: earlier user messages the context answers
  --no-checkpoint     Leaders only: a quest question the work does not wait on (no User Checkpoint)
  --suggest <answer>  Suggested answer for needs-input notifications (repeat for each quick reply)
  --question <prompt> Add a separate needs-input question; following --suggest flags apply to that question
  --default <answer>  One of the question's --suggest answers to go ahead with if nobody answers
  --proceed-after <duration>  How long to wait for an answer before going ahead (default 30m; 0 starts now)
  --replaces <id>     Replace one of your open questions: its card closes and the new one takes its place,
                      keeping its state (work that went ahead on its default stays held from landing)

A needs-input prompt has two parts. The context (--context or --context-file,
Markdown, optional) explains the situation, findings, options, tradeoffs and
recommendation; it appears in the chat as a normal message right before the
question card. The question card shows only the summary, the --question prompts
and their suggested replies. This call is the whole decision surface: do not
explain the question again in a separate message. Simple questions need no
context. Use --context-file - with a quoted heredoc for multiline or
shell-sensitive text.

Default answers: when an answer would only change reversible work, name the
answer you will go ahead with (--default, after that question's --suggest
flags). The card shows the plan and a Wait for me button; if the question is
still open after 30 minutes (or --proceed-after), Takode tells you to do the
reversible part on the default. The question stays open and a later answer
wins, and you cannot resolve it yourself before the user replies: to make it
easier, replace it with a shorter one (--replaces <id>). Never give a default
on an approval or a proposal, or for anything the user's rules reserve for their
approval.

Leaders only: when the context responds to earlier user messages, name them with
--answers u12[,u13] so the context counts as your explicit answer to them. Use
it only when the context is the substantive response to that request, not when
requested delivered work is still owed.

Leaders only: a question in a quest's thread, while your board has that quest in
Work, puts the quest into User Checkpoint until all such questions are resolved;
Takode links the question to the board row and returns the quest to Work after
the last one is resolved. Add --no-checkpoint when the work does not wait on the
question: it then shows as an open question without pausing Work. To stop an
already-posted question blocking, run takode board set q-N --clear-wait-for-input
(or --wait-for-input with the questions that should still block); it stays open.
A planned User Checkpoint left that way, or with board set --status WORKING,
while its questions are open is not used up: Takode resumes the Work after it
and puts the planned checkpoint back after that Work. A question that goes ahead
on its default stops holding its quest the same way.

Whenever you ask the user a question, include concise suggested replies with
--suggest so the UI can render convenient response buttons. When the question
names discrete options, give one reply per named option, including options you
do not recommend, so the buttons match the options described. For a binary
question, provide both choices; for an open question, suggest one or two likely
answers. Each reply must be 32 characters or less, so use a short label that
matches how the context names the option. These are shortcuts, not preselected
answers or authorization; custom replies must remain available, so open-ended
alternatives such as a custom value need no button. With multiple --question
flags, provide replies after each question.
`;

function parseNotifyCreateArgs(args: string[]): {
  jsonMode: boolean;
  summary: string | undefined;
  context?: { inline: string } | { file: string };
  answers?: string[];
  suggestedAnswers: string[];
  questions: Array<{ prompt: string; suggestedAnswers: string[]; defaultAnswer?: string }>;
  /** For a single question without --question: the answer to go ahead with when nobody answers. */
  defaultAnswer?: string;
  proceedAfterMs?: number;
  /** An open question of this session that the new one replaces (its card closes). */
  replaces?: string;
  threadKey?: string;
  questId?: string;
  noCheckpoint: boolean;
} {
  let jsonMode = false;
  let noCheckpoint = false;
  let threadKey: string | undefined;
  let questId: string | undefined;
  let context: { inline: string } | { file: string } | undefined;
  let answers: string[] | undefined;
  const suggestedAnswers: string[] = [];
  const questions: Array<{ prompt: string; suggestedAnswers: string[]; defaultAnswer?: string }> = [];
  let currentQuestion: { prompt: string; suggestedAnswers: string[]; defaultAnswer?: string } | null = null;
  let defaultAnswer: string | undefined;
  let proceedAfterMs: number | undefined;
  let replaces: string | undefined;
  const summaryParts: string[] = [];

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--json") {
      jsonMode = true;
      continue;
    }
    if (arg === "--replaces") {
      const value = args[i + 1];
      if (value === undefined || value.startsWith("--"))
        err("--replaces requires the ID of your open question to replace.");
      replaces = value;
      i += 1;
      continue;
    }
    if (arg === "--no-checkpoint") {
      noCheckpoint = true;
      continue;
    }
    if (arg === "--thread") {
      const value = args[i + 1];
      if (value === undefined || value.startsWith("--")) err("--thread requires main or q-N.");
      threadKey = value;
      i += 1;
      continue;
    }
    if (arg === "--quest") {
      const value = args[i + 1];
      if (value === undefined || value.startsWith("--")) err("--quest requires q-N.");
      questId = value;
      i += 1;
      continue;
    }
    // --body and --body-file are undocumented aliases kept for sessions launched with older instructions.
    if (arg === "--context" || arg === "--context-file" || arg === "--body" || arg === "--body-file") {
      const value = args[i + 1];
      const inline = arg === "--context" || arg === "--body";
      if (context) err("Use either --context or --context-file, once.");
      if (value === undefined || value.startsWith("--")) {
        err(
          inline
            ? `${arg} requires a value; use --context-file <path|-> for text beginning with '--'`
            : `${arg} requires a path or '-' for stdin`,
        );
      }
      context = inline ? { inline: value } : { file: value };
      i += 1;
      continue;
    }
    if (arg === "--answers") {
      const value = args[i + 1];
      if (answers) err("Use --answers once, with a comma-separated list.");
      if (value === undefined || value.startsWith("--")) err("--answers requires message IDs such as u12 or u12,u13.");
      answers = value
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean);
      i += 1;
      continue;
    }
    if (arg === "--suggest") {
      const value = args[i + 1];
      if (value === undefined || value.startsWith("--")) {
        err("Usage: takode notify needs-input <summary> --suggest <answer> [--suggest <answer>]...");
      }
      if (currentQuestion) currentQuestion.suggestedAnswers.push(value);
      else suggestedAnswers.push(value);
      i += 1;
      continue;
    }
    if (arg === "--default") {
      const value = args[i + 1];
      if (value === undefined || value.startsWith("--"))
        err("--default requires one of the question's --suggest answers.");
      if (currentQuestion) currentQuestion.defaultAnswer = value;
      else defaultAnswer = value;
      i += 1;
      continue;
    }
    if (arg === "--proceed-after") {
      const value = args[i + 1];
      if (value === undefined || value.startsWith("--")) err("--proceed-after requires a duration such as 30m, or 0.");
      proceedAfterMs = value.trim() === "0" ? 0 : parseProceedAfter(value);
      i += 1;
      continue;
    }
    if (arg === "--question") {
      const value = args[i + 1];
      if (value === undefined || value.startsWith("--")) {
        err("Usage: takode notify needs-input <summary> --question <prompt> [--suggest <answer>]...");
      }
      currentQuestion = { prompt: value, suggestedAnswers: [] };
      questions.push(currentQuestion);
      i += 1;
      continue;
    }
    if (arg.startsWith("--")) {
      err(`Unknown notify option: ${arg}`);
    }
    summaryParts.push(arg);
  }
  if (questions.length > 0 && suggestedAnswers.length > 0) {
    err("Use --suggest after each --question when --question is used.");
  }
  if (threadKey && questId) err("Use either --thread or --quest, not both.");

  return {
    jsonMode,
    summary: summaryParts.length > 0 ? summaryParts.join(" ") : undefined,
    ...(context ? { context } : {}),
    ...(answers ? { answers } : {}),
    suggestedAnswers,
    questions,
    ...(defaultAnswer ? { defaultAnswer } : {}),
    ...(proceedAfterMs !== undefined ? { proceedAfterMs } : {}),
    ...(replaces ? { replaces } : {}),
    ...(threadKey ? { threadKey } : {}),
    ...(questId ? { questId } : {}),
    noCheckpoint,
  };
}

export async function handleNotify(base: string, args: string[]): Promise<void> {
  const subcommand = args[0];
  const selfId = getCallerSessionId();

  if (subcommand === "list") {
    const flags = parseFlags(args.slice(1));
    const jsonMode = flags.json === true;
    const mutedMode = flags.muted === true;
    const notifications = (await apiGet(base, `/sessions/${encodeURIComponent(selfId)}/notifications`)) as Array<{
      id: string;
      category: string;
      summary?: string;
      suggestedAnswers?: string[];
      questions?: Array<{ prompt: string; suggestedAnswers?: string[] }>;
      timestamp: number;
      messageId: string | null;
      done: boolean;
      muted?: boolean;
      proceedAt?: number;
      proceedHeldAt?: number;
      proceedHeldBy?: "user" | "reply";
      proceededAt?: number;
    }>;
    const needsInput = notifications.filter((entry) => entry.category === "needs-input");
    const result = {
      notifications: needsInput
        .filter((entry) => !entry.done && (mutedMode ? entry.muted === true : entry.muted !== true))
        .map((entry) => ({
          notificationId: Number.parseInt(entry.id.replace(/^n-/, ""), 10),
          rawNotificationId: entry.id,
          summary: entry.summary,
          ...(entry.suggestedAnswers?.length ? { suggestedAnswers: entry.suggestedAnswers } : {}),
          ...(entry.questions?.length ? { questions: entry.questions } : {}),
          timestamp: entry.timestamp,
          messageId: entry.messageId,
          muted: entry.muted === true,
          ...(entry.proceedAt !== undefined ? { proceed: proceedState(entry) } : {}),
        }))
        .filter((entry) => Number.isInteger(entry.notificationId))
        .sort((a, b) => a.notificationId - b.notificationId),
      resolvedCount: needsInput.filter((entry) => entry.done).length,
      mutedCount: needsInput.filter((entry) => !entry.done && entry.muted === true).length,
    } as {
      notifications: Array<{
        notificationId: number;
        rawNotificationId: string;
        summary?: string;
        suggestedAnswers?: string[];
        questions?: Array<{ prompt: string; suggestedAnswers?: string[] }>;
        timestamp: number;
        messageId: string | null;
        muted?: boolean;
        proceed?: string;
      }>;
      resolvedCount: number;
      mutedCount: number;
    };
    if (jsonMode) {
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    if (result.notifications.length === 0) {
      const listLabel = mutedMode ? "muted unresolved" : "active unresolved";
      console.log(
        `No ${listLabel} same-session needs-input notifications. Muted: ${result.mutedCount}. Resolved: ${result.resolvedCount}.`,
      );
      return;
    }
    const listLabel = mutedMode ? "Muted unresolved" : "Active unresolved";
    console.log(
      `${listLabel} same-session needs-input notifications: ${result.notifications.length}. Muted: ${result.mutedCount}. Resolved: ${result.resolvedCount}.`,
    );
    for (const notification of result.notifications) {
      const summary = notification.summary?.trim() || "(no summary)";
      const link = callerNotificationLink(notification.rawNotificationId, summary);
      console.log(`  ${notification.notificationId}. ${link ?? formatInlineText(summary)}`);
      if (notification.proceed) console.log(`     ${notification.proceed}`);
      if (notification.suggestedAnswers?.length) {
        console.log(
          `     suggestions: ${notification.suggestedAnswers.map((answer) => formatInlineText(answer)).join(", ")}`,
        );
      }
      if (notification.questions?.length) {
        notification.questions.forEach((question, index) => {
          console.log(`     ${index + 1}. ${formatInlineText(question.prompt)}`);
          if (question.suggestedAnswers?.length) {
            console.log(
              `        suggestions: ${question.suggestedAnswers.map((answer) => formatInlineText(answer)).join(", ")}`,
            );
          }
        });
      }
    }
    return;
  }

  if (subcommand === "mute" || subcommand === "unmute") {
    const notificationArg = args.slice(1).find((arg) => !arg.startsWith("--"));
    if (!notificationArg) err(`Usage: takode notify ${subcommand} <notification-id> [--json]`);
    const notificationId = Number.parseInt(notificationArg, 10);
    if (!Number.isInteger(notificationId) || notificationId <= 0) {
      err(`Usage: takode notify ${subcommand} <notification-id> [--json]`);
    }
    const flags = parseFlags(args.slice(1));
    const jsonMode = flags.json === true;
    const result = (await apiPost(
      base,
      `/sessions/${encodeURIComponent(selfId)}/notifications/needs-input/${notificationId}/${subcommand}`,
      {},
    )) as {
      ok: boolean;
      notificationId: number;
      rawNotificationId: string;
      muted: boolean;
      changed: boolean;
    };
    if (jsonMode) {
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    const action = subcommand === "mute" ? "Muted" : "Unmuted";
    const already = subcommand === "mute" ? "already muted" : "already unmuted";
    console.log(
      result.changed
        ? `${action} needs-input notification ${result.notificationId}.`
        : `Needs-input notification ${result.notificationId} was ${already}.`,
    );
    return;
  }

  if (subcommand === "resolve") {
    const notificationArg = args.slice(1).find((arg) => !arg.startsWith("--"));
    if (!notificationArg) err("Usage: takode notify resolve <notification-id> [--json]");
    const notificationId = Number.parseInt(notificationArg, 10);
    if (!Number.isInteger(notificationId) || notificationId <= 0) {
      err("Usage: takode notify resolve <notification-id> [--json]");
    }
    const flags = parseFlags(args.slice(1));
    const jsonMode = flags.json === true;
    const result = (await apiPost(
      base,
      `/sessions/${encodeURIComponent(selfId)}/notifications/needs-input/${notificationId}/resolve`,
      {},
    )) as {
      ok: boolean;
      notificationId: number;
      rawNotificationId: string;
      changed: boolean;
    };
    if (jsonMode) {
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    if (result.changed) {
      console.log(`Resolved needs-input notification ${result.notificationId}.`);
    } else {
      console.log(`Needs-input notification ${result.notificationId} was already resolved.`);
    }
    return;
  }

  const category = subcommand;
  if (!category || (category !== "needs-input" && category !== "review" && category !== "waiting")) {
    err(`${NOTIFY_HELP.trim()}\n`);
  }
  const parsed = parseNotifyCreateArgs(args.slice(1));
  const summary = parsed.summary;
  if (!summary) {
    err("Usage: takode notify <category> <summary>\nSummary is required -- describe the status or action.");
  }
  const payload: Record<string, unknown> = { category };
  if (summary) payload.summary = summary;
  if (parsed.context) {
    if (category !== "needs-input") err("--context is only supported for needs-input notifications.");
    const contextText =
      "inline" in parsed.context
        ? parsed.context.inline
        : await readOptionTextFile(parsed.context.file, "--context-file");
    if (!contextText.trim()) err("Notification context is empty.");
    payload.context = contextText;
  }
  if (parsed.answers) {
    if (!parsed.context) err("--answers requires --context: the context is the answer.");
    payload.answers = parsed.answers;
  }
  if (parsed.noCheckpoint) {
    if (category !== "needs-input") err("--no-checkpoint is only supported for needs-input notifications.");
    payload.noCheckpoint = true;
  }
  if (parsed.threadKey) payload.threadKey = parsed.threadKey;
  if (parsed.questId) payload.questId = parsed.questId;
  if (parsed.suggestedAnswers.length > 0) payload.suggestedAnswers = parsed.suggestedAnswers;
  if (parsed.questions.length > 0) {
    payload.questions = parsed.questions.map((question) => ({
      prompt: question.prompt,
      ...(question.suggestedAnswers.length ? { suggestedAnswers: question.suggestedAnswers } : {}),
      ...(question.defaultAnswer ? { defaultAnswer: question.defaultAnswer } : {}),
    }));
  }
  if (parsed.defaultAnswer) payload.defaultAnswer = parsed.defaultAnswer;
  if (parsed.proceedAfterMs !== undefined) payload.proceedAfterMs = parsed.proceedAfterMs;
  if (parsed.replaces) {
    if (category !== "needs-input") err("--replaces is only supported for needs-input notifications.");
    payload.replaces = parsed.replaces;
  }
  if ((parsed.defaultAnswer || parsed.proceedAfterMs !== undefined) && category !== "needs-input") {
    err("--default and --proceed-after are only supported for needs-input notifications.");
  }
  const result = (await apiPost(base, `/sessions/${encodeURIComponent(selfId)}/notify`, payload)) as {
    ok: boolean;
    category: string;
    transient?: boolean;
    anchoredMessageId: string | null;
    notificationId: number | null;
    rawNotificationId: string | null;
    reused?: boolean;
    suggestedAnswers?: string[];
    questions?: Array<{ prompt: string; suggestedAnswers?: string[] }>;
    proceedAt?: number;
    userStatus?: string;
  };
  if (parsed.jsonMode) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (result.transient || category === "waiting") {
    console.log("Waiting status noted (transient)");
    return;
  }
  const notificationLabel =
    typeof result.notificationId === "number"
      ? String(result.notificationId)
      : formatInlineText(result.rawNotificationId ?? "(none)");
  const link = result.rawNotificationId ? callerNotificationLink(result.rawNotificationId, summary) : null;
  const linkSuffix = link ? `. Link: ${link}` : "";
  if (result.reused) {
    console.log(`Notification already active (${category}, id ${notificationLabel})${linkSuffix}`);
    return;
  }
  console.log(`Notification sent (${category}, id ${notificationLabel})${linkSuffix}`);
  if (result.userStatus) console.log(result.userStatus);
  if (result.proceedAt !== undefined) {
    const at = new Date(result.proceedAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
    console.log(
      `Unanswered by ${at}, Takode tells you to go ahead with the default (the reversible part only). ` +
        `The user's work preferences: memory read ${WORK_PREFERENCES_NOTE}`,
    );
  }
}

/** Markdown link agents can paste to refer to one of their own notifications; null without a session number. */
function callerNotificationLink(rawNotificationId: string, summary: string): string | null {
  const sessionNum = Number.parseInt(process.env.COMPANION_SESSION_NUMBER ?? "", 10);
  return Number.isInteger(sessionNum) ? formatNotificationMarkdownLink(sessionNum, rawNotificationId, summary) : null;
}

function parseProceedAfter(value: string): number {
  try {
    return parseDuration(value);
  } catch (error) {
    err(`--proceed-after: ${(error as Error).message}`);
  }
}

/** Where a question with a default answer stands, for `notify list`. */
function proceedState(entry: {
  proceedAt?: number;
  proceedHeldAt?: number;
  proceedHeldBy?: "user" | "reply";
  proceededAt?: number;
}): string {
  if (entry.proceedHeldAt !== undefined && entry.proceedHeldBy === "reply") {
    return "held: someone replied in its thread before it went ahead; decide what the reply means";
  }
  if (entry.proceedHeldAt !== undefined) return "held: the user asked you to wait for their answer; do not go ahead";
  if (entry.proceededAt !== undefined)
    return "went ahead with its default; nothing done ahead may land until it is answered";
  const at = new Date(entry.proceedAt ?? 0).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  return `goes ahead with its default at ${at} unless answered`;
}
