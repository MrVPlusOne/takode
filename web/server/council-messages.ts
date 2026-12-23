import {
  COUNCIL_ANSWER_NAMES,
  COUNCIL_MESSAGE_TAG,
  type Council,
  type CouncilAddition,
  type CouncilAnswerKind,
  type CouncilRound,
  councilMemberName,
} from "../shared/council.js";
import { councilFocusPrompt } from "../shared/council-members.js";
import { WRITING_FOR_USER_INSTRUCTIONS } from "./writing-style.js";
import { formatQuestJourneyDuration as formatDuration } from "../shared/quest-journey.js";

/**
 * What council members and the session that asked are told: a member's role
 * instructions, each round's message and the final message to the asker. The
 * brief itself comes from the asker (see the `ai-council` skill).
 */

/** An answer with who wrote it, as another member or the asker reads it. */
export interface NamedAnswer {
  member: string;
  name: string;
  /** Its first answer or its final; a member that dropped out left only its first. */
  round: CouncilRound;
  text: string;
}

/** The merged answer up to this size goes into the asker's message; a longer one is a command away. */
const MAX_INLINE_MERGE_CHARS = 40_000;
/** Most of a final's closing section (what changed, what is still disagreed on) the asker is sent. */
const MAX_CLOSING_CHARS = 4_000;

/** Heads the closing section of every final, so the asker can be shown it. */
const CLOSING_HEADING = "After reading the others";

const handIn = (round: CouncilAnswerKind) =>
  `\`takode council hand-in ${COUNCIL_ANSWER_NAMES[round]} <file>\` (\`-\` instead of the file reads it from stdin)`;
/** How a member that cannot run the command starts its reply, so no other reply is taken for an answer. */
const replyMark = (round: CouncilAnswerKind) => `Council answer (${COUNCIL_ANSWER_NAMES[round]}):`;

/** A council member's role, on top of Takode's lean item instructions; rebuilt for every launch. */
export function buildCouncilMemberInstructions(input: {
  title: string;
  /** Its name. */
  member: string;
  askerNum: number | null;
  /** How this backend waits for a long command. */
  waiting: string;
}): string {
  const asker = input.askerNum != null ? `session #${input.askerNum}` : "another session";
  return [
    WRITING_FOR_USER_INSTRUCTIONS,
    "",
    "## AI Council Member",
    "",
    `You are ${input.member} in an AI council on "${input.title}", called by ${asker}. Several members answer the same question independently, then read each other's answers and each write a final one, and one of you merges them for the user. Different views are the point, so think for yourself.`,
    "",
    "- **Your job is to think and report.** Research as deeply as the question needs: read files, conversations and the web, and run commands to find things out. You have an ordinary agent's permissions so that nothing stands in the way of that, not to change anything.",
    "- **Don't change the user's files or act outside.** You may be in a folder others are working in, so leave it as it is: no edits, commits, branch changes or installs there. Anywhere, no posts, pushes, messages to other sessions, job launches, or quest or memory changes. Put scratch files, and copies you want to try something on, in a temporary folder.",
    "- **Stay independent.** Do not look for the other members' sessions or answers. Takode sends you their answers when it is time. Treat opinions in the conversation you read, the caller's included, as views to test.",
    "- **Be honest about confidence.** Say how sure you are, and which claims you checked and which you assumed.",
    `- **Hand in each answer** with the \`takode council hand-in\` command its message gives: the complete answer in Markdown. Handing in ends your round whatever you left running, so stop your background commands first, hand in last, and then end your turn with one short line. Until you hand in, the others wait for you.`,
    "- Do not ask questions or notify anyone. Where the brief leaves something open, say which reading you took and go on.",
    `- ${input.waiting}`,
  ].join("\n");
}

/** What follows the asker's brief in a member's first message. */
export const ANSWER_ROUND_TASK = `---

This is round one of an AI council. Answer the question above independently, then hand in your complete answer with ${handIn("answer")}.`;

const addition = ({ text, member }: CouncilAddition) =>
  member
    ? `While the council was running, the session that called it wrote this to you alone; the other members do not have it:\n\n${text}`
    : `While the council was running, the session that called it added this. It belongs to the question and counts as much as the brief:\n\n${text}`;

/** The asker's brief with everything it added since and the member's focus, for a member that starts from it. */
export function councilBrief(
  brief: string | undefined,
  additions: readonly CouncilAddition[] = [],
  focus?: string,
): string {
  const focusPrompt = councilFocusPrompt(focus);
  return [brief ?? "", ...additions.map(addition), ...(focusPrompt ? [focusPrompt] : [])].join("\n\n");
}

/** To a member at work on its answer when the caller adds something. */
export function additionMessage(added: CouncilAddition, round: CouncilRound): string {
  return `${COUNCIL_MESSAGE_TAG} ${addition(added)}\n\n---\n\nGo on with your ${COUNCIL_ANSWER_NAMES[round]} answer, and take this into account before you hand it in.`;
}

/** To a member whose final was in when the caller added something; the merger may be `merging` already. */
export function reviseFinalMessage(added: CouncilAddition, merging: boolean): string {
  return `${COUNCIL_MESSAGE_TAG} ${addition(added)}\n\n---\n\nYou had already handed in your final answer.${merging ? " Stop merging: the merge comes again after this." : ""} Go over your final with this in mind, change what it changes, and keep the rest. Then hand in the complete final again, closing section included, with ${handIn("critique")}, even if nothing changed.`;
}

/** Refuses a hand-in once, when the caller added something its author may not have read yet. */
export function unreadAdditionError(texts: readonly string[]): string {
  return `Not handed in yet. ${texts.join("\n\n")}\n\n(This may have reached you already.) If the answer you just handed in already does what this asks, run the same command again; otherwise revise it first.`;
}

/** Additions in a round's message, ahead of answers that may be older than they are. */
function additionLines(additions: readonly CouncilAddition[]): string[] {
  if (additions.length === 0) return [];
  return [...additions.map(addition), "An answer below may have been written before that."];
}

export function critiqueRoundMessage(
  others: readonly NamedAnswer[],
  additions: readonly CouncilAddition[] = [],
): string {
  return [
    `${COUNCIL_MESSAGE_TAG} Round two. ${others.length === 1 ? "The other member's answer follows" : "The other members' answers follow"}. Compare ${others.length === 1 ? "it" : "them"} with yours and think critically: where one is better, adopt it; where one is wrong or weak, say why; keep your own view where it holds up, and do not agree just to converge.`,
    `Then write your final answer: complete on its own, for a reader who never saw round one, well organized and easy to follow. End it with a short section headed exactly \`## ${CLOSING_HEADING}\` (in English, whatever language you write in): what changed after reading the others and every disagreement that remains. Hand it in with ${handIn("critique")}.`,
    ...additionLines(additions),
    ...others.map(answerBlock),
  ].join("\n\n");
}

/** `finals` holds the merger's own only when it needs it back (a session that took over). */
export function mergeRoundMessage(
  finals: readonly NamedAnswer[],
  missing: string[],
  additions: readonly CouncilAddition[] = [],
): string {
  return [
    `${COUNCIL_MESSAGE_TAG} Round three: you merge. Write one answer for the user from your own final and the others below, and hand it in with ${handIn("merge")}.`,
    [
      "- **Judge, don't vote.** Weigh the reasoning and evidence. A good idea only one member had stays in, and members agreeing on a claim nobody checked does not make it true. Check claims the recommendation rests on.",
      "- **Keep real disagreements visible.** Carry over every disagreement the finals' closing sections still list, your own included: give the sides and your call with the reason. You wrote one of the finals, so be as fair to the others as to yours.",
      "- **Mark what was checked.** Label each claim the recommendation rests on as verified (say how) or unverified.",
      "- **Make it easy to follow**, in the language the brief asks for (else the language the user wrote in), as Writing for the User and the `explain-clearly` skill describe: first what the user must decide, each decision with your recommendation, then the reasoning, options and open questions. Keep it as short as the question allows; the finals stay available for detail.",
      "- **End with good ideas you left out**, under a short heading in the answer's language: only ideas from the finals that your answer does not mention and that deserve the user's second look even if they follow your recommendation. One short line each with why it is not in the answer, five at most, usually fewer. Minor points, ideas you found wrong, and ideas that only fit an option you advise against do not belong there. When nothing qualifies, leave the section out and do not say so.",
      '- Say in a line that several AI members answered independently and then critiqued each other. Do not credit each point to a model unless that helps the user. Write as one answer, never as one of the members, so without "I".',
      ...missing.map((line) => `- ${line} Say so near the top.`),
    ].join("\n"),
    ...additionLines(additions),
    ...finals.map(answerBlock),
  ].join("\n\n");
}

/**
 * The first message of a session that takes over from a stuck member after round one: the brief,
 * the answer the member had handed in, and the current round's message.
 */
export function takeOverMessage(brief: string, own: NamedAnswer | null, roundMessage: string): string {
  return [
    brief,
    "---",
    `${COUNCIL_MESSAGE_TAG} You take over from an earlier session of the same model that got stuck.${own ? " Its last answer follows and counts as yours." : ""}`,
    ...(own ? [answerBlock(own)] : []),
    roundMessage,
  ].join("\n\n");
}

/** Sent to a member that ended its turn without handing in. */
export function handInReminder(round: CouncilAnswerKind, waiting: boolean): string {
  if (waiting) {
    return `${COUNCIL_MESSAGE_TAG} You have not handed in your ${COUNCIL_ANSWER_NAMES[round]} answer, and something you started (a background command or a timer) is still open. If your answer needs it, say in a line what you are waiting for and go on waiting, but not in silence: after 15 more minutes without a sign of work, a fresh session takes your place. If not, stop it and hand in the complete answer now with ${handIn(round)}.`;
  }
  return `${COUNCIL_MESSAGE_TAG} You have not handed in your ${COUNCIL_ANSWER_NAMES[round]} answer, and the others are waiting for it. Hand in the complete answer with ${handIn(round)}. If that command does not work, reply with a message that starts with \`${replyMark(round)}\`, followed by the complete answer.`;
}

/** The answer in a reply that is marked as this round's (see `handInReminder`), else null. */
export function answerInReply(reply: string, round: CouncilAnswerKind): string | null {
  const text = reply.trim().replace(/^[`*_#>\s]+/, "");
  const mark = replyMark(round);
  if (!text.toLowerCase().startsWith(mark.toLowerCase())) return null;
  return (
    text
      .slice(mark.length)
      .replace(/^[`*_]+/, "")
      .trim() || null
  );
}

/** A question for a member after the council ended. */
export function followUpMessage(question: string): string {
  return `${COUNCIL_MESSAGE_TAG} The council is over; this is a follow-up question from the session that called it. Hand in your reply with ${handIn("reply")}.\n\n${question.trim()}`;
}

/** Sent once to a member whose turn made no progress. */
/** Sent to a member whose turn failed, or that was stopped by hand and may go on. */
export function continueMessage(round: CouncilAnswerKind, additions: readonly CouncilAddition[] = []): string {
  const added = additions.map((added) => `\n\n${addition(added)}`).join("");
  return `${COUNCIL_MESSAGE_TAG} Your last turn stopped before you handed in your ${COUNCIL_ANSWER_NAMES[round]} answer. Go on from where you were; your work so far is still here. Then hand in the complete answer with ${handIn(round)}.${added}`;
}

/** Tells the asker that a member stays stopped because someone stopped it. */
export function stoppedMemberMessage(id: string, council: Council, member: string, session: string): string {
  return `${COUNCIL_MESSAGE_TAG} ${council.title}: ${councilMemberName(council, member)}${session} was stopped by hand, so the council waits for it. It goes on when whoever stopped it writes to it, or with \`takode council continue ${id} ${member}\`. \`takode council replace ${id} ${member}\` starts it afresh; \`takode council close ${id}\` ends the council. If you do not know what the user wants, ask them.`;
}

/** What a batch item or council member stopped for making no progress is told about long commands. */
export const LONG_COMMAND_ADVICE =
  "If a long command was running, run it in the background, or start it with its expected duration (`takode run --notify-after 40m -- <command>`, or `--notify-after` on `takode exec`), and it is not taken for stuck.";

export function stalledMemberMessage(detail: string, round: CouncilAnswerKind): string {
  return `${COUNCIL_MESSAGE_TAG} Your turn made no progress for 15 minutes (${detail}), so Takode stopped it. ${LONG_COMMAND_ADVICE} Continue, and hand in your ${COUNCIL_ANSWER_NAMES[round]} answer with ${handIn(round)}.`;
}

/** "Gemini dropped out in round one (made no progress for 15 minutes twice)." for every missing member. */
export function missingLines(council: Council): string[] {
  return Object.keys(council.members).flatMap((member) => {
    const missing = council.members[member]?.missing;
    if (!missing) return [];
    const round = { answer: "round one", critique: "round two", merge: "the merge" }[missing.round];
    const left = council.members[member]?.answers.critique
      ? "its final answer is included"
      : council.members[member]?.answers.answer
        ? "only its first answer is included"
        : "it is not part of the answer";
    return [`${councilMemberName(council, member)} dropped out in ${round} (${missing.reason}); ${left}.`];
  });
}

/** The one message the session that asked gets: the merged answer, or why there is none. */
export function resultMessage(input: {
  id: string;
  council: Council;
  /** `#N` of each member that has a session. */
  sessions: Record<string, string | undefined>;
  merged: string | null;
  finals: readonly NamedAnswer[];
}): string {
  const { id, council, merged, finals } = input;
  const members = Object.keys(council.members).map((member) => {
    const { answers, replaced } = council.members[member]!;
    const took = [
      answers.answer ? `answered in ${formatDuration(answers.answer.ms)}` : "",
      answers.critique ? `final in ${formatDuration(answers.critique.ms)}` : "",
      answers.merge ? `merged in ${formatDuration(answers.merge.ms)}` : "",
    ].filter(Boolean);
    const session = input.sessions[member];
    return `- ${councilMemberName(council, member)}${session ? ` (${session})` : ""}: ${took.join(", ") || "no answer"}${replaced ? "; a fresh session took over once" : ""}`;
  });
  const commands = [
    merged
      ? `- Save the merged answer to publish it: \`takode council answer ${id} --out merged.md\`. One member's final: \`takode council answer ${id} --member ${finals[0]?.member ?? "<member>"}\`.`
      : `- Read a member's answer: \`takode council answer ${id} --member ${finals[0]?.member ?? "<member>"}\`.`,
    `- Ask members a follow-up: \`takode council ask ${id} <member|all> --message "..."\`; replies come to you here. The members stay a day for this and use nothing while idle, so there is no need to close the council.`,
  ].join("\n");
  const missing = missingLines(council);
  if (!merged) {
    return [
      `${COUNCIL_MESSAGE_TAG} ${council.title}: no merged answer. ${council.failure ?? "The council was stopped"}.`,
      members.join("\n"),
      ...missing,
      finals.length > 0 ? "Answer from what the members handed in, and tell the user what happened." : "",
      commands,
    ]
      .filter(Boolean)
      .join("\n\n");
  }
  const closings = finals
    .filter((final) => final.member !== council.merger)
    .map((final) => ({ ...final, closing: final.round === "critique" ? closingSection(final.text) : null }));
  const read = (member: string) => `\`takode council answer ${id} --member ${member}\``;
  const shown = closings.filter((final) => final.closing);
  const unread = closings
    .filter((final) => !final.closing)
    .map((final) =>
      final.round === "critique"
        ? `${final.name}'s final has no closing section, so its disagreements are not shown here: read it with ${read(final.member)}.`
        : `${final.name} left only its first answer, written before it read the others: ${read(final.member)}.`,
    );
  return [
    `${COUNCIL_MESSAGE_TAG} ${council.title}: the merged answer is ready. It is for you to check and publish, not yet seen by the user.`,
    members.join("\n"),
    ...missing,
    "Check it as the `ai-council` skill describes: against the user's request, for disagreements it dropped, and for unverified claims the recommendation rests on. Then give the user the answer.",
    commands,
    ...unread,
    ...shown.map((final) => `## How ${final.name}'s final ended\n\n${final.closing}`),
    `## Merged answer\n\n${
      merged.length > MAX_INLINE_MERGE_CHARS
        ? `${merged.slice(0, MAX_INLINE_MERGE_CHARS)}\n\n[cut here; \`takode council answer ${id}\` has all ${merged.length.toLocaleString("en-US")} characters]`
        : merged
    }`,
  ].join("\n\n");
}

/**
 * What a final says after its closing heading: what changed and what is still disagreed on. Null when it
 * has none. A long one keeps its end, where the open disagreements usually are.
 */
export function closingSection(text: string): string | null {
  let fence: string | null = null;
  let start = -1;
  const lines = text.trim().split("\n");
  const heading = new RegExp(`^\\s*(#{1,6}\\s+|\\*\\*)${CLOSING_HEADING}\\b`, "i");
  lines.forEach((line, index) => {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (mark && !fence) fence = mark;
    else if (mark && fence && mark[0] === fence[0] && mark.length >= fence.length) fence = null;
    else if (!fence && heading.test(line)) start = index;
  });
  if (start < 0) return null;
  const section = lines
    .slice(start + 1)
    .join("\n")
    .trim();
  if (!section) return null;
  return section.length > MAX_CLOSING_CHARS ? `[start cut]\n${section.slice(-MAX_CLOSING_CHARS)}` : section;
}

function answerBlock(answer: NamedAnswer): string {
  const kind = answer.round === "answer" ? "first answer" : "final answer";
  const tag = `${answer.member}-${answer.round === "answer" ? "first" : "final"}-answer`;
  return `${answer.name}'s ${kind}:\n\n<${tag}>\n${answer.text.trim()}\n</${tag}>`;
}
