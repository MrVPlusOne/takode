/**
 * Checks and normalizes the body of `POST /sessions/:id/notify` (`takode notify`): the category,
 * summary, suggested answers, separate questions, decision context, answered user messages, and the
 * default answers a question's asker goes ahead with when nobody answers (`proceedAfterMs`).
 */
import { isCanonicalLeaderUserMessageId } from "../leader-user-message-id.js";
import type { BoardRow, NeedsInputNotificationQuestion } from "../session-types.js";

export type TakodeNotifyCategory = "needs-input" | "review" | "waiting";

const NEEDS_INPUT_CONTEXT_MAX_CHARS = 20_000;
/** The longest wait before going ahead with a default: a day. */
const MAX_PROCEED_AFTER_MS = 24 * 3_600_000;

export interface NotifyInput {
  category: TakodeNotifyCategory;
  summary: string;
  suggestedAnswers: string[];
  questions: NeedsInputNotificationQuestion[];
  context?: string;
  answers: string[];
  /** For a single question: the suggested answer to go ahead with. */
  defaultAnswer?: string;
  proceedAfterMs?: number;
}

type Result<T> = ({ ok: true } & T) | { ok: false; error: string };

/** Words that make a question an approval, which silence never gives. */
const APPROVAL_WORDS = /\b(approv\w*|authori[sz]\w*|sign[- ]?off)\b/i;

/**
 * Why a question may not have a default answer, or null when it may: an approval or proposal question
 * (a proposed quest, a planned User Checkpoint, or approval wording) is never answered by silence.
 */
export function defaultAnswerRefusal(
  input: NotifyInput,
  row: Pick<BoardRow, "status" | "journey" | "autoCheckpoint"> | undefined,
): string | null {
  const asked = input.questions.length
    ? input.questions.filter((question) => question.defaultAnswer)
    : input.defaultAnswer
      ? [{ prompt: input.summary, defaultAnswer: input.defaultAnswer }]
      : [];
  if (asked.length === 0) return null;
  const status = (row?.status ?? "").trim().toUpperCase();
  const plannedCheckpoint =
    status === "USER_CHECKPOINTING" &&
    !(row?.autoCheckpoint && row.journey?.activePhaseIndex === row.autoCheckpoint.checkpointIndex);
  const approvalWords = [input.summary, ...asked.flatMap((q) => [q.prompt, q.defaultAnswer ?? ""])].some((text) =>
    APPROVAL_WORDS.test(text),
  );
  if (status !== "PROPOSED" && !plannedCheckpoint && !approvalWords) return null;
  return "A default answer is not allowed on an approval or proposal question: silence never approves anything. Ask it without --default.";
}

export function isPersistentNotifyCategory(category: TakodeNotifyCategory): category is "needs-input" | "review" {
  return category === "needs-input" || category === "review";
}

/** Normalizes a notify request body; `isLeader` allows `answers`. */
export function parseNotifyInput(body: Record<string, unknown>, isLeader: boolean): Result<{ input: NotifyInput }> {
  const category = body.category;
  if (category !== "needs-input" && category !== "review" && category !== "waiting") {
    return { ok: false, error: 'category must be "needs-input", "review", or "waiting"' };
  }
  const summary = typeof body.summary === "string" ? body.summary.trim() : "";
  if (!summary) return { ok: false, error: "summary is required" };
  const suggested = normalizeSuggestedAnswerSet(body.suggestedAnswers, "suggestedAnswers");
  if (!suggested.ok) return suggested;
  if (suggested.answers.length > 0 && category !== "needs-input") {
    return { ok: false, error: "suggestedAnswers are only supported for needs-input notifications" };
  }
  const questions = normalizeNeedsInputQuestions(body.questions, category);
  if (!questions.ok) return questions;
  const context = normalizeNeedsInputContext(body.context, category);
  if (!context.ok) return context;
  const answers = normalizeNeedsInputAnswers(body.answers, context.context, isLeader);
  if (!answers.ok) return answers;
  if (questions.questions.length > 0 && suggested.answers.length > 0) {
    return { ok: false, error: "Use per-question suggestedAnswers inside questions when questions are provided" };
  }
  const defaults = normalizeProceed(body, category, suggested.answers, questions.questions);
  if (!defaults.ok) return defaults;
  return {
    ok: true,
    input: {
      category,
      summary,
      suggestedAnswers: suggested.answers,
      questions: questions.questions,
      ...(context.context ? { context: context.context } : {}),
      answers: answers.answers,
      ...(defaults.defaultAnswer ? { defaultAnswer: defaults.defaultAnswer } : {}),
      ...(defaults.proceedAfterMs !== undefined ? { proceedAfterMs: defaults.proceedAfterMs } : {}),
    },
  };
}

/**
 * A default answer must be one of its question's suggested answers, so the card can show which one the
 * asker goes ahead with; `proceedAfterMs` needs at least one default.
 */
function normalizeProceed(
  body: Record<string, unknown>,
  category: TakodeNotifyCategory,
  suggestedAnswers: string[],
  questions: NeedsInputNotificationQuestion[],
): Result<{ defaultAnswer?: string; proceedAfterMs?: number }> {
  const hasQuestionDefault = questions.some((question) => question.defaultAnswer);
  const defaultAnswer = typeof body.defaultAnswer === "string" ? body.defaultAnswer.trim() : undefined;
  if (body.defaultAnswer !== undefined && body.defaultAnswer !== null) {
    if (category !== "needs-input") return { ok: false, error: "defaultAnswer is only supported for needs-input" };
    if (questions.length > 0)
      return { ok: false, error: "Put defaultAnswer inside each question when questions are provided" };
    if (!defaultAnswer || !suggestedAnswers.includes(defaultAnswer)) {
      return { ok: false, error: "defaultAnswer must be one of the suggested answers" };
    }
  }
  const rawWait = body.proceedAfterMs;
  if (rawWait === undefined || rawWait === null) return { ok: true, ...(defaultAnswer ? { defaultAnswer } : {}) };
  if (!defaultAnswer && !hasQuestionDefault) return { ok: false, error: "proceedAfterMs needs a default answer" };
  if (typeof rawWait !== "number" || !Number.isFinite(rawWait) || rawWait < 0 || rawWait > MAX_PROCEED_AFTER_MS) {
    return { ok: false, error: "proceedAfterMs must be between 0 and 24 hours" };
  }
  return { ok: true, ...(defaultAnswer ? { defaultAnswer } : {}), proceedAfterMs: rawWait };
}

function normalizeSuggestedAnswerSet(value: unknown, label: string): Result<{ answers: string[] }> {
  if (value === undefined || value === null) return { ok: true, answers: [] };
  if (!Array.isArray(value)) return { ok: false, error: `${label} must be an array of strings` };
  const seen = new Set<string>();
  const answers: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") return { ok: false, error: `${label} must be strings` };
    const answer = entry.trim().replace(/\s+/g, " ");
    if (!answer) return { ok: false, error: `${label} entries must be nonempty` };
    if (answer.length > 32) return { ok: false, error: `${label} entries must be 32 characters or less` };
    const key = answer.toLocaleLowerCase();
    if (seen.has(key)) return { ok: false, error: `${label} entries must be unique` };
    seen.add(key);
    answers.push(answer);
  }
  return { ok: true, answers };
}

function normalizeNeedsInputContext(value: unknown, category: TakodeNotifyCategory): Result<{ context?: string }> {
  if (value === undefined || value === null) return { ok: true };
  if (typeof value !== "string") return { ok: false, error: "context must be a string" };
  if (category !== "needs-input") {
    return { ok: false, error: "context is only supported for needs-input notifications" };
  }
  const context = value.trim();
  if (!context) return { ok: false, error: "context must be nonempty when provided" };
  if (context.length > NEEDS_INPUT_CONTEXT_MAX_CHARS) {
    return { ok: false, error: `context must be ${NEEDS_INPUT_CONTEXT_MAX_CHARS} characters or less` };
  }
  return { ok: true, context };
}

/** Shape-check `answers`; ownership and visibility are proven by the normal turn-end answer settlement. */
function normalizeNeedsInputAnswers(
  value: unknown,
  context: string | undefined,
  isLeader: boolean,
): Result<{ answers: string[] }> {
  if (value === undefined || value === null) return { ok: true, answers: [] };
  if (!Array.isArray(value) || value.length === 0 || !value.every(isCanonicalLeaderUserMessageId)) {
    return { ok: false, error: "answers must be a nonempty list of user-message IDs such as u12" };
  }
  if (new Set(value).size !== value.length) return { ok: false, error: "answers must not repeat an ID" };
  if (!isLeader) return { ok: false, error: "answers is only supported for leader sessions" };
  if (!context) return { ok: false, error: "answers requires context: the context is the answer" };
  return { ok: true, answers: [...value] };
}

function normalizeNeedsInputQuestions(
  value: unknown,
  category: TakodeNotifyCategory,
): Result<{ questions: NeedsInputNotificationQuestion[] }> {
  if (value === undefined || value === null) return { ok: true, questions: [] };
  if (!Array.isArray(value)) return { ok: false, error: "questions must be an array" };
  if (value.length === 0) return { ok: true, questions: [] };
  if (category !== "needs-input") {
    return { ok: false, error: "questions are only supported for needs-input notifications" };
  }
  if (value.length > 5) return { ok: false, error: "questions may include at most 5 prompts" };

  const seen = new Set<string>();
  const questions: NeedsInputNotificationQuestion[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      return { ok: false, error: "questions entries must be objects" };
    }
    const fields = entry as { prompt?: unknown; suggestedAnswers?: unknown; defaultAnswer?: unknown };
    const prompt = typeof fields.prompt === "string" ? fields.prompt : "";
    const normalizedPrompt = prompt.trim().replace(/\s+/g, " ");
    if (!normalizedPrompt) return { ok: false, error: "questions entries require a nonempty prompt" };
    if (normalizedPrompt.length > 240) {
      return { ok: false, error: "questions prompts must be 240 characters or less" };
    }
    const promptKey = normalizedPrompt.toLocaleLowerCase();
    if (seen.has(promptKey)) return { ok: false, error: "questions prompts must be unique" };
    seen.add(promptKey);

    const answersResult = normalizeSuggestedAnswerSet(fields.suggestedAnswers, "question suggestedAnswers");
    if (!answersResult.ok) return answersResult;
    const defaultAnswer = typeof fields.defaultAnswer === "string" ? fields.defaultAnswer.trim() : undefined;
    if (fields.defaultAnswer !== undefined && (!defaultAnswer || !answersResult.answers.includes(defaultAnswer))) {
      return { ok: false, error: "a question's defaultAnswer must be one of its suggested answers" };
    }
    questions.push({
      prompt: normalizedPrompt,
      ...(answersResult.answers.length ? { suggestedAnswers: answersResult.answers } : {}),
      ...(defaultAnswer ? { defaultAnswer } : {}),
    });
  }
  return { ok: true, questions };
}
