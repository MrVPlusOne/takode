import { isSystemSourceId } from "../shared/injected-event-message.js";
import { leaderMessageThreadKey } from "../shared/leader-thread-response-routing.js";
import { formatReplyLanguageReminder, REPLY_LANGUAGE_REMINDER_SOURCE } from "../shared/reply-language-reminder.js";
import type { BrowserUserMessage } from "./bridge/adapter-browser-routing-message-types.js";
import { normalizeAdapterUserMessage } from "./bridge/user-message-delivery.js";
import type { SessionNotification } from "./session-attention-types.js";
import type { BrowserIncomingMessage } from "./session-types.js";
import { isActualHumanUserMessage } from "./user-message-classification.js";

/**
 * Models drift out of the user's language: nearly everything else they read is English, and after
 * a context compaction a session that talks with a Chinese-speaking user can write English for hours,
 * copying its own recent replies. The model often cannot see the drift itself (it may draft in the
 * user's language in its thinking and then write English), so instructions alone don't stop it.
 *
 * At each completed turn, Takode compares the script of the visible text the user reads with the
 * script of the user's own latest words, thread by thread: a user may write English in one of a
 * leader's threads and Chinese in another. Only words each of them wrote count: not quotes, code or
 * link labels, such as the English commit titles under a Chinese sentence. On a mismatch it keeps a
 * reminder that rides along with the session's next input (it never starts a turn of its own) and
 * shows in the thread that drifted. At most one reminder about a thread goes out per user message
 * unless the session wrote in the user's language there since the last one, so a session that
 * follows an explicit request for another language is not nagged.
 */

export interface PendingReplyLanguageReminder {
  content: string;
  threadKey?: string;
  questId?: string;
}

export interface ReplyLanguageSession {
  id: string;
  messageHistory: BrowserIncomingMessage[];
  userMessageIdsThisTurn?: number[];
  /** The session's needs-input prompts: an answer the user picked from their suggestions is the session's words. */
  notifications?: ReadonlyArray<Pick<SessionNotification, "id" | "suggestedAnswers" | "questions">>;
  /** Waits for the session's next input (not persisted: a restart drops it). */
  pendingReplyLanguageReminder?: PendingReplyLanguageReminder | null;
}

/** Below these sizes (in words, see `measureLanguages`) a text's language is not judged. */
const MIN_USER_UNITS = 2;
const MIN_REPLY_UNITS = 12;
/** A reply counts as written in the user's language when that language is at least this share of it. */
const USER_LANGUAGE_SHARE = 0.25;
/** How many of the user's latest messages decide their language. */
const USER_MESSAGES_COUNTED = 3;
/** How far behind the user's latest message anywhere their words in a thread still show their language there. */
const THREAD_WORDS_FRESH_MS = 24 * 60 * 60_000;

/**
 * Check the visible text of the turn that just completed and keep or clear the reminder for the
 * next input. `checkTurn` says whether this turn's text was written for the user: every turn of a
 * leader, whose commentary and answers the user reads, and other sessions' turns started by the user.
 *
 * Each thread the turn wrote to is judged against the language the user writes there now (see
 * `currentLanguage`), and a reply in another language the user has been writing is left alone.
 */
export function checkReplyLanguage(session: ReplyLanguageSession, options: { checkTurn: boolean }): void {
  if (!options.checkTurn) return;
  const history = session.messageHistory;
  const turnStart = firstTurnIndex(session);
  const pendingThread = session.pendingReplyLanguageReminder
    ? leaderMessageThreadKey(session.pendingReplyLanguageReminder)
    : null;
  let pendingThreadFollowed = false;
  let drift: PendingReplyLanguageReminder | null = null;
  // A message the user sent while the turn ran belongs to it when the turn took it up.
  const lastTurnMessage = Math.max(turnStart, ...(session.userMessageIdsThisTurn ?? []));
  const anywhere = latestUserMessages(session, lastTurnMessage, () => true);
  for (const [thread, texts] of textsByThread(visibleTexts(history, turnStart, history.length))) {
    const reply = measureLanguages(texts.map((text) => text.text).join("\n"));
    if (reply.total < MIN_REPLY_UNITS) continue;
    const inThread = latestUserMessages(session, lastTurnMessage, (entry) => leaderMessageThreadKey(entry) === thread);
    const userLanguage = currentLanguage(inThread, anywhere);
    if (!userLanguage) continue;
    if (!differsFrom(reply, userLanguage) || alsoWritten(reply, inThread, anywhere)) {
      if (thread === pendingThread) pendingThreadFollowed = true;
      continue;
    }
    if (alreadyReminded(history, thread, userLanguage)) continue;
    const quoted = texts.findLast((text) => measureLanguages(text.text).dominant !== userLanguage) ?? texts.at(-1)!;
    drift = {
      content: formatReplyLanguageReminder(userLanguage, reply.dominant!, quoted.quote),
      ...(quoted.threadKey ? { threadKey: quoted.threadKey } : {}),
      ...(quoted.questId ? { questId: quoted.questId } : {}),
    };
  }
  if (drift) session.pendingReplyLanguageReminder = drift;
  else if (pendingThreadFollowed) session.pendingReplyLanguageReminder = null;
}

/**
 * Add a waiting reminder to the session's input. Returns null when none waits, or the input is one
 * of Takode's own messages or carries images (a delivery text would send those only as file paths);
 * otherwise the input to deliver, and `accept` to call once it was accepted.
 */
export function attachReplyLanguageReminder(
  session: ReplyLanguageSession,
  message: BrowserUserMessage,
): { message: BrowserUserMessage; accept: () => void } | null {
  const pending = session.pendingReplyLanguageReminder;
  if (!pending || isSystemSourceId(message.agentSource?.sessionId) || message.imageRefs?.length) return null;
  const primary = normalizeAdapterUserMessage(session, message, undefined);
  if (primary?.type !== "user_message") return null;
  return {
    message: {
      ...message,
      deliveryContent: `${primary.content}\n\n${pending.content}`,
      historyFollowUps: [
        ...(message.historyFollowUps ?? []),
        {
          content: pending.content,
          agentSource: REPLY_LANGUAGE_REMINDER_SOURCE,
          ...(pending.threadKey ? { threadKey: pending.threadKey } : {}),
          ...(pending.questId ? { questId: pending.questId } : {}),
        },
      ],
    },
    accept: () => {
      if (session.pendingReplyLanguageReminder === pending) session.pendingReplyLanguageReminder = null;
    },
  };
}

/** Word counts per language, the language with the most, and their total. */
export interface LanguageMeasure {
  units: Map<string, number>;
  dominant: string | null;
  total: number;
}

/**
 * Measure which languages a text is written in, by script. Words count one unit each; scripts
 * written without spaces (Chinese, Japanese, Thai) count a unit per two characters, about a word.
 * Han text with enough kana is Japanese. Latin script is called English: Takode can't tell Latin
 * languages apart, and the language models drift into is English.
 */
export function measureLanguages(text: string): LanguageMeasure {
  const units = new Map<string, number>();
  let han = 0;
  let kana = 0;
  const add = (language: string, amount: number) => units.set(language, (units.get(language) ?? 0) + amount);
  for (const token of text.match(/[\p{L}\p{M}]+/gu) ?? []) {
    for (const run of token.match(
      /\p{Script=Han}+|[\p{Script=Hiragana}\p{Script=Katakana}ー]+|[^\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]+/gu,
    ) ?? []) {
      if (/^\p{Script=Han}/u.test(run)) han += run.length;
      else if (/^[\p{Script=Hiragana}\p{Script=Katakana}ー]/u.test(run)) kana += run.length;
      else if (/^\p{Script=Thai}/u.test(run)) add("Thai", run.length / 2);
      else if (/^\p{Script=Latin}/u.test(run)) add("English", run.length >= 2 ? 1 : 0);
      else {
        const language = WORD_SCRIPT_LANGUAGES.find(([pattern]) => pattern.test(run))?.[1];
        if (language) add(language, 1);
      }
    }
  }
  if (han + kana > 0) add(kana >= (han + kana) * 0.2 ? "Japanese" : "Chinese", (han + kana) / 2);
  let dominant: string | null = null;
  let total = 0;
  for (const [language, amount] of units) {
    total += amount;
    if (!dominant || amount > units.get(dominant)!) dominant = language;
  }
  return { units, dominant, total };
}

const WORD_SCRIPT_LANGUAGES: Array<[RegExp, string]> = [
  [/^\p{Script=Hangul}/u, "Korean"],
  [/^\p{Script=Cyrillic}/u, "a Cyrillic-script language"],
  [/^\p{Script=Greek}/u, "Greek"],
  [/^\p{Script=Arabic}/u, "an Arabic-script language"],
  [/^\p{Script=Hebrew}/u, "Hebrew"],
  [/^\p{Script=Devanagari}/u, "a Devanagari-script language"],
];

function differsFrom(reply: LanguageMeasure, userLanguage: string): boolean {
  return reply.dominant !== userLanguage && (reply.units.get(userLanguage) ?? 0) < reply.total * USER_LANGUAGE_SHARE;
}

function firstTurnIndex(session: ReplyLanguageSession): number {
  const ids = session.userMessageIdsThisTurn ?? [];
  return ids.length > 0 ? Math.min(...ids) : Math.max(0, session.messageHistory.length - 1);
}

/** How the languages of one of the user's messages measure, and when they sent it. */
type UserMessage = LanguageMeasure & { timestamp: number };

/** The user's latest messages up to `end` that `include` accepts and hold words of their own, newest first. */
function latestUserMessages(
  session: ReplyLanguageSession,
  end: number,
  include: (entry: Extract<BrowserIncomingMessage, { type: "user_message" }>) => boolean,
): UserMessage[] {
  const messages: UserMessage[] = [];
  for (let index = end; index >= 0 && messages.length < USER_MESSAGES_COUNTED; index--) {
    const entry = session.messageHistory[index];
    if (!entry || !isActualHumanUserMessage(entry) || !include(entry)) continue;
    const measure = measureLanguages(userOwnWords(entry, session.notifications ?? []));
    if (measure.total > 0) messages.push({ ...measure, timestamp: entry.timestamp });
  }
  return messages;
}

/**
 * The language these messages are in, or null when they hold too few words to tell. They count
 * together, so a short English aside doesn't flip it. People who mix languages put English words
 * into their own language rather than the reverse, so a language other than English that makes up
 * a good share of their words is theirs.
 */
function languageOf(messages: LanguageMeasure[]): string | null {
  const units = new Map<string, number>();
  let total = 0;
  for (const message of messages) {
    total += message.total;
    for (const [language, amount] of message.units) units.set(language, (units.get(language) ?? 0) + amount);
  }
  if (total < MIN_USER_UNITS) return null;
  const ranked = [...units].sort((a, b) => b[1] - a[1]);
  const ownLanguage = ranked.find(([language]) => language !== "English");
  return ownLanguage && ownLanguage[1] >= total * USER_LANGUAGE_SHARE ? ownLanguage[0] : ranked[0]![0];
}

/**
 * The language the user writes in now for a thread: that of their words there, or of their latest
 * words anywhere when they wrote too little there, or nothing for a day while writing elsewhere (a
 * leader's Main may last have had a message from them weeks ago).
 */
function currentLanguage(inThread: UserMessage[], anywhere: UserMessage[]): string | null {
  const latest = anywhere[0]?.timestamp ?? 0;
  const recent = inThread.filter((message) => message.timestamp >= latest - THREAD_WORDS_FRESH_MS);
  return languageOf(recent) ?? languageOf(anywhere);
}

/**
 * Whether the user has also been writing the reply's language, though it isn't the one expected of
 * them: it is what they last wrote in this thread, however long ago, or it isn't English and one of
 * their latest messages is in it. Models drift into English, not out of it, so for a user who
 * switches between English and another language, a reply in the other one is no drift.
 */
function alsoWritten(reply: LanguageMeasure, inThread: UserMessage[], anywhere: UserMessage[]): boolean {
  const last = languageOf(inThread);
  if (last && !differsFrom(reply, last)) return true;
  return (
    reply.dominant !== "English" &&
    [...inThread, ...anywhere].some((message) => languageOf([message]) === reply.dominant)
  );
}

/**
 * The words the user wrote in a message: not quoted text, code, links or Takode's tags, and for an
 * answer to a needs-input question only the answers they typed, since the question and its
 * suggested answers are the session's.
 */
function userOwnWords(
  entry: Extract<BrowserIncomingMessage, { type: "user_message" }>,
  notifications: NonNullable<ReplyLanguageSession["notifications"]>,
): string {
  let content = entry.content ?? "";
  const notificationId = entry.replyContext?.notificationId;
  if (notificationId) {
    const notification = notifications.find((candidate) => candidate.id === notificationId);
    const suggested = new Set(
      [
        ...(notification?.suggestedAnswers ?? []),
        ...(notification?.questions ?? []).flatMap((q) => q.suggestedAnswers ?? []),
      ].map(normalizeAnswer),
    );
    content = needsInputAnswers(content)
      .filter((answer) => !suggested.has(normalizeAnswer(answer)))
      .join("\n");
  }
  const comments = (entry.annotations ?? []).map((annotation) => annotation.comment);
  return stripNonProse([content, ...comments].join("\n")).replaceAll("[transcribed]", "");
}

function normalizeAnswer(answer: string): string {
  return answer.trim().toLowerCase();
}

/** The answers of a needs-input reply ("<question>\n\nAnswer: <answer>", or a numbered list of those). */
function needsInputAnswers(content: string): string[] {
  const answers: string[] = [];
  let inAnswer = false;
  for (const line of content.split("\n")) {
    const start = line.match(/^\s*Answer: (.*)$/);
    if (start) answers.push(start[1]!);
    else if (inAnswer && line.trim() && !/^\s*\d+\.\s/.test(line)) answers[answers.length - 1] += `\n${line}`;
    inAnswer = start ? true : inAnswer && line.trim() !== "" && !/^\s*\d+\.\s/.test(line);
  }
  return answers;
}

interface VisibleText {
  /** The words the session wrote itself, which its language is measured by. */
  text: string;
  /** The same text with its links' labels, for quoting it back readably. */
  quote: string;
  /** The thread it was written in (see `leaderMessageThreadKey`); Main for sessions without threads. */
  thread: string;
  threadKey?: string;
  questId?: string;
}

/** The prose of top-level assistant text in history[start, end): no code, drafts, visuals, quotes, links or markers. */
function visibleTexts(history: readonly BrowserIncomingMessage[], start: number, end: number): VisibleText[] {
  const texts: VisibleText[] = [];
  for (let index = start; index < end; index++) {
    const entry = history[index];
    if (entry?.type !== "assistant" || entry.parent_tool_use_id != null) continue;
    const text = (entry.message?.content ?? [])
      .flatMap((block) => (block.type === "text" ? [block.text] : []))
      .join("\n");
    const prose = stripNonProse(text);
    if (!prose.trim()) continue;
    texts.push({
      text: prose,
      quote: stripNonProse(text.replace(MARKDOWN_LINK, "$1")),
      thread: leaderMessageThreadKey(entry),
      ...(entry.threadKey ? { threadKey: entry.threadKey } : {}),
      ...(entry.questId ? { questId: entry.questId } : {}),
    });
  }
  return texts;
}

function textsByThread(texts: VisibleText[]): Map<string, VisibleText[]> {
  const byThread = new Map<string, VisibleText[]>();
  for (const text of texts) byThread.set(text.thread, [...(byThread.get(text.thread) ?? []), text]);
  return byThread;
}

/** A Markdown link or image. Its label names something, often in that thing's own words: a commit or quest title. */
const MARKDOWN_LINK = /!?\[((?:[^[\]\n]|\[[^[\]\n]*\])*)\]\((?:<[^>\n]*>|[^)\s]*)\)/g;

/** The words the writer wrote as prose: no code, quoted lines, links with their labels, or Takode's markers. */
function stripNonProse(text: string): string {
  return text
    .replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^\1[^\n]*$|(?![\s\S]))/gm, "")
    .replace(/`[^`\n]*`/g, "")
    .replace(/\{\[\(.*?\)\]\}/g, "")
    .replace(/^\[thread:[^\]\n]*\]/gm, "")
    .replace(/^[ \t]*>.*$/gm, "")
    .replace(MARKDOWN_LINK, "")
    .replace(/\b(?:https?|file|quest|session|todo|artifact):\S+/g, "");
}

/**
 * Whether a reminder about `thread` already went out after the user's latest message and the
 * session has not written in the user's language there since: then it is following its own
 * judgment, such as a request for another language, and the next reminder about that thread waits
 * for the user's next message.
 */
function alreadyReminded(history: readonly BrowserIncomingMessage[], thread: string, userLanguage: string): boolean {
  let wroteUserLanguage = false;
  // From the end: a reminder that rode on this turn's own input comes after the turn's first message.
  for (let index = history.length - 1; index >= 0; index--) {
    const entry = history[index];
    if (entry?.type === "user_message") {
      if (entry.agentSource?.sessionId === REPLY_LANGUAGE_REMINDER_SOURCE.sessionId) {
        if (leaderMessageThreadKey(entry) === thread) return !wroteUserLanguage;
        continue;
      }
      if (isActualHumanUserMessage(entry)) return false;
      continue;
    }
    if (wroteUserLanguage || entry?.type !== "assistant") continue;
    const reply = measureLanguages(
      visibleTexts(history, index, index + 1)
        .filter((text) => text.thread === thread)
        .map((text) => text.text)
        .join("\n"),
    );
    if (reply.total >= MIN_REPLY_UNITS && !differsFrom(reply, userLanguage)) wroteUserLanguage = true;
  }
  return false;
}
