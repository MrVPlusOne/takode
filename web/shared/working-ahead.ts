/**
 * Working ahead: agents keep safe work moving while the user is away or busy, and the user keeps the
 * final say. Takode messages drive it:
 *
 * - **No answer yet** (`server/needs-input-proceed.ts`): a question asked with a default answer
 *   (`takode notify needs-input --default`) is still open when its time to proceed comes, so Takode
 *   wakes the session that asked it to do the reversible part the default allows. The question stays
 *   open; a later answer wins, and nothing done ahead lands while it is open (`worked-ahead.ts`).
 * - **Answer after working ahead** and **Wait for the user**: the user answered such a question, or
 *   tapped Wait for me after work went ahead; the worker doing the quest's work hears it directly.
 * - **Stalled for the user** (`server/attention-nudges.ts`): something waiting on the user sat through
 *   hours of their online time, or they put it off twice, so Takode asks its leader to make it easier
 *   to move on.
 *
 * How the user wants each kind of work handled (what to do ahead, and other per-kind preferences such
 * as which checks to run) is one note in the memory of each session space (`WORK_PREFERENCES_NOTE`),
 * which agents read before deciding and keep up to date as the user says.
 */

/** The memory note with the user's per-kind work preferences, in every session space's memory. */
export const WORK_PREFERENCES_NOTE = "preferences/work-preferences.md";

/** How long a question with a default answer waits for the user before the asker goes ahead. */
export const DEFAULT_PROCEED_AFTER_MS = 30 * 60_000;

/** What is never done ahead of the user's answer, whatever a default or a preference says. */
export const NEVER_AHEAD =
  "merging, landing, pushing, publishing, deploying to production, deleting, writing shared data, launching jobs, " +
  "spending beyond the user's limits, sending anything as the user, or anything else the user's rules reserve for their approval";

export const WORKING_AHEAD_SOURCE = { sessionId: "system:working-ahead", sessionLabel: "Working ahead" } as const;
export const NO_ANSWER_TAG = "[No answer yet]";
export const ANSWER_AFTER_AHEAD_TAG = "[Answer after working ahead]";
export const WAIT_FOR_USER_TAG = "[Wait for the user]";

export const STALLED_ATTENTION_SOURCE = {
  sessionId: "system:stalled-attention",
  sessionLabel: "Stalled for the user",
} as const;
export const STALLED_ATTENTION_TAG = "[Stalled for the user]";

/** Pointer every working-ahead message ends with, so the agent reads the user's preferences at the decision. */
const PREFERENCES_POINTER =
  `Check the user's preferences first (\`memory read ${WORK_PREFERENCES_NOTE}\`; none recorded means the default) ` +
  `and say in one line which preference you followed, if any, so the user can correct it. ` +
  `A preference never grants what the user's rules reserve for their approval.`;

export interface ProceedAheadItem {
  /** The question, or the notification's summary for a single unnamed question. */
  prompt: string;
  defaultAnswer: string;
}

/** The text of a No answer yet message, which the session that asked acts on. */
export function proceedAheadMessage(input: {
  /** The question's link, such as `[Pick a layout](session:12:notification:3)`, or its summary. */
  question: string;
  /** Its ID for `--replaces`, such as `3`. */
  questionId: string;
  items: ProceedAheadItem[];
  /** Questions on the same card without a default: they still wait for the user. */
  stillWaiting: string[];
  /** The quests whose work Takode keeps from landing while the question is open; none can be guarded when empty. */
  guardedQuestIds: string[];
  /** How long it has been open. */
  waited: string;
  /** `describeUserStatus` of the user now. */
  userStatus: string;
}): string {
  const defaults = input.items.map((item) => `- ${item.prompt} -> "${item.defaultAnswer}"`).join("\n");
  const waiting = input.stillWaiting.length
    ? [
        `These have no default and still wait for the user, so their quest stays in its User Checkpoint:`,
        ...input.stillWaiting.map((prompt) => `- ${prompt}`),
      ]
    : [];
  return [
    `${NO_ANSWER_TAG} Nobody has answered ${input.question} in ${input.waited}. ${input.userStatus}`,
    `This is not the user's approval: their silence approves nothing. You may do only the reversible part of the default you named:`,
    defaults,
    ...waiting,
    `Work ahead only in a branch or worktree, drafts, local experiments or a test environment the user's preferences allow. Until the user answers, never do ${NEVER_AHEAD}; prepare those instead. ${
      input.guardedQuestIds.length
        ? `While the question is open, Takode refuses Work -> Memory, landing and completing ${input.guardedQuestIds.join(", ")}.`
        : "No quest is tied to this question, so nothing stops a landing: do not land or complete anything that rests on the default yourself until the user answers."
    } If a worker does this work, pass these limits on. The question stays open until the user answers it; you cannot resolve it yourself before they reply. To make it easier, replace it with a shorter one in one step (\`takode notify needs-input ... --replaces ${input.questionId}\`): the old card closes and the new one keeps the landing block. If the user answers differently, follow their answer and drop what was done ahead. Tell the user in a line what you are doing on the default.`,
    PREFERENCES_POINTER,
  ].join("\n");
}

/** To the worker of a quest whose leader's question went ahead, when the user answers it. */
export function answerAfterAheadMessage(question: string, answer: string): string {
  return [
    `${ANSWER_AFTER_AHEAD_TAG} The user answered ${question}, which work went ahead on with its default:`,
    `"${answer}"`,
    `Follow their answer. If it is not the default, drop or redo what was done ahead before anything lands. Your leader has the answer too.`,
  ].join("\n");
}

/** To the asker, and the worker of the quest, when the user taps Wait for me after work went ahead. */
export function waitForUserMessage(question: string): string {
  return `${WAIT_FOR_USER_TAG} The user tapped Wait for me on ${question} after work went ahead on its default. Stop the work done ahead, keep it unmerged, and wait for their answer.`;
}

export interface StalledAttentionItem {
  /** Where it is, such as `q-12` or `t-3`, or null for a question outside threads. */
  thread: string | null;
  /** The question or the thread's title. */
  title: string;
  /** Question, or the user's turn on a result. */
  kind: "question" | "your-turn";
  /** How long it has waited, by the clock and in the user's online time. */
  waited: string;
  onlineWaited: string;
  /** How often the user put it off with Not now. */
  notNowCount: number;
  /** The assistant's note on the next step, when there is one. */
  step?: string;
}

/** The text of a Stalled for the user message, which the leader acts on. */
export function stalledAttentionMessage(items: StalledAttentionItem[], userStatus: string): string {
  const lines = items.map((item) => {
    const where = item.thread ? `${item.thread} ` : "";
    const what = item.kind === "question" ? "question" : "result for the user to act on";
    const putOff = item.notNowCount ? `, put off ${item.notNowCount}x` : "";
    const step = item.step ? ` Next step: ${item.step}.` : "";
    return `- ${where}"${item.title}" (${what}): waiting ${item.waited}, ${item.onlineWaited} of it while the user was online${putOff}.${step}`;
  });
  const subject = items.length === 1 ? "This has" : `These ${items.length} have`;
  return [
    `${STALLED_ATTENTION_TAG} ${subject} waited on the user through hours of their online time, so they are probably hard to pick up rather than unseen. ${userStatus}`,
    ...lines,
    `Make each easier to move on, with safe steps only, and pick what fits:`,
    `- Shrink the ask: three lines, a recommended default, and the one concrete example that decides it. Replace the old question in one step instead of adding to it (\`takode notify needs-input ... --replaces <its ID>\`): its card closes, and the new one keeps its place and any landing block. Give the new one a default only where the answer would change reversible work alone.`,
    `- Split off what can be decided in a minute from what needs reading.`,
    `- Do the reversible part now when the answer would only change reversible work, and say so. Never do ${NEVER_AHEAD}.`,
    `- Bundle hands-on checks into one list with direct links to what changed, shortest first; draft any message the user must send.`,
    `- Or ask in one line whether it still matters.`,
    `The user must end up with less to read, not more. If nothing would help, leave it; you hear about a thread at most once a day and at most twice while the user does nothing there.`,
    PREFERENCES_POINTER,
  ].join("\n");
}
