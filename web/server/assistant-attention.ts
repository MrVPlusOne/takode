/**
 * What the assistant is asked to label of one leader's items for the assistant order of the Needs
 * attention list (`shared/attention-order.ts`): the leader's questions and threads waiting on the
 * user that have no current label, and labelled ones to judge again. New results are labelled from
 * the message's New results section; this covers everything else. An item is listed again at most
 * once a day while it stays unlabelled, so an assistant that leaves one out is not woken for it over
 * and over.
 */
import { threadAddress } from "../shared/topic-thread-key.js";
import { attentionLabelRequests, boardFacts } from "./bridge/attention-triage.js";
import type { SessionNotification } from "./session-types.js";
import { headAndTail, historyMessageText } from "./history-text.js";
import type { LeaderChanges } from "./assistant-messages.js";

/** How soon an item left unlabelled is listed again. */
const ASK_AGAIN_MS = 24 * 3_600_000;
const CONTEXT_HEAD_CHARS = 300;
const CONTEXT_TAIL_CHARS = 600;

export interface LabelAsks {
  /** For the message; undefined when nothing is due. */
  content?: NonNullable<LeaderChanges["waiting"]>;
  /** Mark these asked once the message went (`asked`). */
  keys: string[];
}

/**
 * The leader's items due to be listed for labels, at most `limit`. `exclude` holds the refs the
 * message's New results list, now or with a later message; `asked` when each item was last listed
 * (by `keys`).
 */
export function labelAsks(
  session: { notifications?: SessionNotification[]; messageHistory?: unknown[]; state: unknown },
  exclude: ReadonlySet<string>,
  asked: ReadonlyMap<string, number>,
  now = Date.now(),
  limit = Number.POSITIVE_INFINITY,
): LabelAsks {
  const requests = attentionLabelRequests(session, exclude, now);
  const keys: string[] = [];
  const due = (key: string) => {
    const at = asked.get(key);
    return keys.length < limit && (at === undefined || now - at >= ASK_AGAIN_MS);
  };
  const questions: NonNullable<LeaderChanges["waiting"]>["questions"] = [];
  const threads: NonNullable<LeaderChanges["waiting"]>["threads"] = [];
  for (const item of requests.unlabeled) {
    if (!due(item.ref)) continue;
    keys.push(item.ref);
    const notification = (session.notifications ?? []).find((candidate) => candidate.id === item.ref);
    if (notification) questions.push(questionFor(session, notification));
    else threads.push({ ref: item.ref, what: item.what });
  }
  const again: NonNullable<LeaderChanges["waiting"]>["again"] = [];
  for (const item of requests.again) {
    const key = `${item.ref} again: ${item.why}${item.since !== undefined ? ` (${item.since})` : ""}`;
    if (!due(key)) continue;
    keys.push(key);
    const label = item.label;
    again.push({
      ref: item.ref,
      why: item.why,
      ...(label
        ? {
            label: `${label.effort} | ${label.waits}${label.who ? `: ${label.who}` : ""}${label.ready ? " | ready" : ""} | ${label.step}`,
          }
        : {}),
      ...(item.looks ? { looks: item.looks } : {}),
      ...(item.rides ? { rides: true } : {}),
    });
  }
  if (!questions.length && !threads.length && !again.length) return { keys };
  return { content: { questions, threads, again }, keys };
}

function questionFor(
  session: { messageHistory?: unknown[] },
  notification: SessionNotification,
): NonNullable<LeaderChanges["waiting"]>["questions"][number] {
  const thread = notification.threadKey?.trim() || notification.questId || "main";
  const prompts = (notification.questions ?? []).map((question) => {
    const suggested = question.suggestedAnswers?.length ? ` [replies: ${question.suggestedAnswers.join(" / ")}]` : "";
    return `${question.prompt}${suggested}`;
  });
  if (!prompts.length && notification.suggestedAnswers?.length) {
    prompts.push(`[replies: ${notification.suggestedAnswers.join(" / ")}]`);
  }
  const context = contextText(session, notification.contextMessageId);
  const board = boardFacts(session, notification.id);
  return {
    ref: notification.id,
    thread: threadAddress(thread),
    summary: notification.summary ?? "",
    prompts,
    ...(context ? { context: headAndTail(context, CONTEXT_HEAD_CHARS, CONTEXT_TAIL_CHARS) } : {}),
    ...(board ? { board } : {}),
  };
}

function contextText(session: { messageHistory?: unknown[] }, messageId: string | undefined): string {
  if (!messageId) return "";
  const history = (session.messageHistory ?? []) as Parameters<typeof historyMessageText>[0][];
  for (let index = history.length - 1; index >= 0; index--) {
    const message = history[index]!;
    if (message.type === "assistant" && message.message?.id === messageId) return historyMessageText(message);
  }
  return "";
}
