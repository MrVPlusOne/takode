/**
 * What a reply to a needs-input card says (`formatNeedsInputResponse` in the browser writes it): which of
 * its answers the user typed, and whether they only picked replies the question suggested.
 */
import type { SessionNotification } from "./session-types.js";

type AnsweredQuestion = Pick<SessionNotification, "suggestedAnswers" | "questions">;

/** The answers the user wrote themselves, without those the question suggested. */
export function typedAnswers(content: string, question: AnsweredQuestion | undefined): string[] {
  const suggested = new Set(
    [
      ...(question?.suggestedAnswers ?? []),
      ...(question?.questions ?? []).flatMap((q) => q.suggestedAnswers ?? []),
    ].map(normalizeAnswer),
  );
  return needsInputAnswers(content).filter((answer) => !suggested.has(normalizeAnswer(answer)));
}

/** Whether every answer is a suggested reply and nothing was added: the user decided, and asked nothing. */
export function picksSuggestedAnswers(content: string, question: AnsweredQuestion): boolean {
  return (
    needsInputAnswers(content).length > 0 &&
    typedAnswers(content, question).length === 0 &&
    !/^Additional comments:$/m.test(content)
  );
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
